//! Collector-core fixture replay (spec §13.3).
//!
//! Auto-discovers `rust/fixtures/collector/**/*.json` (including the
//! `collector-core/` subdirectory; `external*` paths are skipped — that slice is
//! tracked by the external-market spec). The fixtures are recorded by
//! integration-dev (M4-T5) in parallel; when the directory is absent this test is
//! a no-op.
//!
//! Supported ops follow the §13.3 schema: pure `call` targets, lifecycle
//! (`new_collector`/`start`/`stop`), WS frames, clock/timer advance, canned
//! RPC/DB responses, snapshot, and expect.projections comparison for
//! tickRows/eventRows/sentFrames/stats/callbacks/errors/error/ring/quoteCache/
//! pendingLogs/db_writes.

mod support;

use std::cell::RefCell;
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_collector::abi::{keccak256_hex, parse_biguint};
use richer_collector::cli::{parse_args, run_backfill_cli};
use richer_collector::collector::*;
use richer_collector::config::*;
use richer_collector::event_decode::*;
use richer_collector::router_events::{extract_router_event_users, router_event_subscription};
use richer_collector::sender_resolver::*;
use richer_collector::sinks::*;
use richer_collector::tick_ring::PullResult;
use richer_collector::token_create_backfill::*;
use richer_collector::topic0::*;
use richer_collector::types::*;
use richer_collector::wss_event_writer::*;
use richer_core::compare::{compare_json, CompareOptions, Diff};
use richer_core::jsnum;
use serde_json::{json, Map, Value};
use support::*;

const DEFAULT_CLOCK_MS: f64 = 1_700_000_000_000.0;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/collector")
}

