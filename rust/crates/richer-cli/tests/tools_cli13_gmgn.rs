//! M3-T7 GMGN tools parity + unit tests:
//! - `gmgn_client`: URL/Normal-Auth, error mapping, rate-limit retry (≤5000ms,
//!   max 1 retry, same URL/auth), non-JSON/transport/other errors.
//! - `gmgn_wallet_profiles` / `gmgn_token_forensics`: JS oracle fixtures
//!   (`gmgn_wallet_profiles.json` 31 cases / `gmgn_token_forensics.json` 25
//!   cases) under fake PostgREST + scripted API provider; row constructor /
//!   missing-table matcher units.
//!
//! Zero real DB / network / API key.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_analysis::jstime::date_ms_of;
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::FixedClock;
use richer_cli::gmgn_client::{
    form_encode, rate_limit_retry_delay_ms, GmgnClient, GmgnError, GmgnHttpRequest,
    GmgnHttpResponse, GmgnHttpTransport, Sleeper, UuidSource, WalletStatsProvider,
    GMGNAPIError, WALLET_STATS_PATH,
};
use richer_cli::gmgn_token_forensics::{
    fetch_miss_row, run_gmgn_token_forensics, GmgnForensicsEnv, GmgnForensicsGateway,
};
use richer_cli::gmgn_wallet_profiles::{
    api_row, is_empty_row, matches_missing_table, run_build_gmgn_wallet_profiles_with_args,
    wallet_of, GmgnProfilesEnv, GmgnProfilesGateway, ProfilesTicksQuery,
};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => a.iter().cloned().collect(),
        _ => Vec::new(),
    }
}

fn str_of(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => s.clone(),
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Null => "null".to_string(),
        other => other.js_to_string(),
    }
}

fn cmp_values(av: &JsVal, bv: &JsVal, col: &str) -> f64 {
    if col == "id" || col == "bnb_amount" {
        return av.js_to_number() - bv.js_to_number();
    }
    if col == "block_time" {
        return date_ms_of(av) - date_ms_of(bv);
    }
    let sa = av.js_to_string();
    let sb = bv.js_to_string();
    if sa < sb {
        -1.0
    } else if sa > sb {
        1.0
    } else {
        0.0
    }
}

fn filter_rows(rows: &mut Vec<JsVal>, filters: &[JsVal]) {
    rows.retain(|r| {
        for f in filters {
            let op = str_of(&prop(f, "op"));
            let col = str_of(&prop(f, "col"));
            let val = prop(f, "val");
            let rv = prop(r, &col);
            let ok = match op.as_str() {
                "in" => {
                    let vals = as_array(&val);
                    vals.iter().any(|v| v.js_to_string() == rv.js_to_string())
                }
                "eq" => rv.js_to_string() == val.js_to_string(),
                "gt" => cmp_values(&rv, &val, &col) > 0.0,
                "gte" => cmp_values(&rv, &val, &col) >= 0.0,
                _ => true,
            };
            if !ok {
                return false;
            }
        }
        true
    });
}

fn sort_rows(rows: &mut Vec<JsVal>, col: &str, ascending: bool) {
    let mut indexed: Vec<JsVal> = rows.clone();
    enriched_sort(&mut indexed, col, ascending);
    *rows = indexed;
}

