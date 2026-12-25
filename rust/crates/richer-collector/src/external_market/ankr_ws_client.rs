//! Ankr WSS client connection layer (port of
//! `src/collectors/external-market/ankr-ws-client.js`).
//!
//! Pure synchronous state machine with injected `WsTransport`, `Timer` and
//! `Clock`. No real network or wall-clock access happens in this module.

use std::rc::Rc;

use indexmap::IndexMap;
use richer_core::time::Clock;
use serde_json::{Map, Value};

pub const WS_CONNECTING: u8 = 0;
pub const WS_OPEN: u8 = 1;
pub const WS_CLOSING: u8 = 2;
pub const WS_CLOSED: u8 = 3;

pub const DEFAULT_PING_INTERVAL_MS: f64 = 10_000.0;
pub const DEFAULT_HEARTBEAT_MS: f64 = 30_000.0;
pub const DEFAULT_RPC_TIMEOUT_MS: f64 = 8_000.0;
pub const DEFAULT_SUB_ACK_MS: f64 = 10_000.0;
pub const DEFAULT_RECONNECT_MIN_MS: f64 = 2_000.0;
pub const DEFAULT_RECONNECT_MAX_MS: f64 = 60_000.0;
pub const DEFAULT_CONNECT_TIMEOUT_MS: f64 = 15_000.0;

#[derive(Clone, Debug)]
pub struct AnkrWsClientConfig {
    pub url: String,
    pub ping_interval_ms: f64,
    pub heartbeat_ms: f64,
    pub rpc_timeout_ms: f64,
    pub sub_ack_ms: f64,
    pub reconnect_min_ms: f64,
    pub reconnect_max_ms: f64,
    pub connect_timeout_ms: f64,
    pub subscribe_method: String,
    pub unsubscribe_method: String,
    pub notification_method: String,
}