fn collect_fixture_files(dir: &Path, out: &mut Vec<PathBuf>) {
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
            collect_fixture_files(&p, out);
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

// ── Canned JSON-RPC store ───────────────────────────────────────────────

#[derive(Clone, Debug)]
enum RpcOutcome {
    Frame(Value),
    Fail(String),
}

#[derive(Clone, Debug)]
struct RpcRule {
    url_index: Option<usize>,
    method: Option<String>,
    params: Option<Value>,
    to: Option<String>,
    data: Option<String>,
    outcome: RpcOutcome,
}

#[derive(Default)]
struct CannedRpc {
    persistent: Vec<RpcRule>,
    sequence: VecDeque<RpcRule>,
    pub calls: Vec<Value>,
}

fn hex_ci_eq(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

fn json_loose_eq(expected: &Value, actual: &Value) -> bool {
    match (expected, actual) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => match (a.as_f64(), b.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => a == b,
        },
        (Value::Number(a), Value::String(b)) | (Value::String(b), Value::Number(a)) => {
            let x = a.as_f64().unwrap_or(f64::NAN);
            let y = jsnum::string_to_number(b);
            x == y
        }
        (Value::String(a), Value::String(b)) => {
            a == b
                || (a.starts_with("0x") && b.starts_with("0x") && hex_ci_eq(a, b))
        }
        (Value::Array(a), Value::Array(b)) => {
            a.len() == b.len() && a.iter().zip(b.iter()).all(|(x, y)| json_loose_eq(x, y))
        }
        (Value::Object(a), Value::Object(b)) => a.iter().all(|(k, v)| match b.get(k) {
            Some(bv) => json_loose_eq(v, bv),
            None => false,
        }),
        _ => false,
    }
}

fn extract_to_data_from_params(params: &Value) -> (Option<String>, Option<String>) {
    let first = match params {
        Value::Array(a) => a.first(),
        Value::Object(_) => Some(params),
        _ => None,
    };
    let obj = match first.and_then(|v| v.as_object()) {
        Some(o) => o,
        None => return (None, None),
    };
    let to = obj
        .get("to")
        .or_else(|| obj.get("address"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let data = obj
        .get("data")
        .or_else(|| obj.get("input"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    (to, data)
}

fn rule_matches(
    rule: &RpcRule,
    url_index: Option<usize>,
    method: &str,
    params: &Value,
    ctx_to: Option<&str>,
    ctx_data: Option<&str>,
) -> bool {
    if let (Some(rule_i), Some(call_i)) = (rule.url_index, url_index) {
        if rule_i != call_i {
            return false;
        }
    }
    if let Some(m) = &rule.method {
        if m != method {
            return false;
        }
    }
    if let Some(p) = &rule.params {
        if !json_loose_eq(p, params) {
            return false;
        }
    }
    let (pt_to, pt_data) = extract_to_data_from_params(params);
    if let Some(t) = &rule.to {
        let actual_to = ctx_to.map(|s| s.to_string()).or(pt_to);
        match actual_to {
            Some(a) if hex_ci_eq(&a, t) => {}
            _ => return false,
        }
    }
    if let Some(d) = &rule.data {
        let actual_data = ctx_data.map(|s| s.to_string()).or(pt_data);
        match actual_data {
            Some(a) if hex_ci_eq(&a, d) => {}
            _ => return false,
        }
    }
    true
}

fn frame_to_result(resp: &Value) -> Result<Value, String> {
    if let Some(obj) = resp.as_object() {
        let looks_like_frame =
            obj.contains_key("jsonrpc") || obj.contains_key("result") || obj.contains_key("error");
        if looks_like_frame {
            if let Some(err) = obj.get("error") {
                if !err.is_null() && !matches!(err, Value::Bool(false)) {
                    let msg = err
                        .get("message")
                        .and_then(|m| m.as_str())
                        .map(|m| m.to_string())
                        .unwrap_or_else(|| {
                            serde_json::to_string(err).unwrap_or_else(|_| "null".into())
                        });
                    return Err(msg);
                }
            }
            if let Some(r) = obj.get("result") {
                return Ok(r.clone());
            }
            if obj.contains_key("jsonrpc") {
                return Ok(Value::Null);
            }
        }
    }
    Ok(resp.clone())
}

impl CannedRpc {
    fn call(
        &mut self,
        url_index: Option<usize>,
        method: &str,
        params: &Value,
        ctx_to: Option<&str>,
        ctx_data: Option<&str>,
    ) -> Result<Value, String> {
        self.calls.push(json!({
            "urlIndex": url_index,
            "method": method,
            "params": params,
            "to": ctx_to,
            "data": ctx_data,
        }));
        // 1) queued rpc_sequence rules (first matching, one-shot)
        if let Some(pos) = self
            .sequence
            .iter()
            .position(|r| rule_matches(r, url_index, method, params, ctx_to, ctx_data))
        {
            if let Some(rule) = self.sequence.remove(pos) {
                return match rule.outcome {
                    RpcOutcome::Fail(m) => Err(m),
                    RpcOutcome::Frame(v) => frame_to_result(&v),
                };
            }
        }
        // 2) persistent rules: latest added wins
        if let Some(rule) = self
            .persistent
            .iter()
            .rev()
            .find(|r| rule_matches(r, url_index, method, params, ctx_to, ctx_data))
            .cloned()
        {
            return match rule.outcome {
                RpcOutcome::Fail(m) => Err(m),
                RpcOutcome::Frame(v) => frame_to_result(&v),
            };
        }
        // Defaults mirroring the previous test harness / JS fake provider's
        // minimal safe defaults: blockNumber=0 and empty getLogs let FL QuoteSet
        // startup replay settle on fixtures that do not exercise replay.
        if method == "eth_blockNumber" {
            return Ok(Value::String("0x0".to_string()));
        }
        if method == "eth_getLogs" {
            return Ok(Value::Array(Vec::new()));
        }
        Err(format!(
            "no canned rpc response for method={} params={}",
            method,
            serde_json::to_string(params).unwrap_or_default()
        ))
    }
}

fn parse_rule(op: &Value, force_fail: bool) -> Result<RpcRule, String> {
    let m = op.get("match").unwrap_or(op);
    let url_index = m
        .get("urlIndex")
        .or_else(|| m.get("url_index"))
        .or_else(|| op.get("urlIndex"))
        .or_else(|| op.get("index"))
        .and_then(|v| v.as_f64())
        .map(|x| x as usize);
    let method = m
        .get("method")
        .or_else(|| op.get("method"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let params = m
        .get("params")
        .or_else(|| op.get("params"))
        .cloned();
    let to = m
        .get("to")
        .or_else(|| op.get("to"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let data = m
        .get("data")
        .or_else(|| op.get("data"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string());
    let outcome = if force_fail {
        let msg = op
            .get("error")
            .and_then(|e| e.get("message").and_then(|m| m.as_str()).or_else(|| e.as_str()))
            .or_else(|| op.get("message").and_then(|m| m.as_str()))
            .unwrap_or("rpc fail")
            .to_string();
        RpcOutcome::Fail(msg)
    } else if let Some(resp) = op.get("response").cloned() {
        RpcOutcome::Frame(resp)
    } else if op.get("error").is_some() && op.get("result").is_none() {
        let err = op.get("error").cloned().unwrap_or(Value::Null);
        RpcOutcome::Frame(json!({"jsonrpc": "2.0", "error": err}))
    } else if let Some(r) = op.get("result") {
        RpcOutcome::Frame(json!({"jsonrpc": "2.0", "result": r.clone()}))
    } else {
        return Err("rpc rule missing response".to_string());
    };
    Ok(RpcRule {
        url_index,
        method,
        params,
        to,
        data,
        outcome,
    })
}

// ── Canned DB client ────────────────────────────────────────────────────

#[derive(Clone, Debug)]
struct DbRule {
    table: Option<String>,
    filters: Option<Value>,
    rows: Value,
}

#[derive(Clone, Debug)]
struct TableResult {
    error: Option<DbError>,
}

#[derive(Default)]
struct FixtureDb {
    pub inserts: Vec<(String, Vec<Value>)>,
    pub upserts: Vec<(String, Vec<Value>, String, bool)>,
    pub selects: Vec<SelectQuery>,
    pub writes: Vec<Value>,
    select_rules: VecDeque<DbRule>,
    insert_results: HashMap<String, TableResult>,
    upsert_results: HashMap<String, TableResult>,
    fail_table: HashMap<String, DbError>,
}

fn filter_matches(rule_filters: &Value, query: &SelectQuery) -> bool {
    if rule_filters.is_null() {
        return true;
    }
    if let Some(obj) = rule_filters.as_object() {
        if obj.is_empty() {
            return true;
        }
        for (col, val) in obj {
            let hit = match val {
                Value::Array(vals) => query.filters.iter().any(|f| match f {
                    DbFilter::In(c, vs) => {
                        c == col && vs.iter().all(|v| vals.iter().any(|x| x == v))
                    }
                    DbFilter::Eq(c, v) => c == col && vals.contains(v),
                    _ => false,
                }),
                _ => query.filters.iter().any(|f| match f {
                    DbFilter::Eq(c, v) => c == col && v == val,
                    DbFilter::In(c, vs) => c == col && vs.contains(val),
                    DbFilter::Gt(c, v) => {
                        if c != col {
                            return false;
                        }
                        let a = v.as_f64().unwrap_or(f64::NAN);
                        let b = val.as_f64().unwrap_or(f64::NAN);
                        a > b || (a == b && val.is_null())
                    }
                }),
            };
            if !hit {
                return false;
            }
        }
        return true;
    }
    if let Some(arr) = rule_filters.as_array() {
        for entry in arr {
            if let Some(obj) = entry.as_object() {
                let col = obj
                    .get("col")
                    .or_else(|| obj.get("column"))
                    .or_else(|| obj.get("key"))
                    .and_then(|v| v.as_str());
                let val = obj.get("value").or_else(|| obj.get("val"));
                let opname = obj.get("op").and_then(|v| v.as_str()).unwrap_or("eq");
                let col = match col {
                    Some(c) => c,
                    None => continue,
                };
                let hit = query.filters.iter().any(|f| match (f, opname, val) {
                    (DbFilter::Eq(c, v), _, Some(x)) => c == col && v == x,
                    (DbFilter::In(c, vs), _, Some(Value::Array(xs))) => {
                        c == col && xs.iter().all(|x| vs.contains(x))
                    }
                    (DbFilter::In(c, vs), _, Some(x)) => c == col && vs.contains(x),
                    (DbFilter::Gt(c, v), "gt", Some(x)) => {
                        c == col
                            && v.as_f64().unwrap_or(f64::NAN)
                                > x.as_f64().unwrap_or(f64::NAN)
                    }
                    _ => false,
                });
                if !hit {
                    return false;
                }
            }
        }
        return true;
    }
    true
}

fn parse_db_error(v: &Value) -> DbError {
    if let Some(obj) = v.as_object() {
        let message = obj
            .get("message")
            .and_then(|m| m.as_str())
            .unwrap_or("db error")
            .to_string();
        let code = obj
            .get("code")
            .and_then(|c| c.as_str().map(|s| s.to_string()));
        DbError { code, message }
    } else if let Some(s) = v.as_str() {
        DbError::new(s)
    } else {
        DbError::new("db error")
    }
}

fn db_result_rows(v: &Value) -> Result<Vec<Value>, DbError> {
    match v {
        Value::Null => Ok(Vec::new()),
        Value::Array(a) => Ok(a.clone()),
        Value::Object(o) => {
            if let Some(err) = o.get("error") {
                if !err.is_null() && !matches!(err, Value::Bool(false)) {
                    return Err(parse_db_error(err));
                }
            }
            if let Some(arr) = o.get("rows").and_then(|x| x.as_array()) {
                return Ok(arr.clone());
            }
            if let Some(arr) = o.get("data").and_then(|x| x.as_array()) {
                return Ok(arr.clone());
            }
            if let Some(data) = o.get("data") {
                if data.is_null() {
                    return Ok(Vec::new());
                }
            }
            Ok(Vec::new())
        }
        _ => Ok(Vec::new()),
    }
}

impl FixtureDb {
    fn table_error(&self, table: &str) -> Option<DbError> {
        self.fail_table.get(table).cloned()
    }

    fn record_write(&mut self, op: &str, table: &str, payload: Value) {
        self.writes.push(json!({"op": op, "table": table, "payload": payload}));
    }
}

impl DbClient for FixtureDb {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        self.record_write("insert", table, Value::Array(rows.to_vec()));
        if let Some(e) = self.table_error(table) {
            return Err(e);
        }
        if let Some(res) = self.insert_results.get(table).cloned() {
            if let Some(e) = res.error {
                return Err(e);
            }
        }
        self.inserts.push((table.to_string(), rows.to_vec()));
        Ok(())
    }

    fn upsert(
        &mut self,
        table: &str,
        rows: &[Value],
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        self.record_write("upsert", table, Value::Array(rows.to_vec()));
        if let Some(e) = self.table_error(table) {
            return Err(e);
        }
        if let Some(res) = self.upsert_results.get(table).cloned() {
            if let Some(e) = res.error {
                return Err(e);
            }
        }
        self.upserts.push((
            table.to_string(),
            rows.to_vec(),
            on_conflict.to_string(),
            ignore_duplicates,
        ));
        Ok(())
    }

    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        self.selects.push(query.clone());
        self.record_write("select", &query.table, json!({"table": query.table}));
        if let Some(e) = self.table_error(&query.table) {
            return Err(e);
        }
        if let Some(pos) = self.select_rules.iter().position(|r| {
            r.table
                .as_deref()
                .map(|t| t == query.table)
                .unwrap_or(true)
                && filter_matches(r.filters.as_ref().unwrap_or(&Value::Null), query)
        }) {
            if let Some(rule) = self.select_rules.remove(pos) {
                return db_result_rows(&rule.rows);
            }
        }
        Ok(Vec::new())
    }
}

struct FixtureDbHandle(Rc<RefCell<FixtureDb>>);
impl DbClient for FixtureDbHandle {
    fn insert(&mut self, table: &str, rows: &[Value]) -> Result<(), DbError> {
        self.0.borrow_mut().insert(table, rows)
    }
    fn upsert(&mut self, table: &str, rows: &[Value], on_conflict: &str, ignore_duplicates: bool) -> Result<(), DbError> {
        self.0.borrow_mut().upsert(table, rows, on_conflict, ignore_duplicates)
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<Value>, DbError> {
        self.0.borrow_mut().select(query)
    }
}

// ── ABI / JSON-RPC ChainRpc adapter ─────────────────────────────────────

fn selector_of(sig: &str) -> String {
    keccak256_hex(sig.as_bytes())[..10].to_string()
}

fn addr_word(addr: &str) -> String {
    format!("{:0>64}", addr.trim_start_matches("0x").to_lowercase())
}

fn dec_to_hex_digits(dec: &str) -> String {
    let mut b = match parse_biguint(dec) {
        Some(x) => x,
        None => return "0".to_string(),
    };
    if b.is_zero() {
        return "0".to_string();
    }
    let mut out: Vec<char> = Vec::new();
    while !b.is_zero() {
        let (q, r) = b.div_rem_small(16);
        out.push(std::char::from_digit(r, 16).unwrap_or('0'));
        b = q;
    }
    out.iter().rev().collect()
}


fn u256_word_str(s: &str) -> String {
    let dec = normalize_bigint_string(s);
    let hex = dec_to_hex_digits(&dec);
    format!("{:0>64}", hex)
}

fn calldata(sig: &str, words: &[String]) -> String {
    let mut s = selector_of(sig);
    for w in words {
        s.push_str(w);
    }
    s
}

fn encode_get_amounts_out(amount_in: &str, path: &[String]) -> String {
    let mut words = Vec::new();
    words.push(u256_word_str(amount_in));
    words.push(format!("{:064x}", 64));
    words.push(format!("{:064x}", path.len()));
    for a in path {
        words.push(addr_word(a));
    }
    calldata("getAmountsOut(uint256,address[])", &words)
}

fn strip0x(s: &str) -> &str {
    s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s)
}

fn hex_words(data: &str) -> Result<Vec<String>, String> {
    let t = strip0x(data);
    if t.len() % 64 != 0 {
        return Err(format!("abi result length {} not multiple of 64", t.len()));
    }
    let mut out = Vec::new();
    let bytes = t.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        out.push(t[i..i + 64].to_string());
        i += 64;
    }
    Ok(out)
}

fn word_addr(w: &str) -> String {
    if w.len() < 64 {
        return ZERO_ADDRESS.to_string();
    }
    format!("0x{}", w[24..64].to_lowercase())
}

fn word_dec(w: &str) -> String {
    match richer_core::jsnum::bigint::BigUint::from_radix_digits(w, 16) {
        Some(b) => b.to_decimal_string(),
        None => "0".to_string(),
    }
}

fn word_bool(w: &str) -> bool {
    !richer_core::jsnum::bigint::BigUint::from_radix_digits(w, 16)
        .map(|b| b.is_zero())
        .unwrap_or(true)
}

fn decode_uint_array(hex: &str) -> Result<Vec<String>, String> {
    let words = hex_words(hex)?;
    let offset_word = words.first().ok_or_else(|| "empty abi result".to_string())?;
    let offset_dec = word_dec(offset_word);
    let offset: usize = offset_dec
        .parse()
        .map_err(|_| "bad array offset".to_string())?;
    if offset % 32 != 0 {
        return Err("array offset not multiple of 32".to_string());
    }
    let idx = offset / 32;
    let len_word = words.get(idx).ok_or_else(|| "missing array length".to_string())?;
    let len: usize = word_dec(len_word)
        .parse()
        .map_err(|_| "bad array length".to_string())?;
    let mut out = Vec::with_capacity(len);
    for i in 0..len {
        let w = words
            .get(idx + 1 + i)
            .ok_or_else(|| "array data truncated".to_string())?;
        out.push(word_dec(w));
    }
    Ok(out)
}

fn decode_tuple_words(hex: &str, n: usize) -> Result<Vec<String>, String> {
    let words = hex_words(hex)?;
    if words.len() < n {
        return Err(format!("abi result has {} words, need {}", words.len(), n));
    }
    Ok(words.into_iter().take(n).collect())
}

struct FixtureChainRpc {
    rpc: Rc<RefCell<CannedRpc>>,
    tm2: String,
}

impl FixtureChainRpc {
    fn eth_call(&mut self, to: &str, data: &str, block_tag: &str) -> Result<String, String> {
        let tx = json!({"to": to, "data": data});
        let params = json!([tx, block_tag]);
        let res = self
            .rpc
            .borrow_mut()
            .call(None, "eth_call", &params, Some(to), Some(data))?;
        match res {
            Value::String(s) => Ok(s),
            Value::Null => Err("eth_call returned null".to_string()),
            other => Err(format!(
                "eth_call non-string result: {}",
                serde_json::to_string(&other).unwrap_or_default()
            )),
        }
    }
}

impl ChainRpc for FixtureChainRpc {
    fn helper_get_token_info(
        &mut self,
        token: &str,
        block_tag: Option<u64>,
    ) -> Result<HelperTokenInfo, String> {
        let data = calldata("getTokenInfo(address)", &[addr_word(token)]);
        let tag = match block_tag {
            Some(b) => format!("0x{:x}", b),
            None => "latest".to_string(),
        };
        let result = self.eth_call(TOKEN_MANAGER_HELPER3, &data, &tag)?;
        let w = decode_tuple_words(&result, 12)?;
        Ok(HelperTokenInfo {
            version: word_dec(&w[0]),
            token_manager: word_addr(&w[1]),
            quote: word_addr(&w[2]),
            last_price: word_dec(&w[3]),
            trading_fee_rate: word_dec(&w[4]),
            min_trading_fee: word_dec(&w[5]),
            launch_time: word_dec(&w[6]),
            offers: word_dec(&w[7]),
            max_offers: word_dec(&w[8]),
            funds: word_dec(&w[9]),
            max_funds: word_dec(&w[10]),
            liquidity_added: word_bool(&w[11]),
        })
    }

    fn tm2_token_infos(&mut self, token: &str) -> Result<Tm2TokenInfo, String> {
        if self.tm2.is_empty() {
            return Err("tokenManagerV2 contract address empty".to_string());
        }
        let data = calldata("_tokenInfos(address)", &[addr_word(token)]);
        let result = self.eth_call(&self.tm2.clone(), &data, "latest")?;
        let w = decode_tuple_words(&result, 13)?;
        Ok(Tm2TokenInfo {
            base: word_addr(&w[0]),
            quote: word_addr(&w[1]),
            max_raising_wei: word_dec(&w[5]),
        })
    }

    fn factory_get_pair(&mut self, token_a: &str, token_b: &str) -> Result<Option<String>, String> {
        let data = calldata(
            "getPair(address,address)",
            &[addr_word(token_a), addr_word(token_b)],
        );
        let result = self.eth_call(PCS_V2_FACTORY, &data, "latest")?;
        let w = decode_tuple_words(&result, 1)?;
        let addr = word_addr(&w[0]);
        if addr == ZERO_ADDRESS {
            Ok(None)
        } else {
            Ok(Some(addr))
        }
    }

    fn pair_reserves(&mut self, pair: &str) -> Result<(String, String), String> {
        let data = calldata("getReserves()", &[]);
        let result = self.eth_call(pair, &data, "latest")?;
        let w = decode_tuple_words(&result, 3)?;
        Ok((word_dec(&w[0]), word_dec(&w[1])))
    }

    fn pair_token0(&mut self, pair: &str) -> Result<String, String> {
        let data = calldata("token0()", &[]);
        let result = self.eth_call(pair, &data, "latest")?;
        let w = decode_tuple_words(&result, 1)?;
        Ok(word_addr(&w[0]))
    }

    fn v3_factory_get_pool(
        &mut self,
        token_a: &str,
        token_b: &str,
        fee: u32,
    ) -> Result<Option<String>, String> {
        let data = calldata(
            "getPool(address,address,uint24)",
            &[
                addr_word(token_a),
                addr_word(token_b),
                format!("{:064x}", fee),
            ],
        );
        let result = self.eth_call(PCS_V3_FACTORY, &data, "latest")?;
        let w = decode_tuple_words(&result, 1)?;
        let addr = word_addr(&w[0]);
        if addr == ZERO_ADDRESS {
            Ok(None)
        } else {
            Ok(Some(addr))
        }
    }

    fn v3_liquidity(&mut self, pool: &str) -> Result<String, String> {
        let data = calldata("liquidity()", &[]);
        let result = self.eth_call(pool, &data, "latest")?;
        let w = decode_tuple_words(&result, 1)?;
        Ok(word_dec(&w[0]))
    }

    fn v3_slot0_token0(&mut self, pool: &str) -> Result<V3Slot0, String> {
        // JS: Promise.all([slot0(), token0()]) — both requests issued in that order.
        let d0 = calldata("slot0()", &[]);
        let r0 = self.eth_call(pool, &d0, "latest");
        let d1 = calldata("token0()", &[]);
        let r1 = self.eth_call(pool, &d1, "latest");
        let slot = r0?;
        let tok = r1?;
        let sw = decode_tuple_words(&slot, 7)?;
        let tw = decode_tuple_words(&tok, 1)?;
        Ok(V3Slot0 {
            sqrt_price_x96: word_dec(&sw[0]),
            token0: word_addr(&tw[0]),
        })
    }

    fn erc20_decimals(&mut self, token: &str) -> Result<f64, String> {
        let data = calldata("decimals()", &[]);
        let result = self.eth_call(token, &data, "latest")?;
        let w = decode_tuple_words(&result, 1)?;
        let dec = word_dec(&w[0]);
        Ok(jsnum::string_to_number(&dec))
    }

    fn router_get_amounts_out(
        &mut self,
        amount_in: &str,
        path: &[String],
    ) -> Result<Vec<String>, String> {
        let data = encode_get_amounts_out(amount_in, path);
        let result = self.eth_call(PANCAKE_V2_ROUTER, &data, "latest")?;
        decode_uint_array(&result)
    }

    fn get_block_number(&mut self) -> Result<u64, String> {
        let res = self
            .rpc
            .borrow_mut()
            .call(None, "eth_blockNumber", &json!([]), None, None)?;
        let n = match &res {
            Value::String(s) => jsnum::string_to_number(s),
            Value::Number(x) => x.as_f64().unwrap_or(f64::NAN),
            _ => f64::NAN,
        };
        if !n.is_finite() || n < 0.0 || n.fract() != 0.0 {
            return Err(format!("bad blockNumber result: {:?}", res));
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
            "address": addresses,
            "fromBlock": format!("0x{:x}", from_block),
            "toBlock": format!("0x{:x}", to_block),
            "topics": [topic0],
        });
        let res = self
            .rpc
            .borrow_mut()
            .call(None, "eth_getLogs", &json!([filter]), None, None)?;
        parse_raw_logs(res)
    }

    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let filter = json!({
            "address": address,
            "fromBlock": format!("0x{:x}", from_block),
            "toBlock": format!("0x{:x}", to_block),
            "topics": [topic0],
        });
        let res = self
            .rpc
            .borrow_mut()
            .call(None, "eth_getLogs", &json!([filter]), None, None)?;
        parse_raw_logs(res)
    }

    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        let params = json!([format!("0x{:x}", block), false]);
        let res = self
            .rpc
            .borrow_mut()
            .call(None, "eth_getBlockByNumber", &params, None, None)?;
        if res.is_null() {
            return Ok(None);
        }
        let ts_v = res.get("timestamp");
        let ts = match ts_v {
            Some(Value::String(s)) => jsnum::string_to_number(s),
            Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
            _ => f64::NAN,
        };
        if !ts.is_finite() {
            return Err("block missing timestamp".to_string());
        }
        Ok(Some(ts))
    }
}

fn parse_raw_logs(res: Value) -> Result<Vec<RawLog>, String> {
    match res {
        Value::Array(arr) => Ok(arr.iter().map(RawLog::from_value).collect()),
        Value::Null => Ok(Vec::new()),
        other => Err(format!(
            "eth_getLogs non-array result: {}",
            serde_json::to_string(&other).unwrap_or_default()
        )),
    }
}

// ── SR provider backed by canned RPC ────────────────────────────────────

struct FixtureProvider {
    idx: usize,
    host: String,
    rpc: Rc<RefCell<CannedRpc>>,
}

impl SrProvider for FixtureProvider {
    fn host(&self) -> String {
        self.host.clone()
    }
    fn request(&mut self, method: &str, params: &Value) -> Result<Value, String> {
        self.rpc
            .borrow_mut()
            .call(Some(self.idx), method, params, None, None)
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

fn make_providers(
    cfg: &SenderResolveConfig,
    env: &EnvConfig,
    rpc: Rc<RefCell<CannedRpc>>,
) -> Option<Vec<Box<dyn SrProvider>>> {
    let urls = cfg.resolve_rpc_urls(env).ok()?;
    Some(
        urls.into_iter()
            .enumerate()
            .map(|(idx, u)| {
                Box::new(FixtureProvider {
                    idx,
                    host: host_from_url(&u),
                    rpc: rpc.clone(),
                }) as Box<dyn SrProvider>
            })
            .collect(),
    )
}

// ── World / Active env ──────────────────────────────────────────────────

#[derive(Clone)]
struct WorldShared {
    clock: SharedClock,
    logger: Rc<RecordingLogger>,
    env: EnvConfig,
    rpc: Rc<RefCell<CannedRpc>>,
    db: Rc<RefCell<FixtureDb>>,
}

struct ActiveEnv {
    platform: Platform,
    _config: Value,
    collector: Collector,
    resolver: Option<SenderResolver>,
    callbacks: Rc<RefCell<RecordingCallbacks>>,
    factor: Rc<RefCell<RecordingFactor>>,
    pool: Rc<RefCell<RecordingPool>>,
    hooks: RecordingHooks,
    latency: Rc<RefCell<Vec<LatencyRecord>>>,
    _ws_rec: WsRec,
    last_pull: Option<Value>,
    started: bool,
}

fn parse_cb_flags(spec: &Value) -> (bool, bool, bool, bool, bool) {
    let mut tr = false;
    let mut tt = false;
    let mut tg = false;
    let mut tq = false;
    let mut tb = false;
    let mut apply = |name: &str, val: bool| match name {
        "onTokenCreate" | "tokenCreate" | "on_token_create" => tr = tr || val,
        "onTick" | "tick" | "on_tick" => tt = tt || val,
        "onGraduation" | "graduation" | "on_graduation" => tg = tg || val,
        "onQuoteSet" | "quoteSet" | "on_quote_set" => tq = tq || val,
        "onBackfillTokenCreate" | "backfillTokenCreate" | "on_backfill_token_create" => {
            tb = tb || val
        }
        _ => {}
    };
    match spec {
        Value::Array(a) => {
            for v in a {
                if let Some(s) = v.as_str() {
                    apply(s, true);
                }
            }
        }
        Value::Object(m) => {
            for (k, v) in m {
                apply(k, truthy(Some(v)));
            }
        }
        Value::Bool(true) => {
            tr = true;
            tt = true;
            tg = true;
            tq = true;
            tb = true;
        }
        _ => {}
    }
    (tr, tt, tg, tq, tb)
}

fn wrap_config_if_section(platform: Platform, config: &Value) -> Value {
    if config.get("fourmemeWs").is_some() || config.get("flapWs").is_some() {
        return config.clone();
    }
    let mut m = Map::new();
    m.insert(platform.section_key().to_string(), config.clone());
    Value::Object(m)
}

fn tm2_from_config(platform: Platform, full_config: &Value) -> String {
    let sec = full_config.get(platform.section_key());
    let v = sec
        .and_then(|s| s.get("contracts"))
        .and_then(|c| c.get("tokenManagerV2"))
        .and_then(|x| x.as_str())
        .unwrap_or("");
    v.to_lowercase()
}

fn build_resolver_from_spec(spec: &Value, world: &WorldShared) -> SenderResolver {
    let cfg_val = spec
        .get("config")
        .or_else(|| spec.get("senderResolve"))
        .or_else(|| spec.get("sender_resolve"))
        .unwrap_or(spec);
    let cfg = SenderResolveConfig::from_json(Some(cfg_val));
    let providers = make_providers(&cfg, &world.env, world.rpc.clone());
    SenderResolver::new(
        cfg,
        world.env.clone(),
        Rc::new(world.clock.clone()),
        world.logger.clone(),
        providers,
    )
}

fn find_resolver_spec(op: &Value) -> Option<Value> {
    for k in [
        "sender_resolver_spec",
        "senderResolverSpec",
        "senderResolver",
        "sender_resolver",
        "senderResolve",
    ] {
        if let Some(v) = op.get(k) {
            if !v.is_null() && v != &Value::Bool(false) {
                return Some(v.clone());
            }
        }
    }
    None
}

struct Runner {
    world: WorldShared,
    active: Option<ActiveEnv>,
    resolver_standalone: Option<SenderResolver>,
    writer: Option<WssEventWriter>,
    backfill: Option<Value>,
    call_results: Vec<Value>,
    errors: Vec<Value>,
    resolved_rows: Vec<Value>,
    last_pull: Option<Value>,
    pull_results: Vec<Value>,
    snapshots: Vec<Value>,
    epoch: f64,
    next_entry_id: u64,
}

impl Runner {
    fn new(world: WorldShared) -> Self {
        let epoch = world.clock.now_ms();
        Self {
            world,
            active: None,
            resolver_standalone: None,
            writer: None,
            backfill: None,
            call_results: Vec::new(),
            errors: Vec::new(),
            resolved_rows: Vec::new(),
            last_pull: None,
            pull_results: Vec::new(),
            snapshots: Vec::new(),
            epoch,
            next_entry_id: 1,
        }
    }

    fn resolver_mut(&mut self) -> Option<&mut SenderResolver> {
        if let Some(a) = self.active.as_mut() {
            if a.resolver.is_some() {
                return a.resolver.as_mut();
            }
        }
        self.resolver_standalone.as_mut()
    }

    fn resolver_present(&self) -> bool {
        self.active
            .as_ref()
            .map(|a| a.resolver.is_some())
            .unwrap_or(false)
            || self.resolver_standalone.is_some()
    }

    fn sync_resolver(&mut self) {
        if let Some(a) = self.active.as_mut() {
            let ActiveEnv {
                collector, resolver, ..
            } = a;
            if let Some(r) = resolver.as_mut() {
                let rows = r.drain_resolved();
                for row in &rows {
                    self.resolved_rows.push(row.row.to_json());
                }
                collector.apply_resolved_rows(rows);
            }
        }
        if let Some(r) = self.resolver_standalone.as_mut() {
            let rows = r.drain_resolved();
            for row in &rows {
                self.resolved_rows.push(row.row.to_json());
            }
        }
    }

    fn pump_all(&mut self, now: f64) {
        if let Some(a) = self.active.as_mut() {
            let ActiveEnv {
                collector, resolver, ..
            } = a;
            collector.pump_timers(resolver.as_mut());
        }
        self.sync_resolver();
        if let Some(r) = self.resolver_standalone.as_mut() {
            r.pump_timers(now);
        }
        self.sync_resolver();
        if let Some(a) = self.active.as_mut() {
            // resolver timers may have produced rows for active collector too
            let ActiveEnv {
                collector,
                resolver,
                ..
            } = a;
            if let Some(r) = resolver.as_mut() {
                r.pump_timers(now);
                let rows = r.drain_resolved();
                for row in &rows {
                    self.resolved_rows.push(row.row.to_json());
                }
                collector.apply_resolved_rows(rows);
            }
        }
        let logger = self.world.logger.clone();
        if let Some(w) = self.writer.as_mut() {
            let mut db = self.world.db.borrow_mut();
            w.pump_timers(now, &mut *db, logger.as_ref());
        }
    }

    fn record_op_error(&mut self, op_index: usize, name: &str, msg: &str) {
        self.errors.push(json!({
            "opIndex": op_index,
            "name": name,
            "message": msg,
        }));
    }

    fn do_call(
        &mut self,
        op_index: usize,
        target: &str,
        args: &[Value],
    ) -> Result<Value, (String, String)> {
        let res = self.dispatch_call(target, args);
        if let Err((name, msg)) = &res {
            self.record_op_error(op_index, name, msg);
        }
        res
    }

    fn dispatch_call(&mut self, target: &str, args: &[Value]) -> Result<Value, (String, String)> {
        // Pure / module-level targets first
        if let Some(r) = call_pure_target(target, args, &self.world)? {
            return Ok(r);
        }
        let norm_full = target.to_lowercase();
        let bare_lc: String = target
            .rsplit('.')
            .next()
            .unwrap_or(target)
            .trim_start_matches('_')
            .chars()
            .filter(|c| *c != '_')
            .collect::<String>()
            .to_lowercase();
        if bare_lc == "backfillmissedtokencreates" {
            return self.call_backfill(args);
        }
        let owner_hint = if norm_full.starts_with("resolver")
            || norm_full.starts_with("senderresolver")
            || norm_full.starts_with("sr.")
        {
            "resolver"
        } else if norm_full.starts_with("writer") || norm_full.starts_with("wsswriter") {
            "writer"
        } else if norm_full.starts_with("collector") || norm_full.starts_with("fm.")
            || norm_full.starts_with("fl.")
        {
            "collector"
        } else {
            ""
        };
        let bare = target
            .rsplit('.')
            .next()
            .unwrap_or(target)
            .trim_start_matches('_');
        let norm: String = bare
            .chars()
            .filter(|c| *c != '_')
            .collect::<String>()
            .to_lowercase();
        let try_collector = owner_hint == "collector" || owner_hint.is_empty();
        let try_resolver = owner_hint == "resolver" || owner_hint.is_empty();
        let try_writer = owner_hint == "writer"
            || (owner_hint.is_empty() && self.active.is_none() && self.writer.is_some());
        if try_collector && self.active.is_some() {
            if let Some(r) = self.call_collector(&norm, args)? {
                return Ok(r);
            }
        }
        if try_resolver && self.resolver_present() {
            if let Some(r) = self.call_resolver(&norm, args)? {
                return Ok(r);
            }
        }
        if try_writer && self.writer.is_some() {
            if let Some(r) = self.call_writer(&norm, args)? {
                return Ok(r);
            }
        }
        if let Some(a) = self.active.as_ref() {
            if let Some(r) = call_write_spec_from_config(a, &norm, args) {
                return Ok(r);
            }
        }
        Err((
            "Error".to_string(),
            format!("unsupported call target: {}", target),
        ))
    }

    fn call_collector(
        &mut self,
        norm: &str,
        args: &[Value],
    ) -> Result<Option<Value>, (String, String)> {
        let Some(a) = self.active.as_mut() else {
            return Ok(None);
        };
        let ActiveEnv {
            collector,
            resolver,
            ..
        } = a;
        let mut res: Option<Value> = None;
        match norm {
            "getstats" => res = Some(collector.get_stats()),
            "getlastmessageat" => {
                res = Some(opt_f64_json(collector.get_last_message_at()))
            }
            "getbnbusd" => res = Some(f64_json(collector.get_bnb_usd())),
            "setexperimentid" => {
                let id = args.first().and_then(|v| v.as_str()).map(|s| s.to_string());
                collector.set_experiment_id(id);
                res = Some(Value::Null);
            }
            "start" => {
                collector
                    .start()
                    .map_err(|e| ("Error".to_string(), e.message()))?;
                if let Some(ae) = self.active.as_mut() {
                    ae.started = true;
                }
                res = Some(Value::Null);
            }
            "stop" => {
                collector.stop(resolver.as_mut());
                res = Some(Value::Null);
            }
            "onwsopen" | "wsopen" => {
                collector.on_ws_open(resolver.as_mut());
                res = Some(Value::Null);
            }
            "onwsframe" | "onmessage" => {
                let raw = match args.first() {
                    Some(Value::String(s)) => s.clone(),
                    Some(v) => v.to_string(),
                    None => "".to_string(),
                };
                collector
                    .on_ws_frame(&raw, resolver.as_mut())
                    .map_err(|e| ("Error".to_string(), e))?;
                res = Some(Value::Null);
            }
            "pulltokenticks" => {
                let token = args
                    .first()
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let pull_limit = args
                    .get(1)
                    .and_then(|v| v.as_f64())
                    .unwrap_or(RING_TAIL_LIMIT as f64) as usize;
                let head_limit = args
                    .get(2)
                    .and_then(|v| v.as_f64())
                    .unwrap_or(RING_HEAD_LIMIT as f64) as usize;
                let out = collector.pull_token_ticks(&token, pull_limit, head_limit);
                let v = pull_result_json(out);
                if let Some(ae) = self.active.as_mut() {
                    ae.last_pull = Some(v.clone());
                }
                res = Some(v);
            }
            "ringpush" | "pushtoRing" | "ringpushrow" => {
                let row = parse_tick_row(args.first().unwrap_or(&Value::Null), a.platform)?;
                collector.ring_push_public(&row);
                res = Some(Value::Null);
            }
            "ringseed" | "seedring" => {
                let token = args.first().and_then(|v| v.as_str()).unwrap_or("");
                collector.ring_seed_public(token);
                res = Some(Value::Null);
            }
            "ringsweep" | "sweeptokenring" => {
                collector.ring_sweep_public();
                res = Some(Value::Null);
            }
            "ringclear" | "cleartokenring" => {
                collector.ring_clear_public();
                res = Some(Value::Null);
            }
            "handletokencreate" => {
                let info = args.first().cloned().unwrap_or(Value::Null);
                collector.handle_token_create_public(&info);
                res = Some(Value::Null);
            }
            "handlelog" => {
                let log = args.first().cloned().unwrap_or(Value::Null);
                collector
                    .handle_log_public(&log, resolver.as_mut())
                    .map_err(|e| ("Error".to_string(), e))?;
                res = Some(Value::Null);
            }
            "handlehead" => {
                let head = args.first().cloned().unwrap_or(Value::Null);
                collector
                    .handle_head_public(&head, resolver.as_mut())
                    .map_err(|e| ("Error".to_string(), e))?;
                res = Some(Value::Null);
            }
            "handlerouterevent" => {
                let log = args.first().cloned().unwrap_or(Value::Null);
                match collector.handle_router_event_public(&log, resolver.as_mut()) {
                    Ok(()) => res = Some(Value::Null),
                    Err(e) => {
                        return Err((e.name().to_string(), e.message().to_string()));
                    }
                }
            }
            "processlog" => {
                let log = args.first().cloned().unwrap_or(Value::Null);
                let bts = args.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                collector
                    .process_log_public(&log, bts, resolver.as_mut())
                    .map_err(|e| ("Error".to_string(), e))?;
                res = Some(Value::Null);
            }
            "emittick" => {
                let dv = args.first().cloned().unwrap_or(Value::Null);
                let d = parse_decoded_tick(&dv);
                collector.emit_tick_public(d, resolver.as_mut());
                res = Some(Value::Null);
            }
            "pushtickrow" => {
                let row = parse_tick_row(args.first().unwrap_or(&Value::Null), a.platform)?;
                collector.push_tick_row_public(row);
                res = Some(Value::Null);
            }
            "checktickbufferwatermark" => {
                // Re-run by pushing? status already evaluated at push. No-op.
                res = Some(Value::Null);
            }
            "flushtickbuffer" => {
                collector.flush_tick_buffer();
                res = Some(Value::Null);
            }
            "fetchbnbusd" => {
                collector.fetch_bnb_usd();
                res = Some(Value::Null);
            }
            "gettokenquote" => {
                let token = args.first().and_then(|v| v.as_str()).unwrap_or("");
                res = Some(match collector.get_token_quote_public(token) {
                    Some(q) => Value::String(q),
                    None => Value::Null,
                });
            }
            "getquoteconversion" => {
                let quote = args.first().and_then(|v| v.as_str()).unwrap_or("");
                res = Some(match collector.get_quote_conversion_public(quote) {
                    Some(r) => json!({"rate": r}),
                    None => Value::Null,
                });
            }
            "refreshquoterate" => {
                let quote = args.first().and_then(|v| v.as_str()).unwrap_or("");
                res = Some(match collector.refresh_quote_rate_public(quote) {
                    Some(r) => json!({"rate": r}),
                    None => Value::Null,
                });
            }
            "fetchquoteratefromrpc" => {
                let quote = args.first().and_then(|v| v.as_str()).unwrap_or("");
                match collector.fetch_quote_rate_from_rpc_public(quote) {
                    Ok(Some(r)) => res = Some(f64_json(r)),
                    Ok(None) => res = Some(Value::Null),
                    Err(e) => return Err(("Error".to_string(), e)),
                }
            }
            "fetchquoteratev2" => {
                let quote = args.first().and_then(|v| v.as_str()).unwrap_or("");
                match collector.fetch_quote_rate_v2_public(quote) {
                    Ok(Some(r)) => res = Some(f64_json(r)),
                    Ok(None) => res = Some(Value::Null),
                    Err(e) => return Err(("Error".to_string(), e)),
                }
            }
            "fetchquoteratev3" => {
                let quote = args.first().and_then(|v| v.as_str()).unwrap_or("");
                let other = args.get(1).and_then(|v| v.as_str()).unwrap_or(WBNB_BSC);
                match collector.fetch_quote_rate_v3_public(quote, other) {
                    Ok(Some(r)) => res = Some(f64_json(r)),
                    Ok(None) => res = Some(Value::Null),
                    Err(e) => return Err(("Error".to_string(), e)),
                }
            }
            "fetchquoteratemultihop" => {
                let quote = args.first().and_then(|v| v.as_str()).unwrap_or("");
                res = match collector.fetch_quote_rate_multihop_public(quote) {
                    Some(r) => Some(f64_json(r)),
                    None => Some(Value::Null),
                };
            }
            "fetchlaunchpricebnb" => {
                let token = args.first().and_then(|v| v.as_str()).unwrap_or("");
                collector.fetch_launch_price_bnb_public(token);
                res = Some(Value::Null);
            }
            "applyquoteset" => {
                let token = args.first().and_then(|v| v.as_str()).unwrap_or("");
                let quote = args.get(1).and_then(|v| v.as_str()).unwrap_or("");
                let bn = args.get(2).and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
                let li = args.get(3).and_then(|v| v.as_f64()).unwrap_or(f64::NAN);
                let applied = collector.apply_quote_set_public(token, quote, bn, li);
                res = Some(Value::Bool(applied));
            }
            "loadquotemapfromdb" => match collector.load_quote_map_from_db_public() {
                Ok(Some(w)) => res = Some(f64_json(w)),
                Ok(None) => res = Some(Value::Null),
                Err(e) => return Err(("Error".to_string(), e)),
            },
            "backfillquotesets" => {
                match collector.backfill_quote_sets_public(resolver.as_mut()) {
                    Ok(()) => res = Some(Value::Null),
                    Err(e) => return Err(("Error".to_string(), e)),
                }
            }
            "applyquotesetlogs" => {
                let logs = parse_raw_logs(args.first().cloned().unwrap_or(Value::Null))
                    .map_err(|e| ("Error".to_string(), e))?;
                match collector.apply_quote_set_logs_public(&logs) {
                    Ok(()) => res = Some(Value::Null),
                    Err(e) => return Err(("Error".to_string(), e)),
                }
            }
            "fetchquotesetlogs" => {
                let from = args.first().and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
                let to = args.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0) as u64;
                match collector.fetch_quote_set_logs_public(from, to) {
                    Ok(logs) => {
                        res = Some(Value::Array(
                            logs.iter()
                                .map(|l| {
                                    json!({
                                        "address": l.address,
                                        "topics": l.topics,
                                        "data": l.data,
                                        "blockNumber": l.block_number,
                                        "logIndex": l.log_index,
                                        "transactionHash": l.transaction_hash,
                                    })
                                })
                                .collect(),
                        ))
                    }
                    Err(e) => return Err(("Error".to_string(), e)),
                }
            }
            "flushpendingduringbackfill" => {
                collector.flush_pending_during_backfill_public(resolver.as_mut());
                res = Some(Value::Null);
            }
            "stashexemptduringbackfill" => {
                let is_launch = args
                    .first()
                    .and_then(|v| v.as_str())
                    .map(|s| s == "LaunchedToDEX")
                    .unwrap_or_else(|| {
                        args.first()
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false)
                    });
                let data = args.get(1).and_then(|v| v.as_str()).unwrap_or("0x");
                res = Some(Value::Bool(collector.stash_exempt_public(is_launch, data)));
            }
            "getconfig" | "config" => {
                res = Some(collector_config_snapshot(collector));
            }
            "resolvebackfillrpcurl" => {
                res = Some(match collector.resolve_backfill_rpc_url_public() {
                    Some(u) => Value::String(u),
                    None => Value::Null,
                });
            }
            "resolvetokencreatebackfillrpcurl" => {
                res = Some(Value::String(
                    collector.resolve_token_create_backfill_rpc_url_public(),
                ));
            }
            "sessioncreatedtokens" => {}
            "quotebackfillstate" => {
                let (a, b) = collector.quote_backfill_state();
                res = Some(json!({"quoteBackfilled": a, "quoteBackfillSettled": b}));
            }
            "pendinglogssnapshot" => {
                res = Some(Value::Array(collector.pending_logs_snapshot()));
            }
            "blocktimessnapshot" => {
                res = Some(collector.block_times_snapshot());
            }
            "quoteratessnapshot" => {
                res = Some(collector.quote_rates_snapshot());
            }
            "pushfee" => {}
            _ => {}
        }
        Ok(res)
    }

    fn call_resolver(
        &mut self,
        norm: &str,
        args: &[Value],
    ) -> Result<Option<Value>, (String, String)> {
        let has_active_resolver = self
            .active
            .as_ref()
            .map(|a| a.resolver.is_some())
            .unwrap_or(false);
        let mut out: Option<Value> = None;
        let mut submit_args: Option<(TickRow, String, String)> = None;
        let mut wait_args: Option<(String, f64)> = None;
        {
            let r = if has_active_resolver {
                self.active
                    .as_mut()
                    .and_then(|a| a.resolver.as_mut())
                    .unwrap()
            } else {
                self.resolver_standalone.as_mut().unwrap()
            };
            match norm {
                "submit" => {
                    let a0 = args.first().cloned().unwrap_or(Value::Null);
                    let obj = a0.as_object();
                    let row_v = obj
                        .and_then(|o| o.get("tickRow").or_else(|| o.get("tick_row")))
                        .cloned()
                        .unwrap_or(Value::Null);
                    let platform = self
                        .active
                        .as_ref()
                        .map(|a| a.platform)
                        .unwrap_or(Platform::Fourmeme);
                    let row = parse_tick_row(&row_v, platform)?;
                    let trader = obj
                        .and_then(|o| o.get("trader"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&row.trader_address)
                        .to_string();
                    let tx_hash = obj
                        .and_then(|o| o.get("txHash").or_else(|| o.get("tx_hash")))
                        .and_then(|v| v.as_str())
                        .unwrap_or(&row.tx_hash)
                        .to_string();
                    submit_args = Some((row, trader, tx_hash));
                    out = Some(Value::Null);
                }
                "pendingfor" => {
                    let token = args.first().and_then(|v| v.as_str()).unwrap_or("");
                    out = Some(Value::from(r.pending_for(token)));
                }
                "waitforidle" | "wait_token_idle" | "waittokenidle" => {
                    let token = args.first().and_then(|v| v.as_str()).unwrap_or("");
                    let deadline = args.get(1).and_then(|v| v.as_f64()).unwrap_or(4000.0);
                    let immediate = r.wait_token_idle_register(token, deadline);
                    if immediate.is_none() {
                        out = Some(Value::Bool(true));
                    } else if deadline <= 0.0 {
                        // zero deadline -> false immediately
                        out = Some(Value::Bool(false));
                    } else {
                        wait_args = Some((token.to_string(), deadline));
                        out = Some(Value::Null);
                    }
                }
                "waiterresult" => {
                    let id = args.first().and_then(|v| v.as_u64()).unwrap_or(0);
                    out = Some(match r.waiter_result(id) {
                        Some(b) => Value::Bool(b),
                        None => Value::Null,
                    });
                }
                "getstats" => out = Some(r.get_stats()),
                "setroutereventuser" => {
                    let tx = args.first().and_then(|v| v.as_str()).unwrap_or("");
                    let user = args.get(1).and_then(|v| v.as_str()).unwrap_or("");
                    r.set_router_event_user(tx, user);
                    out = Some(Value::Null);
                }
                "stop" => {
                    r.stop();
                    out = Some(Value::Null);
                }
                "attachwss" => {
                    if args.first().map(|v| v.is_null()).unwrap_or(true) {
                        r.set_wss_channel(None);
                    } else {
                        let st = self.world.rpc.clone();
                        let msg = args
                            .first()
                            .and_then(|v| v.get("failMessage"))
                            .and_then(|v| v.as_str())
                            .unwrap_or("wss rpc fail")
                            .to_string();
                        let fail = args
                            .first()
                            .and_then(|v| v.get("fail"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        let always_null = args
                            .first()
                            .and_then(|v| v.get("null"))
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        r.set_wss_channel(Some(Box::new(FixtureWssRpcFn {
                            rpc: st,
                            fail,
                            fail_msg: msg,
                            always_null,
                        })));
                    }
                    out = Some(Value::Null);
                }
                "resetchannel" | "resetwsschannel" => {
                    r.reset_wss_channel();
                    out = Some(Value::Null);
                }
                "setbreakerstate" => {
                    let streak = args.first().and_then(|v| v.as_i64()).unwrap_or(0);
                    let until = args.get(1).and_then(|v| v.as_f64()).unwrap_or(0.0);
                    r.set_shape_breaker_state(streak, until);
                    out = Some(Value::Null);
                }
                _ => {}
            }
        }
        if let Some((row, trader, tx)) = submit_args {
            let entry_id = self.next_entry_id;
            self.next_entry_id += 1;
            {
                let r = if has_active_resolver {
                    self.active
                        .as_mut()
                        .and_then(|a| a.resolver.as_mut())
                        .unwrap()
                } else {
                    self.resolver_standalone.as_mut().unwrap()
                };
                r.submit(entry_id, row, &trader, &tx);
            }
            self.sync_resolver();
        }
        if let Some((_tok, _dl)) = wait_args {
            // Waiter registered; harness can later call waiterResult after pump.
        }
        Ok(out)
    }

    fn call_writer(
        &mut self,
        norm: &str,
        args: &[Value],
    ) -> Result<Option<Value>, (String, String)> {
        let logger = self.world.logger.clone();
        let now = self.world.clock.now_ms();
        let mut out: Option<Value> = None;
        match norm {
            "start" => {
                if let Some(w) = self.writer.as_mut() {
                    w.start(logger.as_ref(), now);
                }
                out = Some(Value::Null);
            }
            "stop" => {
                let mut db = self.world.db.borrow_mut();
                if let Some(w) = self.writer.as_mut() {
                    w.stop(&mut *db, now, logger.as_ref());
                }
                out = Some(Value::Null);
            }
            "flush" => {
                let mut db = self.world.db.borrow_mut();
                if let Some(w) = self.writer.as_mut() {
                    w.flush(&mut *db, now, logger.as_ref());
                }
                out = Some(Value::Null);
            }
            "enqueue" => {
                let kind = args.first().and_then(|v| v.as_str()).unwrap_or("token_create");
                let platform = args.get(1).and_then(|v| v.as_str()).unwrap_or("fourmeme");
                let info = args.get(2).cloned().unwrap_or(Value::Null);
                let mut db = self.world.db.borrow_mut();
                if let Some(w) = self.writer.as_mut() {
                    w.enqueue(kind, platform, &info, Some(&mut *db), now, logger.as_ref());
                }
                out = Some(Value::Null);
            }
            "getstats" => {
                if let Some(w) = self.writer.as_ref() {
                    out = Some(w.get_stats());
                }
            }
            "pumptimers" => {
                let mut db = self.world.db.borrow_mut();
                if let Some(w) = self.writer.as_mut() {
                    w.pump_timers(now, &mut *db, logger.as_ref());
                }
                out = Some(Value::Null);
            }
            _ => {}
        }
        Ok(out)
    }

    fn call_backfill(&mut self, args: &[Value]) -> Result<Value, (String, String)> {
        let err = |m: String| -> (String, String) { ("Error".to_string(), m) };
        let opts = args
            .first()
            .filter(|v| v.is_object())
            .cloned()
            .or_else(|| self.backfill.clone())
            .unwrap_or_else(|| json!({}));
        let platform_str = opts
            .get("platform")
            .and_then(|v| v.as_str())
            .unwrap_or("fourmeme")
            .to_string();
        let platform = match platform_str.as_str() {
            "flap" => Platform::Flap,
            _ => Platform::Fourmeme,
        };
        let dry_run = opts
            .get("dryRun")
            .or_else(|| opts.get("dry_run"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        let config = match opts.get("config") {
            Some(c) => normalize_token_create_backfill_config(Some(c)).map_err(err)?,
            None => BackfillConfig::defaults(),
        };
        let addresses: Vec<String> = opts
            .get("addresses")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_else(|| match platform {
                Platform::Fourmeme => vec![FM_DEFAULT_TOKEN_MANAGER_V2.to_string()],
                Platform::Flap => vec![FL_DEFAULT_PORTAL.to_string()],
            });
        let topic0 = opts
            .get("topic0")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| match platform {
                Platform::Fourmeme => FM_TOKEN_CREATE_TOPIC0.to_string(),
                Platform::Flap => FL_TOKEN_CREATED_TOPIC0.to_string(),
            });
        let module_name = opts
            .get("moduleName")
            .and_then(|v| v.as_str())
            .unwrap_or("backfill-token-creates")
            .to_string();
        let range_override = opts
            .get("rangeOverride")
            .or_else(|| opts.get("range_override"))
            .cloned();
        let mut decode_log = move |log_like: &Value, block_time_ms: f64| -> Result<Option<Value>, String> {
            let data = match log_like.get("data") {
                Some(Value::String(s)) if !s.is_empty() => s.clone(),
                _ => "0x".to_string(),
            };
            let bn = parse_int_hex(log_like.get("blockNumber"));
            let tx_hash = log_like.get("transactionHash").and_then(|v| v.as_str());
            match platform {
                Platform::Fourmeme => {
                    parse_fm_token_create_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
                Platform::Flap => {
                    parse_fl_token_created_info(&data, bn, block_time_ms, tx_hash).map(Some)
                }
            }
        };
        // Use active collector callbacks if available to record backfill rows, else local.
        let mut local_cb = RecordingCallbacks {
            enable_backfill: true,
            ..Default::default()
        };
        let tm2 = match platform {
            Platform::Fourmeme => opts
                .get("tokenManagerV2")
                .and_then(|v| v.as_str())
                .unwrap_or(FM_DEFAULT_TOKEN_MANAGER_V2)
                .to_lowercase(),
            Platform::Flap => opts
                .get("tokenManagerV2")
                .and_then(|v| v.as_str())
                .unwrap_or(FM_DEFAULT_TOKEN_MANAGER_V2)
                .to_lowercase(),
        };
        let mut rpc = FixtureChainRpc {
            rpc: self.world.rpc.clone(),
            tm2,
        };
        let logger = self.world.logger.clone();
        let result = {
            let mut db = self.world.db.borrow_mut();
            let callbacks: &mut dyn Callbacks = match self.active.as_ref() {
                Some(_a) => {
                    // Can't easily borrow callback through Rc while mutating; use local then merge
                    &mut local_cb
                }
                None => &mut local_cb,
            };
            let backfill_opts = BackfillOpts {
                platform: platform_str.clone(),
                module_name,
                addresses,
                topic0,
                decode_log: &mut decode_log,
                callbacks,
                logger: logger.as_ref(),
                config,
                rpc: Some(&mut rpc),
                db: Some(&mut *db),
                dry_run,
                range_override,
            };
            backfill_missed_token_creates(backfill_opts).map_err(err)
        };
        let summary = result?;
        if let Some(a) = self.active.as_mut() {
            let mut cb = a.callbacks.borrow_mut();
            for info in &local_cb.backfill {
                cb.backfill.push(info.clone());
                cb.events.push(("onBackfillTokenCreate".to_string(), info.clone()));
            }
        }
        Ok(summary)
    }

    fn handle_ws_frame_value(&mut self, raw: &Value) -> Result<(), String> {
        let text = match raw {
            Value::String(s) => s.clone(),
            v => v.to_string(),
        };
        if let Some(a) = self.active.as_mut() {
            let ActiveEnv {
                collector, resolver, ..
            } = a;
            collector.on_ws_frame(&text, resolver.as_mut())?;
        }
        self.sync_resolver();
        Ok(())
    }
}

struct FixtureWssRpcFn {
    rpc: Rc<RefCell<CannedRpc>>,
    fail: bool,
    fail_msg: String,
    always_null: bool,
}

impl WssRpcFn for FixtureWssRpcFn {
    fn call(&mut self, method: &str, params: &[Value], _timeout_ms: f64) -> Result<Value, String> {
        if self.fail {
            return Err(self.fail_msg.clone());
        }
        if self.always_null {
            return Ok(json!({"jsonrpc": "2.0", "result": null}));
        }
        let res = self
            .rpc
            .borrow_mut()
            .call(Some(usize::MAX), method, &Value::Array(params.to_vec()), None, None)?;
        Ok(json!({"jsonrpc": "2.0", "result": res}))
    }
}

fn call_write_spec_from_config(
    _active: &ActiveEnv,
    _norm: &str,
    _args: &[Value],
) -> Option<Value> {
    None
}

fn pull_result_json(out: Option<PullResult>) -> Value {
    match out {
        None => Value::Null,
        Some(p) => json!({
            "rows": p.rows.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
            "anchorTickCount": p.anchor_tick_count,
            "capped": p.capped,
            "partial": p.partial,
        }),
    }
}

fn num_from_value(v: Option<&Value>, default: f64) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(default),
        Some(Value::String(s)) => jsnum::string_to_number(s),
        _ => default,
    }
}

fn parse_tick_row(v: &Value, platform: Platform) -> Result<TickRow, (String, String)> {
    if v.is_null() {
        return Err(("TypeError".to_string(), "tickRow is null".to_string()));
    }
    let get = |keys: &[&str]| -> Option<&Value> {
        for k in keys {
            if let Some(x) = v.get(*k) {
                if !x.is_null() {
                    return Some(x);
                }
            }
        }
        None
    };
    let s_of = |keys: &[&str], def: &str| -> String {
        match get(keys) {
            Some(Value::String(s)) => s.clone(),
            Some(other) => js_string_of(Some(other)),
            None => def.to_string(),
        }
    };
    let opt_s = |keys: &[&str]| -> Option<String> {
        get(keys).and_then(|x| match x {
            Value::String(s) => Some(s.clone()),
            _ => None,
        })
    };
    let n_of = |keys: &[&str], def: f64| -> f64 {
        match get(keys) {
            Some(Value::Number(n)) => n.as_f64().unwrap_or(def),
            Some(Value::String(s)) => jsnum::string_to_number(s),
            Some(Value::Bool(b)) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            _ => def,
        }
    };
    let block_number = match v.get("block_number").or_else(|| v.get("blockNumber")) {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => jsnum::string_to_number(s),
        Some(Value::Null) | None => f64::NAN,
        _ => f64::NAN,
    };
    let price_usd = match v.get("price_usd").or_else(|| v.get("priceUsd")) {
        Some(Value::Number(n)) => Some(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => Some(jsnum::string_to_number(s)),
        _ => None,
    };
    let block_time = match v.get("block_time").or_else(|| v.get("blockTime")) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => iso_from_ms(n.as_f64().unwrap_or(0.0)),
        _ => "1970-01-01T00:00:00.000Z".to_string(),
    };
    let received_at = match v.get("received_at").or_else(|| v.get("receivedAt")) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => iso_from_ms(n.as_f64().unwrap_or(0.0)),
        _ => block_time.clone(),
    };
    let price_outlier = match v.get("price_outlier").or_else(|| v.get("priceOutlier")) {
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0).unwrap_or(false),
        _ => false,
    };
    Ok(TickRow {
        experiment_id: opt_s(&["experiment_id", "experimentId"]),
        token_address: s_of(&["token_address", "tokenAddress"], ""),
        tx_hash: s_of(&["tx_hash", "txHash"], ""),
        log_index: n_of(&["log_index", "logIndex"], 0.0),
        trade_type: s_of(&["trade_type", "tradeType"], "buy"),
        trader_address: s_of(&["trader_address", "traderAddress"], ""),
        sender_address: opt_s(&["sender_address", "senderAddress"]),
        price_bnb: n_of(&["price_bnb", "priceBnb"], 0.0),
        price_usd,
        bnb_amount: n_of(&["bnb_amount", "bnbAmount"], 0.0),
        token_amount: n_of(&["token_amount", "tokenAmount"], 0.0),
        price_outlier,
        block_number,
        block_time,
        received_at,
        platform: match v.get("platform").and_then(|x| x.as_str()) {
            Some(p) => p.to_string(),
            None => platform.as_str().to_string(),
        },
        quote_token: opt_s(&["quote_token", "quoteToken"]),
    })
}

fn parse_decoded_tick(v: &Value) -> DecodedTick {
    let s_of = |keys: &[&str], def: &str| -> String {
        for k in keys {
            if let Some(x) = v.get(*k) {
                if let Some(s) = x.as_str() {
                    return s.to_string();
                }
            }
        }
        def.to_string()
    };
    let n_of = |keys: &[&str], def: f64| -> f64 {
        for k in keys {
            if let Some(x) = v.get(*k) {
                if let Some(n) = x.as_f64() {
                    return n;
                }
            }
        }
        def
    };
    DecodedTick {
        token: s_of(&["token"], ""),
        trade_type: s_of(&["tradeType", "trade_type"], "buy"),
        trader: s_of(&["trader"], ""),
        price_bnb: n_of(&["priceBnb", "price_bnb"], 0.0),
        token_amount: n_of(&["tokenAmount", "token_amount"], 0.0),
        bnb_amount: n_of(&["bnbAmount", "bnb_amount"], 0.0),
        offers: v.get("offers").and_then(|x| x.as_f64()),
        funds_bnb: v
            .get("fundsBnb")
            .or_else(|| v.get("funds_bnb"))
            .and_then(|x| x.as_f64()),
        quote_token: v
            .get("quoteToken")
            .or_else(|| v.get("quote_token"))
            .and_then(|x| x.as_str())
            .map(|s| s.to_string()),
        block_number: n_of(&["blockNumber", "block_number"], f64::NAN),
        block_time_ms: n_of(&["blockTimeMs", "block_time_ms"], 0.0),
        tx_hash: s_of(&["txHash", "tx_hash"], ""),
        log_index: n_of(&["logIndex", "log_index"], 0.0),
        ws_log_at: v.get("wsLogAt").or_else(|| v.get("ws_log_at")).and_then(|x| x.as_f64()),
    }
}

fn collector_config_snapshot(c: &Collector) -> Value {
    let cfg = c.current_config();
    json!({
        "dryRun": cfg.dry_run,
        "endpointFrom": cfg.endpoint_from,
        "endpoint": cfg.endpoint,
        "tokenManagerV2": cfg.token_manager_v2,
        "tokenManagerV1": cfg.token_manager_v1,
        "subscribeV1": cfg.subscribe_v1,
        "portal": cfg.portal,
        "wsUrl": cfg.ws_url,
        "pingIntervalMs": cfg.ping_interval_ms,
        "reconnect": {"minDelayMs": cfg.reconnect.min_delay_ms, "maxDelayMs": cfg.reconnect.max_delay_ms},
        "tickBuffer": {
            "flushIntervalMs": cfg.tick_buffer.flush_interval_ms,
            "flushThreshold": cfg.tick_buffer.flush_threshold,
            "batchSize": cfg.tick_buffer.batch_size,
            "alertThresholdRows": cfg.tick_buffer.alert_threshold_rows,
            "alertReAlertMs": cfg.tick_buffer.alert_re_alert_ms,
        },
        "minTickBnb": cfg.min_tick_bnb,
        "bnbUsd": {"refreshMs": cfg.bnb_usd_refresh_ms},
        "quoteRate": {
            "ttlMs": cfg.quote_rate.ttl_ms,
            "staleMaxMs": cfg.quote_rate.stale_max_ms,
            "negTtlMs": cfg.quote_rate.neg_ttl_ms,
            "v2MinWbnbReserve": cfg.quote_rate.v2_min_wbnb_reserve,
            "retryDelayMs": cfg.quote_rate.retry_delay_ms,
            "retryMaxAttempts": cfg.quote_rate.retry_max_attempts,
            "backfillRpcUrl": cfg.quote_rate.backfill_rpc_url,
            "fullBackfillMinutes": cfg.quote_rate.full_backfill_minutes,
            "pendingBackfillMax": cfg.quote_rate.pending_backfill_max,
        },
        "tokenCreateBackfill": {
            "enabled": cfg.token_create_backfill.enabled,
            "maxBlocks": cfg.token_create_backfill.max_blocks,
            "overlapBlocks": cfg.token_create_backfill.overlap_blocks,
            "chunkBlocks": cfg.token_create_backfill.chunk_blocks,
            "rpcUrl": cfg.token_create_backfill.rpc_url,
        },
        "_tickFlushIntervalMs": cfg.tick_buffer.flush_interval_ms,
        "_tickFlushThreshold": cfg.tick_buffer.flush_threshold,
        "_tickBatchSize": cfg.tick_buffer.batch_size,
        "_tickAlertThresholdRows": cfg.tick_buffer.alert_threshold_rows,
        "_tickAlertReAlertMs": cfg.tick_buffer.alert_re_alert_ms,
        "_minTickBnb": cfg.min_tick_bnb,
        "_quoteRetryDelayMs": cfg.quote_rate.retry_delay_ms,
        "_quoteRetryMaxAttempts": cfg.quote_rate.retry_max_attempts,
        "_v2MinWbnbReserve": cfg.quote_rate.v2_min_wbnb_reserve,
    })
}

// ── Pure call targets ───────────────────────────────────────────────────

fn call_pure_target(
    target: &str,
    args: &[Value],
    world: &WorldShared,
) -> Result<Option<Value>, (String, String)> {
    let bare = target.rsplit('.').next().unwrap_or(target);
    let norm = bare
        .trim_start_matches('_')
        .chars()
        .filter(|c| *c != '_')
        .collect::<String>()
        .to_lowercase();
    let err = |m: String| -> (String, String) { ("Error".to_string(), m) };
    match norm.as_str() {
        "extractroutereventusers" => {
            let log = args.first().cloned().unwrap_or(Value::Null);
            match extract_router_event_users(&log) {
                Ok(None) => Ok(Some(Value::Null)),
                Ok(Some(r)) => Ok(Some(json!({"txHash": r.tx_hash, "users": r.users}))),
                Err(e) => Err((e.name().to_string(), e.message().to_string())),
            }
        }
        "routereventsubscription" | "routereventsubscriptionfactory" => {
            Ok(Some(router_event_subscription()))
        }
        "normalizetokencreatebackfillconfig" => {
            let raw = args.first();
            match normalize_token_create_backfill_config(raw) {
                Ok(cfg) => Ok(Some(json!({
                    "enabled": cfg.enabled,
                    "maxBlocks": cfg.max_blocks,
                    "overlapBlocks": cfg.overlap_blocks,
                    "chunkBlocks": cfg.chunk_blocks,
                    "rpcUrl": cfg.rpc_url,
                }))),
                Err(m) => Err(err(m)),
            }
        }
        "plantokencreatebackfillrange" => {
            let a = args.first().cloned().unwrap_or(Value::Null);
            let (wm, head, ov, mb) = if let Some(arr) = a.as_array() {
                (
                    num_from_value(arr.first(), f64::NAN),
                    num_from_value(arr.get(1), f64::NAN),
                    num_from_value(arr.get(2), f64::NAN),
                    num_from_value(arr.get(3), f64::NAN),
                )
            } else {
                (
                    num_from_value(a.get("watermarkBlock"), f64::NAN),
                    num_from_value(a.get("headBlock"), f64::NAN),
                    num_from_value(a.get("overlapBlocks"), f64::NAN),
                    num_from_value(a.get("maxBlocks"), f64::NAN),
                )
            };
            Ok(Some(match plan_token_create_backfill_range(wm, head, ov, mb) {
                None => Value::Null,
                Some(r) => json!({
                    "fromBlock": r.from_block,
                    "toBlock": r.to_block,
                    "truncated": r.truncated,
                }),
            }))
        }
        "is dustv2wbnbreserve" | "isdustv2wbnbreserve" => {
            let wei = match args.first() {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Object(m)) => match m.get("$bigint") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "0".to_string(),
                },
                Some(Value::Number(n)) => jsnum::number_to_string(n.as_f64().unwrap_or(0.0)),
                _ => String::new(),
            };
            let min_bnb = if args.len() > 1 {
                num_from_value(args.get(1), 0.01)
            } else {
                0.01
            };
            Ok(Some(Value::Bool(
                richer_collector::quote_rate::is_dust_v2_wbnb_reserve(&wei, min_bnb),
            )))
        }
        "p0bnbfrommaxraising" => {
            let wei = match args.first() {
                Some(Value::String(s)) => s.clone(),
                Some(Value::Number(n)) => jsnum::number_to_string(n.as_f64().unwrap_or(0.0)),
                Some(Value::Object(m)) => match m.get("$bigint") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "0".to_string(),
                },
                _ => String::new(),
            };
            let rate = num_from_value(args.get(1), f64::NAN);
            Ok(Some(match richer_collector::quote_rate::p0_bnb(&wei, rate) {
                Some(x) => f64_json(x),
                None => Value::Null,
            }))
        }
        "resolveankrhttpfromenv" | "resolveankrhttpurlfromenv" => {
            let e = if let Some(Value::Object(m)) = args.first() {
                let owned: Vec<(String, String)> = m
                    .iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                    .collect();
                let pairs: Vec<(&str, &str)> = owned
                    .iter()
                    .map(|(k, v)| (k.as_str(), v.as_str()))
                    .collect();
                EnvConfig::from_pairs(&pairs)
            } else {
                world.env.clone()
            };
            Ok(Some(match resolve_ankr_http_from_env(&e) {
                Some(u) => Value::String(u),
                None => Value::Null,
            }))
        }
        "topic0of" | "id" => {
            let sig = args.first().and_then(|v| v.as_str()).unwrap_or("");
            Ok(Some(Value::String(topic0_of(sig))))
        }
        "v2rate" => {
            let a = args.first().cloned().unwrap_or(Value::Null);
            let get_s = |k: &str, idx: usize| -> String {
                if let Some(arr) = a.as_array() {
                    return match arr.get(idx) {
                        Some(Value::String(s)) => s.clone(),
                        Some(v) => js_string_of(Some(v)),
                        None => String::new(),
                    };
                }
                a.get(k)
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        other => js_string_of(Some(other)),
                    })
                    .unwrap_or_default()
            };
            let r0 = get_s("reserve0", 0);
            let r1 = get_s("reserve1", 1);
            let token0 = get_s("token0", 2);
            let quote = get_s("quote", 3);
            let dec = if let Some(arr) = a.as_array() {
                num_from_value(arr.get(4), f64::NAN)
            } else {
                num_from_value(a.get("quoteDecimals"), f64::NAN)
            };
            match richer_collector::quote_rate::v2_rate(&r0, &r1, &token0, &quote, dec) {
                Ok(Some(x)) => Ok(Some(f64_json(x))),
                Ok(None) => Ok(Some(Value::Null)),
                Err(e) => Err(err(e)),
            }
        }
        "v3otherperquote" => {
            let a = args.first().cloned().unwrap_or(Value::Null);
            let get_s = |k: &str, idx: usize| -> String {
                if let Some(arr) = a.as_array() {
                    return match arr.get(idx) {
                        Some(Value::String(s)) => s.clone(),
                        Some(v) => js_string_of(Some(v)),
                        None => String::new(),
                    };
                }
                a.get(k)
                    .map(|v| match v {
                        Value::String(s) => s.clone(),
                        other => js_string_of(Some(other)),
                    })
                    .unwrap_or_default()
            };
            let sqrtp = get_s("sqrtPriceX96", 0);
            let token0 = get_s("token0", 1);
            let quote = get_s("quote", 2);
            let dec = if let Some(arr) = a.as_array() {
                num_from_value(arr.get(3), f64::NAN)
            } else {
                num_from_value(a.get("quoteDecimals"), f64::NAN)
            };
            Ok(Some(match richer_collector::quote_rate::v3_other_per_quote(
                &sqrtp, &token0, &quote, dec,
            ) {
                Some(x) => f64_json(x),
                None => Value::Null,
            }))
        }
        "multihoprate" => {
            let out = match args.first() {
                Some(Value::String(s)) => s.clone(),
                Some(v) => js_string_of(Some(v)),
                None => String::new(),
            };
            Ok(Some(match richer_collector::quote_rate::multihop_rate(&out) {
                Some(x) => f64_json(x),
                None => Value::Null,
            }))
        }
        "parsefmtokencreateinfo" | "parsetokencreateinfo" => {
            let data = args.first().and_then(|v| v.as_str()).unwrap_or("0x");
            let bn = num_from_value(args.get(1), f64::NAN);
            let btm = num_from_value(args.get(2), f64::NAN);
            let tx = args.get(3).and_then(|v| v.as_str());
            match parse_fm_token_create_info(data, bn, btm, tx) {
                Ok(v) => Ok(Some(v)),
                Err(e) => Err(err(e)),
            }
        }
        "parsefltokencreatedinfo" | "parsetokencreatedinfo" => {
            let data = args.first().and_then(|v| v.as_str()).unwrap_or("0x");
            let bn = num_from_value(args.get(1), f64::NAN);
            let btm = num_from_value(args.get(2), f64::NAN);
            let tx = args.get(3).and_then(|v| v.as_str());
            match parse_fl_token_created_info(data, bn, btm, tx) {
                Ok(v) => Ok(Some(v)),
                Err(e) => Err(err(e)),
            }
        }
        "loadtokencreatewatermark" => {
            let platform = args
                .iter()
                .rev()
                .find_map(|v| v.as_str())
                .unwrap_or("fourmeme")
                .to_string();
            let mut db = world.db.borrow_mut();
            match load_token_create_watermark(&mut *db, &platform) {
                Ok(Some(w)) => Ok(Some(f64_json(w))),
                Ok(None) => Ok(Some(Value::Null)),
                Err(e) => Err(err(e)),
            }
        }
        "backfillmissedtokencreates" => {
            // Handled by Runner::call_backfill (needs fixture context); signal not-a-pure-target.
            Ok(None)
        }
        _ => Ok(None),
    }
}

