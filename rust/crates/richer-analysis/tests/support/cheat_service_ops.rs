//! Service / FA-projection op handlers for `cheat_fixtures_parity.rs`.
#![allow(dead_code)]

use std::cell::RefCell;
use std::rc::Rc;

use richer_analysis::cheat_grade::{
    cheat_level_scores_map, grade_observation, levels_from_observation, score_level,
};
use richer_analysis::cheat_result_mapper::{
    build_observation, anchor_pct, anchor_num,
};
use richer_analysis::cheat_service::af_compat::act_front_route;
use richer_analysis::cheat_service::exemptions::*;
use richer_analysis::cheat_service::fa_projection::*;
use richer_analysis::cheat_service::pull::*;
use richer_analysis::cheat_service::types::*;
use richer_analysis::cheat_service::{
    cheat_burst_for_bp, cheat_gate_factor_evaluate, act_front_gate_evaluate, judge_cheat_factor_default,
    ActFrontGateService, CheatCheckService, CheatFactorGateService, EngineHookSink,
};
use richer_analysis::cheat_snapshot::try_build_snapshot_from_rows;
use richer_analysis::engine_contract::JsThrowError;
use richer_analysis::jsutil::{decode_fixture, jnum, jundef, jval, prop, to_num};
use richer_analysis::jstime::date_parse_ms;
use richer_core::launch_price::FOURMEME_LAUNCH_PRICE_BNB;
use richer_strategy::JsVal;
use serde_json::{json, Value};

const FROZEN_NOW_MS: f64 = 1760000000000.0;
const DEFAULT_TOKEN: &str = "0xround";

fn dec(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Undefined)
}

fn opt_key(input: &Value, key: &str) -> JsVal {
    match input.get(key) {
        Some(v) => dec(v),
        None => JsVal::Undefined,
    }
}

fn throw_val(e: &JsThrowError) -> Value {
    json!({"$jsThrow": {"name": e.name, "message": e.message}})
}

/// JSON round-trip clone (`JSON.parse(JSON.stringify(v))`) used by harness helpers.
pub fn clone_plain_json(v: &JsVal) -> JsVal {
    match v {
        JsVal::Undefined => JsVal::Undefined,
        JsVal::Null => JsVal::Null,
        JsVal::Bool(b) => JsVal::Bool(*b),
        JsVal::String(s) => JsVal::String(s.clone()),
        JsVal::Number(n) => {
            if !n.is_finite() {
                JsVal::Null
            } else if *n == 0.0 {
                JsVal::Number(0.0)
            } else {
                JsVal::Number(*n)
            }
        }
        JsVal::Array(a) => JsVal::array(a.iter().map(clone_plain_json).collect()),
        JsVal::Object(entries) => {
            let mut out: Vec<(String, JsVal)> = Vec::new();
            for (k, val) in entries.iter() {
                if matches!(val, JsVal::Undefined) {
                    continue;
                }
                out.push((k.clone(), clone_plain_json(val)));
            }
            JsVal::object_from(out)
        }
    }
}

fn js_to_string(v: &JsVal) -> String {
    v.js_to_string()
}

fn get_string(obj: &Value, key: &str) -> Option<String> {
    obj.get(key).and_then(|v| v.as_str()).map(|s| s.to_string())
}

// ───────────────────────── mock seams ─────────────────────────

#[derive(Clone, Default)]
struct Waits(Rc<RefCell<Vec<f64>>>);
impl SleepSink for Waits {
    fn sleep_ms(&mut self, ms: f64) {
        self.0.borrow_mut().push(ms);
    }
}

#[derive(Clone, Default)]
struct Logs(Rc<RefCell<Vec<(String, String)>>>);
impl Logs {
    fn push(&self, level: &str, msg: &str) {
        self.0.borrow_mut().push((level.to_string(), msg.to_string()));
    }
    fn to_values(&self) -> Vec<Value> {
        self.0
            .borrow()
            .iter()
            .map(|(l, m)| json!({"level": l, "msg": m}))
            .collect()
    }
    fn warnings(&self) -> Vec<Value> {
        self.0
            .borrow()
            .iter()
            .filter(|(l, _)| l == "warn")
            .map(|(l, m)| json!({"level": l, "msg": m}))
            .collect()
    }
}

#[derive(Clone)]
struct PullArgs(Rc<RefCell<Vec<(String, Option<f64>)>>>);
impl PullArgs {
    fn to_values(&self) -> Vec<Value> {
        self.0
            .borrow()
            .iter()
            .map(|(t, a)| {
                json!([t, match a {
                    Some(v) => jnum(*v),
                    None => Value::Null,
                }])
            })
            .collect()
    }
}

#[derive(Clone)]
enum PullMode {
    Hit(JsVal),
    Miss,
}

struct MockPull {
    mode: PullMode,
    args: PullArgs,
}
impl PullTicksSource for MockPull {
    fn pull_ticks(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        self.args.0.borrow_mut().push((token.to_string(), anchor_ms));
        Ok(match &self.mode {
            PullMode::Hit(mem) => clone_plain_json(mem),
            PullMode::Miss => JsVal::object_pairs([
                ("rows", JsVal::array(Vec::new())),
                ("anchorTickCount", JsVal::Number(0.0)),
                ("capped", JsVal::Bool(false)),
            ]),
        })
    }
}

struct MockWait {
    hit: bool,
}
impl WaitIdleSource for MockWait {
    fn wait_idle(&mut self, _token: &str) -> bool {
        self.hit
    }
}

#[derive(Clone, Default)]
struct MockDbState {
    rows: Vec<JsVal>,
    events: Vec<JsVal>,
    error_tail: Option<String>,
    error_head: Option<String>,
    error_events: Option<String>,
    insert_error: Option<String>,
    queries: Vec<Value>,
    inserts: Vec<JsVal>,
}

#[derive(Clone)]
struct SharedDb(Rc<RefCell<MockDbState>>);

impl SharedDb {
    fn new(spec: &Value) -> Self {
        let mut st = MockDbState::default();
        if let Some(rows) = spec.get("rows").and_then(|v| v.as_array()) {
            st.rows = rows.iter().map(dec).collect();
        }
        if let Some(events) = spec.get("events").and_then(|v| v.as_array()) {
            st.events = events.iter().map(dec).collect();
        }
        st.error_tail = get_string(spec, "errorTail");
        st.error_head = get_string(spec, "errorHead");
        st.error_events = get_string(spec, "errorEvents");
        st.insert_error = get_string(spec, "insertError");
        SharedDb(Rc::new(RefCell::new(st)))
    }

