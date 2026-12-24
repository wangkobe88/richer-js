//! Rust side of `scripts/rust-parity/m3-buy-point-harness.cjs` ops.
//! Zero DB / zero network (fake DB mirrors the JS harness stub).

use std::cell::RefCell;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_analysis::buy_point::gate_layer::*;
use richer_analysis::buy_point::judges::{judge_crash_form, judge_crash_numeric, judge_malicious_dump};
use richer_analysis::buy_point::mapper::{
    build_buy_point_observation, ACTIVITY_LEVELS, ASSESSMENT_LEVELS, CHIP_GATE_ENABLED,
    DIMENSION_IDS, DUMP_EXEMPT_TOTAL_VOLUME_BNB, ENTRY_GATE_POOR_BUCKETS, ENTRY_SHAPE_LEVELS,
    HOLDER_CONCENTRATION_LEVELS, MARKET_PATTERN_LEVELS, NORMAL_ENTRY_LAUNCH_PCT,
    PATTERN_GATE_POOR_BUCKETS, PRICE_LEVEL_LEVELS, PRICE_TREND_LEVELS, STUFFING_MAX_EQ_WALLETS,
};
use richer_analysis::buy_point::participant_profile::{
    BOT_TAGS, DEFAULTS_MIN_BUY_BNB, DEFAULTS_TOP_N, PARTICIPANT_PROFILE_VERSION,
};
use richer_analysis::buy_point::primitives::*;
use richer_analysis::buy_point::responder::{
    answer_buy_point_questions, BUY_POINT_FACTOR_VERSION,
};
use richer_analysis::buy_point::service::{
    defaults_jsval, BuyPointCheckService, DbClient, EvalBpHooks, FactorPreBuyJudge, PrepareOpts,
    PullTicks, ServiceDeps, Sleeper, WaitIdle, TICK_SELECT_COLUMNS,
};
use richer_analysis::buy_point::snapshot::{
    build_buy_point_snapshot,
};
use richer_analysis::buy_point::BpError;
use richer_analysis::cheat_snapshot;
use richer_analysis::jsutil::*;
use richer_analysis::jstime::date_parse_ms;
use richer_analysis::v8_sort::v8_sort_by;
use richer_analysis::tpa_io::Logger;
use richer_core::Clock;
use richer_strategy::strategy::point_types;
use richer_strategy::{resolve_gate_activation, JsVal};
use serde_json::{json, Map, Value};

use super::sha256::sha256_hex;
use super::{js, OpErr};

const FROZEN_NOW_MS: f64 = 1760000000000.0;

fn from_err_string(s: String) -> OpErr {
    if let Some(rest) = s.strip_prefix("TypeError: ") {
        OpErr::TypeError(rest.to_string())
    } else {
        OpErr::Error(s)
    }
}

fn jerr(e: BpError) -> OpErr {
    if e.name == "TypeError" {
        OpErr::TypeError(e.message)
    } else {
        OpErr::Error(e.message)
    }
}

fn has_own(v: &JsVal, key: &str) -> bool {
    has_prop(v, key)
}

fn obj_keys(v: &JsVal) -> Vec<String> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| k.clone()).collect(),
        _ => Vec::new(),
    }
}

fn object_entries(v: &JsVal) -> Vec<(String, JsVal)> {
    match v {
        JsVal::Object(es) => es.as_ref().clone(),
        _ => Vec::new(),
    }
}

fn is_js_object(v: &JsVal) -> bool {
    matches!(v, JsVal::Object(_) | JsVal::Array(_))
}

fn js_truthy_value(v: &Option<&Value>) -> bool {
    match v {
        None => false,
        Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn cap_first(s: &str) -> String {
    let mut chars = s.chars();
    match chars.next() {
        None => String::new(),
        Some(c) => format!("{}{}", c.to_uppercase(), chars.as_str()),
    }
}

// ───────────────────────── fake DB ─────────────────────────

struct FakeDb {
    profiles: Vec<JsVal>,
    profile_error: Option<String>,
    insert_error: Option<String>,
    from_throw: Option<String>,
    ticks_asc: Vec<JsVal>,
    events: Vec<JsVal>,
    ticks_error: Option<String>,
    events_error: Option<String>,
    from: Vec<String>,
    table_counts: Vec<(String, f64)>,
    queries: Vec<JsVal>,
    in_calls: Vec<JsVal>,
    inserts: Vec<(String, Vec<JsVal>)>,
}

impl FakeDb {
    fn from_spec(spec: &JsVal) -> Self {
        let get_prof = prop(spec, "profiles");
        let profiles = match get_prof {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let ticks_asc = match prop(spec, "ticksAsc") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let events = match prop(spec, "events") {
            JsVal::Array(a) => a.as_ref().clone(),
            _ => Vec::new(),
        };
        let opt_str = |k: &str| match prop(spec, k) {
            JsVal::String(s) => Some(s),
            JsVal::Bool(true) => Some(
                "DB_ACCESS: from() 被触碰（零 DB 红线）".to_string(),
            ),
            JsVal::Number(n) => Some(num_str(n)),
            _ => None,
        };
        Self {
            profiles,
            profile_error: opt_str("profileError"),
            insert_error: opt_str("insertError"),
            from_throw: opt_str("fromThrow"),
            ticks_asc,
            events,
            ticks_error: opt_str("ticksError"),
            events_error: opt_str("eventsError"),
            from: Vec::new(),
            table_counts: Vec::new(),
            queries: Vec::new(),
            in_calls: Vec::new(),
            inserts: Vec::new(),
        }
    }

    fn touch_from(&mut self, table: &str) -> bool {
        if let Some(msg) = &self.from_throw {
            let _ = msg;
            return false;
        }
        self.from.push(table.to_string());
        if let Some(pos) = self.table_counts.iter().position(|(t, _)| t == table) {
            self.table_counts[pos].1 += 1.0;
        } else {
            self.table_counts.push((table.to_string(), 1.0));
        }
        true
    }

    fn summary_value(&self) -> Value {
        let from_v = JsVal::array(self.from.iter().cloned().map(JsVal::String).collect());
        let table_counts = JsVal::object_from(
            self.table_counts
                .iter()
                .map(|(k, v)| (k.clone(), JsVal::Number(*v)))
                .collect(),
        );
        let queries = JsVal::array(self.queries.clone());
        let in_calls = JsVal::array(self.in_calls.clone());
        let inserts = JsVal::array(
            self.inserts
                .iter()
                .map(|(table, rows)| {
                    JsVal::object_pairs([
                        ("table", JsVal::String(table.clone())),
                        ("rows", JsVal::array(rows.clone())),
                    ])
                })
                .collect(),
        );
        let summary = JsVal::object_from(vec![
            ("from".to_string(), from_v),
            ("tableCounts".to_string(), table_counts),
            ("queries".to_string(), queries),
            ("inCalls".to_string(), in_calls),
            ("inserts".to_string(), inserts),
            (
                "insertsCount".to_string(),
                JsVal::Number(self.inserts.len() as f64),
            ),
        ]);
        jval(&summary)
    }

    fn inserted_rows(&self) -> Vec<Value> {
        let mut out = Vec::new();
        for (table, rows) in self.inserts.iter() {
            if table == "buy_point_analyses" {
                if let Some(r) = rows.first() {
                    out.push(jval(r));
                }
            }
        }
        out
    }
}

#[derive(Clone)]
struct FakeDbHandle(Arc<Mutex<FakeDb>>);

impl DbClient for FakeDbHandle {
    fn query_arb_bot_page(
        &mut self,
        after: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let mut db = self.0.lock().unwrap();
        if let Some(msg) = &db.from_throw {
            return Err(msg.clone());
        }
        if !db.touch_from("gmgn_wallet_profiles") {
            return Err(db.from_throw.clone().unwrap_or_default());
        }
        let mut ops: Vec<JsVal> = vec![
            JsVal::object_pairs([
                ("op", JsVal::str("select")),
                ("cols", JsVal::str("address,tags")),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("order")),
                ("col", JsVal::str("address")),
                ("opts", JsVal::Undefined),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("limit")),
                ("n", JsVal::Number(limit as f64)),
            ]),
        ];
        if let Some(a) = after {
            ops.push(JsVal::object_pairs([
                ("op", JsVal::str("gt")),
                ("col", JsVal::str("address")),
                ("val", JsVal::String(a.to_string())),
            ]));
        }
        db.queries.push(JsVal::object_pairs([
            ("table", JsVal::str("gmgn_wallet_profiles")),
            ("ops", JsVal::array(ops)),
        ]));
        if let Some(e) = &db.profile_error {
            return Err(e.clone());
        }
        let mut rows: Vec<JsVal> = db.profiles.clone();
        if let Some(a) = after {
            let av = JsVal::String(a.to_string());
            rows.retain(|r| js_gt(&prop(r, "address"), &av));
        }
        rows.sort_by(|a, b| {
            let av = prop(a, "address");
            let bv = prop(b, "address");
            if strict_eq(&av, &bv) {
                return std::cmp::Ordering::Equal;
            }
            if js_lt(&av, &bv) {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        });
        if rows.len() > limit {
            rows.truncate(limit);
        }
        Ok(rows)
    }

    fn query_participant_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        let mut db = self.0.lock().unwrap();
        if let Some(msg) = &db.from_throw {
            return Err(msg.clone());
        }
        if !db.touch_from("gmgn_wallet_profiles") {
            return Err(db.from_throw.clone().unwrap_or_default());
        }
        let batch_v = JsVal::array(batch.iter().cloned().map(JsVal::String).collect());
        let ops = vec![
            JsVal::object_pairs([
                ("op", JsVal::str("select")),
                (
                    "cols",
                    JsVal::str("address,tags,created_at_sec,token_num,realized_profit,winrate"),
                ),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("in")),
                ("col", JsVal::str("address")),
                ("vals", batch_v.clone()),
            ]),
        ];
        db.in_calls.push(JsVal::array(vec![
            JsVal::str("gmgn_wallet_profiles"),
            JsVal::str("address"),
            batch_v,
        ]));
        db.queries.push(JsVal::object_pairs([
            ("table", JsVal::str("gmgn_wallet_profiles")),
            ("ops", JsVal::array(ops)),
        ]));
        if let Some(e) = &db.profile_error {
            return Err(e.clone());
        }
        let rows: Vec<JsVal> = db
            .profiles
            .iter()
            .filter(|r| match prop(r, "address") {
                JsVal::String(s) => batch.iter().any(|b| *b == s),
                _ => false,
            })
            .cloned()
            .collect();
        Ok(rows)
    }

    fn insert_buy_point_analysis(&mut self, row: &JsVal) -> Result<(), String> {
        let mut db = self.0.lock().unwrap();
        if let Some(msg) = &db.from_throw {
            return Err(msg.clone());
        }
        if !db.touch_from("buy_point_analyses") {
            return Err(db.from_throw.clone().unwrap_or_default());
        }
        db.inserts
            .push(("buy_point_analyses".to_string(), vec![row.clone()]));
        if let Some(e) = &db.insert_error {
            return Err(e.clone());
        }
        Ok(())
    }

    fn query_ticks_tail(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.query_ticks_common(token, anchor_iso, limit, false)
    }

    fn query_ticks_head(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.query_ticks_common(token, anchor_iso, limit, true)
    }

    fn query_token_create_event(&mut self, token: &str) -> Result<Option<JsVal>, String> {
        let mut db = self.0.lock().unwrap();
        if let Some(msg) = &db.from_throw {
            return Err(msg.clone());
        }
        if !db.touch_from("wss_events") {
            return Err(db.from_throw.clone().unwrap_or_default());
        }
        let ops = vec![
            JsVal::object_pairs([
                ("op", JsVal::str("select")),
                ("cols", JsVal::str("payload")),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("eq")),
                ("col", JsVal::str("token_address")),
                ("val", JsVal::String(token.to_string())),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("eq")),
                ("col", JsVal::str("kind")),
                ("val", JsVal::str("token_create")),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("limit")),
                ("n", JsVal::Number(1.0)),
            ]),
        ];
        db.queries.push(JsVal::object_pairs([
            ("table", JsVal::str("wss_events")),
            ("ops", JsVal::array(ops)),
        ]));
        if let Some(e) = &db.events_error {
            return Err(e.clone());
        }
        let tok_v = JsVal::String(token.to_string());
        let kind_v = JsVal::str("token_create");
        let rows: Vec<JsVal> = db
            .events
            .iter()
            .filter(|r| {
                strict_eq(&prop(r, "token_address"), &tok_v)
                    && strict_eq(&prop(r, "kind"), &kind_v)
            })
            .take(1)
            .cloned()
            .collect();
        Ok(rows.first().map(|r| prop(r, "payload")))
    }
}