fn enriched_sort(rows: &mut Vec<JsVal>, col: &str, ascending: bool) {
    let mut paired: Vec<(JsVal, usize)> = rows
        .drain(..)
        .enumerate()
        .map(|(i, r)| (r, i))
        .collect();
    paired.sort_by(|(a, ia), (b, ib)| {
        let c = cmp_values(&prop(a, col), &prop(b, col), col);
        let d = if ascending { c } else { -c };
        if d.is_nan() || d == 0.0 {
            ia.cmp(ib)
        } else if d < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    rows.extend(paired.into_iter().map(|(r, _)| r));
}

fn project(row: &JsVal, cols: &[&str]) -> JsVal {
    JsVal::object_pairs(cols.iter().map(|c| {
        let mut v = prop(row, c);
        if matches!(v, JsVal::Undefined) {
            v = JsVal::Null;
        }
        ((*c).to_string(), v)
    }))
}

#[derive(Default)]
struct GwCapture {
    queries: Vec<JsVal>,
    upserts: Vec<JsVal>,
    upsert_calls: Vec<JsVal>,
}

fn push_query(cap: &Rc<RefCell<GwCapture>>, table: &str, columns: &str, filters: Vec<JsVal>, order: JsVal, limit: JsVal, range: JsVal) {
    cap.borrow_mut().queries.push(JsVal::object_pairs([
        ("table", JsVal::str(table)),
        ("columns", JsVal::str(columns)),
        ("filters", JsVal::array(filters)),
        ("order", order),
        ("limit", limit),
        ("range", range),
    ]));
}

fn f_in(col: &str, vals: Vec<&str>) -> JsVal {
    JsVal::object_pairs([
        ("op", JsVal::str("in")),
        ("col", JsVal::str(col)),
        ("val", JsVal::array(vals.into_iter().map(JsVal::str).collect())),
    ])
}

fn f_cmp(op: &str, col: &str, val: JsVal) -> JsVal {
    JsVal::object_pairs([
        ("op", JsVal::str(op)),
        ("col", JsVal::str(col)),
        ("val", val),
    ])
}

fn failure_for(
    failures: &JsVal,
    counts: &mut HashMap<String, usize>,
    kind: &str,
) -> Option<String> {
    let f = prop(failures, kind);
    if f.is_nullish() {
        return None;
    }
    let c = counts.entry(kind.to_string()).or_insert(0);
    *c += 1;
    let at = prop(&f, "atCalls");
    if let JsVal::Array(list) = &at {
        let hit = list
            .iter()
            .any(|v| matches!(v, JsVal::Number(n) if *n == *c as f64));
        if !hit {
            return None;
        }
    }
    let msg = prop(&f, "message");
    if msg.is_nullish() {
        Some("injected failure".to_string())
    } else {
        Some(msg.js_to_string())
    }
}

struct FakeProfilesGw {
    ticks: Vec<JsVal>,
    profiles: Vec<JsVal>,
    failures: JsVal,
    counts: HashMap<String, usize>,
    cap: Rc<RefCell<GwCapture>>,
}

impl GmgnProfilesGateway for FakeProfilesGw {
    fn probe_table(&mut self) -> Result<Vec<JsVal>, String> {
        push_query(
            &self.cap,
            "gmgn_wallet_profiles",
            "buy_count",
            Vec::new(),
            JsVal::Null,
            JsVal::Number(1.0),
            JsVal::Null,
        );
        if let Some(msg) = failure_for(&self.failures, &mut self.counts, "probe") {
            return Err(msg);
        }
        let mut rows = self.profiles.clone();
        rows.truncate(1);
        Ok(rows.iter().map(|r| project(r, &["buy_count"])).collect())
    }

    fn ticks_page(&mut self, q: &ProfilesTicksQuery) -> Result<Vec<JsVal>, String> {
        let mut filters = vec![
            f_in("trade_type", vec!["buy", "sell"]),
            f_cmp("gte", "bnb_amount", JsVal::Number(q.min_bnb)),
        ];
        if q.since_id > 0.0 {
            filters.push(f_cmp("gte", "id", JsVal::Number(q.since_id)));
        } else {
            filters.push(f_cmp("gt", "block_time", JsVal::str(&q.since_iso)));
        }
        if let Some(after) = q.after_id {
            filters.push(f_cmp("gt", "id", JsVal::Number(after)));
        }
        push_query(
            &self.cap,
            "wss_price_ticks",
            "id,token_address,sender_address,trader_address,bnb_amount",
            filters.clone(),
            JsVal::object_pairs([("col", JsVal::str("id")), ("ascending", JsVal::Bool(true))]),
            JsVal::Number(q.page_size as f64),
            JsVal::Null,
        );
        if let Some(msg) = failure_for(&self.failures, &mut self.counts, "ticksPage") {
            return Err(msg);
        }
        let mut rows = self.ticks.clone();
        filter_rows(&mut rows, &filters);
        sort_rows(&mut rows, "id", true);
        rows.truncate(q.page_size);
        Ok(rows
            .iter()
            .map(|r| {
                project(
                    r,
                    &[
                        "id",
                        "token_address",
                        "sender_address",
                        "trader_address",
                        "bnb_amount",
                    ],
                )
            })
            .collect())
    }

    fn existing_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        push_query(
            &self.cap,
            "gmgn_wallet_profiles",
            "address,fetched_at,fetch_count",
            vec![JsVal::object_pairs([
                ("op", JsVal::str("in")),
                ("col", JsVal::str("address")),
                (
                    "val",
                    JsVal::array(batch.iter().map(|s| JsVal::str(s)).collect()),
                ),
            ])],
            JsVal::Null,
            JsVal::Null,
            JsVal::Null,
        );
        if let Some(msg) = failure_for(&self.failures, &mut self.counts, "existing") {
            return Err(msg);
        }
        let mut rows = self.profiles.clone();
        rows.retain(|r| batch.iter().any(|b| *b == prop(r, "address").js_to_string()));
        Ok(rows
            .iter()
            .map(|r| project(r, &["address", "fetched_at", "fetch_count"]))
            .collect())
    }

    fn upsert_profiles(&mut self, batch: &[JsVal]) -> Result<(), String> {
        let fail_msg = failure_for(&self.failures, &mut self.counts, "upsert");
        let failed = fail_msg.is_some();
        self.cap.borrow_mut().upsert_calls.push(JsVal::object_pairs([
            ("table", JsVal::str("gmgn_wallet_profiles")),
            ("rows", JsVal::Number(batch.len() as f64)),
            ("onConflict", JsVal::str("address")),
            ("failed", JsVal::Bool(failed)),
        ]));
        if let Some(msg) = fail_msg {
            return Err(msg);
        }
        self.cap.borrow_mut().upserts.extend(batch.iter().cloned());
        Ok(())
    }
}

struct FakeForensicsGw {
    events_rows: Vec<JsVal>,
    ticks: Vec<JsVal>,
    profiles: Vec<JsVal>,
    failures: JsVal,
    counts: HashMap<String, usize>,
    cap: Rc<RefCell<GwCapture>>,
}

impl GmgnForensicsGateway for FakeForensicsGw {
    fn events(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let filters = vec![f_cmp("eq", "token_address", JsVal::str(token))];
        push_query(
            &self.cap,
            "wss_events",
            "kind,block_time,payload,platform",
            filters.clone(),
            JsVal::Null,
            JsVal::Number(10.0),
            JsVal::Null,
        );
        if let Some(msg) = failure_for(&self.failures, &mut self.counts, "events") {
            return Err(msg);
        }
        let mut rows = self.events_rows.clone();
        filter_rows(&mut rows, &filters);
        rows.truncate(10);
        Ok(rows
            .iter()
            .map(|r| project(r, &["kind", "block_time", "payload", "platform"]))
            .collect())
    }

    fn ticks_page(&mut self, token: &str, from: usize, to: usize) -> Result<Vec<JsVal>, String> {
        let filters = vec![f_cmp("eq", "token_address", JsVal::str(token))];
        push_query(
            &self.cap,
            "wss_price_ticks",
            "block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb",
            filters.clone(),
            JsVal::object_pairs([("col", JsVal::str("block_time")), ("ascending", JsVal::Bool(true))]),
            JsVal::Null,
            JsVal::array(vec![JsVal::Number(from as f64), JsVal::Number(to as f64)]),
        );
        if let Some(msg) = failure_for(&self.failures, &mut self.counts, "ticksPage") {
            return Err(msg);
        }
        let mut rows = self.ticks.clone();
        filter_rows(&mut rows, &filters);
        sort_rows(&mut rows, "block_time", true);
        let filtered: Vec<JsVal> = if from >= rows.len() {
            Vec::new()
        } else {
            let end = (to + 1).min(rows.len());
            rows[from..end].to_vec()
        };
        Ok(filtered
            .iter()
            .map(|r| {
                project(
                    r,
                    &[
                        "block_time",
                        "trade_type",
                        "sender_address",
                        "trader_address",
                        "bnb_amount",
                        "price_bnb",
                    ],
                )
            })
            .collect())
    }

    fn profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        push_query(
            &self.cap,
            "gmgn_wallet_profiles",
            "address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec",
            vec![JsVal::object_pairs([
                ("op", JsVal::str("in")),
                ("col", JsVal::str("address")),
                (
                    "val",
                    JsVal::array(batch.iter().map(|s| JsVal::str(s)).collect()),
                ),
            ])],
            JsVal::Null,
            JsVal::Null,
            JsVal::Null,
        );
        if let Some(msg) = failure_for(&self.failures, &mut self.counts, "profiles") {
            return Err(msg);
        }
        let mut rows = self.profiles.clone();
        rows.retain(|r| batch.iter().any(|b| *b == prop(r, "address").js_to_string()));
        Ok(rows
            .iter()
            .map(|r| {
                project(
                    r,
                    &[
                        "address",
                        "tags",
                        "created_at_sec",
                        "token_num",
                        "realized_profit",
                        "winrate",
                        "last_active_sec",
                    ],
                )
            })
            .collect())
    }

    fn upsert_profile(&mut self, row: &JsVal) -> Result<(), String> {
        let fail_msg = failure_for(&self.failures, &mut self.counts, "upsert");
        let failed = fail_msg.is_some();
        self.cap.borrow_mut().upsert_calls.push(JsVal::object_pairs([
            ("table", JsVal::str("gmgn_wallet_profiles")),
            ("rows", JsVal::Number(1.0)),
            ("onConflict", JsVal::str("address")),
            ("failed", JsVal::Bool(failed)),
        ]));
        if let Some(msg) = fail_msg {
            return Err(msg);
        }
        self.cap.borrow_mut().upserts.push(row.clone());
        Ok(())
    }
}