    fn query_ticks(&mut self, token: &str, anchor_iso: Option<&str>, limit: f64, asc: bool) -> Result<Vec<JsVal>, String> {
        let st = &mut *self.0.borrow_mut();
        let mut ops: Vec<Value> = vec![
            json!(["select", TICK_SELECT_COLUMNS]),
            json!(["eq", "token_address", token]),
        ];
        if let Some(iso) = anchor_iso {
            ops.push(json!(["lte", "block_time", iso]));
        }
        ops.push(json!(["order", "block_number", {"ascending": asc}]));
        ops.push(json!(["order", "log_index", {"ascending": asc}]));
        ops.push(json!(["limit", jnum(limit)]));
        st.queries.push(json!({"table": "wss_price_ticks", "ops": ops}));
        if asc {
            if let Some(e) = &st.error_head {
                return Err(e.clone());
            }
        } else if let Some(e) = &st.error_tail {
            return Err(e.clone());
        }
        let anchor_ts: Option<f64> = anchor_iso.map(date_parse_ms);
        let mut visible: Vec<JsVal> = Vec::new();
        for r in st.rows.iter() {
            // token filter: !hasOwnProperty(token_address) || r.token_address === token
            let keep_token = match r {
                JsVal::Object(es) => match es.iter().find(|(k, _)| k == "token_address") {
                    None => true,
                    Some((_, v)) => matches!(v, JsVal::String(s) if s == token),
                },
                _ => true,
            };
            if !keep_token {
                continue;
            }
            if let Some(ts) = anchor_ts {
                let bt = prop(r, "block_time");
                let bt_ms = match &bt {
                    JsVal::String(s) => date_parse_ms(s),
                    JsVal::Number(n) => *n,
                    _ => f64::NAN,
                };
                if !(bt_ms <= ts) {
                    continue;
                }
            }
            visible.push(r.clone());
        }
        let mut sorted = visible;
        sorted.sort_by(|a, b| {
            let ba = to_num(&prop(a, "block_number"));
            let bb = to_num(&prop(b, "block_number"));
            let d = ba - bb;
            if d.is_nan() || d == 0.0 {
                let la = match prop(a, "log_index") {
                    JsVal::Undefined => 0.0,
                    JsVal::Null => 0.0,
                    v => to_num(&v),
                };
                let lb = match prop(b, "log_index") {
                    JsVal::Undefined => 0.0,
                    JsVal::Null => 0.0,
                    v => to_num(&v),
                };
                let d2 = la - lb;
                if d2.is_nan() || d2 == 0.0 { std::cmp::Ordering::Equal }
                else if d2 < 0.0 { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater }
            } else if d < 0.0 { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater }
        });
        let lim = if limit.is_finite() { limit.max(0.0) as usize } else { 0 };
        let data = if asc {
            sorted.into_iter().take(lim).collect()
        } else {
            let len = sorted.len();
            let start = len.saturating_sub(lim);
            let mut tail: Vec<JsVal> = sorted[start..].to_vec();
            tail.reverse();
            tail
        };
        Ok(data)
    }
}

impl CheatDb for SharedDb {
    fn pull_ticks_tail(&mut self, token: &str, anchor_iso: Option<&str>, limit: f64) -> Result<Vec<JsVal>, String> {
        self.query_ticks(token, anchor_iso, limit, false)
    }
    fn pull_ticks_head(&mut self, token: &str, anchor_iso: Option<&str>, limit: f64) -> Result<Vec<JsVal>, String> {
        self.query_ticks(token, anchor_iso, limit, true)
    }
    fn load_create_event_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let st = &mut *self.0.borrow_mut();
        let ops = vec![
            json!(["select", "payload"]),
            json!(["eq", "token_address", token]),
            json!(["eq", "kind", "token_create"]),
            json!(["limit", 1]),
        ];
        st.queries.push(json!({"table": "wss_events", "ops": ops}));
        if let Some(e) = &st.error_events {
            return Err(e.clone());
        }
        Ok(st.events.clone())
    }
    fn insert_cheat_detection(&mut self, row: JsVal) -> Result<(), String> {
        let st = &mut *self.0.borrow_mut();
        st.queries.push(json!({"table": "cheat_detection", "ops": [["insert", 1]]}));
        if let Some(e) = &st.insert_error {
            return Err(e.clone());
        }
        st.inserts.push(row);
        Ok(())
    }
}

// ───────────────────────── harness builder ─────────────────────────

struct Harness {
    svc: CheatCheckService,
    waits: Rc<RefCell<Vec<f64>>>,
    pulls: PullArgs,
    db: Option<SharedDb>,
    logs: Logs,
}

fn resolve_throw_spec(v: &Value) -> String {
    if let Some(s) = v.as_str() {
        s.to_string()
    } else if let Some(m) = v.get("message") {
        if let Some(s) = m.as_str() { s.to_string() } else { m.to_string() }
    } else {
        v.to_string()
    }
}

fn make_judge_spec(spec: Option<&Value>) -> Option<(bool, JsVal)> {
    let spec = spec?;
    if spec.is_null() {
        return None;
    }
    if spec.as_str() == Some("default") {
        return None;
    }
    if let Some(th) = spec.get("throw") {
        return Some((true, JsVal::String(resolve_throw_spec(th))));
    }
    if let Some(r) = spec.get("result") {
        return Some((false, clone_plain_json(&dec(r))));
    }
    None
}

fn build_service(input: &Value) -> Result<Harness, JsThrowError> {
    let config_val = match input.get("config") {
        Some(v) => dec(v),
        None => JsVal::object(),
    };
    let deps_spec = input.get("depsSpec").cloned().unwrap_or_else(|| json!({}));
    let factor_mode = deps_spec.get("factorMode").and_then(|v| v.as_bool()).unwrap_or(false);

    let waits_rc: Rc<RefCell<Vec<f64>>> = Rc::new(RefCell::new(Vec::new()));
    let waits = Waits(waits_rc.clone());
    let logs = Logs::default();
    let mut deps = ServiceDeps::default();
    deps.factor_mode = factor_mode;
    if let Some(ms) = deps_spec.get("nowMs").and_then(|v| v.as_f64()) {
        deps.now = Some(Box::new(move || ms));
    } else {
        deps.now = Some(Box::new(|| FROZEN_NOW_MS));
    }
    if let Some(ver) = deps_spec.get("llmVersion").and_then(|v| v.as_str()) {
        deps.llm_version = Some(ver.to_string());
    }

    // Judge hooks
    if let Some((is_throw, val)) = make_judge_spec(deps_spec.get("factorJudge")) {
        if is_throw {
            let msg = val.js_to_string();
            deps.factor_judge = Some(Box::new(move || Err(msg.clone())));
        } else {
            deps.factor_judge = Some(Box::new(move || Ok(val.clone())));
        }
    }
    if let Some((is_throw, val)) = make_judge_spec(deps_spec.get("actFrontFactorJudge")) {
        if is_throw {
            let msg = val.js_to_string();
            deps.act_front_judge = Some(Box::new(move |_s: &JsVal| Err(msg.clone())));
        } else {
            deps.act_front_judge = Some(Box::new(move |_s: &JsVal| Ok(val.clone())));
        }
    }
    if let Some((is_throw, val)) = make_judge_spec(deps_spec.get("actFrontFactorJudgeFull")) {
        if is_throw {
            let msg = val.js_to_string();
            deps.act_front_judge_full = Some(Box::new(move |_s: &JsVal| Err(msg.clone())));
        } else {
            deps.act_front_judge_full = Some(Box::new(move |_s: &JsVal| Ok(val.clone())));
        }
    }

    // pullTicks stub
    let pulls = PullArgs(Rc::new(RefCell::new(Vec::new())));
    match deps_spec.get("pullTicks").and_then(|v| v.as_str()) {
        Some("hit") | Some("empty_anchor") => {
            let mem = deps_spec.get("mem").map(dec).unwrap_or(JsVal::Undefined);
            deps.pull_ticks = Some(Box::new(MockPull {
                mode: PullMode::Hit(mem),
                args: pulls.clone(),
            }));
        }
        Some("miss") => {
            deps.pull_ticks = Some(Box::new(MockPull {
                mode: PullMode::Miss,
                args: pulls.clone(),
            }));
        }
        _ => {}
    }
    // waitIdle stub
    match deps_spec.get("waitIdle").and_then(|v| v.as_str()) {
        Some("hit") => deps.wait_idle = Some(Box::new(MockWait { hit: true })),
        Some("timeout") => deps.wait_idle = Some(Box::new(MockWait { hit: false })),
        _ => {}
    }
    // DB stub
    let db = match deps_spec.get("db") {
        Some(spec) if spec.is_object() => {
            let shared = SharedDb::new(spec);
            deps.db = Some(Box::new(shared.clone()));
            Some(shared)
        }
        _ => None,
    };
    // Sleep sink + logger
    deps.sleep = Some(Box::new(waits));
    let logs_for_de = logs.clone();
    deps.logger = Some(Box::new(move |level: &str, msg: &str| {
        logs_for_de.push(level, msg);
    }));

    let svc = CheatCheckService::new(&config_val, deps)?;
    Ok(Harness {
        svc,
        waits: waits_rc,
        pulls,
        db,
        logs,
    })
}