fn js_date_ms_val(v: &JsVal) -> f64 {
    match v {
        JsVal::Number(n) => {
            if !n.is_finite() || *n == 0.0 {
                if *n == 0.0 { 0.0 } else { f64::NAN }
            } else {
                let t = n.trunc();
                if t.abs() > 8_640_000_000_000_000.0 { f64::NAN } else { t }
            }
        }
        JsVal::String(s) => date_parse_ms(s),
        JsVal::Null => 0.0,
        JsVal::Bool(b) => {
            if *b { 1.0 } else { 0.0 }
        }
        JsVal::Undefined => f64::NAN,
        other => date_parse_ms(&other.js_to_string()),
    }
}

fn js_slice_limit(len: usize, limit: f64) -> usize {
    let l = if limit.is_nan() {
        0.0
    } else if limit.is_infinite() {
        if limit > 0.0 { len as f64 } else { 0.0 }
    } else {
        limit.trunc()
    };
    let l = if l < 0.0 { (len as f64) + l } else { l };
    if l <= 0.0 {
        0
    } else if l >= len as f64 {
        len
    } else {
        l as usize
    }
}

impl FakeDbHandle {
    fn query_ticks_common(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
        ascending: bool,
    ) -> Result<Vec<JsVal>, String> {
        let mut db = self.0.lock().unwrap();
        if let Some(msg) = &db.from_throw {
            return Err(msg.clone());
        }
        if !db.touch_from("wss_price_ticks") {
            return Err(db.from_throw.clone().unwrap_or_default());
        }
        let mut ops: Vec<JsVal> = vec![
            JsVal::object_pairs([
                ("op", JsVal::str("select")),
                ("cols", JsVal::str(TICK_SELECT_COLUMNS)),
            ]),
            JsVal::object_pairs([
                ("op", JsVal::str("eq")),
                ("col", JsVal::str("token_address")),
                ("val", JsVal::String(token.to_string())),
            ]),
        ];
        if let Some(iso) = anchor_iso {
            ops.push(JsVal::object_pairs([
                ("op", JsVal::str("lte")),
                ("col", JsVal::str("block_time")),
                ("val", JsVal::String(iso.to_string())),
            ]));
        }
        for col in ["block_number", "log_index"] {
            ops.push(JsVal::object_pairs([
                ("op", JsVal::str("order")),
                ("col", JsVal::str(col)),
                (
                    "opts",
                    JsVal::object_pairs([("ascending", JsVal::Bool(ascending))]),
                ),
            ]));
        }
        ops.push(JsVal::object_pairs([
            ("op", JsVal::str("limit")),
            ("n", JsVal::Number(limit)),
        ]));
        db.queries.push(JsVal::object_pairs([
            ("table", JsVal::str("wss_price_ticks")),
            ("ops", JsVal::array(ops)),
        ]));
        if let Some(e) = &db.ticks_error {
            return Err(e.clone());
        }
        let tok_v = JsVal::String(token.to_string());
        let anchor_ms: Option<f64> = anchor_iso.map(|s| date_parse_ms(s));
        let mut rows: Vec<JsVal> = db
            .ticks_asc
            .iter()
            .filter(|r| {
                if !strict_eq(&prop(r, "token_address"), &tok_v) {
                    return false;
                }
                if let Some(am) = anchor_ms {
                    let rm = js_date_ms_val(&prop(r, "block_time"));
                    if !(rm <= am) {
                        return false;
                    }
                }
                true
            })
            .cloned()
            .collect();
        let order_cols: Vec<&str> = vec!["block_number", "log_index"];
        v8_sort_by(&mut rows, |a, b| {
            for col in order_cols.iter() {
                let av = prop(a, col);
                let bv = prop(b, col);
                if strict_eq(&av, &bv) {
                    continue;
                }
                let cmp = if js_lt(&av, &bv) {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                };
                return if ascending { cmp } else { cmp.reverse() };
            }
            std::cmp::Ordering::Equal
        });
        let take = js_slice_limit(rows.len(), limit);
        rows.truncate(take);
        Ok(rows)
    }
}

// ───────────────────────── logger / clock / pull / waitIdle ─────────────────────────

struct BpLogger {
    logs: Vec<(String, String)>,
}
impl BpLogger {
    fn new() -> Self {
        Self { logs: Vec::new() }
    }
    fn logs_value(&self) -> Value {
        Value::Array(
            self.logs
                .iter()
                .map(|(lv, msg)| json!({"level": lv, "msg": msg}))
                .collect(),
        )
    }
}
#[derive(Clone)]
struct BpLoggerHandle(Rc<RefCell<BpLogger>>);

impl Logger for BpLoggerHandle {
    fn log(&mut self, level: &str, message: &str) {
        self.0
            .borrow_mut()
            .logs
            .push((level.to_string(), format!(" BuyPointCheck {}", message)));
    }
}

struct FixedBpClock(f64);
impl Clock for FixedBpClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}

struct NoopSleeper;
impl Sleeper for NoopSleeper {
    fn sleep_ms(&mut self, _ms: f64) {}
}

struct WaitIdleStub {
    resolved: bool,
}
impl WaitIdle for WaitIdleStub {
    fn wait_idle(&mut self, _token: &str) -> bool {
        self.resolved
    }
}

#[derive(Clone, Debug)]
struct PullCall {
    token: String,
    anchor_ms: Option<f64>,
}

struct PullStub {
    mode: String,
    rows: Option<Vec<JsVal>>,
    anchor_tick_count: Option<JsVal>,
    anchor_tick_count_omitted: bool,
    capped: bool,
    partial: Option<JsVal>,
    message: Option<String>,
    calls: Rc<RefCell<Vec<PullCall>>>,
}

impl PullStub {
    fn from_spec(spec: &JsVal, calls: Rc<RefCell<Vec<PullCall>>>) -> Self {
        let mode = match prop(spec, "mode") {
            JsVal::String(s) => s,
            _ => "ok".to_string(),
        };
        let rows = match prop(spec, "rows") {
            JsVal::Array(a) => Some(a.as_ref().clone()),
            JsVal::Undefined => Some(Vec::new()),
            _ => Some(Vec::new()),
        };
        let omitted = matches!(prop(spec, "anchorTickCountOmitted"), JsVal::Bool(true));
        let anchor = prop(spec, "anchorTickCount");
        let anchor_tick_count = if matches!(anchor, JsVal::Undefined) {
            None
        } else {
            Some(anchor)
        };
        let partial_raw = prop(spec, "partial");
        let partial = if matches!(partial_raw, JsVal::Undefined) {
            None
        } else {
            Some(partial_raw)
        };
        let message = match prop(spec, "message") {
            JsVal::String(s) => Some(s),
            _ => None,
        };
        Self {
            mode,
            rows,
            anchor_tick_count,
            anchor_tick_count_omitted: omitted,
            capped: matches!(prop(spec, "capped"), JsVal::Bool(true)),
            partial,
            message,
            calls,
        }
    }
}

impl PullTicks for PullStub {
    fn pull(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(PullCall {
            token: token.to_string(),
            anchor_ms,
        });
        match self.mode.as_str() {
            "throw" => Err(self
                .message
                .clone()
                .unwrap_or_else(|| "pull boom".to_string())),
            "null" => Ok(JsVal::Null),
            "undefined" => Ok(JsVal::Undefined),
            "empty" => Ok(JsVal::object_pairs([
                ("rows", JsVal::array(Vec::new())),
                ("anchorTickCount", JsVal::Number(0.0)),
                ("capped", JsVal::Bool(false)),
            ])),
            "rowsNotArray" => Ok(JsVal::object_pairs([
                ("rows", JsVal::Null),
                ("anchorTickCount", JsVal::Number(0.0)),
                ("capped", JsVal::Bool(false)),
            ])),
            _ => {
                let rows = self.rows.clone().unwrap_or_default();
                let mut entries: Vec<(String, JsVal)> = Vec::new();
                entries.push(("rows".to_string(), JsVal::array(rows.clone())));
                entries.push(("capped".to_string(), JsVal::Bool(self.capped)));
                if !self.anchor_tick_count_omitted {
                    let atc = self
                        .anchor_tick_count
                        .clone()
                        .unwrap_or(JsVal::Number(rows.len() as f64));
                    entries.push(("anchorTickCount".to_string(), atc));
                }
                if let Some(p) = &self.partial {
                    entries.push(("partial".to_string(), p.clone()));
                }
                Ok(JsVal::object_from(entries))
            }
        }
    }
}

