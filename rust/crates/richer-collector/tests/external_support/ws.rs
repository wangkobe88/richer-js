//! Fake WsTransport/Timer/Clock + ws-client scenario fixture runner.

use std::cell::RefCell;
use std::rc::Rc;

use richer_collector::external_market::ankr_ws_client::*;
use richer_collector::external_market::swap_decoder::js_string_value;
use richer_core::time::Clock;
use serde_json::{json, Map, Value};

use super::*;

const DEFAULT_START_MS: f64 = 1_700_000_000_000.0;

#[derive(Clone)]
pub struct FakeClock {
    inner: Rc<RefCell<f64>>,
}

impl FakeClock {
    pub fn new(now: f64) -> Self {
        Self {
            inner: Rc::new(RefCell::new(now)),
        }
    }
    pub fn set(&self, now: f64) {
        *self.inner.borrow_mut() = now;
    }
    pub fn get(&self) -> f64 {
        *self.inner.borrow()
    }
}

impl Clock for FakeClock {
    fn now_ms(&self) -> f64 {
        self.get()
    }
}

#[derive(Clone, Debug)]
pub struct FakeWsData {
    pub url: String,
    pub ready_state: u8,
    pub frames_sent: Vec<String>,
    pub ping_count: u64,
    pub close_calls: u64,
    pub terminate_calls: u64,
    pub removed_listeners: u64,
    pub listeners: [u64; 4], // open, message, error, close
    pub handlers_attached: bool,
}

pub struct FakeTransport {
    pub instances: Vec<Rc<RefCell<FakeWsData>>>,
}

impl FakeTransport {
    pub fn new() -> Self {
        Self { instances: Vec::new() }
    }
}

impl WsTransport for FakeTransport {
    fn create_socket(&mut self, url: &str) -> u64 {
        let id = self.instances.len() as u64;
        self.instances.push(Rc::new(RefCell::new(FakeWsData {
            url: url.to_string(),
            ready_state: WS_CONNECTING,
            frames_sent: Vec::new(),
            ping_count: 0,
            close_calls: 0,
            terminate_calls: 0,
            removed_listeners: 0,
            listeners: [0; 4],
            handlers_attached: false,
        })));
        id
    }

    fn attach_handlers(&mut self, id: u64) {
        if let Some(w) = self.instances.get(id as usize) {
            let mut d = w.borrow_mut();
            for l in d.listeners.iter_mut() {
                *l += 1;
            }
            d.handlers_attached = true;
        }
    }

    fn ready_state(&self, id: u64) -> u8 {
        self.instances
            .get(id as usize)
            .map(|w| w.borrow().ready_state)
            .unwrap_or(WS_CLOSED)
    }

    fn send(&mut self, id: u64, data: &str) {
        if let Some(w) = self.instances.get(id as usize) {
            w.borrow_mut().frames_sent.push(data.to_string());
        }
    }

    fn ping(&mut self, id: u64) {
        if let Some(w) = self.instances.get(id as usize) {
            w.borrow_mut().ping_count += 1;
        }
    }

    fn close(&mut self, id: u64) {
        if let Some(w) = self.instances.get(id as usize) {
            let mut d = w.borrow_mut();
            d.close_calls += 1;
            d.ready_state = if d.ready_state == WS_CONNECTING {
                WS_CLOSED
            } else {
                WS_CLOSING
            };
        }
    }

    fn terminate(&mut self, id: u64) {
        if let Some(w) = self.instances.get(id as usize) {
            let mut d = w.borrow_mut();
            d.terminate_calls += 1;
            d.ready_state = WS_CLOSED;
        }
    }

    fn remove_all_listeners(&mut self, id: u64) {
        if let Some(w) = self.instances.get(id as usize) {
            let mut d = w.borrow_mut();
            let total: u64 = d.listeners.iter().sum();
            d.removed_listeners += total;
            d.listeners = [0; 4];
            d.handlers_attached = false;
        }
    }