impl Harness {
    fn waits_values(&self) -> Vec<Value> {
        self.waits
            .borrow()
            .iter()
            .map(|v| jnum(*v))
            .collect()
    }
    fn pull_args_values(&self) -> Vec<Value> {
        self.pulls.to_values()
    }
    fn db_queries(&self) -> Vec<Value> {
        match &self.db {
            Some(db) => db.0.borrow().queries.clone(),
            None => Vec::new(),
        }
    }
    fn db_inserts(&self) -> Vec<Value> {
        match &self.db {
            Some(db) => db.0.borrow().inserts.iter().map(jval).collect(),
            None => Vec::new(),
        }
    }
    fn state_sizes(&self) -> Value {
        json!({
            "_lastGrade": self.svc.last_grade.len(),
            "_bootstrapped": self.svc.bootstrapped.len(),
            "_inflight": self.svc.inflight.len(),
            "_actFrontInflight": self.svc.act_front_inflight.len(),
            "_failUntil": self.svc.fail_until.len(),
            "_gateBlocked": self.svc.gate_blocked.len(),
            "_gateUnhealthyGrades": self.svc.gate_unhealthy_grades.len(),
            "_strongbackerLike": self.svc.strongbacker_like.len(),
        })
    }
    fn stats_pick(&self, keys: &[&str]) -> Value {
        let full = jval(&self.svc.stats.to_jsval());
        let mut out = serde_json::Map::new();
        for k in keys {
            out.insert((*k).to_string(), full.get(*k).cloned().unwrap_or(Value::Null));
        }
        Value::Object(out)
    }
}

fn stats_snapshot(svc: &CheatCheckService) -> Value {
    jval(&svc.stats.to_jsval())
}

fn anchor_ms_of(input: &Value) -> Option<f64> {
    match input.get("anchorMs") {
        None | Some(Value::Null) => None,
        Some(Value::Number(n)) => n.as_f64(),
        Some(_) => Some(f64::NAN),
    }
}

fn apply_config(input: &Value) -> Result<JsVal, JsThrowError> {
    let config = input.get("config").map(dec).unwrap_or(JsVal::object());
    ServiceConfig::from_js(&config, false).map(|_| config)
}

// ───────────────────────── ops ─────────────────────────