struct FakeProvider {
    responses: JsVal,
    seq: HashMap<String, usize>,
}

impl FakeProvider {
    fn new(responses: JsVal) -> Self {
        Self {
            responses,
            seq: HashMap::new(),
        }
    }
}

impl WalletStatsProvider for FakeProvider {
    fn get_wallet_stats(
        &mut self,
        _chain: &str,
        wallet: &str,
        _period: &str,
    ) -> Result<JsVal, GmgnError> {
        let mut raw = prop(&self.responses, wallet);
        if matches!(raw, JsVal::Undefined) {
            raw = prop(&self.responses, &wallet.to_lowercase());
        }
        let entry: JsVal = match raw {
            JsVal::Array(items) => {
                let key = wallet.to_lowercase();
                let idx = *self.seq.get(&key).unwrap_or(&0);
                self.seq.insert(key, idx + 1);
                if items.is_empty() {
                    JsVal::object_pairs([("type", JsVal::str("data")), ("data", JsVal::object())])
                } else {
                    let pos = idx.min(items.len() - 1);
                    items[pos].clone()
                }
            }
            JsVal::Undefined => {
                JsVal::object_pairs([("type", JsVal::str("data")), ("data", JsVal::object())])
            }
            other => other,
        };
        let typ = prop(&entry, "type");
        let is_data = matches!(typ, JsVal::Undefined)
            || matches!(&typ, JsVal::String(s) if s == "data");
        if !entry.js_truthy() || is_data {
            if entry.js_truthy() {
                return Ok(prop(&entry, "data"));
            }
            return Ok(JsVal::object());
        }
        let msg_v = prop(&entry, "message");
        let msg = if !msg_v.is_nullish() {
            msg_v.js_to_string()
        } else {
            let ae = prop(&entry, "apiError");
            if ae.is_nullish() {
                "api error".to_string()
            } else {
                ae.js_to_string()
            }
        };
        if matches!(&typ, JsVal::String(s) if s == "transport") {
            return Err(GmgnError::Transport(msg));
        }
        let mut api_error = prop(&entry, "apiError");
        if matches!(api_error, JsVal::Undefined) {
            api_error = JsVal::Null;
        }
        Err(GmgnError::Api(GMGNAPIError {
            message: msg,
            method: "GET".to_string(),
            path: WALLET_STATS_PATH.to_string(),
            status: Some(400.0),
            api_code: JsVal::Null,
            api_error,
            api_message: JsVal::Null,
            reset_at_unix: None,
        }))
    }
}

struct NoopSleeper;
impl Sleeper for NoopSleeper {
    fn sleep_ms(&mut self, _ms: f64) {}
}

fn env_key_of(case: &Value) -> Option<String> {
    let env_v = case.get("env").map(|v| decode_fixture(v).unwrap());
    match env_v {
        Some(v) => match prop(&v, "GMGN_API_KEY") {
            JsVal::String(s) => Some(s),
            JsVal::Undefined => None,
            JsVal::Null => None,
            other => Some(other.js_to_string()),
        },
        None => None,
    }
}

fn table(rows: &JsVal, name: &str) -> Vec<JsVal> {
    as_array(&prop(rows, name))
}