fn pull_calls_value(calls: &Rc<RefCell<Vec<PullCall>>>) -> Value {
    let arr: Vec<JsVal> = calls
        .borrow()
        .iter()
        .map(|c| {
            let am = match c.anchor_ms {
                Some(n) => JsVal::Number(n),
                None => JsVal::Null,
            };
            JsVal::object_pairs([
                ("token", JsVal::String(c.token.clone())),
                ("anchorMs", am),
                ("anchorMsPresent", JsVal::Bool(c.anchor_ms.is_some())),
            ])
        })
        .collect();
    jval(&JsVal::array(arr))
}

fn config_with_defaults(config: Option<&JsVal>) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    if let Some(c) = config {
        if c.js_truthy() {
            spread_js_obj(&mut entries, c);
        }
    }
    if !entries.iter().any(|(k, _)| k == "settleDelayMs") {
        entries.push(("settleDelayMs".to_string(), JsVal::Number(0.0)));
    }
    JsVal::object_from(entries)
}

fn service_from_config(
    cfg: &JsVal,
    deps: ServiceDeps,
) -> BuyPointCheckService {
    BuyPointCheckService::new(cfg, deps)
}

// ───────────────────────── dispatch ─────────────────────────

pub fn run_bp_op(op: &str, input_raw: &Value) -> Option<Result<Value, OpErr>> {
    match op {
        "meta.exports" => Some(meta_exports()),
        "primitives.bpTEndOf" => Some(primitives_bp_t_end_of(input_raw)),
        "primitives.bpInWin" => Some(primitives_bp_in_win(input_raw)),
        "primitives.detectSwings" => Some(primitives_detect_swings(input_raw)),
        "snapshot.build" => Some(snapshot_build(input_raw)),
        "snapshot.computeDerivedFromSnapshot" => Some(snapshot_compute_derived(input_raw)),
        "mapper.build" => Some(mapper_build(input_raw)),
        "mapper.chipOracleInfo" => Some(mapper_chip_oracle_info()),
        "mapper.projectionDiff" => Some(mapper_projection_diff(input_raw)),
        "pp.median" => Some(Ok(json!({"exported": false}))),
        "pp.service" => Some(pp_service(input_raw)),
        "service.prepareGateLayer" => Some(service_prepare(input_raw)),
        "service.arbbotPreload" => Some(service_arbbot_preload(input_raw)),
        "service.evaluateFactorBp" => Some(service_evaluate_factor_bp(input_raw)),
        "service.evaluateFactorPreBuy" => Some(service_evaluate_factor_pre_buy(input_raw)),
        "gateLayer.resolveActivation" => Some(gate_resolve_activation(input_raw)),
        "gateLayer.usage" => Some(gate_usage_op(input_raw)),
        "gateLayer.bpPlan" => Some(gate_bp_plan(input_raw)),
        "gateLayer.decide" => Some(gate_decide(input_raw)),
        "gateLayer.rows" => Some(gate_rows(input_raw)),
        "gateLayer.summarize" => Some(gate_summarize(input_raw)),
        "gateLayer.section" => Some(gate_section(input_raw)),
        "gateLayer.stuffingEqWallets" => Some(gate_stuffing_eq(input_raw)),
        "gateLayer.registryPolicies" => Some(Ok(jval(&registry_policies()))),
        "judges.maliciousDump" => Some(judges_op(input_raw, judge_malicious_dump)),
        "judges.crashNumeric" => Some(judges_op(input_raw, judge_crash_numeric)),
        "judges.crashForm" => Some(judges_op(input_raw, judge_crash_form)),
        "manualAnchors.ref" => Some(manual_anchors_ref()),
        _ => None,
    }
}

// ───────────────────────── meta exports ─────────────────────────

const SNAPSHOT_EXPORTS: [&str; 17] = [
    "buildBuyPointSnapshot",
    "computeBuyPointDerived",
    "bpTEndOf",
    "bpInWin",
    "BP_WINDOWS",
    "BP_TOP_HOLDER_N",
    "BP_BURST_SEC",
    "BP_PRICE_BUCKETS",
    "BP_SWING_THRESHOLD_PCT",
    "BP_OPEN_SEG_SEC",
    "BP_OPEN_BIG_BUY_BNB",
    "BP_TAIL_SEC",
    "BP_PHASE_BUY_DUST_BNB",
    "BP_PHASE_SELL_DUST_BNB",
    "BP_BURST_WAVE_WIN_SEC",
    "BP_BURST_WHALE_BNB",
    "detectSwings",
];

const MAPPER_EXPORTS: [&str; 15] = [
    "buildBuyPointObservation",
    "DIMENSION_IDS",
    "PRICE_TREND_LEVELS",
    "ACTIVITY_LEVELS",
    "STUFFING_MAX_EQ_WALLETS",
    "DUMP_EXEMPT_TOTAL_VOLUME_BNB",
    "HOLDER_CONCENTRATION_LEVELS",
    "PRICE_LEVEL_LEVELS",
    "MARKET_PATTERN_LEVELS",
    "PATTERN_GATE_POOR_BUCKETS",
    "NORMAL_ENTRY_LAUNCH_PCT",
    "ENTRY_SHAPE_LEVELS",
    "ENTRY_GATE_POOR_BUCKETS",
    "CHIP_GATE_ENABLED",
    "ASSESSMENT_LEVELS",
];

const RETIRED_MAPPER_EXPORTS: [&str; 15] = [
    "FAMOUS_DOMINATION_LEVELS",
    "ENTRY_POSITION_LEVELS",
    "CHIP_GATE_FAMOUS_POOR_BUCKETS",
    "RESTART_LAUNCH_PCT",
    "STRONG_BACKER_LAUNCH_PCT",
    "BLENDED_LAUNCH_PCT",
    "GOLDEN_POINT_LAUNCH_PCT",
    "SNIPER_DECAY_HEAT_LAUNCH_PCT",
    "SNIPER_DECAY_HEAT_BUCKETS",
    "SNIPER_DECAY_OPEN_SHARE_MAX",
    "SNIPER_ULTRA_ROUTER_MIN_PCT",
    "SNIPER_ULTRA_ROUTER_LAUNCH_PCT",
    "FAMOUS_AXIS_RELAUNCH_PCT",
    "SUSTAINED_CLIMB_LAUNCH_PCT",
    "ACTIVITY_GATE_POOR_BUCKETS",
];

const SERVICE_PROTO: [&str; 26] = [
    "constructor",
    "enabled",
    "factorEnabled",
    "factorMode",
    "drain",
    "evaluateFactorPreBuy",
    "prepareGateLayer",
    "evaluateFactorBp",
    "gateBuyPoint",
    "_chain",
    "_ensureLlm",
    "_version",
    "_now",
    "_client",
    "_loadArbBotWallets",
    "_participantProfile",
    "_log",
    "_pullTicks",
    "_pullTicksDb",
    "_shadowAudit",
    "_watermarkOf",
    "_latestQuoteToken",
    "_normalizeMeta",
    "_loadCreateMeta",
    "_runJev",
    "_writeRow",
];

const FR_EXPORTS: [&str; 10] = [
    "CHEAT_FACTOR_VERSION",
    "ACT_FRONT_FACTOR_VERSION",
    "BUY_POINT_FACTOR_VERSION",
    "factorModel",
    "buildFactorObservation",
    "cheatFactorLevels",
    "judgeCheatFactor",
    "judgeActFrontFactorFull",
    "judgeActFrontFactor",
    "answerBuyPointQuestions",
];

fn str_arr(items: &[&str]) -> Value {
    Value::Array(items.iter().map(|s| Value::String(s.to_string())).collect())
}

fn jval_keys(v: &JsVal) -> Value {
    Value::Array(obj_keys(v).into_iter().map(Value::String).collect())
}