pub fn run_service_op(op: &str, input: &Value) -> Option<Result<Value, JsThrowError>> {
    match op {
        "svc.defaults" => Some(Ok(json!({
            "defaults": jval(&cheat_check_defaults_jsval()),
            "exportKeys": ["CheatCheckService", "actFrontRoute", "CHEAT_CHECK_DEFAULTS"],
            "internalConfig": {
                "ACTIVITY_EXEMPT_DOMAIN": ACTIVITY_EXEMPT_DOMAIN,
                "DUMP_RATIO_MIN_SELLERS": DUMP_RATIO_MIN_SELLERS,
                "DUMP_LOW_ABSORPTION_RATIO": DUMP_LOW_ABSORPTION_RATIO,
                "BURST_BUNDLE_MIN_WALLETS": BURST_BUNDLE_MIN_WALLETS,
                "SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN": SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN,
                "SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN": SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN,
                "SELL_DRIVEN_EXIT_SELL_BUY_RATIO": SELL_DRIVEN_EXIT_SELL_BUY_RATIO,
                "TICK_SELECT_COLUMNS": TICK_SELECT_COLUMNS,
            },
            "statsKeys": stats_keys(),
            "defaultStats": jval(&CheatStats::default().to_jsval()),
        }))),
        "svc.config" => Some((|| {
            let h = build_service(input)?;
            let svc = &h.svc;
            Ok(json!({
                "enabled": svc.enabled(),
                "factorMode": svc.factor_mode(),
                "alwaysRecheck": svc.always_recheck(),
                "version": jval(&svc.version_js()),
                "internals": {
                    "_enabled": svc.cfg.enabled,
                    "_timeoutMs": svc.cfg.timeout_ms,
                    "_settleDelayMs": svc.cfg.settle_delay_ms,
                    "_minTicks": svc.cfg.min_ticks,
                    "_failCooldownMs": svc.cfg.fail_cooldown_ms,
                    "_pullLimit": svc.cfg.pull_limit,
                    "_headLimit": svc.cfg.head_limit,
                    "_gateAwaitMs": svc.cfg.gate_await_ms,
                    "_activityExemptLevels": svc.cfg.activity_exempt_levels,
                    "_gateActStageCold": svc.cfg.gate_act_stage_cold,
                    "_alwaysRecheck": svc.cfg.always_recheck,
                    "_settleFlushMs": svc.cfg.settle_flush_ms,
                    "_auditShadow": svc.cfg.audit_shadow,
                    "_persist": svc.cfg.persist,
                    "_factorMode": svc.cfg.factor_mode,
                },
            }))
        })()),
        "svc.parseActivityExemptLevels" => Some((|| {
            let v = opt_key(input, "value");
            let levels = parse_activity_exempt_levels(&v)?;
            Ok(json!({
                "isSet": true,
                "values": levels,
                "size": levels.len(),
            }))
        })()),
        "svc.isActivityExempt" => Some((|| {
            let h = build_service(input)?;
            let bucket = opt_key(input, "bucket");
            Ok(Value::Bool(is_activity_exempt(
                &h.svc.cfg.activity_exempt_levels,
                &bucket,
            )))
        })()),
        "svc.isStallBurstExempt" => Some((|| {
            let _ = build_service(input)?;
            let levels = opt_key(input, "levels");
            let anchors = opt_key(input, "anchors");
            Ok(Value::Bool(is_stall_burst_exempt(&levels, &anchors)))
        })()),
        "svc.exemptDeniedReason" => Some((|| {
            let _ = build_service(input)?;
            let levels = opt_key(input, "levels");
            let anchors = opt_key(input, "anchors");
            match exempt_denied_reason(&levels, &anchors) {
                Some(s) => Ok(Value::String(s.to_string())),
                None => Ok(Value::Null),
            }
        })()),
        "svc.isCheatBurstExempt" => Some((|| {
            let _ = build_service(input)?;
            let levels = opt_key(input, "levels");
            let anchors = opt_key(input, "anchors");
            Ok(Value::Bool(is_cheat_burst_exempt(&levels, &anchors)))
        })()),
        "svc.isCheatExemptEligible" => Some((|| {
            let h = build_service(input)?;
            let bucket = opt_key(input, "bucket");
            let levels = opt_key(input, "levels");
            let anchors = opt_key(input, "anchors");
            Ok(Value::Bool(is_cheat_exempt_eligible(
                &h.svc.cfg.activity_exempt_levels,
                &bucket,
                &levels,
                &anchors,
            )))
        })()),
        "svc.applyActivityExempt" => Some((|| {
            let mut h = build_service(input)?;
            let before = h.svc.stats.activity_exemptions;
            let res_raw = opt_key(input, "res");
            let res = clone_plain_json(&res_raw);
            let out = apply_activity_exempt(
                &mut h.svc.stats,
                &h.svc.cfg.activity_exempt_levels,
                &res,
            );
            let st = &h.svc.stats;
            Ok(json!({
                "res": jval(&out),
                "stats": {
                    "activityExemptions": st.activity_exemptions,
                    "stallBurstExemptions": st.stall_burst_exemptions,
                    "exemptDenied": st.exempt_denied,
                    "dumpAbsorbDenied": st.dump_absorb_denied,
                    "dumpRatioDenied": st.dump_ratio_denied,
                    "burstSellDenied": st.burst_sell_denied,
                    "sellDrivenDenied": st.sell_driven_denied,
                    "burstBundleDenied": st.burst_bundle_denied,
                    "ultraCheatDenied": st.ultra_cheat_denied,
                    "activityCheatDenied": st.activity_cheat_denied,
                },
                "granted": h.svc.stats.activity_exemptions - before,
            }))
        })()),
        "svc.cd410DualPath" => Some((|| {
            let rows_val = match input.get("rows") {
                Some(v) => dec(v),
                None => c_d410_rows(),
            };
            let meta = match input.get("tokenMeta") {
                Some(v) => dec(v),
                None => c_d410_meta(),
            };
            let opts = match input.get("options") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            let snap = try_build_snapshot_from_rows(&rows_val, &meta, &opts)?;
            let derived = prop(&snap, "derived");
            let answers = match input.get("answers") {
                Some(v) => dec(v),
                None => mk_answers_default(),
            };
            let mut an_entries: Vec<(String, JsVal)> = vec![
                ("burstPreSegBnbPerMin".to_string(), prop(&derived, "burstPreSegBnbPerMin")),
                ("burstPreSegTicksPerMin".to_string(), prop(&derived, "burstPreSegTicksPerMin")),
                ("burstExitSegBuyBnb".to_string(), prop(&derived, "burstExitSegBuyBnb")),
                ("burstExitSegSellBnb".to_string(), prop(&derived, "burstExitSegSellBnb")),
                ("burstExitSegSellPct".to_string(), prop(&derived, "burstExitSegSellPct")),
            ];
            if let Some(extra) = input.get("extraAnchors") {
                if let JsVal::Object(es) = dec(extra) {
                    for (k, v) in es.iter() {
                        if let Some(pos) = an_entries.iter().position(|(ek, _)| ek == k) {
                            an_entries[pos].1 = v.clone();
                        } else {
                            an_entries.push((k.clone(), v.clone()));
                        }
                    }
                }
            }
            let anchors90 = JsVal::object_from(an_entries);
            let obs90 = build_observation(&answers, &anchors90)?;
            let lv = levels_from_observation(&obs90, &JsVal::object());
            let lv_buckets = prop(&lv, "buckets");
            let mut res57_buckets: Vec<(String, JsVal)> = match &lv_buckets {
                JsVal::Object(es) => es.as_ref().clone(),
                _ => Vec::new(),
            };
            let high_act = JsVal::str("high");
            if let Some(pos) = res57_buckets.iter().position(|(k, _)| k == "activityLevel") {
                res57_buckets[pos].1 = high_act;
            } else {
                res57_buckets.push(("activityLevel".to_string(), high_act));
            }
            let res57 = JsVal::object_pairs([
                ("status", JsVal::str("analyzed")),
                ("grade", JsVal::str("unhealthy")),
                (
                    "reasons",
                    JsVal::array(vec![JsVal::object_pairs([
                        ("level", JsVal::str("unhealthy")),
                        ("code", JsVal::str("N_no_retail_entry0.0")),
                    ])]),
                ),
                ("buckets", JsVal::object_from(res57_buckets)),
                ("levels", prop(&lv, "levels")),
                ("anchors", prop(&lv, "anchors")),
            ]);
            let res90 = {
                let mut es: Vec<(String, JsVal)> = match &res57 {
                    JsVal::Object(es) => es.as_ref().clone(),
                    _ => Vec::new(),
                };
                if let Some(pos) = es.iter().position(|(k, _)| k == "anchors") {
                    es[pos].1 = prop(&obs90, "anchors");
                }
                JsVal::object_from(es)
            };
            let mut h57 = build_service(input)?;
            let direct57 = apply_activity_exempt(
                &mut h57.svc.stats,
                &h57.svc.cfg.activity_exempt_levels,
                &clone_plain_json(&res57),
            );
            let mut h90 = build_service(input)?;
            let direct90 = apply_activity_exempt(
                &mut h90.svc.stats,
                &h90.svc.cfg.activity_exempt_levels,
                &clone_plain_json(&res90),
            );
            let pick = |k: &str| jval(&prop(&derived, k));
            let lv_anchors = prop(&lv, "anchors");
            let obs_anchors = prop(&obs90, "anchors");
            let has = |v: &JsVal, k: &str| matches!(v, JsVal::Object(es) if es.iter().any(|(ek,_)| ek == k));
            Ok(json!({
                "derivedPick": {
                    "buyN": pick("buyN"),
                    "sellN": pick("sellN"),
                    "routerEntryBuyPct": pick("routerEntryBuyPct"),
                    "burstPreSegTicksPerMin": pick("burstPreSegTicksPerMin"),
                    "burstPreSegBnbPerMin": pick("burstPreSegBnbPerMin"),
                    "burstExitSegBuyBnb": pick("burstExitSegBuyBnb"),
                    "burstExitSegSellBnb": pick("burstExitSegSellBnb"),
                    "burstExitSegSellPct": pick("burstExitSegSellPct"),
                    "burstLastGapSec": pick("burstLastGapSec"),
                    "activityLevel": pick("activityLevel"),
                    "athVsLaunchPct": pick("athVsLaunchPct"),
                },
                "obs90HasPreSeg": {
                    "burstPreSegBnbPerMin": has(&obs_anchors, "burstPreSegBnbPerMin"),
                    "burstPreSegTicksPerMin": has(&obs_anchors, "burstPreSegTicksPerMin"),
                },
                "lv57HasPreSeg": {
                    "burstPreSegBnbPerMin": has(&lv_anchors, "burstPreSegBnbPerMin"),
                    "burstPreSegTicksPerMin": has(&lv_anchors, "burstPreSegTicksPerMin"),
                },
                "service57": jval(&direct57),
                "full90": jval(&direct90),
            }))
        })()),
        "svc.v2.gate" => Some((|| {
            let mut h = build_service(input)?;
            let calls = match input.get("calls") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            let mut results: Vec<Value> = Vec::new();
            for c in calls.iter() {
                let token = c.get("tokenAddress").map(dec).unwrap_or(JsVal::Undefined);
                let token_meta = c.get("tokenMeta").map(dec).unwrap_or_else(|| JsVal::object());
                let context = c.get("context").map(dec).unwrap_or_else(|| JsVal::object());
                let opts = c.get("opts").map(dec).unwrap_or_else(|| JsVal::object());
                let r = h.svc.gate_buy_point(&token, &token_meta, &context, &opts);
                results.push(jval(&r));
            }
            let stats = match input.get("statsKeys") {
                Some(Value::Array(keys)) => {
                    let ks: Vec<&str> = keys.iter().filter_map(|v| v.as_str()).collect();
                    h.stats_pick(&ks)
                }
                _ => stats_snapshot(&h.svc),
            };
            Ok(json!({
                "results": results,
                "stats": stats,
                "stateSizes": h.state_sizes(),
                "logs": h.logs.to_values(),
            }))
        })()),
        "svc.v2.evaluateActFront" => Some((|| {
            let mut h = build_service(input)?;
            let calls = match input.get("calls") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            let mut results: Vec<Value> = Vec::new();
            for c in calls.iter() {
                let token = c.get("tokenAddress").map(dec).unwrap_or(JsVal::Undefined);
                let token_meta = c.get("tokenMeta").map(dec).unwrap_or_else(|| JsVal::object());
                let context = c.get("context").map(dec).unwrap_or_else(|| JsVal::object());
                let opts = c.get("opts").map(dec).unwrap_or_else(|| JsVal::object());
                let r = h.svc.evaluate_act_front(&token, &token_meta, &context, &opts);
                results.push(jval(&r));
            }
            Ok(json!({
                "results": results,
                "stats": h.stats_pick(&[
                    "actFrontNoted", "actFrontFactorJudged", "actFrontRouted", "errors",
                    "cooldownSkipped", "skippedInsufficientTicks", "analyzed",
                ]),
                "waits": h.waits_values(),
                "stateSizes": {
                    "_actFrontInflight": h.svc.act_front_inflight.len(),
                    "_inflight": h.svc.inflight.len(),
                },
                "pullArgs": h.pull_args_values(),
                "dbQueries": h.db_queries(),
                "logs": h.logs.to_values(),
            }))
        })()),
        "svc.v2.actFrontFromPrebuilt" => Some((|| {
            let mut h = build_service(input)?;
            let prebuilt = clone_plain_json(&opt_key(input, "prebuilt"));
            let res = h.svc.act_front_factor_from_prebuilt(&prebuilt);
            Ok(json!({
                "result": jval(&res),
                "stats": h.stats_pick(&[
                    "actFrontNoted", "actFrontFactorJudged", "actFrontRouted", "errors",
                    "skippedInsufficientTicks",
                ]),
                "logs": h.logs.warnings(),
            }))
        })()),
        "svc.v2.actFrontChain" => Some((|| {
            let mut h = build_service(input)?;
            let token = input
                .get("tokenAddress")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let token_meta = input.get("tokenMeta").map(dec).unwrap_or_else(|| JsVal::object());
            let context = input.get("context").map(dec).unwrap_or_else(|| JsVal::object());
            let opts = input.get("opts").map(dec).unwrap_or_else(|| JsVal::object());
            let res = h.svc.act_front_factor_chain(&token, &token_meta, &context, &opts);
            Ok(json!({
                "result": jval(&res),
                "stats": h.stats_pick(&[
                    "actFrontNoted", "actFrontFactorJudged", "actFrontRouted", "errors",
                    "cooldownSkipped", "skippedInsufficientTicks",
                ]),
                "waits": h.waits_values(),
                "pullArgs": h.pull_args_values(),
                "dbQueries": h.db_queries(),
                "logs": h.logs.to_values(),
            }))
        })()),
        "svc.v2.engineAfHook" => Some(engine_af_hook(input)),
        "svc.v2.engineCheatFactorHook" => Some(engine_cheat_hook(input)),
        "svc.v2.cheatBurstForBp" => Some(Ok(jval(&cheat_burst_for_bp(&opt_key(
            input,
            "cheatInfo",
        ))))),
        "svc.v2.faProjectionSource" => Some((|| {
            let answers = match input.get("answers") {
                Some(v) => dec(v),
                None => mk_answers_default(),
            };
            let anchors90 = match input.get("anchors90") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            let obs = build_observation(&answers, &anchors90)?;
            let lv = levels_from_observation(&obs, &JsVal::object());
            let cheat_info = JsVal::object_pairs([
                ("status", JsVal::str("analyzed")),
                ("grade", JsVal::str("healthy")),
                ("levels", prop(&lv, "levels")),
                ("buckets", prop(&lv, "buckets")),
                ("anchors", prop(&lv, "anchors")),
            ]);
            let burst = cheat_burst_for_bp(&cheat_info);
            let mut cheat_keys: Vec<String> =
                CHEAT_FACTOR_KEYS.iter().map(|s| s.to_string()).collect();
            cheat_keys.push("cheatCrewBuyBnb".to_string());
            cheat_keys.push("cheatCrewWallets".to_string());
            cheat_keys.sort();
            let cheat_star: Vec<String> = cheat_keys
                .iter()
                .filter(|k| k.starts_with("cheat"))
                .cloned()
                .collect();
            Ok(json!({
                "levelsFromObservationMeta": {
                    "levelsKeys": keys_of(&prop(&lv, "levels")),
                    "anchorsKeys": keys_of(&prop(&lv, "anchors")),
                },
                "burstForBp": jval(&burst),
                "cheatKeysCount": cheat_keys.len(),
                "cheatKeys": cheat_keys,
                "cheatStarCount": cheat_star.len(),
                "rosterKeys": ["cheatCrewBuyBnb", "cheatCrewWallets"],
            }))
        })()),
        // ── active I/O pure core ──
        "svc.pull.memHit" | "svc.pull.memMiss" | "svc.pull.noMem" => Some((|| {
            let mut h = build_service(input)?;
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let anchor = anchor_ms_of(input);
            let res = h.svc.pull_ticks(&token, anchor)?;
            let mut out = if op == "svc.pull.noMem" {
                json!({
                    "result": jval(&res),
                    "waits": h.waits_values(),
                    "dbQueries": h.db_queries(),
                })
            } else {
                json!({
                    "result": jval(&res),
                    "pullArgs": h.pull_args_values(),
                    "waits": h.waits_values(),
                    "dbQueries": h.db_queries(),
                })
            };
            if op == "svc.pull.memMiss" {
                out.as_object_mut()
                    .map(|m| m.insert("logs".to_string(), Value::Array(h.logs.to_values())));
            }
            Ok(out)
        })()),
        "svc.pull.pullTicksDb" => Some((|| {
            let mut h = build_service(input)?;
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let anchor = anchor_ms_of(input);
            let res = h.svc.pull_ticks_db(&token, anchor)?;
            Ok(json!({
                "result": jval(&res),
                "dbQueries": h.db_queries(),
            }))
        })()),
        "svc.pull.watermark" => Some(Ok(jval(&watermark_of(&opt_key(input, "rows"))))),
        "svc.pull.latestQuoteToken" => Some(Ok(jval(&latest_quote_token(&opt_key(input, "rows"))))),
        "svc.shadowAudit" => Some((|| {
            let mut h = build_service(input)?;
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let mem_pull = clone_plain_json(&opt_key(input, "memPull"));
            h.svc.shadow_audit(&token, &mem_pull);
            Ok(json!({
                "stats": h.stats_pick(&["shadowAudits", "shadowMismatches", "shadowErrors"]),
                "waits": h.waits_values(),
                "dbQueries": h.db_queries(),
                "warnings": h.logs.warnings(),
            }))
        })()),
        "svc.normalizeMeta" => Some((|| {
            let h = build_service(input)?;
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let token_meta = opt_key(input, "tokenMeta");
            let pull = opt_key(input, "pull");
            let create_meta = match input.get("createMeta") {
                None => JsVal::Null,
                Some(v) => dec(v),
            };
            let res = h.svc.normalize_meta_op(&token, &token_meta, &pull, &create_meta)?;
            Ok(jval(&res))
        })()),
        "svc.loadCreateMeta" => Some((|| {
            let mut h = build_service(input)?;
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let n = input.get("calls").and_then(|v| v.as_u64()).unwrap_or(1);
            let cache_before = if h.svc.create_meta_cache.is_none() { Value::Null } else { Value::String("map".into()) };
            let mut results: Vec<Value> = Vec::new();
            for _ in 0..n {
                let r = h.svc.load_create_meta(&token);
                results.push(jval(&r));
            }
            let cache_after = h.svc.create_meta_cache.as_ref().map(|m| m.len()).unwrap_or(0);
            Ok(json!({
                "results": results,
                "cacheBefore": cache_before,
                "cacheAfter": cache_after,
                "dbQueries": h.db_queries(),
                "logs": h.logs.to_values(),
            }))
        })()),
        "svc.writeRow" => Some((|| {
            let mut h = build_service(input)?;
            let calls = match input.get("calls") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            for c in calls.iter() {
                let token = c.get("token").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let meta = c.get("meta").map(dec).unwrap_or_else(|| JsVal::object());
                let pull = c.get("pull").map(dec).unwrap_or_else(|| JsVal::object());
                let mapped = c.get("mapped").map(dec).unwrap_or_else(|| JsVal::object());
                let raw = match c.get("raw") {
                    None => JsVal::Null,
                    Some(v) => dec(v),
                };
                let context = match c.get("context") {
                    None => JsVal::object(),
                    Some(v) => dec(v),
                };
                let derived = match c.get("derived") {
                    None => JsVal::object(),
                    Some(v) => dec(v),
                };
                h.svc.write_row(&token, &meta, &pull, &mapped, &raw, &context, &derived);
            }
            let inserts = h.db_inserts();
            let insert_count = inserts.len();
            Ok(json!({
                "inserts": inserts,
                "insertCount": insert_count,
                "statsPick": h.stats_pick(&["rowsWritten", "writeFailed", "persistSkipped"]),
                "version": jval(&h.svc.version_js()),
                "promptWrittenSize": h.svc.prompt_written.len(),
                "logs": h.logs.to_values(),
            }))
        })()),
        // ── FA projection shape ──
        "fa.buildWithCheat" => Some((|| {
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or(DEFAULT_TOKEN).to_string();
            let mut state = CheatFaState::new();
            match input.get("cheatFactors") {
                None | Some(Value::Null) => state.clear_cheat_factors(&token),
                Some(v) => state.set_cheat_factors(&token, dec(v)),
            }
            let vs = fa_current_vs_launch();
            let map = state.project(&token, &vs);
            let default_keys: Vec<String> = CHEAT_FACTOR_KEYS.iter().map(|s| s.to_string()).collect();
            let keys: Vec<String> = match input.get("keys") {
                Some(Value::Array(a)) => a
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect(),
                _ => default_keys,
            };
            let mut present: Vec<Value> = Vec::new();
            let mut values = serde_json::Map::new();
            for k in keys.iter() {
                let v = prop(&map, k);
                if has_key(&map, k) {
                    present.push(Value::String(k.clone()));
                }
                values.insert(k.clone(), jval(&v));
            }
            Ok(json!({
                "presentKeys": present,
                "values": values,
                "keyCount": keys.len(),
                "presentCount": present.len(),
            }))
        })()),
        "fa.buildWithServiceProjection" => Some((|| {
            let token = input.get("token").and_then(|v| v.as_str()).unwrap_or(DEFAULT_TOKEN).to_string();
            let answers = match input.get("answers") {
                Some(v) => dec(v),
                None => mk_answers_default(),
            };
            let anchors90 = match input.get("anchors90") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            let obs = build_observation(&answers, &anchors90)?;
            let lv = levels_from_observation(&obs, &JsVal::object());
            let grade_v = match input.get("grade").and_then(|v| v.as_str()) {
                Some(s) if !s.is_empty() => JsVal::str(s),
                _ => JsVal::str("healthy"),
            };
            let ug = match input.get("unhealthyGrades") {
                None | Some(Value::Null) => JsVal::Number(0.0),
                Some(v) => dec(v),
            };
            let blocked = match input.get("blocked") {
                Some(Value::Bool(true)) => true,
                _ => false,
            };
            let mut cg_entries: Vec<(String, JsVal)> = vec![
                ("grade".to_string(), grade_v),
                ("unhealthyGrades".to_string(), ug),
                ("blocked".to_string(), JsVal::Bool(blocked)),
                ("levels".to_string(), prop(&lv, "levels")),
                ("buckets".to_string(), prop(&lv, "buckets")),
                ("anchors".to_string(), prop(&lv, "anchors")),
            ];
            if let Some(cl) = input.get("codeLevels") {
                cg_entries.push(("codeLevels".to_string(), clone_plain_json(&dec(cl))));
            }
            let sbl = match input.get("strongbackerLike") {
                None | Some(Value::Null) => JsVal::Number(0.0),
                Some(v) => dec(v),
            };
            cg_entries.push(("strongbackerLike".to_string(), sbl));
            let mut state = CheatFaState::new();
            state.set_cheat_factors(&token, JsVal::object_from(cg_entries));
            let vs = fa_current_vs_launch();
            let map = state.project(&token, &vs);
            let pick = |k: &str| -> Value {
                if has_key(&map, k) { jval(&prop(&map, k)) } else { jundef() }
            };
            let lv_anchors = prop(&lv, "anchors");
            Ok(json!({
                "lv57Anchors": jval(&lv_anchors),
                "levelKeys": keys_of(&prop(&lv, "levels")),
                "anchorKeys": keys_of(&lv_anchors),
                "cheatGrade": pick("cheatGrade"),
                "cheatUnhealthyGrades": pick("cheatUnhealthyGrades"),
                "cheatBlocked": pick("cheatBlocked"),
                "cheatWashPairCodeLevel": pick("cheatWashPairCodeLevel"),
                "cheatInsiderSupplyCodeLevel": pick("cheatInsiderSupplyCodeLevel"),
                "bpHolderConcentration": pick("bpHolderConcentration"),
                "cheatRouterEntryBuyPct": pick("cheatRouterEntryBuyPct"),
                "cheatTop1Top2HoldCircPct": pick("cheatTop1Top2HoldCircPct"),
                "cheatWashPairCount": pick("cheatWashPairCount"),
                "cheatBurstMaxGapSec": pick("cheatBurstMaxGapSec"),
                "cheatNoBuySellPct": pick("cheatNoBuySellPct"),
                "preCheatResult": pick("preCheatResult"),
                "priceBackToAlmostLaunch": pick("priceBackToAlmostLaunch"),
                "hasRouterKeyInAnchors": has_key(&lv_anchors, "routerEntryBuyPct"),
                "hasPosHolderKeyInAnchors": has_key(&lv_anchors, "posHolderCount"),
            }))
        })()),
        "fa.preCheatAlmostLaunch" => Some((|| {
            let token = "0xrl2";
            let fm = FOURMEME_LAUNCH_PRICE_BNB;
            let mut state = CheatFaState::new();
            state.clear_cheat_gate_price_anchor(token);
            state.clear_cheat_factors(token);
            let vs_of = |price: f64| -> f64 {
                // launch floor = min(FM, minRel); with prices >= FM minRel = FM
                let launch = fm.min(price.min(fm));
                (price / launch - 1.0) * 100.0
            };
            let mut steps: Vec<Value> = Vec::new();
            // tick FM, tick 1.6FM -> 60%
            let vs60a = vs_of(fm * 1.6);
            let p_map = jval(&state.project(token, &JsVal::Number(vs60a)));
            steps.push(json!({
                "step": "no_anchor_after_60pct",
                "currentVsLaunchPct": jnum(vs60a),
                "preCheatResult": p_map.get("preCheatResult").cloned().unwrap_or(Value::Null),
                "priceBackToAlmostLaunch": p_map.get("priceBackToAlmostLaunch").cloned().unwrap_or(Value::Null),
            }));
            state.mark_cheat_gate_evaluated(token, JsVal::Number(60.0));
            let p_map = jval(&state.project(token, &JsVal::Number(60.0)));
            steps.push(json!({
                "step": "marked_at_60",
                "preCheatResult": p_map.get("preCheatResult").cloned().unwrap_or(Value::Null),
                "priceBackToAlmostLaunch": p_map.get("priceBackToAlmostLaunch").cloned().unwrap_or(Value::Null),
                "anchor": jval(&state.get_cheat_gate_price_anchor(token)),
            }));
            let vs8 = vs_of(fm * 1.08);
            let p_map = jval(&state.project(token, &JsVal::Number(vs8)));
            steps.push(json!({
                "step": "dip_to_8pct",
                "currentVsLaunchPct": jnum(vs8),
                "preCheatResult": p_map.get("preCheatResult").cloned().unwrap_or(Value::Null),
                "priceBackToAlmostLaunch": p_map.get("priceBackToAlmostLaunch").cloned().unwrap_or(Value::Null),
            }));
            let vs60b = vs_of(fm * 1.6);
            state.mark_cheat_gate_evaluated(token, JsVal::Number(60.0));
            let p_map = jval(&state.project(token, &JsVal::Number(vs60b)));
            steps.push(json!({
                "step": "remark_at_60",
                "currentVsLaunchPct": jnum(vs60b),
                "priceBackToAlmostLaunch": p_map.get("priceBackToAlmostLaunch").cloned().unwrap_or(Value::Null),
                "anchor": jval(&state.get_cheat_gate_price_anchor(token)),
            }));
            state.set_cheat_factors(
                token,
                JsVal::object_pairs([
                    ("grade", JsVal::str("unhealthy")),
                    ("unhealthyGrades", JsVal::Number(2.0)),
                    ("blocked", JsVal::Bool(false)),
                    ("levels", JsVal::object()),
                    ("anchors", JsVal::object()),
                ]),
            );
            let p_map = jval(&state.project(token, &JsVal::Number(vs60b)));
            steps.push(json!({
                "step": "projected_unhealthy",
                "preCheatResult": p_map.get("preCheatResult").cloned().unwrap_or(Value::Null),
                "priceBackToAlmostLaunch": p_map.get("priceBackToAlmostLaunch").cloned().unwrap_or(Value::Null),
            }));
            state.clear_cheat_factors(token);
            let p_map = jval(&state.project(token, &JsVal::Number(vs60b)));
            steps.push(json!({
                "step": "cleared",
                "preCheatResult": p_map.get("preCheatResult").cloned().unwrap_or(Value::Null),
                "priceBackToAlmostLaunch": p_map.get("priceBackToAlmostLaunch").cloned().unwrap_or(Value::Null),
            }));
            Ok(json!({
                "steps": steps,
                "anchorAfterClear": jval(&state.get_cheat_gate_price_anchor(token)),
            }))
        })()),
        _ => None,
    }
}

