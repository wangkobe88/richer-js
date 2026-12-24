//! M4 collector-core fixture replay (matches `scripts/rust-parity/m4-collector-harness.cjs`).
//!
//! Fixtures are recorded by integration-dev with `expectId`-keyed expectations
//! encoded via `core-fixture-codec` ($jsNumber/$jsUndefined/$jsSet/$jsMap/
//! $jsBigInt/$jsThrow). This harness ports the JS sandbox op vocabulary
//! (FakeChain semantic contract/provider dispatch, FakeDb table semantics,
//! FakeFA/FakeTokenPool/FakeWebSocket/FakeScheduler) onto the Rust crates.

#![allow(dead_code)]

mod support;

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_collector::abi::{keccak256_hex, parse_biguint};
use richer_collector::cli::{parse_args, run_backfill_cli};
use richer_collector::collector::*;
use richer_collector::config::*;
use richer_collector::event_decode::*;
use richer_collector::quote_rate::*;
use richer_collector::router_events::*;
use richer_collector::sender_resolver::*;
use richer_collector::sinks::*;
use richer_collector::tick_ring::PullResult;
use richer_collector::timer_trace::TimerTrace;
use richer_collector::token_create_backfill::*;
use richer_collector::topic0::*;
use richer_collector::types::*;
use richer_collector::wss_event_writer::*;
use richer_core::jsnum;
use serde_json::{json, Map, Value};
use support::*;

const DEFAULT_START_MS: f64 = 1_760_000_000_000.0;

// ── Codec helpers ───────────────────────────────────────────────────────

fn undef() -> Value {
    json!({"$jsUndefined": true})
}

fn enc_num(x: f64) -> Value {
    if x.is_nan() {
        json!({"$jsNumber": "NaN"})
    } else if x == f64::INFINITY {
        json!({"$jsNumber": "Infinity"})
    } else if x == f64::NEG_INFINITY {
        json!({"$jsNumber": "-Infinity"})
    } else if x == 0.0 && x.is_sign_negative() {
        json!({"$jsNumber": "-0"})
    } else if x.fract() == 0.0 && x.abs() <= MAX_SAFE_INTEGER {
        Value::from(x as i64)
    } else {
        serde_json::Number::from_f64(x)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

fn enc_opt_num(x: Option<f64>) -> Value {
    match x {
        Some(v) => enc_num(v),
        None => Value::Null,
    }
}

fn enc_undefined_opt(x: Option<Value>) -> Value {
    x.unwrap_or_else(undef)
}

fn jnum_opt(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => {
            let f = jsnum::string_to_number(s);
            if f.is_nan() { None } else { Some(f) }
        }
        Value::Bool(b) => Some(if *b { 1.0 } else { 0.0 }),
        Value::Object(m) => {
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                match s {
                    "NaN" => Some(f64::NAN),
                    "Infinity" => Some(f64::INFINITY),
                    "-Infinity" => Some(f64::NEG_INFINITY),
                    "-0" => Some(-0.0),
                    _ => None,
                }
            } else if let Some(s) = m.get("$jsBigInt").and_then(|x| x.as_str()) {
                Some(jsnum::string_to_number(s))
            } else if let Some(s) = m.get("$jsUndefined") {
                let _ = s;
                None
            } else {
                None
            }
        }
        Value::Null => None,
        _ => None,
    }
}

fn jnum(v: &Value, def: f64) -> f64 {
    jnum_opt(v).unwrap_or(def)
}

fn jstr_opt(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Object(m) => m
            .get("$jsBigInt")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string()),
        _ => None,
    }
}

fn jstr(v: &Value, def: &str) -> String {
    jstr_opt(v).unwrap_or_else(|| def.to_string())
}

fn jbool_opt(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        Value::Object(m) => {
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                match s {
                    "NaN" => Some(false),
                    "-0" => Some(false),
                    _ => Some(true),
                }
            } else if m.get("$jsUndefined").is_some() {
                None
            } else {
                Some(true)
            }
        }
        Value::Null => None,
        Value::Number(n) => Some(n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false)),
        Value::String(s) => Some(!s.is_empty()),
        Value::Array(_) => Some(true),
        _ => None,
    }
}

fn jtruthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Object(m) => {
            if m.len() == 1 {
                if let Some(Value::String(s)) = m.get("$jsNumber") {
                    return !(s == "NaN" || s == "-0");
                }
                if m.get("$jsUndefined").is_some() {
                    return false;
                }
            }
            true
        }
        Value::Array(_) => true,
    }
}

fn js_num_val(v: &Value) -> f64 {
    jnum_opt(v).unwrap_or(f64::NAN)
}

fn js_string_of_val(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => jsnum::number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Value::Object(m) => {
            if m.get("$jsUndefined").is_some() {
                "undefined".to_string()
            } else if let Some(s) = m.get("$jsBigInt").and_then(|x| x.as_str()) {
                s.to_string()
            } else if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                s.to_string()
            } else {
                serde_json::to_string(v).unwrap_or_else(|_| "[object Object]".to_string())
            }
        }
        Value::Array(a) => a
            .iter()
            .map(js_string_of_val)
            .collect::<Vec<_>>()
            .join(","),
    }
}

fn deep_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::String(x), Value::String(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => x == y,
        },
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y.iter()).all(|(a, b)| deep_eq(a, b))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(k, v)| y.get(k).map(|yv| deep_eq(v, yv)).unwrap_or(false))
        }
        _ => false,
    }
}

/// Codec-aware expectation compare (tolerance for floats, strict key presence,
/// special $js* single-key markers compared structurally).
fn codec_eq(expected: &Value, actual: &Value) -> Option<String> {
    match (expected, actual) {
        (Value::Null, Value::Null) => None,
        (Value::Bool(x), Value::Bool(y)) if x == y => None,
        (Value::String(x), Value::String(y)) if x == y => None,
        (Value::Number(x), Value::Number(y)) => {
            let (a, b) = (x.as_f64().unwrap_or(f64::NAN), y.as_f64().unwrap_or(f64::NAN));
            if a == b || (a - b).abs() <= 1e-9 || (a - b).abs() <= 1e-9 * a.abs().max(b.abs()).max(1.0) {
                None
            } else {
                Some(format!("number {} != {}", x, y))
            }
        }
        (Value::Array(x), Value::Array(y)) => {
            if x.len() != y.len() {
                return Some(format!("array len {} != {}", x.len(), y.len()));
            }
            for (i, (a, b)) in x.iter().zip(y.iter()).enumerate() {
                if let Some(e) = codec_eq(a, b) {
                    return Some(format!("[{}]: {}", i, e));
                }
            }
            None
        }
        (Value::Object(x), Value::Object(y)) => {
            let xk: HashSet<&String> = x.keys().collect();
            let yk: HashSet<&String> = y.keys().collect();
            if xk != yk {
                let mut only_x: Vec<&String> = xk.difference(&yk).cloned().collect();
                let mut only_y: Vec<&String> = yk.difference(&xk).cloned().collect();
                only_x.sort();
                only_y.sort();
                return Some(format!(
                    "keys differ: only_expected={:?} only_actual={:?}",
                    only_x, only_y
                ));
            }
            let mut keys: Vec<&String> = x.keys().collect();
            keys.sort();
            for k in keys {
                if let Some(e) = codec_eq(&x[k], &y[k]) {
                    return Some(format!(".{}: {}", k, e));
                }
            }
            None
        }
        _ => Some(format!("expected {} got {}", expected, actual)),
    }
}

// ── Tagged logger / recorder ────────────────────────────────────────────

#[derive(Clone, Debug)]
struct LogRec {
    level: String,
    tag: String,
    msg: String,
}

#[derive(Clone, Default)]
struct LogStore {
    logs: Rc<RefCell<Vec<LogRec>>>,
}

impl LogStore {
    fn push(&self, level: &str, tag: &str, msg: &str) {
        self.logs.borrow_mut().push(LogRec {
            level: level.to_string(),
            tag: tag.to_string(),
            msg: msg.to_string(),
        });
    }
    fn contains(&self, needle: &str) -> bool {
        self.logs.borrow().iter().any(|l| l.msg.contains(needle))
    }
    fn error_msgs(&self) -> Vec<String> {
        self.logs
            .borrow()
            .iter()
            .filter(|l| l.level == "error")
            .map(|l| l.msg.clone())
            .collect()
    }
    fn to_json(&self) -> Value {
        Value::Array(
            self.logs
                .borrow()
                .iter()
                .map(|l| json!({"level": l.level, "tag": l.tag, "msg": l.msg}))
                .collect(),
        )
    }
}

#[derive(Clone)]
struct TaggedLogger {
    store: LogStore,
    tag: String,
}

impl Logger for TaggedLogger {
    fn info(&self, msg: &str) {
        self.store.push("info", &self.tag, msg);
    }
    fn warn(&self, msg: &str) {
        self.store.push("warn", &self.tag, msg);
    }
    fn error(&self, msg: &str) {
        self.store.push("error", &self.tag, msg);
    }
    fn debug(&self, msg: &str) {
        self.store.push("debug", &self.tag, msg);
    }
}

// ── Shared sandbox state ────────────────────────────────────────────────

#[derive(Clone)]
struct Shared {
    clock: SharedClock,
    logs: LogStore,
    env: Rc<RefCell<HashMap<String, String>>>,
    chain: Rc<RefCell<ChainState>>,
    db: Rc<RefCell<DbState>>,
    callbacks: Rc<RefCell<Vec<Value>>>,
    backfill_callbacks: Rc<RefCell<Vec<Value>>>,
    backfill_calls: Rc<RefCell<Vec<Value>>>,
    resolver_pushed: Rc<RefCell<Vec<Value>>>,
    hooks: Rc<RefCell<Vec<Value>>>,
    hook_order: Rc<RefCell<Vec<Value>>>,
    stop_log: Rc<RefCell<Vec<Value>>>,
    rows_pushed: Rc<RefCell<Vec<Value>>>,
    timer_errors: Rc<RefCell<Vec<Value>>>,
    unhandled: Rc<RefCell<Vec<Value>>>,
    extra_sleep_calls: Rc<RefCell<Vec<Value>>>,
    wss_stub_calls: Rc<RefCell<Vec<Value>>>,
    ws_auto_rules: Rc<RefCell<Vec<WssRule>>>,
    ws_auto_deferred: Rc<RefCell<HashMap<String, Value>>>,
    ws_auto_pending: Rc<RefCell<Vec<Value>>>,
    /// Collector index that owns the currently-sending WS (if any).
    ws_current: Rc<RefCell<Option<usize>>>,
    after_collector_pause: Rc<RefCell<Vec<Value>>>,
    pending_wss_frames: Rc<RefCell<Vec<PendingFrame>>>,
    wss_deferred: Rc<RefCell<HashMap<String, (usize, Value)>>>,
    ws_instances_history: Rc<RefCell<Vec<Value>>>,
    writer: Rc<RefCell<Option<Rc<RefCell<WssEventWriter>>>>> ,
    order_log: Rc<RefCell<Option<Vec<Value>>>>,
    host_engine: Rc<RefCell<Option<Vec<Value>>>>,
    host_callbacks: Rc<RefCell<bool>>,
    resolver: Rc<RefCell<Option<Rc<RefCell<SenderResolver>>>>>,
    extra_lock: Rc<RefCell<()>>,
    bridge_seq: Rc<RefCell<u64>>,
    bridge_pending: Rc<RefCell<Vec<BridgePending>>>,
}

impl Shared {
    fn env_config(&self) -> EnvConfig {
        let m = self.env.borrow();
        let owned: Vec<(String, String)> = m
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let pairs: Vec<(&str, &str)> = owned
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        EnvConfig::from_pairs(&pairs)
    }
    fn now(&self) -> f64 {
        self.clock.now_ms()
    }
}

#[derive(Clone)]
struct PendingFrame {
    due_ms: f64,
    collector_idx: usize,
    frame: Value,
}

// ── FakeChain semantic rules ────────────────────────────────────────────

#[derive(Clone, Debug)]
struct RuleMatch {
    method: Option<String>,
    to: Option<String>,
    url_index: Option<usize>,
    url_contains: Option<String>,
    args: Option<Value>,
    params: Option<Value>,
    arg0: Option<Value>,
    block_number: Option<f64>,
    from_block: Option<f64>,
    to_block: Option<f64>,
    tx_hash: Option<String>,
}

#[derive(Clone, Debug, Default)]
struct RuleEntry {
    response: Option<Value>,
    response_present: bool,
    error: Option<Value>,
    defer: Option<String>,
    delay_ms: Option<f64>,
}

#[derive(Clone, Debug)]
struct ChainRule {
    m: RuleMatch,
    response: Option<Value>,
    response_present: bool,
    error: Option<Value>,
    sequence: Option<Vec<RuleEntry>>,
    times: Option<i64>,
    max_uses: Option<i64>,
    defer: Option<String>,
    used: i64,
}

impl ChainRule {
    fn pick(&self) -> RuleEntry {
        if let Some(seq) = &self.sequence {
            if seq.is_empty() {
                return RuleEntry::default();
            }
            let idx = ((self.used - 1).max(0) as usize).min(seq.len() - 1);
            return seq[idx].clone();
        }
        RuleEntry {
            response: self.response.clone(),
            response_present: self.response_present,
            error: self.error.clone(),
            defer: self.defer.clone(),
            delay_ms: None,
        }
    }
}

#[derive(Clone, Debug, Default)]
struct CallCtx {
    kind: String,
    channel: String,
    method: String,
    to: Option<String>,
    args: Option<Value>,
    params: Option<Value>,
    url_index: usize,
    url_host: String,
    url: String,
}

#[derive(Clone, Debug)]
struct ProviderInfo {
    idx: usize,
    url: String,
    network: Option<Value>,
    options: Option<Value>,
}

#[derive(Default)]
struct ChainState {
    rules: Vec<ChainRule>,
    wss_rules: Vec<WssRule>,
    calls: Vec<Value>,
    providers: Vec<ProviderInfo>,
    role_provider: HashMap<String, usize>,
    active_backfill_provider: Option<usize>,
    pub deferred: HashMap<String, Value>,
    destroyed_providers: Vec<usize>,
    /// Queue of raw WSS frames emitted by the collector (drained by harness).
    pub outgoing_delivered: usize,
}

fn parse_match(v: &Value) -> RuleMatch {
    let g = |k: &str| v.get(k).cloned();
    RuleMatch {
        method: g("method").and_then(|x| x.as_str().map(|s| s.to_string())),
        to: g("to").and_then(|x| x.as_str().map(|s| s.to_string())),
        url_index: g("urlIndex").and_then(|x| jnum_opt(&x)).map(|x| x as usize),
        url_contains: g("urlContains").and_then(|x| x.as_str().map(|s| s.to_string())),
        args: g("args"),
        params: g("params"),
        arg0: g("arg0"),
        block_number: g("blockNumber").and_then(|x| jnum_opt(&x)),
        from_block: g("fromBlock").and_then(|x| jnum_opt(&x)),
        to_block: g("toBlock").and_then(|x| jnum_opt(&x)),
        tx_hash: g("txHash").and_then(|x| x.as_str().map(|s| s.to_string())),
    }
}

fn parse_rule_entry(v: &Value) -> RuleEntry {
    if let Some(o) = v.as_object() {
        RuleEntry {
            response_present: o.contains_key("response"),
            response: o.get("response").cloned(),
            error: o.get("error").cloned(),
            defer: o.get("defer").and_then(|x| x.as_str().map(|s| s.to_string())),
            delay_ms: o.get("delayMs").and_then(|x| jnum_opt(&x)),
        }
    } else {
        RuleEntry {
            response_present: true,
            response: Some(v.clone()),
            error: None,
            defer: None,
            delay_ms: None,
        }
    }
}

impl ChainState {
    fn add_rule(&mut self, op: &Value, fail: bool) {
        let m = parse_match(op.get("match").unwrap_or(op));
        let seq = op.get("sequence").and_then(|s| s.as_array()).map(|arr| {
            arr.iter().map(parse_rule_entry).collect::<Vec<_>>()
        });
        let error = if fail {
            Some(
                op.get("error")
                    .cloned()
                    .unwrap_or_else(|| json!(op.get("message").and_then(|x| x.as_str()).unwrap_or("rpc fail"))),
            )
        } else {
            op.get("error").cloned()
        };
        let response_present = op.get("response").is_some();
        self.rules.push(ChainRule {
            m,
            response: op.get("response").cloned(),
            response_present,
            error,
            sequence: seq,
            times: op.get("times").and_then(|x| jnum_opt(&x)).map(|x| x as i64),
            max_uses: op.get("maxUses").and_then(|x| jnum_opt(&x)).map(|x| x as i64),
            defer: op.get("defer").and_then(|x| x.as_str().map(|s| s.to_string())),
            used: 0,
        });
    }

    fn register_provider(&mut self, role: &str, url: &str, network: Option<Value>, options: Option<Value>) -> usize {
        if let Some(idx) = self.role_provider.get(role) {
            return *idx;
        }
        let idx = self.providers.len();
        self.providers.push(ProviderInfo {
            idx,
            url: url.to_string(),
            network,
            options,
        });
        self.role_provider.insert(role.to_string(), idx);
        idx
    }

    fn ensure_role_provider<'a>(&mut self, role: &'a str, url: &str, network: Option<Value>, options: Option<Value>) -> usize {
        self.register_provider(role, url, network, options)
    }

    fn call_number(v: &Value) -> f64 {
        match v {
            Value::String(s) => jsnum::string_to_number(s),
            _ => jnum(v, f64::NAN),
        }
    }

    fn hex_or_num(v: &Value) -> f64 {
        match v {
            Value::String(s) => {
                if s.starts_with("0x") || s.starts_with("0X") {
                    jsnum::string_to_number(s)
                } else {
                    jsnum::string_to_number(s)
                }
            }
            _ => jnum(v, f64::NAN),
        }
    }

    fn matches(&self, rule: &ChainRule, call: &CallCtx) -> bool {
        let m = &rule.m;
        if let Some(method) = &m.method {
            if method != &call.method {
                return false;
            }
        }
        if let Some(to) = &m.to {
            let actual = call.to.as_deref().unwrap_or("");
            if to.to_lowercase() != actual.to_lowercase() {
                return false;
            }
        }
        if let Some(ui) = m.url_index {
            if ui != call.url_index {
                return false;
            }
        }
        if let Some(uc) = &m.url_contains {
            if !call.url.contains(uc) {
                return false;
            }
        }
        if let Some(a) = &m.args {
            let actual = call.args.clone().unwrap_or_else(|| json!([]));
            if !deep_eq(a, &actual) {
                return false;
            }
        }
        if let Some(p) = &m.params {
            let actual = call.params.clone().unwrap_or_else(|| json!([]));
            if !deep_eq(p, &actual) {
                return false;
            }
        }
        if let Some(a0) = &m.arg0 {
            let actual = match &call.kind as &str {
                "contract" => call
                    .args
                    .as_ref()
                    .and_then(|a| a.as_array())
                    .and_then(|a| a.first())
                    .cloned()
                    .unwrap_or_else(undef),
                _ => call
                    .params
                    .as_ref()
                    .and_then(|a| a.as_array())
                    .and_then(|a| a.first())
                    .cloned()
                    .unwrap_or_else(undef),
            };
            if !deep_eq(a0, &actual) {
                return false;
            }
        }
        if let Some(bn) = m.block_number {
            if call.method == "getBlock" {
                let actual = call
                    .params
                    .as_ref()
                    .and_then(|p| p.as_array())
                    .and_then(|a| a.first())
                    .map(Self::call_number)
                    .unwrap_or(f64::NAN);
                if actual != bn {
                    return false;
                }
            } else if call.method == "eth_getBlockByNumber" {
                let actual = call
                    .params
                    .as_ref()
                    .and_then(|p| p.as_array())
                    .and_then(|a| a.first())
                    .map(Self::call_number)
                    .unwrap_or(f64::NAN);
                if actual != bn {
                    return false;
                }
            } else {
                return false;
            }
        }
        if m.from_block.is_some() || m.to_block.is_some() {
            let first = call
                .params
                .as_ref()
                .and_then(|p| p.as_array())
                .and_then(|a| a.first())
                .cloned()
                .unwrap_or(Value::Null);
            let f = match first.as_object() {
                Some(o) => o,
                None => return false,
            };
            if let Some(fb) = m.from_block {
                let actual = f
                    .get("fromBlock")
                    .or_else(|| f.get("from_block"))
                    .map(Self::call_number)
                    .unwrap_or(f64::NAN);
                if actual != fb {
                    return false;
                }
            }
            if let Some(tb) = m.to_block {
                let actual = f
                    .get("toBlock")
                    .or_else(|| f.get("to_block"))
                    .map(Self::call_number)
                    .unwrap_or(f64::NAN);
                if actual != tb {
                    return false;
                }
            }
        }
        if let Some(th) = &m.tx_hash {
            let actual = call
                .params
                .as_ref()
                .and_then(|p| p.as_array())
                .and_then(|a| a.first())
                .map(js_string_of_val)
                .unwrap_or_default();
            if actual.to_lowercase() != th.to_lowercase() {
                return false;
            }
        }
        true
    }

    fn dispatch(&mut self, call: CallCtx) -> Result<Value, String> {
        // record call exactly like JS FakeChain.dispatch
        self.calls.push(json!({
            "kind": call.kind,
            "channel": call.channel,
            "method": call.method,
            "to": call.to.clone().map(Value::String).unwrap_or_else(undef),
            "args": call.args.clone().unwrap_or_else(undef),
            "params": call.params.clone().unwrap_or_else(undef),
            "urlIndex": call.url_index,
            "urlHost": call.url_host,
        }));
        let mut found: Option<usize> = None;
        for (i, r) in self.rules.iter().enumerate() {
            if let Some(t) = r.times {
                if r.used >= t {
                    continue;
                }
            }
            if let Some(m) = r.max_uses {
                if r.used >= m {
                    continue;
                }
            }
            if self.matches(r, &call) {
                found = Some(i);
                break;
            }
        }
        let idx = match found {
            Some(i) => i,
            None => {
                return Err(format!(
                    "[fake-chain] 未匹配 RPC 规则: {}.{}{}",
                    call.kind,
                    call.method,
                    call.to
                        .as_ref()
                        .filter(|s| !s.is_empty())
                        .map(|s| format!(" to={}", s))
                        .unwrap_or_default()
                ))
            }
        };
        self.rules[idx].used += 1;
        let entry = self.rules[idx].pick();
        if let Some(key) = entry.defer {
            // Sync core cannot suspend; record deferred key and fail loudly.
            self.deferred.insert(key.clone(), Value::Null);
            return Err(format!("__deferred__:{}", key));
        }
        if let Some(err) = entry.error {
            let msg = match &err {
                Value::String(s) => s.clone(),
                Value::Object(o) => o
                    .get("message")
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| serde_json::to_string(&err).unwrap_or_default()),
                _ => serde_json::to_string(&err).unwrap_or_default(),
            };
            return Err(msg);
        }
        if entry.response_present {
            Ok(entry.response.unwrap_or(Value::Null))
        } else {
            Ok(undef())
        }
    }
}

// ── Semantic ChainRpc adapter ───────────────────────────────────────────

struct ChainRpcView {
    shared: Shared,
    platform: Platform,
    tm2: String,
    portal: String,
    ensured_pcs: bool,
    pcs_idx: usize,
    helper_idx: Option<usize>,
    bnb_idx: Option<usize>,
}

impl ChainRpcView {
    fn dataseed() -> &'static str {
        "https://bsc-dataseed1.binance.org/"
    }
    fn helper_url(&self) -> String {
        resolve_ankr_http_from_env(&self.shared.env_config()).unwrap_or_else(|| Self::dataseed().to_string())
    }
    fn backfill_url(&self) -> String {
        resolve_ankr_http_from_env(&self.shared.env_config()).unwrap_or_else(|| Self::dataseed().to_string())
    }
    fn ensure_pcs(&mut self) -> (usize, Option<usize>) {
        if self.ensured_pcs {
            return (self.pcs_idx, self.helper_idx);
        }
        let mut ch = self.shared.chain.borrow_mut();
        let pcs = ch.providers.len();
        let url = Self::dataseed().to_string();
        let helper_url = self.helper_url();
        match self.platform {
            Platform::Fourmeme => {
                ch.providers.push(ProviderInfo {
                    idx: pcs,
                    url: url.clone(),
                    network: Some(enc_num(56.0)),
                    options: Some(json!({"batchMaxCount": 1})),
                });
                ch.providers.push(ProviderInfo {
                    idx: pcs + 1,
                    url: helper_url,
                    network: Some(enc_num(56.0)),
                    options: Some(json!({"batchMaxCount": 1})),
                });
                self.ensured_pcs = true;
                self.pcs_idx = pcs;
                self.helper_idx = Some(pcs + 1);
                (pcs, Some(pcs + 1))
            }
            Platform::Flap => {
                ch.providers.push(ProviderInfo {
                    idx: pcs,
                    url,
                    network: None,
                    options: None,
                });
                self.ensured_pcs = true;
                self.pcs_idx = pcs;
                self.helper_idx = None;
                (pcs, None)
            }
        }
    }

    fn bnb_provider(&mut self) -> usize {
        if let Some(i) = self.bnb_idx {
            return i;
        }
        let mut ch = self.shared.chain.borrow_mut();
        let idx = ch.providers.len();
        ch.providers.push(ProviderInfo {
            idx,
            url: Self::dataseed().to_string(),
            network: None,
            options: None,
        });
        self.bnb_idx = Some(idx);
        idx
    }
    fn provider_url(&self, idx: usize) -> String {
        let ch = self.shared.chain.borrow();
        ch.providers
            .get(idx)
            .map(|p| p.url.clone())
            .unwrap_or_else(|| Self::dataseed().to_string())
    }
    fn contract_call(
        &self,
        method: &str,
        to: &str,
        args: Vec<Value>,
        url_idx: usize,
    ) -> Result<Value, String> {
        let url = self.provider_url(url_idx);
        let ctx = CallCtx {
            kind: "contract".to_string(),
            channel: method.to_string(),
            method: method.to_string(),
            to: Some(to.to_lowercase()),
            args: Some(Value::Array(args)),
            params: None,
            url_index: url_idx,
            url_host: host_from_url(&url),
            url,
        };
        self.shared.chain.borrow_mut().dispatch(ctx)
    }
    fn provider_call(
        &self,
        channel: &str,
        method: &str,
        params: Vec<Value>,
        url_idx: usize,
    ) -> Result<Value, String> {
        let url = self.provider_url(url_idx);
        let ctx = CallCtx {
            kind: "provider".to_string(),
            channel: channel.to_string(),
            method: method.to_string(),
            to: None,
            args: None,
            params: Some(Value::Array(params)),
            url_index: url_idx,
            url_host: host_from_url(&url),
            url,
        };
        self.shared.chain.borrow_mut().dispatch(ctx)
    }
}

fn host_from_url(u: &str) -> String {
    let without = match u.find("://") {
        Some(p) => &u[p + 3..],
        None => u,
    };
    without
        .split('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string()
}

fn json_bigint_or_dec(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(normalize_bigint_string(s)),
        Value::Number(n) => Some(normalize_bigint_string(&jsnum::number_to_string(
            n.as_f64().unwrap_or(0.0),
        ))),
        Value::Object(m) => m
            .get("$jsBigInt")
            .and_then(|x| x.as_str())
            .map(|s| normalize_bigint_string(s)),
        _ => None,
    }
}

impl ChainRpc for ChainRpcView {
    fn ensure_pcs_providers(&mut self) {
        let _ = self.ensure_pcs();
    }
    fn helper_get_token_info(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String> {
        let (_pcs, helper) = self.ensure_pcs();
        let helper = helper.unwrap_or(0);
        let mut args = vec![Value::String(token.to_string())];
        if let Some(b) = block_tag {
            args.push(json!({"blockTag": b}));
        }
        let resp = self.contract_call("getTokenInfo", TOKEN_MANAGER_HELPER3, args, helper)?;
        let get = |name: &str, idx: usize| -> Option<Value> {
            match &resp {
                Value::Object(o) => o.get(name).cloned(),
                Value::Array(a) => a.get(idx).cloned(),
                _ => None,
            }
        };
        if resp.is_null() {
            return Err("Cannot read properties of null (reading 'tokenManager')".into());
        }
        let val = |name: &str, idx: usize| -> String {
            get(name, idx).map(|v| js_string_of_val(&v)).unwrap_or_default()
        };
        Ok(HelperTokenInfo {
            version: val("version", 0),
            token_manager: val("tokenManager", 1),
            quote: val("quote", 2),
            last_price: val("lastPrice", 3),
            trading_fee_rate: val("tradingFeeRate", 4),
            min_trading_fee: val("minTradingFee", 5),
            launch_time: val("launchTime", 6),
            offers: val("offers", 7),
            max_offers: val("maxOffers", 8),
            funds: val("funds", 9),
            max_funds: val("maxFunds", 10),
            liquidity_added: jbool_opt(&get("liquidityAdded", 11).unwrap_or(Value::Bool(false)))
                .unwrap_or(false),
        })
    }

    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call(
            "_tokenInfos",
            &self.tm2.clone(),
            vec![Value::String(token.to_string())],
            pcs,
        )?;
        if resp.is_null() {
            return Err("Cannot read properties of null".into());
        }
        let get = |name: &str, idx: usize| -> Option<Value> {
            match &resp {
                Value::Object(o) => o.get(name).cloned(),
                Value::Array(a) => a.get(idx).cloned(),
                _ => None,
            }
        };
        Ok(Tm2TokenInfo {
            base: get("base", 0).map(|v| js_string_of_val(&v)).unwrap_or_default(),
            quote: get("quote", 1).map(|v| js_string_of_val(&v)).unwrap_or_default(),
            max_raising_wei: get("maxRaising", 5)
                .and_then(|v| json_bigint_or_dec(&v))
                .unwrap_or_else(|| "0".to_string()),
        })
    }

    fn factory_get_pair(&mut self, token_a: &str, token_b: &str) -> Result<Option<String>, String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call(
            "getPair",
            PCS_V2_FACTORY,
            vec![Value::String(token_a.to_string()), Value::String(token_b.to_string())],
            pcs,
        )?;
        if !jtruthy(&resp) {
            return Ok(None);
        }
        let s = js_string_of_val(&resp);
        if s.is_empty() || s.to_lowercase() == ZERO_ADDRESS {
            Ok(None)
        } else {
            Ok(Some(s))
        }
    }

    fn pair_reserves(&mut self, pair: &str) -> Result<(String, String), String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call("getReserves", pair, vec![], pcs)?;
        let vals: Vec<Value> = match &resp {
            Value::Array(a) => a.clone(),
            Value::Object(o) => {
                if let Some(a) = o.get("reserves").and_then(|x| x.as_array()) {
                    a.clone()
                } else {
                    vec![
                        o.get("reserve0").cloned().unwrap_or(Value::Null),
                        o.get("reserve1").cloned().unwrap_or(Value::Null),
                    ]
                }
            }
            _ => vec![],
        };
        if vals.len() < 2 {
            return Err("Cannot read properties of undefined (reading '0')".into());
        }
        Ok((
            json_bigint_or_dec(&vals[0]).unwrap_or_else(|| "0".into()),
            json_bigint_or_dec(&vals[1]).unwrap_or_else(|| "0".into()),
        ))
    }

    fn pair_token0(&mut self, pair: &str) -> Result<String, String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call("token0", pair, vec![], pcs)?;
        Ok(js_string_of_val(&resp))
    }

    fn v3_factory_get_pool(
        &mut self,
        token_a: &str,
        token_b: &str,
        fee: u32,
    ) -> Result<Option<String>, String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call(
            "getPool",
            PCS_V3_FACTORY,
            vec![
                Value::String(token_a.to_string()),
                Value::String(token_b.to_string()),
                enc_num(fee as f64),
            ],
            pcs,
        )?;
        if !jtruthy(&resp) {
            return Ok(None);
        }
        let s = js_string_of_val(&resp);
        if s.is_empty() || s.to_lowercase() == ZERO_ADDRESS {
            Ok(None)
        } else {
            Ok(Some(s))
        }
    }

    fn v3_liquidity(&mut self, pool: &str) -> Result<String, String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call("liquidity", pool, vec![], pcs)?;
        json_bigint_or_dec(&resp).ok_or_else(|| "invalid liquidity value".to_string())
    }

    fn v3_slot0_token0(&mut self, pool: &str) -> Result<V3Slot0, String> {
        let (pcs, _) = self.ensure_pcs();
        // JS Promise.all([slot0(), token0()]) emits slot0 then token0 dispatches.
        let slot = self.contract_call("slot0", pool, vec![], pcs);
        let tok = self.contract_call("token0", pool, vec![], pcs);
        let slot = slot?;
        let tok = tok?;
        let sqrt = match &slot {
            Value::Object(o) => o.get("sqrtPriceX96").cloned().unwrap_or(Value::Null),
            Value::Array(a) => a.first().cloned().unwrap_or(Value::Null),
            _ => Value::Null,
        };
        Ok(V3Slot0 {
            sqrt_price_x96: json_bigint_or_dec(&sqrt).unwrap_or_else(|| "0".into()),
            token0: js_string_of_val(&tok),
        })
    }

    fn erc20_decimals(&mut self, token: &str) -> Result<f64, String> {
        let (pcs, _) = self.ensure_pcs();
        let resp = self.contract_call("decimals", token, vec![], pcs)?;
        if let Some(b) = json_bigint_or_dec(&resp) {
            Ok(jsnum::string_to_number(&b))
        } else {
            Err("invalid decimals".into())
        }
    }

    fn router_get_amounts_out(
        &mut self,
        amount_in: &str,
        path: &[String],
    ) -> Result<Vec<String>, String> {
        let is_bnb_usd = path.len() == 2 && path[0] == WBNB_BSC && path[1] == USDT_BSC;
        let idx = if is_bnb_usd {
            self.bnb_provider()
        } else {
            self.ensure_pcs().0
        };
        let args = vec![
            json!({"$jsBigInt": normalize_bigint_string(amount_in)}),
            Value::Array(path.iter().map(|p| Value::String(p.clone())).collect()),
        ];
        let resp = self.contract_call("getAmountsOut", PANCAKE_V2_ROUTER, args, idx)?;
        match resp {
            Value::Array(a) => Ok(a
                .iter()
                .map(|v| json_bigint_or_dec(v).unwrap_or_else(|| "0".into()))
                .collect()),
            Value::Null => Err("Cannot read properties of null (reading 'length')".into()),
            _ => Err("invalid getAmountsOut result".into()),
        }
    }

    fn get_block_number(&mut self) -> Result<u64, String> {
        let idx = {
            let mut ch = self.shared.chain.borrow_mut();
            let url = self.backfill_url();
            let idx = ch.providers.len();
            ch.providers.push(ProviderInfo {
                idx,
                url: url.clone(),
                network: Some(enc_num(56.0)),
                options: Some(json!({"batchMaxCount": 1})),
            });
            ch.active_backfill_provider = Some(idx);
            idx
        };
        let resp = self.provider_call("getBlockNumber", "getBlockNumber", vec![], idx)?;
        let n = ChainState::call_number(&resp);
        if !n.is_finite() || n < 0.0 {
            return Err("invalid blockNumber".into());
        }
        Ok(n as u64)
    }

    fn get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let idx = {
            let ch = self.shared.chain.borrow();
            match ch.active_backfill_provider {
                Some(i) => i,
                None => {
                    drop(ch);
                    let mut ch = self.shared.chain.borrow_mut();
                    let url = self.backfill_url();
                    let i = ch.providers.len();
                    ch.providers.push(ProviderInfo {
                        idx: i,
                        url,
                        network: Some(enc_num(56.0)),
                        options: Some(json!({"batchMaxCount": 1})),
                    });
                    ch.active_backfill_provider = Some(i);
                    i
                }
            }
        };
        let filter = json!({
            "address": addresses.iter().map(|a| Value::String(a.clone())).collect::<Vec<_>>(),
            "fromBlock": from_block,
            "toBlock": to_block,
            "topics": [topic0],
        });
        let resp = self.provider_call("getLogs", "getLogs", vec![filter], idx)?;
        parse_log_array(resp)
    }

    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let idx = {
            let ch = self.shared.chain.borrow();
            match ch.active_backfill_provider {
                Some(i) => i,
                None => {
                    drop(ch);
                    let mut ch = self.shared.chain.borrow_mut();
                    let url = self.backfill_url();
                    let i = ch.providers.len();
                    ch.providers.push(ProviderInfo {
                        idx: i,
                        url,
                        network: Some(enc_num(56.0)),
                        options: Some(json!({"batchMaxCount": 1})),
                    });
                    ch.active_backfill_provider = Some(i);
                    i
                }
            }
        };
        let filter = json!({
            "address": address,
            "fromBlock": from_block,
            "toBlock": to_block,
            "topics": [topic0],
        });
        let resp = self.provider_call("getLogs", "getLogs", vec![filter], idx)?;
        parse_log_array(resp)
    }

    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        let idx = {
            let ch = self.shared.chain.borrow();
            match ch.active_backfill_provider {
                Some(i) => i,
                None => {
                    drop(ch);
                    let mut ch = self.shared.chain.borrow_mut();
                    let url = self.backfill_url();
                    let i = ch.providers.len();
                    ch.providers.push(ProviderInfo {
                        idx: i,
                        url,
                        network: Some(enc_num(56.0)),
                        options: Some(json!({"batchMaxCount": 1})),
                    });
                    ch.active_backfill_provider = Some(i);
                    i
                }
            }
        };
        let resp = self.provider_call("getBlock", "getBlock", vec![enc_num(block as f64)], idx)?;
        if resp.is_null() {
            return Ok(None);
        }
        if let Some(Value::Object(_)) = Some(&resp) {
            let ts_v = resp.get("timestamp").cloned().unwrap_or(Value::Null);
            if ts_v.is_null() || matches!(ts_v, Value::Object(ref m) if m.get("$jsUndefined").is_some()) {
                return Err("Cannot read properties of undefined (reading 'timestamp')".into());
            }
            let ts = ChainState::call_number(&ts_v);
            if !ts.is_finite() {
                return Err("block timestamp NaN".into());
            }
            Ok(Some(ts))
        } else {
            Err("block shape invalid".into())
        }
    }
}

fn parse_log_array(resp: Value) -> Result<Vec<RawLog>, String> {
    match resp {
        Value::Array(a) => Ok(a.iter().map(RawLog::from_value).collect()),
        Value::Null => Err("Cannot read properties of null (reading 'filter')".into()),
        other => Err(format!("invalid getLogs result: {}", other)),
    }
}

// ── FakeDb (JS FakeDb semantics) ────────────────────────────────────────

#[derive(Clone, Debug)]
struct DbSelectCanned {
    table: String,
    filters: Option<Value>,
    in_filters: Option<Value>,
    rows: Option<Value>,
    error: Option<Value>,
    times: Option<i64>,
    used: i64,
}

#[derive(Clone, Debug)]
struct DbErrorRule {
    table: String,
    op: Option<String>,
    error: Option<Value>,
    times: Option<i64>,
    match_rows: Option<Value>,
    used: i64,
}

#[derive(Default)]
struct DbState {
    tables: HashMap<String, Vec<Value>>,
    next_id: i64,
    pub writes: Vec<Value>,
    pub queries: Vec<Value>,
    fail_tables: HashMap<String, Value>,
    insert_rules: Vec<DbErrorRule>,
    upsert_rules: Vec<DbErrorRule>,
    select_canned: Vec<DbSelectCanned>,
}

fn db_filter_val(v: &Value) -> Value {
    v.clone()
}

impl DbState {
    fn new() -> Self {
        let mut s = Self::default();
        s.next_id = 1;
        s
    }
    fn seed(&mut self, table: &str, rows: &[Value]) {
        let arr = self.tables.entry(table.to_string()).or_default();
        for r in rows {
            let mut row = r.clone();
            if let Some(o) = row.as_object_mut() {
                if !o.contains_key("id") {
                    o.insert("id".into(), Value::from(self.next_id));
                    self.next_id += 1;
                } else if let Some(id) = o.get("id").and_then(|x| jnum_opt(x)) {
                    if id >= self.next_id as f64 {
                        self.next_id = id as i64 + 1;
                    }
                }
            }
            arr.push(row);
        }
    }
    fn next_error(
        rules: &mut Vec<DbErrorRule>,
        op: &str,
        table: &str,
        rows: Option<&[Value]>,
    ) -> Option<Option<Value>> {
        for r in rules.iter_mut() {
            if r.table != table && r.table != "*" {
                continue;
            }
            if let Some(o) = &r.op {
                if o != op {
                    continue;
                }
            }
            if let Some(t) = r.times {
                if r.used >= t {
                    continue;
                }
            }
            if let Some(mr) = &r.match_rows {
                let field = mr.get("field").and_then(|f| f.as_str()).unwrap_or("");
                let hit = match rows {
                    None => false,
                    Some(rs) => rs.iter().any(|row| {
                        if let Some(eq) = mr.get("equals") {
                            row.get(field).map(|v| deep_eq(v, eq)).unwrap_or(false)
                        } else if let Some(neq) = mr.get("notEquals") {
                            !row.get(field).map(|v| deep_eq(v, neq)).unwrap_or(false)
                        } else {
                            row.get(field).is_some()
                        }
                    }),
                };
                if !hit {
                    continue;
                }
            }
            r.used += 1;
            return Some(r.error.clone());
        }
        None
    }
    fn exec(
        &mut self,
        op: &str,
        table: &str,
        columns: Option<&[String]>,
        filters: &[DbFilter],
        order: Option<&(String, bool)>,
        limit: Option<usize>,
        opts: Option<&Value>,
        rows_in: Option<&[Value]>,
    ) -> Result<Vec<Value>, DbError> {
        self.queries.push(json!({
            "table": table,
            "op": op,
            "columns": match columns {
                Some(c) => Value::String(c.join(", ")),
                None => Value::Null,
            },
            "filters": filters.iter().map(|f| match f {
                DbFilter::Eq(c, v) => json!({"type":"eq","col":c,"val":v,"vals":undef()}),
                DbFilter::In(c, vals) => json!({"type":"in","col":c,"vals":vals}),
                DbFilter::Gt(c, v) => json!({"type":"gt","col":c,"val":v,"vals":undef()}),
            }).collect::<Vec<_>>(),
            "order": order.map(|(c, asc)| json!({"col": c, "ascending": asc})).unwrap_or(Value::Null),
            "limit": limit.map(|n| enc_num(n as f64)).unwrap_or(Value::Null),
            "opts": opts.cloned().unwrap_or(Value::Null),
        }));
        if let Some(f) = self.fail_tables.get(table).or_else(|| self.fail_tables.get("*")).cloned() {
            return Err(db_error_from_value(&f));
        }
        if op == "insert" || op == "upsert" {
            let rules = if op == "insert" {
                &mut self.insert_rules
            } else {
                &mut self.upsert_rules
            };
            let mut found = Self::next_error(rules, op, table, rows_in);
            if found.is_none() && op == "insert" {
                found = Self::next_error(&mut self.insert_rules, "insert", "*", rows_in);
            }
            if found.is_none() && op == "upsert" {
                found = Self::next_error(&mut self.upsert_rules, "upsert", "*", rows_in);
            }
            if let Some(err) = found {
                if let Some(e) = err {
                    if !e.is_null() && !is_undef_marker(&e) {
                        let db_err = db_error_from_value(&e);
                        let err_obj = if e.is_string() {
                            json!({"message": e})
                        } else {
                            e.clone()
                        };
                        self.writes.push(json!({
                            "table": table,
                            "op": op,
                            "opts": opts.cloned().unwrap_or(Value::Null),
                            "rows": rows_in.unwrap_or(&[]).to_vec(),
                            "error": err_obj,
                            "ok": false,
                        }));
                        return Err(db_err);
                    }
                }
            }
            let mut rows = rows_in.unwrap_or(&[]).to_vec();
            for r in rows.iter_mut() {
                if let Some(o) = r.as_object_mut() {
                    if !o.contains_key("id") {
                        o.insert("id".into(), Value::from(self.next_id));
                        self.next_id += 1;
                    }
                }
            }
            let arr = self.tables.entry(table.to_string()).or_default();
            if op == "upsert" {
                let conflict_cols: Vec<String> = opts
                    .and_then(|o| o.get("onConflict").or_else(|| o.get("on_conflict")))
                    .and_then(|x| x.as_str())
                    .map(|s| s.split(',').map(|c| c.trim().to_string()).collect())
                    .unwrap_or_default();
                let ignore = opts
                    .and_then(|o| o.get("ignoreDuplicates").or_else(|| o.get("ignore_duplicates")))
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false);
                for r in rows.iter() {
                    let existing = if !conflict_cols.is_empty() {
                        arr.iter().position(|x| {
                            conflict_cols.iter().all(|k| {
                                x.get(k).map(|v| deep_eq(v, r.get(k).unwrap_or(&Value::Null)))
                                    == Some(true)
                            })
                        })
                    } else {
                        None
                    };
                    if let Some(pos) = existing {
                        if !ignore {
                            arr[pos] = r.clone();
                        }
                    } else {
                        arr.push(r.clone());
                    }
                }
            } else {
                arr.extend(rows.iter().cloned());
            }
            self.writes.push(json!({"table": table, "op": op, "opts": opts.cloned().unwrap_or(Value::Null), "rows": rows, "ok": true}));
            return Ok(Vec::new());
        }
        // select
        let canned_pos = self.select_canned.iter().position(|c| {
            if c.table != table {
                return false;
            }
            if let Some(t) = c.times {
                if c.used >= t {
                    return false;
                }
            }
            if let Some(f) = &c.filters {
                if let Some(fo) = f.as_object() {
                    for (col, val) in fo {
                        let hit = filters.iter().any(|qf| match qf {
                            DbFilter::Eq(qc, qv) => qc == col && deep_eq(qv, val),
                            _ => false,
                        });
                        if !hit {
                            return false;
                        }
                    }
                    if let Some(in_f) = &c.in_filters {
                        if let Some(ifo) = in_f.as_object() {
                            for (col, vals) in ifo {
                                let hit = filters.iter().any(|qf| match qf {
                                    DbFilter::In(qc, qvals) => {
                                        qc == col
                                            && vals.as_array().map(|va| deep_eq(&Value::Array(qvals.clone()), &Value::Array(va.clone()))).unwrap_or(false)
                                    }
                                    _ => false,
                                });
                                if !hit {
                                    return false;
                                }
                            }
                        }
                    }
                }
            }
            true
        });
        if let Some(pos) = canned_pos {
            self.select_canned[pos].used += 1;
            let c = self.select_canned[pos].clone();
            if let Some(e) = c.error {
                if !e.is_null() && !matches!(e, Value::Bool(false)) {
                    return Err(db_error_from_value(&e));
                }
            }
            let rows = match c.rows {
                Some(Value::Array(a)) => a,
                _ => Vec::new(),
            };
            return Ok(rows);
        }
        let mut rows = self.tables.get(table).cloned().unwrap_or_default();
        // filters
        for f in filters {
            rows.retain(|r| match f {
                DbFilter::Eq(c, v) => r.get(c).map(|x| deep_eq(x, v)).unwrap_or(false),
                DbFilter::In(c, vals) => r
                    .get(c)
                    .map(|x| vals.iter().any(|v| deep_eq(x, v)))
                    .unwrap_or(false),
                DbFilter::Gt(c, v) => {
                    let rv = r.get(c);
                    let a = jnum_opt(v).unwrap_or(f64::NAN);
                    match rv {
                        Some(x) => jnum_opt(x).map(|b| b > a).unwrap_or(false),
                        None => false,
                    }
                }
            });
        }
        if let Some((col, asc)) = order {
            rows.sort_by(|a, b| {
                let va = a.get(col).cloned().unwrap_or(Value::Null);
                let vb = b.get(col).cloned().unwrap_or(Value::Null);
                let is_null = |v: &Value| matches!(v, Value::Null);
                let a_null = va.is_null();
                let b_null = vb.is_null();
                if a_null && b_null {
                    return std::cmp::Ordering::Equal;
                }
                // JS comparator: va===vb 0; va null -> 1; vb null -> -1; else (va>vb?1:-1)*(asc?1:-1)
                // null ALWAYS last regardless of asc.
                if a_null {
                    return std::cmp::Ordering::Greater;
                }
                if b_null {
                    return std::cmp::Ordering::Less;
                }
                let (x, y) = if col == "block_time" {
                    let tx = jsnum::string_to_number(&js_string_of_val(&va));
                    let ty = jsnum::string_to_number(&js_string_of_val(&vb));
                    (tx, ty)
                } else {
                    (jnum_opt(&va).unwrap_or(f64::NAN), jnum_opt(&vb).unwrap_or(f64::NAN))
                };
                let ord = if x == y {
                    std::cmp::Ordering::Equal
                } else if x > y {
                    std::cmp::Ordering::Greater
                } else {
                    std::cmp::Ordering::Less
                };
                if *asc { ord } else { ord.reverse() }
            });
        }
        if let Some(n) = limit {
            rows.truncate(n);
        }
        if let Some(cols) = columns {
            if cols != ["*"] {
                rows = rows
                    .into_iter()
                    .map(|r| {
                        let mut m = Map::new();
                        for c in cols {
                            m.insert(c.clone(), r.get(c).cloned().unwrap_or_else(undef));
                        }
                        Value::Object(m)
                    })
                    .collect();
            }
        }
        Ok(rows)
    }
}

fn db_error_from_value(v: &Value) -> DbError {
    if let Some(o) = v.as_object() {
        let message = o
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("db error")
            .to_string();
        let code = o.get("code").and_then(|c| c.as_str().map(|s| s.to_string()));
        DbError { code, message }
    } else if let Some(s) = v.as_str() {
        DbError::new(s)
    } else {
        DbError::new("db error")
    }
}

#[derive(Clone)]
struct DbHandle(Rc<RefCell<DbState>>);

impl DbClient for DbHandle {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        self.0
            .borrow_mut()
            .exec("insert", table, None, &[], None, None, None, Some(rows))
            .map(|_| ())
    }
    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        let opts = json!({"onConflict": on_conflict, "ignoreDuplicates": ignore_duplicates});
        self.0
            .borrow_mut()
            .exec("upsert", table, None, &[], None, None, Some(&opts), Some(rows))
            .map(|_| ())
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        let cols = if query.columns.is_empty() {
            None
        } else {
            Some(query.columns.as_slice())
        };
        self.0.borrow_mut().exec(
            "select",
            &query.table,
            cols,
            &query.filters,
            query.order.as_ref(),
            query.limit,
            None,
            None,
        )
    }
}

// ── Fake WS transport ───────────────────────────────────────────────────

#[derive(Clone, Default)]
struct WsState {
    url: Rc<RefCell<Option<String>>>,
    sent_strings: Rc<RefCell<Vec<String>>>,
    pings: Rc<RefCell<i64>>,
    closed_by: Rc<RefCell<Option<String>>>,
    connects: Rc<RefCell<i64>>,
    terminates: Rc<RefCell<i64>>,
    closes: Rc<RefCell<i64>>,
    ready_state: Rc<RefCell<u8>>,
    active: Rc<RefCell<bool>>,
}

impl WsState {
    fn snap(&self) -> Value {
        json!({
            "url": self.url.borrow().clone().map(Value::String).unwrap_or(Value::Null),
            "readyState": enc_num(*self.ready_state.borrow() as f64),
            "closedBy": self.closed_by.borrow().clone().map(Value::String).unwrap_or(Value::Null),
            "pings": enc_num(*self.pings.borrow() as f64),
            "sentCount": enc_num(self.sent_strings.borrow().len() as f64),
        })
    }
}

struct FixtureWsTransport {
    state: WsState,
    shared: Shared,
    collector_idx: Rc<RefCell<Option<usize>>>,
}

impl FixtureWsTransport {
    fn owner_idx(&self) -> usize {
        self.collector_idx.borrow().unwrap_or(0)
    }
}

impl WsTransport for FixtureWsTransport {
    fn connect(&mut self, url: &str) {
        if *self.state.active.borrow() {
            self.shared.ws_instances_history.borrow_mut().push(self.state.snap());
        }
        *self.state.url.borrow_mut() = Some(url.to_string());
        *self.state.connects.borrow_mut() += 1;
        *self.state.closed_by.borrow_mut() = None;
        *self.state.pings.borrow_mut() = 0;
        self.state.sent_strings.borrow_mut().clear();
        *self.state.ready_state.borrow_mut() = WS_CONNECTING;
        *self.state.active.borrow_mut() = true;
        self.shared
            .ws_current
            .borrow_mut()
            .replace(self.owner_idx());
    }
    fn send_text(&mut self, text: &str) {
        self.state.sent_strings.borrow_mut().push(text.to_string());
        let idx = self.owner_idx();
        on_ws_send(&self.shared, idx, text);
    }
    fn ping(&mut self) {
        *self.state.pings.borrow_mut() += 1;
    }
    fn close(&mut self) {
        *self.state.closes.borrow_mut() += 1;
        *self.state.closed_by.borrow_mut() = Some("close".to_string());
        *self.state.ready_state.borrow_mut() = WS_CLOSED;
    }
    fn terminate(&mut self) {
        *self.state.terminates.borrow_mut() += 1;
        *self.state.closed_by.borrow_mut() = Some("terminate".to_string());
        *self.state.ready_state.borrow_mut() = WS_CLOSED;
    }
}

fn make_ws_state() -> WsState {
    WsState {
        url: Rc::new(RefCell::new(None)),
        sent_strings: Rc::new(RefCell::new(Vec::new())),
        pings: Rc::new(RefCell::new(0)),
        closed_by: Rc::new(RefCell::new(None)),
        connects: Rc::new(RefCell::new(0)),
        terminates: Rc::new(RefCell::new(0)),
        closes: Rc::new(RefCell::new(0)),
        ready_state: Rc::new(RefCell::new(WS_CLOSED)),
        active: Rc::new(RefCell::new(false)),
    }
}

// ── FakeFA / FakePool / callbacks / hooks ───────────────────────────────

#[derive(Clone, Debug, Default)]
struct FaCfgState {
    outlier_tokens: HashSet<String>,
    outlier_seq: Option<Vec<bool>>,
    process_count: usize,
    price_accepted: bool,
    throw_on_apply: bool,
    throw_on_apply_msg: Option<String>,
}

impl FaCfgState {
    fn default_cfg() -> Self {
        Self {
            outlier_tokens: HashSet::new(),
            outlier_seq: None,
            process_count: 0,
            price_accepted: true,
            throw_on_apply: false,
            throw_on_apply_msg: None,
        }
    }
}

#[derive(Default)]
struct FaCalls {
    register_token: Vec<Value>,
    process_tick: Vec<Value>,
    apply_wallet_tick: Vec<Value>,
    set_launch_price: Vec<Value>,
    note_graduation: Vec<Value>,
    state: HashSet<String>,
    apply_errors: Vec<String>,
}

#[derive(Clone)]
struct FixtureFaHandle {
    cfg: Rc<RefCell<FaCfgState>>,
    calls: Rc<RefCell<FaCalls>>,
    order_log: Rc<RefCell<Option<Vec<Value>>>>,
}

impl FixtureFaHandle {
    fn new(cfg: FaCfgState, order_log: Rc<RefCell<Option<Vec<Value>>>>) -> Self {
        Self {
            cfg: Rc::new(RefCell::new(cfg)),
            calls: Rc::new(RefCell::new(FaCalls::default())),
            order_log,
        }
    }
    fn log_order(&self, token: &str, kind: &str) {
        if let Some(log) = self.order_log.borrow_mut().as_mut() {
            log.push(json!({"name": kind, "token": token}));
        }
    }
}

impl FactorSink for FixtureFaHandle {
    fn register_token(&mut self, token: &str, info: &FaRegisterInfo) {
        let mut c = self.calls.borrow_mut();
        c.state.insert(token.to_lowercase());
        c.register_token.push(json!({"args": [token, {
            "createdAtMs": info.created_at_ms,
            "totalSupply": info.total_supply,
            "name": info.name,
            "symbol": info.symbol,
            "creatorAddress": info.creator_address,
            "createTxHash": info.create_tx_hash.clone().map(Value::String).unwrap_or(Value::Null),
            "platform": info.platform,
        }]}));
    }
    fn process_tick(&mut self, tick: &FaTick, defer_wallet: bool) -> Option<FaResult> {
        let tick_json = tick.to_json_value();
        let keys: Vec<Value> = tick_json
            .as_object()
            .map(|o| o.keys().map(|k| Value::String(k.clone())).collect())
            .unwrap_or_default();
        let opts = if defer_wallet {
            json!({"deferWallet": true})
        } else {
            json!({})
        };
        self.calls.borrow_mut().process_tick.push(json!({
            "args": [tick_json.clone()],
            "keys": keys,
            "opts": opts,
        }));
        self.calls.borrow_mut().state.insert(tick.token_address.to_lowercase());
        self.log_order(&tick.token_address, "fa.processTick");
        let mut cfg = self.cfg.borrow_mut();
        let outlier = if let Some(seq) = &cfg.outlier_seq {
            let v = seq
                .get(cfg.process_count.min(seq.len().saturating_sub(1)))
                .copied()
                .unwrap_or(false);
            cfg.process_count += 1;
            v
        } else {
            cfg.outlier_tokens.contains(&tick.token_address.to_lowercase())
        };
        let accepted = cfg.price_accepted && !outlier;
        Some(FaResult {
            price_outlier: outlier,
            price_accepted: accepted,
        })
    }
    fn apply_wallet_tick(
        &mut self,
        tick: &FaWalletTick,
        include_quote_token: bool,
    ) -> Option<FaResult> {
        let tick_json = tick.to_json_value(include_quote_token);
        let keys: Vec<Value> = tick_json
            .as_object()
            .map(|o| o.keys().map(|k| Value::String(k.clone())).collect())
            .unwrap_or_default();
        self.calls.borrow_mut().apply_wallet_tick.push(json!({
            "args": [tick_json],
            "keys": keys,
            "opts": {},
        }));
        self.log_order(&tick.token_address, "fa.applyWalletTick");
        let cfg = self.cfg.borrow();
        if cfg.throw_on_apply {
            let msg = cfg
                .throw_on_apply_msg
                .clone()
                .unwrap_or_else(|| "[FA] applyWalletTick: token 无 state——价格段必须先行".to_string());
            drop(cfg);
            self.calls.borrow_mut().apply_errors.push(msg);
            return None;
        }
        drop(cfg);
        let key = tick.token_address.to_lowercase();
        if !self.calls.borrow().state.contains(&key) {
            self.calls
                .borrow_mut()
                .apply_errors
                .push(format!(
                    "[FA] applyWalletTick: token {} 无 state——价格段必须先行",
                    tick.token_address
                ));
            return None;
        }
        Some(FaResult {
            price_outlier: false,
            price_accepted: true,
        })
    }
    fn set_launch_price_bnb(&mut self, token: &str, p0: f64) {
        self.calls
            .borrow_mut()
            .set_launch_price
            .push(json!({"args": [token, enc_num(p0)]}));
    }
}

#[derive(Clone)]
struct FixturePoolHandle {
    tokens: Rc<RefCell<HashMap<String, Value>>>,
    get_token: Rc<RefCell<Vec<Value>>>,
    add_token_calls: Rc<RefCell<Vec<Value>>>,
    update_price_calls: Rc<RefCell<Vec<Value>>>,
}

impl FixturePoolHandle {
    fn new(existing: &[Value]) -> Self {
        let mut map = HashMap::new();
        for t in existing {
            let s = js_string_of_val(t);
            map.insert(s.to_lowercase(), json!({"token": s}));
        }
        Self {
            tokens: Rc::new(RefCell::new(map)),
            get_token: Rc::new(RefCell::new(Vec::new())),
            add_token_calls: Rc::new(RefCell::new(Vec::new())),
            update_price_calls: Rc::new(RefCell::new(Vec::new())),
        }
    }
}

impl TokenPoolSink for FixturePoolHandle {
    fn get_token(&mut self, token: &str, chain: &str) -> bool {
        self.get_token
            .borrow_mut()
            .push(json!({"args": [token, chain]}));
        self.tokens.borrow().contains_key(&token.to_lowercase())
    }
    fn add_token(&mut self, info: &TokenPoolAddInfo) -> bool {
        let info_json = json!({
            "token": info.token,
            "chain": info.chain,
            "platform": info.platform,
            "data_source": info.data_source,
            "name": info.name,
            "symbol": info.symbol,
            "created_at": info.created_at,
            "current_price_usd": enc_opt_num(info.current_price_usd),
            "creator_address": info.creator_address,
        });
        self.add_token_calls
            .borrow_mut()
            .push(json!({"args": [info_json.clone()]}));
        let k = info.token.to_lowercase();
        if self.tokens.borrow().contains_key(&k) {
            return false;
        }
        self.tokens.borrow_mut().insert(k, info_json);
        true
    }
    fn update_price(&mut self, token: &str, chain: &str, price_usd: f64, received_at_ms: f64) {
        self.update_price_calls.borrow_mut().push(json!({
            "args": [token, chain, enc_num(price_usd), enc_num(received_at_ms), {}],
        }));
    }
}

#[derive(Clone)]
struct FixtureCallbacksHandle {
    shared: Shared,
    enabled: Vec<String>,
    label: String,
    platform: String,
}

impl FixtureCallbacksHandle {
    fn is_enabled(&self, name: &str) -> bool {
        self.enabled.iter().any(|n| n == name)
    }
    fn push(&self, name: &str, info: &Value) {
        self.shared.callbacks.borrow_mut().push(json!({
            "name": name,
            "label": self.label,
            "args": [info],
        }));
    }
}

impl FixtureCallbacksHandle {
    fn log_order(&self, entry: Value) {
        if let Some(log) = self.shared.order_log.borrow_mut().as_mut() {
            log.push(entry);
        }
    }
    fn host_flag(&self) -> bool {
        *self.shared.host_callbacks.borrow()
    }
    fn shared_writer_enqueue(&self, kind: &str, platform: &str, info: &Value) {
        let w = match self.shared.writer.borrow().clone() {
            Some(w) => w,
            None => return,
        };
        let now = self.shared.now();
        let mut db = DbHandle(self.shared.db.clone());
        let logger = TaggedLogger {
            store: self.shared.logs.clone(),
            tag: "WssEventWriter".to_string(),
        };
        w.borrow_mut()
            .enqueue(kind, platform, info, Some(&mut db), now, &logger);
    }
}

impl Callbacks for FixtureCallbacksHandle {
    fn on_token_create(&mut self, info: &Value) {
        self.push("onTokenCreate", info);
        if self.host_flag() {
            self.log_order(json!({"name": "callback.onTokenCreate", "platform": self.platform}));
            self.shared_writer_enqueue("token_create", &self.platform, info);
            let mut hg = self.shared.host_engine.borrow_mut();
            let arr = hg.get_or_insert_with(Vec::new);
            arr.push(json!({"kind": "token_create", "platform": self.platform, "info": info}));
            self.log_order(json!({"name": "engine.onTokenCreate", "platform": self.platform}));
        } else {
            self.log_order(json!({
                "name": "callback.onTokenCreate",
                "platform": self.platform,
                "args": undef(),
            }));
        }
    }
    fn on_tick(&mut self, info: &Value) {
        self.push("onTick", info);
        self.log_order(json!({
            "name": "callback.onTick",
            "platform": self.platform,
            "args": [info],
        }));
    }
    fn on_graduation(&mut self, info: &Value) {
        self.push("onGraduation", info);
        if self.host_flag() {
            self.log_order(json!({"name": "callback.onGraduation", "platform": self.platform}));
            self.shared_writer_enqueue("graduation", &self.platform, info);
            let mut hg = self.shared.host_engine.borrow_mut();
            let arr = hg.get_or_insert_with(Vec::new);
            arr.push(json!({"kind": "graduation", "platform": self.platform, "info": info}));
            self.log_order(json!({"name": "engine.onGraduation", "platform": self.platform}));
        } else {
            self.log_order(json!({
                "name": "callback.onGraduation",
                "platform": self.platform,
                "args": undef(),
            }));
        }
    }
    fn on_quote_set(&mut self, info: &Value) {
        self.push("onQuoteSet", info);
        if self.host_flag() {
            self.log_order(json!({"name": "callback.onQuoteSet", "platform": self.platform}));
            if self.platform == "flap" {
                self.shared_writer_enqueue("token_quote_set", &self.platform, info);
            }
            self.log_order(json!({"name": "engine.onQuoteSet_enqueue_only", "platform": self.platform}));
        } else {
            self.log_order(json!({
                "name": "callback.onQuoteSet",
                "platform": self.platform,
                "args": undef(),
            }));
        }
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        self.push("onBackfillTokenCreate", info);
        self.shared.backfill_callbacks.borrow_mut().push(info.clone());
        self.log_order(json!({"name": "callback.onBackfillTokenCreate", "platform": self.platform}));
        if self.host_flag() {
            self.shared_writer_enqueue("token_create", &self.platform, info);
        }
        self.log_order(json!({"name": "host.onBackfillTokenCreate_only_enqueue", "platform": self.platform}));
    }
    fn has_on_token_create(&self) -> bool {
        self.is_enabled("onTokenCreate")
    }
    fn has_on_tick(&self) -> bool {
        self.is_enabled("onTick")
    }
    fn has_on_graduation(&self) -> bool {
        self.is_enabled("onGraduation")
    }
    fn has_on_quote_set(&self) -> bool {
        self.is_enabled("onQuoteSet")
    }
    fn has_on_backfill_token_create(&self) -> bool {
        self.is_enabled("onBackfillTokenCreate")
    }
}

#[derive(Clone)]
struct FixtureHooksHandle {
    shared: Shared,
    enabled: bool,
    watermark_throws: bool,
}

impl TickHooks for FixtureHooksHandle {
    fn on_tick_emitted(&mut self, tx_hash: &str) {
        if !self.enabled {
            return;
        }
        let v = Value::String(tx_hash.to_string());
        self.shared
            .hooks
            .borrow_mut()
            .push(json!({"hook": "_onTickEmitted", "args": [v.clone()]}));
        self.shared
            .hook_order
            .borrow_mut()
            .push(json!({"name": "_onTickEmitted", "args": [v]}));
        if let Some(log) = self.shared.order_log.borrow_mut().as_mut() {
            log.push(json!({"name": "_onTickEmitted", "txHash": tx_hash}));
        }
    }
    fn on_tick_buffered(&mut self, row: &TickRow) {
        let rv = row.to_json();
        // JS `_wrapPushTickRow` always records rowsPushed (independent of hooks).
        self.shared.rows_pushed.borrow_mut().push(rv.clone());
        if !self.enabled {
            return;
        }
        self.shared
            .hooks
            .borrow_mut()
            .push(json!({"hook": "_onTickBuffered", "args": [rv.clone()]}));
        self.shared
            .hook_order
            .borrow_mut()
            .push(json!({"name": "_onTickBuffered", "row": rv}));
        if let Some(log) = self.shared.order_log.borrow_mut().as_mut() {
            log.push(json!({"name": "_onTickBuffered", "sender": row.sender_address.clone().map(Value::String).unwrap_or(Value::Null)}));
        }
    }
    fn on_tick_buffer_high_watermark(&mut self, len: usize) {
        if !self.enabled {
            return;
        }
        self.shared
            .hooks
            .borrow_mut()
            .push(json!({"hook": "_onTickBufferHighWatermark", "args": [len]}));
        self.shared
            .hook_order
            .borrow_mut()
            .push(json!({"name": "_onTickBufferHighWatermark", "args": [len]}));
        if let Some(log) = self.shared.order_log.borrow_mut().as_mut() {
            log.push(json!({"name": "_onTickBufferHighWatermark", "len": enc_num(len as f64)}));
        }
    }
}

// ── WSS rules (wss_canned / wss_release) ────────────────────────────────

#[derive(Clone, Debug)]
struct WssRule {
    method: Option<String>,
    params: Option<Value>,
    arg0: Option<Value>,
    entry: RuleEntry,
    sequence: Option<Vec<RuleEntry>>,
    used: i64,
}

impl WssRule {
    fn pick(&self) -> RuleEntry {
        if let Some(seq) = &self.sequence {
            if seq.is_empty() {
                return RuleEntry::default();
            }
            let idx = ((self.used - 1).max(0) as usize).min(seq.len() - 1);
            return seq[idx].clone();
        }
        self.entry.clone()
    }
}

fn parse_wss_rule(op: &Value) -> WssRule {
    let m = op.get("match").unwrap_or(op);
    let method = m.get("method").and_then(|x| x.as_str()).map(|s| s.to_string());
    let params = m.get("params").cloned();
    let arg0 = m.get("arg0").cloned();
    let seq = op.get("sequence").and_then(|s| s.as_array()).map(|a| {
        a.iter().map(parse_rule_entry).collect::<Vec<_>>()
    });
    let entry = RuleEntry {
        response_present: op.get("response").is_some(),
        response: op.get("response").cloned(),
        error: op.get("error").cloned(),
        defer: op.get("defer").and_then(|x| x.as_str().map(|s| s.to_string())),
        delay_ms: op.get("delayMs").and_then(|x| jnum_opt(&x)),
    };
    WssRule {
        method,
        params,
        arg0,
        entry,
        sequence: seq,
        used: 0,
    }
}

// ── Active collector env ────────────────────────────────────────────────

struct M4CollectorEnv {
    platform: Platform,
    label: String,
    collector: Collector,
    uses_resolver: bool,
    resolver_rc: Option<Rc<RefCell<SenderResolver>>>,
    callbacks: Rc<FixtureCallbacksHandle>,
    fa: Option<Rc<FixtureFaHandle>>,
    pool: Option<Rc<FixturePoolHandle>>,
    hooks: Option<FixtureHooksHandle>,
    ws_state: WsState,
    ws_idx: Rc<RefCell<Option<usize>>>,
    pcs_ensured: bool,
    experiment_id_spy: bool,
    experiment_id_calls: i64,
    last_pull: Option<Value>,
    ring_pushed_refs: Rc<RefCell<HashMap<String, HashSet<String>>>>,
    /// Raw sent frames parsed JSON (for ws snapshot / snapshot sentFrames).
    sent_frames: Rc<RefCell<Vec<Value>>>,
}

// ── Op return representation ────────────────────────────────────────────

#[derive(Clone, Debug)]
enum OpOutcome {
    Value(Value),
    Throw(String, String),
}

impl OpOutcome {
    fn encode(&self) -> Value {
        match self {
            OpOutcome::Value(v) => v.clone(),
            OpOutcome::Throw(name, msg) => {
                json!({"$jsThrow": {"name": name, "message": msg}})
            }
        }
    }
    fn ok_null() -> Self {
        OpOutcome::Value(Value::Null)
    }
    fn ok_undef() -> Self {
        OpOutcome::Value(undef())
    }
}

impl From<Value> for OpOutcome {
    fn from(v: Value) -> Self {
        OpOutcome::Value(v)
    }
}

type OpResult = Result<OpOutcome, (String, String)>;

// Placeholder: remaining harness implementation follows below.

/// Exact canonical JSON string matching `m4-collector-harness.cjs`
/// `canonicalString(encode(cloneJS(got)))` (keys sorted, JS number formatting,
/// `$js*` markers preserved verbatim, no undefined-omission at top level).
fn canonical_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(0.0);
            if x == 0.0 {
                "0".to_string()
            } else {
                jsnum::number_to_string(x)
            }
        }
        Value::Array(a) => {
            let parts: Vec<String> = a.iter().map(canonical_string).collect();
            format!("[{}]", parts.join(","))
        }
        Value::Object(m) => {
            let mut keys: Vec<&String> = m.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .iter()
                .map(|k| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(*k).unwrap_or_else(|_| "\"\"".to_string()),
                        canonical_string(&m[*k])
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

// ── Sandbox (m4 harness port) ───────────────────────────────────────────

const HARNESS_RESOLVER_NS: u64 = 0xFFFF_FFFF;
const HARNESS_COLLECTOR_NS: u64 = 0xFFFF_FFFE;

#[derive(Clone, Debug)]
struct AsyncRec {
    settled: bool,
    value: Option<Value>,
    error: Option<(String, String)>,
    kind: AsyncKind,
}

#[derive(Clone, Debug)]
enum AsyncKind {
    Immediate,
    Rpc { collector: usize, rpc_id: u64 },
    Waiter { waiter_id: u64 },
    QuoteConv { collector: usize, waiter_id: u64 },
    Never,
}

#[derive(Clone)]
struct BridgePending {
    synth_key: String,
    owner_idx: usize,
    method: String,
    params: Value,
    timeout_ms: f64,
    sent: bool,
    rpc_id: Option<u64>,
}

struct CollectorInst {
    platform: Platform,
    platform_name: String,
    label: String,
    collector: Collector,
    uses_resolver: bool,
    fa: Option<FixtureFaHandle>,
    pool: Option<FixturePoolHandle>,
    hooks_enabled: bool,
    spy_set_experiment_id: bool,
    set_experiment_id_calls: i64,
    ws_state: WsState,
    ws_idx: Rc<RefCell<Option<usize>>>,
    callbacks_enabled: Vec<String>,
    callback_label: String,
    queue_extra_calls: Vec<Value>,
}

struct Sandbox {
    start_ms: f64,
    clock: SharedClock,
    logs: LogStore,
    shared: Shared,
    collectors: Vec<CollectorInst>,
    resolver: Option<Rc<RefCell<SenderResolver>>>,
    writer: Option<Rc<RefCell<WssEventWriter>>>,
    writer_logger: TaggedLogger,
    async_calls: HashMap<String, AsyncRec>,
    async_seq: u64,
    wss_deferred_seq: u64,
    // resolver_submit pushRow recording (JS resolverPushed)
    last_pull_token_ticks: Value,
    // sleep stub / wss stub state
    wss_stub_calls_present: bool,
    wss_stub_mode: String,
    wss_stub_message: Option<String>,
    wss_stub_response: Value,
    // ring reference tracking (JS ringPushedRefs identity)
    ring_refs_present: HashSet<String>,
    ring_refs_tx: HashMap<String, HashSet<String>>,
    hook_watermark_throw_pending: bool,
    raw_rows: HashMap<String, Value>,
    writer_queue_raw: Option<Vec<Value>>,
    harness_submit_raw: HashMap<u64, Value>,
    harness_collector_submit: HashMap<u64, (usize, Value)>,
    harness_submit_seq: u64,
    resolver_raw_cfg: Option<Value>,
    resolver_logger_this: bool,
    timer_trace: Rc<RefCell<TimerTrace>>,
}

impl Sandbox {
    fn new(start_ms: f64) -> Self {
        let clock = SharedClock::new(start_ms);
        let logs = LogStore::default();
        let chain = Rc::new(RefCell::new(ChainState::default()));
        let db = Rc::new(RefCell::new(DbState::new()));
        let shared = Shared {
            clock: clock.clone(),
            logs: logs.clone(),
            env: Rc::new(RefCell::new(HashMap::new())),
            chain,
            db,
            callbacks: Rc::new(RefCell::new(Vec::new())),
            backfill_callbacks: Rc::new(RefCell::new(Vec::new())),
            backfill_calls: Rc::new(RefCell::new(Vec::new())),
            resolver_pushed: Rc::new(RefCell::new(Vec::new())),
            hooks: Rc::new(RefCell::new(Vec::new())),
            hook_order: Rc::new(RefCell::new(Vec::new())),
            stop_log: Rc::new(RefCell::new(Vec::new())),
            rows_pushed: Rc::new(RefCell::new(Vec::new())),
            timer_errors: Rc::new(RefCell::new(Vec::new())),
            unhandled: Rc::new(RefCell::new(Vec::new())),
            extra_sleep_calls: Rc::new(RefCell::new(Vec::new())),
            wss_stub_calls: Rc::new(RefCell::new(Vec::new())),
            ws_auto_rules: Rc::new(RefCell::new(Vec::new())),
            ws_auto_deferred: Rc::new(RefCell::new(HashMap::new())),
            ws_auto_pending: Rc::new(RefCell::new(Vec::new())),
            ws_current: Rc::new(RefCell::new(None)),
            after_collector_pause: Rc::new(RefCell::new(Vec::new())),
            pending_wss_frames: Rc::new(RefCell::new(Vec::new())),
            wss_deferred: Rc::new(RefCell::new(HashMap::new())),
            ws_instances_history: Rc::new(RefCell::new(Vec::new())),
            writer: Rc::new(RefCell::new(None)),
            order_log: Rc::new(RefCell::new(None)),
            host_engine: Rc::new(RefCell::new(None)),
            host_callbacks: Rc::new(RefCell::new(false)),
            resolver: Rc::new(RefCell::new(None)),
            extra_lock: Rc::new(RefCell::new(())),
            bridge_seq: Rc::new(RefCell::new(0)),
            bridge_pending: Rc::new(RefCell::new(Vec::new())),
        };
        Self {
            start_ms,
            clock,
            logs: logs.clone(),
            shared,
            collectors: Vec::new(),
            resolver: None,
            writer: None,
            writer_logger: TaggedLogger {
                store: logs,
                tag: "WssEventWriter".to_string(),
            },
            async_calls: HashMap::new(),
            async_seq: 0,
            wss_deferred_seq: 0,
            last_pull_token_ticks: Value::Null,
            wss_stub_calls_present: false,
            wss_stub_mode: String::new(),
            wss_stub_message: None,
            wss_stub_response: Value::Null,
            ring_refs_present: HashSet::new(),
            ring_refs_tx: HashMap::new(),
            hook_watermark_throw_pending: false,
            raw_rows: HashMap::new(),
            writer_queue_raw: None,
            harness_submit_raw: HashMap::new(),
            harness_collector_submit: HashMap::new(),
            harness_submit_seq: 0,
            resolver_raw_cfg: None,
            resolver_logger_this: false,
            timer_trace: Rc::new(RefCell::new(TimerTrace::new())),
        }
    }

    fn now(&self) -> f64 {
        self.clock.now_ms()
    }

    fn push_pending_frame(&self, due_ms: f64, collector_idx: usize, frame: Value) {
        self.shared
            .pending_wss_frames
            .borrow_mut()
            .push(PendingFrame {
                due_ms,
                collector_idx,
                frame,
            });
    }

    fn deliver_pending_frames(&mut self, up_to_ms: f64) {
        let mut guard = 0usize;
        loop {
            guard += 1;
            if guard > 5000 {
                break;
            }
            let next = {
                let mut q = self.shared.pending_wss_frames.borrow_mut();
                // pick earliest due; stable by insertion order for equal due
                let mut best: Option<(usize, f64)> = None;
                for (i, f) in q.iter().enumerate() {
                    if f.due_ms <= up_to_ms {
                        match best {
                            None => best = Some((i, f.due_ms)),
                            Some((_, bd)) if f.due_ms < bd => best = Some((i, f.due_ms)),
                            _ => {}
                        }
                    }
                }
                best.map(|(i, _)| q.remove(i))
            };
            let pending = match next {
                Some(p) => p,
                None => break,
            };
            self.deliver_frame(pending);
            self.settle_async();
            self.route_resolved();
        }
    }

    fn deliver_frame(&mut self, p: PendingFrame) {
        let idx = p.collector_idx;
        if idx >= self.collectors.len() {
            return;
        }
        if self.collectors[idx].collector.ws_state() != WS_OPEN {
            return;
        }
        let raw = serde_json::to_string(&p.frame).unwrap_or_else(|_| "null".to_string());
        let res_rc = self.resolver.clone();
        let mut rguard = res_rc.as_ref().map(|rc| rc.borrow_mut());
        let _ = self.collectors[idx]
            .collector
            .on_ws_frame(&raw, rguard.as_deref_mut());
        drop(rguard);
        self.settle_async();
        self.route_resolved();
    }

    fn settle_async(&mut self) {
        let ids: Vec<String> = self.async_calls.keys().cloned().collect();
        for id in ids {
            let kind = match self.async_calls.get(&id) {
                Some(rec) if !rec.settled => rec.kind.clone(),
                _ => continue,
            };
            match kind {
                AsyncKind::Rpc { collector, rpc_id } => {
                    if collector < self.collectors.len() {
                        if let Some(res) = self.collectors[collector]
                            .collector
                            .take_rpc_result(rpc_id)
                        {
                            let rec = self.async_calls.get_mut(&id).unwrap();
                            rec.settled = true;
                            match res {
                                Ok(v) => rec.value = Some(v),
                                Err(msg) => rec.error = Some(("Error".to_string(), msg)),
                            }
                        }
                    }
                }
                AsyncKind::Waiter { waiter_id } => {
                    let r = self
                        .resolver
                        .as_ref()
                        .and_then(|rc| rc.borrow().waiter_result(waiter_id));
                    if let Some(ok) = r {
                        let rec = self.async_calls.get_mut(&id).unwrap();
                        rec.settled = true;
                        rec.value = Some(Value::Bool(ok));
                    }
                }
                AsyncKind::QuoteConv { collector, waiter_id } => {
                    if collector < self.collectors.len() {
                        if let Some(rate) =
                            self.collectors[collector]
                                .collector
                                .take_quote_conversion_result(waiter_id)
                        {
                            let rec = self.async_calls.get_mut(&id).unwrap();
                            rec.settled = true;
                            rec.value = Some(match rate {
                                Some(r) => json!({"rate": enc_num(r)}),
                                None => Value::Null,
                            });
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn route_resolved(&mut self) {
        let mut guard = 0;
        loop {
            guard += 1;
            if guard > 1000 {
                break;
            }
            let mut rows: Vec<ResolvedRow> = Vec::new();
            if let Some(rc) = &self.resolver {
                let drained = rc.borrow_mut().drain_resolved();
                rows.extend(drained);
            }
            for c in self.collectors.iter_mut() {
                rows.extend(c.collector.take_unmatched_resolved());
            }
            if rows.is_empty() {
                break;
            }
            for row in rows {
                self.route_one_row(row);
            }
        }
    }

    fn route_one_row(&mut self, row: ResolvedRow) {
        let ns = row.entry_id >> 32;
        if ns == HARNESS_COLLECTOR_NS {
            let sender_val = match &row.row.sender_address {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            };
            if let Some((idx, mut raw)) = self.harness_collector_submit.remove(&row.entry_id) {
                if let Some(o) = raw.as_object_mut() {
                    o.insert("sender_address".into(), sender_val.clone());
                }
                let tx_hash = raw
                    .get("tx_hash")
                    .and_then(|x| x.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| row.row.tx_hash.clone());
                self.shared.resolver_pushed.borrow_mut().push(json!({
                    "tx_hash": tx_hash,
                    "sender_address": sender_val,
                }));
                if idx < self.collectors.len() {
                    let platform = self.collectors[idx].platform_name.clone();
                    let tr = tick_row_from_value(&raw, &platform, self.now());
                    self.collectors[idx].collector.push_tick_row_public(tr);
                }
            }
            return;
        }
        if ns == HARNESS_RESOLVER_NS {
            let sender_val = match &row.row.sender_address {
                Some(s) => Value::String(s.clone()),
                None => Value::Null,
            };
            let raw = self.harness_submit_raw.remove(&row.entry_id);
            let (tx_hash, row_json) = match raw {
                Some(mut r) => {
                    if let Some(o) = r.as_object_mut() {
                        o.insert("sender_address".into(), sender_val.clone());
                    }
                    let tx = r
                        .get("tx_hash")
                        .and_then(|x| x.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| row.row.tx_hash.clone());
                    (tx, r)
                }
                None => (row.row.tx_hash.clone(), row.row.to_json()),
            };
            self.shared.resolver_pushed.borrow_mut().push(json!({
                "tx_hash": tx_hash,
                "sender_address": sender_val,
                "row": row_json,
            }));
            return;
        }
        if ns >= 1 && (ns as usize) <= self.collectors.len() {
            let idx = ns as usize - 1;
            let had = self.collectors[idx].collector.has_pending_entry(row.entry_id);
            if had {
                self.collectors[idx].collector.apply_resolved_rows(vec![row]);
                return;
            }
        }
        // Fallback: try any collector that has pending entry.
        let mut placed = false;
        for c in self.collectors.iter_mut() {
            if c.collector.has_pending_entry(row.entry_id) {
                c.collector.apply_resolved_rows(vec![row.clone()]);
                placed = true;
                break;
            }
        }
        if !placed {
            self.shared.unhandled.borrow_mut().push(Value::String(format!(
                "unrouted resolved row entry_id={} token={}",
                row.entry_id, row.row.token_address
            )));
        }
    }

    /// Flush microtask-equivalent work: deliver due WSS frames, settle async, route rows.
    fn flush_microtasks(&mut self, rounds: usize) {
        for _ in 0..rounds.max(1) {
            self.sync_bridge_requests();
            let now = self.now();
            self.deliver_pending_frames(now);
            self.reconcile_wss_bridge();
            self.settle_async();
            self.route_resolved();
        }
    }

    fn deliver_deferred_resolution(&mut self, key: &str, value: Result<Value, String>) {
        let res_rc = self.resolver.clone();
        let n = self.collectors.len();
        for i in 0..n {
            let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
            self.collectors[i]
                .collector
                .complete_quote_deferred(key, value.clone(), rg.as_deref_mut());
            drop(rg);
        }
        if let Some(rc) = res_rc {
            rc.borrow_mut().complete_deferred(key, value);
        }
        self.route_resolved();
    }

    fn sync_bridge_requests(&mut self) {
        let entries: Vec<BridgePending> = {
            let mut q = self.shared.bridge_pending.borrow_mut();
            let mut take = Vec::new();
            let mut keep = Vec::new();
            for e in q.drain(..) {
                if e.sent {
                    keep.push(e);
                } else {
                    take.push(e);
                }
            }
            *q = keep;
            take
        };
        if entries.is_empty() {
            return;
        }
        let mut keep: Vec<BridgePending> = Vec::new();
        let mut immediate_errors: Vec<(String, Result<Value, String>)> = Vec::new();
        for mut e in entries {
            e.sent = true;
            let res = if e.owner_idx < self.collectors.len() {
                self.collectors[e.owner_idx]
                    .collector
                    .request_rpc(&e.method, e.params.clone(), e.timeout_ms)
            } else {
                Err("wss_not_open".to_string())
            };
            match res {
                Ok(id) => {
                    e.rpc_id = Some(id);
                    keep.push(e);
                }
                Err(err) => {
                    immediate_errors.push((e.synth_key, Err(err)));
                }
            }
        }
        self.shared.bridge_pending.borrow_mut().extend(keep);
        for (key, res) in immediate_errors {
            if let Some(rc) = self.resolver.clone() {
                rc.borrow_mut().complete_deferred(&key, res);
            }
        }
    }

    fn reconcile_wss_bridge(&mut self) {
        let mut guard = 0usize;
        loop {
            guard += 1;
            if guard > 200 {
                break;
            }
            let mut completions: Vec<(String, Result<Value, String>)> = Vec::new();
            {
                let mut q = self.shared.bridge_pending.borrow_mut();
                let mut i = 0usize;
                while i < q.len() {
                    if let Some(id) = q[i].rpc_id {
                        let owner = q[i].owner_idx;
                        let result = if owner < self.collectors.len() {
                            self.collectors[owner].collector.take_rpc_result(id)
                        } else {
                            None
                        };
                        if let Some(res) = result {
                            let e = q.remove(i);
                            completions.push((e.synth_key, res));
                            continue;
                        }
                    }
                    i += 1;
                }
            }
            if completions.is_empty() {
                break;
            }
            for (key, res) in completions {
                if let Some(rc) = self.resolver.clone() {
                    rc.borrow_mut().complete_deferred(&key, res);
                }
            }
            self.sync_bridge_requests();
            let now = self.now();
            self.deliver_pending_frames(now);
            self.route_resolved();
        }
    }

    fn earliest_due(&self) -> Option<f64> {
        let mut best: Option<f64> = None;
        let mut consider = |d: Option<f64>| {
            if let Some(x) = d {
                if x.is_finite() {
                    best = Some(match best {
                        None => x,
                        Some(b) => b.min(x),
                    });
                }
            }
        };
        for c in &self.collectors {
            consider(c.collector.next_timer_due());
        }
        if let Some(rc) = &self.resolver {
            consider(rc.borrow().next_timer_due());
        }
        if let Some(w) = &self.writer {
            consider(w.borrow().next_due());
        }
        for f in self.shared.pending_wss_frames.borrow().iter() {
            consider(Some(f.due_ms));
        }
        best
    }

    fn pump_all_at(&mut self, now: f64) {
        // Collector timers (pass shared resolver as needed). Resolver borrow must
        // not be held across collector pump; pass mutable ref.
        let res_rc = self.resolver.clone();
        let n = self.collectors.len();
        for i in 0..n {
            let mut rguard = res_rc.as_ref().map(|rc| rc.borrow_mut());
            self.collectors[i]
                .collector
                .pump_timers(rguard.as_deref_mut());
            drop(rguard);
        }
        if let Some(rc) = &res_rc {
            rc.borrow_mut().pump_timers(now);
        }
        if let Some(w) = &self.writer {
            let logger = self.writer_logger.clone();
            let db = DbHandle(self.shared.db.clone());
            let mut dbm = db;
            w.borrow_mut()
                .pump_timers(now, &mut dbm, &logger);
        }
        self.settle_async();
        self.route_resolved();
    }

    fn advance_to(&mut self, target: f64) {
        let mut guard = 0usize;
        loop {
            guard += 1;
            if guard > 20000 {
                break;
            }
            self.flush_microtasks(1);
            self.settle_async();
            self.route_resolved();
            let due = match self.earliest_due() {
                Some(d) => d,
                None => break,
            };
            if due > target {
                break;
            }
            let now = self.now().max(due);
            self.clock.set(now);
            self.pump_all_at(now);
            self.flush_microtasks(1);
        }
        if target > self.now() {
            self.clock.set(target);
        }
        // Fire anything newly due at target.
        if let Some(d) = self.earliest_due() {
            if d <= self.now() {
                self.pump_all_at(self.now());
            }
        }
        self.flush_microtasks(2);
        self.settle_async();
        self.route_resolved();
    }

    fn settle_async_drive(&mut self, id: &str) -> Result<(), (String, String)> {
        let max_end = self.now() + 600000.0;
        let mut steps = 0usize;
        loop {
            self.settle_async();
            if let Some(rec) = self.async_calls.get(id) {
                if rec.settled {
                    return Ok(());
                }
            } else {
                return Err(throw(format!("call_async_wait: 未找到 {}", id)));
            }
            steps += 1;
            if steps > 20000 {
                return Err(throw(format!("drivePromise step cap (async {})", id)));
            }
            let due = match self.earliest_due() {
                Some(d) if d <= max_end => d,
                _ => {
                    return Err(throw(format!(
                        "drivePromise stuck (async {}): no due timers",
                        id
                    )))
                }
            };
            self.advance_to(due);
        }
    }

    // ── Call target resolution ────────────────────────────────────────

    fn current_collector_idx(&self, target: Option<&Value>) -> Result<usize, (String, String)> {
        if self.collectors.is_empty() {
            return Err(throw("当前场景没有 collector"));
        }
        match target {
            None => Ok(self.collectors.len() - 1),
            Some(Value::Null) => Ok(self.collectors.len() - 1),
            Some(Value::String(s)) if s == "collector" => Ok(self.collectors.len() - 1),
            Some(v) => {
                if let Some(n) = jnum_opt(v) {
                    let i = n as usize;
                    if i < self.collectors.len() {
                        Ok(i)
                    } else {
                        Err(throw(format!("collector 下标越界: {}", jsnum::number_to_string(n))))
                    }
                } else if let Some(s) = v.as_str() {
                    if let Some(rest) = s.strip_prefix("collector:") {
                        if let Ok(i) = rest.parse::<usize>() {
                            if i < self.collectors.len() {
                                return Ok(i);
                            }
                            return Err(throw(format!("collector 下标越界: {}", s)));
                        }
                        if let Some(pos) = self
                            .collectors
                            .iter()
                            .position(|c| c.label == rest)
                        {
                            return Ok(pos);
                        }
                    }
                    Ok(self.collectors.len() - 1)
                } else {
                    Ok(self.collectors.len() - 1)
                }
            }
        }
    }

    fn make_resolver(&mut self, cfg_val: &Value) -> Rc<RefCell<SenderResolver>> {
        let cfg = SenderResolveConfig::from_json(Some(cfg_val));
        let env = self.shared.env_config();
        let clock: Rc<dyn Clock> = Rc::new(self.clock.clone());
        let logger: Rc<dyn Logger> = Rc::new(TaggedLogger {
            store: self.logs.clone(),
            tag: "SenderResolver".to_string(),
        });
        let mut res = SenderResolver::new(cfg, env, clock, logger, None);
        res.set_timer_trace(self.timer_trace.clone());
        let chain = self.shared.chain.clone();
        res.set_provider_factory(Box::new(move |url: &str| -> Box<dyn SrProvider> {
            Box::new(DirectSrProvider::new(chain.clone(), url.to_string()))
        }));
        let rc = Rc::new(RefCell::new(res));
        self.resolver = Some(rc.clone());
        self.resolver_raw_cfg = Some(cfg_val.clone());
        *self.shared.resolver.borrow_mut() = Some(rc.clone());
        rc
    }

    fn stub_wss_call(&mut self, method: &str, params: &[Value], timeout_ms: f64) -> Result<Value, String> {
        self.shared.wss_stub_calls.borrow_mut().push(json!({
            "method": method,
            "params": Value::Array(params.to_vec()),
            "timeoutMs": enc_num(timeout_ms),
        }));
        if self.wss_stub_mode == "throw" {
            return Err(self
                .wss_stub_message
                .clone()
                .unwrap_or_else(|| "wss stub error".to_string()));
        }
        Ok(self.wss_stub_response.clone())
    }

    fn install_wss_stub(&mut self) {
        let shared = self.shared.clone();
        let mode = self.wss_stub_mode.clone();
        let message = self.wss_stub_message.clone();
        let response = self.wss_stub_response.clone();
        struct FnStub {
            calls: Rc<RefCell<Vec<Value>>>,
            mode: String,
            message: Option<String>,
            response: Value,
        }
        impl WssRpcFn for FnStub {
            fn call(&mut self, method: &str, params: &[Value], timeout_ms: f64) -> Result<Value, String> {
                self.calls.borrow_mut().push(json!({
                    "method": method,
                    "params": Value::Array(params.to_vec()),
                    "timeoutMs": enc_num(timeout_ms),
                }));
                if self.mode == "throw" {
                    return Err(self
                        .message
                        .clone()
                        .unwrap_or_else(|| "wss stub error".to_string()));
                }
                Ok(self.response.clone())
            }
        }
        let _ = shared;
        let stub = Box::new(FnStub {
            calls: self.shared.wss_stub_calls.clone(),
            mode,
            message,
            response,
        });
        if let Some(rc) = &self.resolver {
            rc.borrow_mut().attach_wss(stub);
        }
    }
}

fn throw(msg: impl Into<String>) -> (String, String) {
    ("Error".to_string(), msg.into())
}

fn type_error(msg: impl Into<String>) -> (String, String) {
    ("TypeError".to_string(), msg.into())
}

struct DirectSrProvider {
    chain: Rc<RefCell<ChainState>>,
    url: String,
    idx: usize,
    destroyed: bool,
}

impl DirectSrProvider {
    fn new(chain: Rc<RefCell<ChainState>>, url: String) -> Self {
        let idx = {
            let mut c = chain.borrow_mut();
            let idx = c.providers.len();
            c.providers.push(ProviderInfo {
                idx,
                url: url.clone(),
                network: Some(enc_num(56.0)),
                options: Some(json!({"batchMaxCount": 1, "staticNetwork": true})),
            });
            idx
        };
        Self {
            chain,
            url,
            idx,
            destroyed: false,
        }
    }
}

impl SrProvider for DirectSrProvider {
    fn host(&self) -> String {
        host_from_url(&self.url)
    }
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        if self.destroyed {
            return Err("provider destroyed".to_string());
        }
        let (channel, method_name) = if method == "eth_getTransactionByHash" {
            ("getTransaction", "getTransaction")
        } else {
            ("send", method)
        };
        let ctx = CallCtx {
            kind: "provider".to_string(),
            channel: channel.to_string(),
            method: method_name.to_string(),
            to: None,
            args: None,
            params: Some(params.clone()),
            url_index: self.idx,
            url_host: host_from_url(&self.url),
            url: self.url.clone(),
        };
        self.chain.borrow_mut().dispatch(ctx)
    }
    fn destroy(&mut self) {
        self.destroyed = true;
        self.chain.borrow_mut().destroyed_providers.push(self.idx);
    }
}

// ── WSS send handling (FakeChain.addWssRule / findWssEntry port) ────────

fn wss_rule_matches(r: &WssRule, req_method: &str, req_params: &Option<Value>) -> bool {
    if let Some(m) = &r.method {
        if m != req_method {
            return false;
        }
    }
    if let Some(p) = &r.params {
        let req = req_params.clone().unwrap_or_else(|| json!([]));
        if !deep_eq(p, &req) {
            return false;
        }
    }
    if let Some(a0) = &r.arg0 {
        let actual = req_params
            .as_ref()
            .and_then(|p| p.as_array())
            .and_then(|a| a.first())
            .cloned()
            .unwrap_or_else(undef);
        if !deep_eq(a0, &actual) {
            return false;
        }
    }
    true
}

fn on_ws_send(shared: &Shared, owner_idx: usize, text: &str) {
    let msg: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(_) => return,
    };
    let obj = match msg.as_object() {
        Some(o) => o,
        None => return,
    };
    let method = match obj.get("method") {
        Some(Value::String(s)) => s.clone(),
        Some(v) if !matches!(v, Value::Object(m) if m.get("$jsUndefined").is_some()) => {
            js_string_of_val(v)
        }
        None => return,
        _ => return,
    };
    // JS: `msg.method === undefined || msg.id === undefined` (null id passes).
    if obj.get("id").is_none() {
        return;
    }
    let id_val = obj.get("id").cloned().unwrap_or(Value::Null);
    let params = obj.get("params").cloned();
    let entry_opt = {
        let mut ch = shared.chain.borrow_mut();
        let mut found: Option<RuleEntry> = None;
        for r in ch.wss_rules.iter_mut() {
            if wss_rule_matches(r, &method, &params) {
                r.used += 1;
                let entry = match &r.sequence {
                    Some(seq) => {
                        if seq.is_empty() {
                            RuleEntry::default()
                        } else {
                            let idx = ((r.used - 1).max(0) as usize).min(seq.len() - 1);
                            seq[idx].clone()
                        }
                    }
                    None => r.entry.clone(),
                };
                found = Some(entry);
                break;
            }
        }
        found
    };
    let entry = match entry_opt {
        Some(e) => e,
        None => return,
    };
    if let Some(key) = &entry.defer {
        shared
            .wss_deferred
            .borrow_mut()
            .insert(key.clone(), (owner_idx, id_val));
        return;
    }
    let now = shared.now();
    if let Some(err) = entry.error {
        let frame = json!({"jsonrpc": "2.0", "id": id_val, "error": err});
        let due = now + entry.delay_ms.unwrap_or(0.0).max(0.0);
        shared.pending_wss_frames.borrow_mut().push(PendingFrame {
            due_ms: due,
            collector_idx: owner_idx,
            frame,
        });
        return;
    }
    if entry.response_present {
        let resp = entry.response.unwrap_or(Value::Null);
        let frame = if resp
            .as_object()
            .map(|o| o.get("__wssFrame") == Some(&Value::Bool(true)))
            .unwrap_or(false)
        {
            resp.get("frame").cloned().unwrap_or(Value::Null)
        } else {
            json!({"jsonrpc": "2.0", "id": id_val, "result": resp})
        };
        let due = now + entry.delay_ms.unwrap_or(0.0).max(0.0);
        shared.pending_wss_frames.borrow_mut().push(PendingFrame {
            due_ms: due,
            collector_idx: owner_idx,
            frame,
        });
    }
}


// ── Value helpers ───────────────────────────────────────────────────────

fn is_undef_marker(v: &Value) -> bool {
    v.as_object()
        .map(|o| o.len() == 1 && o.get("$jsUndefined") == Some(&Value::Bool(true)))
        .unwrap_or(false)
}

fn opt_present<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    match v.get(key) {
        None => None,
        Some(Value::Null) => None,
        Some(x) if is_undef_marker(x) => None,
        Some(x) => Some(x),
    }
}

fn str_field(v: &Value, key: &str, def: &str) -> String {
    match v.get(key) {
        None | Some(Value::Null) => def.to_string(),
        Some(x) if is_undef_marker(x) => def.to_string(),
        Some(Value::String(s)) => s.clone(),
        Some(x) => js_string_of_val(x),
    }
}

fn opt_str_field(v: &Value, key: &str) -> Option<String> {
    match v.get(key) {
        None | Some(Value::Null) => None,
        Some(x) if is_undef_marker(x) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(x) => Some(js_string_of_val(x)),
    }
}

fn num_field(v: &Value, key: &str, def: f64) -> f64 {
    match v.get(key) {
        None | Some(Value::Null) => def,
        Some(x) if is_undef_marker(x) => def,
        Some(x) => jnum(x, def),
    }
}

fn opt_num_field(v: &Value, key: &str) -> Option<f64> {
    match v.get(key) {
        None | Some(Value::Null) => None,
        Some(x) if is_undef_marker(x) => None,
        Some(x) => {
            let n = jnum(x, f64::NAN);
            if n.is_nan() { None } else { Some(n) }
        }
    }
}

fn bool_field(v: &Value, key: &str, def: bool) -> bool {
    match v.get(key) {
        None | Some(Value::Null) => def,
        Some(x) if is_undef_marker(x) => def,
        Some(x) => jtruthy(x),
    }
}

fn tick_row_from_value(v: &Value, default_platform: &str, now_ms: f64) -> TickRow {
    let iso = iso_from_ms(now_ms);
    TickRow {
        experiment_id: opt_str_field(v, "experiment_id"),
        token_address: str_field(v, "token_address", ""),
        tx_hash: str_field(v, "tx_hash", ""),
        log_index: num_field(v, "log_index", 0.0),
        trade_type: str_field(v, "trade_type", "buy"),
        trader_address: str_field(v, "trader_address", ""),
        sender_address: opt_str_field(v, "sender_address"),
        price_bnb: num_field(v, "price_bnb", 0.0),
        price_usd: opt_num_field(v, "price_usd"),
        bnb_amount: num_field(v, "bnb_amount", 0.0),
        token_amount: num_field(v, "token_amount", 0.0),
        price_outlier: bool_field(v, "price_outlier", false),
        block_number: match v.get("block_number") {
            Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
            Some(Value::String(s)) => jsnum::string_to_number(s),
            Some(x) if !is_undef_marker(x) && !x.is_null() => jnum(x, f64::NAN),
            _ => f64::NAN,
        },
        block_time: opt_str_field(v, "block_time").unwrap_or_else(|| iso.clone()),
        received_at: opt_str_field(v, "received_at").unwrap_or(iso),
        platform: opt_str_field(v, "platform").unwrap_or_else(|| default_platform.to_string()),
        quote_token: opt_str_field(v, "quote_token"),
    }
}

fn row_key_list(row: &Value) -> Vec<Value> {
    row.as_object()
        .map(|o| o.keys().map(|k| Value::String(k.clone())).collect())
        .unwrap_or_default()
}

fn tick_row_default(
    token: &str,
    tx_hash: String,
    log_index: f64,
    block_number: f64,
    platform: &str,
    now_ms: f64,
) -> TickRow {
    let iso = iso_from_ms(now_ms);
    TickRow {
        experiment_id: None,
        token_address: token.to_string(),
        tx_hash,
        log_index,
        trade_type: "buy".to_string(),
        trader_address: format!("0x{}", "d".repeat(40)),
        sender_address: None,
        price_bnb: 1e-9,
        price_usd: None,
        bnb_amount: 0.1,
        token_amount: 100.0,
        price_outlier: false,
        block_number,
        block_time: iso.clone(),
        received_at: iso,
        platform: platform.to_string(),
        quote_token: None,
    }
}

fn strip_derived_stats(v: Value) -> Value {
    let mut m = match v {
        Value::Object(m) => m,
        other => return other,
    };
    for k in [
        "connected",
        "bnbUsd",
        "tickBufferLength",
        "pendingLogs",
        "blockTimeCacheSize",
        "dedupeSetSize",
        "nonBnbQuoteTracked",
        "quoteRateCacheSize",
        "uptimeSeconds",
        "unknownTopic0",
    ] {
        m.remove(k);
    }
    Value::Object(m)
}

fn raw_row_key(prefix: &str, tx: &str) -> String {
    format!("{}|{}", prefix, tx)
}

impl Sandbox {
    fn encode_row_value(&self, v: &Value) -> Value {
        if let Some(tx) = v.get("tx_hash").and_then(|x| x.as_str()) {
            let tok = v
                .get("token_address")
                .and_then(|x| x.as_str())
                .unwrap_or("");
            if let Some(raw) = self.raw_rows.get(&raw_row_key(tok, tx)) {
                return raw.clone();
            }
            if let Some(raw) = self.raw_rows.get(tx) {
                return raw.clone();
            }
        }
        v.clone()
    }
}

impl Sandbox {
    fn clone_collector_snapshot(&self, idx: usize) -> Value {
        let ci = &self.collectors[idx];
        let c = &ci.collector;
        // Snapshot exposes the raw `this.stats` object (not getStats()'s derived
        // connected/bnbUsd/tickBufferLength/... tail).
        let stats = strip_derived_stats(c.get_stats());
        let tick_buffer: Vec<Value> = c
            .tick_buffer_snapshot()
            .iter()
            .map(|r| self.encode_row_value(r))
            .collect();
        let sent_frames: Vec<Value> = ci
            .ws_state
            .sent_strings
            .borrow()
            .iter()
            .map(|s| serde_json::from_str::<Value>(s).unwrap_or_else(|_| Value::String(s.clone())))
            .collect();
        let ring_entries: Vec<Value> = c
            .token_ring_entries()
            .iter()
            .map(|(tok, e)| {
                json!({
                    "token": tok,
                    "total": enc_num(e.total as f64),
                    "headLen": enc_num(e.head.len() as f64),
                    "tailLen": enc_num(e.tail.len() as f64),
                    "partial": e.partial,
                    "lastPushAt": enc_num(e.last_push_at),
                })
            })
            .collect();
        let mut quote_cache = Map::new();
        // quoteRates (both)
        {
            let entries: Vec<Value> = c
                .quote_rates_cache()
                .entries
                .iter()
                .map(|(q, e)| {
                    json!([
                        q,
                        {
                            "rate": enc_opt_num(e.rate),
                            "fetchedAtMs": enc_num(e.fetched_at_ms),
                            "negative": e.negative,
                        }
                    ])
                })
                .collect();
            quote_cache.insert("quoteRates".to_string(), Value::Array(entries));
        }
        if ci.platform == Platform::Fourmeme {
            let entries: Vec<Value> = c
                .token_quote_cache()
                .iter()
                .map(|(k, v)| json!([k, v]))
                .collect();
            quote_cache.insert("tokenQuote".to_string(), Value::Array(entries));
            let entries: Vec<Value> = c
                .token_create_block_map()
                .iter()
                .map(|(k, v)| json!([k, enc_num(*v)]))
                .collect();
            quote_cache.insert("tokenCreateBlock".to_string(), Value::Array(entries));
        }
        {
            let entries: Vec<Value> = c
                .quote_decimals_cache_map()
                .iter()
                .map(|(k, v)| json!([k, enc_num(*v)]))
                .collect();
            quote_cache.insert("quoteDecimals".to_string(), Value::Array(entries));
        }
        if ci.platform == Platform::Flap {
            let entries: Vec<Value> = c
                .non_bnb_quote_map()
                .iter()
                .map(|(k, v)| json!([k, v]))
                .collect();
            quote_cache.insert("nonBnbQuoteTokens".to_string(), Value::Array(entries));
            let entries: Vec<Value> = c
                .quote_set_blocks_map()
                .iter()
                .map(|(k, (bn, li))| json!([k, [enc_num(*bn), enc_num(*li)]]))
                .collect();
            quote_cache.insert("quoteSetBlocks".to_string(), Value::Array(entries));
            let entries: Vec<Value> = c
                .unknown_topic0_map()
                .iter()
                .map(|(k, v)| {
                    let kv = if k == "null" { Value::Null } else { Value::String(k.clone()) };
                    json!([kv, Value::from(*v)])
                })
                .collect();
            quote_cache.insert("unknownTopic0".to_string(), Value::Array(entries));
        }
        let pending_logs_items: Vec<Value> = c
            .pending_logs_snapshot()
            .iter()
            .map(|it| {
                let log_entry = it.get("logEntry").cloned().unwrap_or(Value::Null);
                let topic0 = log_entry
                    .get("topics")
                    .and_then(|t| t.as_array())
                    .and_then(|a| a.first())
                    .cloned()
                    .unwrap_or(Value::Null);
                let tx_hash = log_entry
                    .get("transactionHash")
                    .cloned()
                    .unwrap_or(Value::Null);
                json!({
                    "blockNumber": it.get("blockNumber").cloned().unwrap_or(Value::Null),
                    "receivedAt": it.get("receivedAt").cloned().unwrap_or(Value::Null),
                    "rpcRequested": it.get("rpcRequested").map(|v| v == &Value::Bool(true)).unwrap_or(false),
                    "topic0": topic0,
                    "txHash": tx_hash,
                })
            })
            .collect();
        let pending_logs = json!({
            "length": c.pending_logs_len(),
            "items": pending_logs_items,
        });
        let fa_rec = ci.fa.as_ref().map(|fa| {
            let calls = fa.calls.borrow();
            let reg: Vec<Value> = calls
                .register_token
                .iter()
                .map(|x| json!({"args": x.get("args").cloned().unwrap_or(Value::Null)}))
                .collect();
            let proc: Vec<Value> = calls
                .process_tick
                .iter()
                .map(|x| {
                    let args = x.get("args").cloned().unwrap_or(Value::Null);
                    let keys: Vec<Value> = args
                        .as_array()
                        .and_then(|a| a.first())
                        .map(row_key_list)
                        .unwrap_or_default();
                    json!({
                        "args": args,
                        "keys": keys,
                        "opts": x.get("opts").cloned().unwrap_or_else(|| json!({})),
                    })
                })
                .collect();
            let apply: Vec<Value> = calls
                .apply_wallet_tick
                .iter()
                .map(|x| {
                    let args = x.get("args").cloned().unwrap_or(Value::Null);
                    let keys: Vec<Value> = args
                        .as_array()
                        .and_then(|a| a.first())
                        .map(row_key_list)
                        .unwrap_or_default();
                    json!({
                        "args": args,
                        "keys": keys,
                        "opts": x.get("opts").cloned().unwrap_or_else(|| json!({})),
                    })
                })
                .collect();
            let launch: Vec<Value> = calls
                .set_launch_price
                .iter()
                .map(|x| json!({"args": x.get("args").cloned().unwrap_or(Value::Null)}))
                .collect();
            let grad: Vec<Value> = calls
                .note_graduation
                .iter()
                .map(|x| json!({"args": x.get("args").cloned().unwrap_or(Value::Null)}))
                .collect();
            json!({
                "registerToken": reg,
                "processTick": proc,
                "applyWalletTick": apply,
                "setLaunchPriceBnb": launch,
                "noteGraduation": grad,
            })
        });
        let pool_rec = ci.pool.as_ref().map(|pool| {
            json!({
                "getToken": pool.get_token.borrow().iter().map(|x| json!({"args": x.get("args").cloned().unwrap_or(Value::Null)})).collect::<Vec<_>>(),
                "addToken": pool.add_token_calls.borrow().iter().map(|x| json!({"args": x.get("args").cloned().unwrap_or(Value::Null)})).collect::<Vec<_>>(),
                "updatePrice": pool.update_price_calls.borrow().iter().map(|x| json!({"args": x.get("args").cloned().unwrap_or(Value::Null)})).collect::<Vec<_>>(),
            })
        });
        let ws_present = c.ws_present();
        let sent_frames: Vec<Value> = if ws_present {
            sent_frames
        } else {
            Vec::new()
        };
        let ws_rec = if ws_present {
            json!({
                "url": ci.ws_state.url.borrow().clone().map(Value::String).unwrap_or(Value::Null),
                "readyState": enc_num(c.ws_state() as f64),
                "sentCount": enc_num(ci.ws_state.sent_strings.borrow().len() as f64),
                "pings": enc_num(*ci.ws_state.pings.borrow() as f64),
                "closedBy": ci.ws_state.closed_by.borrow().clone().map(Value::String).unwrap_or(Value::Null),
            })
        } else {
            Value::Null
        };
        let last_msg = match c.get_last_message_at() {
            Some(v) => enc_num(v),
            None => Value::Null,
        };
        json!({
            "platform": ci.platform_name,
            "stats": stats,
            "tickBuffer": tick_buffer,
            "tickBufferLength": enc_num(tick_buffer.len() as f64),
            "sentFrames": sent_frames,
            "ring": {
                "tokens": enc_num(ring_entries.len() as f64),
                "entries": ring_entries,
                "ringTokens": stats.get("ringTokens").cloned().unwrap_or(Value::Null),
                "ringSwept": stats.get("ringSwept").cloned().unwrap_or(Value::Null),
                "ringPartialPulls": stats.get("ringPartialPulls").cloned().unwrap_or(Value::Null),
            },
            "quoteCache": Value::Object(quote_cache),
            "pendingLogs": pending_logs,
            "fa": fa_rec,
            "tokenPool": pool_rec,
            "ws": ws_rec,
            "getLastMessageAt": last_msg,
            "bnbUsd": enc_num(c.get_bnb_usd()),
        })
    }

    fn snapshot(&mut self, op: &Value) -> Value {
        let collectors: Vec<Value> = (0..self.collectors.len())
            .map(|i| self.clone_collector_snapshot(i))
            .collect();
        let primary = collectors.last().cloned().unwrap_or(Value::Null);
        let db_writes = {
            let db = self.shared.db.borrow();
            Value::Array(db.writes.iter().map(|w| clone_json_noop(w)).collect())
        };
        let db_queries = {
            let db = self.shared.db.borrow();
            Value::Array(db.queries.iter().map(|w| clone_json_noop(w)).collect())
        };
        let mut event_rows: Vec<Value> = Vec::new();
        {
            let db = self.shared.db.borrow();
            for w in db.writes.iter() {
                if w.get("table").and_then(|t| t.as_str()) == Some("wss_events") {
                    if let Some(Value::Array(rows)) = w.get("rows") {
                        for r in rows {
                            event_rows.push(r.clone());
                        }
                    }
                }
            }
        }
        if let Some(rawq) = &self.writer_queue_raw {
            for r in rawq {
                event_rows.push(r.clone());
            }
        } else if let Some(w) = &self.writer {
            for r in w.borrow().queue.iter() {
                event_rows.push(r.to_json());
            }
        }
        let resolver_stats = match &self.resolver {
            Some(r) => r.borrow().get_stats(),
            None => Value::Null,
        };
        let writer_rec = match &self.writer {
            Some(w) => {
                let wr = w.borrow();
                let stats = wr.get_stats();
                let queue: Vec<Value> = match &self.writer_queue_raw {
                    Some(q) => q.clone(),
                    None => wr.queue.iter().map(|r| r.to_json()).collect(),
                };
                json!({
                    "stats": stats,
                    "queue": queue,
                    "writing": wr.writing,
                    "stopped": wr.stopped,
                    "retryTimer": wr.next_retry_at.is_some(),
                    "queueAlerted": wr.queue_alerted,
                    "lastQueueAlertAt": enc_num(wr.last_queue_alert_at),
                })
            }
            None => Value::Null,
        };
        let errors: Vec<Value> = self
            .logs
            .logs
            .borrow()
            .iter()
            .filter(|l| l.level == "error")
            .map(|l| Value::String(l.msg.clone()))
            .collect();
        let mut out = Map::new();
        if let Some(log) = self.shared.order_log.borrow().clone() {
            out.insert("orderLog".into(), Value::Array(log));
        }
        if let Some(he) = self.shared.host_engine.borrow().clone() {
            out.insert("hostEngine".into(), Value::Array(he));
        }
        out.insert("clock".into(), enc_num(self.now()));
        out.insert("clockIso".into(), Value::String(iso_from_ms(self.now())));
        out.insert(
            "stats".into(),
            if primary.is_null() {
                Value::Null
            } else {
                primary.get("stats").cloned().unwrap_or(Value::Null)
            },
        );
        out.insert(
            "tickRows".into(),
            if primary.is_null() {
                Value::Null
            } else {
                primary.get("tickBuffer").cloned().unwrap_or(Value::Null)
            },
        );
        out.insert("eventRows".into(), Value::Array(event_rows));
        out.insert(
            "callbacks".into(),
            Value::Array(self.shared.callbacks.borrow().clone()),
        );
        out.insert(
            "sentFrames".into(),
            if primary.is_null() {
                Value::Null
            } else {
                primary.get("sentFrames").cloned().unwrap_or(Value::Null)
            },
        );
        out.insert(
            "pullTokenTicks".into(),
            self.last_pull_token_ticks.clone(),
        );
        out.insert(
            "ring".into(),
            if primary.is_null() {
                Value::Null
            } else {
                primary.get("ring").cloned().unwrap_or(Value::Null)
            },
        );
        out.insert(
            "quoteCache".into(),
            if primary.is_null() {
                Value::Null
            } else {
                primary.get("quoteCache").cloned().unwrap_or(Value::Null)
            },
        );
        out.insert(
            "pendingLogs".into(),
            if primary.is_null() {
                Value::Null
            } else {
                primary.get("pendingLogs").cloned().unwrap_or(Value::Null)
            },
        );
        out.insert("errors".into(), Value::Array(errors));
        out.insert("error".into(), Value::Null);
        out.insert("collectors".into(), Value::Array(collectors));
        out.insert(
            "rowsPushed".into(),
            Value::Array(self.shared.rows_pushed.borrow().clone()),
        );
        out.insert("dbWrites".into(), db_writes);
        out.insert("dbQueries".into(), db_queries);
        out.insert(
            "rpcCalls".into(),
            Value::Array(self.shared.chain.borrow().calls.clone()),
        );
        let providers: Vec<Value> = self
            .shared
            .chain
            .borrow()
            .providers
            .iter()
            .map(|p| {
                json!({
                    "idx": enc_num(p.idx as f64),
                    "url": p.url,
                    "network": p.network.clone().unwrap_or_else(undef),
                    "options": p.options.clone().unwrap_or_else(undef),
                })
            })
            .collect();
        out.insert("providers".into(), Value::Array(providers));
        out.insert("resolver".into(), resolver_stats);
        out.insert(
            "resolverPushed".into(),
            Value::Array(self.shared.resolver_pushed.borrow().clone()),
        );
        out.insert("writer".into(), writer_rec);
        out.insert(
            "hooks".into(),
            Value::Array(self.shared.hooks.borrow().clone()),
        );
        out.insert(
            "hookOrder".into(),
            Value::Array(self.shared.hook_order.borrow().clone()),
        );
        out.insert(
            "stopLog".into(),
            Value::Array(self.shared.stop_log.borrow().clone()),
        );
        out.insert(
            "backfillCalls".into(),
            Value::Array(self.shared.backfill_calls.borrow().clone()),
        );
        out.insert(
            "backfillCallbacks".into(),
            Value::Array(self.shared.backfill_callbacks.borrow().clone()),
        );
        out.insert(
            "timerErrors".into(),
            Value::Array(self.shared.timer_errors.borrow().clone()),
        );
        let logs_json: Vec<Value> = self
            .logs
            .logs
            .borrow()
            .iter()
            .map(|l| json!({"level": l.level, "tag": l.tag, "msg": l.msg}))
            .collect();
        out.insert("logs".into(), Value::Array(logs_json));
        out.insert(
            "unhandled".into(),
            Value::Array(self.shared.unhandled.borrow().clone()),
        );
        {
            let mut insts: Vec<Value> =
                self.shared.ws_instances_history.borrow().clone();
            for c in &self.collectors {
                if *c.ws_state.active.borrow() {
                    insts.push(c.ws_state.snap());
                }
            }
            out.insert("wsInstances".into(), Value::Array(insts));
        }
        if op.get("includeTimers").map(|v| jtruthy(v)).unwrap_or(false) {
            out.insert("timers".into(), self.timers_snapshot(false));
        }
        if op.get("slim_collectors").map(|v| jtruthy(v)).unwrap_or(false) {
            if let Some(Value::Array(colls)) = out.get_mut("collectors") {
                for c in colls.iter_mut() {
                    if let Some(obj) = c.as_object_mut() {
                        obj.remove("tickBuffer");
                        if let Some(fa) = obj.get_mut("fa") {
                            if let Some(fao) = fa.as_object() {
                                let mut counts = Map::new();
                                for (k, v) in fao.iter() {
                                    let n = v.as_array().map(|a| a.len()).unwrap_or(0);
                                    counts.insert(k.clone(), enc_num(n as f64));
                                }
                                *fa = json!({"count": Value::Object(counts)});
                            }
                        }
                        if let Some(pool) = obj.get_mut("tokenPool") {
                            if let Some(po) = pool.as_object() {
                                let mut counts = Map::new();
                                for (k, v) in po.iter() {
                                    let n = v.as_array().map(|a| a.len()).unwrap_or(0);
                                    counts.insert(k.clone(), enc_num(n as f64));
                                }
                                *pool = json!({"count": Value::Object(counts)});
                            }
                        }
                    }
                }
            }
        }
        if op.get("omit_logs").map(|v| jtruthy(v)).unwrap_or(false) {
            out.remove("logs");
        }
        if let Some(arr) = op.get("omit").and_then(|v| v.as_array()) {
            for k in arr {
                if let Some(ks) = k.as_str() {
                    out.remove(ks);
                }
            }
        }
        Value::Object(out)
    }

    fn timers_snapshot(&self, active_only: bool) -> Value {
        self.timer_trace
            .borrow()
            .snapshot(self.now(), active_only)
    }
}

fn clone_json_noop(v: &Value) -> Value {
    v.clone()
}

// ── Op execution ────────────────────────────────────────────────────────

type OpRes = Result<OpOutcome, (String, String)>;

fn okv(v: Value) -> OpRes {
    Ok(OpOutcome::Value(v))
}

fn ok_null() -> OpRes {
    Ok(OpOutcome::Value(Value::Null))
}

fn ok_undef() -> OpRes {
    Ok(OpOutcome::Value(undef()))
}

fn backfill_cfg_json(cfg: &BackfillConfig) -> Value {
    json!({
        "enabled": cfg.enabled,
        "maxBlocks": enc_num(cfg.max_blocks),
        "overlapBlocks": enc_num(cfg.overlap_blocks),
        "chunkBlocks": enc_num(cfg.chunk_blocks),
        "rpcUrl": cfg.rpc_url.clone().map(Value::String).unwrap_or(Value::Null),
    })
}

fn parse_backfill_cfg_value(v: &Value) -> Result<Value, (String, String)> {
    normalize_token_create_backfill_config(Some(v))
        .map(|c| backfill_cfg_json(&c))
        .map_err(|e| throw(e))
}

impl Sandbox {
    fn run_op(&mut self, op: &Value) -> OpOutcome {
        match self.try_op(op) {
            Ok(o) => o,
            Err((n, m)) => OpOutcome::Throw(n, m),
        }
    }

    fn try_op(&mut self, op: &Value) -> OpRes {
        let name = str_field(op, "op", "");
        match name.as_str() {
            "new_collector" => self.op_new_collector(op),
            "start" => self.op_start(op),
            "stop" => self.op_stop(op),
            "ws_open" => self.op_ws_open(op),
            "ws_frame" | "ws_emit_message" => self.op_ws_frame(op),
            "ws_close" => self.op_ws_close(op),
            "ws_error" => self.op_ws_error(op),
            "ws_connect_fail" => self.op_ws_connect_fail(op),
            "ws_snapshot_sent" => self.op_ws_snapshot_sent(op),
            "rpc_canned" => {
                self.shared.chain.borrow_mut().add_rule(op, false);
                ok_null()
            }
            "rpc_sequence" => {
                self.shared.chain.borrow_mut().add_rule(op, false);
                ok_null()
            }
            "rpc_fail" => {
                let mut o = op.clone();
                if o.get("error").is_none() {
                    let msg = op
                        .get("message")
                        .and_then(|m| m.as_str())
                        .unwrap_or("rpc fail")
                        .to_string();
                    if let Some(obj) = o.as_object_mut() {
                        obj.insert("error".into(), Value::String(msg));
                    }
                }
                self.shared.chain.borrow_mut().add_rule(&o, false);
                ok_null()
            }
            "provider_failover" => {
                let mut m = op.get("match").cloned().unwrap_or_else(|| json!({}));
                if let Some(obj) = m.as_object_mut() {
                    if let Some(ui) = op.get("urlIndex") {
                        obj.insert("urlIndex".into(), ui.clone());
                    }
                    if let Some(uc) = op.get("urlContains") {
                        obj.insert("urlContains".into(), uc.clone());
                    }
                }
                let mut rule = op.clone();
                if let Some(obj) = rule.as_object_mut() {
                    obj.insert("match".into(), m);
                    obj.remove("error");
                    if let Some(e) = op.get("error") {
                        obj.insert("error".into(), e.clone());
                    }
                    if let Some(e) = op.get("message") {
                        if op.get("error").is_none() {
                            obj.insert("error".into(), e.clone());
                        }
                    }
                }
                self.shared.chain.borrow_mut().add_rule(&rule, false);
                ok_null()
            }
            "rpc_resolve" => {
                let key = str_field(op, "key", "");
                {
                    let mut ch = self.shared.chain.borrow_mut();
                    if !ch.deferred.contains_key(&key) {
                        return Err(throw(format!("rpc_resolve: 未找到 deferred {}", key)));
                    }
                    ch.deferred.remove(&key);
                }
                let value = op.get("value").cloned().unwrap_or(Value::Null);
                self.deliver_deferred_resolution(&key, Ok(value));
                self.flush_microtasks(6);
                ok_null()
            }
            "rpc_reject" => {
                let key = str_field(op, "key", "");
                {
                    let mut ch = self.shared.chain.borrow_mut();
                    if !ch.deferred.contains_key(&key) {
                        return Err(throw(format!("rpc_reject: 未找到 deferred {}", key)));
                    }
                    ch.deferred.remove(&key);
                }
                let err_v = op
                    .get("error")
                    .or_else(|| op.get("value"))
                    .cloned()
                    .unwrap_or_else(|| Value::String("rejected".to_string()));
                let msg = match &err_v {
                    Value::String(s) => s.clone(),
                    Value::Object(o) => o
                        .get("message")
                        .and_then(|m| m.as_str())
                        .map(|s| s.to_string())
                        .unwrap_or_else(|| serde_json::to_string(&err_v).unwrap_or_default()),
                    _ => serde_json::to_string(&err_v).unwrap_or_default(),
                };
                self.deliver_deferred_resolution(&key, Err(msg));
                self.flush_microtasks(6);
                ok_null()
            }
            "wss_canned" | "ws_auto" => {
                let rule = parse_wss_rule(op);
                self.shared.chain.borrow_mut().wss_rules.push(rule);
                ok_null()
            }
            "wss_release" => {
                let key = str_field(op, "key", "");
                let target = self.shared.wss_deferred.borrow_mut().remove(&key);
                let (owner_idx, id_val) = match target {
                    Some(t) => t,
                    None => return Err(throw(format!("wss_release: 未找到 deferred {}", key))),
                };
                let frame = if op.get("error").is_some() {
                    json!({"jsonrpc": "2.0", "id": id_val, "error": op.get("error").cloned().unwrap_or(Value::Null)})
                } else if op.get("response").is_some() {
                    json!({"jsonrpc": "2.0", "id": id_val, "result": op.get("response").cloned().unwrap_or(Value::Null)})
                } else {
                    json!({"jsonrpc": "2.0", "id": id_val, "result": Value::Null})
                };
                let now = self.now();
                self.push_pending_frame(now, owner_idx, frame);
                self.flush_microtasks(6);
                ok_null()
            }
            "db_seed" => {
                let table = str_field(op, "table", "");
                let rows = op.get("rows").and_then(|r| r.as_array()).cloned().unwrap_or_default();
                self.shared.db.borrow_mut().seed(&table, &rows);
                ok_null()
            }
            "db_select_canned" => {
                let mut c = DbSelectCanned {
                    table: str_field(op, "table", ""),
                    filters: op.get("filters").cloned(),
                    in_filters: op.get("inFilters").cloned(),
                    rows: op.get("rows").cloned(),
                    error: op.get("error").cloned(),
                    times: op.get("times").and_then(|x| jnum_opt(x)).map(|x| x as i64),
                    used: 0,
                };
                if c.filters.as_ref().map(|f| f.is_null()).unwrap_or(true) {
                    c.filters = None;
                }
                self.shared.db.borrow_mut().select_canned.push(c);
                ok_null()
            }
            "db_insert_result" => {
                let mut db = self.shared.db.borrow_mut();
                if op.get("clear").map(|v| jtruthy(v)).unwrap_or(false) {
                    db.insert_rules.clear();
                } else {
                    let err = op.get("error").cloned().unwrap_or(Value::Null);
                    db.insert_rules.push(DbErrorRule {
                        table: opt_str_field(op, "table").unwrap_or_else(|| "*".to_string()),
                        op: None,
                        error: Some(err),
                        times: op.get("times").and_then(|x| jnum_opt(x)).map(|x| x as i64),
                        match_rows: op.get("matchRows").cloned(),
                        used: 0,
                    });
                }
                ok_null()
            }
            "db_upsert_result" => {
                let mut db = self.shared.db.borrow_mut();
                if op.get("clear").map(|v| jtruthy(v)).unwrap_or(false) {
                    db.upsert_rules.clear();
                } else {
                    let err = op.get("error").cloned().unwrap_or(Value::Null);
                    db.upsert_rules.push(DbErrorRule {
                        table: opt_str_field(op, "table").unwrap_or_else(|| "*".to_string()),
                        op: None,
                        error: Some(err),
                        times: op.get("times").and_then(|x| jnum_opt(x)).map(|x| x as i64),
                        match_rows: op.get("matchRows").cloned(),
                        used: 0,
                    });
                }
                ok_null()
            }
            "db_fail_table" => {
                let table = str_field(op, "table", "");
                let mut db = self.shared.db.borrow_mut();
                let fail_false = op.get("fail").map(|v| v == &Value::Bool(false)).unwrap_or(false);
                let err_null = op.get("error").map(|v| v.is_null()).unwrap_or(false);
                if fail_false || err_null {
                    db.fail_tables.remove(&table);
                } else {
                    let err_v = match op.get("error") {
                        Some(Value::Object(_)) => op.get("error").cloned().unwrap_or(Value::Null),
                        Some(Value::String(s)) => json!({"message": s}),
                        Some(v) if !v.is_null() && !is_undef_marker(v) => {
                            json!({"message": js_string_of_val(v)})
                        }
                        _ => json!({"message": format!("mock fail {}", table)}),
                    };
                    db.fail_tables.insert(table, err_v);
                }
                ok_null()
            }
            "db_clear_errors" => {
                let mut db = self.shared.db.borrow_mut();
                db.fail_tables.clear();
                if op.get("insert") != Some(&Value::Bool(false)) {
                    db.insert_rules.clear();
                }
                if op.get("upsert") != Some(&Value::Bool(false)) {
                    db.upsert_rules.clear();
                }
                if op.get("select").map(|v| jtruthy(v)).unwrap_or(false) {
                    db.select_canned.clear();
                }
                ok_null()
            }
            "db_seed_quote_rows" => {
                let count = num_field(op, "count", 0.0) as i64;
                let id_base = num_field(op, "idBase", 1.0) as i64;
                let tokens = num_field(op, "tokens", 7.0) as i64;
                let block_base = num_field(op, "blockBase", 100.0) as i64;
                let per_block = num_field(op, "perBlock", 2.0) as i64;
                let invalid_every = num_field(op, "invalidEvery", 0.0) as i64;
                let zero_every = num_field(op, "zeroEvery", 0.0) as i64;
                let mut rows: Vec<Value> = Vec::new();
                for i in 0..count {
                    let id = id_base + i;
                    let payload = if invalid_every > 0 && i % invalid_every == 0 {
                        json!({
                            "token": format!("0x{:x}", 0x9000 + i),
                            "quoteToken": Value::Null,
                            "blockNumber": "bad",
                            "logIndex": i,
                        })
                    } else {
                        let tok = format!("0x{:0>40}", format!("{:x}", 0x1000 + (i % tokens)));
                        let quote = if zero_every > 0 && i % zero_every == 0 {
                            format!("0x{}", "0".repeat(40))
                        } else {
                            format!("0x{:0>40}", format!("{:x}", 0x5000 + (i % 3)))
                        };
                        json!({
                            "token": tok,
                            "quoteToken": quote,
                            "blockNumber": block_base + i / per_block.max(1),
                            "logIndex": i % per_block.max(1),
                        })
                    };
                    rows.push(json!({
                        "id": id,
                        "kind": "token_quote_set",
                        "platform": "flap",
                        "payload": payload,
                    }));
                }
                if op.get("mixOrder").map(|v| jtruthy(v)).unwrap_or(false) {
                    let n = rows.len();
                    let half = (n + 1) / 2;
                    let mut first: Vec<Value> = rows[..half].to_vec();
                    first.reverse();
                    let mut second: Vec<Value> = rows[half..].to_vec();
                    second.reverse();
                    first.extend(second);
                    rows = first;
                }
                self.shared.db.borrow_mut().seed("wss_events", &rows);
                ok_null()
            }
            "clock_advance_ms" | "timer_advance_ms" => {
                let ms = num_field(op, "ms", 0.0);
                let target = self.now() + ms;
                self.advance_to(target);
                okv(json!({
                    "clock": enc_num(self.now()),
                    "timerErrors": enc_num(self.shared.timer_errors.borrow().len() as f64),
                }))
            }
            "flush_microtasks" => {
                let rounds = num_field(op, "rounds", 6.0) as usize;
                self.flush_microtasks(rounds);
                ok_null()
            }
            "set_immediate_flush" => {
                self.flush_microtasks(4);
                ok_null()
            }
            "set_field" => self.op_set_field(op),
            "get_field" => self.op_get_field(op),
            "set_env" => {
                let mut env = self.shared.env.borrow_mut();
                if let Some(obj) = op.get("env").and_then(|e| e.as_object()) {
                    for (k, v) in obj {
                        if v.is_null() || is_undef_marker(v) {
                            env.remove(k);
                        } else {
                            env.insert(k.clone(), js_string_of_val(v));
                        }
                    }
                }
                ok_null()
            }
            "config_probe" => self.op_config_probe(op),
            "constants" => self.op_constants(op),
            "call" => self.op_call(op),
            "call_async_start" => self.op_call_async_start(op),
            "call_async_wait" => self.op_call_async_wait(op),
            "new_sender_resolver" => {
                let cfg = op.get("config").cloned().unwrap_or_else(|| json!({}));
                self.resolver_logger_this = op.get("logger_this") == Some(&Value::Bool(true));
                self.make_resolver(&cfg);
                ok_null()
            }
            "new_writer" => {
                let cfg = op.get("config").cloned().unwrap_or_else(|| json!({}));
                let mut writer = WssEventWriter::new(
                    WssEventWriterConfig::from_json(Some(&cfg)),
                );
                writer.set_timer_trace(self.timer_trace.clone());
                let w = Rc::new(RefCell::new(writer));
                self.writer = Some(w.clone());
                *self.shared.writer.borrow_mut() = Some(w);
                ok_null()
            }
            "writer_start" => {
                let w = match &self.writer {
                    Some(w) => w.clone(),
                    None => return Err(throw("writer_start: 无 writer")),
                };
                self.writer_queue_raw = None;
                w.borrow_mut().start(&self.writer_logger, self.now());
                self.flush_microtasks(2);
                ok_null()
            }
            "writer_enqueue" | "writer_start_enqueue" => {
                let w = match &self.writer {
                    Some(w) => w.clone(),
                    None => return Err(throw("writer_enqueue: 无 writer")),
                };
                let kind = str_field(op, "kind", "");
                let platform = str_field(op, "platform", "");
                let info = op.get("info").cloned().unwrap_or_else(|| undef());
                let now = self.now();
                let mut db = DbHandle(self.shared.db.clone());
                let logger = self.writer_logger.clone();
                self.writer_queue_raw = None;
                w.borrow_mut()
                    .enqueue(&kind, &platform, &info, Some(&mut db), now, &logger);
                self.flush_microtasks(4);
                ok_null()
            }
            "writer_flush" => {
                let w = match &self.writer {
                    Some(w) => w.clone(),
                    None => return Err(throw("writer_flush: 无 writer")),
                };
                let now = self.now();
                let mut db = DbHandle(self.shared.db.clone());
                let logger = self.writer_logger.clone();
                self.writer_queue_raw = None;
                w.borrow_mut().flush(&mut db, now, &logger);
                self.flush_microtasks(4);
                ok_null()
            }
            "writer_stop" => {
                let w = match &self.writer {
                    Some(w) => w.clone(),
                    None => return Err(throw("writer_stop: 无 writer")),
                };
                let now = self.now();
                let mut db = DbHandle(self.shared.db.clone());
                let logger = self.writer_logger.clone();
                self.writer_queue_raw = None;
                w.borrow_mut().stop(&mut db, now, &logger);
                self.flush_microtasks(4);
                ok_null()
            }
            "writer_watermark" => {
                let w = match &self.writer {
                    Some(w) => w.clone(),
                    None => return Err(throw("writer_watermark: 无 writer")),
                };
                let now = self.now();
                let logger = self.writer_logger.clone();
                w.borrow_mut().check_queue_watermark(now, &logger);
                ok_null()
            }
            "resolver_submit" => self.op_resolver_submit(op),
            "resolver_submit_collector" => self.op_resolver_submit_collector(op),
            "pending_fill" => self.op_pending_fill(op),
            "head_bulk" => self.op_head_bulk(op),
            "dedupe_fill" => self.op_dedupe_fill(op),
            "writer_flush_with_late_enqueue" => self.op_writer_flush_with_late_enqueue(op),
            "resolver_set_router" => {
                let rc = match &self.resolver {
                    Some(r) => r.clone(),
                    None => return Err(throw("resolver_set_router: 无 resolver")),
                };
                let tx_hash = str_field(op, "txHash", "");
                let user = str_field(op, "user", "");
                rc.borrow_mut().set_router_event_user(&tx_hash, &user);
                ok_null()
            }
            "attach_wss_stub" => {
                if self.resolver.is_none() {
                    return Err(throw("attach_wss_stub: 无 resolver"));
                }
                self.wss_stub_calls_present = true;
                self.wss_stub_mode = if str_field(op, "mode", "") == "throw" {
                    "throw".to_string()
                } else {
                    "ok".to_string()
                };
                self.wss_stub_message = opt_str_field(op, "message");
                self.wss_stub_response = op.get("response").cloned().unwrap_or_else(undef);
                self.install_wss_stub();
                ok_null()
            }
            "quote_rate_stub" => self.op_quote_rate_stub(op),
            "stub_sleep_noop" => {
                // Sync core has no sleep; record nothing (snapshot does not include sleepCalls).
                let idx = self.current_collector_idx(op.get("target"))?;
                let _ = idx;
                ok_null()
            }
            "fa_stub" => self.op_fa_stub(op),
            "ring_bulk" => self.op_ring_bulk(op),
            "ring_push_one" => self.op_ring_push_one(op),
            "ring_pull" => self.op_ring_pull(op),
            "push_ticks" => self.op_push_ticks(op),
            "push_tick" => self.op_push_tick(op),
            "backfill_load_watermark" => self.op_backfill_load_watermark(op),
            "backfill_run" => self.op_backfill_run(op),
            "bf_needs" => self.op_bf_needs(op),
            "engine_host_drive_note" => self.op_engine_host_drive_note(op),
            "snapshot" => {
                let snap = self.snapshot(op);
                okv(snap)
            }
            "timers_snapshot" => {
                let active_only = op.get("active_only") == Some(&Value::Bool(true));
                okv(self.timers_snapshot(active_only))
            }
            "cli_run" => self.op_cli_run(op),
            "fa_two_phase" => self.op_fa_two_phase(op),
            other => Err(throw(format!("未知 op: {}", other))),
        }
    }
}

impl Sandbox {
    fn op_new_collector(&mut self, op: &Value) -> OpRes {
        let platform_js = {
            let p = str_field(op, "platform", "fourmeme");
            if p.is_empty() { "fourmeme".to_string() } else { p }
        };
        let platform = if platform_js == "flap" {
            Platform::Flap
        } else {
            Platform::Fourmeme
        };
        let config_val = match op.get("config") {
            Some(v) if !is_undef_marker(v) => v.clone(),
            _ => {
                let key = if platform == Platform::Flap {
                    "flapWs"
                } else {
                    "fourmemeWs"
                };
                let ws_cfg = match op.get("ws_config") {
                    Some(v) if !is_undef_marker(v) && !v.is_null() => v.clone(),
                    _ => json!({}),
                };
                json!({key: ws_cfg})
            }
        };
        let env = self.shared.env_config();
        let cfg = CollectorConfig::from_full_config(platform, &config_val, &env)
            .map_err(|e| throw(e))?;

        // Resolver selection (JS: 'existing' || true -> existing; 'new' -> new).
        let ur = op.get("use_resolver");
        let ur_str = ur.and_then(|v| v.as_str()).unwrap_or("");
        let mut uses_resolver = false;
        let mut resolver_opt: Option<Rc<RefCell<SenderResolver>>> = None;
        if ur_str == "existing" || ur == Some(&Value::Bool(true)) {
            match &self.resolver {
                Some(r) => {
                    resolver_opt = Some(r.clone());
                    uses_resolver = true;
                }
                None => return Err(throw("new_collector: use_resolver=existing 但无 resolver")),
            }
        } else if ur_str == "new" {
            let cfg_v = op
                .get("resolver_config")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let rc = self.make_resolver(&cfg_v);
            resolver_opt = Some(rc);
            uses_resolver = true;
        }

        let label = opt_str_field(op, "label")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| platform_js.clone());

        let callbacks_enabled: Vec<String> = match op.get("callbacks") {
            None => vec![
                "onTokenCreate".to_string(),
                "onTick".to_string(),
                "onGraduation".to_string(),
                "onQuoteSet".to_string(),
                "onBackfillTokenCreate".to_string(),
            ],
            Some(v) if is_undef_marker(v) => vec![
                "onTokenCreate".to_string(),
                "onTick".to_string(),
                "onGraduation".to_string(),
                "onQuoteSet".to_string(),
                "onBackfillTokenCreate".to_string(),
            ],
            Some(Value::Array(a)) => a
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect(),
            Some(Value::Object(o)) => o
                .iter()
                .filter(|(_, v)| jtruthy(v))
                .map(|(k, _)| k.clone())
                .collect(),
            Some(Value::Null) => Vec::new(),
            Some(_) => Vec::new(),
        };
        let order_log_enabled = op.get("order_log") == Some(&Value::Bool(true))
            || op.get("callbacks_spec").and_then(|v| v.as_str()) == Some("host");
        if order_log_enabled {
            let mut ol = self.shared.order_log.borrow_mut();
            if ol.is_none() {
                *ol = Some(Vec::new());
            }
        }
        if op.get("callbacks_spec").and_then(|v| v.as_str()) == Some("host") {
            *self.shared.host_callbacks.borrow_mut() = true;
        }
        let mut callbacks_enabled = callbacks_enabled;
        if *self.shared.host_callbacks.borrow() && platform == Platform::Fourmeme {
            callbacks_enabled.retain(|n| n != "onQuoteSet");
        }
        let callbacks_handle = FixtureCallbacksHandle {
            shared: self.shared.clone(),
            enabled: callbacks_enabled.clone(),
            label: label.clone(),
            platform: platform_js.clone(),
        };

        let with_fa = op.get("with_fa") != Some(&Value::Bool(false));
        let with_pool = op.get("with_pool") != Some(&Value::Bool(false));
        let fa = if with_fa {
            let fa_op = op.get("fa").cloned().unwrap_or_else(|| json!({}));
            let mut cfg = FaCfgState::default_cfg();
            if let Some(arr) = fa_op.get("outlierTokens").and_then(|x| x.as_array()) {
                for t in arr {
                    cfg.outlier_tokens
                        .insert(js_string_of_val(t).to_lowercase());
                }
            }
            if let Some(arr) = fa_op.get("outlierSeq").and_then(|x| x.as_array()) {
                cfg.outlier_seq = Some(arr.iter().map(jtruthy).collect());
            }
            if let Some(v) = fa_op.get("priceAccepted") {
                cfg.price_accepted = jtruthy(v);
            }
            if let Some(v) = fa_op.get("throwOnApply") {
                cfg.throw_on_apply = v == &Value::Bool(true);
            }
            if let Some(v) = fa_op.get("throwOnApplyMsg").and_then(|x| x.as_str()) {
                if !v.is_empty() {
                    cfg.throw_on_apply_msg = Some(v.to_string());
                }
            }
            Some(FixtureFaHandle::new(cfg, self.shared.order_log.clone()))
        } else {
            None
        };
        let pool = if with_pool {
            let existing: Vec<Value> = op
                .get("pool")
                .and_then(|p| p.get("existing"))
                .and_then(|e| e.as_array())
                .cloned()
                .unwrap_or_default();
            Some(FixturePoolHandle::new(&existing))
        } else {
            None
        };

        let hooks_enabled = op.get("hooks") == Some(&Value::Bool(true));
        let watermark_throws = op.get("hookWatermarkThrows") == Some(&Value::Bool(true));
        let hooks_handle = FixtureHooksHandle {
            shared: self.shared.clone(),
            enabled: hooks_enabled,
            watermark_throws,
        };
        let spy_set_experiment_id = op.get("spy_set_experiment_id") == Some(&Value::Bool(true));

        let ws_state = make_ws_state();
        let idx = self.collectors.len();
        let ws_idx = Rc::new(RefCell::new(Some(idx)));
        let clock: Rc<dyn Clock> = Rc::new(self.clock.clone());
        let logger: Rc<dyn Logger> = Rc::new(TaggedLogger {
            store: self.logs.clone(),
            tag: platform.log_tag().to_string(),
        });
        let ws = FixtureWsTransport {
            state: ws_state.clone(),
            shared: self.shared.clone(),
            collector_idx: ws_idx.clone(),
        };
        let rpc = ChainRpcView {
            shared: self.shared.clone(),
            platform,
            tm2: cfg.token_manager_v2.clone(),
            portal: cfg.portal.clone(),
            ensured_pcs: false,
            pcs_idx: 0,
            helper_idx: None,
            bnb_idx: None,
        };
        let db = DbHandle(self.shared.db.clone());
        let mut deps = CollectorDeps {
            clock,
            logger,
            ws: Box::new(ws),
            rpc: Box::new(rpc),
            db: Some(Box::new(db)),
            factor: None,
            token_pool: None,
            callbacks: Box::new(callbacks_handle),
            hooks: Box::new(hooks_handle),
            latency: Box::new(NoopLatency),
        };
        if let Some(fa_handle) = &fa {
            deps.factor = Some(Box::new(fa_handle.clone()));
        }
        if let Some(pool_handle) = &pool {
            deps.token_pool = Some(Box::new(pool_handle.clone()));
        }
        let mut collector = Collector::with_config(platform, cfg, deps);
        collector.set_entry_id_namespace(idx as u64 + 1);
        collector.set_timer_trace(self.timer_trace.clone());
        self.collectors.push(CollectorInst {
            platform,
            platform_name: platform_js.clone(),
            label,
            collector,
            uses_resolver,
            fa,
            pool,
            hooks_enabled,
            spy_set_experiment_id,
            set_experiment_id_calls: 0,
            ws_state,
            ws_idx,
            callbacks_enabled,
            callback_label: platform_js.clone(),
            queue_extra_calls: Vec::new(),
        });
        let _ = resolver_opt;
        okv(json!({
            "index": enc_num(idx as f64),
            "platform": platform_js,
        }))
    }

    fn op_start(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let res_rc = self.resolver.clone();
        let mut rguard = res_rc.as_ref().map(|rc| rc.borrow_mut());
        let r = self.collectors[idx]
            .collector
            .start()
            .map_err(|e| throw(e.message()));
        drop(rguard);
        r?;
        self.flush_microtasks(4);
        ok_null()
    }

    fn op_stop(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        self.collectors[idx].collector.stop(None);
        if *self.collectors[idx].ws_state.active.borrow() {
            *self.collectors[idx].ws_state.ready_state.borrow_mut() = WS_CLOSED;
        }
        self.flush_microtasks(6);
        self.route_resolved();
        ok_null()
    }

    fn op_ws_open(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        if !self.collectors[idx].collector.ws_present() {
            return Err(throw("ws_open: collector 无 _ws（是否已 start/connect？）"));
        }
        *self.collectors[idx].ws_state.ready_state.borrow_mut() = WS_OPEN;
        let res_rc = self.resolver.clone();
        let mut rguard = res_rc.as_ref().map(|rc| rc.borrow_mut());
        self.collectors[idx]
            .collector
            .on_ws_open(rguard.as_deref_mut());
        drop(rguard);
        if let Some(rc) = &self.resolver {
            struct BridgeWssFn {
                shared: Shared,
                owner_idx: usize,
            }
            impl WssRpcFn for BridgeWssFn {
                fn call(
                    &mut self,
                    method: &str,
                    params: &[Value],
                    timeout_ms: f64,
                ) -> Result<Value, String> {
                    let mut seq = self.shared.bridge_seq.borrow_mut();
                    *seq += 1;
                    let synth = format!("__wss_bridge_{}", *seq);
                    drop(seq);
                    self.shared.bridge_pending.borrow_mut().push(BridgePending {
                        synth_key: synth.clone(),
                        owner_idx: self.owner_idx,
                        method: method.to_string(),
                        params: Value::Array(params.to_vec()),
                        timeout_ms,
                        sent: false,
                        rpc_id: None,
                    });
                    Err(format!("__deferred__:{}", synth))
                }
            }
            rc.borrow_mut().attach_wss(Box::new(BridgeWssFn {
                shared: self.shared.clone(),
                owner_idx: idx,
            }));
        }
        self.flush_microtasks(6);
        ok_null()
    }

    fn op_ws_frame(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        if !self.collectors[idx].collector.ws_present() {
            return Err(throw("ws_frame: collector 无 _ws"));
        }
        let raw_v = op.get("raw").or_else(|| op.get("data")).cloned().unwrap_or(Value::Null);
        let raw = match &raw_v {
            Value::String(s) => s.clone(),
            other => serde_json::to_string(other).unwrap_or_else(|_| "null".to_string()),
        };
        let res_rc = self.resolver.clone();
        let mut rguard = res_rc.as_ref().map(|rc| rc.borrow_mut());
        let _ = self.collectors[idx]
            .collector
            .on_ws_frame(&raw, rguard.as_deref_mut());
        drop(rguard);
        self.flush_microtasks(8);
        ok_null()
    }

    fn op_ws_close(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        if !self.collectors[idx].collector.ws_present() {
            return Err(throw("ws_close: collector 无 _ws"));
        }
        let code = match op.get("code") {
            Some(v) if !is_undef_marker(v) => num_field(op, "code", 1006.0) as i64,
            _ => 1006,
        };
        let reason = opt_str_field(op, "reason").unwrap_or_default();
        *self.collectors[idx].ws_state.ready_state.borrow_mut() = WS_CLOSED;
        self.collectors[idx].collector.on_ws_close(code, &reason);
        self.flush_microtasks(4);
        ok_null()
    }

    fn op_ws_error(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        if !self.collectors[idx].collector.ws_present() {
            return Err(throw("ws_error: collector 无 _ws"));
        }
        let msg = opt_str_field(op, "message")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "boom".to_string());
        self.collectors[idx].collector.on_ws_error(&msg);
        self.flush_microtasks(2);
        ok_null()
    }

    fn op_ws_connect_fail(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        if !self.collectors[idx].collector.ws_present() {
            return Err(throw("ws_connect_fail: collector 无 _ws"));
        }
        let msg = opt_str_field(op, "message")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "connect fail".to_string());
        self.collectors[idx].collector.on_ws_error(&msg);
        *self.collectors[idx].ws_state.ready_state.borrow_mut() = WS_CLOSED;
        self.collectors[idx].collector.on_ws_close(1006, "connect fail");
        self.flush_microtasks(4);
        ok_null()
    }

    fn op_ws_snapshot_sent(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        if !self.collectors[idx].collector.ws_present() {
            return ok_null();
        }
        let frames: Vec<Value> = self.collectors[idx]
            .ws_state
            .sent_strings
            .borrow()
            .iter()
            .map(|s| serde_json::from_str::<Value>(s).unwrap_or_else(|_| Value::String(s.clone())))
            .collect();
        okv(Value::Array(frames))
    }
}

fn raw_cfg_get(raw: &Value, key: &str, def: Value) -> Value {
    match raw.get(key) {
        None | Some(Value::Null) => def,
        Some(v) if is_undef_marker(v) => def,
        Some(v) => v.clone(),
    }
}

fn resolver_raw_cfg_values(raw: &Value) -> Value {
    let mut out = Map::new();
    // _rpcMode = cfg.rpcMode || 'urls'
    let mode = match raw.get("rpcMode") {
        Some(Value::String(s)) if !s.is_empty() => Value::String(s.clone()),
        Some(v) if !v.is_null() && !is_undef_marker(v) && jtruthy(v) => v.clone(),
        _ => Value::String("urls".to_string()),
    };
    out.insert("_rpcMode".into(), mode);
    let urls_cfg = match raw.get("rpcUrls") {
        Some(Value::Array(a)) => Value::Array(a.clone()),
        _ => Value::Null,
    };
    out.insert("_rpcUrlsCfg".into(), urls_cfg);
    let puts = [
        ("_concurrency", "concurrency", 4.0f64),
        ("_backlogLimit", "backlogLimit", 20000.0),
        ("_retryLimit", "retryLimit", 2.0),
        ("_retryDelayMs", "retryDelayMs", 3000.0),
        ("_kindCacheLimit", "kindCacheLimit", 200000.0),
        ("_txFromCacheLimit", "txFromCacheLimit", 50000.0),
        ("_logEvery", "logEvery", 10000.0),
        ("_blockCacheLimit", "blockCacheLimit", 16.0),
        ("_routerEventMapLimit", "routerEventMapLimit", 50000.0),
        ("_callTimeoutMs", "callTimeoutMs", 0.0),
        ("_seqCacheLimit", "seqCacheLimit", 100000.0),
        ("_shapeBreakerThreshold", "shapeBreakerThreshold", 10.0),
        ("_shapeBreakerPauseMs", "shapeBreakerPauseMs", 600000.0),
        ("_wssInflightLimit", "wssInflightLimit", 32.0),
        ("_wssRequestTimeoutMs", "wssRequestTimeoutMs", 8000.0),
        ("_wssErrorBreakerThreshold", "wssErrorBreakerThreshold", 5.0),
        ("_wssCooldownMs", "wssCooldownMs", 600000.0),
    ];
    for (field, key, def) in puts {
        let v = raw_cfg_get(raw, key, enc_num(def));
        out.insert(field.into(), v);
    }
    out.insert(
        "routerEventMapEnabled".into(),
        Value::Bool(raw.get("routerEventMap") != Some(&Value::Bool(false))),
    );
    out.insert(
        "defaultRpcUrls".into(),
        Value::Array(default_rpc_urls().into_iter().map(Value::String).collect()),
    );
    out.insert("kindEoa".into(), Value::String(KIND_EOA.into()));
    Value::Object(out)
}

fn resolver_resolve_urls_value(raw: &Value, env: &EnvConfig) -> Result<Value, (String, String)> {
    let mode = match raw.get("rpcMode") {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        _ => "urls".to_string(),
    };
    if mode == "ankrFromEnv" {
        match resolve_ankr_http_url_from_env(env) {
            Some(u) => Ok(Value::Array(vec![Value::String(u)])),
            None => Err(throw(
                "senderResolve.rpcMode=ankrFromEnv 但 ANKR_WS_URL/ANKR_API_KEY 均无法推导出合格 key",
            )),
        }
    } else if let Some(Value::Array(a)) = raw.get("rpcUrls") {
        if !a.is_empty() {
            return Ok(Value::Array(a.clone()));
        }
        Ok(Value::Array(
            default_rpc_urls().into_iter().map(Value::String).collect(),
        ))
    } else {
        Ok(Value::Array(
            default_rpc_urls().into_iter().map(Value::String).collect(),
        ))
    }
}

fn js_map_entries(v: &Value) -> Option<Vec<(Value, Value)>> {
    if let Some(Value::Array(pairs)) = v.get("$jsMap") {
        return Some(
            pairs
                .iter()
                .filter_map(|p| p.as_array().filter(|a| a.len() == 2).map(|a| (a[0].clone(), a[1].clone())))
                .collect(),
        );
    }
    if let Some(o) = v.as_object() {
        return Some(
            o.iter()
                .map(|(k, val)| (Value::String(k.clone()), val.clone()))
                .collect(),
        );
    }
    if let Some(a) = v.as_array() {
        if a.iter().all(|p| p.as_array().map(|x| x.len() == 2).unwrap_or(false)) {
            return Some(
                a.iter()
                    .filter_map(|p| p.as_array().map(|x| (x[0].clone(), x[1].clone())))
                    .collect(),
            );
        }
    }
    None
}

fn js_set_values(v: &Value) -> Option<Vec<Value>> {
    if let Some(Value::Array(a)) = v.get("$jsSet") {
        return Some(a.clone());
    }
    if let Some(a) = v.as_array() {
        return Some(a.clone());
    }
    if let Some(o) = v.as_object() {
        return Some(o.keys().map(|k| Value::String(k.clone())).collect());
    }
    None
}

impl Sandbox {
    fn resolve_field_target_idx(&self, target: Option<&Value>) -> Result<usize, (String, String)> {
        match target {
            None | Some(Value::Null) => self.current_collector_idx(None),
            Some(Value::String(s)) if s == "collector" => self.current_collector_idx(None),
            Some(_) => self.current_collector_idx(target),
        }
    }

    fn op_set_field(&mut self, op: &Value) -> OpRes {
        let path = str_field(op, "path", "");
        let value = op.get("value").cloned().unwrap_or(Value::Null);
        let target_v = op.get("target");
        let target_s = target_v.and_then(|v| v.as_str()).unwrap_or("collector");
        if target_s == "resolver" {
            let rc = match &self.resolver {
                Some(r) => r.clone(),
                None => return Err(throw(format!("set_field: target 不存在 ({})", path))),
            };
            let mut r = rc.borrow_mut();
            let raw_key = match path.as_str() {
                "_concurrency" => Some("concurrency"),
                "_backlogLimit" => Some("backlogLimit"),
                "_retryLimit" => Some("retryLimit"),
                "_retryDelayMs" => Some("retryDelayMs"),
                "_kindCacheLimit" => Some("kindCacheLimit"),
                "_txFromCacheLimit" => Some("txFromCacheLimit"),
                "_logEvery" => Some("logEvery"),
                "_blockCacheLimit" => Some("blockCacheLimit"),
                "_routerEventMapLimit" => Some("routerEventMapLimit"),
                "_callTimeoutMs" => Some("callTimeoutMs"),
                "_seqCacheLimit" => Some("seqCacheLimit"),
                "_shapeBreakerThreshold" => Some("shapeBreakerThreshold"),
                "_shapeBreakerPauseMs" => Some("shapeBreakerPauseMs"),
                "_wssInflightLimit" => Some("wssInflightLimit"),
                "_wssRequestTimeoutMs" => Some("wssRequestTimeoutMs"),
                "_wssErrorBreakerThreshold" => Some("wssErrorBreakerThreshold"),
                "_wssCooldownMs" => Some("wssCooldownMs"),
                "_routerEventMapEnabled" => Some("routerEventMap"),
                "_rpcMode" => Some("rpcMode"),
                "_rpcUrlsCfg" => Some("rpcUrls"),
                _ => None,
            };
            if let Some(rk) = raw_key {
                let raw = self
                    .resolver_raw_cfg
                    .get_or_insert_with(|| json!({}));
                if let Some(o) = raw.as_object_mut() {
                    o.insert(rk.to_string(), value.clone());
                }
            }
            match path.as_str() {
                "_rpcMode" => r.cfg.rpc_mode = js_string_of_val(&value),
                "_rpcUrlsCfg" => {
                    r.cfg.rpc_urls = match &value {
                        Value::Array(a) => Some(
                            a.iter()
                                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                .collect(),
                        ),
                        Value::Null => None,
                        _ => r.cfg.rpc_urls.clone(),
                    }
                }
                "_concurrency" => r.cfg.concurrency = jnum(&value, 4.0),
                "_backlogLimit" => r.cfg.backlog_limit = jnum(&value, 20000.0),
                "_retryLimit" => r.cfg.retry_limit = jnum(&value, 2.0),
                "_retryDelayMs" => r.cfg.retry_delay_ms = jnum(&value, 3000.0),
                "_kindCacheLimit" => r.cfg.kind_cache_limit = jnum(&value, 200000.0),
                "_txFromCacheLimit" => r.cfg.tx_from_cache_limit = jnum(&value, 50000.0),
                "_logEvery" => r.cfg.log_every = jnum(&value, 10000.0),
                "_blockCacheLimit" => r.cfg.block_cache_limit = jnum(&value, 16.0),
                "_routerEventMapLimit" => r.cfg.router_event_map_limit = jnum(&value, 50000.0),
                "_callTimeoutMs" => r.cfg.call_timeout_ms = jnum(&value, 0.0),
                "_seqCacheLimit" => r.cfg.seq_cache_limit = jnum(&value, 100000.0),
                "_shapeBreakerThreshold" => r.cfg.shape_breaker_threshold = jnum(&value, 10.0),
                "_shapeBreakerPauseMs" => r.cfg.shape_breaker_pause_ms = jnum(&value, 600000.0),
                "_wssInflightLimit" => r.cfg.wss_inflight_limit = jnum(&value, 32.0),
                "_wssRequestTimeoutMs" => r.cfg.wss_request_timeout_ms = jnum(&value, 8000.0),
                "_wssErrorBreakerThreshold" => r.cfg.wss_error_breaker_threshold = jnum(&value, 5.0),
                "_wssCooldownMs" => r.cfg.wss_cooldown_ms = jnum(&value, 600000.0),
                "_stopped" => r.stopped = jtruthy(&value),
                "_wssErrorStreak" => {
                    let (_, cu) = r.wss_state();
                    r.set_wss_breaker_state(jnum(&value, 0.0) as i64, cu);
                }
                "_wssCooldownUntil" => {
                    let (st, _) = r.wss_state();
                    r.set_wss_breaker_state(st, jnum(&value, 0.0));
                }
                "_shapeDegradeStreak" => {
                    let pu = r.prefetch_paused_until();
                    r.set_shape_breaker_state(jnum(&value, 0.0) as i64, pu);
                }
                "_prefetchPausedUntil" => {
                    let st = r.shape_degrade_streak();
                    r.set_shape_breaker_state(st, jnum(&value, 0.0));
                }
                "_routerEventMapEnabled" => r.cfg.router_event_map = jtruthy(&value),
                _ => return Err(throw(format!("set_field: resolver.{} 不支持", path))),
            }
            return ok_null();
        }
        if target_s == "writer" {
            let w = match &self.writer {
                Some(w) => w.clone(),
                None => return Err(throw(format!("set_field: target 不存在 ({})", path))),
            };
            let mut wr = w.borrow_mut();
            match path.as_str() {
                "_retryMs" => wr.cfg.event_retry_ms = jnum(&value, 30000.0),
                "_alertThresholdRows" => wr.cfg.event_alert_threshold_rows = jnum(&value, 1000.0),
                "_alertReAlertMs" => wr.cfg.event_alert_re_alert_ms = jnum(&value, 600000.0),
                "_stopped" => wr.stopped = jtruthy(&value),
                "_queueAlerted" => wr.queue_alerted = jtruthy(&value),
                "_lastQueueAlertAt" => wr.last_queue_alert_at = jnum(&value, 0.0),
                "_queue" => {
                    let mut q: VecDeque<WssEventRow> = VecDeque::new();
                    if let Some(arr) = value.as_array() {
                        for r in arr {
                            let kind = str_field(r, "kind", "");
                            let platform = str_field(r, "platform", "");
                            let token_address = r.get("token_address").cloned().unwrap_or(Value::Null);
                            let payload = r.get("payload").cloned().unwrap_or_else(|| json!({}));
                            let block_time = r.get("block_time").cloned().unwrap_or(Value::Null);
                            q.push_back(WssEventRow {
                                kind,
                                platform,
                                token_address,
                                payload,
                                block_time,
                                raw: Some(r.clone()),
                            });
                        }
                    }
                    wr.queue = q;
                    self.writer_queue_raw = Some(value.as_array().cloned().unwrap_or_default());
                }
                _ => return Err(throw(format!("set_field: writer.{} 不支持", path))),
            }
            return ok_null();
        }
        let idx = self.resolve_field_target_idx(target_v)?;
        if target_s == "ctx" {
            return Err(throw(format!("set_field: ctx.{} 不支持", path)));
        }
        let c = &mut self.collectors[idx].collector;
        let cfg = c.config_mut();
        match path.as_str() {
            "_wsUrl" => {
                cfg.ws_url = match &value {
                    Value::String(s) => Some(s.clone()),
                    _ => None,
                }
            }
            "_dryRun" => cfg.dry_run = value == Value::Bool(true),
            "_pingIntervalMs" => cfg.ping_interval_ms = jnum(&value, 10000.0),
            "_reconnectMinDelay" => cfg.reconnect.min_delay_ms = jnum(&value, 2000.0),
            "_reconnectMaxDelay" => cfg.reconnect.max_delay_ms = jnum(&value, 60000.0),
            "_tickFlushIntervalMs" => {
                let v = jnum(&value, 2000.0);
                cfg.tick_buffer.raw_flush_interval_ms = Some(v);
                cfg.tick_buffer.flush_interval_ms = v;
            }
            "_tickFlushThreshold" => cfg.tick_buffer.flush_threshold = jnum(&value, 100.0),
            "_tickBatchSize" => cfg.tick_buffer.batch_size = jnum(&value, 500.0),
            "_tickAlertThresholdRows" => cfg.tick_buffer.alert_threshold_rows = jnum(&value, 100000.0),
            "_tickAlertReAlertMs" => cfg.tick_buffer.alert_re_alert_ms = jnum(&value, 600000.0),
            "_bnbUsdRefreshMs" => cfg.bnb_usd_refresh_ms = jnum(&value, 60000.0),
            "_minTickBnb" => cfg.min_tick_bnb = jnum(&value, 0.001),
            "_quoteRateTtlMs" => cfg.quote_rate.ttl_ms = jnum(&value, 30000.0),
            "_quoteRateStaleMaxMs" => cfg.quote_rate.stale_max_ms = jnum(&value, 300000.0),
            "_quoteRateNegTtlMs" => cfg.quote_rate.neg_ttl_ms = jnum(&value, 60000.0),
            "_v2MinWbnbReserve" => cfg.quote_rate.v2_min_wbnb_reserve = jnum(&value, 0.01),
            "_quoteRetryDelayMs" => cfg.quote_rate.retry_delay_ms = jnum(&value, 1000.0),
            "_quoteRetryMaxAttempts" => cfg.quote_rate.retry_max_attempts = jnum(&value, 3.0),
            "_quoteFullBackfillMinutes" => cfg.quote_rate.full_backfill_minutes = jnum(&value, 43200.0),
            "_quoteBackfillRpcUrl" => {
                cfg.quote_rate.backfill_rpc_url = match &value {
                    Value::String(s) => Some(s.clone()),
                    _ => None,
                }
            }
            "_pendingBackfillMax" => cfg.quote_rate.pending_backfill_max = jnum(&value, 50000.0),
            "_tokenManagerV2" => cfg.token_manager_v2 = js_string_of_val(&value).to_lowercase(),
            "_tokenManagerV1" => cfg.token_manager_v1 = js_string_of_val(&value).to_lowercase(),
            "_subscribeV1" => cfg.subscribe_v1 = value == Value::Bool(true),
            "_portal" => cfg.portal = js_string_of_val(&value).to_lowercase(),
            "_tokenCreateBackfillCfg" => {
                let mut bc = cfg.token_create_backfill.clone();
                if let Some(o) = value.as_object() {
                    if let Some(v) = o.get("enabled") {
                        bc.enabled = jtruthy(v);
                    }
                    if let Some(v) = o.get("maxBlocks") {
                        bc.max_blocks = jnum(v, bc.max_blocks);
                    }
                    if let Some(v) = o.get("overlapBlocks") {
                        bc.overlap_blocks = jnum(v, bc.overlap_blocks);
                    }
                    if let Some(v) = o.get("chunkBlocks") {
                        bc.chunk_blocks = jnum(v, bc.chunk_blocks);
                    }
                    if let Some(v) = o.get("rpcUrl") {
                        bc.rpc_url = match v {
                            Value::String(s) => Some(s.clone()),
                            _ => None,
                        };
                    }
                }
                cfg.token_create_backfill = bc;
            }
            "_experimentId" => {
                let id = match &value {
                    Value::String(s) => Some(s.clone()),
                    Value::Null => None,
                    v if is_undef_marker(v) => Some("undefined".to_string()),
                    v => Some(js_string_of_val(v)),
                };
                c.set_experiment_id(id);
            }
            "_reconnectDelay" => c.set_reconnect_delay_public(jnum(&value, 2000.0)),
            "_bnbUsd" => c.set_bnb_usd_public(jnum(&value, 0.0)),
            "_quoteBackfilled" => c.set_quote_backfilled_public(jtruthy(&value)),
            "_quoteBackfillSettled" => c.set_quote_backfill_settled_public(jtruthy(&value)),
            "_tokenCreateBackfilled" => c.set_token_create_backfilled_public(jtruthy(&value)),
            "_pendingBackfillMax" => cfg.quote_rate.pending_backfill_max = jnum(&value, 50000.0),
            "_rpcId" => c.set_rpc_id_public(jnum(&value, 100.0) as u64),
            "_ws.readyState" => {
                let st = jnum(&value, 0.0) as u8;
                c.set_ws_state_public(st);
                *self.collectors[idx].ws_state.ready_state.borrow_mut() = st;
            }
            "_nonBnbQuoteTokens" => {
                let map = c.non_bnb_quote_map_mut();
                map.clear();
                if let Some(entries) = js_map_entries(&value) {
                    for (k, v) in entries {
                        map.insert(js_string_of_val(&k), js_string_of_val(&v));
                    }
                }
            }
            "_quoteSetBlocks" => {
                let map = c.quote_set_blocks_map_mut();
                map.clear();
                if let Some(entries) = js_map_entries(&value) {
                    for (k, v) in entries {
                        let arr = v.as_array().cloned().unwrap_or_default();
                        let bn = arr.first().and_then(|x| jnum_opt(x)).unwrap_or(0.0);
                        let li = arr.get(1).and_then(|x| jnum_opt(x)).unwrap_or(0.0);
                        map.insert(js_string_of_val(&k), (bn, li));
                    }
                }
            }
            "_tokenQuote" => {
                let map = c.token_quote_cache_mut();
                map.clear();
                if let Some(entries) = js_map_entries(&value) {
                    for (k, v) in entries {
                        map.insert(js_string_of_val(&k), js_string_of_val(&v));
                    }
                }
            }
            "_tokenCreateBlock" => {
                if let Some(entries) = js_map_entries(&value) {
                    let pairs: Vec<(String, f64)> = entries
                        .iter()
                        .map(|(k, v)| (js_string_of_val(k), jnum(v, f64::NAN)))
                        .collect();
                    c.set_token_create_block_public(pairs);
                }
            }
            "_quoteRates" => {
                let cache = c.quote_rates_cache_mut();
                cache.entries.clear();
                if let Some(entries) = js_map_entries(&value) {
                    for (k, v) in entries {
                        let rate = match v.get("rate") {
                            Some(Value::Number(n)) => n.as_f64(),
                            Some(x) if !x.is_null() && !is_undef_marker(x) => {
                                let f = jnum(x, f64::NAN);
                                if f.is_nan() { None } else { Some(f) }
                            }
                            _ => None,
                        };
                        let fetched = num_field(&v, "fetchedAtMs", 0.0);
                        let negative = bool_field(&v, "negative", rate.is_none());
                        cache.entries.insert(
                            js_string_of_val(&k),
                            RateEntry {
                                rate,
                                fetched_at_ms: fetched,
                                negative,
                            },
                        );
                    }
                }
            }
            "_blockTimeRequests" => {
                let mut pairs: Vec<(u64, f64)> = Vec::new();
                if let Some(entries) = js_map_entries(&value) {
                    for (k, v) in entries {
                        let id = js_number_of(Some(&k));
                        let bn = js_number_of(Some(&v));
                        if id.is_finite() && id >= 0.0 {
                            pairs.push((id as u64, bn));
                        }
                    }
                }
                c.set_block_time_requests_public(pairs);
            }
            "_pendingLogs" => {
                let mut items: Vec<(Value, f64, f64, bool)> = Vec::new();
                if let Some(arr) = value.as_array() {
                    for it in arr {
                        let log_entry = it.get("logEntry").cloned().unwrap_or(Value::Null);
                        let bn = num_field(it, "blockNumber", 0.0);
                        let ra = num_field(it, "receivedAt", 0.0);
                        let reqd = it.get("rpcRequested") == Some(&Value::Bool(true));
                        items.push((log_entry, bn, ra, reqd));
                    }
                }
                c.set_pending_logs_public(items);
            }
            "_pendingDuringBackfill" => {
                let mut items: Vec<(Value, f64)> = Vec::new();
                if let Some(arr) = value.as_array() {
                    for it in arr {
                        let log_entry = it.get("logEntry").cloned().unwrap_or(Value::Null);
                        let ts = num_field(it, "blockTimeSec", 0.0);
                        items.push((log_entry, ts));
                    }
                }
                c.set_pending_during_backfill_public(items);
            }
            _ => return Err(throw(format!("set_field: collector.{} 不支持", path))),
        }
        ok_null()
    }

    fn collector_field(&self, idx: usize, path: &str) -> Value {
        let ci = &self.collectors[idx];
        let c = &ci.collector;
        let cfg = c.current_config();
        match path {
            "_wsUrl" => cfg.ws_url.clone().map(Value::String).unwrap_or(Value::Null),
            "_dryRun" => Value::Bool(cfg.dry_run),
            "_pingIntervalMs" => enc_num(cfg.ping_interval_ms),
            "_reconnectMinDelay" => enc_num(cfg.reconnect.min_delay_ms),
            "_reconnectMaxDelay" => enc_num(cfg.reconnect.max_delay_ms),
            "_tickFlushIntervalMs" => enc_num(cfg.tick_buffer.flush_interval_ms),
            "_tickFlushThreshold" => enc_num(cfg.tick_buffer.flush_threshold),
            "_tickBatchSize" => enc_num(cfg.tick_buffer.batch_size),
            "_tickAlertThresholdRows" => enc_num(cfg.tick_buffer.alert_threshold_rows),
            "_tickAlertReAlertMs" => enc_num(cfg.tick_buffer.alert_re_alert_ms),
            "_bnbUsdRefreshMs" => enc_num(cfg.bnb_usd_refresh_ms),
            "_minTickBnb" => enc_num(cfg.min_tick_bnb),
            "_quoteRateTtlMs" => enc_num(cfg.quote_rate.ttl_ms),
            "_quoteRateStaleMaxMs" => enc_num(cfg.quote_rate.stale_max_ms),
            "_quoteRateNegTtlMs" => enc_num(cfg.quote_rate.neg_ttl_ms),
            "_v2MinWbnbReserve" => enc_num(cfg.quote_rate.v2_min_wbnb_reserve),
            "_tokenManagerV2" if ci.platform == Platform::Fourmeme => {
                Value::String(cfg.token_manager_v2.clone())
            }
            "_tokenManagerV1" if ci.platform == Platform::Fourmeme => {
                Value::String(cfg.token_manager_v1.clone())
            }
            "_subscribeV1" if ci.platform == Platform::Fourmeme => Value::Bool(cfg.subscribe_v1),
            "_quoteRetryDelayMs" if ci.platform == Platform::Fourmeme => {
                enc_num(cfg.quote_rate.retry_delay_ms)
            }
            "_quoteRetryMaxAttempts" if ci.platform == Platform::Fourmeme => {
                enc_num(cfg.quote_rate.retry_max_attempts)
            }
            "_portal" if ci.platform == Platform::Flap => Value::String(cfg.portal.clone()),
            "_quoteFullBackfillMinutes" if ci.platform == Platform::Flap => {
                enc_num(cfg.quote_rate.full_backfill_minutes)
            }
            "_quoteBackfillRpcUrl" if ci.platform == Platform::Flap => cfg
                .quote_rate
                .backfill_rpc_url
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
            "_pendingBackfillMax" if ci.platform == Platform::Flap => {
                enc_num(cfg.quote_rate.pending_backfill_max)
            }
            "_tokenCreateBackfillCfg" => backfill_cfg_json(&cfg.token_create_backfill),
            "_experimentId" => match c.experiment_id_value() {
                Some(s) => Value::String(s),
                None => Value::Null,
            },
            "_reconnectDelay" => enc_num(c.reconnect_delay_public()),
            "_bnbUsd" => enc_num(c.get_bnb_usd()),
            "_tickBuffer" => Value::Array(c.tick_buffer_snapshot()),
            "_pendingLogs" => Value::Array(c.pending_logs_snapshot()),
            "_pendingDuringBackfill" => {
                if ci.platform == Platform::Flap {
                    Value::Array(c.pending_during_backfill_json())
                } else {
                    undef()
                }
            }
            "_quoteBackfillSettled" => {
                if ci.platform == Platform::Flap {
                    Value::Bool(c.quote_backfill_settled_value())
                } else {
                    undef()
                }
            }
            "_quoteBackfilled" => {
                if ci.platform == Platform::Flap {
                    Value::Bool(c.quote_backfilled_value())
                } else {
                    undef()
                }
            }
            "_tokenCreateBackfilled" => Value::Bool(c.token_create_backfilled_flag()),
            "_nonBnbQuoteTokens" => {
                if ci.platform == Platform::Flap {
                    Value::Array(
                        c.non_bnb_quote_map()
                            .iter()
                            .map(|(k, v)| json!([k, v]))
                            .collect(),
                    )
                } else {
                    undef()
                }
            }
            "_quoteSetBlocks" => {
                if ci.platform == Platform::Flap {
                    Value::Array(
                        c.quote_set_blocks_map()
                            .iter()
                            .map(|(k, (bn, li))| json!([k, [enc_num(*bn), enc_num(*li)]]))
                            .collect(),
                    )
                } else {
                    undef()
                }
            }
            "_sessionCreatedTokens" => {
                if ci.platform == Platform::Flap {
                    Value::Array(
                        c.session_created_tokens_ref()
                            .iter()
                            .map(|s| Value::String(s.clone()))
                            .collect(),
                    )
                } else {
                    undef()
                }
            }
            "_unknownTopic0Counts" => {
                if ci.platform == Platform::Flap {
                    Value::Array(
                        c.unknown_topic0_map()
                            .iter()
                            .map(|(k, v)| {
                                let kv = if k == "null" { Value::Null } else { Value::String(k.clone()) };
                                json!([kv, Value::from(*v)])
                            })
                            .collect(),
                    )
                } else {
                    undef()
                }
            }
            "_tokenRing" => Value::Array(
                c.token_ring_entries()
                    .iter()
                    .map(|(k, e)| {
                        json!([
                            k,
                            {
                                "total": enc_num(e.total as f64),
                                "partial": e.partial,
                                "headLen": enc_num(e.head.len() as f64),
                                "tailLen": enc_num(e.tail.len() as f64),
                            }
                        ])
                    })
                    .collect(),
            ),
            "_processedTickKeysSize" => enc_num(c.processed_tick_keys_len() as f64),
            "__quoteRateStubCalls" => Value::Array(
                c.quote_rate_stub_calls_ref()
                    .iter()
                    .map(|q| json!({"quote": q}))
                    .collect(),
            ),
            "stats" => strip_derived_stats(c.get_stats()),
            "_minTickBnbBak" => undef(),
            v if v == "__setExperimentIdCalls" => {
                if ci.spy_set_experiment_id {
                    enc_num(ci.set_experiment_id_calls as f64)
                } else {
                    undef()
                }
            }
            _ => undef(),
        }
    }

    fn op_get_field(&mut self, op: &Value) -> OpRes {
        let path = str_field(op, "path", "");
        let target_v = op.get("target");
        let target_s = target_v.and_then(|v| v.as_str()).unwrap_or("collector");
        let parts: Vec<&str> = path.split('.').collect();
        if target_s == "ctx" {
            let ch = self.shared.chain.borrow();
            let v = match path.as_str() {
                "chain.calls" => Value::Array(ch.calls.clone()),
                "chain.calls.length" => enc_num(ch.calls.len() as f64),
                "chain.providers" => Value::Array(
                    ch.providers
                        .iter()
                        .map(|p| {
                            json!({
                                "idx": enc_num(p.idx as f64),
                                "url": p.url,
                                "network": p.network.clone().unwrap_or_else(undef),
                                "options": p.options.clone().unwrap_or_else(undef),
                            })
                        })
                        .collect(),
                ),
                "chain.providers.length" => enc_num(ch.providers.len() as f64),
                _ => undef(),
            };
            return okv(v);
        }
        if target_s == "resolver" {
            let rc = match &self.resolver {
                Some(r) => r.clone(),
                None => return ok_undef(),
            };
            let raw = self.resolver_raw_cfg.clone().unwrap_or_else(|| json!({}));
            let raw_fields = resolver_raw_cfg_values(&raw);
            if parts.len() == 1 {
                if let Some(v) = raw_fields.get(parts[0]) {
                    // Dynamic fields override config ones.
                    let dyn_v = match parts[0] {
                        "_backlog" => Some(enc_num(rc.borrow().backlog_len() as f64)),
                        "_idleWaiters" => Some(enc_num(rc.borrow().idle_waiters_len() as f64)),
                        "_shapeDegradeStreak" => Some(enc_num(rc.borrow().shape_degrade_streak() as f64)),
                        "_prefetchPausedUntil" => Some(enc_num(rc.borrow().prefetch_paused_until())),
                        _ => None,
                    };
                    return okv(dyn_v.unwrap_or_else(|| v.clone()));
                }
            }
            let r = rc.borrow();
            let v = match path.as_str() {
                "_backlog" => enc_num(r.backlog_len() as f64),
                "_idleWaiters.size" => enc_num(r.idle_waiters_len() as f64),
                "_idleWaiters" => enc_num(r.idle_waiters_len() as f64),
                "_blockTxCache.size" => enc_num(r.block_tx_cache.len() as f64),
                "_routerEventMap.size" => enc_num(r.router_event_map.len() as f64),
                "_kindCache.size" => enc_num(r.kind_cache.len() as f64),
                "_txFromCache.size" => enc_num(r.tx_from_cache.len() as f64),
                "_shapeDegradeStreak" => enc_num(r.shape_degrade_streak() as f64),
                "_prefetchPausedUntil" => enc_num(r.prefetch_paused_until()),
                "routerEventMapEnabled" => {
                    Value::Bool(raw.get("routerEventMap") != Some(&Value::Bool(false)))
                }
                "_stopped" => Value::Bool(r.stopped),
                _ => undef(),
            };
            return okv(v);
        }
        if target_s == "writer" {
            let w = match &self.writer {
                Some(w) => w.clone(),
                None => return ok_undef(),
            };
            let wr = w.borrow();
            let v = match path.as_str() {
                "_retryMs" => enc_num(wr.cfg.event_retry_ms),
                "_alertThresholdRows" => enc_num(wr.cfg.event_alert_threshold_rows),
                "_alertReAlertMs" => enc_num(wr.cfg.event_alert_re_alert_ms),
                "_stopped" => Value::Bool(wr.stopped),
                "_writing" => Value::Bool(wr.writing),
                "_queueAlerted" => Value::Bool(wr.queue_alerted),
                "_lastQueueAlertAt" => enc_num(wr.last_queue_alert_at),
                "_queue" => Value::Array(wr.queue.iter().map(|r| r.to_json()).collect()),
                "_queue.length" => enc_num(wr.queue.len() as f64),
                _ => undef(),
            };
            return okv(v);
        }
        let idx = self.resolve_field_target_idx(target_v)?;
        let c = &self.collectors[idx].collector;
        match path.as_str() {
            "__quoteRateStubCalls.length" => {
                return okv(enc_num(c.quote_rate_stub_calls_ref().len() as f64))
            }
            "_blockTimeRequests.size" => {
                return okv(enc_num(c.block_time_requests_len() as f64))
            }
            "_blockTimes.size" => return okv(enc_num(c.block_times_len() as f64)),
            "_rpcPending.size" => return okv(enc_num(c.pending_rpc_count() as f64)),
            "_pendingLogs.length" => return okv(enc_num(c.pending_logs_len() as f64)),
            "_processedTickKeys.size" => {
                return okv(enc_num(c.processed_tick_keys_len_public() as f64))
            }
            p if p.starts_with("_pendingLogs.") => {
                let rest = &p["_pendingLogs.".len()..];
                let mut it = rest.split('.');
                let idx_s = it.next().unwrap_or("");
                let field = it.next().unwrap_or("");
                let n: usize = match idx_s.parse() {
                    Ok(n) => n,
                    Err(_) => return ok_undef(),
                };
                let items = c.pending_logs_snapshot();
                let item = match items.get(n) {
                    Some(v) => v,
                    None => {
                        return Err(type_error(format!(
                            "Cannot read properties of undefined (reading '{}')",
                            field
                        )))
                    }
                };
                let v = match field {
                    "blockNumber" => item.get("blockNumber").cloned().unwrap_or_else(undef),
                    "receivedAt" => item.get("receivedAt").cloned().unwrap_or_else(undef),
                    "logEntry" => item.get("logEntry").cloned().unwrap_or_else(undef),
                    "rpcRequested" => item.get("rpcRequested").cloned().unwrap_or_else(undef),
                    _ => undef(),
                };
                return okv(v);
            }
            _ => {}
        }
        if parts.len() == 1 {
            return okv(self.collector_field(idx, parts[0]));
        }
        let base = self.collector_field(idx, parts[0]);
        let mut cur = base;
        for p in &parts[1..] {
            match cur.get(*p) {
                Some(v) => cur = v.clone(),
                None => return Ok(OpOutcome::Value(undef())),
            }
        }
        okv(cur)
    }

    fn op_config_probe(&mut self, op: &Value) -> OpRes {
        let kind = str_field(op, "kind", "collector");
        if kind == "collector" {
            let idx = self.current_collector_idx(op.get("target"))?;
            let ci = &self.collectors[idx];
            let c = &ci.collector;
            let fields = [
                "_wsUrl",
                "_dryRun",
                "_pingIntervalMs",
                "_reconnectMinDelay",
                "_reconnectMaxDelay",
                "_tickFlushIntervalMs",
                "_tickFlushThreshold",
                "_tickBatchSize",
                "_tickAlertThresholdRows",
                "_tickAlertReAlertMs",
                "_bnbUsdRefreshMs",
                "_minTickBnb",
                "_quoteRateTtlMs",
                "_quoteRateStaleMaxMs",
                "_quoteRateNegTtlMs",
                "_v2MinWbnbReserve",
                "_quoteRetryDelayMs",
                "_quoteRetryMaxAttempts",
                "_quoteFullBackfillMinutes",
                "_quoteBackfillRpcUrl",
                "_pendingBackfillMax",
                "_tokenCreateBackfillCfg",
                "_tokenManagerV2",
                "_tokenManagerV1",
                "_subscribeV1",
                "_portal",
                "_experimentId",
                "_encodeQuoteRateTtlMs",
            ];
            let mut out = Map::new();
            for f in fields {
                // "if (f in c)" — platform-specific presence.
                let present = match f {
                    "_quoteRetryDelayMs" | "_quoteRetryMaxAttempts" => {
                        ci.platform == Platform::Fourmeme
                    }
                    "_quoteFullBackfillMinutes" | "_quoteBackfillRpcUrl" | "_pendingBackfillMax" => {
                        ci.platform == Platform::Flap
                    }
                    "_tokenManagerV2" | "_tokenManagerV1" | "_subscribeV1" => {
                        ci.platform == Platform::Fourmeme
                    }
                    "_portal" => ci.platform == Platform::Flap,
                    "_encodeQuoteRateTtlMs" => false,
                    _ => true,
                };
                if present {
                    out.insert(f.to_string(), self.collector_field(idx, f));
                }
            }
            if op
                .get("include_internal")
                .map(|v| jtruthy(v))
                .unwrap_or(false)
            {
                for f in [
                    "_tickBuffer",
                    "_pendingLogs",
                    "_pendingDuringBackfill",
                    "_quoteBackfillSettled",
                    "_quoteBackfilled",
                    "_tokenCreateBackfilled",
                    "_nonBnbQuoteTokens",
                    "_quoteSetBlocks",
                    "_sessionCreatedTokens",
                    "_unknownTopic0Counts",
                    "_tokenRing",
                    "_processedTickKeysSize",
                    "__setExperimentIdCalls",
                    "_reconnectDelay",
                ] {
                    out.insert(f.to_string(), self.collector_field(idx, f));
                }
            }
            return okv(Value::Object(out));
        }
        if kind == "resolver" {
            if self.resolver.is_none() {
                return ok_null();
            }
            let raw = self
                .resolver_raw_cfg
                .clone()
                .unwrap_or_else(|| json!({}));
            return okv(resolver_raw_cfg_values(&raw));
        }
        if kind == "writer" {
            let w = match &self.writer {
                Some(w) => w.clone(),
                None => return ok_null(),
            };
            let wr = w.borrow();
            return okv(json!({
                "_retryMs": enc_num(wr.cfg.event_retry_ms),
                "_alertThresholdRows": enc_num(wr.cfg.event_alert_threshold_rows),
                "_alertReAlertMs": enc_num(wr.cfg.event_alert_re_alert_ms),
                "_stopped": wr.stopped,
                "_writing": wr.writing,
            }));
        }
        if kind == "default_json" {
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
            let path = root.join("config/default.json");
            let txt = fs::read_to_string(&path).map_err(|e| throw(e.to_string()))?;
            let cfg: Value = serde_json::from_str(&txt).map_err(|e| throw(e.to_string()))?;
            let sections: Vec<String> = match op.get("sections").and_then(|s| s.as_array()) {
                Some(arr) => arr
                    .iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect(),
                None => vec![
                    "fourmemeWs".to_string(),
                    "flapWs".to_string(),
                    "senderResolve".to_string(),
                ],
            };
            let mut out = Map::new();
            for s in sections {
                let v = match cfg.get(&s) {
                    Some(x) => x.clone(),
                    None => undef(),
                };
                out.insert(s, v);
            }
            return okv(Value::Object(out));
        }
        Err(throw(format!("config_probe: 未知 kind {}", kind)))
    }

    fn op_constants(&mut self, op: &Value) -> OpRes {
        let name = str_field(op, "name", "");
        match name.as_str() {
            "RE" => {
                let mut specs = Map::new();
                for addr in ROUTER_EVENT_SOURCE_ADDRS.iter() {
                    if let Some(list) = specs_for_address(addr) {
                        let mut m = Map::new();
                        for (topic, spec) in list {
                            let sv = match spec {
                                RouterSpec::Topics(slots) => json!({
                                    "kind": "topics",
                                    "slots": slots.iter().map(|x| enc_num(*x as f64)).collect::<Vec<_>>(),
                                }),
                                RouterSpec::Data(words) => json!({
                                    "kind": "data",
                                    "words": words.iter().map(|x| enc_num(*x as f64)).collect::<Vec<_>>(),
                                }),
                            };
                            m.insert(topic.to_string(), sv);
                        }
                        specs.insert(addr.to_string(), Value::Object(m));
                    }
                }
                okv(json!({
                    "GMGN_ROUTER_ADDRESS": GMGN_ROUTER_ADDRESS,
                    "ROUTER_SWAP_TOPIC0": ROUTER_SWAP_TOPIC0,
                    "ROUTER_FEE_TOPIC0": ROUTER_FEE_TOPIC0,
                    "ROUTER_EVENT_SOURCE_ADDRS": ROUTER_EVENT_SOURCE_ADDRS.iter().map(|s| Value::String(s.to_string())).collect::<Vec<_>>(),
                    "ROUTER_EVENT_TOPIC0_WHITELIST": ROUTER_EVENT_TOPIC0_WHITELIST.iter().map(|s| Value::String(s.to_string())).collect::<Vec<_>>(),
                    "ROUTER_EVENT_SPECS": Value::Object(specs),
                    "ROUTER_EVENT_SUBSCRIPTION": router_event_subscription(),
                }))
            }
            "FM_TOPIC0_MAP" => {
                let entries: Vec<Value> = fm_topic0_map()
                    .into_iter()
                    .map(|(topic, ev)| {
                        let name = match ev {
                            FmEvent::TokenCreate => "TokenCreate",
                            FmEvent::TokenPurchase => "TokenPurchase",
                            FmEvent::TokenSale => "TokenSale",
                            FmEvent::LiquidityAdded => "LiquidityAdded",
                            FmEvent::TradeStop => "TradeStop",
                        };
                        json!([topic, name])
                    })
                    .collect();
                okv(json!({"$jsMap": entries}))
            }
            "FL_TOPIC0_MAP" => {
                let entries: Vec<Value> = vec![
                    (FL_TOKEN_CREATED_TOPIC0, "TokenCreated"),
                    (FL_TOKEN_BOUGHT_TOPIC0, "TokenBought"),
                    (FL_TOKEN_SOLD_TOPIC0, "TokenSold"),
                    (FL_LAUNCHED_TO_DEX_TOPIC0, "LaunchedToDEX"),
                    (FL_TOKEN_QUOTE_SET_TOPIC0, "TokenQuoteSet"),
                ]
                .into_iter()
                .map(|(topic, name)| json!([topic, name]))
                .collect();
                okv(json!({"$jsMap": entries}))
            }
            "FLAP_TOTAL_SUPPLY" => okv(enc_num(FLAP_TOTAL_SUPPLY)),
            "SR" => {
                let urls: Vec<Value> = default_rpc_urls()
                    .into_iter()
                    .map(Value::String)
                    .collect();
                okv(json!({"KIND_EOA": KIND_EOA, "DEFAULT_RPC_URLS": urls}))
            }
            "BF_DEFAULTS" => {
                let d = BackfillConfig::defaults();
                okv(backfill_cfg_json(&d))
            }
            other => Err(throw(format!("constants: 未知 name {}", other))),
        }
    }
}

fn json_stringify_js(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        Value::Number(n) => jsnum::number_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Value::Array(a) => {
            let parts: Vec<String> = a
                .iter()
                .map(|x| {
                    if is_undef_marker(x) {
                        "null".to_string()
                    } else {
                        json_stringify_js(x)
                    }
                })
                .collect();
            format!("[{}]", parts.join(","))
        }
        Value::Object(m) => {
            if m.len() == 1 {
                if m.get("$jsUndefined").is_some() {
                    return "undefined".to_string();
                }
                if let Some(Value::String(x)) = m.get("$jsNumber") {
                    return match x.as_str() {
                        "-0" => "0".to_string(),
                        "NaN" | "Infinity" | "-Infinity" => "null".to_string(),
                        _ => x.clone(),
                    };
                }
                if let Some(Value::String(x)) = m.get("$jsBigInt") {
                    return x.clone();
                }
            }
            let parts: Vec<String> = m
                .iter()
                .filter(|(_, val)| !is_undef_marker(val))
                .map(|(k, val)| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_else(|_| "\"\"".to_string()),
                        json_stringify_js(val)
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

fn normalize_backfill_js(args_present: bool, raw: Option<&Value>) -> Result<Value, String> {
    let defaults = |enabled: bool| -> Value {
        json!({
            "enabled": enabled,
            "maxBlocks": enc_num(20000.0),
            "overlapBlocks": enc_num(50.0),
            "chunkBlocks": enc_num(5000.0),
            "rpcUrl": Value::Null,
        })
    };
    let raw_v = match raw {
        None => return Ok(defaults(true)),
        Some(v) if is_undef_marker(v) => return Ok(defaults(true)),
        Some(Value::Null) => return Ok(defaults(true)),
        Some(Value::Bool(true)) => return Ok(defaults(true)),
        Some(Value::Bool(false)) => return Ok(defaults(false)),
        Some(v) => v,
    };
    let _ = args_present;
    let obj = match raw_v.as_object() {
        Some(o) => o,
        None => return Err("tokenCreateBackfill 配置须为对象、boolean 或 false".to_string()),
    };
    // JS `{...DEFAULTS, ...raw}`: preserves key order (existing keys keep slot).
    let mut cfg: serde_json::Map<String, Value> = match defaults(true) {
        Value::Object(m) => m,
        _ => serde_json::Map::new(),
    };
    for (k, v) in obj {
        cfg.insert(k.clone(), v.clone());
    }
    let enabled = match cfg.get("enabled") {
        Some(Value::Bool(b)) => *b,
        Some(v) => {
            return Err(format!(
                "tokenCreateBackfill.enabled 须为 boolean，实际 {}",
                json_stringify_js(v)
            ))
        }
        None => {
            return Err(
                "tokenCreateBackfill.enabled 须为 boolean，实际 undefined".to_string()
            )
        }
    };
    let check_pos_int = |key: &str, v: &Value| -> Result<(), String> {
        let ok = match v {
            Value::Number(n) => n
                .as_f64()
                .map(|x| x.is_finite() && x.fract() == 0.0 && x > 0.0)
                .unwrap_or(false),
            _ => false,
        };
        if ok {
            Ok(())
        } else {
            Err(format!(
                "tokenCreateBackfill.{} 须为正整数，实际 {}",
                key,
                json_stringify_js(v)
            ))
        }
    };
    let check_nonneg_int = |key: &str, v: &Value| -> Result<(), String> {
        let ok = match v {
            Value::Number(n) => n
                .as_f64()
                .map(|x| x.is_finite() && x.fract() == 0.0 && x >= 0.0)
                .unwrap_or(false),
            _ => false,
        };
        if ok {
            Ok(())
        } else {
            Err(format!(
                "tokenCreateBackfill.{} 须为非负整数，实际 {}",
                key,
                json_stringify_js(v)
            ))
        }
    };
    if let Some(v) = cfg.get("maxBlocks").cloned() {
        check_pos_int("maxBlocks", &v)?;
    }
    if let Some(v) = cfg.get("chunkBlocks").cloned() {
        check_pos_int("chunkBlocks", &v)?;
    }
    if let Some(v) = cfg.get("overlapBlocks").cloned() {
        check_nonneg_int("overlapBlocks", &v)?;
    }
    match cfg.get("rpcUrl").cloned() {
        None => {
            cfg.insert("rpcUrl".into(), Value::Null);
        }
        Some(v) if is_undef_marker(&v) => {
            cfg.insert("rpcUrl".into(), Value::Null);
        }
        Some(Value::Null) | Some(Value::String(_)) => {}
        Some(_) => return Err("tokenCreateBackfill.rpcUrl 须为字符串或 null".to_string()),
    }
    cfg.insert("enabled".into(), Value::Bool(enabled));
    Ok(Value::Object(cfg))
}

fn map_key(v: &Value) -> String {
    serde_json::to_string(v).unwrap_or_else(|_| "null".to_string())
}

fn pull_result_raw(r: &PullResult) -> Value {
    json!({
        "rows": r.rows.iter().map(|row| row.to_json()).collect::<Vec<_>>(),
        "anchorTickCount": enc_num(r.anchor_tick_count as f64),
        "capped": r.capped,
        "partial": r.partial,
    })
}

impl Sandbox {
    fn op_call(&mut self, op: &Value) -> OpRes {
        let target = match op.get("target") {
            Some(Value::String(s)) => s.clone(),
            Some(other) => {
                return Err(throw(format!("call: 未知 target {}", js_string_of_val(other))))
            }
            None => return Err(throw("call: 未知 target undefined")),
        };
        let args: Vec<Value> = match op.get("args") {
            Some(Value::Array(a)) => a.clone(),
            Some(v) if is_undef_marker(v) || v.is_null() => Vec::new(),
            Some(_) => return Err(type_error(format!("call target args is not iterable"))),
            None => Vec::new(),
        };
        self.invoke_call_target(&target, &args)
    }

    fn invoke_call_target(&mut self, target: &str, args: &[Value]) -> OpRes {
        if target.starts_with("collector.") || target.starts_with("collector:") {
            let (tgt, method) = if let Some(rest) = target.strip_prefix("collector.") {
                (None, rest.to_string())
            } else {
                let rest = target.strip_prefix("collector:").unwrap_or("");
                match rest.find('.') {
                    Some(dot) => (
                        Some(rest[..dot].to_string()),
                        rest[dot + 1..].to_string(),
                    ),
                    None => return Err(throw(format!("call: 未知 target {}", target))),
                }
            };
            let idx = match &tgt {
                None => self.current_collector_idx(None)?,
                Some(t) => {
                    if let Ok(n) = t.parse::<usize>() {
                        if n < self.collectors.len() {
                            n
                        } else {
                            return Err(throw(format!("collector 下标越界: collector:{}", t)));
                        }
                    } else if let Some(pos) = self.collectors.iter().position(|c| c.label == *t) {
                        pos
                    } else {
                        self.collectors.len() - 1
                    }
                }
            };
            return self.invoke_collector_method(idx, &method, args, true);
        }
        if let Some(method) = target.strip_prefix("resolver.") {
            let rc = match &self.resolver {
                Some(r) => r.clone(),
                None => return Err(throw("call: 无 resolver")),
            };
            return self.invoke_resolver_method(&rc, method, args);
        }
        if let Some(method) = target.strip_prefix("writer.") {
            let w = match &self.writer {
                Some(w) => w.clone(),
                None => return Err(throw("call: 无 writer")),
            };
            return self.invoke_writer_method(&w, method, args);
        }
        self.invoke_module_target(target, args)
    }

    fn invoke_module_target(&mut self, target: &str, args: &[Value]) -> OpRes {
        let (root, rest) = match target.find('.') {
            Some(dot) => (&target[..dot], Some(&target[dot + 1..])),
            None => (target, None),
        };
        let rest = match rest {
            Some(r) => r,
            None => return Err(type_error(format!("call: 无法编码模块对象 {}", root))),
        };
        match root {
            "RE" => {
                let props = match rest {
                    "GMGN_ROUTER_ADDRESS" => Ok(Value::String(GMGN_ROUTER_ADDRESS.into())),
                    "ROUTER_SWAP_TOPIC0" => Ok(Value::String(ROUTER_SWAP_TOPIC0.into())),
                    "ROUTER_FEE_TOPIC0" => Ok(Value::String(ROUTER_FEE_TOPIC0.into())),
                    "ROUTER_EVENT_SOURCE_ADDRS" => Ok(Value::Array(
                        ROUTER_EVENT_SOURCE_ADDRS
                            .iter()
                            .map(|s| Value::String(s.to_string()))
                            .collect(),
                    )),
                    "ROUTER_EVENT_TOPIC0_WHITELIST" => Ok(Value::Array(
                        ROUTER_EVENT_TOPIC0_WHITELIST
                            .iter()
                            .map(|s| Value::String(s.to_string()))
                            .collect(),
                    )),
                    "ROUTER_EVENT_SUBSCRIPTION" => Ok(router_event_subscription()),
                    "extractRouterEventUsers" => {
                        let log = args.first().cloned().unwrap_or(Value::Null);
                        match extract_router_event_users(&log) {
                            Ok(Some(u)) => Ok(json!({"txHash": u.tx_hash, "users": u.users})),
                            Ok(None) => Ok(Value::Null),
                            Err(e) => return Err(("TypeError".to_string(), e.message().to_string())),
                        }
                    }
                    "ROUTER_EVENT_SPECS" => {
                        let mut specs = Map::new();
                        for addr in ROUTER_EVENT_SOURCE_ADDRS.iter() {
                            if let Some(list) = specs_for_address(addr) {
                                let mut m = Map::new();
                                for (topic, spec) in list {
                                    let sv = match spec {
                                        RouterSpec::Topics(slots) => json!({
                                            "kind": "topics",
                                            "slots": slots.iter().map(|x| enc_num(*x as f64)).collect::<Vec<_>>(),
                                        }),
                                        RouterSpec::Data(words) => json!({
                                            "kind": "data",
                                            "words": words.iter().map(|x| enc_num(*x as f64)).collect::<Vec<_>>(),
                                        }),
                                    };
                                    m.insert(topic.to_string(), sv);
                                }
                                specs.insert(addr.to_string(), Value::Object(m));
                            }
                        }
                        Ok(Value::Object(specs))
                    }
                    other => {
                        if args.is_empty() {
                            Ok(undef())
                        } else {
                            Err(throw(format!("call: target RE.{} 不是函数", other)))
                        }
                    }
                };
                let v = props?;
                if !args.is_empty()
                    && !matches!(rest, "extractRouterEventUsers")
                {
                    return Err(throw(format!("call: target {} 不是函数", target)));
                }
                return okv(v);
            }
            "BF" => match rest {
                "TOKEN_CREATE_BACKFILL_DEFAULTS" => {
                    if !args.is_empty() {
                        return Err(throw(format!("call: target {} 不是函数", target)));
                    }
                    okv(backfill_cfg_json(&BackfillConfig::defaults()))
                }
                "normalizeTokenCreateBackfillConfig" => {
                    let raw = args.first().cloned().unwrap_or(Value::Null);
                    let raw_opt = if args.is_empty() {
                        None
                    } else {
                        Some(&raw)
                    };
                    match normalize_backfill_js(!args.is_empty(), raw_opt) {
                        Ok(v) => okv(v),
                        Err(e) => Err(throw(e)),
                    }
                }
                "planTokenCreateBackfillRange" => {
                    let o = args.first().cloned().unwrap_or_else(|| json!({}));
                    let wm = num_field(&o, "watermarkBlock", f64::NAN);
                    let head = num_field(&o, "headBlock", f64::NAN);
                    let overlap = num_field(&o, "overlapBlocks", f64::NAN);
                    let max_b = num_field(&o, "maxBlocks", f64::NAN);
                    match plan_token_create_backfill_range(wm, head, overlap, max_b) {
                        Some(r) => okv(json!({
                            "fromBlock": enc_num(r.from_block as f64),
                            "toBlock": enc_num(r.to_block as f64),
                            "truncated": r.truncated,
                        })),
                        None => ok_null(),
                    }
                }
                "resolveAnkrHttpFromEnv" => {
                    let env = self.shared.env_config();
                    okv(match resolve_ankr_http_from_env(&env) {
                        Some(u) => Value::String(u),
                        None => Value::Null,
                    })
                }
                "loadTokenCreateWatermark" => {
                    let platform = args.get(1).cloned().unwrap_or_else(undef);
                    let mut db = DbHandle(self.shared.db.clone());
                    let q = SelectQuery::new("wss_events", &["payload", "block_time"])
                        .eq("kind", Value::String("token_create".to_string()))
                        .eq(
                            "platform",
                            match &platform {
                                Value::String(s) => Value::String(s.clone()),
                                other => other.clone(),
                            },
                        )
                        .order("block_time", false)
                        .limit(1);
                    let data = db
                        .select(&q)
                        .map_err(|e| throw(format!("读取 token_create 水位失败: {}", e.message)))?;
                    let row = match data.first() {
                        Some(r) => r,
                        None => return ok_null(),
                    };
                    let bn_v = row.get("payload").and_then(|p| p.get("blockNumber"));
                    let bn = js_number_of(bn_v);
                    if !bn.is_finite() || bn <= 0.0 {
                        return ok_null();
                    }
                    okv(enc_num(jsnum::floor(bn)))
                }
                "backfillMissedTokenCreates" => Err(throw(
                    "BF.backfillMissedTokenCreates via call not supported; use backfill_run op",
                )),
                other => {
                    if args.is_empty() {
                        ok_undef()
                    } else {
                        Err(throw(format!("call: target BF.{} 不是函数", other)))
                    }
                }
            },
            "FM" => {
                if rest == "isDustV2WbnbReserve" {
                    let wei = args.first().cloned().unwrap_or(Value::Null);
                    let wei_s = match &wei {
                        Value::Object(m) => m
                            .get("$jsBigInt")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| js_string_of_val(&wei)),
                        Value::String(s) => s.clone(),
                        Value::Number(n) => jsnum::number_to_string(n.as_f64().unwrap_or(f64::NAN)),
                        other => js_string_of_val(other),
                    };
                    let min_bnb = match args.get(1) {
                        None | Some(Value::Null) => 0.01,
                        Some(v) if is_undef_marker(v) => 0.01,
                        Some(v) => jnum(v, 0.01),
                    };
                    return okv(Value::Bool(is_dust_v2_wbnb_reserve(&wei_s, min_bnb)));
                }
                if rest == "TOPIC0_MAP" {
                    let entries: Vec<Value> = fm_topic0_map()
                        .into_iter()
                        .map(|(topic, ev)| {
                            let nm = match ev {
                                FmEvent::TokenCreate => "TokenCreate",
                                FmEvent::TokenPurchase => "TokenPurchase",
                                FmEvent::TokenSale => "TokenSale",
                                FmEvent::LiquidityAdded => "LiquidityAdded",
                                FmEvent::TradeStop => "TradeStop",
                            };
                            json!([topic, nm])
                        })
                        .collect();
                    return okv(json!({"$jsMap": entries}));
                }
                if args.is_empty() {
                    ok_undef()
                } else {
                    Err(throw(format!("call: target {} 不是函数", target)))
                }
            }
            "FL" => {
                if rest == "isDustV2WbnbReserve" {
                    let wei = args.first().cloned().unwrap_or(Value::Null);
                    let wei_s = match &wei {
                        Value::Object(m) => m
                            .get("$jsBigInt")
                            .and_then(|x| x.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| js_string_of_val(&wei)),
                        Value::String(s) => s.clone(),
                        Value::Number(n) => jsnum::number_to_string(n.as_f64().unwrap_or(f64::NAN)),
                        other => js_string_of_val(other),
                    };
                    let min_bnb = match args.get(1) {
                        None | Some(Value::Null) => 0.01,
                        Some(v) if is_undef_marker(v) => 0.01,
                        Some(v) => jnum(v, 0.01),
                    };
                    return okv(Value::Bool(is_dust_v2_wbnb_reserve(&wei_s, min_bnb)));
                }
                if rest == "TOPIC0_MAP" {
                    let entries: Vec<Value> = vec![
                        (FL_TOKEN_CREATED_TOPIC0, "TokenCreated"),
                        (FL_TOKEN_BOUGHT_TOPIC0, "TokenBought"),
                        (FL_TOKEN_SOLD_TOPIC0, "TokenSold"),
                        (FL_LAUNCHED_TO_DEX_TOPIC0, "LaunchedToDEX"),
                        (FL_TOKEN_QUOTE_SET_TOPIC0, "TokenQuoteSet"),
                    ]
                    .into_iter()
                    .map(|(topic, nm)| json!([topic, nm]))
                    .collect();
                    return okv(json!({"$jsMap": entries}));
                }
                if rest == "FLAP_TOTAL_SUPPLY" {
                    return okv(enc_num(FLAP_TOTAL_SUPPLY));
                }
                if args.is_empty() {
                    ok_undef()
                } else {
                    Err(throw(format!("call: target {} 不是函数", target)))
                }
            }
            "SR" => match rest {
                "KIND_EOA" => {
                    if !args.is_empty() {
                        return Err(throw(format!("call: target {} 不是函数", target)));
                    }
                    okv(Value::String(KIND_EOA.into()))
                }
                "DEFAULT_RPC_URLS" => {
                    if !args.is_empty() {
                        return Err(throw(format!("call: target {} 不是函数", target)));
                    }
                    okv(Value::Array(
                        default_rpc_urls()
                            .into_iter()
                            .map(Value::String)
                            .collect(),
                    ))
                }
                "resolveAnkrHttpUrlFromEnv" => {
                    let env = self.shared.env_config();
                    okv(match resolve_ankr_http_url_from_env(&env) {
                        Some(u) => Value::String(u),
                        None => Value::Null,
                    })
                }
                other => {
                    if args.is_empty() {
                        ok_undef()
                    } else {
                        Err(throw(format!("call: target SR.{} 不是函数", other)))
                    }
                }
            },
            "WR" => {
                if args.is_empty() {
                    ok_undef()
                } else {
                    Err(throw(format!("call: target {} 不是函数", target)))
                }
            }
            _ => Err(throw(format!("call: 未知 target {}", target))),
        }
    }

    fn invoke_collector_method(
        &mut self,
        idx: usize,
        method: &str,
        args: &[Value],
        strict_missing: bool,
    ) -> OpRes {
        let target = if idx == self.collectors.len() - 1 {
            format!("collector.{}", method)
        } else {
            format!("collector:{}.{}", idx, method)
        };
        match method {
            "start" => {
                let r = self.collectors[idx].collector.start();
                if let Err(e) = r {
                    return Err(throw(e.message()));
                }
                self.flush_microtasks(4);
                ok_undef()
            }
            "stop" => {
                self.collectors[idx].collector.stop(None);
                self.flush_microtasks(6);
                self.route_resolved();
                ok_undef()
            }
            "forceReconnect" => {
                let r = self.collectors[idx].collector.force_reconnect(None);
                okv(Value::Bool(r))
            }
            "setExperimentId" => {
                if self.collectors[idx].spy_set_experiment_id {
                    self.collectors[idx].set_experiment_id_calls += 1;
                }
                let id = match args.first() {
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(Value::Null) | None => None,
                    Some(v) if is_undef_marker(v) => Some("undefined".to_string()),
                    Some(v) => Some(js_string_of_val(v)),
                };
                self.collectors[idx].collector.set_experiment_id(id);
                ok_undef()
            }
            "getStats" => okv(self.collectors[idx].collector.get_stats()),
            "getLastMessageAt" => okv(match self.collectors[idx].collector.get_last_message_at() {
                Some(v) => enc_num(v),
                None => Value::Null,
            }),
            "getBnbUsd" => okv(enc_num(self.collectors[idx].collector.get_bnb_usd())),
            "_handleTokenCreate" => {
                let info = args.first().cloned().unwrap_or(Value::Null);
                self.collectors[idx].collector.handle_token_create_public(&info);
                self.flush_microtasks(2);
                ok_undef()
            }
            "_handleHead" => {
                let head = args.first().cloned().unwrap_or(Value::Null);
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                let r = self.collectors[idx]
                    .collector
                    .handle_head_public(&head, rg.as_deref_mut());
                drop(rg);
                r.map_err(|e| throw(e))?;
                self.flush_microtasks(2);
                ok_undef()
            }
            "_handleLog" => {
                let log = args.first().cloned().unwrap_or(Value::Null);
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                let r = self.collectors[idx]
                    .collector
                    .handle_log_public(&log, rg.as_deref_mut());
                drop(rg);
                r.map_err(|e| throw(e))?;
                self.flush_microtasks(2);
                ok_undef()
            }
            "_handleRouterEvent" => {
                let log = args.first().cloned().unwrap_or(Value::Null);
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                let r = self.collectors[idx]
                    .collector
                    .handle_router_event_public(&log, rg.as_deref_mut());
                drop(rg);
                if let Err(e) = r {
                    return Err(("TypeError".to_string(), e.message().to_string()));
                }
                self.flush_microtasks(2);
                ok_undef()
            }
            "_processLog" => {
                let log = args.first().cloned().unwrap_or(Value::Null);
                let bt = args
                    .get(1)
                    .and_then(|v| jnum_opt(v))
                    .unwrap_or(self.now() / 1000.0);
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                let r = self.collectors[idx]
                    .collector
                    .process_log_public(&log, bt, rg.as_deref_mut());
                drop(rg);
                r.map_err(|e| throw(e))?;
                self.flush_microtasks(2);
                ok_undef()
            }
            "_flushTickBuffer" => {
                self.collectors[idx].collector.flush_tick_buffer();
                self.flush_microtasks(2);
                ok_undef()
            }
            "_pushTickRow" => {
                let row_v = args.first().cloned().unwrap_or_else(|| json!({}));
                let platform = self.collectors[idx].platform_name.clone();
                let row = tick_row_from_value(&row_v, &platform, self.now());
                if !row.tx_hash.is_empty() {
                    self.raw_rows
                .insert(raw_row_key(&row.token_address, &row.tx_hash), row_v.clone());
                }
                self.collectors[idx]
                    .collector
                    .push_tick_row_public(row);
                self.flush_microtasks(2);
                ok_undef()
            }
            "_ringPush" => {
                let row_v = args.first().cloned().unwrap_or_else(|| json!({}));
                let platform = self.collectors[idx].platform_name.clone();
                let row = tick_row_from_value(&row_v, &platform, self.now());
                self.collectors[idx].collector.ring_push_public(&row);
                ok_undef()
            }
            "_applyQuoteSet" => {
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                let quote = args.get(1).map(js_string_of_val).unwrap_or_default();
                let bn = args.get(2).and_then(|v| jnum_opt(v)).unwrap_or(f64::NAN);
                let li = args.get(3).and_then(|v| jnum_opt(v)).unwrap_or(f64::NAN);
                let applied = self.collectors[idx]
                    .collector
                    .apply_quote_set_public(&token, &quote, bn, li);
                okv(Value::Bool(applied))
            }
            "_getTokenQuote" => {
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                let q = self.collectors[idx]
                    .collector
                    .get_token_quote_public(&token);
                okv(match q {
                    Some(s) => Value::String(s),
                    None => Value::Null,
                })
            }
            "_getQuoteConversion" => {
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                let c = self.collectors[idx]
                    .collector
                    .get_quote_conversion_public(&quote);
                okv(match c {
                    Some(r) => json!({"rate": enc_num(r)}),
                    None => Value::Null,
                })
            }
            "refreshQuoteRate" | "_refreshQuoteRate" => {
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                let r = self.collectors[idx]
                    .collector
                    .refresh_quote_rate_public(&quote);
                okv(match r {
                    Some(v) => enc_num(v),
                    None => Value::Null,
                })
            }
            "_fetchQuoteRateFromRpc" => {
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                let r = self.collectors[idx]
                    .collector
                    .fetch_quote_rate_from_rpc_public(&quote);
                match r {
                    Ok(Some(v)) => okv(enc_num(v)),
                    Ok(None) => ok_null(),
                    Err(e) => Err(throw(e)),
                }
            }
            "_fetchLaunchPriceBnb" => {
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                self.collectors[idx]
                    .collector
                    .fetch_launch_price_bnb_public(&token);
                self.flush_microtasks(2);
                ok_undef()
            }
            "pullTokenTicks" => {
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                let pull_limit = args
                    .get(1)
                    .and_then(|v| jnum_opt(v))
                    .map(|x| x as usize)
                    .unwrap_or(3000);
                let head_limit = args
                    .get(2)
                    .and_then(|v| jnum_opt(v))
                    .map(|x| x as usize)
                    .unwrap_or(300);
                match self.collectors[idx]
                    .collector
                    .pull_token_ticks(&token, pull_limit, head_limit)
                {
                    Some(r) => okv(pull_result_raw(&r)),
                    None => ok_null(),
                }
            }
            "_rpcRequest" => {
                let method_a = args.first().map(js_string_of_val).unwrap_or_default();
                let params = args.get(1).cloned().unwrap_or_else(|| json!([]));
                let timeout = args
                    .get(2)
                    .and_then(|v| jnum_opt(v))
                    .unwrap_or(8000.0);
                let maybe = self.collectors[idx]
                    .collector
                    .request_rpc(&method_a, params, timeout);
                match maybe {
                    Err(msg) => Err(throw(msg)),
                    Ok(id) => {
                        let start = self.now();
                        loop {
                            self.flush_microtasks(2);
                            if let Some(res) = self.collectors[idx].collector.take_rpc_result(id) {
                                return match res {
                                    Ok(v) => okv(v),
                                    Err(msg) => Err(throw(msg)),
                                };
                            }
                            let due = match self.earliest_due() {
                                Some(d) if d <= start + 600000.0 => d,
                                _ => {
                                    return Err(throw(format!(
                                        "drivePromise stuck (call {}): no due timers",
                                        target
                                    )))
                                }
                            };
                            self.advance_to(due);
                            if self.now() > start + 600000.0 {
                                return Err(throw(format!(
                                    "drivePromise stuck (call {}): no due timers",
                                    target
                                )));
                            }
                        }
                    }
                }
            }
            "_backfillQuoteSets" => {
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                let r = self.collectors[idx]
                    .collector
                    .backfill_quote_sets_public(rg.as_deref_mut());
                drop(rg);
                self.flush_microtasks(4);
                match r {
                    Ok(()) => ok_undef(),
                    Err(e) => Err(throw(e)),
                }
            }
            "_loadQuoteMapFromDb" => {
                let r = self.collectors[idx]
                    .collector
                    .load_quote_map_from_db_public();
                match r {
                    Ok(Some(v)) => okv(enc_num(v)),
                    Ok(None) => ok_null(),
                    Err(e) => Err(throw(e)),
                }
            }
            "_applyQuoteSetLogs" => {
                let logs_v = args.first().cloned().unwrap_or_else(|| json!([]));
                let logs: Vec<RawLog> = logs_v
                    .as_array()
                    .map(|a| a.iter().map(RawLog::from_value).collect())
                    .unwrap_or_default();
                match self.collectors[idx].collector.apply_quote_set_logs_public(&logs) {
                    Ok(()) => ok_undef(),
                    Err(e) => Err(throw(e)),
                }
            }
            "_fetchQuoteSetLogs" => {
                let from = args.first().and_then(|v| jnum_opt(v)).unwrap_or(0.0) as u64;
                let to = args.get(1).and_then(|v| jnum_opt(v)).unwrap_or(0.0) as u64;
                match self.collectors[idx].collector.fetch_quote_set_logs_public(from, to) {
                    Ok(logs) => okv(Value::Array(
                        logs.iter()
                            .map(|l| {
                                json!({
                                    "address": l.address,
                                    "topics": l.topics,
                                    "data": l.data,
                                    "blockNumber": l.block_number.clone().unwrap_or_else(|| "null".into()),
                                    "logIndex": l.log_index.clone().unwrap_or_else(|| "null".into()),
                                    "transactionHash": l.transaction_hash,
                                })
                            })
                            .collect(),
                    )),
                    Err(e) => Err(throw(e)),
                }
            }
            "flushPendingDuringBackfill" => {
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                self.collectors[idx]
                    .collector
                    .flush_pending_during_backfill_public(rg.as_deref_mut());
                drop(rg);
                ok_undef()
            }
            "resolveTokenCreateBackfillRpcUrl" => okv(Value::String(
                self.collectors[idx]
                    .collector
                    .resolve_token_create_backfill_rpc_url_public(),
            )),
            "resolveBackfillRpcUrl" => okv(
                self.collectors[idx]
                    .collector
                    .resolve_backfill_rpc_url_public()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            ),
            "_ensurePcsContracts" => {
                self.collectors[idx].collector.ensure_pcs_contracts_public();
                ok_undef()
            }
            "_fetchQuoteRateV2" => {
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                match self.collectors[idx].collector.fetch_quote_rate_v2_public(&quote) {
                    Ok(Some(v)) => okv(enc_num(v)),
                    Ok(None) => ok_null(),
                    Err(e) => Err(throw(e)),
                }
            }
            "_fetchQuoteRateV3" => {
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                let other = args.get(1).map(js_string_of_val).unwrap_or_default();
                match self.collectors[idx]
                    .collector
                    .fetch_quote_rate_v3_public(&quote, &other)
                {
                    Ok(Some(v)) => okv(enc_num(v)),
                    Ok(None) => ok_null(),
                    Err(e) => Err(throw(e)),
                }
            }
            "_fetchQuoteRateMultiHop" => {
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                match self.collectors[idx]
                    .collector
                    .fetch_quote_rate_multihop_public(&quote)
                {
                    Some(v) => okv(enc_num(v)),
                    None => ok_null(),
                }
            }
            "_flushPendingDuringBackfill" => {
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                self.collectors[idx]
                    .collector
                    .flush_pending_during_backfill_public(rg.as_deref_mut());
                drop(rg);
                ok_undef()
            }
            "_scheduleQuoteBackfill" => {
                let delay = match args.first() {
                    None | Some(Value::Null) => 0.0,
                    Some(v) if is_undef_marker(v) => 0.0,
                    Some(v) => jnum(v, 0.0),
                };
                let res_rc = self.resolver.clone();
                let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
                self.collectors[idx]
                    .collector
                    .schedule_quote_backfill_public(delay, rg.as_deref_mut());
                drop(rg);
                self.flush_microtasks(4);
                ok_undef()
            }
            "_blockTimes.get" => {
                let bn = args
                    .first()
                    .map(|v| js_number_of(Some(v)))
                    .unwrap_or(f64::NAN);
                if !bn.is_finite() {
                    return ok_undef();
                }
                let key = bn as i64;
                match self.collectors[idx].collector.block_time_at(key) {
                    Some(ts) => okv(enc_num(ts as f64)),
                    None => ok_undef(),
                }
            }
            "_pendingLogs.slice" => {
                let items = self.collectors[idx].collector.pending_logs_snapshot();
                let len = items.len() as i64;
                let norm = |x: i64| -> i64 {
                    if x < 0 {
                        (len + x).max(0)
                    } else {
                        x.min(len)
                    }
                };
                let start = match args.first() {
                    None | Some(Value::Null) => 0,
                    Some(v) if is_undef_marker(v) => 0,
                    Some(v) => norm(jnum(v, 0.0) as i64),
                };
                let end = match args.get(1) {
                    None | Some(Value::Null) => len,
                    Some(v) if is_undef_marker(v) => len,
                    Some(v) => norm(jnum(v, 0.0) as i64),
                };
                let slice: Vec<Value> = if start >= end {
                    Vec::new()
                } else {
                    items[start as usize..end as usize].to_vec()
                };
                okv(Value::Array(slice))
            }
            "_processedTickKeys.has" => {
                let key = args.first().map(js_string_of_val).unwrap_or_default();
                let has = self.collectors[idx]
                    .collector
                    .processed_tick_key_has_public(&key);
                okv(Value::Bool(has))
            }
            other => {
                let v = self.collector_field(idx, other);
                if !args.is_empty() {
                    if is_undef_marker(&v) && strict_missing {
                        return Err(throw(format!("call: collector.{} 不存在", other)));
                    }
                    return Err(throw(format!("call: target {} 不是函数", target)));
                }
                if is_undef_marker(&v) && strict_missing {
                    return Err(throw(format!("call: collector.{} 不存在", other)));
                }
                okv(v)
            }
        }
    }

    fn invoke_resolver_method(
        &mut self,
        rc: &Rc<RefCell<SenderResolver>>,
        method: &str,
        args: &[Value],
    ) -> OpRes {
        match method {
            "_resolveRpcUrls" => {
                let raw = self.resolver_raw_cfg.clone().unwrap_or_else(|| json!({}));
                let env = self.shared.env_config();
                resolver_resolve_urls_value(&raw, &env).map(OpOutcome::Value)
            }
            "pendingFor" => {
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                let n = rc.borrow().pending_for(&token);
                okv(enc_num(n as f64))
            }
            "getStats" => okv(rc.borrow().get_stats()),
            "setRouterEventUser" => {
                let tx = args.first().map(js_string_of_val).unwrap_or_default();
                let user = args.get(1).map(js_string_of_val).unwrap_or_default();
                rc.borrow_mut().set_router_event_user(&tx, &user);
                ok_undef()
            }
            "stop" => {
                if rc.borrow().pending_inflight_count() > 0 {
                    self.advance_to(self.now() + 3000.0);
                }
                rc.borrow_mut().stop();
                self.route_resolved();
                self.flush_microtasks(6);
                ok_undef()
            }
            "waitTokenIdle" => {
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                let deadline = match args.get(1) {
                    None => 4000.0,
                    Some(v) if v.is_null() || is_undef_marker(v) => 4000.0,
                    Some(v) => jnum(v, f64::NAN),
                };
                let waiter = rc.borrow_mut().wait_token_idle_register(&token, deadline);
                match waiter {
                    None => okv(Value::Bool(true)),
                    Some(wid) => {
                        let start = self.now();
                        loop {
                            self.settle_async();
                            self.route_resolved();
                            if let Some(ok) = rc.borrow().waiter_result(wid) {
                                return okv(Value::Bool(ok));
                            }
                            let due = match self.earliest_due() {
                                Some(d) if d <= start + 600000.0 => d,
                                _ => {
                                    return Err(throw(format!(
                                        "drivePromise stuck (call resolver.waitTokenIdle): no due timers"
                                    )))
                                }
                            };
                            self.advance_to(due);
                        }
                    }
                }
            }
            "_cacheKind" => {
                let addr = args.first().map(js_string_of_val).unwrap_or_default();
                let kind = args.get(1).map(js_string_of_val).unwrap_or_default();
                rc.borrow_mut().cache_kind_public(&addr, &kind);
                ok_undef()
            }
            "_cacheTxFrom" => {
                let tx = args.first().map(js_string_of_val).unwrap_or_default();
                let from = args.get(1).map(js_string_of_val).unwrap_or_default();
                rc.borrow_mut().cache_tx_from_public(&tx, &from);
                ok_undef()
            }
            "_lookupTxFrom" => {
                let tx = args.first().map(js_string_of_val).unwrap_or_default();
                let from = rc.borrow_mut().lookup_tx_from_public(&tx);
                okv(match from {
                    Some(s) => Value::String(s),
                    None => Value::Null,
                })
            }
            "_routerEventMap.has" => {
                let tx = args.first().map(js_string_of_val).unwrap_or_default();
                let has = rc.borrow().router_event_map.contains_key(&tx);
                okv(Value::Bool(has))
            }
            "_blockTxCache.has" => {
                let bn = args
                    .first()
                    .map(|v| js_number_of(Some(v)))
                    .unwrap_or(f64::NAN);
                let has = rc.borrow().block_tx_cache_has_public(bn);
                okv(Value::Bool(has))
            }
            "_logInfo" | "_logWarn" | "_logError" => {
                if self.resolver_logger_this {
                    return Err(throw("logger this lost"));
                }
                let msg = args.first().map(js_string_of_val).unwrap_or_default();
                let level = match method {
                    "_logInfo" => "info",
                    "_logWarn" => "warn",
                    _ => "error",
                };
                self.logs.push(level, "SenderResolver", &msg);
                ok_undef()
            }
            "attachWss" => Err(throw(
                "call: resolver.attachWss requires function argument (use attach_wss_stub)",
            )),
            "submit" => Err(throw(
                "call: resolver.submit requires pushRow function (use resolver_submit op)",
            )),
            other => {
                // property fallback: undefined/values
                let v = match other {
                    "_rpcMode" => Value::String(rc.borrow().cfg.rpc_mode.clone()),
                    "routerEventMapEnabled" => Value::Bool(rc.borrow().router_event_map_enabled()),
                    "_backlog" => enc_num(rc.borrow().backlog_len() as f64),
                    _ => undef(),
                };
                let _ = args;
                if is_undef_marker(&v) {
                    return Err(throw(format!("call: resolver.{} 不存在", other)));
                }
                okv(v)
            }
        }
    }

    fn invoke_writer_method(
        &mut self,
        w: &Rc<RefCell<WssEventWriter>>,
        method: &str,
        args: &[Value],
    ) -> OpRes {
        match method {
            "getStats" => okv(w.borrow().get_stats()),
            "_flush" | "flush" => {
                let now = self.now();
                let mut db = DbHandle(self.shared.db.clone());
                let logger = self.writer_logger.clone();
                self.writer_queue_raw = None;
                w.borrow_mut().flush(&mut db, now, &logger);
                self.flush_microtasks(4);
                ok_undef()
            }
            "stop" => {
                let now = self.now();
                let mut db = DbHandle(self.shared.db.clone());
                let logger = self.writer_logger.clone();
                self.writer_queue_raw = None;
                w.borrow_mut().stop(&mut db, now, &logger);
                self.flush_microtasks(4);
                ok_undef()
            }
            "start" => {
                w.borrow_mut().start(&self.writer_logger, self.now());
                ok_undef()
            }
            "_checkQueueWatermark" => {
                let logger = self.writer_logger.clone();
                w.borrow_mut().check_queue_watermark(self.now(), &logger);
                ok_undef()
            }
            other => {
                let v = match other {
                    "_retryMs" => enc_num(w.borrow().cfg.event_retry_ms),
                    "_alertThresholdRows" => enc_num(w.borrow().cfg.event_alert_threshold_rows),
                    "_alertReAlertMs" => enc_num(w.borrow().cfg.event_alert_re_alert_ms),
                    "_stopped" => Value::Bool(w.borrow().stopped),
                    "_writing" => Value::Bool(w.borrow().writing),
                    "_queue" => Value::Array(w.borrow().queue.iter().map(|r| r.to_json()).collect()),
                    _ => undef(),
                };
                let _ = args;
                if is_undef_marker(&v) {
                    return Err(throw(format!("call: writer.{} 不存在", other)));
                }
                okv(v)
            }
        }
    }
}

impl Sandbox {
    fn resolve_collector_target(target: &str) -> Option<(Option<String>, String)> {
        if let Some(rest) = target.strip_prefix("collector.") {
            return Some((None, rest.to_string()));
        }
        if let Some(rest) = target.strip_prefix("collector:") {
            if let Some(dot) = rest.find('.') {
                return Some((Some(rest[..dot].to_string()), rest[dot + 1..].to_string()));
            }
        }
        None
    }

    fn target_collector_idx(&self, tgt: Option<&str>) -> Result<usize, (String, String)> {
        match tgt {
            None => self.current_collector_idx(None),
            Some(t) => {
                if let Ok(n) = t.parse::<usize>() {
                    if n < self.collectors.len() {
                        return Ok(n);
                    }
                    return Err(throw(format!("collector 下标越界: collector:{}", t)));
                }
                if let Some(pos) = self.collectors.iter().position(|c| c.label == t) {
                    return Ok(pos);
                }
                Ok(self.collectors.len() - 1)
            }
        }
    }

    fn op_call_async_start(&mut self, op: &Value) -> OpRes {
        let id_val = match op.get("id") {
            Some(v) if !is_undef_marker(v) => v.clone(),
            _ => return Err(throw("call_async_start: 缺 id")),
        };
        let key = map_key(&id_val);
        let target = match op.get("target") {
            Some(Value::String(s)) => s.clone(),
            _ => return Err(throw("call_async_start: 未知 target")),
        };
        let args: Vec<Value> = match op.get("args") {
            Some(Value::Array(a)) => a.clone(),
            _ => Vec::new(),
        };
        // Special async paths
        if let Some(rest) = target.strip_prefix("resolver.") {
            if rest == "waitTokenIdle" {
                let rc = match &self.resolver {
                    Some(r) => r.clone(),
                    None => return Err(throw("call: 无 resolver")),
                };
                let token = args.first().map(js_string_of_val).unwrap_or_default();
                let deadline = match args.get(1) {
                    None => 4000.0,
                    Some(v) if v.is_null() || is_undef_marker(v) => 4000.0,
                    Some(v) => jnum(v, f64::NAN),
                };
                let waiter = rc.borrow_mut().wait_token_idle_register(&token, deadline);
                let rec = match waiter {
                    None => AsyncRec {
                        settled: true,
                        value: Some(Value::Bool(true)),
                        error: None,
                        kind: AsyncKind::Immediate,
                    },
                    Some(wid) => AsyncRec {
                        settled: false,
                        value: None,
                        error: None,
                        kind: AsyncKind::Waiter { waiter_id: wid },
                    },
                };
                self.async_calls.insert(key.clone(), rec);
                self.flush_microtasks(2);
                self.settle_async();
                let settled = self.async_calls.get(&key).map(|r| r.settled).unwrap_or(false);
                return okv(json!({"id": id_val, "settled": settled}));
            }
        }
        if let Some((tgt, method)) = Self::resolve_collector_target(&target) {
            if method == "_getQuoteConversion" {
                let idx = self.target_collector_idx(tgt.as_deref())?;
                let quote = args.first().map(js_string_of_val).unwrap_or_default();
                self.async_seq += 1;
                let waiter_id = self.async_seq;
                let begin = self.collectors[idx]
                    .collector
                    .begin_quote_conversion_external(&quote, waiter_id);
                let rec = match begin {
                    QuoteConvBegin::Done(rate) => AsyncRec {
                        settled: true,
                        value: Some(match rate {
                            Some(r) => json!({"rate": enc_num(r)}),
                            None => Value::Null,
                        }),
                        error: None,
                        kind: AsyncKind::Immediate,
                    },
                    QuoteConvBegin::Pending => AsyncRec {
                        settled: false,
                        value: None,
                        error: None,
                        kind: AsyncKind::QuoteConv { collector: idx, waiter_id },
                    },
                };
                let settled = rec.settled;
                self.async_calls.insert(key.clone(), rec);
                self.flush_microtasks(2);
                self.settle_async();
                let settled = settled || self.async_calls.get(&key).map(|r| r.settled).unwrap_or(false);
                return okv(json!({"id": id_val, "settled": settled}));
            }
            if method == "_rpcRequest" {
                let idx = self.target_collector_idx(tgt.as_deref())?;
                let method_a = args.first().map(js_string_of_val).unwrap_or_default();
                let params = args.get(1).cloned().unwrap_or_else(|| json!([]));
                let timeout = args
                    .get(2)
                    .and_then(|v| jnum_opt(v))
                    .unwrap_or(8000.0);
                let maybe = self.collectors[idx]
                    .collector
                    .request_rpc(&method_a, params, timeout);
                let rec = match maybe {
                    Ok(rpc_id) => AsyncRec {
                        settled: false,
                        value: None,
                        error: None,
                        kind: AsyncKind::Rpc {
                            collector: idx,
                            rpc_id,
                        },
                    },
                    Err(msg) => AsyncRec {
                        settled: true,
                        value: None,
                        error: Some(("Error".to_string(), msg)),
                        kind: AsyncKind::Immediate,
                    },
                };
                self.async_calls.insert(key.clone(), rec);
                self.flush_microtasks(2);
                self.settle_async();
                let settled = self.async_calls.get(&key).map(|r| r.settled).unwrap_or(false);
                return okv(json!({"id": id_val, "settled": settled}));
            }
        }
        // Generic synchronous invocation
        let result = self.invoke_call_target(&target, &args);
        let rec = match result {
            Ok(OpOutcome::Value(v)) => AsyncRec {
                settled: true,
                value: Some(v),
                error: None,
                kind: AsyncKind::Immediate,
            },
            Ok(OpOutcome::Throw(n, m)) => AsyncRec {
                settled: true,
                value: None,
                error: Some((n, m)),
                kind: AsyncKind::Immediate,
            },
            Err((n, m)) => AsyncRec {
                settled: true,
                value: None,
                error: Some((n, m)),
                kind: AsyncKind::Immediate,
            },
        };
        let settled = rec.settled;
        self.async_calls.insert(key, rec);
        self.flush_microtasks(2);
        okv(json!({"id": id_val, "settled": settled}))
    }

    fn op_call_async_wait(&mut self, op: &Value) -> OpRes {
        let id_val = op.get("id").cloned().unwrap_or_else(undef);
        let key = map_key(&id_val);
        let display = js_string_of_val(&id_val);
        if !self.async_calls.contains_key(&key) {
            return Err(throw(format!("call_async_wait: 未找到 {}", display)));
        }
        if op.get("drive") == Some(&Value::Bool(true)) {
            self.settle_async_drive(&key)?;
        } else {
            let rounds = num_field(op, "rounds", 6.0) as usize;
            self.flush_microtasks(rounds);
            self.settle_async();
            self.route_resolved();
        }
        let rec = self.async_calls.get(&key).unwrap().clone();
        if !rec.settled {
            return Err(throw(format!(
                "call_async_wait: {} 尚未 settle (settled=false)",
                display
            )));
        }
        if let Some((n, m)) = rec.error {
            return Err((n, m));
        }
        okv(rec.value.unwrap_or_else(undef))
    }

    fn op_resolver_submit(&mut self, op: &Value) -> OpRes {
        let rc = match &self.resolver {
            Some(r) => r.clone(),
            None => return Err(throw("resolver_submit: 无 resolver")),
        };
        let tick_row_v = op.get("tickRow").cloned().unwrap_or(Value::Null);
        let trader = opt_str_field(op, "trader").unwrap_or_default();
        let tx_hash = opt_str_field(op, "txHash").unwrap_or_default();
        let default_platform = self
            .collectors
            .last()
            .map(|c| c.platform_name.clone())
            .unwrap_or_else(|| "fourmeme".to_string());
        let row = tick_row_from_value(&tick_row_v, &default_platform, self.now());
        self.harness_submit_seq += 1;
        let seq = self.harness_submit_seq;
        let entry_id = (HARNESS_RESOLVER_NS << 32) | seq;
        self.harness_submit_raw.insert(entry_id, tick_row_v);
        rc.borrow_mut().submit(entry_id, row, &trader, &tx_hash);
        self.route_resolved();
        self.flush_microtasks(2);
        self.route_resolved();
        ok_null()
    }

    fn op_quote_rate_stub(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let c = &mut self.collectors[idx].collector;
        if op.get("clear").map(|v| jtruthy(v)).unwrap_or(false) {
            c.clear_quote_rate_stub();
            return ok_null();
        }
        let throw_msg = opt_str_field(op, "throwError").filter(|s| !s.is_empty());
        if let Some(seq_v) = op.get("sequence").and_then(|v| v.as_array()) {
            let mut seq: Vec<Result<Option<f64>, String>> = Vec::new();
            for v in seq_v {
                let n = match v {
                    Value::Null => None,
                    x if is_undef_marker(x) => None,
                    x => {
                        let f = jnum(x, f64::NAN);
                        if f.is_nan() { None } else { Some(f) }
                    }
                };
                seq.push(Ok(n));
            }
            c.set_quote_rate_stub_sequence(seq, throw_msg);
            return ok_null();
        }
        if let Some(t) = throw_msg {
            // throw takes precedence over value; keep active with throw only.
            c.set_quote_rate_stub_sequence(Vec::new(), Some(t));
            return ok_null();
        }
        let val = opt_num_field(op, "value");
        c.set_quote_rate_stub(Some(Ok(val)));
        ok_null()
    }

    fn op_fa_stub(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let fa = match &self.collectors[idx].fa {
            Some(f) => f.clone(),
            None => return Err(throw("fa_stub: 当前 collector 无 FA")),
        };
        let mut cfg = fa.cfg.borrow_mut();
        if let Some(arr) = op.get("outlierTokens").and_then(|v| v.as_array()) {
            cfg.outlier_tokens = arr
                .iter()
                .map(|t| js_string_of_val(t).to_lowercase())
                .collect();
        }
        if let Some(arr) = op.get("outlierSeq").and_then(|v| v.as_array()) {
            cfg.outlier_seq = Some(arr.iter().map(jtruthy).collect());
            cfg.process_count = 0;
        }
        if let Some(v) = op.get("priceAccepted") {
            if !is_undef_marker(v) {
                cfg.price_accepted = jtruthy(v);
            }
        }
        if let Some(v) = op.get("throwOnApply") {
            if !is_undef_marker(v) {
                cfg.throw_on_apply = v == &Value::Bool(true);
            }
        }
        if let Some(v) = op.get("throwOnApplyMsg").and_then(|x| x.as_str()) {
            cfg.throw_on_apply_msg = if v.is_empty() {
                None
            } else {
                Some(v.to_string())
            };
        }
        ok_null()
    }

    fn op_ring_bulk(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let token = str_field(op, "token", "");
        let count = num_field(op, "count", 0.0) as i64;
        let platform = opt_str_field(op, "platform")
            .unwrap_or_else(|| self.collectors[idx].platform_name.clone());
        if op.get("seed_create") == Some(&Value::Bool(true)) {
            let creator = opt_str_field(op, "creator")
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("0x{}", "c".repeat(40)));
            let info = json!({
                "creator": creator,
                "token": token,
                "requestId": "1",
                "name": opt_str_field(op, "name").filter(|s| !s.is_empty()).unwrap_or_else(|| "RingTok".to_string()),
                "symbol": opt_str_field(op, "symbol").filter(|s| !s.is_empty()).unwrap_or_else(|| "RG".to_string()),
                "totalSupply": enc_num(1e9),
                "blockNumber": enc_num(num_field(op, "create_block", 1.0)),
                "blockTimeMs": enc_num(match op.get("create_block_time_ms") {
                    Some(v) if !is_undef_marker(v) => jnum(v, self.now()),
                    _ => self.now(),
                }),
                "txHash": opt_str_field(op, "create_tx").unwrap_or_else(|| format!("0x{}", "1".repeat(64))),
            });
            self.collectors[idx].collector.handle_token_create_public(&info);
            self.flush_microtasks(2);
        }
        self.ring_refs_present.insert(token.clone());
        let now = self.now();
        let base_idx = num_field(op, "start_index", 0.0) as i64;
        let block_base = num_field(op, "block_base", 0.0) as i64;
        let tx_mode = str_field(op, "tx_mode", "");
        let adv_per_row = opt_num_field(op, "advance_ms_per_row");
        for i in 0..count {
            let ridx = base_idx + i;
            let tx_hash = if tx_mode == "index" {
                format!("0x{:x}", ridx)
            } else {
                format!("0x{:0>64}", format!("{:x}", ridx))
            };
            self.ring_refs_tx
                .entry(token.clone())
                .or_default()
                .insert(tx_hash.clone());
            let iso = iso_from_ms(self.now());
            let raw_row = json!({
                "token_address": token,
                "tx_hash": tx_hash,
                "log_index": ridx,
                "block_number": (block_base + ridx),
                "trade_type": "buy",
                "price_bnb": 1e-9,
                "bnb_amount": 0.1,
                "token_amount": 100,
                "sender_address": Value::Null,
                "experiment_id": Value::Null,
                "price_outlier": false,
                "block_time": iso,
                "received_at": iso,
                "platform": platform,
                "quote_token": Value::Null,
                "trader_address": format!("0x{}", "d".repeat(40)),
            });
            self.raw_rows.insert(raw_row_key(&token, &tx_hash), raw_row);
            let row = tick_row_default(
                &token,
                tx_hash,
                ridx as f64,
                (block_base + ridx) as f64,
                &platform,
                self.now(),
            );
            let _ = now;
            self.collectors[idx].collector.ring_push_public(&row);
            if let Some(adv) = adv_per_row {
                if adv > 0.0 {
                    let t = self.now() + adv;
                    self.advance_to(t);
                }
            }
        }
        let ring_tokens = self.collectors[idx]
            .collector
            .get_stats()
            .get("ringTokens")
            .cloned()
            .unwrap_or(Value::Null);
        okv(json!({
            "pushed": enc_num(count as f64),
            "ringTokens": ring_tokens,
        }))
    }

    fn op_ring_push_one(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let token = str_field(op, "token", "");
        let platform = self.collectors[idx].platform_name.clone();
        let tx_hash = str_field(op, "tx_hash", "");
        let raw_log = op.get("log_index").cloned().unwrap_or_else(undef);
        let raw_bn = op.get("block_number").cloned().unwrap_or_else(undef);
        let raw_bn_present = !is_undef_marker(&raw_bn) && !raw_bn.is_null();
        let raw_li_present = !is_undef_marker(&raw_log) && !raw_log.is_null();
        let log_index = if raw_li_present {
            jnum(&raw_log, 0.0)
        } else {
            0.0
        };
        let block_number = if raw_bn_present {
            jnum(&raw_bn, f64::NAN)
        } else {
            f64::NAN
        };
        let mut row = tick_row_default(&token, tx_hash.clone(), log_index, block_number, &platform, self.now());
        row.trade_type = opt_str_field(op, "trade_type").unwrap_or_else(|| "buy".into());
        row.price_bnb = num_field(op, "price_bnb", 1e-9);
        row.bnb_amount = num_field(op, "bnb_amount", 0.1);
        row.token_amount = num_field(op, "token_amount", 100.0);
        row.sender_address = opt_str_field(op, "sender_address");
        let iso = iso_from_ms(self.now());
        let raw_row = json!({
            "token_address": token,
            "tx_hash": tx_hash,
            "log_index": raw_log,
            "block_number": raw_bn,
            "trade_type": opt_str_field(op, "trade_type").unwrap_or_else(|| "buy".into()),
            "price_bnb": enc_num(num_field(op, "price_bnb", 1e-9)),
            "bnb_amount": enc_num(num_field(op, "bnb_amount", 0.1)),
            "token_amount": enc_num(num_field(op, "token_amount", 100.0)),
            "sender_address": opt_str_field(op, "sender_address").map(Value::String).unwrap_or(Value::Null),
            "experiment_id": Value::Null,
            "price_outlier": false,
            "block_time": iso,
            "received_at": iso,
            "platform": platform,
            "quote_token": Value::Null,
            "trader_address": format!("0x{}", "d".repeat(40)),
        });
        self.raw_rows.insert(raw_row_key(&token, &tx_hash), raw_row);
        self.ring_refs_present.insert(token.clone());
        self.ring_refs_tx
            .entry(token.clone())
            .or_default()
            .insert(tx_hash);
        self.collectors[idx].collector.ring_push_public(&row);
        let total = self.collectors[idx]
            .collector
            .token_ring_entries()
            .get(&token)
            .map(|e| enc_num(e.total as f64))
            .unwrap_or_else(undef);
        okv(json!({"total": total}))
    }

    fn row_ref_equal(&self, token: &str, tx_hash: &str) -> Option<bool> {
        let key = token.to_lowercase();
        if !self.ring_refs_present.contains(&key) && !self.ring_refs_present.contains(token) {
            return None;
        }
        Some(
            self.ring_refs_tx
                .get(&key)
                .or_else(|| self.ring_refs_tx.get(token))
                .map(|s| s.contains(tx_hash))
                .unwrap_or(false),
        )
    }

    fn op_ring_pull(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let token = str_field(op, "token", "");
        let pull_limit = match op.get("pullLimit") {
            Some(v) if !v.is_null() && !is_undef_marker(v) => jnum(v, 3000.0) as usize,
            _ => 3000,
        };
        let head_limit = match op.get("headLimit") {
            Some(v) if !v.is_null() && !is_undef_marker(v) => jnum(v, 300.0) as usize,
            _ => 300,
        };
        let r = match self.collectors[idx]
            .collector
            .pull_token_ticks(&token, pull_limit, head_limit)
        {
            Some(r) => r,
            None => {
                self.last_pull_token_ticks = Value::Null;
                return ok_null();
            }
        };
        let first_tx = r
            .rows
            .first()
            .map(|x| Value::String(x.tx_hash.clone()))
            .unwrap_or(Value::Null);
        let last_tx = r
            .rows
            .last()
            .map(|x| Value::String(x.tx_hash.clone()))
            .unwrap_or(Value::Null);
        self.last_pull_token_ticks = json!({
            "rowsLen": enc_num(r.rows.len() as f64),
            "anchorTickCount": enc_num(r.anchor_tick_count as f64),
            "capped": r.capped,
            "partial": r.partial,
            "firstTx": first_tx,
            "lastTx": last_tx,
        });
        let ring_partial = self.collectors[idx]
            .collector
            .get_stats()
            .get("ringPartialPulls")
            .cloned()
            .unwrap_or(Value::Null);
        let mut out = Map::new();
        out.insert("rowsLen".into(), enc_num(r.rows.len() as f64));
        out.insert("anchorTickCount".into(), enc_num(r.anchor_tick_count as f64));
        out.insert("capped".into(), Value::Bool(r.capped));
        out.insert("partial".into(), Value::Bool(r.partial));
        out.insert("ringPartialPulls".into(), ring_partial);
        if op.get("include_rows") == Some(&Value::Bool(true)) {
            let rows: Vec<Value> = r
                .rows
                .iter()
                .map(|row| {
                    let j = row.to_json();
                    let mut o = self.encode_row_value(&j);
                    if let Some(refeq) = self.row_ref_equal(&token, &row.tx_hash) {
                        if let Some(m) = o.as_object_mut() {
                            m.insert("refEqual".into(), Value::Bool(refeq));
                        }
                    }
                    o
                })
                .collect();
            out.insert("rows".into(), Value::Array(rows));
        } else {
            let indices: Vec<i64> = match op.get("indices").and_then(|v| v.as_array()) {
                Some(a) => a.iter().map(|x| jnum(x, 0.0) as i64).collect(),
                None => {
                    let last = r.rows.len() as i64 - 1;
                    vec![0, last]
                }
            };
            let mut selected: Vec<Value> = Vec::new();
            for i in indices {
                if i < 0 || i as usize >= r.rows.len() {
                    selected.push(json!({"index": enc_num(i as f64), "row": Value::Null}));
                } else {
                    let row = &r.rows[i as usize];
                    let mut o = Map::new();
                    o.insert("index".into(), enc_num(i as f64));
                    let raw_opt = self
                        .raw_rows
                        .get(&raw_row_key(&row.token_address, &row.tx_hash))
                        .or_else(|| self.raw_rows.get(&row.tx_hash));
                    let tx_v = raw_opt
                        .and_then(|rw| rw.get("tx_hash").cloned())
                        .unwrap_or_else(|| Value::String(row.tx_hash.clone()));
                    let bn_v = raw_opt
                        .and_then(|rw| rw.get("block_number").cloned())
                        .unwrap_or_else(|| enc_num(row.block_number));
                    let li_v = raw_opt
                        .and_then(|rw| rw.get("log_index").cloned())
                        .unwrap_or_else(|| enc_num(row.log_index));
                    o.insert("tx_hash".into(), tx_v);
                    o.insert("block_number".into(), bn_v);
                    o.insert("log_index".into(), li_v);
                    if let Some(refeq) = self.row_ref_equal(&token, &row.tx_hash) {
                        o.insert("refEqual".into(), Value::Bool(refeq));
                    }
                    selected.push(Value::Object(o));
                }
            }
            out.insert("selected".into(), Value::Array(selected));
        }
        if op.get("first_last_tx") == Some(&Value::Bool(true)) {
            out.insert(
                "firstTx".into(),
                r.rows
                    .first()
                    .map(|x| Value::String(x.tx_hash.clone()))
                    .unwrap_or(Value::Null),
            );
            out.insert(
                "lastTx".into(),
                r.rows
                    .last()
                    .map(|x| Value::String(x.tx_hash.clone()))
                    .unwrap_or(Value::Null),
            );
        }
        okv(Value::Object(out))
    }

    fn op_push_ticks(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let token = str_field(op, "token", "");
        let base = num_field(op, "block_base", 100.0) as i64;
        let n = num_field(op, "count", 0.0) as i64;
        let start_index = num_field(op, "start_index", 0.0) as i64;
        let bnb_amount = num_field(op, "bnb_amount", 0.1);
        let tx_prefix = opt_str_field(op, "tx_prefix");
        let platform = self.collectors[idx].platform_name.clone();
        for i in 0..n {
            let ridx = start_index + i;
            let tx_hash = match &tx_prefix {
                Some(p) => format!("{}{}", p, ridx),
                None => format!("0x{:0>64}", format!("{:x}", ridx)),
            };
            let iso = iso_from_ms(self.now());
            let raw_row = json!({
                "experiment_id": Value::Null,
                "token_address": token,
                "tx_hash": tx_hash,
                "log_index": i,
                "trade_type": "buy",
                "trader_address": format!("0x{}", "d".repeat(40)),
                "sender_address": Value::Null,
                "price_bnb": 1e-9,
                "price_usd": Value::Null,
                "bnb_amount": enc_num(bnb_amount),
                "token_amount": 100,
                "price_outlier": false,
                "block_number": base + i,
                "block_time": iso,
                "received_at": iso,
                "platform": platform,
                "quote_token": Value::Null,
            });
            self.raw_rows.insert(raw_row_key(&token, &tx_hash), raw_row);
            let mut row = tick_row_default(
                &token,
                tx_hash,
                i as f64,
                (base + i) as f64,
                &platform,
                self.now(),
            );
            row.bnb_amount = bnb_amount;
            self.collectors[idx].collector.push_tick_row_public(row);
        }
        let len = self.collectors[idx].collector.tick_buffer_snapshot().len();
        okv(json!({
            "pushed": enc_num(n as f64),
            "bufferLength": enc_num(len as f64),
        }))
    }

    fn op_push_tick(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let row_v = op.get("row").cloned().unwrap_or_else(|| json!({}));
        let platform = self.collectors[idx].platform_name.clone();
        let row = tick_row_from_value(&row_v, &platform, self.now());
        if !row.tx_hash.is_empty() {
            self.raw_rows
                .insert(raw_row_key(&row.token_address, &row.tx_hash), row_v.clone());
        }
        self.collectors[idx].collector.push_tick_row_public(row);
        let len = self.collectors[idx].collector.tick_buffer_snapshot().len();
        okv(json!({"bufferLength": enc_num(len as f64)}))
    }
}

// ── Scripted backfill provider (m4 makeScriptedBackfillProvider port) ────

struct ScriptedBackfillRpc {
    rpc: Value,
    clock: SharedClock,
    calls_get_block_number: i64,
    calls_logs: Vec<Value>,
    calls_blocks: Vec<Value>,
    chunk_fail_counts: HashMap<String, i64>,
    block_fail_counts: HashMap<String, i64>,
    chunk_attempts: HashMap<String, i64>,
    block_attempts: HashMap<String, i64>,
}

impl ScriptedBackfillRpc {
    fn new(rpc: &Value, clock: SharedClock) -> Self {
        Self {
            rpc: rpc.clone(),
            clock,
            calls_get_block_number: 0,
            calls_logs: Vec::new(),
            calls_blocks: Vec::new(),
            chunk_fail_counts: HashMap::new(),
            block_fail_counts: HashMap::new(),
            chunk_attempts: HashMap::new(),
            block_attempts: HashMap::new(),
        }
    }
    fn logs_count(&self) -> usize {
        self.rpc
            .get("logs")
            .and_then(|l| l.as_array())
            .map(|a| a.len())
            .unwrap_or(0)
    }
    fn calls_json(&self) -> Value {
        json!({
            "getBlockNumber": enc_num(self.calls_get_block_number as f64),
            "getLogs": Value::Array(self.calls_logs.clone()),
            "getBlock": Value::Array(self.calls_blocks.clone()),
        })
    }
}

impl ChainRpc for ScriptedBackfillRpc {
    fn helper_get_token_info(&mut self, _: &str, _: Option<u64>) -> Result<HelperTokenInfo, String> {
        Err("unused".into())
    }
    fn tm2_token_infos(&mut self, _: &str) -> Result<Tm2TokenInfo, String> {
        Err("unused".into())
    }
    fn factory_get_pair(&mut self, _: &str, _: &str) -> Result<Option<String>, String> {
        Err("unused".into())
    }
    fn pair_reserves(&mut self, _: &str) -> Result<(String, String), String> {
        Err("unused".into())
    }
    fn pair_token0(&mut self, _: &str) -> Result<String, String> {
        Err("unused".into())
    }
    fn v3_factory_get_pool(&mut self, _: &str, _: &str, _: u32) -> Result<Option<String>, String> {
        Err("unused".into())
    }
    fn v3_liquidity(&mut self, _: &str) -> Result<String, String> {
        Err("unused".into())
    }
    fn v3_slot0_token0(&mut self, _: &str) -> Result<V3Slot0, String> {
        Err("unused".into())
    }
    fn erc20_decimals(&mut self, _: &str) -> Result<f64, String> {
        Err("unused".into())
    }
    fn router_get_amounts_out(&mut self, _: &str, _: &[String]) -> Result<Vec<String>, String> {
        Err("unused".into())
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        self.calls_get_block_number += 1;
        if let Some(err) = self.rpc.get("getBlockNumberError") {
            if !err.is_null() && !is_undef_marker(err) {
                return Err(js_string_of_val(err));
            }
        }
        let head = self.rpc.get("head").cloned().unwrap_or_else(undef);
        if is_undef_marker(&head) || head.is_null() {
            // JS returns undefined/null head -> backfill plan sees NaN/0; model 0.
            return Ok(0);
        }
        let n = js_number_of(Some(&head));
        if !n.is_finite() {
            return Ok(0);
        }
        Ok(n.max(0.0) as u64)
    }
    fn get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let s = from_block as f64;
        let e = to_block as f64;
        self.calls_logs.push(json!({
            "address": Value::Array(addresses.iter().map(|a| Value::String(a.clone())).collect()),
            "topics": [Value::String(topic0.to_string())],
            "fromBlock": enc_num(s),
            "toBlock": enc_num(e),
        }));
        let fk = format!("{}-{}", from_block, to_block);
        let attempt_no = {
            let e = self.chunk_attempts.entry(fk.clone()).or_insert(0);
            *e += 1;
            *e
        };
        if let Some(spec) = self
            .rpc
            .get("chunkFailures")
            .and_then(|c| c.get(&fk))
            .cloned()
        {
            let (max_fail, message) = match &spec {
                Value::Number(n) => (n.as_f64().unwrap_or(0.0) as i64, None),
                Value::Object(_) => (
                    spec.get("failTimes").and_then(|x| jnum_opt(x)).unwrap_or(0.0) as i64,
                    spec.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()),
                ),
                _ => (0, None),
            };
            let used = self.chunk_fail_counts.get(&fk).copied().unwrap_or(0);
            if used < max_fail {
                self.chunk_fail_counts.insert(fk.clone(), used + 1);
                let msg = message
                    .or_else(|| {
                        self.rpc
                            .get("chunkFailMessage")
                            .and_then(|m| m.as_str())
                            .map(|s| s.to_string())
                    })
                    .unwrap_or_else(|| format!("mock getLogs fail {}", fk));
                if attempt_no < 3 {
                    self.clock.advance(250.0 * attempt_no as f64);
                }
                return Err(msg);
            }
        }
        let logs = self
            .rpc
            .get("logs")
            .and_then(|l| l.as_array())
            .cloned()
            .unwrap_or_default();
        let matched: Vec<RawLog> = logs
            .iter()
            .filter(|l| {
                let bn = js_number_of(l.get("blockNumber"));
                bn >= s && bn <= e
            })
            .map(RawLog::from_value)
            .collect();
        Ok(matched)
    }
    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.get_logs(&[address.to_string()], from_block, to_block, topic0)
    }
    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        self.calls_blocks.push(enc_num(block as f64));
        let k = format!("{}", block);
        let attempt_no = {
            let e = self.block_attempts.entry(k.clone()).or_insert(0);
            *e += 1;
            *e
        };
        if let Some(spec) = self
            .rpc
            .get("blockFailures")
            .and_then(|b| b.get(&k))
            .cloned()
        {
            let (max_fail, message) = match &spec {
                Value::Number(n) => (n.as_f64().unwrap_or(0.0) as i64, None),
                Value::Object(_) => (
                    spec.get("failTimes").and_then(|x| jnum_opt(x)).unwrap_or(0.0) as i64,
                    spec.get("message").and_then(|m| m.as_str()).map(|s| s.to_string()),
                ),
                _ => (0, None),
            };
            let used = self.block_fail_counts.get(&k).copied().unwrap_or(0);
            if used < max_fail {
                self.block_fail_counts.insert(k.clone(), used + 1);
                let msg = message.unwrap_or_else(|| format!("mock getBlock fail {}", block));
                if attempt_no < 3 {
                    self.clock.advance(200.0 * attempt_no as f64);
                }
                return Err(msg);
            }
        }
        let ts_opt = match self
            .rpc
            .get("defaultBlockTimestamp")
        {
            Some(v) if !is_undef_marker(v) => Some(v.clone()),
            _ => self
                .rpc
                .get("blockTimestamps")
                .and_then(|m| m.get(&k))
                .cloned(),
        };
        let ts = match ts_opt {
            Some(v) => Some(js_number_of(Some(&v))),
            None => return Err(format!("mock no block ts {}", block)),
        };
        Ok(ts)
    }
}

#[derive(Clone)]
struct DecodeSpecState {
    mode: String,
    map: Option<Map<String, Value>>,
    message: Option<String>,
}

fn parse_decode_spec(op_decode: Option<&Value>, default_map: Option<&Value>) -> Result<DecodeSpecState, (String, String)> {
    let spec = op_decode.cloned().unwrap_or_else(|| json!({}));
    let mode = spec
        .get("mode")
        .and_then(|m| m.as_str())
        .unwrap_or("tag")
        .to_string();
    let map_val = spec
        .get("map")
        .cloned()
        .or_else(|| default_map.cloned());
    let map = map_val
        .as_ref()
        .and_then(|m| m.as_object())
        .cloned();
    let message = spec
        .get("message")
        .and_then(|m| m.as_str())
        .map(|s| s.to_string());
    match mode.as_str() {
        "throw" | "null" | "no_token" | "tag" | "fm" | "flap" => Ok(DecodeSpecState {
            mode,
            map,
            message,
        }),
        other => Err(throw(format!("makeDecodeLog: 未知 mode {}", other))),
    }
}

fn decode_log_impl(
    spec: &DecodeSpecState,
    log_like: &Value,
    block_time_ms: f64,
) -> Result<Option<Value>, String> {
    match spec.mode.as_str() {
        "throw" => Err(spec
            .message
            .clone()
            .unwrap_or_else(|| "decode boom".to_string())),
        "null" => Ok(None),
        "no_token" => {
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx = log_like
                .get("transactionHash")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .map(Value::String)
                .unwrap_or_else(undef);
            Ok(Some(json!({
                "blockNumber": enc_num(bn),
                "blockTimeMs": enc_num(block_time_ms),
                "txHash": tx,
                "name": "no-token",
            })))
        }
        "tag" => {
            let data = log_like
                .get("data")
                .and_then(|d| d.as_str())
                .unwrap_or("");
            let tag_big = parse_biguint(data).ok_or_else(|| {
                "Cannot convert data to a BigInt".to_string()
            })?;
            let tag_str = tag_big.to_decimal_string();
            let tag_num = jsnum::string_to_number(&tag_str);
            let map = spec.map.clone().unwrap_or_default();
            let key = js_number_to_string_for_key(tag_num);
            let token_v = map.get(&key).cloned();
            let token_v = match token_v {
                Some(v) if !v.is_null() && !is_undef_marker(&v) => v,
                _ => Value::Null,
            };
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx = log_like
                .get("transactionHash")
                .cloned()
                .unwrap_or_else(undef);
            let li = log_like
                .get("logIndex")
                .cloned()
                .unwrap_or_else(undef);
            Ok(Some(json!({
                "token": token_v,
                "tag": enc_num(tag_num),
                "blockNumber": enc_num(bn),
                "blockTimeMs": enc_num(block_time_ms),
                "txHash": tx,
                "logIndexHex": li,
            })))
        }
        "fm" => {
            let data = log_like
                .get("data")
                .and_then(|d| d.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("0x");
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx = log_like
                .get("transactionHash")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            parse_fm_token_create_info(data, bn, block_time_ms, tx.as_deref()).map(Some)
        }
        "flap" => {
            let data = log_like
                .get("data")
                .and_then(|d| d.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("0x");
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx = log_like
                .get("transactionHash")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            parse_fl_token_created_info(data, bn, block_time_ms, tx.as_deref()).map(Some)
        }
        _ => Err("unknown decode mode".into()),
    }
}

fn js_number_to_string_for_key(n: f64) -> String {
    jsnum::number_to_string(n)
}

struct BackfillCallbacks {
    shared: Shared,
    enabled: bool,
    hook_throws: bool,
    triggered: bool,
}

impl Callbacks for BackfillCallbacks {
    fn has_on_backfill_token_create(&self) -> bool {
        self.enabled
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        if self.hook_throws && self.triggered {
            return;
        }
        self.shared
            .backfill_callbacks
            .borrow_mut()
            .push(info.clone());
        if self.hook_throws {
            self.triggered = true;
        }
    }
}

impl Sandbox {
    fn run_backfill_op(&mut self, op: &Value, is_run: bool) -> OpRes {
        let platform = opt_str_field(op, "platform")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "fourmeme".to_string());
        let module_name = opt_str_field(op, "moduleName")
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "TestModule".to_string());
        let missing_provider = op.get("missing_provider") == Some(&Value::Bool(true));
        let missing_supabase = op.get("missing_supabase") == Some(&Value::Bool(true));
        let dry_run = op.get("dryRun") == Some(&Value::Bool(true));
        let no_callback = op.get("no_callback").map(|v| jtruthy(v)).unwrap_or(false);
        let hook_throws = op.get("hookThrows") == Some(&Value::Bool(true));
        let addresses: Vec<String> = op
            .get("addresses")
            .and_then(|a| a.as_array())
            .map(|arr| arr.iter().map(js_string_of_val).collect())
            .unwrap_or_default();
        let topic0 = opt_str_field(op, "topic0").unwrap_or_default();

        let mut provider = if missing_provider {
            None
        } else {
            let rpc_spec = op.get("rpc").cloned().unwrap_or_else(|| json!({}));
            let p = ScriptedBackfillRpc::new(&rpc_spec, self.clock.clone());
            let head = rpc_spec.get("head").cloned().unwrap_or_else(undef);
            self.shared.backfill_calls.borrow_mut().push(json!({
                "kind": "providerCreated",
                "spec": {
                    "head": head,
                    "logsCount": enc_num(p.logs_count() as f64),
                },
            }));
            Some(p)
        };

        let default_map = if is_run {
            op.get("decode_map").cloned()
        } else {
            None
        };
        let decode_spec = parse_decode_spec(op.get("decode"), default_map.as_ref())?;

        let cfg = match op.get("config") {
            None => BackfillConfig::defaults(),
            Some(v) if v.is_null() || v == &Value::Bool(false) => BackfillConfig::defaults(),
            Some(v) if v.is_object() => {
                let enabled = v
                    .get("enabled")
                    .map(|x| jtruthy(x))
                    .unwrap_or(false);
                BackfillConfig {
                    enabled,
                    max_blocks: num_field(v, "maxBlocks", f64::NAN),
                    overlap_blocks: num_field(v, "overlapBlocks", f64::NAN),
                    chunk_blocks: num_field(v, "chunkBlocks", f64::NAN),
                    rpc_url: opt_str_field(v, "rpcUrl"),
                }
            }
            Some(_) => BackfillConfig {
                enabled: false,
                max_blocks: f64::NAN,
                overlap_blocks: f64::NAN,
                chunk_blocks: f64::NAN,
                rpc_url: None,
            },
        };

        let range_override = match op.get("rangeOverride") {
            Some(v) if jtruthy(v) => Some(v.clone()),
            _ => None,
        };

        let logger = TaggedLogger {
            store: self.logs.clone(),
            tag: module_name.clone(),
        };
        let mut callbacks = BackfillCallbacks {
            shared: self.shared.clone(),
            enabled: !no_callback,
            hook_throws,
            triggered: false,
        };
        let mut db = DbHandle(self.shared.db.clone());
        let mut decode_closure = |log: &Value, ts: f64| decode_log_impl(&decode_spec, log, ts);

        let res = {
            let mut rpc_opt: Option<&mut ScriptedBackfillRpc> = provider.as_mut();
            let mut db_opt: Option<&mut DbHandle> = if missing_supabase {
                None
            } else {
                Some(&mut db)
            };
            let opts = BackfillOpts {
                platform: platform.clone(),
                module_name: module_name.clone(),
                addresses: addresses.clone(),
                topic0: topic0.clone(),
                decode_log: &mut decode_closure,
                callbacks: &mut callbacks,
                logger: &logger,
                config: cfg,
                rpc: rpc_opt.as_deref_mut(),
                db: db_opt.as_deref_mut(),
                dry_run,
                range_override,
            };
            backfill_missed_token_creates(opts)
        };
        let provider_calls = provider
            .as_ref()
            .map(|p| p.calls_json())
            .unwrap_or(Value::Null);
        if hook_throws && callbacks.triggered {
            return Err(throw("callback boom"));
        }
        match res {
            Err(e) => Err(throw(e)),
            Ok(result) => {
                if is_run {
                    self.shared.backfill_calls.borrow_mut().push(json!({
                        "kind": "backfill_run",
                        "providerCalls": provider_calls.clone(),
                    }));
                    let infos =
                        Value::Array(self.shared.backfill_callbacks.borrow().clone());
                    okv(json!({
                        "result": result,
                        "callbackInfos": infos,
                        "providerCalls": provider_calls,
                    }))
                } else {
                    okv(result)
                }
            }
        }
    }

    fn op_backfill_run(&mut self, op: &Value) -> OpRes {
        self.run_backfill_op(op, true)
    }

    fn op_bf_needs(&mut self, op: &Value) -> OpRes {
        self.run_backfill_op(op, false)
    }

    fn op_backfill_load_watermark(&mut self, op: &Value) -> OpRes {
        let platform_v = op.get("platform").cloned().unwrap_or_else(undef);
        if is_undef_marker(&platform_v) {
            // JS passes undefined -> .eq('platform', undefined); no seeded row matches.
            let q = SelectQuery::new("wss_events", &["payload", "block_time"])
                .eq("kind", Value::String("token_create".to_string()))
                .eq("platform", undef())
                .order("block_time", false)
                .limit(1);
            let mut db = DbHandle(self.shared.db.clone());
            let data = db
                .select(&q)
                .map_err(|e| throw(format!("读取 token_create 水位失败: {}", e.message)))?;
            let row = match data.first() {
                Some(r) => r,
                None => return ok_null(),
            };
            let bn = js_number_of(row.get("payload").and_then(|p| p.get("blockNumber")));
            if !bn.is_finite() || bn <= 0.0 {
                return ok_null();
            }
            return okv(enc_num(jsnum::floor(bn)));
        }
        let platform = js_string_of_val(&platform_v);
        let mut db = DbHandle(self.shared.db.clone());
        match load_token_create_watermark(&mut db, &platform) {
            Ok(Some(v)) => okv(enc_num(v)),
            Ok(None) => ok_null(),
            Err(e) => Err(throw(e)),
        }
    }

    fn op_engine_host_drive_note(&mut self, op: &Value) -> OpRes {
        let order: Vec<String> = match op.get("order").and_then(|v| v.as_array()) {
            Some(a) => a.iter().map(js_string_of_val).collect(),
            None => vec![
                "writer".to_string(),
                "resolver".to_string(),
                "collector".to_string(),
            ],
        };
        let mut results: Vec<Value> = Vec::new();
        for item in order {
            self.shared.stop_log.borrow_mut().push(json!({
                "step": item,
                "atMs": enc_num(self.now()),
            }));
            match item.as_str() {
                "writer" => {
                    if let Some(w) = self.writer.clone() {
                        let now = self.now();
                        let mut db = DbHandle(self.shared.db.clone());
                        let logger = self.writer_logger.clone();
                        w.borrow_mut().stop(&mut db, now, &logger);
                    }
                }
                "resolver" => {
                    if let Some(rc) = self.resolver.clone() {
                        if rc.borrow().pending_inflight_count() > 0 {
                            self.advance_to(self.now() + 3000.0);
                        }
                        rc.borrow_mut().stop();
                        self.route_resolved();
                    }
                }
                "collector" => {
                    let n = self.collectors.len();
                    for i in 0..n {
                        self.collectors[i].collector.stop(None);
                    }
                    self.route_resolved();
                }
                _ => {}
            }
            self.shared.stop_log.borrow_mut().push(json!({
                "step": format!("{}:done", item),
                "atMs": enc_num(self.now()),
            }));
            results.push(Value::String(item));
        }
        self.flush_microtasks(6);
        self.route_resolved();
        okv(Value::Array(results))
    }
}

// ── CLI simulation ──────────────────────────────────────────────────────

fn addr_word_hex(n: u64) -> String {
    format!("0x{:0>40}", format!("{:x}", n))
}

fn cli_abi_string_tail(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = crate::support::pad_u256(&format!("{}", bytes.len()));
    let mut hex = String::new();
    for b in bytes {
        hex.push_str(&format!("{:02x}", b));
    }
    while hex.len() % 64 != 0 {
        hex.push('0');
    }
    out.push_str(&hex);
    out
}

fn cli_fm_create_data(i: i64) -> String {
    let creator = format!("{:0>64}", format!("{:x}", 0xaa000 + i));
    let token = format!("{:0>64}", format!("{:x}", 0x100000 + i));
    let name = format!("Tok{}", i);
    let symbol = format!("T{}", i);
    let name_tail = cli_abi_string_tail(&name);
    let sym_tail = cli_abi_string_tail(&symbol);
    let name_off = 8 * 32usize;
    let sym_off = name_off + name_tail.len() / 2;
    let mut out = String::new();
    out.push_str(&creator);
    out.push_str(&token);
    out.push_str(&format!("{:0>64}", format!("{:x}", i + 1)));
    out.push_str(&format!("{:0>64x}", name_off)); // hex chars not bytes
    out.push_str(&format!("{:0>64x}", sym_off));
    out.push_str(&support::pad_u256("1000000000000000000000000000"));
    out.push_str(&format!("{:0>64}", "0"));
    out.push_str(&format!("{:0>64}", "0"));
    out.push_str(&name_tail);
    out.push_str(&sym_tail);
    format!("0x{}", out)
}

fn cli_fl_create_data(i: i64) -> String {
    let ts = 1700000000 + i;
    let creator = format!("{:0>64}", format!("{:x}", 0xbb000 + i));
    let nonce = i + 1;
    let token = format!("{:0>64}", format!("{:x}", 0x200000 + i));
    let name = format!("Flap{}", i);
    let symbol = format!("F{}", i);
    let meta = format!("ipfs://meta{}", i);
    let n_tail = cli_abi_string_tail(&name);
    let s_tail = cli_abi_string_tail(&symbol);
    let m_tail = cli_abi_string_tail(&meta);
    let n_off = 7 * 32usize;
    let s_off = n_off + n_tail.len() / 2;
    let m_off = s_off + s_tail.len() / 2;
    let mut out = String::new();
    out.push_str(&format!("{:0>64x}", ts as u64));
    out.push_str(&creator);
    out.push_str(&format!("{:0>64x}", nonce as u64));
    out.push_str(&token);
    out.push_str(&format!("{:0>64x}", n_off));
    out.push_str(&format!("{:0>64x}", s_off));
    out.push_str(&format!("{:0>64x}", m_off));
    out.push_str(&n_tail);
    out.push_str(&s_tail);
    out.push_str(&m_tail);
    format!("0x{}", out)
}

fn cli_generate_rules(gen: &Value) -> Vec<Value> {
    let count = num_field(gen, "count", 0.0) as i64;
    let platform = str_field(gen, "platform", "fourmeme");
    let block_base = num_field(gen, "blockBase", 5000.0) as i64;
    let token_base = opt_num_field(gen, "tokenBase");
    let block_ts_base = num_field(gen, "blockTsBase", 1700000000.0) as i64;
    let mut logs: Vec<Value> = Vec::new();
    let mut block_map = Map::new();
    for i in 0..count {
        let bn = block_base + i;
        let idx = i;
        let tx = if platform == "fourmeme" {
            format!(
                "0x{:0>64}",
                format!("{:x}", 0x1000 + idx)
            )
        } else {
            format!(
                "0x{:0>64}",
                format!("{:x}", 0x2000 + idx)
            )
        };
        block_map.insert(bn.to_string(), enc_num((block_ts_base + i) as f64));
        if platform == "fourmeme" {
            let data = if let Some(tb) = token_base {
                // tokenBase override: recreate encoding with custom token
                let creator = format!("{:0>64}", format!("{:x}", 0xaa000 + i));
                let token = format!("{:0>64}", format!("{:x}", tb as i64 + i));
                let name = format!("Tok{}", i);
                let symbol = format!("T{}", i);
                let n_tail = cli_abi_string_tail(&name);
                let s_tail = cli_abi_string_tail(&symbol);
                let n_off = 8 * 32usize;
                let s_off = n_off + n_tail.len() / 2;
                let mut out = String::new();
                out.push_str(&creator);
                out.push_str(&token);
                out.push_str(&format!("{:0>64x}", (i + 1) as u64));
                out.push_str(&format!("{:0>64x}", n_off));
                out.push_str(&format!("{:0>64x}", s_off));
                out.push_str(&support::pad_u256("1000000000000000000000000000"));
                out.push_str(&format!("{:0>64}", "0"));
                out.push_str(&format!("{:0>64}", "0"));
                out.push_str(&n_tail);
                out.push_str(&s_tail);
                format!("0x{}", out)
            } else {
                cli_fm_create_data(i)
            };
            logs.push(json!({
                "address": opt_str_field(gen, "contract").unwrap_or_else(|| "0x5c952063c7fc8610ffdb798152d69f0b9550762b".to_string()),
                "topics": [FM_TOKEN_CREATE_TOPIC0],
                "data": data,
                "blockNumber": enc_num(bn as f64),
                "logIndex": enc_num((i + 1) as f64),
                "transactionHash": tx,
            }));
        } else {
            let data = if let Some(tb) = token_base {
                let ts = 1700000000 + i;
                let creator = format!("{:0>64}", format!("{:x}", 0xbb000 + i));
                let token = format!("{:0>64}", format!("{:x}", tb as i64 + i));
                let name = format!("Flap{}", i);
                let symbol = format!("F{}", i);
                let meta = format!("ipfs://meta{}", i);
                let n_tail = cli_abi_string_tail(&name);
                let s_tail = cli_abi_string_tail(&symbol);
                let m_tail = cli_abi_string_tail(&meta);
                let n_off = 7 * 32usize;
                let s_off = n_off + n_tail.len() / 2;
                let m_off = s_off + s_tail.len() / 2;
                let mut out = String::new();
                out.push_str(&format!("{:0>64x}", ts as u64));
                out.push_str(&creator);
                out.push_str(&format!("{:0>64x}", (i + 1) as u64));
                out.push_str(&token);
                out.push_str(&format!("{:0>64x}", n_off));
                out.push_str(&format!("{:0>64x}", s_off));
                out.push_str(&format!("{:0>64x}", m_off));
                out.push_str(&n_tail);
                out.push_str(&s_tail);
                out.push_str(&m_tail);
                format!("0x{}", out)
            } else {
                cli_fl_create_data(i)
            };
            logs.push(json!({
                "address": opt_str_field(gen, "contract").unwrap_or_else(|| "0xe2ce6ab80874fa9fa2aae65d277dd6b8e65c9de0".to_string()),
                "topics": [FL_TOKEN_CREATED_TOPIC0],
                "data": data,
                "blockNumber": enc_num(bn as f64),
                "logIndex": enc_num((i + 1) as f64),
                "transactionHash": tx,
            }));
        }
    }
    let mut rules: Vec<Value> = Vec::new();
    let head = match gen.get("head") {
        Some(v) if !is_undef_marker(v) && !v.is_null() => v.clone(),
        _ => enc_num((block_base + count + 10) as f64),
    };
    rules.push(json!({"match": {"method": "getBlockNumber"}, "response": head}));
    let range_from = match opt_num_field(gen, "rangeFrom") {
        Some(v) => v as i64,
        None => block_base,
    };
    let range_to = match opt_num_field(gen, "rangeTo") {
        Some(v) => v as i64,
        None => block_base + count - 1,
    };
    let chunk = match opt_num_field(gen, "chunkBlocks") {
        Some(v) => v as i64,
        None => 5000,
    };
    let mut s = range_from;
    while s <= range_to {
        let e = std::cmp::min(range_to, s + chunk - 1);
        let chunk_logs: Vec<Value> = logs
            .iter()
            .filter(|l| {
                let bn = l.get("blockNumber").and_then(|v| jnum_opt(v)).unwrap_or(f64::NAN);
                bn >= s as f64 && bn <= e as f64
            })
            .cloned()
            .collect();
        rules.push(json!({
            "match": {"method": "getLogs", "fromBlock": enc_num(s as f64), "toBlock": enc_num(e as f64)},
            "response": chunk_logs,
        }));
        s += chunk;
    }
    let block_ts_val = gen.get("blockTimestamps").cloned().unwrap_or(Value::Object(block_map));
    if let Some(obj) = block_ts_val.as_object() {
        for (k, ts) in obj {
            let n = jsnum::string_to_number(k);
            rules.push(json!({
                "match": {"method": "getBlock", "blockNumber": enc_num(n)},
                "response": {"number": enc_num(n), "timestamp": ts.clone()},
            }));
        }
    }
    rules
}

struct CliRpc {
    chain: ChainState,
    idx: usize,
    url: String,
}

impl CliRpc {
    fn new(url: &str, env: &EnvConfig) -> Self {
        let _ = env;
        let mut chain = ChainState::default();
        let idx = 0usize;
        chain.providers.push(ProviderInfo {
            idx,
            url: url.to_string(),
            network: Some(enc_num(56.0)),
            options: Some(json!({"batchMaxCount": 1})),
        });
        Self {
            chain,
            idx,
            url: url.to_string(),
        }
    }
    fn add_rules(&mut self, rules: &[Value]) {
        for r in rules {
            self.chain.add_rule(r, false);
        }
    }
    fn provider_call(&mut self, channel: &str, method: &str, params: Vec<Value>) -> Result<Value, String> {
        let ctx = CallCtx {
            kind: "provider".to_string(),
            channel: channel.to_string(),
            method: method.to_string(),
            to: None,
            args: None,
            params: Some(Value::Array(params)),
            url_index: self.idx,
            url_host: host_from_url(&self.url),
            url: self.url.clone(),
        };
        self.chain.dispatch(ctx)
    }
}

impl ChainRpc for CliRpc {
    fn helper_get_token_info(&mut self, _: &str, _: Option<u64>) -> Result<HelperTokenInfo, String> {
        Err("unused".into())
    }
    fn tm2_token_infos(&mut self, _: &str) -> Result<Tm2TokenInfo, String> {
        Err("unused".into())
    }
    fn factory_get_pair(&mut self, _: &str, _: &str) -> Result<Option<String>, String> {
        Err("unused".into())
    }
    fn pair_reserves(&mut self, _: &str) -> Result<(String, String), String> {
        Err("unused".into())
    }
    fn pair_token0(&mut self, _: &str) -> Result<String, String> {
        Err("unused".into())
    }
    fn v3_factory_get_pool(&mut self, _: &str, _: &str, _: u32) -> Result<Option<String>, String> {
        Err("unused".into())
    }
    fn v3_liquidity(&mut self, _: &str) -> Result<String, String> {
        Err("unused".into())
    }
    fn v3_slot0_token0(&mut self, _: &str) -> Result<V3Slot0, String> {
        Err("unused".into())
    }
    fn erc20_decimals(&mut self, _: &str) -> Result<f64, String> {
        Err("unused".into())
    }
    fn router_get_amounts_out(&mut self, _: &str, _: &[String]) -> Result<Vec<String>, String> {
        Err("unused".into())
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        let r = self.provider_call("getBlockNumber", "getBlockNumber", vec![])?;
        let n = js_number_of(Some(&r));
        if !n.is_finite() || n < 0.0 {
            return Err("invalid blockNumber".into());
        }
        Ok(n as u64)
    }
    fn get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let filter = json!({
            "address": Value::Array(addresses.iter().map(|a| Value::String(a.clone())).collect()),
            "fromBlock": enc_num(from_block as f64),
            "toBlock": enc_num(to_block as f64),
            "topics": [topic0],
        });
        let r = self.provider_call("getLogs", "getLogs", vec![filter])?;
        match r {
            Value::Array(a) => Ok(a.iter().map(RawLog::from_value).collect()),
            _ => Err("invalid getLogs result".into()),
        }
    }
    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.get_logs(&[address.to_string()], from_block, to_block, topic0)
    }
    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        let r = self.provider_call("getBlock", "getBlock", vec![enc_num(block as f64)])?;
        if r.is_null() {
            return Ok(None);
        }
        let ts = r.get("timestamp").cloned().unwrap_or_else(undef);
        if is_undef_marker(&ts) {
            return Err("Cannot read properties of undefined (reading 'timestamp')".into());
        }
        Ok(Some(js_number_of(Some(&ts))))
    }
}

struct CliRowCallbacks {
    rows: Vec<Value>,
    platform: String,
}

impl Callbacks for CliRowCallbacks {
    fn has_on_backfill_token_create(&self) -> bool {
        true
    }
    fn on_backfill_token_create(&mut self, info: &Value) {
        let token_address = if truthy(info.get("token")) {
            info.get("token").cloned().unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let block_time = if truthy(info.get("blockTimeMs")) {
            let ms = js_number_of(info.get("blockTimeMs"));
            Value::String(iso_from_ms(ms))
        } else {
            Value::Null
        };
        self.rows.push(json!({
            "kind": "token_create",
            "platform": self.platform,
            "token_address": token_address,
            "block_time": block_time,
            "payload": info.clone(),
        }));
    }
}

struct CliCaptureLogger {
    out: Rc<RefCell<Vec<String>>>,
    err: Rc<RefCell<Vec<String>>>,
    module: String,
}
impl Logger for CliCaptureLogger {
    fn info(&self, msg: &str) {
        self.out
            .borrow_mut()
            .push(format!("[INFO] {} {}", self.module, msg));
    }
    fn warn(&self, msg: &str) {
        self.err
            .borrow_mut()
            .push(format!("[WARN] {} {}", self.module, msg));
    }
    fn error(&self, msg: &str) {
        self.err
            .borrow_mut()
            .push(format!("[ERROR] {} {}", self.module, msg));
    }
    fn debug(&self, _msg: &str) {}
}

fn plain_json_normalize(v: &Value) -> Value {
    match v {
        Value::Array(a) => Value::Array(
            a.iter()
                .map(|x| {
                    if is_undef_marker(x) {
                        Value::Null
                    } else {
                        plain_json_normalize(x)
                    }
                })
                .collect(),
        ),
        Value::Object(m) => {
            if m.len() == 1 {
                if let Some(Value::String(x)) = m.get("$jsNumber") {
                    if x == "NaN" || x == "Infinity" || x == "-Infinity" {
                        return Value::Null;
                    }
                    if x == "-0" {
                        return enc_num(0.0);
                    }
                }
                if let Some(Value::String(x)) = m.get("$jsBigInt") {
                    return Value::String(x.clone());
                }
            }
            let mut out = Map::new();
            for (k, val) in m {
                if is_undef_marker(val) {
                    continue;
                }
                out.insert(k.clone(), plain_json_normalize(val));
            }
            Value::Object(out)
        }
        _ => v.clone(),
    }
}

fn cli_error_stack(msg: &str, platform: &str) -> String {
    if msg.starts_with("wss_events 写入失败:") {
        return format!(
            "FATAL Error: {}\n    at main (<ROOT>/scripts/backfill-token-creates.cjs:122:26)",
            msg
        );
    }
    if msg.starts_with("查询已有 token_create 失败:") {
        let line = if platform == "flap" { 90 } else { 71 };
        return format!(
            "FATAL Error: {}\n    at backfillMissedTokenCreates (<ROOT>/src/collectors/token-create-backfill.js:258:26)\n    at async main (<ROOT>/scripts/backfill-token-creates.cjs:{}:21)",
            msg, line
        );
    }
    if msg.starts_with("回读失败:") {
        return format!(
            "FATAL Error: {}\n    at main (<ROOT>/scripts/backfill-token-creates.cjs:130:26)",
            msg
        );
    }
    format!("FATAL Error: {}", msg)
}

impl Sandbox {
    fn op_cli_run(&mut self, op: &Value) -> OpRes {
        let args: Vec<String> = op
            .get("args")
            .and_then(|a| a.as_array())
            .map(|arr| arr.iter().map(js_string_of_val).collect())
            .unwrap_or_default();
        let mut env_map = HashMap::new();
        if let Some(obj) = op.get("env").and_then(|e| e.as_object()) {
            for (k, v) in obj {
                env_map.insert(k.clone(), js_string_of_val(v));
            }
        }
        let env_pairs: Vec<(String, String)> = env_map
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let env_refs: Vec<(&str, &str)> = env_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let env = EnvConfig::from_pairs(&env_refs);
        let stdout = Rc::new(RefCell::new(Vec::<String>::new()));
        let stderr = Rc::new(RefCell::new(Vec::<String>::new()));

        let parsed = match parse_args(&args) {
            Ok(p) => p,
            Err(msg) => {
                stderr.borrow_mut().push(msg);
                return okv(json!({
                    "exitCode": enc_num(1.0),
                    "stdoutLines": Value::Array(vec![]),
                    "stderrLines": Value::Array(stderr.borrow().iter().map(|s| Value::String(s.clone())).collect()),
                    "dbWrites": Value::Array(vec![]),
                    "dbQueries": Value::Array(vec![]),
                    "chainCalls": Value::Array(vec![]),
                }));
            }
        };

        // Local DB sandbox
        let db_rc = Rc::new(RefCell::new(DbState::new()));
        let mut db_handle = DbHandle(db_rc.clone());
        if let Some(tables) = op.get("db_tables").and_then(|t| t.as_object()) {
            for (table, rows) in tables {
                if let Some(arr) = rows.as_array() {
                    db_rc.borrow_mut().seed(table, arr);
                }
            }
        }
        if let Some(selects) = op.get("db_selects").and_then(|s| s.as_array()) {
            for s in selects {
                db_rc.borrow_mut().select_canned.push(DbSelectCanned {
                    table: str_field(s, "table", ""),
                    filters: s.get("filters").cloned(),
                    in_filters: s.get("inFilters").cloned(),
                    rows: s.get("rows").cloned(),
                    error: s.get("error").cloned(),
                    times: s.get("times").and_then(|x| jnum_opt(x)).map(|x| x as i64),
                    used: 0,
                });
            }
        }
        if let Some(errs) = op.get("db_errors").and_then(|e| e.as_array()) {
            for er in errs {
                let kind = str_field(er, "kind", "");
                let table = opt_str_field(er, "table").unwrap_or_else(|| "*".to_string());
                let error = er.get("error").cloned().unwrap_or(Value::Null);
                let times = er.get("times").and_then(|x| jnum_opt(x)).map(|x| x as i64);
                match kind.as_str() {
                    "insert" => db_rc.borrow_mut().insert_rules.push(DbErrorRule {
                        table,
                        op: None,
                        error: Some(error),
                        times,
                        match_rows: None,
                        used: 0,
                    }),
                    "upsert" => db_rc.borrow_mut().upsert_rules.push(DbErrorRule {
                        table,
                        op: None,
                        error: Some(error),
                        times,
                        match_rows: None,
                        used: 0,
                    }),
                    "fail_table" => {
                        db_rc.borrow_mut().fail_tables.insert(table, error);
                    }
                    _ => {}
                }
            }
        }

        let url = resolve_ankr_http_from_env(&env)
            .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string());
        let mut rpc = CliRpc::new(&url, &env);
        if let Some(rules) = op
            .get("rpc")
            .and_then(|r| r.get("rules"))
            .and_then(|r| r.as_array())
        {
            rpc.add_rules(rules);
        }
        if let Some(gen) = op.get("generate") {
            if !gen.is_null() && !is_undef_marker(gen) {
                let rules = cli_generate_rules(gen);
                rpc.add_rules(&rules);
            }
        }

        let head = match rpc.get_block_number() {
            Ok(h) => h,
            Err(e) => {
                stderr.borrow_mut().push(format!("FATAL Error: {}", e));
                return okv(json!({
                    "exitCode": enc_num(1.0),
                    "stdoutLines": Value::Array(stdout.borrow().iter().map(|s| Value::String(s.clone())).collect()),
                    "stderrLines": Value::Array(stderr.borrow().iter().map(|s| Value::String(s.clone())).collect()),
                    "dbWrites": plain_json_normalize(&Value::Array(db_rc.borrow().writes.clone())),
                    "dbQueries": plain_json_normalize(&Value::Array(db_rc.borrow().queries.clone())),
                    "chainCalls": plain_json_normalize(&Value::Array(rpc.chain.calls.clone())),
                }));
            }
        };
        let dry_str = if parsed.dry { "true" } else { "false" };
        let platforms_str = parsed
            .platforms
            .iter()
            .map(|p| p.as_str())
            .collect::<Vec<_>>()
            .join(",");
        stdout.borrow_mut().push(format!(
            "块区间 {}→{}（当前 head={}，dry={}，platforms={}）",
            parsed.from_block, parsed.to_block, head, dry_str, platforms_str
        ));

        let mut rows: Vec<Value> = Vec::new();
        let mut order: Vec<Platform> = Vec::new();
        if parsed.platforms.contains(&Platform::Fourmeme) {
            order.push(Platform::Fourmeme);
        }
        if parsed.platforms.contains(&Platform::Flap) {
            order.push(Platform::Flap);
        }
        let mut fatal: Option<String> = None;
        for plat in order {
            let (addresses, topic0, plat_name) = match plat {
                Platform::Fourmeme => (
                    vec![FM_DEFAULT_TOKEN_MANAGER_V2.to_string()],
                    FM_TOKEN_CREATE_TOPIC0.to_string(),
                    "fourmeme",
                ),
                Platform::Flap => (
                    vec![FL_DEFAULT_PORTAL.to_string()],
                    FL_TOKEN_CREATED_TOPIC0.to_string(),
                    "flap",
                ),
            };
            let decode_spec = DecodeSpecState {
                mode: if plat == Platform::Fourmeme { "fm".into() } else { "flap".into() },
                map: None,
                message: None,
            };
            let mut decode_closure = |log: &Value, ts: f64| decode_log_impl(&decode_spec, log, ts);
            let logger = CliCaptureLogger {
                out: stdout.clone(),
                err: stderr.clone(),
                module: "backfill-token-creates".to_string(),
            };
            let mut callbacks = CliRowCallbacks {
                rows: Vec::new(),
                platform: plat_name.to_string(),
            };
            let cfg = BackfillConfig {
                enabled: true,
                max_blocks: 20000.0,
                overlap_blocks: 0.0,
                chunk_blocks: 5000.0,
                rpc_url: None,
            };
            let opts = BackfillOpts {
                platform: plat_name.to_string(),
                module_name: "backfill-token-creates".to_string(),
                addresses,
                topic0,
                decode_log: &mut decode_closure,
                callbacks: &mut callbacks,
                logger: &logger,
                config: cfg,
                rpc: Some(&mut rpc),
                db: Some(&mut db_handle),
                dry_run: false,
                range_override: Some(json!({
                    "fromBlock": parsed.from_block,
                    "toBlock": parsed.to_block,
                })),
            };
            match backfill_missed_token_creates(opts) {
                Ok(res) => {
                    let json_str = serde_json::to_string(&res).unwrap_or_else(|_| "null".into());
                    stdout.borrow_mut().push(format!("{}: {}", plat_name, json_str));
                    rows.extend(callbacks.rows);
                }
                Err(e) => {
                    fatal = Some(cli_error_stack(&e, plat_name));
                    break;
                }
            }
        }
        if let Some(f) = fatal {
            stderr.borrow_mut().push(f);
            return okv(json!({
                "exitCode": enc_num(1.0),
                "stdoutLines": Value::Array(stdout.borrow().iter().map(|s| Value::String(s.clone())).collect()),
                "stderrLines": Value::Array(stderr.borrow().iter().map(|s| Value::String(s.clone())).collect()),
                "dbWrites": plain_json_normalize(&Value::Array(db_rc.borrow().writes.clone())),
                "dbQueries": plain_json_normalize(&Value::Array(db_rc.borrow().queries.clone())),
                "chainCalls": plain_json_normalize(&Value::Array(rpc.chain.calls.clone())),
            }));
        }
        for r in &rows {
            let platform = r.get("platform").cloned().unwrap_or_else(undef);
            let bt = r.get("block_time").cloned().unwrap_or(Value::Null);
            let bt_s = match &bt {
                Value::String(s) => s.clone(),
                Value::Null => "null".to_string(),
                v => js_string_of_val(v),
            };
            let token = r.get("token_address").cloned().unwrap_or(Value::Null);
            let token_s = match &token {
                Value::String(s) => s.clone(),
                Value::Null => "null".to_string(),
                v => js_string_of_val(v),
            };
            let payload = r.get("payload");
            let sym_name = payload
                .and_then(|p| p.get("symbol"))
                .filter(|v| jtruthy(v))
                .or_else(|| payload.and_then(|p| p.get("name")).filter(|v| jtruthy(v)))
                .map(js_string_of_val)
                .unwrap_or_default();
            stdout.borrow_mut().push(format!(
                "  + {} {} {} {}",
                js_string_of_val(&platform),
                bt_s,
                token_s,
                sym_name
            ));
        }
        let exit;
        if parsed.dry {
            stdout
                .borrow_mut()
                .push(format!("[dry] 将补录 {} 条，未写库", rows.len()));
            exit = 0;
        } else if rows.is_empty() {
            stdout
                .borrow_mut()
                .push("无需补录（全部已存在）".to_string());
            exit = 0;
        } else {
            let mut write_err: Option<String> = None;
            let mut i = 0usize;
            while i < rows.len() {
                let end = std::cmp::min(i + 100, rows.len());
                let batch: Vec<Value> = rows[i..end].to_vec();
                if let Err(e) = db_rc.borrow_mut().exec(
                    "insert",
                    "wss_events",
                    None,
                    &[],
                    None,
                    None,
                    None,
                    Some(&batch),
                ) {
                    write_err = Some(format!("wss_events 写入失败: {}", e.message));
                    break;
                }
                i = end;
            }
            if let Some(e) = write_err {
                stderr.borrow_mut().push(cli_error_stack(&e, ""));
                exit = 1;
            } else {
                let addrs: Vec<Value> = rows
                    .iter()
                    .map(|r| {
                        Value::String(match r.get("token_address") {
                            Some(Value::String(s)) => s.clone(),
                            Some(Value::Null) | None => "null".to_string(),
                            Some(v) => js_string_of_val(v),
                        })
                    })
                    .collect();
                let mut back = 0usize;
                let mut read_err: Option<String> = None;
                let mut j = 0usize;
                while j < addrs.len() {
                    let end = std::cmp::min(j + 50, addrs.len());
                    let batch = addrs[j..end].to_vec();
                    let q = SelectQuery::new("wss_events", &["token_address"])
                        .eq("kind", Value::String("token_create".to_string()))
                        .r#in("token_address", batch);
                    match db_rc.borrow_mut().exec(
                        "select",
                        &q.table,
                        Some(&q.columns.clone()),
                        &q.filters.clone(),
                        q.order.clone().as_ref(),
                        q.limit,
                        None,
                        None,
                    ) {
                        Ok(data) => back += data.len(),
                        Err(e) => {
                            read_err = Some(format!("回读失败: {}", e.message));
                            break;
                        }
                    }
                    j = end;
                }
                if let Some(e) = read_err {
                    stderr.borrow_mut().push(cli_error_stack(&e, ""));
                    exit = 1;
                } else {
                    stdout.borrow_mut().push(format!(
                        "WROTE {} 条；回读 token_address 命中 {} 行",
                        rows.len(),
                        back
                    ));
                    exit = 0;
                }
            }
        }
        okv(json!({
            "exitCode": enc_num(exit as f64),
            "stdoutLines": Value::Array(stdout.borrow().iter().map(|s| Value::String(s.clone())).collect()),
            "stderrLines": Value::Array(stderr.borrow().iter().map(|s| Value::String(s.clone())).collect()),
            "dbWrites": plain_json_normalize(&Value::Array(db_rc.borrow().writes.clone())),
            "dbQueries": plain_json_normalize(&Value::Array(db_rc.borrow().queries.clone())),
            "chainCalls": plain_json_normalize(&Value::Array(rpc.chain.calls.clone())),
        }))
    }
}

// ── Fixture discovery & replay ──────────────────────────────────────────

fn m4_fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/collector")
}

fn collect_m4_fixture_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let rd = match fs::read_dir(dir) {
        Ok(r) => r,
        Err(_) => return,
    };
    let mut entries: Vec<PathBuf> = rd.filter_map(|e| e.ok().map(|x| x.path())).collect();
    entries.sort();
    for p in entries {
        let name = p.file_name().and_then(|n| n.to_str()).unwrap_or("");
        if p.is_dir() {
            let lower = name.to_lowercase();
            if lower.starts_with("external") {
                continue;
            }
            collect_m4_fixture_files(&p, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("json") {
            if name == "index.json" {
                continue;
            }
            let lower = p.to_string_lossy().to_lowercase();
            if lower.contains("/external") || lower.contains("external-market") {
                continue;
            }
            out.push(p);
        }
    }
}

fn is_m4_fixture(fixture: &Value) -> bool {
    fixture
        .get("fixtures")
        .map(|f| f.is_array())
        .unwrap_or(false)
}

struct ReplayResult {
    fixture_id: String,
    total_ops: usize,
    bad: usize,
    diffs: Vec<String>,
}

fn bigint_eq_str(a: &str, b: &str) -> bool {
    let norm = |s: &str| -> String {
        let t = s.trim_start_matches('-').trim_start_matches('0');
        let sign = if s.starts_with('-') { "-" } else { "" };
        if t.is_empty() { "0".to_string() } else { format!("{}{}", sign, t) }
    };
    norm(a) == norm(b)
}

/// Compare encoded values with fixture tolerance (abs/rel <= 1e-9 for numbers;
/// markers compared structurally; object key sets must match exactly).
fn compare_encoded(expected: &Value, actual: &Value, path: &str, out: &mut Vec<String>) {
    match (expected, actual) {
        (Value::Null, Value::Null) => {}
        (Value::Bool(a), Value::Bool(b)) if a == b => {}
        (Value::String(a), Value::String(b)) if a == b => {}
        (Value::Number(a), Value::Number(b)) => {
            let (x, y) = (a.as_f64().unwrap_or(f64::NAN), b.as_f64().unwrap_or(f64::NAN));
            let diff = (x - y).abs();
            let close = diff <= 1e-9 || diff <= 1e-9 * x.abs().max(y.abs()).max(1.0);
            if !close {
                out.push(format!("{}: number expected {} got {}", path, a, b));
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                out.push(format!("{}: array len expected {} got {}", path, a.len(), b.len()));
                return;
            }
            for (i, (x, y)) in a.iter().zip(b.iter()).enumerate() {
                compare_encoded(x, y, &format!("{}[{}]", path, i), out);
                if out.len() >= 8 {
                    return;
                }
            }
        }
        (Value::Object(mx), Value::Object(my)) => {
            // Special marker pairs.
            if mx.len() == 1 && my.len() == 1 {
                let kx = mx.keys().next().unwrap();
                let ky = my.keys().next().unwrap();
                if kx == ky && kx == "$jsThrow" {
                    let ex = &mx[kx];
                    let ey = &my[ky];
                    let nx = ex.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let ny = ey.get("name").and_then(|v| v.as_str()).unwrap_or("");
                    let msgx = ex.get("message").and_then(|v| v.as_str()).unwrap_or("");
                    let msgy = ey.get("message").and_then(|v| v.as_str()).unwrap_or("");
                    if nx != ny || msgx != msgy {
                        out.push(format!(
                            "{}: throw expected {}:{} got {}:{}",
                            path, nx, msgx, ny, msgy
                        ));
                    }
                    return;
                }
                if kx == ky && kx == "$jsBigInt" {
                    let sx = mx[kx].as_str().unwrap_or("");
                    let sy = my[ky].as_str().unwrap_or("");
                    if !bigint_eq_str(sx, sy) {
                        out.push(format!("{}: bigint expected {} got {}", path, sx, sy));
                    }
                    return;
                }
            }
            let kx: HashSet<&String> = mx.keys().collect();
            let ky: HashSet<&String> = my.keys().collect();
            // Fixture files recorded at slightly different harness revisions:
            // newer optional snapshot/db fields (wsInstances / write opts) may be
            // absent in older expected values; ignore only extras in that set.
            let extra_ok: HashSet<&str> = ["wsInstances", "opts"].into_iter().collect();
            let mut only_e: Vec<&String> = kx.difference(&ky).cloned().collect();
            let mut only_a: Vec<&String> = ky
                .difference(&kx)
                .filter(|k| !extra_ok.contains(k.as_str()))
                .cloned()
                .collect();
            if !only_e.is_empty() || !only_a.is_empty() {
                only_e.sort();
                only_a.sort();
                out.push(format!(
                    "{}: keys differ only_expected={:?} only_actual={:?}",
                    path, only_e, only_a
                ));
                return;
            }
            let mut keys: Vec<&String> = mx.keys().collect();
            keys.sort();
            for k in keys {
                compare_encoded(&mx[k], &my[k], &format!("{}.{}", path, k), out);
                if out.len() >= 8 {
                    return;
                }
            }
        }
        _ => out.push(format!(
            "{}: expected {} got {}",
            path,
            canonical_string(expected),
            canonical_string(actual)
        )),
    }
}

fn run_m4_scenario(fx: &Value, js_only: &HashSet<String>) -> ReplayResult {
    let fixture_id = fx
        .get("id")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| "<unnamed>".to_string());
    let start_ms = fx
        .get("clock")
        .and_then(|c| c.get("startMs"))
        .and_then(|v| jnum_opt(v))
        .unwrap_or(DEFAULT_START_MS);
    let ops = fx
        .get("ops")
        .and_then(|o| o.as_array())
        .cloned()
        .unwrap_or_default();
    let expect_enc = fx
        .get("expect")
        .and_then(|e| e.as_object())
        .cloned()
        .unwrap_or_default();
    let mut sb = Sandbox::new(start_ms);
    let mut bad = 0usize;
    let mut diffs: Vec<String> = Vec::new();
    for (i, op) in ops.iter().enumerate() {
        if let Some(t) = op.get("t_ms") {
            if !t.is_null() && !is_undef_marker(t) {
                let target = start_ms + jnum(t, 0.0);
                if target > sb.now() {
                    sb.advance_to(target);
                }
            }
        }
        let got = if op.get("jsOnly") == Some(&Value::Bool(true)) {
            // JS-only op: run nothing; expectations for it are listed jsOnly.
            OpOutcome::Value(undef())
        } else {
            sb.run_op(op)
        };
        sb.settle_async();
        sb.route_resolved();
        let expect_id = match op.get("expectId") {
            Some(Value::String(s)) => Some(s.clone()),
            Some(v) if !v.is_null() && !is_undef_marker(v) => Some(js_string_of_val(v)),
            _ => None,
        };
        if let Some(id) = expect_id {
            if op.get("jsOnly") == Some(&Value::Bool(true)) || js_only.contains(&id) {
                continue;
            }
            if !expect_enc.contains_key(&id) {
                bad += 1;
                diffs.push(format!(
                    "op#{} {}: missing-expected {}",
                    i,
                    str_field(op, "op", ""),
                    id
                ));
                continue;
            }
            let got_enc = got.encode();
            let mut local: Vec<String> = Vec::new();
            compare_encoded(&expect_enc[&id], &got_enc, &id, &mut local);
            if !local.is_empty() {
                bad += 1;
                if diffs.len() < 10 {
                    diffs.push(format!(
                        "op#{} {} expectId={}\n  {}",
                        i,
                        str_field(op, "op", ""),
                        id,
                        local.join("\n  ")
                    ));
                }
            }
        }
    }
    ReplayResult {
        fixture_id,
        total_ops: ops.len(),
        bad,
        diffs,
    }
}

#[test]
fn m4_collector_fixture_replay() {
    let dir = m4_fixtures_dir();
    let mut files: Vec<PathBuf> = Vec::new();
    collect_m4_fixture_files(&dir, &mut files);
    let mut failures: Vec<String> = Vec::new();
    let mut ran = 0usize;
    let mut bad_scenarios = 0usize;
    for f in files {
        let txt = match fs::read_to_string(&f) {
            Ok(t) => t,
            Err(_) => continue,
        };
        let doc: Value = match serde_json::from_str(&txt) {
            Ok(v) => v,
            Err(_) => continue,
        };
        if !is_m4_fixture(&doc) {
            continue;
        }
        let js_only: HashSet<String> = doc
            .get("jsOnlyExpectIds")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        let scenarios = doc
            .get("fixtures")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let file_name = f
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("?")
            .to_string();
        for sc in scenarios {
            ran += 1;
            let res = run_m4_scenario(&sc, &js_only);
            if res.bad > 0 {
                bad_scenarios += 1;
                if failures.len() < 200 {
                    failures.push(format!(
                        "{} / {} (ops={} bad={}):\n{}",
                        file_name,
                        res.fixture_id,
                        res.total_ops,
                        res.bad,
                        res.diffs.join("\n")
                    ));
                }
            }
        }
    }
    if failures.len() < bad_scenarios {
        failures.push(format!(
            "… and {} more failing scenarios",
            bad_scenarios - failures.len()
        ));
    }
    if !failures.is_empty() {
        panic!(
            "m4 collector fixture parity failures ({} scenarios ran, {} bad):\n{}",
            ran,
            bad_scenarios,
            failures.join("\n----\n")
        );
    }
    eprintln!("m4 collector fixtures: {} scenarios OK", ran);
}

// ── Harness self-tests (no fixture files needed) ────────────────────────

#[test]
fn m4_harness_smoke_collector_and_snapshot() {
    let mut sb = Sandbox::new(DEFAULT_START_MS);
    // new collector with env endpoint
    let new_op = json!({
        "op": "new_collector",
        "platform": "fourmeme",
        "ws_config": {
            "contracts": {"tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b"},
            "endpointFrom": "env",
            "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1000}
        },
        "callbacks": ["onTokenCreate", "onTick", "onBackfillTokenCreate"],
        "hooks": true
    });
    sb.shared
        .env
        .borrow_mut()
        .insert("ANKR_WS_URL".into(), "wss://rpc.ankr.com/bsc/ws/012345678901234567890123456789".into());
    let out = sb.run_op(&new_op);
    match out {
        OpOutcome::Value(v) => {
            assert_eq!(v.get("index").and_then(|x| jnum_opt(x)), Some(0.0));
            assert_eq!(v.get("platform").and_then(|x| x.as_str()), Some("fourmeme"));
        }
        other => panic!("new_collector failed: {:?}", other),
    }
    let out = sb.run_op(&json!({"op": "start"}));
    assert!(matches!(out, OpOutcome::Value(Value::Null)), "start={:?}", out);
    let out = sb.run_op(&json!({"op": "ws_open"}));
    assert!(matches!(out, OpOutcome::Value(Value::Null)), "ws_open={:?}", out);
    // subscribe frames were sent (id1 newHeads, id2 logs)
    let sent = sb.collectors[0].ws_state.sent_strings.borrow().clone();
    assert_eq!(sent.len(), 2);
    let f1: Value = serde_json::from_str(&sent[0]).unwrap();
    assert_eq!(f1.get("id").and_then(|x| jnum_opt(x)), Some(1.0));
    let f2: Value = serde_json::from_str(&sent[1]).unwrap();
    assert_eq!(f2.get("id").and_then(|x| jnum_opt(x)), Some(2.0));
    // snapshot shape
    let snap = sb.snapshot(&json!({}));
    assert!(snap.get("stats").is_some());
    assert_eq!(snap.get("clock").and_then(|x| jnum_opt(x)), Some(DEFAULT_START_MS));
    assert_eq!(
        snap.get("collectors").and_then(|c| c.as_array()).map(|a| a.len()),
        Some(1)
    );
    // router extraction smoke
    let ext = sb.run_op(&json!({
        "op": "call",
        "target": "RE.extractRouterEventUsers",
        "args": [{
            "address": GMGN_ROUTER_ADDRESS,
            "topics": [
                ROUTER_SWAP_TOPIC0,
                "0x00000000000000000000000000000000000000000000000000000000000000aa",
                "0x00000000000000000000000000000000000000000000000000000000000000bb"
            ],
            "data": "0x",
            "transactionHash": "0xabc"
        }]
    }));
    match ext {
        OpOutcome::Value(v) => {
            assert_eq!(v.get("txHash").and_then(|x| x.as_str()), Some("0xabc"));
            let users = v.get("users").and_then(|x| x.as_array()).unwrap();
            assert_eq!(users.len(), 2);
        }
        other => panic!("extract failed: {:?}", other),
    }
}

impl Sandbox {
    fn op_resolver_submit_collector(&mut self, op: &Value) -> OpRes {
        let rc = match &self.resolver {
            Some(r) => r.clone(),
            None => return Err(throw("resolver_submit_collector: 无 resolver")),
        };
        let idx = self.current_collector_idx(op.get("target"))?;
        let tick_row_v = op.get("tickRow").cloned().unwrap_or(Value::Null);
        let trader = opt_str_field(op, "trader").unwrap_or_default();
        let tx_hash = opt_str_field(op, "txHash").unwrap_or_default();
        let platform = self.collectors[idx].platform_name.clone();
        let row = tick_row_from_value(&tick_row_v, &platform, self.now());
        self.harness_submit_seq += 1;
        let seq = self.harness_submit_seq;
        let entry_id = (HARNESS_COLLECTOR_NS << 32) | seq;
        self.harness_collector_submit
            .insert(entry_id, (idx, tick_row_v));
        rc.borrow_mut().submit(entry_id, row, &trader, &tx_hash);
        self.route_resolved();
        self.flush_microtasks(2);
        self.route_resolved();
        ok_null()
    }

    fn op_pending_fill(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let platform = self.collectors[idx].platform.clone();
        let topic0 = opt_str_field(op, "topic0").unwrap_or_else(|| {
            if platform == Platform::Flap {
                FL_TOKEN_CREATED_TOPIC0.to_string()
            } else {
                FM_TOKEN_CREATE_TOPIC0.to_string()
            }
        });
        let count = num_field(op, "count", 0.0) as i64;
        let base = num_field(op, "block_base", 900000.0) as i64;
        let li_base = num_field(op, "log_index_base", 0.0) as i64;
        let tx_base = num_field(op, "tx_base", 0x777000 as f64) as i64;
        let data = op
            .get("data")
            .filter(|v| !is_undef_marker(v))
            .cloned()
            .unwrap_or_else(|| Value::String("0x".to_string()));
        for i in 0..count {
            let bn = base + i;
            let li = li_base + i;
            let tx = format!("0x{:0>64}", format!("{:x}", tx_base + i));
            let log_entry = json!({
                "topics": [topic0],
                "data": data,
                "blockNumber": format!("0x{:x}", bn),
                "logIndex": format!("0x{:x}", li),
                "transactionHash": tx,
            });
            let res_rc = self.resolver.clone();
            let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
            let _ = self.collectors[idx]
                .collector
                .handle_log_public(&log_entry, rg.as_deref_mut());
            drop(rg);
        }
        self.flush_microtasks(2);
        okv(json!({
            "pendingLogs": enc_num(self.collectors[idx].collector.pending_logs_len() as f64),
        }))
    }

    fn op_head_bulk(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let count = num_field(op, "count", 0.0) as i64;
        let start_block = num_field(op, "start_block", 1.0) as i64;
        let start_ts = num_field(op, "start_ts", 1700000000.0) as i64;
        for i in 0..count {
            let bn = start_block + i;
            let ts = start_ts + i;
            let head = json!({
                "number": format!("0x{:x}", bn),
                "timestamp": format!("0x{:x}", ts),
            });
            let res_rc = self.resolver.clone();
            let mut rg = res_rc.as_ref().map(|rc| rc.borrow_mut());
            let _ = self.collectors[idx]
                .collector
                .handle_head_public(&head, rg.as_deref_mut());
            drop(rg);
        }
        self.flush_microtasks(2);
        let stats = self.collectors[idx].collector.get_stats();
        okv(json!({
            "blockTimeCacheSize": enc_num(self.collectors[idx].collector.block_times_len() as f64),
            "headsReceived": stats.get("headsReceived").cloned().unwrap_or(Value::Null),
        }))
    }

    fn op_dedupe_fill(&mut self, op: &Value) -> OpRes {
        let idx = self.current_collector_idx(op.get("target"))?;
        let count = num_field(op, "count", 0.0) as i64;
        let prefix = opt_str_field(op, "prefix").unwrap_or_else(|| "0xseed-".to_string());
        let c = &mut self.collectors[idx].collector;
        c.processed_tick_keys_clear_public();
        for i in 0..count {
            c.processed_tick_key_insert_public(&format!("{}{}", prefix, i));
        }
        okv(json!({
            "size": enc_num(c.processed_tick_keys_len_public() as f64),
        }))
    }

    fn op_writer_flush_with_late_enqueue(&mut self, op: &Value) -> OpRes {
        let w = match &self.writer {
            Some(w) => w.clone(),
            None => return Err(throw("writer_flush_with_late_enqueue: 无 writer")),
        };
        let now = self.now();
        let mut db = DbHandle(self.shared.db.clone());
        let logger = self.writer_logger.clone();
        self.writer_queue_raw = None;
        {
            let mut wr = w.borrow_mut();
            wr.flush(&mut db, now, &logger);
            let kind = opt_str_field(op, "kind").unwrap_or_else(|| "token_create".to_string());
            let platform = opt_str_field(op, "platform").unwrap_or_else(|| "fourmeme".to_string());
            let info = op
                .get("info")
                .cloned()
                .unwrap_or_else(|| json!({"token": "0xlate"}));
            wr.enqueue(&kind, &platform, &info, Some(&mut db), now, &logger);
        }
        self.flush_microtasks(6);
        ok_null()
    }
}

// ── cross-crate fa_two_phase (M1-T4b shared fixture) ─────────────────────

const FA_TWO_PHASE_A_KEYS: [&str; 47] = [
    "actTrades", "actTraders", "actBuyers", "actSellers", "actNewTraders", "actTradesPerSec", "actTradesPerSec30s",
    "splitBuyWallets90", "anchor15sMaxBuyBnb", "buyCount60s", "crowdWallets30s", "tradesRouterPct", "gmgnRouterBuySharePct",
    "max5sRisePct", "max10sDropPct", "chg3Pct", "chg5Pct", "chg10Pct", "chg30Pct", "chg60Pct", "chg300Pct",
    "priceMa60SlopePct", "reboundFromLow5sPct", "crashSpeedPctPerSec", "risePct5m", "riseVel5m",
    "maxBlockDropPct", "maxBlockRisePct", "recentMaxBlockRisePct", "recentBlockDropPct", "quietSpanMs",
    "quietSurgeBuyBnb", "quietSurgeSellBnb", "quietSurgeSec", "burstStallMs", "burstWaveBuyBnb", "burstWaveBuyN",
    "burstWaveSec", "burstWaveSellBnb", "quietExitVsLaunchPct", "idleSecSinceLastSubstantialTick", "idleSecSinceLastTick",
    "maxTickGapAfter20TradesSec", "maxTickGapSec", "prevTickGapBlocks", "prevTickGapSec", "secSinceLastLongTickGap",
];
const FA_TWO_PHASE_B_KEYS: [&str; 22] = [
    "actBuyBnb", "actSellBnb", "actNetBnb", "actTotalBnb", "actTotalBnb15s", "actTotalBnb300s", "actTotalBnb30s",
    "actTotalBnb60Ex15", "actTotalBnb60Ex15Buy", "actTotalBnb60s", "actTotalBnb90Ex60", "actTotalBnb90Ex60Buy", "actTotalBnb90s",
    "actAvgTradeBnb", "actTradersPerBnb", "actNewTradersRatio", "tailBuyBnb4s", "tailBuyBnb6s",
    "splitBuyBnb90", "splitBuySharePct90", "tinyBuySharePct60s", "blkNetBuyRatioPct",
];
const FA_TWO_PHASE_C_KEYS: [&str; 13] = [
    "tradesNetBuyRatioLongWin", "tradesNetBuyRatioShortWin", "tradesNetBuyShortWinBnb",
    "quietExitBigBuyers", "quietExitEndWithSell", "quietExitLatchHoldPct", "quietExitOthersBuyBnb", "quietExitTailBuyBnbEx",
    "anchorTickIsBuy", "buyTickBnb", "tradedBlkWin30s", "tradedBlkWin60s", "priceBackToAlmostLaunch",
];

struct SilentFaLogger;
impl richer_fa::FaLogger for SilentFaLogger {
    fn warn(&self, _message: &str) {}
}

impl Sandbox {
    fn op_fa_two_phase(&mut self, op: &Value) -> OpRes {
        let token = opt_str_field(op, "token").unwrap_or_else(|| "0xdefd".to_string());
        let ticks: Vec<Value> = op
            .get("ticks")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let register_info = op
            .get("registerInfo")
            .cloned()
            .unwrap_or_else(|| {
                json!({"createdAtMs": 1_700_000_000_000.0_f64, "totalSupply": 1_000_000_000.0_f64,
                       "platform": "fourmeme", "symbol": "M4"})
            });
        let config = op.get("config").cloned().unwrap_or_else(|| {
            json!({"fourmemeWs": {"maxTrackedTokens": 300, "factorParams": {}},
                   "maintainClassifierTracks": true,
                   "ignoreLaunchPriceBnb": false,
                   "flapP0CachePath": null})
        });
        let event_keys: Vec<String> = match op.get("projectionKeys").and_then(|v| v.as_array()) {
            Some(a) => a.iter().map(js_string_of_val).collect(),
            None => FA_TWO_PHASE_A_KEYS
                .iter()
                .chain(FA_TWO_PHASE_B_KEYS.iter())
                .chain(FA_TWO_PHASE_C_KEYS.iter())
                .map(|s| s.to_string())
                .collect(),
        };
        let projection_keys: Vec<String> = match op.get("projectionKeys").and_then(|v| v.as_array()) {
            Some(a) => a.iter().map(js_string_of_val).collect(),
            None => FA_TWO_PHASE_A_KEYS
                .iter()
                .chain(FA_TWO_PHASE_B_KEYS.iter())
                .chain(FA_TWO_PHASE_C_KEYS.iter())
                .map(|s| s.to_string())
                .collect(),
        };
        let fa_config = richer_fa::FaConfig::from_json(&config);
        let make_fa = || {
            let shared = Arc::new(Mutex::new(richer_fa::SharedFaState::default()));
            richer_fa::FactorAggregator::with_logger(
                fa_config.clone(),
                shared,
                Some(Box::new(SilentFaLogger)),
            )
        };
        let drain_events = |fa: &mut richer_fa::FactorAggregator| -> Vec<Value> {
            let mut out = Vec::new();
            for ev in fa.drain_events() {
                let mut pf = Map::new();
                for k in &event_keys {
                    if let Some(fv) = ev.factors.get(k) {
                        pf.insert(k.clone(), fv.to_json());
                    }
                }
                let mut tick_obj = ev.tick.to_json();
                if let Some(o) = tick_obj.as_object_mut() {
                    o.remove("price_usd");
                }
                out.push(json!({
                    "tokenAddress": ev.token_address,
                    "tick": tick_obj,
                    "factors": Value::Object(pf),
                    "factorKeyCount": ev.factors.len(),
                }));
            }
            out
        };
        let run_arm = |mode: &str| -> Result<(Value, Vec<Value>), (String, String)> {
            let mut fa = make_fa();
            let info = richer_fa::TokenInfo::from_json(Some(&register_info));
            fa.register_token(&token, &info, self.now());
            let parsed: Vec<richer_fa::FaTick> =
                ticks.iter().map(richer_fa::FaTick::from_json).collect();
            let mut events: Vec<Value> = Vec::new();
            let opts_defer = richer_fa::ProcessOptions {
                emit_factors: false,
                defer_wallet: true,
            };
            let opts_default = richer_fa::ProcessOptions::js_default();
            let mut run_process = |fa: &mut richer_fa::FactorAggregator, t: &richer_fa::FaTick, opts| -> Result<(), (String, String)> {
                fa.process_tick(t, opts).map(|_| ()).map_err(|e| {
                    ("Error".to_string(), e.message().to_string())
                })
            };
            match mode {
                "direct" => {
                    for t in &parsed {
                        run_process(&mut fa, t, opts_default)?;
                        events.extend(drain_events(&mut fa));
                    }
                }
                "deferSame" => {
                    for t in &parsed {
                        run_process(&mut fa, t, opts_defer)?;
                    }
                    for t in &parsed {
                        fa.apply_wallet_tick(t, opts_default).map_err(|e| {
                            ("Error".to_string(), e.message().to_string())
                        })?;
                        events.extend(drain_events(&mut fa));
                    }
                }
                "deferReverse" => {
                    for t in &parsed {
                        run_process(&mut fa, t, opts_defer)?;
                    }
                    for t in parsed.iter().rev() {
                        fa.apply_wallet_tick(t, opts_default).map_err(|e| {
                            ("Error".to_string(), e.message().to_string())
                        })?;
                        events.extend(drain_events(&mut fa));
                    }
                }
                _ => {
                    for t in &parsed {
                        run_process(&mut fa, t, opts_defer)?;
                        fa.apply_wallet_tick(t, opts_default).map_err(|e| {
                            ("Error".to_string(), e.message().to_string())
                        })?;
                        events.extend(drain_events(&mut fa));
                    }
                }
            }
            let last_ts = parsed.last().and_then(|t| t.timestamp).unwrap_or(1_700_000_000_000.0);
            let final_after = op
                .get("finalAfterMs")
                .and_then(|v| jnum_opt(v))
                .unwrap_or(20000.0);
            let final_now = op
                .get("finalNow")
                .and_then(|v| jnum_opt(v))
                .unwrap_or(last_ts + final_after);
            let built = fa.build_factor_map(&token, final_now);
            let mut factors_map = Map::new();
            if let Some(fmap) = &built {
                for k in &projection_keys {
                    if let Some(fv) = fmap.get(k) {
                        factors_map.insert(k.clone(), fv.to_json());
                    }
                }
            }
            Ok((
                json!({
                    "factors": Value::Object(factors_map),
                    "events": Value::Array(events),
                }),
                Vec::new(),
            ))
        };
        let direct = match run_arm("direct") {
            Ok((v, _)) => v,
            Err((n, m)) => return Err((n, m)),
        };
        let defer_same = match run_arm("deferSame") {
            Ok((v, _)) => v,
            Err((n, m)) => return Err((n, m)),
        };
        let defer_reverse = match run_arm("deferReverse") {
            Ok((v, _)) => v,
            Err((n, m)) => return Err((n, m)),
        };
        let alternate = match run_arm("alternate") {
            Ok((v, _)) => v,
            Err((n, m)) => return Err((n, m)),
        };
        let diff_list = |x: &Value, y: &Value| -> Value {
            let empty = Map::new();
            let xm = x.get("factors").and_then(|v| v.as_object()).unwrap_or(&empty);
            let ym = y.get("factors").and_then(|v| v.as_object()).unwrap_or(&empty);
            let mut out = Vec::new();
            for (k, xv) in xm {
                if !deep_eq(xv, ym.get(k).unwrap_or(&Value::Null)) {
                    out.push(Value::String(k.clone()));
                }
            }
            Value::Array(out)
        };
        let count_events = |v: &Value| -> Value {
            Value::from(v.get("events").and_then(|e| e.as_array()).map(|a| a.len()).unwrap_or(0) as i64)
        };
        let events_counts = json!({
            "direct": count_events(&direct),
            "deferSame": count_events(&defer_same),
            "deferReverse": count_events(&defer_reverse),
            "alternate": count_events(&alternate),
        });
        let classification = json!({
            "a": FA_TWO_PHASE_A_KEYS.to_vec(),
            "b": FA_TWO_PHASE_B_KEYS.to_vec(),
            "c": FA_TWO_PHASE_C_KEYS.to_vec(),
        });
        let path_dependent: Vec<Value> =
            FA_TWO_PHASE_C_KEYS.iter().map(|s| Value::String(s.to_string())).collect();
        okv(json!({
            "arms": {
                "direct": direct,
                "deferSame": defer_same,
                "deferReverse": defer_reverse,
                "alternate": alternate,
            },
            "classification": classification,
            "pathDependent": Value::Array(path_dependent),
            "diffs": {
                "direct_vs_deferSame": diff_list(&direct, &defer_same),
                "direct_vs_deferReverse": diff_list(&direct, &defer_reverse),
                "deferSame_vs_deferReverse": diff_list(&defer_same, &defer_reverse),
                "direct_vs_alternate": diff_list(&direct, &alternate),
            },
            "eventsCounts": events_counts,
        }))
    }
}