    fn add_noop_error_listener(&mut self, id: u64) {
        if let Some(w) = self.instances.get(id as usize) {
            w.borrow_mut().listeners[2] += 1;
        }
    }
}

#[derive(Clone, Debug)]
struct FakeTimer {
    id: u64,
    kind: &'static str,
    due: f64,
    interval: Option<f64>,
    action: TimerAction,
    unrefed: bool,
    seq: u64,
}

pub struct FakeTimerRuntime {
    pub now: f64,
    seq: u64,
    next_id: u64,
    timers: Vec<FakeTimer>,
    clock: FakeClock,
}

impl FakeTimerRuntime {
    pub fn new(start_ms: f64, clock: FakeClock) -> Self {
        Self {
            now: start_ms,
            seq: 0,
            next_id: 1,
            timers: Vec::new(),
            clock,
        }
    }

    fn schedule(&mut self, kind: &'static str, ms: f64, action: TimerAction, unrefed: bool) -> u64 {
        let finite = ms.is_finite();
        let delay = if finite { ms.max(0.0) } else { 0.0 };
        let due = self.now + delay;
        let id = self.next_id;
        self.next_id += 1;
        let seq = self.seq;
        self.seq += 1;
        self.timers.push(FakeTimer {
            id,
            kind,
            due,
            interval: if kind == "interval" { Some(delay) } else { None },
            action,
            unrefed,
            seq,
        });
        id
    }

    pub fn list_timers_json(&self) -> Value {
        let mut list: Vec<&FakeTimer> = self.timers.iter().collect();
        list.sort_by(|a, b| {
            a.due
                .partial_cmp(&b.due)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then(a.seq.cmp(&b.seq))
        });
        Value::Array(
            list.into_iter()
                .map(|t| {
                    let mut m = Map::new();
                    m.insert("kind".to_string(), Value::String(t.kind.to_string()));
                    m.insert("due".to_string(), enc_num(t.due));
                    if let Some(iv) = t.interval {
                        m.insert("interval".to_string(), enc_num(iv));
                    }
                    m.insert("unrefed".to_string(), Value::Bool(t.unrefed));
                    Value::Object(m)
                })
                .collect(),
        )
    }

    /// Pick and fire the next due timer <= target (mirrors JS advance loop).
    pub fn fire_next_up_to(&mut self, target: f64) -> Option<TimerAction> {
        let mut best: Option<(usize, f64, u64)> = None;
        for (idx, t) in self.timers.iter().enumerate() {
            if t.due <= target {
                let better = match best {
                    None => true,
                    Some((_, due, seq)) => t.due < due || (t.due == due && t.seq < seq),
                };
                if better {
                    best = Some((idx, t.due, t.seq));
                }
            }
        }
        let (idx, due, _) = best?;
        self.now = due;
        self.clock.set(due);
        if self.timers[idx].kind == "interval" {
            let step = match self.timers[idx].interval {
                Some(iv) if iv > 0.0 => iv,
                _ => 1.0,
            };
            self.timers[idx].due = due + step;
            let seq = self.seq;
            self.seq += 1;
            self.timers[idx].seq = seq;
        } else {
            self.timers.remove(idx);
        }
        Some(self.timers_action_of(idx, due))
    }

    fn timers_action_of(&self, idx: usize, due: f64) -> TimerAction {
        // Note: for intervals idx remains valid; for timeouts removed before
        // call, action was captured beforehand in the caller below.
        let _ = (idx, due);
        TimerAction::Ping
    }