fn fa_current_vs_launch() -> JsVal {
    // FA single tick price 5e-9, platform fourmeme; minRel = 5e-9 > launch constant.
    let launch = FOURMEME_LAUNCH_PRICE_BNB;
    JsVal::Number((5e-9 / launch - 1.0) * 100.0)
}

fn has_key(v: &JsVal, key: &str) -> bool {
    matches!(v, JsVal::Object(es) if es.iter().any(|(k, _)| k == key))
}

fn keys_of(v: &JsVal) -> Vec<Value> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| Value::String(k.clone())).collect(),
        _ => Vec::new(),
    }
}

fn stats_keys() -> Vec<&'static str> {
    vec![
        "analyzed", "skippedInsufficientTicks", "cooldownSkipped", "rowsWritten",
        "writeFailed", "timeouts", "errors", "inflightJoined", "gateNoted",
        "gateBlockedHits", "gateTimeouts", "gateGraded", "stickyReused",
        "stickyBootstrapped", "forceRechecks", "unblocked", "alwaysRechecks",
        "settleIdleHits", "settleIdleTimeouts", "shadowAudits", "shadowMismatches",
        "shadowErrors", "strongbackerHits", "persistSkipped", "activityExemptions",
        "stallBurstExemptions", "exemptDenied", "dumpAbsorbDenied", "burstSellDenied",
        "sellDrivenDenied", "dumpRatioDenied", "burstBundleDenied", "ultraCheatDenied",
        "activityCheatDenied", "marketResets", "resetInsufficientRejects",
        "actFrontNoted", "actFrontJoined", "actFrontTimeouts", "actFrontRouted",
        "factorJudged", "actFrontFactorJudged", "factorErrors",
    ]
}

