//! Production external-market adapter wiring (M4): shared ANKR WSS transport
//! (via `ThreadedWsTransport`) + JSON-RPC HTTP `EvmRpc` (`CurlRpc`).
//!
//! `AnkrWatcherClient` owns the pure `AnkrWsClient` state machine, a
//! production `ankr_ws_client::WsTransport` adapter over `ThreadedWsTransport`,
//! and a deterministic-tick timer implementation. The host calls
//! [`WatcherClientHandle::pump`] with the injected clock value, then feeds
//! drained notifications into `ExternalMarketWatcher::on_client_notification`.
//!
//! The same `ThreadedWsTransport` and safe `curl -K` JSON-RPC transport are
//! used by the collector core; no separate network stack exists.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_core::time::Clock;
use serde_json::Value;

use crate::config::EnvConfig;
use crate::external_market::ankr_ws_client::{
    AnkrWsClient, AnkrWsClientConfig, ClientEvent, Timer, TimerAction, WsTransport as AnkrWsTransport,
    WS_CLOSED, WS_CONNECTING, WS_OPEN,
};
use crate::external_market::chain_configs::{resolve_ankr_urls_from_env, BSC};
use crate::external_market::external_market_watcher::{
    ExternalMarketWatcher, WatcherConfig, WatcherWsClient, WsClientError,
};
use crate::external_market::pool_discovery::EvmRpc;
use crate::rpc::CurlRpc;
use crate::sinks::{WsEvent, WsTransport as CoreWsTransport};
use crate::ws_transport::ThreadedWsTransport;

// ───────────────────────────── Timer ─────────────────────────────

#[derive(Clone)]
struct TimerEntry {
    id: u64,
    due: f64,
    interval_ms: Option<f64>,
    action: TimerAction,
}

/// Wall-clock-free timer queue driven by explicit `now_ms` in `pump`.
pub struct SimpleTimer {
    next_id: u64,
    entries: Vec<TimerEntry>,
    clock: Rc<dyn Clock>,
}

impl SimpleTimer {
    pub fn new(clock: Rc<dyn Clock>) -> Self {
        Self {
            next_id: 1,
            entries: Vec::new(),
            clock,
        }
    }

    pub fn next_due(&self) -> Option<f64> {
        self.entries
            .iter()
            .map(|e| e.due)
            .fold(None, |acc: Option<f64>, d| match acc {
                Some(a) => Some(a.min(d)),
                None => Some(d),
            })
    }

    /// Return actions due at `now_ms` (one-shot removed, interval re-armed).
    pub fn pop_due(&mut self, now_ms: f64) -> Vec<TimerAction> {
        let mut out: Vec<TimerAction> = Vec::new();
        loop {
            let mut best: Option<(f64, u64, usize)> = None;
            for (i, e) in self.entries.iter().enumerate() {
                if e.due <= now_ms {
                    match best {
                        None => best = Some((e.due, e.id, i)),
                        Some((bd, bid, _)) if e.due < bd || (e.due == bd && e.id < bid) => {
                            best = Some((e.due, e.id, i))
                        }
                        _ => {}
                    }
                }
            }
            let (_, _, idx) = match best {
                Some(x) => x,
                None => break,
            };
            let entry = self.entries.remove(idx);
            out.push(entry.action.clone());
            if let Some(interval) = entry.interval_ms {
                self.entries.push(TimerEntry {
                    id: entry.id,
                    due: entry.due + interval,
                    interval_ms: Some(interval),
                    action: entry.action,
                });
            }
        }
        out
    }

    pub fn clear_all(&mut self) {
        self.entries.clear();
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }
}

impl Timer for SimpleTimer {
    fn set_timeout(&mut self, delay_ms: f64, action: TimerAction) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        let delay = if delay_ms.is_finite() && delay_ms > 0.0 {
            delay_ms
        } else {
            0.0
        };
        self.entries.push(TimerEntry {
            id,
            due: self.clock.now_ms() + delay,
            interval_ms: None,
            action,
        });
        id
    }

    fn set_interval(&mut self, interval_ms: f64, action: TimerAction, _unrefed: bool) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        let iv = if interval_ms.is_finite() && interval_ms > 0.0 {
            interval_ms
        } else {
            1.0
        };
        self.entries.push(TimerEntry {
            id,
            due: self.clock.now_ms() + iv,
            interval_ms: Some(iv),
            action,
        });
        id
    }

    fn clear(&mut self, handle: u64) {
        self.entries.retain(|e| e.id != handle);
    }
}