fn meta_exports() -> Result<Value, OpErr> {
    let empty_opts = JsVal::object_pairs([("famousRoster", JsVal::Null)]);
    let empty_snap = build_buy_point_snapshot(
        &JsVal::array(Vec::new()),
        &JsVal::object(),
        &empty_opts,
    )
    .map_err(OpErr::Error)?;
    let empty_bd = prop(&empty_snap, "buyDerived");
    let empty_obs = build_buy_point_observation(&JsVal::object(), Some(&empty_bd), false)
        .map_err(jerr)?;

    let probes = vec![
        ("empty", JsVal::object(), false),
        (
            "enabled_noFactor",
            JsVal::object_pairs([("enabled", JsVal::Bool(true))]),
            false,
        ),
        (
            "factorCheckOnly",
            JsVal::object_pairs([(
                "factorCheck",
                JsVal::object_pairs([("enabled", JsVal::Bool(true))]),
            )]),
            false,
        ),
        (
            "factorMode",
            JsVal::object_pairs([("enabled", JsVal::Bool(true))]),
            true,
        ),
        (
            "persistFalse",
            JsVal::object_pairs([
                ("enabled", JsVal::Bool(true)),
                ("persist", JsVal::Bool(false)),
            ]),
            false,
        ),
        (
            "badNumbers",
            JsVal::object_pairs([
                ("timeoutMs", JsVal::Number(0.0)),
                ("minTicks", JsVal::Number(0.0)),
                ("pullLimit", JsVal::Number(5.0)),
                ("headLimit", JsVal::Number(-1.0)),
                ("settleDelayMs", JsVal::Number(-2.0)),
                (
                    "gate",
                    JsVal::object_pairs([("awaitMs", JsVal::Number(0.0))]),
                ),
                ("timeoutMs2", JsVal::Number(f64::NAN)),
            ]),
            false,
        ),
    ];
    let mut probes_json = Map::new();
    for (name, cfg, fmode) in probes {
        let mut deps = ServiceDeps {
            arb_bot_wallets: Some(Vec::new()),
            ..ServiceDeps::default()
        };
        deps.factor_mode = fmode;
        let svc = BuyPointCheckService::new(&cfg, deps);
        probes_json.insert(name.to_string(), jval(&svc.config_probe_value()));
    }

    let mut bp_counts: Vec<(String, f64)> = Vec::new();
    for t in point_types() {
        let act = resolve_gate_activation(&t.policy);
        if let Some(pos) = bp_counts.iter().position(|(k, _)| *k == act.bp) {
            bp_counts[pos].1 += 1.0;
        } else {
            bp_counts.push((act.bp.clone(), 1.0));
        }
    }
    let bp_counts_v = JsVal::object_from(
        bp_counts
            .into_iter()
            .map(|(k, v)| (k, JsVal::Number(v)))
            .collect(),
    );

    let empty_stats_svc = BuyPointCheckService::new(
        &JsVal::object(),
        ServiceDeps {
            arb_bot_wallets: Some(Vec::new()),
            ..ServiceDeps::default()
        },
    );
    let stats_v = empty_stats_svc.stats.to_jsval();

    let win = prop(&empty_bd, "win");
    let win30 = prop(&win, "30");

    let pp_defaults = JsVal::object_pairs([
        ("topN", JsVal::Number(DEFAULTS_TOP_N)),
        ("minBuyBnb", JsVal::Number(DEFAULTS_MIN_BUY_BNB)),
    ]);

    let mut mapper_const = Map::new();
    mapper_const.insert("DIMENSION_IDS".into(), str_arr(&DIMENSION_IDS));
    mapper_const.insert("PRICE_TREND_LEVELS".into(), str_arr(&PRICE_TREND_LEVELS));
    mapper_const.insert("ACTIVITY_LEVELS".into(), str_arr(&ACTIVITY_LEVELS));
    mapper_const.insert(
        "STUFFING_MAX_EQ_WALLETS".into(),
        Value::from(STUFFING_MAX_EQ_WALLETS),
    );
    mapper_const.insert(
        "DUMP_EXEMPT_TOTAL_VOLUME_BNB".into(),
        Value::from(DUMP_EXEMPT_TOTAL_VOLUME_BNB),
    );
    mapper_const.insert(
        "HOLDER_CONCENTRATION_LEVELS".into(),
        str_arr(&HOLDER_CONCENTRATION_LEVELS),
    );
    mapper_const.insert("PRICE_LEVEL_LEVELS".into(), str_arr(&PRICE_LEVEL_LEVELS));
    mapper_const.insert(
        "MARKET_PATTERN_LEVELS".into(),
        str_arr(&MARKET_PATTERN_LEVELS),
    );
    mapper_const.insert(
        "PATTERN_GATE_POOR_BUCKETS".into(),
        str_arr(&PATTERN_GATE_POOR_BUCKETS),
    );
    mapper_const.insert(
        "NORMAL_ENTRY_LAUNCH_PCT".into(),
        Value::from(NORMAL_ENTRY_LAUNCH_PCT),
    );
    mapper_const.insert("ENTRY_SHAPE_LEVELS".into(), str_arr(&ENTRY_SHAPE_LEVELS));
    mapper_const.insert(
        "ENTRY_GATE_POOR_BUCKETS".into(),
        str_arr(&ENTRY_GATE_POOR_BUCKETS),
    );
    mapper_const.insert("CHIP_GATE_ENABLED".into(), Value::Bool(CHIP_GATE_ENABLED));
    mapper_const.insert("ASSESSMENT_LEVELS".into(), str_arr(&ASSESSMENT_LEVELS));

    let mut retired = Map::new();
    for k in RETIRED_MAPPER_EXPORTS {
        retired.insert(k.to_string(), Value::Bool(false));
    }

    let out = json!({
        "snapshotExports": str_arr(&SNAPSHOT_EXPORTS),
        "snapshotConstValues": {
            "BP_WINDOWS": [30, 60, 120],
            "BP_TOP_HOLDER_N": 5,
            "BP_BURST_SEC": 5,
            "BP_PRICE_BUCKETS": 20,
            "BP_SWING_THRESHOLD_PCT": 20,
            "BP_OPEN_SEG_SEC": 30,
            "BP_OPEN_BIG_BUY_BNB": 0.3,
            "BP_TAIL_SEC": 5,
            "BP_PHASE_BUY_DUST_BNB": 0.05,
            "BP_PHASE_SELL_DUST_BNB": 0.01,
            "BP_BURST_WAVE_WIN_SEC": 60,
            "BP_BURST_WHALE_BNB": 0.15
        },
        "mapperExports": str_arr(&MAPPER_EXPORTS),
        "mapperConstValues": Value::Object(mapper_const),
        "mapperRetiredExportsAbsent": Value::Object(retired),
        "serviceExports": ["BuyPointCheckService", "BUY_POINT_CHECK_DEFAULTS"],
        "serviceDefaults": jval(&defaults_jsval()),
        "serviceProto": str_arr(&SERVICE_PROTO),
        "serviceStatsKeys": jval_keys(&stats_v),
        "serviceConfigProbes": Value::Object(probes_json),
        "ppExports": ["PARTICIPANT_PROFILE_VERSION","BOT_TAGS","DEFAULTS","selectTopBuyers","aggregateParticipantProfile"],
        "ppConstants": {
            "PARTICIPANT_PROFILE_VERSION": PARTICIPANT_PROFILE_VERSION,
            "BOT_TAGS": BOT_TAGS,
            "DEFAULTS": jval(&pp_defaults)
        },
        "frExports": str_arr(&FR_EXPORTS),
        "frConstants": {
            "BUY_POINT_FACTOR_VERSION": BUY_POINT_FACTOR_VERSION,
            "answerNull": jval(&answer_buy_point_questions(&JsVal::Null)),
            "answerDummy": jval(&answer_buy_point_questions(&JsVal::object_pairs([("x", JsVal::Number(1.0))])))
        },
        "emptyBuyDerivedKeys": jval_keys(&empty_bd),
        "emptyActivityKeys": jval_keys(&prop(&empty_bd, "activity")),
        "emptyWin30Keys": jval_keys(&win30),
        "emptyChipKeys": jval_keys(&prop(&empty_bd, "chip")),
        "emptyOpenSegKeys": jval_keys(&prop(&empty_bd, "openSeg")),
        "emptyAnchorsKeys": jval_keys(&prop(&empty_obs, "anchors")),
        "emptyAssessment": jval(&prop(&empty_obs, "assessment")),
        "emptyDimensions": jval(&prop(&empty_obs, "dimensions")),
        "registryBuyPointPolicyDistribution": jval(&bp_counts_v)
    });
    Ok(out)
}

// ───────────────────────── primitives ─────────────────────────

fn primitives_bp_t_end_of(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let ticks = prop(&i, "ticks");
    Ok(jval(&bp_t_end_of(&ticks)))
}

fn primitives_bp_in_win(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let tick = prop(&i, "tick");
    let t_end = prop(&i, "tEnd");
    let w = match prop(&i, "W") {
        JsVal::Number(n) => n,
        other => to_num(&other),
    };
    Ok(Value::Bool(bp_in_win(&tick, &t_end, w)))
}

fn primitives_detect_swings(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let rel = prop(&i, "rel");
    let thr = if has_own(&i, "thrPct") {
        let t = prop(&i, "thrPct");
        if matches!(t, JsVal::Undefined | JsVal::Null) {
            None
        } else {
            Some(to_num(&t))
        }
    } else {
        None
    };
    Ok(jval(&detect_swings(&rel, thr)))
}

// ───────────────────────── snapshot ─────────────────────────

fn snapshot_build(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let rows_raw = prop(&i, "rows");
    let rows = if matches!(rows_raw, JsVal::Undefined) {
        JsVal::array(Vec::new())
    } else {
        rows_raw
    };
    let meta_raw = prop(&i, "tokenMeta");
    let meta = if matches!(meta_raw, JsVal::Undefined) {
        JsVal::object()
    } else {
        meta_raw
    };
    let o_raw = prop(&i, "options");
    let o = if o_raw.js_truthy() {
        o_raw
    } else {
        JsVal::object()
    };
    let mut opts: Vec<(String, JsVal)> = Vec::new();
    for k in ["capped", "anchorTickCount", "signalInfo", "cheatBurst"] {
        if has_own(&o, k) {
            opts.push((k.to_string(), prop(&o, k)));
        }
    }
    if has_own(&o, "famousRoster") {
        let fr = prop(&o, "famousRoster");
        if matches!(&fr, JsVal::Null) {
            opts.push(("famousRoster".to_string(), JsVal::Null));
        } else if matches!(&fr, JsVal::String(s) if s == "default") {
            // omit -> default roster
        } else {
            opts.push(("famousRoster".to_string(), fr));
        }
    }
    if has_own(&o, "arbBotWallets") {
        let ab = prop(&o, "arbBotWallets");
        if matches!(&ab, JsVal::Null) {
            opts.push(("arbBotWallets".to_string(), JsVal::Null));
        } else {
            opts.push(("arbBotWallets".to_string(), ab));
        }
    }
    let opts_v = JsVal::object_from(opts);
    let snap = build_buy_point_snapshot(&rows, &meta, &opts_v).map_err(from_err_string)?;
    Ok(jval(&snap))
}

fn snapshot_compute_derived(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let rows = prop(&i, "rows");
    let rows = if rows.js_truthy() { rows } else { JsVal::array(Vec::new()) };
    let meta = prop(&i, "tokenMeta");
    let meta = if meta.js_truthy() { meta } else { JsVal::object() };
    let options = prop(&i, "options");
    let options = if options.js_truthy() { options } else { JsVal::object() };
    let snap = cheat_snapshot::build_snapshot_from_rows(&rows, &meta, &options)
        .map_err(from_err_string)?;
    Ok(jval(&prop(&snap, "derived")))
}

// ───────────────────────── mapper ─────────────────────────

fn mapper_build(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let answers = prop(&i, "answers");
    let omitted = has_own(&i, "anchorsOmitted")
        && matches!(prop(&i, "anchorsOmitted"), JsVal::Bool(true));
    let anchors = if omitted {
        None
    } else if has_own(&i, "anchors") {
        let a = prop(&i, "anchors");
        if matches!(a, JsVal::Undefined) {
            None
        } else {
            Some(a)
        }
    } else {
        None
    };
    let chip = matches!(prop(&i, "chipGateEnabled"), JsVal::Bool(true));
    let obs = build_buy_point_observation(&answers, anchors.as_ref(), chip).map_err(jerr)?;
    Ok(jval(&obs))
}

fn mapper_chip_oracle_info() -> Result<Value, OpErr> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../");
    let path = root.join("src/market-analysis/buy-point-result-mapper.js");
    let src = fs::read_to_string(&path).map_err(|e| OpErr::Error(format!("read mapper: {e}")))?;
    let source_line = "const CHIP_GATE_ENABLED = false;";
    let replacement_line = "const CHIP_GATE_ENABLED = true;";
    let source_sha = sha256_hex(src.as_bytes());
    Ok(json!({
        "originalFlag": false,
        "oracleFlag": true,
        "sourceLine": source_line,
        "replacementLine": replacement_line,
        "sourceLineSha256": sha256_hex(source_line.as_bytes()),
        "replacementLineSha256": sha256_hex(replacement_line.as_bytes()),
        "replacementTextSha256": sha256_hex(format!("{}\n->\n{}", source_line, replacement_line).as_bytes()),
        "sourceSha256Before": source_sha,
        "sourceSha256After": source_sha,
        "repoUnchanged": true
    }))
}