// ───────────────────────── engine hook ops ─────────────────────────

struct HookSink {
    metadata: Vec<Value>,
    statuses: Vec<Value>,
    meta_throw: Option<String>,
}
impl EngineHookSink for HookSink {
    fn update_signal_metadata(&mut self, signal_id: &JsVal, meta: JsVal) -> Result<(), String> {
        self.metadata.push(json!({"signalId": jval(signal_id), "meta": jval(&meta)}));
        if let Some(e) = &self.meta_throw {
            return Err(e.clone());
        }
        Ok(())
    }
    fn update_signal_status(&mut self, signal_id: &JsVal, status: &str, info: JsVal) -> Result<(), String> {
        self.statuses.push(json!({
            "signalId": jval(signal_id),
            "status": status,
            "info": jval(&info),
        }));
        Ok(())
    }
}

struct MonkeyAfService {
    enabled: bool,
    factor_mode: bool,
    res: Option<JsVal>,
    throw_msg: Option<String>,
    calls: Rc<RefCell<Vec<Value>>>,
}
impl ActFrontGateService for MonkeyAfService {
    fn enabled(&self) -> bool {
        self.enabled
    }
    fn factor_mode(&self) -> bool {
        self.factor_mode
    }
    fn evaluate_act_front(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(json!({
            "tokenAddress": token_address,
            "meta": jval(token_meta),
            "context": jval(context),
            "opts": jval(opts),
        }));
        if let Some(m) = &self.throw_msg {
            return Err(m.clone());
        }
        Ok(self.res.clone().unwrap_or(JsVal::Null))
    }
}