// ───────────────────────────── AnkrWsClient WsTransport adapter ─────────────────────────────

struct SocketSlot {
    id: u64,
    transport: ThreadedWsTransport,
}

/// Production `ankr_ws_client::WsTransport` backed by `ThreadedWsTransport`.
/// Socket ids map to independent connections (AnkrWsClient creates a new id
/// per reconnect, mirroring JS `new WebSocket(url)`).
pub struct AnkrWsSocketTransport {
    next_id: u64,
    sockets: Vec<SocketSlot>,
}

impl AnkrWsSocketTransport {
    pub fn new() -> Self {
        Self {
            next_id: 1,
            sockets: Vec::new(),
        }
    }

    fn slot_mut(&mut self, id: u64) -> Option<&mut ThreadedWsTransport> {
        self.sockets
            .iter_mut()
            .find(|s| s.id == id)
            .map(|s| &mut s.transport)
    }

    /// Drain transport events as `(socket_id, WsEvent)`.
    pub fn drain_events(&mut self) -> Vec<(u64, WsEvent)> {
        let mut out = Vec::new();
        for slot in self.sockets.iter_mut() {
            while let Some(ev) = slot.transport.poll_event() {
                out.push((slot.id, ev));
            }
        }
        out
    }

    pub fn active_socket_count(&self) -> usize {
        self.sockets.len()
    }
}

impl Default for AnkrWsSocketTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl AnkrWsTransport for AnkrWsSocketTransport {
    fn create_socket(&mut self, url: &str) -> u64 {
        let id = self.next_id;
        self.next_id = self.next_id.wrapping_add(1);
        let mut t = ThreadedWsTransport::new();
        t.connect(url);
        self.sockets.push(SocketSlot { id, transport: t });
        id
    }

    fn attach_handlers(&mut self, _id: u64) {}

    fn ready_state(&self, id: u64) -> u8 {
        match self.sockets.iter().find(|s| s.id == id) {
            Some(s) => {
                let st = s.transport.state();
                if st == WS_OPEN {
                    WS_OPEN
                } else if st == WS_CONNECTING {
                    WS_CONNECTING
                } else {
                    WS_CLOSED
                }
            }
            None => WS_CLOSED,
        }
    }

    fn send(&mut self, id: u64, data: &str) {
        if let Some(t) = self.slot_mut(id) {
            t.send_text(data);
        }
    }

    fn ping(&mut self, id: u64) {
        if let Some(t) = self.slot_mut(id) {
            t.ping();
        }
    }

    fn close(&mut self, id: u64) {
        if let Some(t) = self.slot_mut(id) {
            t.close();
        }
    }

    fn terminate(&mut self, id: u64) {
        if let Some(t) = self.slot_mut(id) {
            t.terminate();
        }
    }

    fn remove_all_listeners(&mut self, id: u64) {
        if let Some(pos) = self.sockets.iter().position(|s| s.id == id) {
            let mut slot = self.sockets.remove(pos);
            slot.transport.terminate();
        }
    }

    fn add_noop_error_listener(&mut self, id: u64) {
        let _ = id;
    }
}

// ───────────────────────────── Watcher client ─────────────────────────────

/// Production watcher client state (owns `AnkrWsClient` + transport + timer).
pub struct AnkrWatcherClient {
    pub client: AnkrWsClient,
    pub ws: AnkrWsSocketTransport,
    pub timer: SimpleTimer,
    clock: Rc<dyn Clock>,
    notifications: Arc<Mutex<VecDeque<(String, Value)>>>,
    subscribed: Arc<Mutex<VecDeque<String>>>,
    errors: Arc<Mutex<VecDeque<String>>>,
    last_now: f64,
}

impl AnkrWatcherClient {
    pub fn new(
        ws_url: &str,
        ping_interval_ms: Option<f64>,
        clock: Rc<dyn Clock>,
    ) -> Result<Self, String> {
        let mut cfg = AnkrWsClientConfig::with_defaults(ws_url);
        if let Some(p) = ping_interval_ms {
            if p.is_finite() && p > 0.0 {
                cfg.ping_interval_ms = p;
            }
        }
        Self::from_config(cfg, clock)
    }