fn mapper_projection_diff(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let bd = prop(&i, "buyDerived");
    let obs = build_buy_point_observation(&JsVal::object(), Some(&bd), false).map_err(jerr)?;
    let anchors = prop(&obs, "anchors");
    let anchor_keys = obj_keys(&anchors);
    let anchor_set: std::collections::HashSet<String> = anchor_keys.iter().cloned().collect();
    let has_anchor = |k: &str| anchor_set.contains(k);
    let top_keys = obj_keys(&bd);
    let mut unprojected_top: Vec<String> = Vec::new();
    let mut nested_unprojected: Vec<String> = Vec::new();

    for k in top_keys.iter() {
        let v = prop(&bd, k);
        match k.as_str() {
            "win" => {
                let wkeys: Vec<String> = if v.js_truthy() {
                    obj_keys(&v)
                } else {
                    vec!["30".into(), "60".into(), "120".into()]
                };
                for w in wkeys {
                    let wv = if v.js_truthy() { prop(&v, &w) } else { JsVal::object() };
                    let inner = if wv.js_truthy() { wv } else { JsVal::object() };
                    for wk in obj_keys(&inner) {
                        let ak = format!("win{}{}", w, cap_first(&wk));
                        if !has_anchor(&ak) {
                            nested_unprojected.push(format!("win[{}].{}", w, wk));
                        }
                    }
                }
            }
            "activity" => {
                for kk in obj_keys(&v) {
                    let x = format!("activity.{}", kk);
                    let rest = &x[9.min(x.len())..];
                    let anchor_key = format!("act{}", cap_first(rest));
                    if !has_anchor(&anchor_key) {
                        nested_unprojected.push(x);
                    }
                }
            }
            "chip" => {
                for kk in obj_keys(&v) {
                    let x = format!("chip.{}", kk);
                    let rest = &x[5.min(x.len())..];
                    let anchor_key = format!("chip{}", cap_first(rest));
                    if !has_anchor(&anchor_key) {
                        nested_unprojected.push(x);
                    }
                }
            }
            "openSeg" => {
                for kk in obj_keys(&v) {
                    let x = format!("openSeg.{}", kk);
                    let rest = &x[8.min(x.len())..];
                    let mapped = if rest == "lateBuyBnb" {
                        "openLateBuyBnb".to_string()
                    } else if rest == "lateTicksPerMin" {
                        "openLateTicksPerMin".to_string()
                    } else {
                        format!("openSeg{}", cap_first(rest))
                    };
                    if !has_anchor(&mapped) {
                        nested_unprojected.push(x);
                    }
                }
            }
            "burst5In120" => {
                let map = [("n", "burst5N"), ("buyBnb", "burst5BuyBnb"), ("wallets", "burst5Wallets")];
                for (kk, ak) in map {
                    if !has_anchor(ak) {
                        nested_unprojected.push(format!("burst5In120.{}", kk));
                    }
                }
            }
            "bundledBlock" => {
                let map: [(&str, Option<&str>); 5] = [
                    ("block", None),
                    ("n", Some("bundledBlockN")),
                    ("buyBnb", Some("bundledBlockBnb")),
                    ("wallets", Some("bundledBlockWallets")),
                    ("dt", Some("bundledBlockDt")),
                ];
                for (kk, ak) in map {
                    let ok = matches!(ak, Some(a) if has_anchor(a));
                    if !ok {
                        nested_unprojected.push(format!("bundledBlock.{}", kk));
                    }
                }
            }
            "dumpBlock" | "dump2Block" => {
                let prefix = k.as_str();
                let map: [(&str, Option<&str>); 11] = [
                    ("block", None),
                    ("block2", None),
                    ("sellBnb", Some("Bnb")),
                    ("dropPct", Some("DropPct")),
                    ("sellers", Some("Sellers")),
                    ("topSellerPct", Some("TopSellerPct")),
                    ("dt", None),
                    ("endDt", None),
                    ("followBuyRatio", Some("FollowBuyRatio")),
                    ("followBuyBnb", Some("FollowBuyBnb")),
                    ("secToAnchor", Some("SecToAnchor")),
                ];
                for (kk, suffix) in map {
                    let ok = match suffix {
                        None => false,
                        Some(s) => {
                            let base = if prefix == "dumpBlock" { "dumpBlock" } else { "dump2Block" };
                            has_anchor(&format!("{}{}", base, s))
                        }
                    };
                    if !ok {
                        nested_unprojected.push(format!("{}.{}", prefix, kk));
                    }
                }
            }
            "phaseSplit" => {
                let mapped: [(&str, &str); 8] = [
                    ("secSinceFirstSell", "phaseSplitSecSinceFirstSell"),
                    ("preBuyBnb", "phaseSplitPreBuyBnb"),
                    ("preBuyN", "phaseSplitPreBuyN"),
                    ("preBuySharePct", "phaseSplitPreBuySharePct"),
                    ("postBuyBnb", "phaseSplitPostBuyBnb"),
                    ("postBuyN", "phaseSplitPostBuyN"),
                    ("postSellBnb", "phaseSplitPostSellBnb"),
                    ("postSellN", "phaseSplitPostSellN"),
                ];
                let keys: Vec<String> = if is_js_object(&v) {
                    obj_keys(&v)
                } else {
                    vec![
                        "firstSellDt".into(), "secSinceFirstSell".into(), "preBuyBnb".into(),
                        "preBuyN".into(), "preDustBuyN".into(), "preDustSellN".into(),
                        "preBuySharePct".into(), "postBuyBnb".into(), "postBuyN".into(),
                        "postSellBnb".into(), "postSellN".into(), "postBundledBlock".into(),
                    ]
                };
                for kk in keys {
                    if kk == "postBundledBlock" {
                        let pb = if is_js_object(&v) { prop(&v, &kk) } else { JsVal::Undefined };
                        let pkeys: Vec<String> = if pb.js_truthy() {
                            obj_keys(&pb)
                        } else {
                            vec!["block".into(), "n".into(), "buyBnb".into()]
                        };
                        for pk in pkeys {
                            let m = match pk.as_str() {
                                "n" => Some("phaseSplitPostBundledN"),
                                "buyBnb" => Some("phaseSplitPostBundledBnb"),
                                _ => None,
                            };
                            let ok = matches!(m, Some(a) if has_anchor(a));
                            if !ok {
                                nested_unprojected
                                    .push(format!("phaseSplit.postBundledBlock.{}", pk));
                            }
                        }
                        continue;
                    }
                    if let Some((_, ak)) = mapped.iter().find(|(src, _)| *src == kk) {
                        if has_anchor(ak) {
                            continue;
                        }
                    }
                    nested_unprojected.push(format!("phaseSplit.{}", kk));
                }
            }
            "priceBuckets" | "swingPoints" | "swingLegs" => unprojected_top.push(k.clone()),
            "launchSquad" | "launchDefer" | "famousTraces" | "burstWaveQuality"
            | "famBurstWave" | "exactEqualBlockClusters" => unprojected_top.push(k.clone()),
            _ => {
                if !has_anchor(k) {
                    unprojected_top.push(k.clone());
                }
            }
        }
    }
    let out = json!({
        "anchorsKeyCount": anchor_keys.len(),
        "anchorsKeys": anchor_keys,
        "topLevelDerivedKeyCount": top_keys.len(),
        "topLevelDerivedKeys": top_keys,
        "topLevelUnprojectedKeys": unprojected_top,
        "topLevelUnprojectedCount": unprojected_top.len(),
        "nestedUnprojected": nested_unprojected,
        "nestedUnprojectedCount": nested_unprojected.len(),
    });
    Ok(out)
}

// ───────────────────────── participant profile ─────────────────────────

fn pp_service(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let clock_val = match prop(&i, "nowMs") {
        JsVal::Number(n) => n,
        JsVal::Undefined => FROZEN_NOW_MS,
        other => to_num(&other),
    };
    let db = Arc::new(Mutex::new(FakeDb::from_spec(&prop(&i, "dbSpec"))));
    let logger = Rc::new(RefCell::new(BpLogger::new()));
    let cfg = config_with_defaults(Some(&prop(&i, "config")));
    let deps = ServiceDeps {
        db: Box::new(FakeDbHandle(db.clone())),
        clock: Box::new(FixedBpClock(clock_val)),
        logger: Box::new(BpLoggerHandle(logger.clone())),
        arb_bot_wallets: Some(Vec::new()),
        wait_idle: None,
        sleeper: Box::new(NoopSleeper),
        pull_ticks: None,
        factor_mode: false,
        prebuy_judge: None,
        deferred_writer: None,
        latency_tracer: None,
    };
    let mut svc = service_from_config(&cfg, deps);
    let rows_raw = prop(&i, "rows");
    let rows = if rows_raw.js_truthy() { rows_raw } else { JsVal::array(Vec::new()) };
    let result = svc.participant_profile(&rows);
    let stats = svc.stats.to_jsval();
    let out = json!({
        "result": jval(&result),
        "stats": {
            "ppAggregated": jval(&prop(&stats, "ppAggregated")),
            "ppErrors": jval(&prop(&stats, "ppErrors"))
        },
        "dbCalls": db.lock().unwrap().summary_value(),
        "logs": logger.borrow().logs_value()
    });
    Ok(out)
}

// ───────────────────────── prepareGateLayer ─────────────────────────