fn got_capture(
    code: i32,
    stdout: &str,
    stderr: &str,
    sleeps: &[f64],
    calls: &[richer_cli::gmgn_client::WalletStatsCall],
    cap: &GwCapture,
) -> JsVal {
    JsVal::object_pairs([
        ("exitCode", JsVal::Number(code as f64)),
        ("stdout", JsVal::str(stdout)),
        ("stderr", JsVal::str(stderr)),
        (
            "sleeps",
            JsVal::array(sleeps.iter().map(|x| JsVal::Number(*x)).collect()),
        ),
        ("queries", JsVal::array(cap.queries.clone())),
        ("upserts", JsVal::array(cap.upserts.clone())),
        ("upsertCalls", JsVal::array(cap.upsert_calls.clone())),
        (
            "apiCalls",
            JsVal::array(
                calls
                    .iter()
                    .map(|c| {
                        JsVal::object_pairs([
                            ("chain", JsVal::str(&c.chain)),
                            ("wallet", JsVal::str(&c.wallet)),
                            ("period", JsVal::str(&c.period)),
                        ])
                    })
                    .collect(),
            ),
        ),
    ])
}

fn assert_capture(case_id: &str, expected: &JsVal, got: &JsVal) {
    let cmp = CompareOptions {
        max_diffs: 10,
        ..CompareOptions::default()
    };
    for field in [
        "exitCode",
        "stdout",
        "stderr",
        "sleeps",
        "queries",
        "upserts",
        "upsertCalls",
        "apiCalls",
    ] {
        let exp = prop(expected, field);
        let g = prop(got, field);
        let diffs = compare_json(&jval(&exp), &jval(&g), &cmp);
        if !diffs.is_empty() {
            let mut msg = format!("{case_id} {field} diffs:");
            if let (JsVal::String(es), JsVal::String(gs)) = (&exp, &g) {
                let e: Vec<char> = es.chars().collect();
                let gg: Vec<char> = gs.chars().collect();
                let mut pos = 0usize;
                while pos < e.len() && pos < gg.len() && e[pos] == gg[pos] {
                    pos += 1;
                }
                let lo = pos.saturating_sub(60);
                let es_ctx: String = e[lo..(pos + 80).min(e.len())].iter().collect();
                let gs_ctx: String = gg[lo..(pos + 80).min(gg.len())].iter().collect();
                msg.push_str(&format!(
                    "\n  first-diff pos={pos}\n    js  ={:?}\n    rust={:?}",
                    es_ctx, gs_ctx
                ));
            }
            for d in diffs.iter().take(8) {
                msg.push_str(&format!(
                    "\n  path={} reason={} js={} rust={}",
                    d.path,
                    d.reason,
                    d.js.as_deref().unwrap_or("<missing>"),
                    d.rust.as_deref().unwrap_or("<missing>")
                ));
            }
            panic!("{msg}");
        }
    }
}

#[test]
fn gmgn_wallet_profiles_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("gmgn_wallet_profiles.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(doc["fixtureId"], "tools.gmgn_wallet_profiles");
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 31);
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let args: Vec<String> = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let clock_ms = case["clock"].as_f64().unwrap();
        let tables = decode_fixture(&case["tables"]).unwrap();
        let failures = match case.get("failures") {
            Some(v) => decode_fixture(v).unwrap(),
            None => JsVal::Null,
        };
        let api_responses = match case.get("apiResponses") {
            Some(v) => decode_fixture(v).unwrap(),
            None => JsVal::object(),
        };
        let cap = Rc::new(RefCell::new(GwCapture::default()));
        let gw = FakeProfilesGw {
            ticks: table(&tables, "wss_price_ticks"),
            profiles: table(&tables, "gmgn_wallet_profiles"),
            failures,
            counts: HashMap::new(),
            cap: cap.clone(),
        };
        let api = FakeProvider::new(api_responses);
        let mut env = GmgnProfilesEnv {
            clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
            sleeper: Box::new(NoopSleeper),
            gateway: Box::new(gw),
            api: Box::new(api),
            gmgn_api_key: env_key_of(case),
            stdout: String::new(),
            stderr: String::new(),
            sleeps: Vec::new(),
            api_calls: Vec::new(),
        };
        let code = run_build_gmgn_wallet_profiles_with_args(&args, &mut env);
        let expected = decode_fixture(&case["expect"]).unwrap();
        let got = got_capture(
            code,
            &env.stdout,
            &env.stderr,
            &env.sleeps,
            &env.api_calls,
            &cap.borrow(),
        );
        assert_capture(id, &expected, &got);
    }
}

#[test]
fn gmgn_token_forensics_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("gmgn_token_forensics.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(doc["fixtureId"], "tools.gmgn_token_forensics");
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 25);
    for case in cases {
        let id = case["id"].as_str().unwrap();
        let args: Vec<String> = case["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let clock_ms = case["clock"].as_f64().unwrap();
        let tables = decode_fixture(&case["tables"]).unwrap();
        let failures = match case.get("failures") {
            Some(v) => decode_fixture(v).unwrap(),
            None => JsVal::Null,
        };
        let api_responses = match case.get("apiResponses") {
            Some(v) => decode_fixture(v).unwrap(),
            None => JsVal::object(),
        };
        let cap = Rc::new(RefCell::new(GwCapture::default()));
        let gw = FakeForensicsGw {
            events_rows: table(&tables, "wss_events"),
            ticks: table(&tables, "wss_price_ticks"),
            profiles: table(&tables, "gmgn_wallet_profiles"),
            failures,
            counts: HashMap::new(),
            cap: cap.clone(),
        };
        let api = FakeProvider::new(api_responses);
        let mut env = GmgnForensicsEnv {
            clock: Rc::new(FixedClock::from_i64(clock_ms as i64)),
            sleeper: Box::new(NoopSleeper),
            gateway: Box::new(gw),
            api: Box::new(api),
            stdout: String::new(),
            stderr: String::new(),
            sleeps: Vec::new(),
            api_calls: Vec::new(),
        };
        let code = run_gmgn_token_forensics(&args, &mut env);
        let expected = decode_fixture(&case["expect"]).unwrap();
        let got = got_capture(
            code,
            &env.stdout,
            &env.stderr,
            &env.sleeps,
            &env.api_calls,
            &cap.borrow(),
        );
        assert_capture(id, &expected, &got);
    }
}