    /// Build from an explicit `AnkrWsClientConfig` (lets production forward
    /// JS watcher tunables: heartbeat/rpcTimeout/subAck/reconnect windows).
    pub fn from_config(
        cfg: AnkrWsClientConfig,
        clock: Rc<dyn Clock>,
    ) -> Result<Self, String> {
        let client = AnkrWsClient::new(cfg, clock.clone())?;
        let timer = SimpleTimer::new(clock.clone());
        Ok(Self {
            client,
            ws: AnkrWsSocketTransport::new(),
            timer,
            clock,
            notifications: Arc::new(Mutex::new(VecDeque::new())),
            subscribed: Arc::new(Mutex::new(VecDeque::new())),
            errors: Arc::new(Mutex::new(VecDeque::new())),
            last_now: 0.0,
        })
    }

    pub fn notifications_queue(&self) -> Arc<Mutex<VecDeque<(String, Value)>>> {
        self.notifications.clone()
    }

    pub fn errors_queue(&self) -> Arc<Mutex<VecDeque<String>>> {
        self.errors.clone()
    }

    pub fn subscribed_queue(&self) -> Arc<Mutex<VecDeque<String>>> {
        self.subscribed.clone()
    }

    fn push_transport_events(&mut self) {
        let events = self.ws.drain_events();
        for (id, ev) in events {
            match ev {
                WsEvent::Open => {
                    self.client.on_open(&mut self.ws, &mut self.timer);
                }
                WsEvent::Text(text) => {
                    self.client
                        .on_message(&text, &mut self.ws, &mut self.timer);
                }
                WsEvent::Error(msg) => {
                    self.client.on_socket_error(&msg);
                }
                WsEvent::Close { code, reason } => {
                    if let Ok(mut q) = self.errors.lock() {
                        q.push_back(format!("socket {id}: close code={code} {reason}"));
                    }
                    self.client.on_socket_close(
                        &code.to_string(),
                        &reason,
                        &mut self.ws,
                        &mut self.timer,
                    );
                }
            }
        }
    }

    fn drain_client_events(&mut self) {
        let events = std::mem::take(&mut self.client.events);
        for ev in events {
            match ev {
                ClientEvent::Notification(name, log) => {
                    if let Ok(mut q) = self.notifications.lock() {
                        q.push_back((name, log));
                    }
                }
                ClientEvent::Subscribed(name, _result) => {
                    // JS wsClient 'subscribed' event -> watcher.handleSubscribed(name)
                    // (re-anchors cursor on reconnect/subscribe ack).
                    if let Ok(mut q) = self.subscribed.lock() {
                        q.push_back(name);
                    }
                }
                ClientEvent::Error { name, message } => {
                    if let Ok(mut q) = self.errors.lock() {
                        q.push_back(format!("{name}: {message}"));
                    }
                }
                ClientEvent::HeartbeatDown(msg) => {
                    if let Ok(mut q) = self.errors.lock() {
                        q.push_back(format!("heartbeat: {msg}"));
                    }
                }
                ClientEvent::SubscribeError(name, err) => {
                    if let Ok(mut q) = self.errors.lock() {
                        q.push_back(format!("subscribe_error {name}: {err}"));
                    }
                }
                _ => {}
            }
        }
    }

    /// Drive the pure client state machine: drain transport events, fire due
    /// timers at `now_ms`, collect notifications/errors.
    pub fn pump(&mut self, now_ms: f64) {
        self.last_now = now_ms;
        self.push_transport_events();
        self.drain_client_events();
        // Fire timers due at now (new timers scheduled by handlers are picked
        // up on the next pump; due<=now ones re-armed at now are also fired in
        // the next loop iteration up to a cap).
        let mut guard = 0usize;
        loop {
            guard += 1;
            if guard > 1000 {
                break;
            }
            let due: Vec<TimerAction> = self.timer.pop_due(now_ms);
            if due.is_empty() {
                break;
            }
            for action in due {
                self.client
                    .on_timer_action(action, &mut self.ws, &mut self.timer);
                self.drain_client_events();
            }
        }
    }

    pub fn drain_notifications(&self) -> Vec<(String, Value)> {
        let mut out = Vec::new();
        if let Ok(mut q) = self.notifications.lock() {
            while let Some(item) = q.pop_front() {
                out.push(item);
            }
        }
        out
    }

    pub fn drain_errors(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Ok(mut q) = self.errors.lock() {
            while let Some(e) = q.pop_front() {
                out.push(e);
            }
        }
        out
    }

    pub fn drain_subscribed(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Ok(mut q) = self.subscribed.lock() {
            while let Some(name) = q.pop_front() {
                out.push(name);
            }
        }
        out
    }

    pub fn clock_now(&self) -> f64 {
        self.clock.now_ms()
    }
}