fn service_prepare(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let clock_val = match prop(&i, "clockMs") {
        JsVal::Number(n) => n,
        JsVal::Undefined => FROZEN_NOW_MS,
        other => to_num(&other),
    };
    let db = Arc::new(Mutex::new(FakeDb::from_spec(&prop(&i, "dbSpec"))));
    let logger = Rc::new(RefCell::new(BpLogger::new()));
    let pull_calls = Rc::new(RefCell::new(Vec::new()));
    let arb_spec = prop(&i, "arbBotSpec");
    let injected: Option<Vec<String>> = if arb_spec.js_truthy()
        && matches!(prop(&arb_spec, "mode"), JsVal::String(m) if m == "inject")
    {
        match prop(&arb_spec, "list") {
            JsVal::Array(items) => Some(
                items
                    .iter()
                    .map(|x| x.js_to_string())
                    .collect(),
            ),
            _ => Some(Vec::new()),
        }
    } else {
        None
    };
    let wait_idle: Option<Box<dyn WaitIdle>> = {
        let ws = prop(&i, "waitIdleSpec");
        if ws.js_truthy() {
            match prop(&ws, "mode") {
                JsVal::String(m) if m == "immediate" => {
                    Some(Box::new(WaitIdleStub { resolved: true }))
                }
                JsVal::String(m) if m == "false" => {
                    Some(Box::new(WaitIdleStub { resolved: true }))
                }
                JsVal::String(m) if m == "hang" => {
                    Some(Box::new(WaitIdleStub { resolved: false }))
                }
                _ => None,
            }
        } else {
            None
        }
    };
    let pull_spec = prop(&i, "pullSpec");
    let pull_mode = match prop(&pull_spec, "mode") {
        JsVal::String(s) => s,
        _ => "ok".to_string(),
    };
    let pull_ticks: Option<Box<dyn PullTicks>> = if pull_mode == "absent" {
        None
    } else {
        Some(Box::new(PullStub::from_spec(
            &pull_spec,
            pull_calls.clone(),
        )))
    };
    let cfg = config_with_defaults(Some(&prop(&i, "config")));
    let deps = ServiceDeps {
        db: Box::new(FakeDbHandle(db.clone())),
        clock: Box::new(FixedBpClock(clock_val)),
        logger: Box::new(BpLoggerHandle(logger.clone())),
        arb_bot_wallets: injected,
        wait_idle,
        sleeper: Box::new(NoopSleeper),
        pull_ticks,
        factor_mode: matches!(prop(&i, "factorMode"), JsVal::Bool(true)),
        prebuy_judge: None,
        deferred_writer: None,
        latency_tracer: None,
    };
    let mut svc = service_from_config(&cfg, deps);
    let token_address = prop(&i, "tokenAddress");
    let token_meta_raw = prop(&i, "tokenMeta");
    let token_meta = if token_meta_raw.js_truthy() {
        token_meta_raw
    } else {
        JsVal::object()
    };
    let context_raw = prop(&i, "context");
    let context = if context_raw.js_truthy() {
        context_raw
    } else {
        JsVal::object()
    };
    let opts_raw = prop(&i, "opts");
    let opts = if opts_raw.js_truthy() { opts_raw } else { JsVal::object() };
    let result = svc.prepare_gate_layer(
        &token_address,
        &token_meta,
        &context,
        &PrepareOpts::from_jsval(&opts),
    );
    let stats = svc.stats.to_jsval();
    let mut out = Map::new();
    out.insert("result".into(), jval(&result));
    out.insert("stats".into(), jval(&stats));
    out.insert("pullCalls".into(), pull_calls_value(&pull_calls));
    out.insert("dbCalls".into(), db.lock().unwrap().summary_value());
    out.insert("logs".into(), logger.borrow().logs_value());
    let compare_cheat = matches!(prop(&i, "compareCheatDerived"), JsVal::Bool(true));
    if compare_cheat && matches!(prop(&result, "ok"), JsVal::Bool(true)) {
        let pull = prop(&result, "pull");
        let rows = prop(&pull, "rows");
        let meta = prop(&result, "meta");
        let capped = prop(&pull, "capped");
        let atc_raw = prop(&pull, "anchorTickCount");
        let atc = if matches!(atc_raw, JsVal::Undefined) {
            JsVal::Number(match &rows {
                JsVal::Array(a) => a.len() as f64,
                _ => 0.0,
            })
        } else {
            atc_raw
        };
        let o = JsVal::object_pairs([
            ("capped", capped),
            ("anchorTickCount", atc),
        ]);
        let snap2 = cheat_snapshot::build_snapshot_from_rows(&rows, &meta, &o)
            .map_err(OpErr::Error)?;
        let d2 = prop(&snap2, "derived");
        let d1 = prop(&prop(&result, "snapshot"), "cheatDerived");
        let eq = jval(&d1) == jval(&d2);
        out.insert("cheatDerivedEquals".into(), Value::Bool(eq));
    }
    Ok(Value::Object(out))
}

// ───────────────────────── arbBot preload ─────────────────────────

fn service_arbbot_preload(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let clock_val = match prop(&i, "clockMs") {
        JsVal::Number(n) => n,
        JsVal::Undefined => FROZEN_NOW_MS,
        other => to_num(&other),
    };
    let db = Arc::new(Mutex::new(FakeDb::from_spec(&prop(&i, "dbSpec"))));
    let logger = Rc::new(RefCell::new(BpLogger::new()));
    let arb_spec = prop(&i, "arbBotSpec");
    let injected: Option<Vec<String>> = if arb_spec.js_truthy()
        && matches!(prop(&arb_spec, "mode"), JsVal::String(m) if m == "inject")
    {
        match prop(&arb_spec, "list") {
            JsVal::Array(items) => Some(items.iter().map(|x| x.js_to_string()).collect()),
            _ => Some(Vec::new()),
        }
    } else {
        None
    };
    let mut cfg = config_with_defaults(Some(&prop(&i, "config")));
    // harness: configWithDefaults(I.config || { enabled: true })
    let cfg_in = prop(&i, "config");
    if !cfg_in.js_truthy() {
        cfg = config_with_defaults(Some(&JsVal::object_pairs([("enabled", JsVal::Bool(true))])));
    }
    let deps = ServiceDeps {
        db: Box::new(FakeDbHandle(db.clone())),
        clock: Box::new(FixedBpClock(clock_val)),
        logger: Box::new(BpLoggerHandle(logger.clone())),
        arb_bot_wallets: injected,
        wait_idle: None,
        sleeper: Box::new(NoopSleeper),
        pull_ticks: None,
        factor_mode: false,
        prebuy_judge: None,
        deferred_writer: None,
        latency_tracer: None,
    };
    let mut svc = service_from_config(&cfg, deps);
    let set = svc.load_arb_bot_wallets().unwrap_or_default();
    let set2 = svc.load_arb_bot_wallets().unwrap_or_default();
    let mut wallets = set.clone();
    wallets.sort();
    let same_ref = set == set2;
    let stats = svc.stats.to_jsval();
    Ok(json!({
        "wallets": wallets,
        "size": set.len(),
        "sameRef": same_ref,
        "stats": jval(&stats),
        "dbCalls": db.lock().unwrap().summary_value(),
        "logs": logger.borrow().logs_value()
    }))
}

// ───────────────────────── evaluateFactorBp ─────────────────────────

fn service_evaluate_factor_bp(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let clock_val = match prop(&i, "clockMs") {
        JsVal::Number(n) => n,
        JsVal::Undefined => FROZEN_NOW_MS,
        other => to_num(&other),
    };
    let db = Arc::new(Mutex::new(FakeDb::from_spec(&prop(&i, "dbSpec"))));
    let logger = Rc::new(RefCell::new(BpLogger::new()));
    let mut cfg_entries: Vec<(String, JsVal)> = Vec::new();
    // Object.assign({enabled:true}, I.config || {})
    cfg_entries.push(("enabled".to_string(), JsVal::Bool(true)));
    let cfg_in = prop(&i, "config");
    if cfg_in.js_truthy() {
        let mut src: Vec<(String, JsVal)> = Vec::new();
        spread_js_obj(&mut src, &cfg_in);
        for (k, v) in src {
            if let Some(pos) = cfg_entries.iter().position(|(ek, _)| *ek == k) {
                cfg_entries[pos].1 = v;
            } else {
                cfg_entries.push((k, v));
            }
        }
    }
    if !cfg_entries.iter().any(|(k, _)| k == "factorCheck") {
        cfg_entries.push((
            "factorCheck".to_string(),
            JsVal::object_pairs([("enabled", JsVal::Bool(true))]),
        ));
    }
    let cfg_mid = JsVal::object_from(cfg_entries);
    let cfg = config_with_defaults(Some(&cfg_mid));

    let pull_calls = Rc::new(RefCell::new(Vec::new()));
    let deps = ServiceDeps {
        db: Box::new(FakeDbHandle(db.clone())),
        clock: Box::new(FixedBpClock(clock_val)),
        logger: Box::new(BpLoggerHandle(logger.clone())),
        arb_bot_wallets: Some(Vec::new()),
        wait_idle: None,
        sleeper: Box::new(NoopSleeper),
        pull_ticks: None,
        factor_mode: true,
        prebuy_judge: None,
        deferred_writer: None,
        latency_tracer: None,
    };
    let mut svc = service_from_config(&cfg, deps);

    let mut mapper_err_msg: Option<String> = None;
    let mut meta_err: Option<String> = None;
    let mut token_err: Option<String> = None;
    let prebuilt: JsVal;
    let pfp = prop(&i, "prebuiltFromPull");
    if pfp.js_truthy() {
        let pull_spec = prop(&pfp, "pullSpec");
        let mode = match prop(&pull_spec, "mode") {
            JsVal::String(s) => s,
            _ => "ok".to_string(),
        };
        if mode != "absent" {
            let pt: Box<dyn PullTicks> = Box::new(PullStub::from_spec(
                &pull_spec,
                pull_calls.clone(),
            ));
            svc.set_pull_ticks(Some(pt));
        }
        let ta = prop(&pfp, "tokenAddress");
        let token_address = if ta.js_truthy() {
            ta
        } else {
            let ita = prop(&i, "tokenAddress");
            if ita.js_truthy() {
                ita
            } else {
                JsVal::String(format!("0x{}", "ab".repeat(20)))
            }
        };
        let tm_raw = prop(&pfp, "tokenMeta");
        let tm = if tm_raw.js_truthy() { tm_raw } else { JsVal::object() };
        let ctx_raw = prop(&pfp, "context");
        let ctx = if ctx_raw.js_truthy() { ctx_raw } else { JsVal::object() };
        let prep = svc.prepare_gate_layer(&token_address, &tm, &ctx, &PrepareOpts::empty());
        prebuilt = prep;
    } else if prop(&i, "mapperError").js_truthy() {
        let msg = match prop(&prop(&i, "mapperError"), "message") {
            JsVal::String(s) if !s.is_empty() => s,
            _ => "buyDerived boom".to_string(),
        };
        mapper_err_msg = Some(msg);
        let token = prop(&i, "tokenAddress");
        let token = if token.js_truthy() { token } else { JsVal::str("0xtok") };
        let pull = JsVal::object_pairs([
            ("anchorTickCount", JsVal::Number(8.0)),
            ("capped", JsVal::Bool(false)),
            ("watermark", JsVal::Null),
            ("quoteToken", JsVal::Null),
            ("rows", JsVal::array(Vec::new())),
        ]);
        prebuilt = JsVal::object_pairs([
            ("token", token),
            ("meta", JsVal::object_pairs([("symbol", JsVal::str("TST"))])),
            ("pull", pull),
            ("snapshot", JsVal::object()),
        ]);
    } else if matches!(prop(&i, "chainError"), JsVal::String(s) if s == "meta_getter") {
        meta_err = Some(match prop(&i, "chainErrorMessage") {
            JsVal::String(s) if !s.is_empty() => s,
            _ => "chain boom".to_string(),
        });
        let token = prop(&i, "tokenAddress");
        let token = if token.js_truthy() { token } else { JsVal::str("0xtok") };
        prebuilt = JsVal::object_pairs([("token", token)]);
    } else if matches!(prop(&i, "chainError"), JsVal::String(s) if s == "token_getter") {
        token_err = Some(match prop(&i, "chainErrorMessage") {
            JsVal::String(s) if !s.is_empty() => s,
            _ => "chain boom".to_string(),
        });
        prebuilt = JsVal::object();
    } else if has_own(&i, "prebuiltNull") && prop(&i, "prebuiltNull").js_truthy() {
        prebuilt = JsVal::Null;
    } else {
        prebuilt = prop(&i, "prebuilt");
    }

    let context = prop(&i, "context");
    let opts = prop(&i, "opts");
    let mut mapper_fn = |_answers: &JsVal, _snapshot: &JsVal| -> Result<JsVal, BpError> {
        Err(BpError::error(
            mapper_err_msg.clone().unwrap_or_else(|| "buyDerived boom".to_string()),
        ))
    };
    let mut hooks = EvalBpHooks {
        mapper: if mapper_err_msg.is_some() {
            Some(&mut mapper_fn as &mut dyn FnMut(&JsVal, &JsVal) -> Result<JsVal, BpError>)
        } else {
            None
        },
        prebuilt_meta_error: meta_err.as_deref(),
        prebuilt_token_error: token_err.as_deref(),
    };
    let result = svc.evaluate_factor_bp_hooked(&prebuilt, &context, &opts, &mut hooks);
    let result_val = match result {
        Ok(v) => v,
        Err(e) => return Err(jerr(e)),
    };
    if matches!(prop(&opts, "deferWriteRow"), JsVal::Bool(true)) {
        // Harness mirrors JS `await setImmediate x2` wait for background write completion.
        svc.flush_deferred_writes();
    }
    let stats = svc.stats.to_jsval();
    let version = svc.version();
    let out = json!({
        "result": jval(&result_val),
        "stats": jval(&stats),
        "version": jval(&version),
        "insertedRows": db.lock().unwrap().inserted_rows(),
        "dbCalls": db.lock().unwrap().summary_value(),
        "logs": logger.borrow().logs_value()
    });
    Ok(out)
}