    /// Fire the next due timer and return its action (correctly captures action
    /// before removal).
    pub fn fire_next(&mut self, target: f64) -> Option<TimerAction> {
        let mut best: Option<(usize, f64, u64)> = None;
        for (idx, t) in self.timers.iter().enumerate() {
            if t.due <= target {
                let better = match best {
                    None => true,
                    Some((_, due, seq)) => t.due < due || (t.due == due && t.seq < seq),
                };
                if better {
                    best = Some((idx, t.due, t.seq));
                }
            }
        }
        let (idx, due, _) = best?;
        self.now = due;
        self.clock.set(due);
        if self.timers[idx].kind == "interval" {
            let action = self.timers[idx].action.clone();
            let step = match self.timers[idx].interval {
                Some(iv) if iv > 0.0 => iv,
                _ => 1.0,
            };
            self.timers[idx].due = due + step;
            let seq = self.seq;
            self.seq += 1;
            self.timers[idx].seq = seq;
            Some(action)
        } else {
            let t = self.timers.remove(idx);
            Some(t.action)
        }
    }

    pub fn advance(
        &mut self,
        ms: f64,
        client: &mut Option<AnkrWsClient>,
        ws: &mut FakeTransport,
    ) -> f64 {
        let target = self.now + ms;
        loop {
            let action = match self.fire_next(target) {
                Some(a) => a,
                None => break,
            };
            if let Some(c) = client.as_mut() {
                c.on_timer_action(action, ws, self);
            }
        }
        self.now = target;
        self.clock.set(target);
        target
    }
}

impl Timer for FakeTimerRuntime {
    fn set_timeout(&mut self, delay_ms: f64, action: TimerAction) -> u64 {
        self.schedule("timeout", delay_ms, action, false)
    }
    fn set_interval(&mut self, interval_ms: f64, action: TimerAction, unrefed: bool) -> u64 {
        self.schedule("interval", interval_ms, action, unrefed)
    }
    fn clear(&mut self, handle: u64) {
        self.timers.retain(|t| t.id != handle);
    }
}

#[derive(Clone, Debug)]
pub(crate) struct PendingCall {
    label: String,
    promise: u64,
    is_promise: bool,
    settled: Option<Result<Value, String>>,
}

fn encode_stats(s: &ClientStats) -> Value {
    json!({
        "connects": s.connects,
        "reconnects": s.reconnects,
        "notifications": s.notifications,
        "unknownNotifications": s.unknown_notifications,
        "rpcRequests": s.rpc_requests,
        "rpcErrors": s.rpc_errors,
        "subscribeAcks": s.subscribe_acks,
        "subscribeErrors": s.subscribe_errors,
        "ackTimeouts": s.ack_timeouts,
        "serverErrors": s.server_errors,
        "parseErrors": s.parse_errors,
        "lastMessageAt": enc_num(s.last_message_at),
    })
}

fn encode_event(ev: &ClientEvent) -> Value {
    match ev {
        ClientEvent::Open => json!({"event": "open", "args": []}),
        ClientEvent::Close(s) => json!({"event": "close", "args": [s]}),
        ClientEvent::Error { name, message } => {
            json!({"event": "error", "args": [{"name": name, "message": message}]})
        }
        ClientEvent::Subscribed(name, sub_id) => json!({"event": "subscribed", "args": [name, sub_id]}),
        ClientEvent::SubscribeError(name, err) => {
            json!({"event": "subscribeError", "args": [name, err]})
        }
        ClientEvent::Notification(name, res) => {
            json!({"event": "notification", "args": [name, res]})
        }
        ClientEvent::UnknownNotification(sub, res) => {
            json!({"event": "unknownNotification", "args": [sub, res]})
        }
        ClientEvent::UnknownFrame(msg) => json!({"event": "unknownFrame", "args": [msg]}),
        ClientEvent::HeartbeatDown(s) => json!({"event": "heartbeatDown", "args": [s]}),
        ClientEvent::ReconnectScheduled { delay, attempt } => json!({
            "event": "reconnectScheduled",
            "args": [{"delay": enc_num(*delay), "attempt": attempt}],
        }),
    }
}

fn encode_settled(s: &Option<Result<Value, String>>) -> Value {
    match s {
        None => Value::Null,
        Some(Ok(v)) => json!({"ok": true, "value": v}),
        Some(Err(msg)) => json!({"ok": false, "error": {"name": "Error", "message": msg}}),
    }
}