struct RealAfService(CheatCheckService);
impl ActFrontGateService for RealAfService {
    fn enabled(&self) -> bool {
        self.0.enabled()
    }
    fn factor_mode(&self) -> bool {
        self.0.factor_mode()
    }
    fn evaluate_act_front(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        Ok(self.0.evaluate_act_front(
            &JsVal::String(token_address.to_string()),
            token_meta,
            context,
            opts,
        ))
    }
}

fn engine_af_hook(input: &Value) -> Result<Value, JsThrowError> {
    let enabled_flag = input.get("_actFrontGateEnabled").map(dec).unwrap_or(JsVal::Undefined);
    let token_address = input.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let token = input.get("token").map(dec).unwrap_or_else(|| JsVal::object());
    let fa_state = match input.get("faState") {
        None | Some(Value::Null) => JsVal::Null,
        Some(v) => dec(v),
    };
    let signal_id = match input.get("signalId") {
        None => JsVal::Null,
        Some(Value::Null) => JsVal::Null,
        Some(v) => dec(v),
    };
    let ctx = input.get("ctx").map(dec).unwrap_or_else(|| JsVal::object());
    let experiment_id = input.get("experimentId").and_then(|v| v.as_str()).unwrap_or("exp-1").to_string();
    let await_ms = match input.get("cheatGateAwaitMs") {
        Some(v) if !v.is_null() => v.as_f64().unwrap_or(15000.0),
        _ => 15000.0,
    };
    let calls_rc: Rc<RefCell<Vec<Value>>> = Rc::new(RefCell::new(Vec::new()));
    let mut real_service: Option<RealAfService> = None;
    let mut monkey: Option<MonkeyAfService> = None;
    match input.get("serviceSpec") {
        None | Some(Value::Null) => {}
        Some(spec) => {
            if let Some(monkey_spec) = spec.get("monkey") {
                let enabled = spec.get("enabled").and_then(|v| v.as_bool()) != Some(false);
                let factor_mode = spec.get("factorMode").and_then(|v| v.as_bool()).unwrap_or(false);
                let (res, throw_msg) = if let Some(th) = monkey_spec.get("throw") {
                    (None, Some(resolve_throw_spec(th)))
                } else if let Some(r) = monkey_spec.get("result") {
                    (Some(clone_plain_json(&dec(r))), None)
                } else {
                    (Some(JsVal::Null), None)
                };
                monkey = Some(MonkeyAfService {
                    enabled,
                    factor_mode,
                    res,
                    throw_msg,
                    calls: calls_rc.clone(),
                });
            } else {
                let mut inp = input.clone();
                if let Some(cfg) = input.get("config") {
                    inp.as_object_mut().map(|m| m.insert("config".to_string(), cfg.clone()));
                }
                let h = build_service(&inp)?;
                real_service = Some(RealAfService(h.svc));
            }
        }
    }
    let mut sink = HookSink {
        metadata: Vec::new(),
        statuses: Vec::new(),
        meta_throw: input.get("metaUpdateThrow").and_then(|v| v.as_str()).map(|s| s.to_string()),
    };
    let mut logger = |_l: &str, _m: &str| {};
    let dyn_svc: Option<&mut dyn ActFrontGateService> = if let Some(m) = monkey.as_mut() {
        Some(m as &mut dyn ActFrontGateService)
    } else if let Some(r) = real_service.as_mut() {
        Some(r as &mut dyn ActFrontGateService)
    } else {
        None
    };
    let result = act_front_gate_evaluate(
        &token_address,
        &token,
        &fa_state,
        &signal_id,
        &ctx,
        &enabled_flag,
        dyn_svc,
        &experiment_id,
        await_ms,
        &mut sink,
        &mut logger,
    );
    let mut out = json!({
        "result": jval(&result),
        "metadataCalls": sink.metadata,
        "statusCalls": sink.statuses,
        "ctxCalls": calls_rc.borrow().clone(),
    });
    let _ = &mut out;
    Ok(out)
}