// ───────────────────────── evaluateFactorPreBuy ─────────────────────────

struct JudgeStub {
    mode: String,
    verdict: JsVal,
    error_message: String,
    calls: Rc<RefCell<Vec<JsVal>>>,
    snapshots: Rc<RefCell<Vec<JsVal>>>,
}

impl FactorPreBuyJudge for JudgeStub {
    fn judge(&mut self, snapshot: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
        self.calls.borrow_mut().push(opts.clone());
        self.snapshots.borrow_mut().push(snapshot.clone());
        if self.mode == "throw" {
            Err(self.error_message.clone())
        } else {
            Ok(self.verdict.clone())
        }
    }
}

fn snap_summary(snap: &JsVal) -> JsVal {
    if !snap.js_truthy() {
        return JsVal::Null;
    }
    let bd_raw = prop(snap, "buyDerived");
    let bd = if bd_raw.js_truthy() { bd_raw } else { JsVal::object() };
    let cd_raw = prop(snap, "cheatDerived");
    let cd = if cd_raw.js_truthy() { cd_raw } else { JsVal::object() };
    let ticks_v = prop(snap, "ticks");
    let ticks: Vec<JsVal> = match &ticks_v {
        JsVal::Array(a) => a
            .iter()
            .map(|t| {
                JsVal::object_pairs([
                    ("dt", prop(t, "dt")),
                    ("side", prop(t, "side")),
                    ("bnb", prop(t, "bnb")),
                    ("tok", prop(t, "tok")),
                    ("priceBnb", prop(t, "priceBnb")),
                    ("wallet", prop(t, "wallet")),
                    ("block", prop(t, "block")),
                ])
            })
            .collect(),
        _ => Vec::new(),
    };
    let w60_raw = prop(&bd, "win");
    let w60 = if w60_raw.js_truthy() {
        prop(&w60_raw, "60")
    } else {
        JsVal::Undefined
    };
    let (win60_buy, win60_sell) = if w60.js_truthy() {
        (prop(&w60, "buyBnb"), prop(&w60, "sellBnb"))
    } else {
        (JsVal::Null, JsVal::Null)
    };
    let ft = prop(&bd, "famousTraces");
    let famous_follow = if ft.js_truthy() {
        nullish_coalesce(&prop(&ft, "famousFollowBnb"), JsVal::Null)
    } else {
        JsVal::Null
    };
    let nc = |v: &JsVal, k: &str| nullish_coalesce(&prop(v, k), JsVal::Null);
    JsVal::object_pairs([
        ("tokenMeta", prop(snap, "tokenMeta")),
        ("anchor", prop(snap, "anchor")),
        ("capped", prop(snap, "capped")),
        ("dtBase", prop(snap, "dtBase")),
        ("ticks", JsVal::array(ticks)),
        (
            "bd",
            JsVal::object_pairs([
                ("tokenAgeSec", nc(&bd, "tokenAgeSec")),
                ("spanSec", nc(&bd, "spanSec")),
                ("totalVolumeBnb", nc(&bd, "totalVolumeBnb")),
                ("holdersNow", nc(&bd, "holdersNow")),
                ("holdersDelta60", nc(&bd, "holdersDelta60")),
                ("launchPriceBnb", nc(&bd, "launchPriceBnb")),
                ("currentVsLaunchPct", nc(&bd, "currentVsLaunchPct")),
                ("mcapBnb", nc(&bd, "mcapBnb")),
                ("firstBuyBnb", nc(&bd, "firstBuyBnb")),
                ("firstBuySharePct", nc(&bd, "firstBuySharePct")),
                ("firstBuyWallet", nc(&bd, "firstBuyWallet")),
                ("win60BuyBnb", win60_buy),
                ("win60SellBnb", win60_sell),
                ("arbBotHoldCircPct", nc(&bd, "arbBotHoldCircPct")),
                ("arbBotHolderN", nc(&bd, "arbBotHolderN")),
                ("oversellBnb", nc(&bd, "oversellBnb")),
                ("oversellerN", nc(&bd, "oversellerN")),
                ("famousFollowBnb", famous_follow),
            ]),
        ),
        (
            "cd",
            JsVal::object_pairs([
                ("totalBuyBnb", nc(&cd, "totalBuyBnb")),
                ("totalSellBnb", nc(&cd, "totalSellBnb")),
                ("buyN", nc(&cd, "buyN")),
                ("sellN", nc(&cd, "sellN")),
                ("activityLevel", nc(&cd, "activityLevel")),
                ("walletCount", nc(&cd, "walletCount")),
            ]),
        ),
        ("signalInfo", prop(snap, "signalInfo")),
        ("cheatBurst", prop(snap, "cheatBurst")),
    ])
}