/// Implement WatcherWsClient for the shared handle.
#[derive(Clone)]
pub struct WatcherClientHandle {
    inner: Rc<RefCell<AnkrWatcherClient>>,
    notifications: Arc<Mutex<VecDeque<(String, Value)>>>,
    subscribed: Arc<Mutex<VecDeque<String>>>,
}

impl WatcherClientHandle {
    pub fn new(inner: Rc<RefCell<AnkrWatcherClient>>) -> Self {
        let notifications = inner.borrow().notifications_queue();
        let subscribed = inner.borrow().subscribed_queue();
        Self {
            inner,
            notifications,
            subscribed,
        }
    }

    pub fn production(
        ws_url: &str,
        ping_interval_ms: Option<f64>,
        clock: Rc<dyn Clock>,
    ) -> Result<Self, String> {
        let inner = Rc::new(RefCell::new(AnkrWatcherClient::new(
            ws_url,
            ping_interval_ms,
            clock,
        )?));
        Ok(Self::new(inner))
    }

    /// Production constructor forwarding JS watcher tunables (`pingIntervalMs`
    /// + `heartbeatMs`/`rpcTimeoutMs`/`subAckMs`/`reconnectMinMs`/
    /// `reconnectMaxMs`) into `AnkrWsClientConfig`.
    pub fn production_with_watcher_config(
        cfg: &WatcherConfig,
        ws_url: &str,
        clock: Rc<dyn Clock>,
    ) -> Result<Self, String> {
        let mut client_cfg = AnkrWsClientConfig::with_defaults(ws_url);
        if cfg.ping_interval_ms.is_finite() && cfg.ping_interval_ms > 0.0 {
            client_cfg.ping_interval_ms = cfg.ping_interval_ms;
        }
        if let Some(v) = cfg.heartbeat_ms {
            if v.is_finite() && v >= 0.0 {
                client_cfg.heartbeat_ms = v;
            }
        }
        if let Some(v) = cfg.rpc_timeout_ms {
            if v.is_finite() && v >= 0.0 {
                client_cfg.rpc_timeout_ms = v;
            }
        }
        if let Some(v) = cfg.sub_ack_ms {
            if v.is_finite() && v >= 0.0 {
                client_cfg.sub_ack_ms = v;
            }
        }
        if let Some(v) = cfg.reconnect_min_ms {
            if v.is_finite() && v >= 0.0 {
                client_cfg.reconnect_min_ms = v;
            }
        }
        if let Some(v) = cfg.reconnect_max_ms {
            if v.is_finite() && v >= 0.0 {
                client_cfg.reconnect_max_ms = v;
            }
        }
        let inner = Rc::new(RefCell::new(AnkrWatcherClient::from_config(
            client_cfg, clock,
        )?));
        Ok(Self::new(inner))
    }

    /// Drive transport + timers. Returns newly drained notifications so the
    /// caller can feed `watcher.on_client_notification(name, &log)`.
    pub fn pump(&self, now_ms: f64) -> Vec<(String, Value)> {
        self.inner.borrow_mut().pump(now_ms);
        self.drain_notifications()
    }

    pub fn drain_notifications(&self) -> Vec<(String, Value)> {
        let mut out = Vec::new();
        if let Ok(mut q) = self.notifications.lock() {
            while let Some(item) = q.pop_front() {
                out.push(item);
            }
        }
        out
    }

    /// Drain subscription-ack names (`ClientEvent::Subscribed`) so the host can
    /// call `ExternalMarketWatcher::handle_subscribed` after `pump`.
    pub fn drain_subscribed(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Ok(mut q) = self.subscribed.lock() {
            while let Some(name) = q.pop_front() {
                out.push(name);
            }
        }
        out
    }

    pub fn drain_errors(&self) -> Vec<String> {
        self.inner.borrow().drain_errors()
    }

    pub fn stats_snapshot(&self) -> crate::external_market::ankr_ws_client::ClientStats {
        self.inner.borrow().client.stats.clone()
    }

    pub fn inner_rc(&self) -> Rc<RefCell<AnkrWatcherClient>> {
        self.inner.clone()
    }
}

impl WatcherWsClient for WatcherClientHandle {
    fn connect(&mut self) {
        let mut g = self.inner.borrow_mut();
        let AnkrWatcherClient { client, ws, timer, .. } = &mut *g;
        client.connect(ws, timer);
    }

    fn stop(&mut self) {
        let mut g = self.inner.borrow_mut();
        let AnkrWatcherClient { client, ws, timer, .. } = &mut *g;
        client.stop(ws, timer);
        timer.clear_all();
    }

    fn is_open(&self) -> bool {
        let g = self.inner.borrow();
        g.client.is_open(&g.ws)
    }