pub fn snapshot_value(
    client: &Option<AnkrWsClient>,
    ws: &FakeTransport,
    rt: &FakeTimerRuntime,
    pending_calls: &[PendingCall],
) -> Value {
    let mut m = Map::new();
    match client {
        None => {
            m.insert("isOpen".to_string(), Value::Null);
            m.insert("lastMessageAt".to_string(), Value::Null);
            m.insert("maskedUrl".to_string(), Value::Null);
            m.insert("stats".to_string(), Value::Null);
            m.insert("events".to_string(), Value::Array(Vec::new()));
            m.insert("pendingCalls".to_string(), Value::Array(Vec::new()));
            m.insert("wsInstances".to_string(), Value::Array(Vec::new()));
            m.insert("timers".to_string(), rt.list_timers_json());
            m.insert("internal".to_string(), Value::Null);
            m.insert("now".to_string(), enc_num(rt.now));
        }
        Some(c) => {
            m.insert("isOpen".to_string(), Value::Bool(c.is_open(ws)));
            m.insert("lastMessageAt".to_string(), enc_num(c.get_last_message_at()));
            m.insert("maskedUrl".to_string(), Value::String(c.masked_url()));
            // stats is filled later with final live-stats reference (see runner)
            m.insert("stats".to_string(), Value::Null);
            m.insert(
                "events".to_string(),
                Value::Array(c.events().iter().map(encode_event).collect()),
            );
            let pending: Vec<Value> = pending_calls
                .iter()
                .map(|p| {
                    let settled = if p.is_promise {
                        c.promise_state(p.promise)
                            .and_then(|s| s.settled.clone())
                    } else {
                        p.settled.clone()
                    };
                    json!({"label": p.label, "settled": encode_settled(&settled)})
                })
                .collect();
            m.insert("pendingCalls".to_string(), Value::Array(pending));
            let instances: Vec<Value> = ws
                .instances
                .iter()
                .map(|w| {
                    let d = w.borrow();
                    json!({
                        "url": d.url,
                        "readyState": d.ready_state,
                        "framesSent": d.frames_sent,
                        "pingCount": d.ping_count,
                        "closeCalls": d.close_calls,
                        "terminateCalls": d.terminate_calls,
                        "removedListeners": d.removed_listeners,
                        "listeners": [
                            ["open", d.listeners[0]],
                            ["message", d.listeners[1]],
                            ["error", d.listeners[2]],
                            ["close", d.listeners[3]],
                        ],
                    })
                })
                .collect();
            m.insert("wsInstances".to_string(), Value::Array(instances));
            m.insert("timers".to_string(), rt.list_timers_json());
            let subs: Vec<Value> = c
                .subs_snapshot()
                .iter()
                .map(|s| {
                    json!({
                        "name": s.name,
                        "params": match &s.params { Some(p) => p.clone(), None => undef() },
                        "subId": match &s.sub_id { Some(v) => v.clone(), None => Value::Null },
                        "requested": s.requested,
                        "waiters": s.waiters,
                    })
                })
                .collect();
            let sub_by_id: Vec<Value> = c
                .sub_by_id_snapshot()
                .iter()
                .map(|(k, v)| json!([k, v]))
                .collect();
            m.insert(
                "internal".to_string(),
                json!({
                    "pendingCount": c.pending_count(),
                    "subs": subs,
                    "subById": sub_by_id,
                    "reconnectDelay": enc_num(c.reconnect_delay()),
                    "hasReconnectTimer": c.has_reconnect_timer(),
                    "stopped": c.stopped(),
                    "connectingSince": enc_num(c.connecting_since()),
                }),
            );
            m.insert("now".to_string(), enc_num(rt.now));
        }
    }
    Value::Object(m)
}