// ── Projections & comparison ────────────────────────────────────────────

fn run_ring_json(ring: &richer_collector::tick_ring::TokenRing) -> Value {
    let mut m = Map::new();
    for (tok, e) in ring.entries.iter() {
        m.insert(
            tok.clone(),
            json!({
                "head": e.head.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
                "tail": e.tail.iter().map(|r| r.to_json()).collect::<Vec<_>>(),
                "total": e.total,
                "lastPushAt": e.last_push_at,
                "partial": e.partial,
            }),
        );
    }
    Value::Object(m)
}

fn callback_derived_event_rows(active: &ActiveEnv) -> Vec<Value> {
    let cb = active.callbacks.borrow();
    let plat = active.platform.as_str();
    let mut rows = Vec::new();
    let make = |kind: &str, info: &Value| -> Value {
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
        json!({
            "kind": kind,
            "platform": plat,
            "token_address": token_address,
            "payload": info,
            "block_time": block_time,
        })
    };
    // Preserve callback invocation order across kinds.
    for (name, info) in &cb.events {
        let kind = match name.as_str() {
            "onTokenCreate" | "onBackfillTokenCreate" => Some("token_create"),
            "onGraduation" => Some("graduation"),
            "onQuoteSet" => Some("token_quote_set"),
            _ => None,
        };
        if let Some(k) = kind {
            rows.push(make(k, info));
        }
    }
    rows
}