fn service_evaluate_factor_pre_buy(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let clock_val = match prop(&i, "clockMs") {
        JsVal::Number(n) => n,
        JsVal::Undefined => FROZEN_NOW_MS,
        other => to_num(&other),
    };
    let db = Arc::new(Mutex::new(FakeDb::from_spec(&prop(&i, "dbSpec"))));
    let logger = Rc::new(RefCell::new(BpLogger::new()));
    let pull_calls = Rc::new(RefCell::new(Vec::new()));
    let arb_spec = prop(&i, "arbBotSpec");
    let injected: Option<Vec<String>> = if arb_spec.js_truthy()
        && matches!(prop(&arb_spec, "mode"), JsVal::String(m) if m == "inject")
    {
        match prop(&arb_spec, "list") {
            JsVal::Array(items) => Some(items.iter().map(|x| x.js_to_string()).collect()),
            _ => Some(Vec::new()),
        }
    } else {
        None
    };
    let wait_idle: Option<Box<dyn WaitIdle>> = {
        let ws = prop(&i, "waitIdleSpec");
        if ws.js_truthy() {
            match prop(&ws, "mode") {
                JsVal::String(m) if m == "immediate" => {
                    Some(Box::new(WaitIdleStub { resolved: true }))
                }
                JsVal::String(m) if m == "false" => {
                    Some(Box::new(WaitIdleStub { resolved: true }))
                }
                JsVal::String(m) if m == "hang" => {
                    Some(Box::new(WaitIdleStub { resolved: false }))
                }
                _ => None,
            }
        } else {
            None
        }
    };
    let calls = Rc::new(RefCell::new(Vec::new()));
    let snapshots = Rc::new(RefCell::new(Vec::new()));
    let jm = match prop(&i, "judgeMode") {
        JsVal::String(s) if !s.is_empty() => s,
        _ => "verdict".to_string(),
    };
    let error_message = match prop(&i, "judgeErrorMessage") {
        JsVal::String(s) if !s.is_empty() => s,
        _ => "judge boom".to_string(),
    };
    let verdict = if has_own(&i, "judgeVerdict") {
        prop(&i, "judgeVerdict")
    } else {
        JsVal::object_pairs([
            ("pass", JsVal::Bool(true)),
            ("reason", JsVal::str("ok")),
            ("version", JsVal::str("FP1")),
        ])
    };
    if jm != "verdict" && jm != "throw" {
        return Err(OpErr::Error(format!("harness: 未知 judgeMode {}", jm)));
    }
    let cfg = config_with_defaults(Some(&prop(&i, "config")));
    let deps = ServiceDeps {
        db: Box::new(FakeDbHandle(db.clone())),
        clock: Box::new(FixedBpClock(clock_val)),
        logger: Box::new(BpLoggerHandle(logger.clone())),
        arb_bot_wallets: injected,
        wait_idle,
        sleeper: Box::new(NoopSleeper),
        pull_ticks: None,
        factor_mode: false,
        prebuy_judge: Some(Box::new(JudgeStub {
            mode: jm.clone(),
            verdict,
            error_message,
            calls: calls.clone(),
            snapshots: snapshots.clone(),
        })),
        deferred_writer: None,
        latency_tracer: None,
    };
    let mut svc = service_from_config(&cfg, deps);
    let mut opts_entries: Vec<(String, JsVal)> = Vec::new();
    let opts_in = prop(&i, "opts");
    if opts_in.js_truthy() {
        spread_js_obj(&mut opts_entries, &opts_in);
    }
    let set_opt = |entries: &mut Vec<(String, JsVal)>, k: &str, v: JsVal| {
        if let Some(pos) = entries.iter().position(|(ek, _)| ek == k) {
            entries[pos].1 = v;
        } else {
            entries.push((k.to_string(), v));
        }
    };
    if has_own(&i, "prebuilt") {
        let pb = prop(&i, "prebuilt");
        set_opt(&mut opts_entries, "prebuilt", pb);
    } else if prop(&i, "prebuiltFromPull").js_truthy() {
        let pfp = prop(&i, "prebuiltFromPull");
        let pspec_raw = prop(&pfp, "pullSpec");
        let pspec = if pspec_raw.js_truthy() {
            pspec_raw
        } else {
            let rows_raw = prop(&pfp, "rows");
            let rows = if rows_raw.js_truthy() {
                rows_raw
            } else {
                JsVal::array(Vec::new())
            };
            JsVal::object_pairs([
                ("mode", JsVal::str("ok")),
                ("rows", rows),
            ])
        };
        let pmode_absent = matches!(prop(&pspec, "mode"), JsVal::String(ref s) if s == "absent");
        if !pmode_absent {
            svc.set_pull_ticks(Some(Box::new(PullStub::from_spec(
                &pspec,
                pull_calls.clone(),
            ))));
        }
        let ta = prop(&pfp, "tokenAddress");
        let token_address = if ta.js_truthy() {
            ta
        } else {
            let ita = prop(&i, "tokenAddress");
            if ita.js_truthy() {
                ita
            } else {
                JsVal::String(format!("0x{}", "ab".repeat(20)))
            }
        };
        let tm_raw = prop(&pfp, "tokenMeta");
        let tm = if tm_raw.js_truthy() {
            tm_raw
        } else {
            let itm = prop(&i, "tokenMeta");
            if itm.js_truthy() { itm } else { JsVal::object() }
        };
        let ctx_raw = prop(&pfp, "context");
        let ctx = if ctx_raw.js_truthy() {
            ctx_raw
        } else {
            let ic = prop(&i, "context");
            if ic.js_truthy() { ic } else { JsVal::object() }
        };
        let prep = svc.prepare_gate_layer(&token_address, &tm, &ctx, &PrepareOpts::empty());
        set_opt(&mut opts_entries, "prebuilt", prep);
        svc.set_pull_ticks(None);
    }
    let pull_spec = prop(&i, "pullSpec");
    if !matches!(pull_spec, JsVal::Undefined) {
        let mode_absent = matches!(prop(&pull_spec, "mode"), JsVal::String(ref s) if s == "absent");
        if !mode_absent {
            svc.set_pull_ticks(Some(Box::new(PullStub::from_spec(
                &pull_spec,
                pull_calls.clone(),
            ))));
        }
    }
    let opts = JsVal::object_from(opts_entries);
    let token_address = prop(&i, "tokenAddress");
    let tm_raw = prop(&i, "tokenMeta");
    let token_meta = if tm_raw.js_truthy() { tm_raw } else { JsVal::object() };
    let ctx_raw = prop(&i, "context");
    let context = if ctx_raw.js_truthy() { ctx_raw } else { JsVal::object() };
    let result = svc
        .evaluate_factor_pre_buy(&token_address, &token_meta, &context, &opts)
        .map_err(jerr)?;
    let stats = svc.stats.to_jsval();
    let calls_v = calls.borrow().clone();
    let snaps_v = snapshots.borrow().clone();
    let summary = if snaps_v.is_empty() {
        JsVal::Null
    } else {
        snap_summary(&snaps_v[0])
    };
    let out = json!({
        "result": jval(&result),
        "stats": jval(&stats),
        "judgeCalls": jnum(calls_v.len() as f64),
        "judgeOpts": jval(&JsVal::array(calls_v)),
        "snapshotSummary": jval(&summary),
        "pullCalls": pull_calls_value(&pull_calls),
        "dbCalls": db.lock().unwrap().summary_value(),
        "logs": logger.borrow().logs_value(),
    });
    Ok(out)
}

// ───────────────────────── gate layer ops ─────────────────────────

fn gate_resolve_activation(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let policy = prop(&i, "policy");
    Ok(jval(&resolve_activation_val(&policy)))
}

fn gate_usage_op(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let activation = prop(&i, "activation");
    Ok(jval(&gate_usage_val(&activation)))
}

fn gate_bp_plan(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    Ok(jval(&gate_layer_bp_plan(&i)))
}

fn gate_decide(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    decide_gate_layer(&i).map(|v| jval(&v)).map_err(jerr)
}

fn gate_rows(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    build_gate_layer_rows(&i).map(|v| jval(&v)).map_err(jerr)
}

fn gate_summarize(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let rows = prop(&i, "rows");
    let primary = prop(&i, "primary");
    Ok(jval(&summarize_gate_layer(&rows, &primary)))
}

fn gate_section(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    Ok(jval(&build_gate_layer_section(&i)))
}

fn gate_stuffing_eq(input_raw: &Value) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let bp = prop(&i, "bp");
    Ok(jval(&stuffing_eq_wallets(&bp)))
}

// ───────────────────────── judges ─────────────────────────

fn judges_op(input_raw: &Value, f: fn(&JsVal) -> JsVal) -> Result<Value, OpErr> {
    let i = js(input_raw.clone());
    let bd = prop(&i, "bd");
    Ok(jval(&f(&bd)))
}

// ───────────────────────── manual anchors ref ─────────────────────────

fn manual_anchors_ref() -> Result<Value, OpErr> {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../../");
    let rel = "scripts/buy-point/data/manual-anchors.json";
    let abs = root.join(rel);
    let raw = fs::read_to_string(&abs).map_err(|e| OpErr::Error(format!("read anchors: {e}")))?;
    let data: Value = serde_json::from_str(&raw).map_err(|e| OpErr::Error(format!("parse anchors: {e}")))?;
    let anchors: Vec<&Value> = data
        .get("anchors")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    let key_of = |v: Option<&Value>| -> String {
        match v {
            None | Some(Value::Null) => "null".to_string(),
            Some(Value::String(s)) => s.clone(),
            Some(Value::Bool(b)) => b.to_string(),
            Some(Value::Number(n)) => n.as_f64().map(|x| num_str(x)).unwrap_or_else(|| n.to_string()),
            Some(other) => other.to_string(),
        }
    };
    let count_by = |f: &dyn Fn(&Value) -> Option<Value>| -> Map<String, Value> {
        let mut m = Map::new();
        for a in anchors.iter() {
            let key = key_of(f(a).as_ref());
            let cur = m.get(&key).and_then(|v| v.as_f64()).unwrap_or(0.0);
            m.insert(key, Value::Number(serde_json::Number::from((cur + 1.0) as i64)));
        }
        m
    };
    let kind_counts = count_by(&|a| a.get("kind").cloned());
    let expect_bucket_counts = count_by(&|a| {
        a.get("expect").and_then(|e| e.get("bucket")).cloned()
    });
    let model_of = |a: &Value| -> Option<Value> {
        let m = a.get("model").filter(|v| js_truthy_value(&Some(v)));
        if m.is_some() {
            return m.cloned();
        }
        a.get("expect")
            .and_then(|e| e.get("model"))
            .filter(|v| js_truthy_value(&Some(v)))
            .cloned()
    };
    let model_anchors: Vec<&Value> = anchors
        .iter()
        .filter(|a| matches!(model_of(a), Some(Value::Object(_))))
        .copied()
        .collect();
    let mut qv_counts = Map::new();
    for a in model_anchors.iter() {
        let q = model_of(a).and_then(|m| m.get("questionVersion").cloned());
        let key = match q {
            None => "undefined".to_string(),
            Some(Value::Null) => "null".to_string(),
            Some(Value::String(s)) => s,
            Some(other) => other.to_string(),
        };
        let cur = qv_counts.get(&key).and_then(|v| v.as_f64()).unwrap_or(0.0);
        qv_counts.insert(key, Value::Number(serde_json::Number::from((cur + 1.0) as i64)));
    }
    let entry_shape_anchors: Vec<Value> = anchors
        .iter()
        .filter(|a| {
            a.get("expect")
                .and_then(|e| e.as_object())
                .map(|o| o.contains_key("entryShape"))
                .unwrap_or(false)
        })
        .map(|a| {
            json!({
                "anchorId": a.get("anchorId").cloned().unwrap_or(Value::Null),
                "kind": a.get("kind").cloned().unwrap_or(Value::Null),
                "expect": a.get("expect").cloned().unwrap_or(Value::Null)
            })
        })
        .collect();
    let edge_ids = ["BPA-007", "BPA-045", "BPA-073", "BPA-079", "BPA-085", "BPA-086", "BPA-087"];
    let edge_anchors: Vec<Value> = anchors
        .iter()
        .filter(|a| {
            a.get("anchorId")
                .and_then(|v| v.as_str())
                .map(|s| edge_ids.contains(&s))
                .unwrap_or(false)
        })
        .map(|a| {
            json!({
                "anchorId": a.get("anchorId").cloned().unwrap_or(Value::Null),
                "kind": a.get("kind").cloned().unwrap_or(Value::Null),
                "tokenAddress": a.get("tokenAddress").cloned().unwrap_or(Value::Null),
                "locator": a.get("locator").cloned().unwrap_or(Value::Null),
                "expect": a.get("expect").cloned().unwrap_or(Value::Null),
                "model": model_of(a).unwrap_or(Value::Null)
            })
        })
        .collect();
    let sample: Vec<Value> = anchors
        .iter()
        .take(5)
        .map(|a| a.get("anchorId").cloned().unwrap_or(Value::Null))
        .collect();
    Ok(json!({
        "file": rel,
        "bytes": raw.len(),
        "sha256": sha256_hex(raw.as_bytes()),
        "version": data.get("version").cloned().unwrap_or(Value::Null),
        "case": data.get("case").cloned().unwrap_or(Value::Null),
        "anchorCount": anchors.len(),
        "kindCounts": Value::Object(kind_counts),
        "expectBucketCounts": Value::Object(expect_bucket_counts),
        "modelAnchorCount": model_anchors.len(),
        "questionVersionCounts": Value::Object(qv_counts),
        "entryShapeAnchors": entry_shape_anchors,
        "edgeAnchors": edge_anchors,
        "anchorIdOrderSample": sample
    }))
}