fn config_from_opts(opts: &Value) -> Result<AnkrWsClientConfig, String> {
    let url_val = opts.get("url");
    let url = match url_val {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => return Err("AnkrWsClient: url 必填".to_string()),
    };
    let mut cfg = AnkrWsClientConfig::with_defaults(&url);
    let num_field = |key: &str, default: f64| -> f64 {
        match opts.get(key) {
            None | Some(Value::Null) => default,
            Some(v) => f64_from_fixture(v).unwrap_or(default),
        }
    };
    cfg.ping_interval_ms = num_field("pingIntervalMs", cfg.ping_interval_ms);
    cfg.heartbeat_ms = num_field("heartbeatMs", cfg.heartbeat_ms);
    cfg.rpc_timeout_ms = num_field("rpcTimeoutMs", cfg.rpc_timeout_ms);
    cfg.sub_ack_ms = num_field("subAckMs", cfg.sub_ack_ms);
    cfg.reconnect_min_ms = num_field("reconnectMinMs", cfg.reconnect_min_ms);
    cfg.reconnect_max_ms = num_field("reconnectMaxMs", cfg.reconnect_max_ms);
    cfg.connect_timeout_ms = num_field("connectTimeoutMs", cfg.connect_timeout_ms);
    let str_field = |key: &str, default: String| -> String {
        match opts.get(key) {
            None | Some(Value::Null) => default,
            Some(Value::String(s)) => s.clone(),
            Some(v) => js_string_value(v),
        }
    };
    cfg.subscribe_method = str_field("subscribeMethod", cfg.subscribe_method);
    cfg.unsubscribe_method = str_field("unsubscribeMethod", cfg.unsubscribe_method);
    cfg.notification_method = str_field("notificationMethod", cfg.notification_method);
    Ok(cfg)
}