impl AnkrWsClientConfig {
    pub fn with_defaults(url: &str) -> Self {
        Self {
            url: url.to_string(),
            ping_interval_ms: DEFAULT_PING_INTERVAL_MS,
            heartbeat_ms: DEFAULT_HEARTBEAT_MS,
            rpc_timeout_ms: DEFAULT_RPC_TIMEOUT_MS,
            sub_ack_ms: DEFAULT_SUB_ACK_MS,
            reconnect_min_ms: DEFAULT_RECONNECT_MIN_MS,
            reconnect_max_ms: DEFAULT_RECONNECT_MAX_MS,
            connect_timeout_ms: DEFAULT_CONNECT_TIMEOUT_MS,
            subscribe_method: "eth_subscribe".to_string(),
            unsubscribe_method: "eth_unsubscribe".to_string(),
            notification_method: "eth_subscription".to_string(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TimerAction {
    Ping,
    Heartbeat,
    Reconnect,
    RpcTimeout(u64),
    SubAck(u64),
}

/// Timer injection contract. The transport layer (real timeout/interval or a
/// deterministic fake runtime) schedules `TimerAction` notifications back into
/// `AnkrWsClient::on_timer_action`.
pub trait Timer {
    fn set_timeout(&mut self, delay_ms: f64, action: TimerAction) -> u64;
    fn set_interval(&mut self, interval_ms: f64, action: TimerAction, unrefed: bool) -> u64;
    fn clear(&mut self, handle: u64);
}

/// WebSocket transport injection contract. Ids identify sockets created by the
/// transport; the adapter invokes `on_socket_*` handlers when frames arrive.
pub trait WsTransport {
    fn create_socket(&mut self, url: &str) -> u64;
    fn attach_handlers(&mut self, id: u64);
    fn ready_state(&self, id: u64) -> u8;
    fn send(&mut self, id: u64, data: &str);
    fn ping(&mut self, id: u64);
    fn close(&mut self, id: u64);
    fn terminate(&mut self, id: u64);
    fn remove_all_listeners(&mut self, id: u64);
    fn add_noop_error_listener(&mut self, id: u64);
}

#[derive(Clone, Debug, PartialEq)]
pub struct ClientStats {
    pub connects: u64,
    pub reconnects: u64,
    pub notifications: u64,
    pub unknown_notifications: u64,
    pub rpc_requests: u64,
    pub rpc_errors: u64,
    pub subscribe_acks: u64,
    pub subscribe_errors: u64,
    pub ack_timeouts: u64,
    pub server_errors: u64,
    pub parse_errors: u64,
    pub last_message_at: f64,
}

impl Default for ClientStats {
    fn default() -> Self {
        Self {
            connects: 0,
            reconnects: 0,
            notifications: 0,
            unknown_notifications: 0,
            rpc_requests: 0,
            rpc_errors: 0,
            subscribe_acks: 0,
            subscribe_errors: 0,
            ack_timeouts: 0,
            server_errors: 0,
            parse_errors: 0,
            last_message_at: 0.0,
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum ClientEvent {
    Open,
    Close(String),
    Error { name: String, message: String },
    Subscribed(String, Value),
    SubscribeError(String, Value),
    Notification(String, Value),
    UnknownNotification(Value, Value),
    UnknownFrame(Value),
    HeartbeatDown(String),
    ReconnectScheduled { delay: f64, attempt: u64 },
}

#[derive(Clone, Debug)]
struct Waiter {
    id: u64,
    promise: u64,
    timer: Option<u64>,
}

#[derive(Clone, Debug)]
struct SubEntry {
    name: String,
    params: Option<Value>,
    sub_id: Option<Value>,
    requested: bool,
    waiters: Vec<Waiter>,
}

#[derive(Clone, Debug)]
enum PendingEntry {
    Rpc {
        method: String,
        promise: u64,
        timer: u64,
    },
    Sub {
        name: String,
    },
}

#[derive(Clone, Debug, Default)]
pub struct PromiseState {
    pub settled: Option<Result<Value, String>>,
}

pub struct AnkrWsClient {
    pub config: AnkrWsClientConfig,
    clock: Rc<dyn Clock>,
    connecting_since: f64,
    ws_id: Option<u64>,
    ping_timer: Option<u64>,
    heartbeat_timer: Option<u64>,
    reconnect_timer: Option<u64>,
    reconnect_delay: f64,
    next_id: u64,
    next_promise_id: u64,
    next_waiter_id: u64,
    pending: IndexMap<u64, PendingEntry>,
    subs: IndexMap<String, SubEntry>,
    sub_by_id: IndexMap<String, (Value, String)>,
    stopped: bool,
    /// Whether the current socket's transport `Open` event has been handled by
    /// `on_open` on this host pump. `add_subscription` must not send on a raw
    /// transport OPEN before `on_open` has run, otherwise the subsequent
    /// `on_open -> resubscribe_all` would send the same subscription a second
    /// time (duplicate `eth_subscribe` / duplicate notifications). Reset on
    /// `connect` and `teardown_socket` so reconnect resubscribes exactly once.
    open_processed: bool,
    pub stats: ClientStats,
    promises: IndexMap<u64, PromiseState>,
    waiter_promises: IndexMap<u64, u64>,
    pub events: Vec<ClientEvent>,
}

fn js_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// JS `url.replace(/\/ws\/[^/?]+/, '/ws/***')`: requires at least one
/// character after `/ws/` that is neither `/` nor `?`; otherwise unchanged.
pub(crate) fn mask_ws_url(url: &str) -> String {
    let bytes = url.as_bytes();
    let mut search_from = 0usize;
    while let Some(rel) = url[search_from..].find("/ws/") {
        let pos = search_from + rel;
        let start = pos + 4;
        if start < bytes.len() && bytes[start] != b'/' && bytes[start] != b'?' {
            let rest = &url[start..];
            let end = rest.find(|c| c == '/' || c == '?').unwrap_or(rest.len());
            let mut out = String::new();
            out.push_str(&url[..pos]);
            out.push_str("/ws/***");
            out.push_str(&rest[end..]);
            return out;
        }
        search_from = start;
        if search_from >= url.len() {
            break;
        }
    }
    url.to_string()
}

fn sub_id_key(v: &Value) -> String {
    match v {
        Value::String(s) => format!("s:{s}"),
        Value::Number(n) => format!("n:{}", n.as_f64().unwrap_or(0.0)),
        Value::Bool(b) => format!("b:{b}"),
        Value::Null => "null".to_string(),
        _ => format!("o:{}", serde_json::to_string(v).unwrap_or_default()),
    }
}

fn json_compact(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".to_string())
}

fn json_slice_300(v: &Value) -> String {
    let s = json_compact(v);
    s.chars().take(300).collect()
}

impl AnkrWsClient {
    pub fn new(config: AnkrWsClientConfig, clock: Rc<dyn Clock>) -> Result<Self, String> {
        if config.url.is_empty() {
            return Err("AnkrWsClient: url 必填".to_string());
        }
        let reconnect_delay = config.reconnect_min_ms;
        Ok(Self {
            config,
            clock,
            connecting_since: 0.0,
            ws_id: None,
            ping_timer: None,
            heartbeat_timer: None,
            reconnect_timer: None,
            reconnect_delay,
            next_id: 1,
            next_promise_id: 1,
            next_waiter_id: 1,
            pending: IndexMap::new(),
            subs: IndexMap::new(),
            sub_by_id: IndexMap::new(),
            stopped: false,
            open_processed: false,
            stats: ClientStats::default(),
            promises: IndexMap::new(),
            waiter_promises: IndexMap::new(),
            events: Vec::new(),
        })
    }

    pub fn is_open(&self, ws: &dyn WsTransport) -> bool {
        match self.ws_id {
            Some(id) => ws.ready_state(id) == WS_OPEN,
            None => false,
        }
    }

    pub fn get_last_message_at(&self) -> f64 {
        self.stats.last_message_at
    }

    pub fn masked_url(&self) -> String {
        mask_ws_url(&self.config.url)
    }

    fn emit(&mut self, ev: ClientEvent) {
        self.events.push(ev);
    }

    fn settle_promise(&mut self, promise: u64, result: Result<Value, String>) {
        if let Some(state) = self.promises.get_mut(&promise) {
            state.settled = Some(result);
        }
    }

    pub fn promise_state(&self, promise: u64) -> Option<&PromiseState> {
        self.promises.get(&promise)
    }

    pub fn connect(&mut self, ws: &mut dyn WsTransport, timer: &mut dyn Timer) {
        if self.stopped {
            return;
        }
        self.connecting_since = self.clock.now_ms();
        self.open_processed = false;
        let id = ws.create_socket(&self.config.url);
        ws.attach_handlers(id);
        self.ws_id = Some(id);
        let _ = timer;
    }

    pub fn stop(&mut self, ws: &mut dyn WsTransport, timer: &mut dyn Timer) {
        self.stopped = true;
        if let Some(h) = self.reconnect_timer.take() {
            timer.clear(h);
        }
        self.reject_all_pending("wss_stopped", timer);
        self.teardown_socket(ws, timer);
    }

    fn send_frame(&mut self, ws: &mut dyn WsTransport, payload: Value) {
        if !self.is_open(ws) {
            return;
        }
        if let Some(id) = self.ws_id {
            let text = serde_json::to_string(&payload).unwrap_or_default();
            ws.send(id, &text);
        }
    }

    fn build_frame(&self, id: u64, method: &str, params: Option<Value>) -> Value {
        let mut m = Map::new();
        m.insert("jsonrpc".to_string(), Value::String("2.0".to_string()));
        m.insert("id".to_string(), Value::from(id));
        m.insert("method".to_string(), Value::String(method.to_string()));
        if let Some(p) = params {
            m.insert("params".to_string(), p);
        }
        Value::Object(m)
    }

    pub fn request(
        &mut self,
        method: &str,
        params: Option<Value>,
        timeout_ms: Option<f64>,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) -> u64 {
        let promise = self.next_promise_id;
        self.next_promise_id += 1;
        self.promises.insert(promise, PromiseState::default());
        if !self.is_open(ws) {
            self.stats.rpc_errors += 1;
            self.settle_promise(promise, Err(format!("wss_not_open: {method}")));
            return promise;
        }
        let id = self.next_id;
        self.next_id += 1;
        let delay = timeout_ms.unwrap_or(self.config.rpc_timeout_ms);
        let timer_handle = timer.set_timeout(delay, TimerAction::RpcTimeout(id));
        self.pending.insert(
            id,
            PendingEntry::Rpc {
                method: method.to_string(),
                promise,
                timer: timer_handle,
            },
        );
        self.stats.rpc_requests += 1;
        let frame = self.build_frame(id, method, params);
        self.send_frame(ws, frame);
        promise
    }

    pub fn add_subscription(
        &mut self,
        name: &str,
        params: Option<Value>,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) -> u64 {
        let promise = self.next_promise_id;
        self.next_promise_id += 1;
        if !self.subs.contains_key(name) {
            self.subs.insert(
                name.to_string(),
                SubEntry {
                    name: name.to_string(),
                    params,
                    sub_id: None,
                    requested: false,
                    waiters: Vec::new(),
                },
            );
        }
        if let Some(sub) = self.subs.get(name) {
            if let Some(sid) = &sub.sub_id {
                if js_truthy(sid) {
                    self.promises.insert(
                        promise,
                        PromiseState {
                            settled: Some(Ok(sid.clone())),
                        },
                    );
                    return promise;
                }
            }
        }
        self.promises.insert(promise, PromiseState::default());
        let waiter_id = self.next_waiter_id;
        self.next_waiter_id += 1;
        let timer_handle = timer.set_timeout(
            self.config.sub_ack_ms,
            TimerAction::SubAck(waiter_id),
        );
        if let Some(sub) = self.subs.get_mut(name) {
            sub.waiters.push(Waiter {
                id: waiter_id,
                promise,
                timer: Some(timer_handle),
            });
        }
        self.waiter_promises.insert(waiter_id, promise);
        // Mirror JS reachability: only send once `on_open` has been processed
        // for this socket. On a raw transport OPEN (before the host pump runs
        // `on_open`), the subscription stays registered and is sent exactly once
        // by `on_open -> resubscribe_all`.
        let should_send = self.is_open(ws)
            && self.open_processed
            && self
                .subs
                .get(name)
                .map(|s| !s.requested)
                .unwrap_or(false);
        if should_send {
            self.send_subscribe(name, ws);
        }
        promise
    }

    fn send_subscribe(&mut self, name: &str, ws: &mut dyn WsTransport) {
        let (params, requested_already) = match self.subs.get_mut(name) {
            Some(sub) => {
                sub.requested = true;
                (sub.params.clone(), true)
            }
            None => return,
        };
        let _ = requested_already;
        let id = self.next_id;
        self.next_id += 1;
        self.pending.insert(
            id,
            PendingEntry::Sub {
                name: name.to_string(),
            },
        );
        let method = self.config.subscribe_method.clone();
        let frame = self.build_frame(id, &method, params);
        self.send_frame(ws, frame);
    }

    pub fn remove_subscription(
        &mut self,
        name: &str,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) -> bool {
        let sub = match self.subs.shift_remove(name) {
            Some(s) => s,
            None => return false,
        };
        for w in sub.waiters {
            if let Some(h) = w.timer {
                timer.clear(h);
            }
            self.waiter_promises.shift_remove(&w.id);
            self.settle_promise(
                w.promise,
                Err(format!("subscription_removed: {name}")),
            );
        }
        if let Some(sid) = &sub.sub_id {
            if js_truthy(sid) {
                let key = sub_id_key(sid);
                self.sub_by_id.shift_remove(&key);
                let method = self.config.unsubscribe_method.clone();
                let _p = self.request(
                    &method,
                    Some(Value::Array(vec![sid.clone()])),
                    Some(3000.0),
                    ws,
                    timer,
                );
            }
        }
        true
    }

    pub fn has_subscription(&self, name: &str) -> bool {
        self.subs.contains_key(name)
    }

    pub fn force_reconnect(&mut self, ws: &mut dyn WsTransport, timer: &mut dyn Timer) -> bool {
        if self.reconnect_timer.is_some() || self.stopped {
            return false;
        }
        self.schedule_reconnect(Some(0.0), ws, timer);
        true
    }

    pub fn on_open(&mut self, ws: &mut dyn WsTransport, timer: &mut dyn Timer) {
        self.open_processed = true;
        self.stats.connects += 1;
        self.reconnect_delay = self.config.reconnect_min_ms;
        if let Some(h) = self.ping_timer.take() {
            timer.clear(h);
        }
        let ping_ms = self.config.ping_interval_ms;
        self.ping_timer = Some(timer.set_interval(ping_ms, TimerAction::Ping, false));
        self.ensure_heartbeat(timer);
        self.emit(ClientEvent::Open);
        self.resubscribe_all(ws, timer);
    }

    fn ensure_heartbeat(&mut self, timer: &mut dyn Timer) {
        if self.heartbeat_timer.is_some() {
            return;
        }
        let hb_ms = self.config.heartbeat_ms;
        self.heartbeat_timer = Some(timer.set_interval(hb_ms, TimerAction::Heartbeat, true));
    }

    fn resubscribe_all(&mut self, ws: &mut dyn WsTransport, timer: &mut dyn Timer) {
        let _ = timer;
        let names: Vec<String> = self.subs.keys().cloned().collect();
        for name in names {
            if let Some(sub) = self.subs.get_mut(&name) {
                sub.sub_id = None;
                sub.requested = false;
            }
            self.send_subscribe(&name, ws);
        }
    }

    pub fn on_timer_action(
        &mut self,
        action: TimerAction,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) {
        match action {
            TimerAction::Ping => {
                if let Some(id) = self.ws_id {
                    if ws.ready_state(id) == WS_OPEN {
                        ws.ping(id);
                    }
                }
            }
            TimerAction::Heartbeat => {
                if self.stopped {
                    return;
                }
                if self.is_open(ws) {
                    self.reconnect_delay = self.config.reconnect_min_ms;
                    return;
                }
                if self.reconnect_timer.is_some() {
                    return;
                }
                if let Some(id) = self.ws_id {
                    if ws.ready_state(id) == WS_CONNECTING
                        && self.clock.now_ms() - self.connecting_since
                            < self.config.connect_timeout_ms
                    {
                        return;
                    }
                }
                self.emit(ClientEvent::HeartbeatDown(
                    "WebSocket 未连接，触发重连".to_string(),
                ));
                self.schedule_reconnect(None, ws, timer);
            }
            TimerAction::Reconnect => {
                self.reconnect_timer = None;
                self.connect(ws, timer);
            }
            TimerAction::RpcTimeout(id) => {
                if let Some(PendingEntry::Rpc {
                    method, promise, ..
                }) = self.pending.get(&id).cloned()
                {
                    self.pending.shift_remove(&id);
                    self.stats.rpc_errors += 1;
                    self.settle_promise(promise, Err(format!("wss_rpc_timeout: {method}")));
                }
            }
            TimerAction::SubAck(waiter_id) => {
                let mut found_name: Option<String> = None;
                for (name, sub) in self.subs.iter_mut() {
                    if let Some(pos) = sub.waiters.iter().position(|w| w.id == waiter_id) {
                        let w = sub.waiters.remove(pos);
                        sub.requested = false;
                        found_name = Some(name.clone());
                        let _ = w;
                        break;
                    }
                }
                if let Some(name) = found_name {
                    // Recover the promise id of the removed waiter by scanning
                    // promises whose state is still unsettled? We stored it on
                    // the waiter before removal; use a helper map instead.
                    // (See waiter_promise map below.)
                    if let Some(promise) = self.waiter_promises.shift_remove(&waiter_id) {
                        self.stats.ack_timeouts += 1;
                        self.settle_promise(
                            promise,
                            Err(format!("subscribe_ack_timeout: {name}")),
                        );
                    }
                }
            }
        }
    }

    fn reject_all_pending(&mut self, message: &str, timer: &mut dyn Timer) {
        let entries = std::mem::take(&mut self.pending);
        for (_, entry) in entries {
            match entry {
                PendingEntry::Rpc { promise, timer: h, .. } => {
                    timer.clear(h);
                    self.settle_promise(promise, Err(message.to_string()));
                }
                PendingEntry::Sub { name, .. } => {
                    if let Some(sub) = self.subs.get_mut(&name) {
                        sub.requested = false;
                        let waiters = std::mem::take(&mut sub.waiters);
                        for w in waiters {
                            if let Some(h) = w.timer {
                                timer.clear(h);
                            }
                            self.waiter_promises.shift_remove(&w.id);
                            self.settle_promise(w.promise, Err(message.to_string()));
                        }
                    }
                }
            }
        }
    }

    fn teardown_socket(&mut self, ws: &mut dyn WsTransport, timer: &mut dyn Timer) {
        self.open_processed = false;
        if let Some(h) = self.ping_timer.take() {
            timer.clear(h);
        }
        for sub in self.subs.values_mut() {
            sub.sub_id = None;
            sub.requested = false;
        }
        self.sub_by_id.clear();
        if let Some(id) = self.ws_id.take() {
            ws.remove_all_listeners(id);
            ws.add_noop_error_listener(id);
            if ws.ready_state(id) == WS_CONNECTING {
                ws.terminate(id);
            } else {
                ws.close(id);
            }
        }
    }

    fn schedule_reconnect(
        &mut self,
        delay_ms: Option<f64>,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) {
        if self.reconnect_timer.is_some() || self.stopped {
            return;
        }
        self.reject_all_pending("wss_connection_closed", timer);
        self.stats.reconnects += 1;
        self.teardown_socket(ws, timer);
        let delay = delay_ms.unwrap_or(self.reconnect_delay);
        self.reconnect_delay = (self.reconnect_delay * 2.0).min(self.config.reconnect_max_ms);
        let attempt = self.stats.reconnects;
        self.emit(ClientEvent::ReconnectScheduled { delay, attempt });
        let handle = timer.set_timeout(delay, TimerAction::Reconnect);
        self.reconnect_timer = Some(handle);
    }

    fn on_subscribe_response(
        &mut self,
        name: &str,
        msg: &Value,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) {
        let error_val = msg.get("error").cloned().unwrap_or(Value::Null);
        if js_truthy(&error_val) {
            self.stats.subscribe_errors += 1;
            if let Some(sub) = self.subs.get_mut(name) {
                sub.requested = false;
                let waiters = std::mem::take(&mut sub.waiters);
                for w in waiters {
                    if let Some(h) = w.timer {
                        timer.clear(h);
                    }
                    self.waiter_promises.shift_remove(&w.id);
                    self.settle_promise(
                        w.promise,
                        Err(format!(
                            "{} 失败: {}",
                            self.config.subscribe_method,
                            json_slice_300(&error_val)
                        )),
                    );
                }
            }
            self.emit(ClientEvent::SubscribeError(
                name.to_string(),
                error_val,
            ));
            return;
        }
        self.stats.subscribe_acks += 1;
        if !self.subs.contains_key(name) {
            let method = self.config.unsubscribe_method.clone();
            let result_val = msg.get("result").cloned().unwrap_or(Value::Null);
            let _p = self.request(
                &method,
                Some(Value::Array(vec![result_val])),
                Some(3000.0),
                ws,
                timer,
            );
            return;
        }
        let result_val = msg.get("result").cloned().unwrap_or(Value::Null);
        if let Some(sub) = self.subs.get_mut(name) {
            sub.requested = false;
            sub.sub_id = Some(result_val.clone());
        }
        let key = sub_id_key(&result_val);
        self.sub_by_id
            .insert(key, (result_val.clone(), name.to_string()));
        if let Some(sub) = self.subs.get_mut(name) {
            let waiters = std::mem::take(&mut sub.waiters);
            for w in waiters {
                if let Some(h) = w.timer {
                    timer.clear(h);
                }
                self.waiter_promises.shift_remove(&w.id);
                self.settle_promise(w.promise, Ok(result_val.clone()));
            }
        }
        self.emit(ClientEvent::Subscribed(
            name.to_string(),
            result_val,
        ));
    }

    pub fn on_message(
        &mut self,
        data: &str,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) {
        let msg: Value = match serde_json::from_str(data) {
            Ok(v) => v,
            Err(_) => {
                self.stats.parse_errors += 1;
                self.emit(ClientEvent::Error {
                    name: "SyntaxError".to_string(),
                    message: "Unexpected token in JSON".to_string(),
                });
                return;
            }
        };
        self.stats.last_message_at = self.clock.now_ms();
        let id_num = msg.get("id").and_then(|v| v.as_u64());
        if let Some(id) = id_num {
            if self.pending.contains_key(&id) {
                let entry = self.pending.shift_remove(&id).unwrap_or(PendingEntry::Sub {
                    name: String::new(),
                });
                match entry {
                    PendingEntry::Sub { name, .. } => {
                        self.on_subscribe_response(&name, &msg, ws, timer);
                    }
                    PendingEntry::Rpc {
                        method,
                        promise,
                        timer: h,
                        ..
                    } => {
                        timer.clear(h);
                        if let Some(err) = msg.get("error") {
                            if js_truthy(err) {
                                self.stats.rpc_errors += 1;
                                self.settle_promise(
                                    promise,
                                    Err(format!("wss_rpc_error: {}", json_slice_300(err))),
                                );
                            } else {
                                let res = msg.get("result").cloned().unwrap_or(Value::Null);
                                self.settle_promise(promise, Ok(res));
                            }
                        } else {
                            let _ = method;
                            let res = msg.get("result").cloned().unwrap_or(Value::Null);
                            self.settle_promise(promise, Ok(res));
                        }
                    }
                }
                return;
            }
        }
        // notification
        let is_notification = msg.get("method").and_then(|v| v.as_str())
            == Some(self.config.notification_method.as_str())
            && msg
                .get("params")
                .and_then(|v| v.as_object())
                .map(|p| p.contains_key("subscription"))
                .unwrap_or(false);
        if is_notification {
            self.stats.notifications += 1;
            let params = msg.get("params").cloned().unwrap_or(Value::Null);
            let subscription = params.get("subscription").cloned().unwrap_or(Value::Null);
            let result = params.get("result").cloned().unwrap_or(Value::Null);
            let key = sub_id_key(&subscription);
            if let Some((_, name)) = self.sub_by_id.get(&key).cloned() {
                self.emit(ClientEvent::Notification(name, result));
            } else {
                self.stats.unknown_notifications += 1;
                self.emit(ClientEvent::UnknownNotification(subscription, result));
            }
            return;
        }
        if let Some(err) = msg.get("error") {
            if js_truthy(err) {
                self.stats.server_errors += 1;
                self.emit(ClientEvent::Error {
                    name: "Error".to_string(),
                    message: format!("RPC 错误帧: {}", json_slice_300(err)),
                });
                return;
            }
        }
        self.emit(ClientEvent::UnknownFrame(msg));
    }

    pub fn on_socket_error(&mut self, message: &str) {
        self.emit(ClientEvent::Error {
            name: "Error".to_string(),
            message: format!("WSS 错误: {message}"),
        });
    }

    pub fn on_socket_close(
        &mut self,
        code: &str,
        reason: &str,
        ws: &mut dyn WsTransport,
        timer: &mut dyn Timer,
    ) {
        let why = if !reason.is_empty() {
            format!(" {reason}")
        } else {
            String::new()
        };
        self.teardown_socket(ws, timer);
        self.emit(ClientEvent::Close(format!(
            "WSS 关闭: code={code}{why}"
        )));
        self.schedule_reconnect(None, ws, timer);
    }
}

// Separate map to attach waiter_id -> promise; embedded field via impl helper
// (kept as a field on the struct through a small addition below).

#[derive(Clone, Debug, PartialEq)]
pub struct SubSnapshot {
    pub name: String,
    pub params: Option<Value>,
    pub sub_id: Option<Value>,
    pub requested: bool,
    pub waiters: usize,
}

impl AnkrWsClient {
    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    pub fn subs_snapshot(&self) -> Vec<SubSnapshot> {
        self.subs
            .values()
            .map(|s| SubSnapshot {
                name: s.name.clone(),
                params: s.params.clone(),
                sub_id: s.sub_id.clone(),
                requested: s.requested,
                waiters: s.waiters.len(),
            })
            .collect()
    }

    pub fn sub_by_id_snapshot(&self) -> Vec<(Value, String)> {
        self.sub_by_id.values().cloned().collect()
    }

    pub fn reconnect_delay(&self) -> f64 {
        self.reconnect_delay
    }

    pub fn has_reconnect_timer(&self) -> bool {
        self.reconnect_timer.is_some()
    }

    pub fn stopped(&self) -> bool {
        self.stopped
    }

    pub fn connecting_since(&self) -> f64 {
        self.connecting_since
    }

    pub fn events(&self) -> &[ClientEvent] {
        &self.events
    }

    pub fn config(&self) -> &AnkrWsClientConfig {
        &self.config
    }
}