// ───────────────────────── gmgn_client unit tests ─────────────────────────

struct FakeTransport {
    responses: RefCell<VecDeque<Result<GmgnHttpResponse, String>>>,
    requests: Rc<RefCell<Vec<GmgnHttpRequest>>>,
}

impl GmgnHttpTransport for FakeTransport {
    fn request(&mut self, req: &GmgnHttpRequest) -> Result<GmgnHttpResponse, String> {
        self.requests.borrow_mut().push(req.clone());
        match self.responses.borrow_mut().pop_front() {
            Some(r) => r,
            None => Err("no scripted response".to_string()),
        }
    }
}

struct RecSleeper {
    sleeps: Rc<RefCell<Vec<f64>>>,
}
impl Sleeper for RecSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        self.sleeps.borrow_mut().push(ms);
    }
}

struct CountingUuid {
    calls: Rc<RefCell<usize>>,
}
impl UuidSource for CountingUuid {
    fn new_uuid(&mut self) -> String {
        let mut c = self.calls.borrow_mut();
        *c += 1;
        format!("11111111-2222-4333-8444-{:012}", *c)
    }
}

fn mk_client(
    base: &str,
    api_key: &str,
    timeout_ms: u64,
    now_ms: f64,
    responses: Vec<Result<GmgnHttpResponse, String>>,
) -> (
    GmgnClient,
    Rc<RefCell<Vec<GmgnHttpRequest>>>,
    Rc<RefCell<Vec<f64>>>,
    Rc<RefCell<usize>>,
) {
    let requests = Rc::new(RefCell::new(Vec::new()));
    let transport = FakeTransport {
        responses: RefCell::new(responses.into_iter().collect()),
        requests: requests.clone(),
    };
    let sleeps = Rc::new(RefCell::new(Vec::new()));
    let uuid_calls = Rc::new(RefCell::new(0));
    let client = GmgnClient::new(
        base,
        api_key,
        timeout_ms,
        Box::new(transport),
        Rc::new(FixedClock::from_i64(now_ms as i64)),
        Box::new(RecSleeper {
            sleeps: sleeps.clone(),
        }),
        Box::new(CountingUuid {
            calls: uuid_calls.clone(),
        }),
    );
    (client, requests, sleeps, uuid_calls)
}

fn resp(status: u16, headers: &[(&str, &str)], body: &str) -> GmgnHttpResponse {
    GmgnHttpResponse {
        status,
        headers: headers
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect(),
        body: body.to_string(),
    }
}

fn ok_resp(json: &str) -> Result<GmgnHttpResponse, String> {
    Ok(resp(200, &[], json))
}