    fn add_subscription(&mut self, name: &str, params: Value) -> Result<String, WsClientError> {
        let mut g = self.inner.borrow_mut();
        let AnkrWatcherClient { client, ws, timer, .. } = &mut *g;
        let _promise = client.add_subscription(name, Some(params), ws, timer);
        Ok(format!("sub-{name}"))
    }

    fn remove_subscription(&mut self, name: &str) {
        let mut g = self.inner.borrow_mut();
        let AnkrWatcherClient { client, ws, timer, .. } = &mut *g;
        let _ = client.remove_subscription(name, ws, timer);
    }
}

/// Feed drained notifications into the watcher state machine.
pub fn feed_watcher_notifications(
    watcher: &mut ExternalMarketWatcher,
    handle: &WatcherClientHandle,
    now_ms: f64,
) -> usize {
    let mut count = 0usize;
    let events = handle.pump(now_ms);
    for (name, log) in events {
        let _ = watcher.on_client_notification(&name, &log);
        count += 1;
    }
    count
}

// ───────────────────────────── URL/provider resolution ─────────────────────────────

/// Resolve watcher WSS + HTTP endpoints mirroring JS `WatcherConfig.resolve`
/// + `resolveAnkrUrls` (`ANKR_WS_URL` / explicit `wsUrl` / `httpUrl`).
pub fn resolve_prod_watcher_urls(
    cfg: &WatcherConfig,
    env: &EnvConfig,
) -> Result<(String, String), String> {
    let explicit_ws = cfg
        .ws_url
        .as_deref()
        .or(cfg.endpoint.as_deref())
        .filter(|s| !s.is_empty());
    let env_ws = env.get_truthy("ANKR_WS_URL");
    let ws_url = match explicit_ws {
        Some(u) => u.to_string(),
        None => resolve_ankr_urls_from_env(&BSC, env_ws)?.ws_url,
    };
    let http_url = if let Some(h) = cfg.http_url.as_deref().filter(|s| !s.is_empty()) {
        h.to_string()
    } else if let Some(h) = env.get_truthy("ANKR_HTTP_RPC_URL") {
        h.to_string()
    } else {
        // Derive from the ws URL tail key when it looks like an ANKR endpoint.
        let trimmed = ws_url.trim_end_matches('/');
        let key = trimmed.split('/').last().unwrap_or("");
        if key.len() >= 20 && trimmed.starts_with("wss://rpc.ankr.com/") {
            format!("https://rpc.ankr.com/{}/{}", BSC.ankr_chain, key)
        } else if let Some(env_ws_val) = env_ws {
            resolve_ankr_urls_from_env(&BSC, Some(env_ws_val))?.http_url
        } else {
            return Err(
                "外盘 HTTP RPC 端点无法解析（未提供显式 httpUrl，且 ANKR_HTTP_RPC_URL / ANKR_WS_URL 均无法推导出端点）"
                    .to_string(),
            );
        }
    };
    Ok((ws_url, http_url))
}

/// Production `EvmRpc` over safe-curl JSON-RPC HTTP.
pub fn prod_evm_rpc(http_url: &str) -> Rc<dyn EvmRpc> {
    Rc::new(CurlRpc::new(http_url))
}

/// Convenience: build a complete production watcher + client handle (callback
/// `on_price` wired by caller/engine). Caller keeps the handle to pump
/// notifications (`feed_watcher_notifications`).
pub fn build_production_watcher(
    cfg: WatcherConfig,
    env: &EnvConfig,
    experiment_id: String,
    clock: Rc<dyn Clock>,
    logger: Box<dyn crate::external_market::external_market_watcher::WatcherLogger>,
    on_price: Box<dyn FnMut(crate::external_market::external_market_watcher::PriceEvent)>,
) -> Result<(ExternalMarketWatcher, WatcherClientHandle), String> {
    let (ws_url, http_url) = resolve_prod_watcher_urls(&cfg, env)?;
    let provider = prod_evm_rpc(&http_url);
    let handle =
        WatcherClientHandle::production_with_watcher_config(&cfg, &ws_url, clock.clone())?;
    let watcher = ExternalMarketWatcher::new(
        cfg,
        experiment_id,
        &BSC,
        provider,
        Box::new(handle.clone()),
        clock,
        logger,
        on_price,
    );
    Ok((watcher, handle))
}

// Keep SimpleTimer/HashMap imports referenced.
#[allow(dead_code)]
fn _reserved_map() -> HashMap<String, String> {
    HashMap::new()
}