struct MonkeyCheatService {
    res: Option<JsVal>,
    throw_msg: Option<String>,
}
impl CheatFactorGateService for MonkeyCheatService {
    fn gate_buy_point(
        &mut self,
        _token_address: &str,
        _token_meta: &JsVal,
        _context: &JsVal,
        _opts: &JsVal,
    ) -> Result<JsVal, String> {
        if let Some(m) = &self.throw_msg {
            return Err(m.clone());
        }
        Ok(self.res.clone().unwrap_or(JsVal::Null))
    }
}

struct RealCheatService(CheatCheckService);
impl CheatFactorGateService for RealCheatService {
    fn gate_buy_point(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        Ok(self.0.gate_buy_point(
            &JsVal::String(token_address.to_string()),
            token_meta,
            context,
            opts,
        ))
    }
}

fn engine_cheat_hook(input: &Value) -> Result<Value, JsThrowError> {
    let token_address = input.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let token = input.get("token").map(dec).unwrap_or_else(|| JsVal::object());
    let signal_id = match input.get("signalId") {
        None => JsVal::Null,
        Some(Value::Null) => JsVal::Null,
        Some(v) => dec(v),
    };
    let experiment_id = input.get("experimentId").and_then(|v| v.as_str()).unwrap_or("exp-1").to_string();
    let mut monkey: Option<MonkeyCheatService> = None;
    let mut real_service: Option<RealCheatService> = None;
    if let Some(spec) = input.get("serviceSpec") {
        if let Some(monkey_spec) = spec.get("monkey") {
            let (res, throw_msg) = if let Some(th) = monkey_spec.get("throw") {
                (None, Some(resolve_throw_spec(th)))
            } else if let Some(r) = monkey_spec.get("result") {
                (Some(clone_plain_json(&dec(r))), None)
            } else {
                (Some(JsVal::Null), None)
            };
            monkey = Some(MonkeyCheatService { res, throw_msg });
        } else {
            let h = build_service(input)?;
            real_service = Some(RealCheatService(h.svc));
        }
    }
    let mut sink = HookSink {
        metadata: Vec::new(),
        statuses: Vec::new(),
        meta_throw: None,
    };
    let mut logger = |_l: &str, _m: &str| {};
    let dyn_svc: &mut dyn CheatFactorGateService = if let Some(m) = monkey.as_mut() {
        m as &mut dyn CheatFactorGateService
    } else if let Some(r) = real_service.as_mut() {
        r as &mut dyn CheatFactorGateService
    } else {
        return Ok(json!({
            "result": {"pass": true, "info": {"status": "unknown"}},
            "metadataCalls": [],
            "statusCalls": [],
        }));
    };
    let result = cheat_gate_factor_evaluate(
        &token_address,
        &token,
        &signal_id,
        dyn_svc,
        &experiment_id,
        &mut sink,
        &mut logger,
    );
    Ok(json!({
        "result": jval(&result),
        "metadataCalls": sink.metadata,
        "statusCalls": sink.statuses,
    }))
}

// ───────────────────────── defaults factories ─────────────────────────

fn c_d410_rows() -> JsVal {
    let mut rows: Vec<Value> = Vec::new();
    let at = |sec: f64| format!("2026-10-30T00:{:02}:{:02}.000Z", (sec / 60.0).floor() as i64, (sec % 60.0) as i64);
    let mut blk = 100i64;
    let mut push = |sec: f64, ty: &str, bnb: f64, wallet: String| {
        rows.push(json!({
            "block_time": at(sec),
            "block_number": blk,
            "log_index": 0,
            "trade_type": ty,
            "bnb_amount": bnb,
            "price_bnb": 1e-9,
            "price_outlier": false,
            "trader_address": wallet,
            "sender_address": wallet,
            "token_amount": 1e6,
            "quote_token": null,
        }));
        blk += 1;
    };
    for i in 0..15 {
        push(0.0, "buy", 0.01, format!("0xcd410w{:02}{}", i, "0".repeat(29)));
    }
    push(100.0, "buy", 0.03, format!("0xcd410w20{}", "0".repeat(30)));
    push(161.0, "buy", 0.1, format!("0xcd410w21{}", "0".repeat(30)));
    push(162.0, "sell", 0.4, format!("0xcd410w22{}", "0".repeat(30)));
    JsVal::from_json_value(&Value::Array(rows))
}

fn c_d410_meta() -> JsVal {
    dec(&json!({
        "address": "0xcd410token", "symbol": "CD410", "name": "CD410",
        "platform": "flap", "quoteToken": null, "createdAt": "2026-10-30T00:00:00.000Z",
        "creatorAddress": null, "totalSupply": 1e9,
    }))
}

fn choice_prob(bucket: &str, domain: &[&str], p: f64) -> JsVal {
    let rest = (1.0 - p) / ((domain.len() - 1).max(1) as f64);
    let mut probs: Vec<(String, JsVal)> = Vec::new();
    for b in domain {
        probs.push((
            (*b).to_string(),
            JsVal::Number(if *b == bucket { p } else { rest }),
        ));
    }
    JsVal::object_pairs([
        ("type", JsVal::str("choice")),
        ("choice", JsVal::str(bucket)),
        ("probabilities", JsVal::object_from(probs)),
    ])
}

fn mk_answers_default() -> JsVal {
    let ph = ["none", "weak", "moderate", "strong"];
    let act = ["low", "mid", "high", "ultra"];
    JsVal::object_pairs([
        ("equal_amount_split", choice_prob("none", &ph, 0.6)),
        ("coordinated_sell_back", choice_prob("none", &ph, 0.6)),
        ("sell_dispersion", choice_prob("none", &ph, 0.6)),
        ("stall_burst_wave", choice_prob("none", &["none", "burst"], 0.72)),
        ("amount_tiering", choice_prob("none", &ph, 0.6)),
        ("same_block_buy_wave", choice_prob("none", &ph, 0.6)),
        ("insider_supply_sell", choice_prob("none", &ph, 0.6)),
        ("slow_grind_pump", choice_prob("none", &ph, 0.6)),
        ("wash_pair", choice_prob("none", &ph, 0.6)),
        ("activity_level", choice_prob("mid", &act, 0.7)),
    ])
}

// silence unused imports that are intentional helpers for future ops
#[allow(dead_code)]
fn _keep_unused() {
    let _ = cheat_level_scores_map;
    let _ = score_level;
    let _ = grade_observation;
    let _ = anchor_pct;
    let _ = anchor_num;
    let _ = act_front_route;
    let _ = judge_cheat_factor_default;
    let _ = js_to_string;
}