pub fn run_ws_scenario(input: &Value) -> Result<Value, String> {
    let start_ms = input
        .get("startMs")
        .and_then(|v| f64_from_fixture(v))
        .unwrap_or(DEFAULT_START_MS);
    let clock = FakeClock::new(start_ms);
    let clock_dyn: Rc<dyn Clock> = Rc::new(clock.clone());
    let mut rt = FakeTimerRuntime::new(start_ms, clock);
    let mut ws = FakeTransport::new();
    let mut client: Option<AnkrWsClient> = None;
    let mut pending_calls: Vec<PendingCall> = Vec::new();
    let mut step_outcomes: Vec<Value> = Vec::new();
    let steps = input.get("steps").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    for (i, step) in steps.iter().enumerate() {
        let op = step.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let mut outcome = Map::new();
        outcome.insert("op".to_string(), Value::String(op.to_string()));
        let outcome_res: Result<Value, String> = (|| -> Result<Value, String> {
            match op {
            "construct" => {
                let opts = step.get("opts").cloned().unwrap_or_else(|| json!({}));
                match config_from_opts(&opts) {
                    Ok(cfg) => match AnkrWsClient::new(cfg, clock_dyn.clone()) {
                        Ok(c) => {
                            let stats_copy = encode_stats(&c.stats);
                            let masked = c.masked_url();
                            let cfg_ref = c.config();
                            let result = json!({
                                "stats": stats_copy,
                                "maskedUrl": masked,
                                "isOpen": false,
                                "lastMessageAt": 0,
                                "internal": {
                                    "pingMs": enc_num(cfg_ref.ping_interval_ms),
                                    "heartbeatMs": enc_num(cfg_ref.heartbeat_ms),
                                    "rpcTimeoutMs": enc_num(cfg_ref.rpc_timeout_ms),
                                    "subAckMs": enc_num(cfg_ref.sub_ack_ms),
                                    "reconnectMinMs": enc_num(cfg_ref.reconnect_min_ms),
                                    "reconnectMaxMs": enc_num(cfg_ref.reconnect_max_ms),
                                    "connectTimeoutMs": enc_num(cfg_ref.connect_timeout_ms),
                                    "subscribeMethod": cfg_ref.subscribe_method,
                                    "unsubscribeMethod": cfg_ref.unsubscribe_method,
                                    "notificationMethod": cfg_ref.notification_method,
                                }
                            });
                            client = Some(c);
                            Ok(result)
                        }
                        Err(e) => Err(e),
                    },
                    Err(e) => Err(e),
                }
            }
            "connect" => {
                if let Some(c) = client.as_mut() {
                    c.connect(&mut ws, &mut rt);
                    let cs = c.connecting_since();
                    let open = c.is_open(&ws);
                    Ok(json!({"wsCount": ws.instances.len(), "isOpen": open, "connectingSince": enc_num(cs)}))
                } else {
                    Err("connect: 无 client".to_string())
                }
            }
            "advance" => {
                let ms = f64_from_fixture(step.get("ms").unwrap_or(&Value::Null)).unwrap_or(0.0);
                let now = rt.advance(ms, &mut client, &mut ws);
                Ok(json!({"now": enc_num(now), "wsCount": ws.instances.len(), "timers": rt.list_timers_json()}))
            }
            "ws.emit" => {
                let idx = step.get("index").and_then(|v| v.as_u64()).map(|x| x as usize);
                let pick = match idx {
                    Some(k) => ws.instances.get(k).cloned(),
                    None => ws.instances.last().cloned(),
                };
                match pick {
                    None => Err("ws.emit: 无 ws 实例".to_string()),
                    Some(w) => {
                        let event = step.get("event").and_then(|v| v.as_str()).unwrap_or("");
                        let (handlers_attached, _id) = {
                            let mut d = w.borrow_mut();
                            let id = ws
                                .instances
                                .iter()
                                .position(|x| Rc::ptr_eq(x, &w))
                                .unwrap_or(0) as u64;
                            match event {
                                "open" => {
                                    d.ready_state = WS_OPEN;
                                }
                                "close" => {
                                    d.ready_state = WS_CLOSED;
                                }
                                _ => {}
                            }
                            (d.handlers_attached, id)
                        };
                        match event {
                            "open" => {
                                if handlers_attached {
                                    if let Some(c) = client.as_mut() {
                                        c.on_open(&mut ws, &mut rt);
                                    }
                                }
                            }
                            "message" => {
                                if handlers_attached {
                                    let data = step
                                        .get("data")
                                        .map(js_string_value)
                                        .unwrap_or_default();
                                    if let Some(c) = client.as_mut() {
                                        c.on_message(&data, &mut ws, &mut rt);
                                    }
                                }
                            }
                            "close" => {
                                let code = match step.get("code") {
                                    Some(v) => js_string_value(v),
                                    None => "undefined".to_string(),
                                };
                                let reason = match step.get("reason") {
                                    Some(Value::String(s)) => s.clone(),
                                    Some(v) => js_string_value(v),
                                    None => String::new(),
                                };
                                if handlers_attached {
                                    if let Some(c) = client.as_mut() {
                                        c.on_socket_close(&code, &reason, &mut ws, &mut rt);
                                    }
                                }
                            }
                            "error" => {
                                let msg = match step.get("message") {
                                    Some(Value::String(s)) => s.clone(),
                                    Some(v) => js_string_value(v),
                                    None => match step.get("error") {
                                        Some(e) => e
                                            .get("message")
                                            .map(js_string_value)
                                            .unwrap_or_else(|| "boom".to_string()),
                                        None => "boom".to_string(),
                                    },
                                };
                                if handlers_attached {
                                    if let Some(c) = client.as_mut() {
                                        c.on_socket_error(&msg);
                                    }
                                }
                            }
                            other => return Err(format!("ws.emit: 未知 event {other}")),
                        }
                        let d = w.borrow();
                        Ok(json!({
                            "wsCount": ws.instances.len(),
                            "readyState": d.ready_state,
                            "frames": d.frames_sent.len(),
                            "now": enc_num(rt.now),
                        }))
                    }
                }
            }
            "ws.setState" => {
                let last = ws.instances.last().cloned();
                match last {
                    None => Err("ws.setState: 无 ws 实例".to_string()),
                    Some(w) => {
                        let state_name = step.get("state").and_then(|v| v.as_str()).unwrap_or("");
                        let state = match state_name {
                            "CONNECTING" => WS_CONNECTING,
                            "OPEN" => WS_OPEN,
                            "CLOSING" => WS_CLOSING,
                            "CLOSED" => WS_CLOSED,
                            _ => WS_CLOSED,
                        };
                        w.borrow_mut().ready_state = state;
                        Ok(json!({"readyState": state}))
                    }
                }
            }
            "call" => {
                let method = step.get("method").and_then(|v| v.as_str()).unwrap_or("");
                let args = step.get("args").and_then(|v| v.as_array()).cloned().unwrap_or_default();
                let await_flag = step.get("await").and_then(|v| v.as_bool()).unwrap_or(true);
                let handle_promise = |client: &AnkrWsClient, promise: u64| -> Result<Value, String> {
                    if await_flag {
                        match client.promise_state(promise).and_then(|s| s.settled.clone()) {
                            Some(Ok(v)) => Ok(json!({"await": true, "value": v})),
                            Some(Err(msg)) => Err(msg),
                            None => Ok(json!({"await": true, "pending": true})),
                        }
                    } else {
                        Ok(Value::Null)
                    }
                };
                match method {
                    "request" => {
                        let c = client.as_mut().ok_or("call: 无 client")?;
                        let rpc_method = args
                            .first()
                            .map(js_string_value)
                            .unwrap_or_else(|| "undefined".to_string());
                        let params = match args.get(1) {
                            None => None,
                            Some(v) if is_undef_marker(v) => None,
                            Some(v) => Some(v.clone()),
                        };
                        let timeout = match args.get(2) {
                            None | Some(Value::Null) => None,
                            Some(v) if is_undef_marker(v) => None,
                            Some(v) => f64_from_fixture(v),
                        };
                        let promise = c.request(&rpc_method, params, timeout, &mut ws, &mut rt);
                        if await_flag {
                            let res = handle_promise(c, promise)?;
                            if res.get("pending").and_then(|v| v.as_bool()).unwrap_or(false) {
                                Err(format!("await: pending promise for {rpc_method}"))
                            } else {
                                Ok(res.get("value").cloned().unwrap_or(Value::Null))
                            }
                        } else {
                            let label = step
                                .get("label")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                                .unwrap_or_else(|| format!("call-{i}"));
                            pending_calls.push(PendingCall {
                                label: label.clone(),
                                promise,
                                is_promise: true,
                                settled: None,
                            });
                            Ok(json!({"started": true, "label": label}))
                        }
                    }
                    "addSubscription" => {
                        let c = client.as_mut().ok_or("call: 无 client")?;
                        let name = args
                            .first()
                            .map(js_string_value)
                            .unwrap_or_else(|| "undefined".to_string());
                        let params = match args.get(1) {
                            None => None,
                            Some(v) if is_undef_marker(v) => None,
                            Some(v) => Some(v.clone()),
                        };
                        let promise = c.add_subscription(&name, params, &mut ws, &mut rt);
                        if await_flag {
                            let res = handle_promise(c, promise)?;
                            if res.get("pending").and_then(|v| v.as_bool()).unwrap_or(false) {
                                Err(format!("await: pending promise for addSubscription {name}"))
                            } else {
                                Ok(res.get("value").cloned().unwrap_or(Value::Null))
                            }
                        } else {
                            let label = step
                                .get("label")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                                .unwrap_or_else(|| format!("call-{i}"));
                            pending_calls.push(PendingCall {
                                label: label.clone(),
                                promise,
                                is_promise: true,
                                settled: None,
                            });
                            Ok(json!({"started": true, "label": label}))
                        }
                    }
                    other => {
                        let c = client.as_mut().ok_or("call: 无 client")?;
                        let value: Value = match other {
                            "removeSubscription" => {
                                let name = args
                                    .first()
                                    .map(js_string_value)
                                    .unwrap_or_else(|| "undefined".to_string());
                                Value::Bool(c.remove_subscription(&name, &mut ws, &mut rt))
                            }
                            "hasSubscription" => {
                                let name = args
                                    .first()
                                    .map(js_string_value)
                                    .unwrap_or_else(|| "undefined".to_string());
                                Value::Bool(c.has_subscription(&name))
                            }
                            "forceReconnect" => {
                                Value::Bool(c.force_reconnect(&mut ws, &mut rt))
                            }
                            "stop" => {
                                c.stop(&mut ws, &mut rt);
                                Value::Null
                            }
                            "connect" => {
                                c.connect(&mut ws, &mut rt);
                                Value::Null
                            }
                            other => return Err(format!("call: client.{other} 不是函数")),
                        };
                        if await_flag {
                            Ok(value)
                        } else {
                            let label = step
                                .get("label")
                                .and_then(|v| v.as_str())
                                .map(|s| s.to_string())
                                .unwrap_or_else(|| format!("call-{i}"));
                            pending_calls.push(PendingCall {
                                label: label.clone(),
                                promise: 0,
                                is_promise: false,
                                settled: Some(Ok(value)),
                            });
                            Ok(json!({"started": true, "label": label}))
                        }
                    }
                }
            }
            "awaitCall" => {
                let c = client.as_mut().ok_or("awaitCall: 无 client")?;
                let idx = if let Some(label) = step.get("label").and_then(|v| v.as_str()) {
                    pending_calls.iter().position(|p| p.label == label)
                } else {
                    let index = step
                        .get("index")
                        .and_then(|v| v.as_u64())
                        .map(|x| x as usize)
                        .unwrap_or_else(|| pending_calls.len().saturating_sub(1));
                    if index < pending_calls.len() {
                        Some(index)
                    } else {
                        None
                    }
                };
                match idx {
                    None => Err(format!(
                        "awaitCall: 未找到 pending call ({})",
                        step.get("label")
                            .map(js_string_value)
                            .unwrap_or_else(|| "index".to_string())
                    )),
                    Some(k) => {
                        let p = pending_calls[k].clone();
                        let settled = if p.is_promise {
                            c.promise_state(p.promise).and_then(|s| s.settled.clone())
                        } else {
                            p.settled.clone()
                        };
                        match settled {
                            Some(Ok(v)) => Ok(v),
                            Some(Err(msg)) => Err(msg),
                            None => Err("awaitCall: promise pending".to_string()),
                        }
                    }
                }
            }
            "snapshot" => Ok(snapshot_value(&client, &ws, &rt, &pending_calls)),
            other => Err(format!("wsclient.scenario: 未知 step.op {other}")),
            }
        })();
        match outcome_res {
            Ok(v) => {
                outcome.insert("ok".to_string(), Value::Bool(true));
                outcome.insert("result".to_string(), v);
            }
            Err(msg) => {
                outcome.insert("ok".to_string(), Value::Bool(false));
                outcome.insert("error".to_string(), json!({"name": "Error", "message": msg}));
            }
        }
        step_outcomes.push(Value::Object(outcome));
    }
    let final_stats = client.as_ref().map(|c| encode_stats(&c.stats));
    // Patch snapshot stats references with final live stats (JS object ref quirk).
    for out in step_outcomes.iter_mut() {
        if out.get("op").and_then(|v| v.as_str()) == Some("snapshot") {
            if let Some(res) = out.get_mut("result").and_then(|v| v.as_object_mut()) {
                if let Some(s) = &final_stats {
                    res.insert("stats".to_string(), s.clone());
                }
            }
        }
    }
    let mut final_snap = snapshot_value(&client, &ws, &rt, &pending_calls);
    if let (Some(o), Some(s)) = (final_snap.as_object_mut(), &final_stats) {
        o.insert("stats".to_string(), s.clone());
    }
    Ok(json!({"steps": step_outcomes, "final": final_snap}))
}