#[test]
fn gmgn_client_url_normal_auth_and_request_fields() {
    let (mut client, requests, sleeps, uuid_calls) = mk_client(
        "https://openapi.gmgn.ai/",
        "test-key",
        8000,
        1767225600123.0,
        vec![ok_resp(r#"{"code":0,"data":{"buy":1,"common":{"tags":["x"]}}}"#)],
    );
    let data = client.get_wallet_stats("bsc", "0xabc", "30d").unwrap();
    assert_eq!(prop(&data, "buy").js_to_number(), 1.0);
    assert_eq!(as_array(&prop(&data, "common").prop("tags")).len(), 1);
    let reqs = requests.borrow();
    assert_eq!(reqs.len(), 1);
    let r = &reqs[0];
    assert_eq!(r.method, "GET");
    assert_eq!(r.path, "/v1/user/wallet_stats");
    assert_eq!(
        r.url,
        "https://openapi.gmgn.ai/v1/user/wallet_stats?chain=bsc&wallet_address=0xabc&period=30d&timestamp=1767225600&client_id=11111111-2222-4333-8444-000000000001"
    );
    assert_eq!(r.headers, vec![("X-APIKEY".to_string(), "test-key".to_string())]);
    assert_eq!(r.timeout_ms, 8000);
    assert!(sleeps.borrow().is_empty());
    assert_eq!(*uuid_calls.borrow(), 1);
    assert_eq!(form_encode("a b/c?~"), "a+b%2Fc%3F%7E");

    // base URL trailing slash stripped (one), timestamp floor; code string "0" succeeds
    let (mut c2, reqs2, _, _) = mk_client(
        "http://localhost:9000",
        "k",
        15000,
        1767225600999.0,
        vec![ok_resp(r#"{"code":"0","data":null}"#)],
    );
    let d2 = c2.get_wallet_stats("bsc", "0xdef", "7d").unwrap();
    assert!(matches!(d2, JsVal::Null));
    let rr = reqs2.borrow();
    assert_eq!(rr[0].timeout_ms, 15000);
    assert!(rr[0]
        .url
        .starts_with("http://localhost:9000/v1/user/wallet_stats?chain=bsc&wallet_address=0xdef&period=7d&timestamp=1767225600&client_id="));
}

#[test]
fn gmgn_client_error_mapping_messages_and_reset() {
    // 500 API error with code/error/message + reset header parsed but not appended
    let (mut client, _, _, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        1767225600000.0,
        vec![Ok(resp(
            500,
            &[("x-ratelimit-reset", "999")],
            r#"{"code":401,"error":"UNAUTHORIZED","message":"bad key"}"#,
        ))],
    );
    let err = client.get_wallet_stats("bsc", "0xa", "30d").unwrap_err();
    match &err {
        GmgnError::Api(e) => {
            assert_eq!(
                e.message,
                "GET /v1/user/wallet_stats failed: HTTP 500 code=401 error=UNAUTHORIZED message=bad key"
            );
            assert_eq!(e.method, "GET");
            assert_eq!(e.path, "/v1/user/wallet_stats");
            assert_eq!(e.status, Some(500.0));
            assert_eq!(e.api_code, JsVal::Number(401.0));
            assert_eq!(e.api_error, JsVal::String("UNAUTHORIZED".into()));
            assert_eq!(e.api_message, JsVal::String("bad key".into()));
            assert_eq!(e.reset_at_unix, Some(999.0));
        }
        other => panic!("want Api, got {other:?}"),
    }
    assert!(!err.is_rate_limit());
    assert_eq!(err.api_error(), Some("UNAUTHORIZED"));

    // code null / error empty / message null → parts omitted; reset header 0 / abc invalid
    for (hdr, expect_reset) in [("0", None), ("abc", None), ("", None), ("12.5", Some(12.0))] {
        let (mut c, _, _, _) = mk_client(
            "https://openapi.gmgn.ai",
            "k",
            8000,
            1767225600000.0,
            vec![Ok(resp(
                400,
                &[("x-ratelimit-reset", hdr)],
                r#"{"code":null,"error":"","message":null}"#,
            ))],
        );
        let e = match c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err() {
            GmgnError::Api(e) => e,
            other => panic!("want Api, got {other:?}"),
        };
        assert_eq!(e.message, "GET /v1/user/wallet_stats failed: HTTP 400");
        assert_eq!(e.api_code, JsVal::Null);
        assert_eq!(e.api_error, JsVal::String(String::new()));
        assert_eq!(e.api_message, JsVal::Null);
        assert_eq!(e.reset_at_unix, expect_reset);
    }

    // non-JSON response → non-JSON error, defaults null
    let (mut c, _, _, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        1767225600000.0,
        vec![Ok(resp(502, &[], "<html>bad gateway</html>"))],
    );
    let e = match c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err() {
        GmgnError::Api(e) => e,
        other => panic!("want Api, got {other:?}"),
    };
    assert_eq!(
        e.message,
        "GET /v1/user/wallet_stats failed: HTTP 502 (non-JSON response)"
    );
    assert_eq!(e.status, Some(502.0));
    assert_eq!(e.api_code, JsVal::Null);
    assert_eq!(e.api_error, JsVal::Null);
    assert_eq!(e.api_message, JsVal::Null);
    assert_eq!(e.reset_at_unix, None);

    // 429 reset message: ceil + max(...,0)
    let (mut c, _, _, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        1767225600500.0,
        vec![Ok(resp(
            429,
            &[("x-ratelimit-reset", "1767225606")],
            r#"{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow down"}"#,
        ))],
    );
    let e = match c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err() {
        GmgnError::Api(e) => e,
        other => panic!("want Api, got {other:?}"),
    };
    assert_eq!(
        e.message,
        "GET /v1/user/wallet_stats failed: HTTP 429 code=429 error=RATE_LIMIT_EXCEEDED message=slow down. Rate limit resets in ~6s. Repeated requests can extend the ban."
    );
    // reset in the past → ~0s (and wait = 0 + 1000 ≤ 5000 would retry, so use non-rate apiError here)
    let (mut c, _, _, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        1767225610000.0,
        vec![Ok(resp(
            429,
            &[("x-ratelimit-reset", "1767225590")],
            r#"{"code":429,"error":"OTHER","message":"x"}"#,
        ))],
    );
    let e = match c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err() {
        GmgnError::Api(e) => e,
        other => panic!("want Api, got {other:?}"),
    };
    assert!(e
        .message
        .ends_with(". Rate limit resets in ~0s. Repeated requests can extend the ban."));

    // JSON null → TypeError (not GMGNAPIError)
    let (mut c, _, _, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        1767225600000.0,
        vec![ok_resp("null")],
    );
    let e = c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err();
    assert_eq!(
        e,
        GmgnError::TypeError("Cannot read properties of null (reading 'code')".into())
    );

    // JSON array body → code undefined → error without code= part
    let (mut c, _, _, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        1767225600000.0,
        vec![ok_resp("[]")],
    );
    let e = match c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err() {
        GmgnError::Api(e) => e,
        other => panic!("want Api, got {other:?}"),
    };
    assert_eq!(e.message, "GET /v1/user/wallet_stats failed: HTTP 200");
}

#[test]
fn gmgn_client_rate_limit_retry_semantics() {
    let now = 1767225600000.0;
    let rl = |api_error: &str, reset: &str| {
        Ok(resp(
            429,
            &[("x-ratelimit-reset", reset)],
            &format!(
                r#"{{"code":429,"error":"{}","message":"slow"}}"#,
                api_error
            ),
        ))
    };
    // 4000ms wait (reset+3s - now = 3000 + buffer 1000) ≤ 5000 → one retry, same URL/auth
    let (mut c, reqs, sleeps, uuid_calls) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![
            rl("RATE_LIMIT_EXCEEDED", "1767225603"),
            ok_resp(r#"{"code":0,"data":7}"#),
        ],
    );
    let d = c.get_wallet_stats("bsc", "0xa", "30d").unwrap();
    assert_eq!(d.js_to_number(), 7.0);
    assert_eq!(reqs.borrow().len(), 2);
    assert_eq!(reqs.borrow()[0].url, reqs.borrow()[1].url);
    assert_eq!(*sleeps.borrow(), vec![4000.0]);
    assert_eq!(*uuid_calls.borrow(), 1);

    // RATE_LIMIT_BANNED accepted; boundary wait exactly 5000 (reset+4s → 4000+1000)
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![
            rl("RATE_LIMIT_BANNED", "1767225604"),
            ok_resp(r#"{"code":0,"data":8}"#),
        ],
    );
    assert!(c.get_wallet_stats("bsc", "0xa", "30d").is_ok());
    assert_eq!(reqs.borrow().len(), 2);
    assert_eq!(*sleeps.borrow(), vec![5000.0]);

    // wait 6000 > 5000 → no retry
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![
            rl("RATE_LIMIT_EXCEEDED", "1767225605"),
            ok_resp(r#"{"code":0,"data":1}"#),
        ],
    );
    let e = c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err();
    assert!(e.is_rate_limit());
    assert_eq!(reqs.borrow().len(), 1);
    assert!(sleeps.borrow().is_empty());

    // reset header missing → no retry
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![Ok(resp(
            429,
            &[],
            r#"{"code":429,"error":"RATE_LIMIT_EXCEEDED","message":"slow"}"#,
        ))],
    );
    assert!(c.get_wallet_stats("bsc", "0xa", "30d").is_err());
    assert_eq!(reqs.borrow().len(), 1);
    assert!(sleeps.borrow().is_empty());

    // past reset → wait 1000 → retry
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![
            rl("RATE_LIMIT_EXCEEDED", "1767225500"),
            ok_resp(r#"{"code":0,"data":2}"#),
        ],
    );
    assert!(c.get_wallet_stats("bsc", "0xa", "30d").is_ok());
    assert_eq!(reqs.borrow().len(), 2);
    assert_eq!(*sleeps.borrow(), vec![1000.0]);

    // second attempt fails again → returns the second error, only 1 sleep, max 2 attempts
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![
            rl("RATE_LIMIT_EXCEEDED", "1767225603"),
            rl("RATE_LIMIT_BANNED", "1767225603"),
            ok_resp(r#"{"code":0,"data":3}"#),
        ],
    );
    let e = match c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err() {
        GmgnError::Api(e) => e,
        other => panic!("want Api, got {other:?}"),
    };
    assert_eq!(e.api_error_str(), Some("RATE_LIMIT_BANNED"));
    assert_eq!(reqs.borrow().len(), 2);
    assert_eq!(*sleeps.borrow(), vec![4000.0]);

    // non-rate API error → no retry
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![
            Ok(resp(
                429,
                &[("x-ratelimit-reset", "1767225603")],
                r#"{"code":429,"error":"INTERNAL","message":"x"}"#,
            )),
            ok_resp(r#"{"code":0,"data":1}"#),
        ],
    );
    assert!(matches!(
        c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err(),
        GmgnError::Api(_)
    ));
    assert_eq!(reqs.borrow().len(), 1);
    assert!(sleeps.borrow().is_empty());

    // transport error → no retry
    let (mut c, reqs, sleeps, _) = mk_client(
        "https://openapi.gmgn.ai",
        "k",
        8000,
        now,
        vec![Err("ECONNREFUSED".to_string()), ok_resp(r#"{"code":0}"#)],
    );
    let e = c.get_wallet_stats("bsc", "0xa", "30d").unwrap_err();
    assert_eq!(e, GmgnError::Transport("ECONNREFUSED".into()));
    assert_eq!(reqs.borrow().len(), 1);
    assert!(sleeps.borrow().is_empty());

    // direct helper sanity
    let err = GMGNAPIError {
        message: "x".into(),
        method: "GET".into(),
        path: WALLET_STATS_PATH.into(),
        status: Some(429.0),
        api_code: JsVal::Number(429.0),
        api_error: JsVal::String("RATE_LIMIT_EXCEEDED".into()),
        api_message: JsVal::Null,
        reset_at_unix: Some(1767225604.0),
    };
    assert_eq!(rate_limit_retry_delay_ms(&err, 1, 2, now), Some(5000.0));
    assert_eq!(rate_limit_retry_delay_ms(&err, 2, 2, now), None);
}

#[test]
fn gmgn_profiles_api_row_semantics() {
    let now = 1767225600000.0;
    let data = JsVal::object_pairs([
        (
            "common",
            JsVal::object_pairs([
                ("tags", JsVal::array(vec![JsVal::Number(1.0), JsVal::Bool(true), JsVal::Null, JsVal::str("x"), JsVal::object()])),
                ("created_at", JsVal::Null),
                ("fund_from_address", JsVal::str("0xAbCd")),
            ]),
        ),
        (
            "pnl_stat",
            JsVal::object_pairs([("token_num", JsVal::Null), ("winrate", JsVal::str(""))]),
        ),
        ("buy", JsVal::Null),
        ("sell", JsVal::str("12")),
        ("realized_profit", JsVal::str("")),
        ("last_timestamp", JsVal::Null),
        ("native_balance_bnb", JsVal::str("abc")),
    ]);
    let row = api_row("0xaddr", &data, &JsVal::Number(3.0), "30d", now).unwrap();
    assert_eq!(prop(&row, "address").js_to_string(), "0xaddr");
    let tags = as_array(&prop(&row, "tags"));
    let tag_strs: Vec<String> = tags.iter().map(|t| t.js_to_string()).collect();
    assert_eq!(tag_strs, vec!["1", "true", "null", "x", "[object Object]"]);
    assert_eq!(prop(&row, "created_at_sec"), JsVal::Number(0.0)); // num(null) = 0
    assert_eq!(prop(&row, "fund_from_address").js_to_string(), "0xabcd");
    assert_eq!(prop(&row, "stats_period").js_to_string(), "30d");
    assert_eq!(prop(&row, "buy_count"), JsVal::Number(0.0)); // num(null) = 0
    assert_eq!(prop(&row, "sell_count"), JsVal::Number(12.0));
    assert_eq!(prop(&row, "token_num"), JsVal::Number(0.0));
    assert_eq!(prop(&row, "realized_profit"), JsVal::Number(0.0)); // "" -> 0
    assert_eq!(prop(&row, "winrate"), JsVal::Number(0.0)); // "" -> 0
    assert_eq!(prop(&row, "last_active_sec"), JsVal::Number(0.0));
    assert_eq!(prop(&row, "native_balance_bnb"), JsVal::Null); // "abc" -> null
    assert_eq!(prop(&row, "fetched_at").js_to_string(), "2026-01-01T00:00:00.000Z");
    assert_eq!(prop(&row, "fetch_count"), JsVal::Number(4.0));
    assert!(!is_empty_row(&row));

    // undefined fields → null; non-array tags → []; empty fund → null
    let data2 = JsVal::object_pairs([
        ("common", JsVal::object_pairs([("tags", JsVal::str("nope")), ("fund_from_address", JsVal::str(""))])),
        ("pnl_stat", JsVal::object()),
    ]);
    let row2 = api_row("0xa", &data2, &JsVal::str("2"), "7d", now).unwrap();
    assert_eq!(prop(&row2, "sell_count"), JsVal::Null);
    assert_eq!(prop(&row2, "fund_from_address"), JsVal::Null);
    assert_eq!(as_array(&prop(&row2, "tags")).len(), 0);
    assert_eq!(prop(&row2, "fetch_count").js_to_string(), "21"); // ("2"||0)+1 string concat
    assert!(is_empty_row(&row2));

    // null / non-object data → all null, empty true
    for d in [JsVal::Null, JsVal::Undefined, JsVal::str("not-an-object"), JsVal::array(vec![])] {
        let r = api_row("0xb", &d, &JsVal::Null, "30d", now).unwrap();
        assert_eq!(prop(&r, "created_at_sec"), JsVal::Null);
        assert_eq!(prop(&r, "buy_count"), JsVal::Null);
        assert_eq!(prop(&r, "fetch_count"), JsVal::Number(1.0));
        assert!(is_empty_row(&r));
    }

    // wallet_of coalesce/lower
    let r = JsVal::object_pairs([("sender_address", JsVal::str("0xAA")), ("trader_address", JsVal::str("0xbb"))]);
    assert_eq!(wallet_of(&r), "0xaa");
    let r = JsVal::object_pairs([("sender_address", JsVal::Null), ("trader_address", JsVal::str("0xBB"))]);
    assert_eq!(wallet_of(&r), "0xbb");
    let r = JsVal::object_pairs([("sender_address", JsVal::str("")), ("trader_address", JsVal::str(""))]);
    assert_eq!(wallet_of(&r), "");

    // matches_missing_table regex semantics (case-insensitive, '.' no newline)
    assert!(matches_missing_table("relation \"public.gmgn_wallet_profiles\" does not exist"));
    assert!(matches_missing_table("ERROR: Relation foo DOES NOT EXIST"));
    assert!(matches_missing_table("Could not find the table 'x' in schema cache"));
    assert!(matches_missing_table("could not find the table"));
    assert!(!matches_missing_table("relation foo exists"));
    assert!(!matches_missing_table("connection reset by peer"));
    assert!(!matches_missing_table("relation foo\n does not exist"));
}

#[test]
fn gmgn_forensics_fetch_miss_row_semantics() {
    let now = 1767225600000.0;
    let data = JsVal::object_pairs([
        (
            "common",
            JsVal::object_pairs([
                ("tags", JsVal::array(vec![JsVal::Number(7.0), JsVal::str("t")])),
                ("created_at", JsVal::Null),
                ("fund_from_address", JsVal::str("0xAbC")),
            ]),
        ),
        ("pnl_stat", JsVal::Null),
        ("buy", JsVal::Null),
        ("sell", JsVal::str("5")),
        ("realized_profit", JsVal::str("-50")),
        ("last_timestamp", JsVal::Number(1767000000.0)),
    ]);
    let row = fetch_miss_row("0xw", &data, now).unwrap();
    assert_eq!(prop(&row, "address").js_to_string(), "0xw");
    let tags = as_array(&prop(&row, "tags"));
    assert_eq!(tags.len(), 2);
    assert_eq!(tags[0], JsVal::Number(7.0)); // raw array (not String-mapped)
    assert_eq!(prop(&row, "created_at_sec"), JsVal::Number(0.0));
    assert_eq!(prop(&row, "fund_from_address").js_to_string(), "0xAbC"); // NOT lowercased
    assert_eq!(prop(&row, "stats_period").js_to_string(), "30d");
    assert_eq!(prop(&row, "buy_count"), JsVal::Number(0.0));
    assert_eq!(prop(&row, "sell_count"), JsVal::Number(5.0));
    assert_eq!(prop(&row, "token_num"), JsVal::Null); // pnl null → {}
    assert_eq!(prop(&row, "realized_profit"), JsVal::Number(-50.0));
    assert_eq!(prop(&row, "winrate"), JsVal::Null);
    assert_eq!(prop(&row, "last_active_sec"), JsVal::Number(1767000000.0));
    assert_eq!(prop(&row, "native_balance_bnb"), JsVal::Null);
    assert_eq!(prop(&row, "fetched_at").js_to_string(), "2026-01-01T00:00:00.000Z");
    assert_eq!(prop(&row, "fetch_count"), JsVal::Number(1.0));

    // null data → defaults; missing fund → null
    let row2 = fetch_miss_row("0xw2", &JsVal::Null, now).unwrap();
    assert_eq!(as_array(&prop(&row2, "tags")).len(), 0);
    assert_eq!(prop(&row2, "fund_from_address"), JsVal::Null);
    assert_eq!(prop(&row2, "buy_count"), JsVal::Null);
    assert_eq!(prop(&row2, "fetch_count"), JsVal::Number(1.0));

    // non-array tags → []; fund falsy raw preserved? (0 falsy → null)
    let d3 = JsVal::object_pairs([(
        "common",
        JsVal::object_pairs([("tags", JsVal::str("raw")), ("fund_from_address", JsVal::Number(0.0))]),
    )]);
    let row3 = fetch_miss_row("0xw3", &d3, now).unwrap();
    assert_eq!(as_array(&prop(&row3, "tags")).len(), 0);
    assert_eq!(prop(&row3, "fund_from_address"), JsVal::Null);
}