fn capture_projections(r: &Runner) -> Value {
    let mut m = Map::new();
    // tickRows: current buffer + hook-buffered history candidates handled in compare
    let tick_rows = r
        .active
        .as_ref()
        .map(|a| a.collector.tick_buffer.iter().map(|t| t.to_json()).collect::<Vec<_>>())
        .unwrap_or_default();
    m.insert("tickRows".into(), Value::Array(tick_rows.clone()));
    let all_ticks = r
        .active
        .as_ref()
        .map(|a| {
            a.hooks
                .buffered
                .borrow()
                .iter()
                .map(|t| t.to_json())
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    m.insert("allTickRows".into(), Value::Array(all_ticks));
    // eventRows: db wss_events inserts (+ callback-derived candidate separately)
    let event_rows: Vec<Value> = {
        let db = r.world.db.borrow();
        db.inserts
            .iter()
            .filter(|(t, _)| t == "wss_events")
            .flat_map(|(_, rows)| rows.clone())
            .collect()
    };
    m.insert("eventRows".into(), Value::Array(event_rows.clone()));
    let derived = r
        .active
        .as_ref()
        .map(callback_derived_event_rows)
        .unwrap_or_default();
    m.insert("callbackEventRows".into(), Value::Array(derived));
    // stats
    let (stats, collector_stats, resolver_stats, writer_stats) = {
        let collector_stats = r
            .active
            .as_ref()
            .map(|a| a.collector.get_stats())
            .unwrap_or(Value::Null);
        let resolver_stats = if let Some(a) = r.active.as_ref() {
            a.resolver.as_ref().map(|x| x.get_stats())
        } else {
            r.resolver_standalone.as_ref().map(|x| x.get_stats())
        }
        .unwrap_or(Value::Null);
        let writer_stats = r.writer.as_ref().map(|w| w.get_stats()).unwrap_or(Value::Null);
        let primary = if !collector_stats.is_null() {
            collector_stats.clone()
        } else if !writer_stats.is_null() {
            writer_stats.clone()
        } else {
            resolver_stats.clone()
        };
        (primary, collector_stats, resolver_stats, writer_stats)
    };
    m.insert("stats".into(), stats);
    m.insert("collectorStats".into(), collector_stats);
    m.insert("resolverStats".into(), resolver_stats);
    m.insert("writerStats".into(), writer_stats);
    // sentFrames
    let sent_frames = r
        .active
        .as_ref()
        .map(|a| a.collector.sent_frames.clone())
        .unwrap_or_default();
    m.insert("sentFrames".into(), Value::Array(sent_frames.clone()));
    // callbacks
    let cb_val = if let Some(a) = r.active.as_ref() {
        let cb = a.callbacks.borrow();
        json!({
            "tokenCreate": cb.token_create,
            "tick": cb.tick,
            "graduation": cb.graduation,
            "quoteSet": cb.quote_set,
            "backfillTokenCreate": cb.backfill,
            "events": cb.events.iter().map(|(k, v)| json!({"name": k, "info": v})).collect::<Vec<_>>(),
        })
    } else {
        json!({"tokenCreate": [], "tick": [], "graduation": [], "quoteSet": [], "backfillTokenCreate": [], "events": []})
    };
    m.insert("callbacks".into(), cb_val);
    // ring / pull
    let ring_val = r
        .active
        .as_ref()
        .map(|a| run_ring_json(&a.collector.ring))
        .unwrap_or(Value::Null);
    m.insert("ring".into(), ring_val);
    let last_pull = r
        .active
        .as_ref()
        .and_then(|a| a.last_pull.clone())
        .or_else(|| r.last_pull.clone())
        .unwrap_or(Value::Null);
    m.insert("pullTokenTicks".into(), last_pull);
    m.insert(
        "pullResults".into(),
        Value::Array(r.pull_results.clone()),
    );
    // quote caches / state
    let (quote_cache, token_quote, non_bnb, quote_set_blocks, unknown_topic0, pending_logs, block_times, token_create_block, processed_len) =
        if let Some(a) = r.active.as_ref() {
            let c = &a.collector;
            let mut qm = Map::new();
            for (q, e) in c.quote_rates_cache().entries.iter() {
                qm.insert(
                    q.clone(),
                    json!({"rate": opt_f64_json(e.rate), "fetchedAtMs": e.fetched_at_ms, "negative": e.negative}),
                );
            }
            let mut tqm = Map::new();
            for (k, v) in c.token_quote_cache().iter() {
                tqm.insert(k.clone(), Value::String(v.clone()));
            }
            let mut nbm = Map::new();
            for (k, v) in c.non_bnb_quote_map().iter() {
                nbm.insert(k.clone(), Value::String(v.clone()));
            }
            let mut qsb = Map::new();
            for (k, v) in c.quote_set_blocks_map().iter() {
                qsb.insert(k.clone(), json!([v.0, v.1]));
            }
            let mut um = Map::new();
            for (k, v) in c.unknown_topic0_map().iter() {
                um.insert(k.clone(), Value::from(*v));
            }
            let mut tcb = Map::new();
            for (k, v) in c.token_create_block_map().iter() {
                tcb.insert(k.clone(), f64_json(*v));
            }
            (
                Value::Object(qm),
                Value::Object(tqm),
                Value::Object(nbm),
                Value::Object(qsb),
                Value::Object(um),
                Value::Array(c.pending_logs_snapshot()),
                c.block_times_snapshot(),
                Value::Object(tcb),
                c.processed_tick_keys_len(),
            )
        } else {
            (
                Value::Object(Map::new()),
                Value::Object(Map::new()),
                Value::Object(Map::new()),
                Value::Object(Map::new()),
                Value::Object(Map::new()),
                Value::Array(Vec::new()),
                Value::Object(Map::new()),
                Value::Object(Map::new()),
                0,
            )
        };
    m.insert("quoteCache".into(), quote_cache);
    m.insert("quoteRates".into(), m.get("quoteCache").cloned().unwrap_or(Value::Null));
    m.insert("tokenQuote".into(), token_quote);
    m.insert("nonBnbQuote".into(), non_bnb);
    m.insert("quoteSetBlocks".into(), quote_set_blocks);
    m.insert("unknownTopic0".into(), unknown_topic0);
    m.insert("pendingLogs".into(), pending_logs);
    m.insert("blockTimes".into(), block_times);
    m.insert("tokenCreateBlock".into(), token_create_block);
    m.insert("dedupeSetSize".into(), Value::from(processed_len as i64));
    let pending_bf = r
        .active
        .as_ref()
        .map(|a| {
            let snap = a.collector.pending_during_backfill_snapshot();
            json!({
                "length": snap.len(),
                "items": snap.into_iter().map(|(l, bts)| json!({"logEntry": l, "blockTimeSec": bts})).collect::<Vec<_>>(),
            })
        })
        .unwrap_or(Value::Null);
    m.insert("pendingDuringBackfill".into(), pending_bf);
    // hooks / latency / factor / pool
    let hooks_val = r
        .active
        .as_ref()
        .map(|a| {
            json!({
                "emitted": (*a.hooks.emitted.borrow()).clone(),
                "buffered": a.hooks.buffered.borrow().iter().map(|x| x.to_json()).collect::<Vec<_>>(),
                "hwm": (*a.hooks.hwm.borrow()).clone(),
                "events": a.hooks.events.borrow().iter().map(|(k, v)| json!({"name": k, "value": v})).collect::<Vec<_>>(),
            })
        })
        .unwrap_or(Value::Null);
    m.insert("hooks".into(), hooks_val);
    let latency_val = r
        .active
        .as_ref()
        .map(|a| {
            a.latency
                .borrow()
                .iter()
                .map(|l| {
                    json!({
                        "token": l.token,
                        "blockTimeMs": l.block_time_ms,
                        "wsLogAt": l.ws_log_at,
                        "emitAt": l.emit_at,
                        "platform": l.platform,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    m.insert("latency".into(), Value::Array(latency_val));
    let factor_val = r
        .active
        .as_ref()
        .map(|a| {
            let f = a.factor.borrow();
            json!({
                "registers": f.registers.iter().map(|(t, i)| json!({
                    "token": t,
                    "createdAtMs": i.created_at_ms,
                    "totalSupply": i.total_supply,
                    "name": i.name,
                    "symbol": i.symbol,
                    "creatorAddress": i.creator_address,
                    "createTxHash": i.create_tx_hash,
                    "platform": i.platform,
                })).collect::<Vec<_>>(),
                "processTicks": f.process_ticks,
                "walletTicks": f.wallet_ticks,
                "launchPrices": f.launch_prices.iter().map(|(t, p)| json!({"token": t, "p0": p})).collect::<Vec<_>>(),
                "events": f.events.iter().map(|(k, v)| json!({"name": k, "value": v})).collect::<Vec<_>>(),
            })
        })
        .unwrap_or(Value::Null);
    m.insert("factor".into(), factor_val);
    let pool_val = r
        .active
        .as_ref()
        .map(|a| {
            let p = a.pool.borrow();
            json!({
                "added": p.added.iter().map(|x| json!({
                    "token": x.token,
                    "chain": x.chain,
                    "platform": x.platform,
                    "data_source": x.data_source,
                    "name": x.name,
                    "symbol": x.symbol,
                    "created_at": x.created_at,
                    "current_price_usd": x.current_price_usd,
                    "creator_address": x.creator_address,
                })).collect::<Vec<_>>(),
                "priceUpdates": p.price_updates.iter().map(|(t, c, p, r)| json!({
                    "token": t, "chain": c, "priceUsd": p, "receivedAt": r
                })).collect::<Vec<_>>(),
            })
        })
        .unwrap_or(Value::Null);
    m.insert("pool".into(), pool_val);
    // db writes / writer queue
    let db_writes = r.world.db.borrow().writes.clone();
    m.insert("db_writes".into(), Value::Array(db_writes.clone()));
    m.insert("dbWrites".into(), Value::Array(db_writes));
    let writer_queue = r
        .writer
        .as_ref()
        .map(|w| Value::Array(w.queue.iter().map(|x| x.to_json()).collect()))
        .unwrap_or(Value::Null);
    m.insert("writerQueue".into(), writer_queue);
    m.insert(
        "errors".into(),
        Value::Array(r.errors.clone()),
    );
    m.insert(
        "error".into(),
        r.errors.last().cloned().unwrap_or(Value::Null),
    );
    m.insert("callResults".into(), Value::Array(r.call_results.clone()));
    m.insert("calls".into(), Value::Array(r.call_results.clone()));
    m.insert("resolvedRows".into(), Value::Array(r.resolved_rows.clone()));
    m.insert("pushRows".into(), Value::Array(r.resolved_rows.clone()));
    if r.active.is_none() {
        m.insert("rows".into(), Value::Array(r.resolved_rows.clone()));
    }
    m.insert(
        "resolverState".into(),
        r.active
            .as_ref()
            .and_then(|a| a.resolver.as_ref())
            .or(r.resolver_standalone.as_ref())
            .map(|res| {
                json!({
                    "pendingRetryTimers": res.pending_retry_timers(),
                    "backlog": res.backlog_len(),
                    "idleWaiters": res.idle_waiters_len(),
                    "kindCache": res.kind_cache.len(),
                    "txFromCache": res.tx_from_cache.len(),
                    "routerEventMap": res.router_event_map.len(),
                    "blockCache": res.block_tx_cache.len(),
                    "resolvedOut": res.resolved_out_len(),
                    "wssAttached": res.wss_fn_attached(),
                })
            })
            .unwrap_or(Value::Null),
    );
    m.insert("sentFrames".into(), Value::Array(sent_frames));
    if !r.snapshots.is_empty() {
        m.insert("snapshots".into(), Value::Array(r.snapshots.clone()));
    }
    Value::Object(m)
}

fn errors_match(expected: &Value, actual: &Value) -> Vec<Diff> {
    let mut out = Vec::new();
    match (expected.as_array(), actual.as_array()) {
        (Some(exp), Some(act)) => {
            if exp.len() != act.len() {
                out.push(Diff {
                    path: "errors".into(),
                    js: Some(format!("len {}", exp.len())),
                    rust: Some(format!("len {}", act.len())),
                    reason: "array-length",
                });
                return out;
            }
            for (i, (e, a)) in exp.iter().zip(act.iter()).enumerate() {
                if let Some(eo) = e.as_object() {
                    if let Some(opi) = eo.get("opIndex") {
                        if a.get("opIndex") != Some(opi) {
                            out.push(Diff {
                                path: format!("errors[{}].opIndex", i),
                                js: Some(opi.to_string()),
                                rust: Some(a.get("opIndex").map(|x| x.to_string()).unwrap_or_default()),
                                reason: "value-diff",
                            });
                        }
                    }
                    if let Some(name) = eo.get("name").or_else(|| eo.get("errorName")) {
                        if a.get("name") != Some(name) {
                            out.push(Diff {
                                path: format!("errors[{}].name", i),
                                js: Some(name.to_string()),
                                rust: Some(a.get("name").map(|x| x.to_string()).unwrap_or_default()),
                                reason: "value-diff",
                            });
                        }
                    }
                    if let Some(sub) = eo.get("messageContains").and_then(|v| v.as_str()) {
                        let msg = a.get("message").and_then(|v| v.as_str()).unwrap_or("");
                        if !msg.contains(sub) {
                            out.push(Diff {
                                path: format!("errors[{}].message", i),
                                js: Some(format!("contains {:?}", sub)),
                                rust: Some(msg.to_string()),
                                reason: "value-diff",
                            });
                        }
                    } else if let Some(m) = eo.get("message") {
                        if a.get("message") != Some(m) {
                            out.push(Diff {
                                path: format!("errors[{}].message", i),
                                js: Some(m.to_string()),
                                rust: Some(a.get("message").map(|x| x.to_string()).unwrap_or_default()),
                                reason: "value-diff",
                            });
                        }
                    }
                } else {
                    out.extend(compare_json(e, a, &CompareOptions::default()));
                }
            }
        }
        _ => out.extend(compare_json(expected, actual, &CompareOptions::default())),
    }
    out
}

fn compare_key(
    key: &str,
    expected: &Value,
    actual: &Value,
    opts: &CompareOptions,
) -> Vec<Diff> {
    if key == "errors" {
        return errors_match(expected, actual);
    }
    if key == "error" && expected != actual {
        // single error expectation can use {name, messageContains}
        if let Some(eo) = expected.as_object() {
            if eo.contains_key("messageContains") {
                return errors_match(
                    &Value::Array(vec![expected.clone()]),
                    &Value::Array(vec![actual.clone()]),
                );
            }
        }
    }
    compare_with_subset_fallback(expected, actual, opts)
}

fn prune_actual(expected: &Value, actual: &Value) -> Value {
    match (expected, actual) {
        (Value::Object(eo), Value::Object(ao)) => {
            let mut m = Map::new();
            for (k, ev) in eo {
                if let Some(av) = ao.get(k) {
                    m.insert(k.clone(), prune_actual(ev, av));
                }
            }
            Value::Object(m)
        }
        (Value::Array(ea), Value::Array(aa)) => {
            if ea.len() != aa.len() {
                return actual.clone();
            }
            Value::Array(
                ea.iter()
                    .zip(aa.iter())
                    .map(|(e, a)| prune_actual(e, a))
                    .collect(),
            )
        }
        _ => actual.clone(),
    }
}

fn compare_with_subset_fallback(expected: &Value, actual: &Value, opts: &CompareOptions) -> Vec<Diff> {
    let strict = compare_json(expected, actual, opts);
    if strict.is_empty() {
        return strict;
    }
    // If the only mismatches are extra fields we project beyond the recorder's
    // projection, retry with expected-key pruning (expected object is a subset).
    let pruned = prune_actual(expected, actual);
    let subset = compare_json(expected, &pruned, opts);
    if subset.is_empty() {
        Vec::new()
    } else {
        strict
    }
}

fn projection_candidates(key: &str, actual: &Value) -> Vec<Value> {
    let base = actual.get(key).cloned().unwrap_or(Value::Null);
    let mut out = vec![base];
    if key == "tickRows" {
        if let Some(v) = actual.get("allTickRows") {
            out.push(v.clone());
        }
        // db upsert wss_price_ticks rows
        if let Some(writes) = actual.get("db_writes").and_then(|v| v.as_array()) {
            let ups: Vec<Value> = writes
                .iter()
                .filter(|w| w.get("op").and_then(|o| o.as_str()) == Some("upsert"))
                .filter(|w| w.get("table").and_then(|t| t.as_str()) == Some("wss_price_ticks"))
                .filter_map(|w| w.get("payload").and_then(|p| p.as_array().cloned()))
                .flatten()
                .collect();
            out.push(Value::Array(ups));
        }
    }
    if key == "eventRows" {
        if let Some(v) = actual.get("callbackEventRows") {
            out.push(v.clone());
        }
        // combined db inserts + callback derived
        let a = actual.get("eventRows").cloned().unwrap_or(json!([]));
        let b = actual.get("callbackEventRows").cloned().unwrap_or(json!([]));
        if let (Some(aa), Some(bb)) = (a.as_array(), b.as_array()) {
            let mut merged = a.clone();
            if let Some(m) = merged.as_array_mut() {
                m.extend(bb.iter().cloned());
            }
            out.push(merged);
            let mut merged2 = b.clone();
            if let Some(m) = merged2.as_array_mut() {
                m.extend(aa.iter().cloned());
            }
            out.push(merged2);
        }
    }
    if key == "callbacks" {
        if let Some(ev) = actual.get("callbacks").and_then(|c| c.get("events")).cloned() {
            out.push(ev);
        }
    }
    if key == "pullTokenTicks" {
        if let Some(arr) = actual.get("pullResults").and_then(|v| v.as_array()) {
            if let Some(last) = arr.last() {
                out.push(last.clone());
            }
        }
    }
    out
}

fn compare_fixture_expect(r: &Runner, fx: &Value) -> Result<(), String> {
    let expect = match fx.get("expect") {
        Some(e) => e,
        None => return Ok(()),
    };
    let actual = capture_projections(r);
    let mut diffs: Vec<String> = Vec::new();
    let opts = CompareOptions {
        float_abs_tol: 1e-9,
        float_rel_tol: 1e-9,
        max_diffs: 50,
    };
    let js_only_keys: HashSet<String> = expect
        .get("jsOnly")
        .and_then(|v| v.as_array())
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect()
        })
        .unwrap_or_default();
    let empty = Map::new();
    let proj = expect
        .get("projections")
        .and_then(|v| v.as_object())
        .unwrap_or(&empty);
    for (k, expected) in proj.iter() {
        if js_only_keys.contains(k) {
            continue;
        }
        let cands = projection_candidates(k, &actual);
        let mut best: Option<Vec<Diff>> = None;
        for c in cands.iter() {
            let d = compare_key(k, expected, c, &opts);
            if d.is_empty() {
                best = Some(Vec::new());
                break;
            }
            if best.is_none() || d.len() < best.as_ref().unwrap().len() {
                best = Some(d);
            }
        }
        let d = best.unwrap_or_default();
        if !d.is_empty() {
            let mut lines = format!("projection '{}' diff ({} diffs):", k, d.len());
            for df in d.iter().take(20) {
                lines.push_str(&format!(
                    "\n    path={} reason={} js={} rust={}",
                    df.path,
                    df.reason,
                    df.js.as_deref().unwrap_or("<missing>"),
                    df.rust.as_deref().unwrap_or("<missing>")
                ));
            }
            diffs.push(lines);
        }
    }
    // top-level expect.error
    if let Some(e) = expect.get("error") {
        if !e.is_null() {
            let last = r.errors.last().cloned().unwrap_or(Value::Null);
            let d = compare_key("error", e, &last, &opts);
            if !d.is_empty() {
                diffs.push(format!("expect.error diff: {:?}", d));
            }
        }
    }
    if let Some(errs) = expect.get("errors") {
        if !errs.is_null() {
            let d = errors_match(&errs, &Value::Array(r.errors.clone()));
            if !d.is_empty() {
                diffs.push(format!("expect.errors diff: {:?}", d));
            }
        }
    }
    if let Some(lc) = expect.get("logContains").and_then(|v| v.as_array()) {
        for needle in lc {
            if let Some(s) = needle.as_str() {
                if !r.world.logger.contains(s) {
                    diffs.push(format!("logContains missing: {:?}", s));
                }
            }
        }
    }
    if !diffs.is_empty() {
        return Err(diffs.join("\n"));
    }
    Ok(())
}

// ── Fixture runner ──────────────────────────────────────────────────────

fn run_fixture(fx: &Value) -> Result<(), String> {
    let clock_start = fx
        .get("clock")
        .and_then(|c| c.get("startMs"))
        .and_then(|v| v.as_f64())
        .unwrap_or(DEFAULT_CLOCK_MS);
    let env = {
        let vars = fx.get("env").and_then(|e| e.as_object());
        match vars {
            Some(m) => {
                let pairs: Vec<(&str, &str)> = m
                    .iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| (k.as_str(), s)))
                    .collect();
                EnvConfig::from_pairs(&pairs)
            }
            None => EnvConfig::new(),
        }
    };
    let world = WorldShared {
        clock: SharedClock::new(clock_start),
        logger: Rc::new(RecordingLogger::new()),
        env,
        rpc: Rc::new(RefCell::new(CannedRpc::default())),
        db: Rc::new(RefCell::new(FixtureDb::default())),
    };
    let mut runner = Runner::new(world.clone());
    let ops = fx
        .get("ops")
        .and_then(|o| o.as_array())
        .ok_or_else(|| "missing ops".to_string())?;
    for (idx, op) in ops.iter().enumerate() {
        if op.get("jsOnly").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
        // timeline: set fake clock to epoch + t_ms silently for non-clock ops
        if let Some(t_ms) = op.get("t_ms").and_then(|v| v.as_f64()) {
            let target = runner.epoch + t_ms;
            let is_clock_op = matches!(
                kind,
                "clock_advance_ms" | "timer_advance_ms" | "clockSetMs"
            );
            if !is_clock_op && target > world.clock.now_ms() {
                world.clock.set(target);
            }
        }
        let res: Result<(), (String, String)> = match kind {
            "call" => {
                let target = op.get("target").and_then(|v| v.as_str()).unwrap_or("");
                let args = op
                    .get("args")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                match runner.do_call(idx, target, &args) {
                    Ok(v) => {
                        runner.call_results.push(v);
                        Ok(())
                    }
                    Err(e) => Err(e),
                }
            }
            "new_collector" => {
                let platform = match op.get("platform").and_then(|v| v.as_str()).unwrap_or("fourmeme") {
                    "flap" => Platform::Flap,
                    "fourmeme" => Platform::Fourmeme,
                    other => {
                        runner.record_op_error(idx, "Error", &format!("unsupported platform {}", other));
                        continue;
                    }
                };
                let raw_config = op.get("config").cloned().unwrap_or(json!({}));
                let full_config = wrap_config_if_section(platform, &raw_config);
                let callbacks_spec = op.get("callbacks").cloned().unwrap_or(Value::Null);
                let (et, etk, eg, eqs, eb) = parse_cb_flags(&callbacks_spec);
                let cb = Rc::new(RefCell::new(RecordingCallbacks {
                    enable_token_create: et,
                    enable_tick: etk,
                    enable_graduation: eg,
                    enable_quote_set: eqs,
                    enable_backfill: eb,
                    ..Default::default()
                }));
                let factor = Rc::new(RefCell::new(RecordingFactor::new()));
                let pool = Rc::new(RefCell::new(RecordingPool {
                    add_result: true,
                    ..Default::default()
                }));
                let hooks = RecordingHooks::default();
                let latency = Rc::new(RefCell::new(Vec::new()));
                let (ws, ws_rec) = MockWs::new();
                let tm2 = tm2_from_config(platform, &full_config);
                let rpc_impl = FixtureChainRpc {
                    rpc: world.rpc.clone(),
                    tm2,
                };
                let deps = CollectorDeps {
                    clock: Rc::new(world.clock.clone()),
                    logger: world.logger.clone(),
                    ws: Box::new(ws),
                    rpc: Box::new(rpc_impl),
                    db: Some(Box::new(FixtureDbHandle(world.db.clone()))),
                    factor: Some(Box::new(SharedFactor(factor.clone()))),
                    token_pool: Some(Box::new(SharedPool(pool.clone()))),
                    callbacks: Box::new(SharedCallbacks(cb.clone())),
                    hooks: Box::new(hooks.clone()),
                    latency: Box::new(SharedLatency(latency.clone())),
                    sleeper: Rc::new(richer_collector::sinks::ClockAdvancingSleeper::new(world.clock.clone())),
                };
                match Collector::new(platform, &full_config, &world.env, deps) {
                    Ok(collector) => {
                        let resolver = find_resolver_spec(op).map(|s| {
                            build_resolver_from_spec(&s, &world)
                        });
                        runner.resolver_standalone = None;
                        runner.active = Some(ActiveEnv {
                            platform,
                            _config: full_config,
                            collector,
                            resolver,
                            callbacks: cb,
                            factor,
                            pool,
                            hooks,
                            latency,
                            _ws_rec: ws_rec,
                            last_pull: None,
                            started: false,
                        });
                        Ok(())
                    }
                    Err(e) => Err(("Error".to_string(), e.message())),
                }
            }
            "new_writer" => {
                let cfg_v = op.get("config").cloned().unwrap_or_else(|| op.clone());
                let cfg = WssEventWriterConfig::from_json(Some(&cfg_v));
                runner.writer = Some(WssEventWriter::new(cfg));
                Ok(())
            }
            "new_sender_resolver" => {
                let spec = op
                    .get("config")
                    .cloned()
                    .unwrap_or_else(|| op.clone());
                let resolver = build_resolver_from_spec(&spec, &world);
                runner.resolver_standalone = Some(resolver);
                Ok(())
            }
            "new_backfill" => {
                runner.backfill = Some(op.clone());
                Ok(())
            }
            "new_backfill_plan" => {
                runner.backfill = Some(op.clone());
                Ok(())
            }
            "start" => {
                let target = op.get("target").and_then(|v| v.as_str()).unwrap_or("");
                if target == "writer" || (target.is_empty() && runner.active.is_none()) {
                    if let Some(w) = runner.writer.as_mut() {
                        w.start(world.logger.as_ref(), world.clock.now_ms());
                    }
                    Ok(())
                } else if runner.active.is_some() {
                    let r = runner
                        .active
                        .as_mut()
                        .unwrap()
                        .collector
                        .start()
                        .map_err(|e| ("Error".to_string(), e.message()));
                    if r.is_ok() {
                        if let Some(ae) = runner.active.as_mut() {
                            ae.started = true;
                        }
                    }
                    r
                } else if let Some(r) = runner.resolver_standalone.as_ref() {
                    let _ = r;
                    Ok(())
                } else {
                    Ok(())
                }
            }
            "ws_open" => {
                if let Some(a) = runner.active.as_mut() {
                    let ActiveEnv {
                        collector, resolver, ..
                    } = a;
                    collector.on_ws_open(resolver.as_mut());
                }
                Ok(())
            }
            "ws_frame" | "ws_emit_message" => {
                let raw = match op.get("raw").or_else(|| op.get("message")) {
                    Some(Value::String(s)) => Value::String(s.clone()),
                    Some(v) => v.clone(),
                    None => Value::String(String::new()),
                };
                runner
                    .handle_ws_frame_value(&raw)
                    .map_err(|e| ("Error".to_string(), e))
            }
            "ws_close" => {
                if let Some(a) = runner.active.as_mut() {
                    let code = op.get("code").and_then(|v| v.as_i64()).unwrap_or(1006);
                    let reason = op.get("reason").and_then(|v| v.as_str()).unwrap_or("");
                    a.collector.on_ws_close(code, reason);
                }
                Ok(())
            }
            "ws_error" => {
                if let Some(a) = runner.active.as_mut() {
                    let msg = op.get("message").and_then(|v| v.as_str()).unwrap_or("");
                    a.collector.on_ws_error(msg);
                }
                Ok(())
            }
            "ws_connect_fail" => {
                if let Some(a) = runner.active.as_mut() {
                    a.collector.on_ws_error("connect ECONNREFUSED");
                    a.collector.on_ws_close(1006, "");
                }
                Ok(())
            }
            "ws_snapshot_sent" => {
                let sf = runner
                    .active
                    .as_ref()
                    .map(|a| a.collector.sent_frames.clone())
                    .unwrap_or_default();
                runner
                    .snapshots
                    .push(json!({"kind": "sentFrames", "sentFrames": sf}));
                Ok(())
            }
            "clock_advance_ms" => {
                let now0 = world.clock.now_ms();
                let ms = op.get("ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let target = if let Some(t_ms) = op.get("t_ms").and_then(|v| v.as_f64()) {
                    let t = runner.epoch + t_ms;
                    if t > now0 || ms == 0.0 {
                        t
                    } else {
                        now0 + ms
                    }
                } else {
                    now0 + ms
                };
                if target > now0 {
                    world.clock.set(target);
                }
                let now = world.clock.now_ms();
                runner.pump_all(now);
                Ok(())
            }
            "timer_advance_ms" => {
                let now0 = world.clock.now_ms();
                if let Some(t_ms) = op.get("t_ms").and_then(|v| v.as_f64()) {
                    let t = runner.epoch + t_ms;
                    if t > now0 {
                        world.clock.set(t);
                    }
                }
                let now = world.clock.now_ms();
                runner.pump_all(now);
                Ok(())
            }
            "clockSetMs" => {
                if let Some(ms) = op.get("ms").and_then(|v| v.as_f64()) {
                    world.clock.set(ms);
                }
                Ok(())
            }
            "flush_microtasks" | "set_immediate_flush" => {
                runner.sync_resolver();
                Ok(())
            }
            "snapshot" => {
                let snap = capture_projections(&runner);
                runner.snapshots.push(snap);
                Ok(())
            }
            "stop" => {
                let target = op.get("target").and_then(|v| v.as_str()).unwrap_or("");
                match target {
                    "writer" => {
                        let logger = world.logger.clone();
                        let now = world.clock.now_ms();
                        let mut db = world.db.borrow_mut();
                        if let Some(w) = runner.writer.as_mut() {
                            w.stop(&mut *db, now, logger.as_ref());
                        }
                    }
                    "resolver" => {
                        if let Some(r) = runner.resolver_standalone.as_mut() {
                            r.stop();
                        } else if let Some(a) = runner.active.as_mut() {
                            if let Some(r) = a.resolver.as_mut() {
                                r.stop();
                            }
                        }
                        runner.sync_resolver();
                    }
                    "host" => {
                        // eventWriter -> senderResolver -> collectors (engine stop order)
                        let logger = world.logger.clone();
                        let now = world.clock.now_ms();
                        {
                            let mut db = world.db.borrow_mut();
                            if let Some(w) = runner.writer.as_mut() {
                                w.stop(&mut *db, now, logger.as_ref());
                            }
                        }
                        if let Some(a) = runner.active.as_mut() {
                            if let Some(r) = a.resolver.as_mut() {
                                r.stop();
                            }
                        }
                        runner.sync_resolver();
                        if let Some(a) = runner.active.as_mut() {
                            let ActiveEnv { collector, .. } = a;
                            collector.stop(None);
                        }
                    }
                    _ => {
                        if let Some(a) = runner.active.as_mut() {
                            let ActiveEnv {
                                collector, resolver, ..
                            } = a;
                            collector.stop(resolver.as_mut());
                        }
                    }
                }
                Ok(())
            }
            "rpc_canned" | "provider_failover" => {
                match parse_rule(op, false) {
                    Ok(rule) => {
                        world.rpc.borrow_mut().persistent.push(rule);
                        Ok(())
                    }
                    Err(e) => Err(("Error".to_string(), e)),
                }
            }
            "rpc_sequence" => {
                let mut entries: Vec<Value> = Vec::new();
                if let Some(a) = op.get("responses").or_else(|| op.get("sequence")).and_then(|v| v.as_array()) {
                    entries.extend(a.iter().cloned());
                } else if let Some(a) = op.get("steps").and_then(|v| v.as_array()) {
                    entries.extend(a.iter().cloned());
                } else {
                    entries.push(op.clone());
                }
                let mut seq_err: Option<(String, String)> = None;
                for entry in entries {
                    let mut e = entry;
                    if e.get("match").is_none() && op.get("match").is_some() {
                        if let Some(obj) = e.as_object_mut() {
                            obj.insert("match".into(), op.get("match").cloned().unwrap_or(Value::Null));
                        }
                    }
                    match parse_rule(&e, false) {
                        Ok(rule) => world.rpc.borrow_mut().sequence.push_back(rule),
                        Err(m) => {
                            seq_err = Some(("Error".to_string(), m));
                            break;
                        }
                    }
                }
                match seq_err {
                    Some(e) => Err(e),
                    None => Ok(()),
                }
            }
            "rpc_fail" => match parse_rule(op, true) {
                Ok(rule) => {
                    world.rpc.borrow_mut().persistent.push(rule);
                    Ok(())
                }
                Err(e) => Err(("Error".to_string(), e)),
            },
            "quote_rate_stub" => {
                if let Some(a) = runner.active.as_mut() {
                    let col = &mut a.collector;
                    if let Some(obj) = op.as_object() {
                        let v = obj
                            .get("value")
                            .or_else(|| obj.get("rate"))
                            .or_else(|| obj.get("result"));
                        if obj.get("throw").and_then(|x| x.as_bool()).unwrap_or(false)
                            || obj.get("error").is_some()
                        {
                            let msg = obj
                                .get("error")
                                .or_else(|| obj.get("message"))
                                .and_then(|x| x.as_str())
                                .unwrap_or("stub error")
                                .to_string();
                            col.set_quote_rate_stub(Some(Err(msg)));
                        } else {
                            match v {
                                None | Some(Value::Null) => {
                                    col.set_quote_rate_stub(Some(Ok(None)))
                                }
                                Some(Value::Number(n)) => {
                                    col.set_quote_rate_stub(Some(Ok(n.as_f64())))
                                }
                                Some(Value::String(s)) => {
                                    let x = jsnum::string_to_number(s);
                                    col.set_quote_rate_stub(Some(Ok(if x.is_nan() {
                                        None
                                    } else {
                                        Some(x)
                                    })))
                                }
                                _ => col.set_quote_rate_stub(Some(Ok(None))),
                            }
                        }
                    } else if op.is_null() {
                        col.set_quote_rate_stub(Some(Ok(None)));
                    } else if let Some(x) = op.as_f64() {
                        col.set_quote_rate_stub(Some(Ok(Some(x))));
                    }
                }
                Ok(())
            }
            "db_select_canned" => {
                let table = op.get("table").and_then(|v| v.as_str()).map(|s| s.to_string());
                let filters = op
                    .get("filters")
                    .cloned()
                    .or_else(|| op.get("filter").cloned())
                    .unwrap_or(Value::Null);
                let rows = op.get("rows").cloned().unwrap_or(Value::Array(Vec::new()));
                world.db.borrow_mut().select_rules.push_back(DbRule {
                    table,
                    filters: Some(filters),
                    rows,
                });
                Ok(())
            }
            "db_insert_result" | "db_upsert_result" => {
                let table = op
                    .get("table")
                    .and_then(|v| v.as_str())
                    .unwrap_or("wss_events")
                    .to_string();
                let err = match op.get("error") {
                    None | Some(Value::Null) | Some(Value::Bool(false)) => None,
                    Some(e) => Some(parse_db_error(e)),
                };
                let res = TableResult { error: err };
                let mut db = world.db.borrow_mut();
                if kind == "db_insert_result" {
                    db.insert_results.insert(table, res);
                } else {
                    db.upsert_results.insert(table, res);
                }
                Ok(())
            }
            "db_fail_table" => {
                let table = op
                    .get("table")
                    .and_then(|v| v.as_str())
                    .unwrap_or("wss_events")
                    .to_string();
                let fail = match op.get("fail") {
                    Some(Value::Bool(b)) => *b,
                    Some(Value::Null) | None => true,
                    Some(Value::String(s)) => !s.is_empty(),
                    Some(_) => true,
                };
                let mut db = world.db.borrow_mut();
                if fail {
                    let msg = op
                        .get("message")
                        .or_else(|| op.get("error"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("injected db failure")
                        .to_string();
                    db.fail_table.insert(table, DbError::new(&msg));
                } else {
                    db.fail_table.remove(&table);
                }
                Ok(())
            }
            "set_field" => {
                let field = op
                    .get("field")
                    .or_else(|| op.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let value = op.get("value").cloned().unwrap_or(Value::Null);
                let norm: String = field
                    .trim_start_matches('_')
                    .chars()
                    .filter(|c| *c != '_')
                    .collect::<String>()
                    .to_lowercase();
                match norm.as_str() {
                    "bnbusd" => {
                        if let Some(a) = runner.active.as_mut() {
                            a.collector
                                .set_bnb_usd_public(value.as_f64().unwrap_or(0.0));
                        }
                    }
                    "fetchquoteratefromrpc" => {
                        if let Some(a) = runner.active.as_mut() {
                            match &value {
                                Value::Null => a.collector.set_quote_rate_stub(Some(Ok(None))),
                                Value::Number(n) => a
                                    .collector
                                    .set_quote_rate_stub(Some(Ok(n.as_f64()))),
                                Value::String(s) => {
                                    let x = jsnum::string_to_number(s);
                                    a.collector.set_quote_rate_stub(Some(Ok(if x.is_nan() {
                                        None
                                    } else {
                                        Some(x)
                                    })))
                                }
                                _ => a.collector.set_quote_rate_stub(Some(Ok(None))),
                            }
                        }
                    }
                    "tokenquote" => {
                        if let (Some(a), Some(obj)) = (runner.active.as_mut(), value.as_object()) {
                            let map = a.collector.token_quote_cache_mut();
                            map.clear();
                            for (k, v) in obj {
                                if let Some(s) = v.as_str() {
                                    map.insert(k.clone(), s.to_string());
                                }
                            }
                        }
                    }
                    "nonbnbquotetokens" => {
                        if let (Some(a), Some(obj)) = (runner.active.as_mut(), value.as_object()) {
                            let map = a.collector.non_bnb_quote_map_mut();
                            map.clear();
                            for (k, v) in obj {
                                if let Some(s) = v.as_str() {
                                    map.insert(k.clone(), s.to_string());
                                }
                            }
                        }
                    }
                    "quotesetblocks" => {
                        if let (Some(a), Some(obj)) = (runner.active.as_mut(), value.as_object()) {
                            let map = a.collector.quote_set_blocks_map_mut();
                            map.clear();
                            for (k, v) in obj {
                                if let Some(arr) = v.as_array() {
                                    let bn = arr.first().and_then(|x| x.as_f64()).unwrap_or(0.0);
                                    let li = arr.get(1).and_then(|x| x.as_f64()).unwrap_or(0.0);
                                    map.insert(k.clone(), (bn, li));
                                }
                            }
                        }
                    }
                    "sessioncreatedtokens" => {
                        if let Some(a) = runner.active.as_mut() {
                            let set = a.collector.session_created_tokens_mut();
                            set.clear();
                            if let Some(arr) = value.as_array() {
                                for v in arr {
                                    if let Some(s) = v.as_str() {
                                        set.insert(s.to_string());
                                    }
                                }
                            }
                        }
                    }
                    "wssfn" => {
                        if let Some(r) = runner.resolver_mut() {
                            if value.is_null() {
                                r.set_wss_channel(None);
                            } else {
                                let st = world.rpc.clone();
                                let fail = value
                                    .get("fail")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                let fail_msg = value
                                    .get("failMessage")
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("wss rpc fail")
                                    .to_string();
                                let always_null = value
                                    .get("null")
                                    .and_then(|v| v.as_bool())
                                    .unwrap_or(false);
                                r.set_wss_channel(Some(Box::new(FixtureWssRpcFn {
                                    rpc: st,
                                    fail,
                                    fail_msg,
                                    always_null,
                                })));
                            }
                        }
                    }
                    "shapebreaker" => {
                        if let Some(r) = runner.resolver_mut() {
                            let streak = value.get("streak").and_then(|v| v.as_i64()).unwrap_or(0);
                            let until = value.get("pausedUntil").and_then(|v| v.as_f64()).unwrap_or(0.0);
                            r.set_shape_breaker_state(streak, until);
                        }
                    }
                    "wssbreaker" => {
                        if let Some(r) = runner.resolver_mut() {
                            let streak = value.get("streak").and_then(|v| v.as_i64()).unwrap_or(0);
                            let until = value.get("cooldownUntil").and_then(|v| v.as_f64()).unwrap_or(0.0);
                            r.set_wss_breaker_state(streak, until);
                        }
                    }
                    _ => {
                        eprintln!(
                            "[fixture-replay] warning: set_field '{}' not mapped (ignored)",
                            field
                        );
                    }
                }
                Ok(())
            }
            "expect_throw" => {
                // Validate against a matching recorded error (opIndex optional)
                let want_idx = op.get("op_index").or_else(|| op.get("opIndex"));
                let name = op
                    .get("errorName")
                    .or_else(|| op.get("name"))
                    .and_then(|v| v.as_str());
                let sub = op
                    .get("messageContains")
                    .and_then(|v| v.as_str());
                let found = runner.errors.iter().rev().find(|e| {
                    if let Some(wi) = want_idx {
                        if e.get("opIndex") != Some(wi) {
                            return false;
                        }
                    }
                    if let Some(n) = name {
                        if e.get("name").and_then(|v| v.as_str()) != Some(n) {
                            return false;
                        }
                    }
                    if let Some(s) = sub {
                        if !e
                            .get("message")
                            .and_then(|v| v.as_str())
                            .unwrap_or("")
                            .contains(s)
                        {
                            return false;
                        }
                    }
                    true
                });
                if found.is_none() {
                    let msg = format!(
                        "expect_throw failed at opIndex {}",
                        idx
                    );
                    // Record as actual error? expected errors may capture it
                    Err(("Error".to_string(), msg))
                } else {
                    Ok(())
                }
            }
            "cli" => {
                // CLI section op style: fn args / validate
                let fn_name = op.get("fn").and_then(|v| v.as_str()).unwrap_or("parse_args");
                match fn_name {
                    "parse_args" | "parseArgs" => {
                        let argv: Vec<String> = op
                            .get("argv")
                            .or_else(|| op.get("args"))
                            .and_then(|v| v.as_array())
                            .map(|a| {
                                a.iter()
                                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                    .collect()
                            })
                            .unwrap_or_default();
                        match parse_args(&argv) {
                            Ok(a) => {
                                runner.call_results.push(json!({
                                    "fromBlock": a.from_block,
                                    "toBlock": a.to_block,
                                    "platforms": a.platforms.iter().map(|p| p.as_str()).collect::<Vec<_>>(),
                                    "dry": a.dry,
                                }));
                                Ok(())
                            }
                            Err(m) => Err(("Error".to_string(), m)),
                        }
                    }
                    "run" | "run_backfill_cli" => {
                        let argv: Vec<String> = op
                            .get("argv")
                            .or_else(|| op.get("args"))
                            .and_then(|v| v.as_array())
                            .map(|a| {
                                a.iter()
                                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                                    .collect()
                            })
                            .unwrap_or_default();
                        match parse_args(&argv) {
                            Err(m) => Err(("Error".to_string(), m)),
                            Ok(parsed) => {
                                let tm2 = FM_DEFAULT_TOKEN_MANAGER_V2.to_string();
                                let mut rpc = FixtureChainRpc {
                                    rpc: world.rpc.clone(),
                                    tm2,
                                };
                                let mut db = world.db.borrow_mut();
                                match run_backfill_cli(
                                    &parsed,
                                    &mut rpc,
                                    &mut *db,
                                    &world.env,
                                    world.logger.as_ref(),
                                ) {
                                    Ok(out) => {
                                        runner.call_results.push(json!({
                                            "head": out.head,
                                            "rows": out.rows,
                                            "summaries": out.summaries,
                                            "wrote": out.wrote,
                                            "readback": out.readback,
                                            "dry": out.dry,
                                        }));
                                        Ok(())
                                    }
                                    Err(e) => Err(("Error".to_string(), e)),
                                }
                            }
                        }
                    }
                    other => Err(("Error".to_string(), format!("unknown cli fn {}", other))),
                }
            }
            other => Err((
                "Error".to_string(),
                format!("unknown op '{}' at opIndex {}", other, idx),
            )),
        };
        if let Err((name, msg)) = res {
            runner.record_op_error(idx, &name, &msg);
        }
    }
    compare_fixture_expect(&runner, fx)
}

fn run_fixture_root(fx: &Value, name: &str) -> Result<(), String> {
    if fx.get("jsOnly").and_then(|v| v.as_bool()) == Some(true) {
        return Ok(());
    }
    // Multi-fixture container support: {"fixtures":[{...}, ...]}
    if let Some(arr) = fx.get("fixtures").and_then(|v| v.as_array()) {
        for (i, sub) in arr.iter().enumerate() {
            if sub.get("jsOnly").and_then(|v| v.as_bool()) == Some(true) {
                continue;
            }
            run_fixture(sub).map_err(|e| format!("{}[{}]: {}", name, i, e))?;
        }
        return Ok(());
    }
    run_fixture(fx).map_err(|e| format!("{}: {}", name, e))
}

#[test]
fn collector_fixture_replay() {
    let dir = fixtures_dir();
    if !dir.exists() {
        eprintln!(
            "collector fixtures directory {} not present (integration-dev parallel); skipping replay",
            dir.display()
        );
        return;
    }
    let mut entries: Vec<PathBuf> = Vec::new();
    collect_fixture_files(&dir, &mut entries);
    entries.sort();
    let mut m4_skipped = 0usize;
    for path in entries {
        let name = path
            .strip_prefix(&dir)
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|_| path.to_string_lossy().to_string());
        let txt = fs::read_to_string(&path).map_err(|e| format!("read {}: {}", name, e));
        let txt = match txt {
            Ok(t) => t,
            Err(e) => panic!("{}", e),
        };
        let fx: Value = match serde_json::from_str(&txt) {
            Ok(v) => v,
            Err(e) => panic!("parse fixture {}: {}", name, e),
        };
        if fx.get("schemaVersion").and_then(|v| v.as_i64()) != Some(1) {
            panic!("fixture {} schemaVersion != 1", name);
        }
        if fx.get("jsOnly").and_then(|v| v.as_bool()) == Some(true) {
            continue;
        }
        if fx.get("fixtures").map(|v| v.is_array()).unwrap_or(false) {
            // M4 recorder doc (fixtures[] with expectId map); replayed by
            // m4_collector_fixture_replay.rs.
            m4_skipped += 1;
            continue;
        }
        if let Err(err) = run_fixture_root(&fx, &name) {
            panic!("fixture {} failed: {}", name, err);
        }
    }
    if m4_skipped > 0 {
        eprintln!(
            "legacy collector_fixture_replay: skipped {} M4 recorder docs (fixtures[] expectId schema; replayed by m4_collector_fixture_replay.rs)",
            m4_skipped
        );
    }
}

// ── Harness self-tests (run even before fixtures land) ──────────────────

#[test]
fn collector_fixture_harness_self_test() {
    // Synthetic fixture exercising ops/adapters/projections end-to-end.
    let fx = json!({
        "schemaVersion": 1,
        "id": "collector-self-test",
        "clock": {"startMs": 1700000000000i64},
        "env": {"ANKR_WS_URL": "wss://rpc.ankr.com/bsc/ws/testkey12345678901234567890"},
        "ops": [
            {"t_ms": 0, "op": "new_collector", "platform": "fourmeme", "sender_resolver_spec": {}, "config": {
                "fourmemeWs": {
                    "contracts": {"tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b"},
                    "endpointFrom": "env",
                    "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1000}
                }
            }, "callbacks": {"onTick": true, "onTokenCreate": true, "onGraduation": true}},
            {"t_ms": 0, "op": "start"},
            {"t_ms": 0, "op": "ws_open"},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "id": 1, "result": "0xhead"}},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "id": 2, "result": "0xlog"}},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xhead", "result": {"number": "0x64", "timestamp": "0x65bd4b40"}}}},
            {"t_ms": 0, "op": "call", "target": "extractRouterEventUsers", "args": [{"address": "0x1de460f363af910f51726def188f9004276bf4bc", "topics": ["0x8619026a40d38bedb4002fe511cea4bc4a9b336710efe8f21a61869a7ee0f02a"], "transactionHash": "0x12"}]},
            {"t_ms": 0, "op": "call", "target": "normalizeTokenCreateBackfillConfig", "args": [false]},
            {"t_ms": 0, "op": "call", "target": "planTokenCreateBackfillRange", "args": [{"watermarkBlock": 1000, "headBlock": 1100, "overlapBlocks": 50, "maxBlocks": 100}]},
            {"t_ms": 0, "op": "snapshot"}
        ],
        "expect": {
            "projections": {
                "stats": {"headsReceived": 1, "logsReceived": 0},
                "sentFrames": [
                    {"jsonrpc": "2.0", "id": 1, "method": "eth_subscribe", "params": ["newHeads"]},
                    {"jsonrpc": "2.0", "id": 2, "method": "eth_subscribe", "params": ["logs", {"address": ["0x5c952063c7fc8610ffdb798152d69f0b9550762b"], "topics": [["0x396d5e902b675b032348d3d2e9517ee8f0c4a926603fbc075d3d282ff00cad20","0x7db52723a3b2cdd6164364b3b766e65e540d7be48ffa89582956d8eaebe62942","0x0a5575b3648bae2210cee56bf33254cc1ddfbc7bf637c0af2ac18b14fb1bae19","0xc18aa71171b358b706fe3dd345299685ba21a5316c66ffa9e319268b033c44b0","0x8f9ab4bd7eff0d085f91575d50cd83f97aa5258e24ded7630d4fd6739e857132"]]}]},
                    {"jsonrpc": "2.0", "id": 3, "method": "eth_subscribe", "params": ["logs", {"address": ["0x1de460f363af910f51726def188f9004276bf4bc","0x3508dca95a64c9378cb07ef6f40553a50905372a","0x01a21c857a3219991fba2b1a2824b1b758966b54","0xd36b6d646ac6e23672e9eedec558164c7f2d6deb","0x296b00198dc7ec3410e12da814d9267bb8df506a","0x5994814f2c4040b863a0125a45de152a8c2a4dec"], "topics": [["0x8619026a40d38bedb4002fe511cea4bc4a9b336710efe8f21a61869a7ee0f02a","0x205442d60b70af1203d43cab62352c3b69b94f091be32fe683198057282b5c92","0xb4ebd56706d27fa01a1b393765021ba216f704b12bb50a87bf257d3ba6cd7bdc","0xb948f731b5e342e038ab722853f67007c439a74137633184c1d0513b21bf5a64","0x21b6fec1f2802e62136bec4c68f458c7ca5573dbc108f9e80233f840f0ff1587","0x20efd6d5195b7b50273f01cd79a27989255356f9f13293edc53ee142accfdb75","0x1bb43f2da90e35f7b0cf38521ca95a49e68eb42fac49924930a5bd73cdf7576c"]]}]}
                ],
                "callResults": [
                    null,
                    {"enabled": false, "maxBlocks": 20000, "overlapBlocks": 50, "chunkBlocks": 5000, "rpcUrl": null},
                    {"fromBlock": 1001, "toBlock": 1100, "truncated": true}
                ]
            }
        }
    });
    run_fixture(&fx).expect("self-test fixture replay should pass");
}

#[test]
fn collector_fixture_harness_e2e_fm_abi_adapter() {
    let tok = "0x00000000000000000000000000000000000000a1";
    let trader = "0x00000000000000000000000000000000000000a2";
    // getTokenInfo(address) eth_call result: 12 words (version, tokenManager, quote=0, ...)
    let helper_result = format!(
        "0x{:064x}{}{}{}",
        0,
        addr_word("0x0000000000000000000000000000000000000001"),
        addr_word(ZERO_ADDRESS),
        "0".repeat(64 * 9)
    );
    let data_hex = support::fm_trade_data(
        tok,
        trader,
        "2000000000000000000",
        "1000000000000000000",
        "1000000000000000000",
        "1",
        "2",
    );
    let create_data = support::fm_create_data(tok, "EE", "1000000000000000000000000000");
    let fx = json!({
        "schemaVersion": 1,
        "clock": {"startMs": 1700000000000i64},
        "env": {"ANKR_WS_URL": "wss://rpc.ankr.com/bsc/ws/testkey12345678901234567890"},
        "ops": [
            {"t_ms": 0, "op": "new_collector", "platform": "fourmeme", "config": {
                "fourmemeWs": {
                    "contracts": {"tokenManagerV2": "0x5c952063c7fc8610ffdb798152d69f0b9550762b"},
                    "endpointFrom": "env",
                    "tickBuffer": {"flushIntervalMs": 100000, "flushThreshold": 1000}
                }
            }, "callbacks": {"onTick": true, "onTokenCreate": true}},
            {"t_ms": 0, "op": "start"},
            {"t_ms": 0, "op": "ws_open"},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "id": 1, "result": "0xhead"}},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "id": 2, "result": "0xlog"}},
            {"t_ms": 0, "op": "rpc_canned", "match": {"method": "eth_call"}, "response": {"jsonrpc": "2.0", "id": 1, "result": helper_result.clone()}},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xhead", "result": {"number": "0x64", "timestamp": "0x65bd4b40"}}}},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xlog", "result": {"address": "0x5c952063c7fc8610ffdb798152d69f0b9550762b", "topics": [FM_TOKEN_CREATE_TOPIC0], "data": create_data, "blockNumber": "0x64", "logIndex": "0x0", "transactionHash": "0xcreatetx"}}}},
            {"t_ms": 0, "op": "ws_frame", "raw": {"jsonrpc": "2.0", "method": "eth_subscription", "params": {"subscription": "0xlog", "result": {"address": "0x5c952063c7fc8610ffdb798152d69f0b9550762b", "topics": [FM_TOKEN_PURCHASE_TOPIC0], "data": data_hex, "blockNumber": "0x64", "logIndex": "0x1", "transactionHash": "0xtradetx"}}}},
            {"t_ms": 0, "op": "call", "target": "pullTokenTicks", "args": [tok, 3000, 300]},
            {"t_ms": 0, "op": "snapshot"}
        ],
        "expect": {
            "projections": {
                "tickRows": [{
                    "token_address": tok,
                    "tx_hash": "0xtradetx",
                    "trade_type": "buy",
                    "price_bnb": 2.0,
                    "bnb_amount": 1.0,
                    "sender_address": null,
                    "experiment_id": null,
                    "platform": "fourmeme",
                    "quote_token": null
                }],
                "callbacks": {
                    "tick": [{"token_address": tok, "trade_type": "buy", "price_bnb": 2.0}],
                    "tokenCreate": [{"token": tok, "symbol": "EE", "totalSupply": 1e9}]
                },
                "stats": {"purchaseDecoded": 1, "createDecoded": 1, "ticksBuffered": 1, "ticksWritten": 0},
                "pullTokenTicks": {"anchorTickCount": 1, "capped": false, "partial": false}
            }
        }
    });
    run_fixture(&fx).expect("e2e harness self-test should pass");
}

#[test]
fn collector_fixture_harness_dex_abi_roundtrip() {
    // ABI encoding/decoding helper sanity for getAmountsOut dynamic array
    let data = encode_get_amounts_out("1000000000000000000", &[
        "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c".to_string(),
        "0x55d398326f99059fF775485246999027B3197955".to_string(),
    ]);
    assert!(data.starts_with(&selector_of("getAmountsOut(uint256,address[])")));
    let result = format!(
        "0x{:064x}{:064x}{:064x}{:064x}",
        32,
        2,
        123456789,
        987654321
    );
    let decoded = decode_uint_array(&result).unwrap();
    assert_eq!(decoded, vec!["123456789".to_string(), "987654321".to_string()]);
}
