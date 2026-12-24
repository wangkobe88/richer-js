//! M5-T9 engine fixture harness (`rust/fixtures/engine/**`,
//! abstract-engine-mechanisms.md §13.3 / §16.2; schema `m5-engine-case/v1`).
//!
//! Scope (M5-T9): schema validation + index sha256 + coverage consistency +
//! executable replay for every indexed fixture (m5-engine-case/v1):
//!   - engine scenarios: `initialize`, `start`, `stop`, `emit_factors_updated`,
//!     `advance_timers_ms`, `seed_holding`, `seed_token`, `live_record_trade`,
//!     `consume_manual_trades`, `inspect_manual_requests`, `virtual_buy`,
//!     `virtual_sell`, `inspect_recovery`, `chain_set_erc20`,
//!     `live_push_sell_ok`, `execute_live_sell`
//!   - pure kinds: `module_contract` (`module_call` — assertMinOut / gas bid /
//!     flap tax / PCS pure / ABI / decimal / observation / crypto / trendFactors),
//!     `point_type_classify`, `sell_point_type_classify`, `arm_evaluate`.
//! `expect.outputs` is deep-compared via `richer_core::compare::compare_json`.
//! Unsupported ops, unmodeled input sections (including non-empty `clock.script`
//! / `input.env`), unimplemented `expect.calls` / `expect.state` / `db_effects`,
//! and uninstrumented `call_counts` for a running world still fail loud — this
//! harness never fabricates a pass or a zero count (structural zeros are accepted
//! only for `startup_fail_fast` cases where no engine was constructed).
//! JS-oracle recording lives in `scripts/rust-parity/record-m5-engine-fixtures.cjs`
//! (zero DB/network, deterministic `--check`) and the 29/7/119/490 coverage-diff
//! gate in `scripts/rust-parity/check-m5-coverage.cjs` (+ `m5_t9_coverage.rs`).

mod m5_orchestration_support;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use m5_orchestration_support::*;
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::decimal::{Decimal, DECIMAL20};
use richer_engine::r#abstract::lifecycle::{build_factor_values_for_time_series, EngineMode};
use richer_engine::r#abstract::signals::{CardTrade, EngineSignal};
use richer_engine::r#abstract::live::adapters::{
    ChainRpc, EventStore, FeeData, ManualLiveClock, RecordingConsole, RpcError, StoreError,
    TelegramHttp, TelegramHttpResponse, TxReceipt, TxRequest, TxResponse,
};
use richer_engine::support::crypto::CryptoUtils;
use richer_engine::config::apply_ws_config;
use richer_engine::support::executors::{
    crypto_secret_encryptor, live_wallets_response, ExecutorRoutes, ExecutorService,
    ManualTradeRoutes,
};
use richer_engine::r#abstract::live::adapters::{ExecutorStore, LiveClock, ManualTradeStore};
use richer_engine::traits::iso_from_ms;
use richer_fa::{FaConfig, FactorAggregator, SharedFaState, TokenInfo};
use richer_engine::support::event::{ExperimentEventService, RecordingEventLogger};
use richer_engine::support::telegram::TelegramNotifier;
use richer_engine::traders::base::BaseTrader;
use richer_engine::support::observation::{evaluate_core, ObservationConfig, ObservationState, ObservationVerdict};
use richer_engine::traders::abi;
use richer_engine::traders::flap::{evaluate_buy_tax, keep_bps, TaxTokenState};
use richer_engine::traders::gas::{apply_gas_bid, resolve_gas_limit, resolve_gas_price, GasPriceParams};
use richer_engine::traders::pancake_v2::PancakeSwapV2Trader;
use richer_engine::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use richer_engine::traders::uint::U256;
use richer_engine::traders::util::{hex_decode, hex_encode_0x, hex_encode_lower};
use richer_engine::traders::TradeOptions;
use richer_engine::traits::{LogLevel, SellTokenOptions};
use richer_strategy::strategy::value::OrderedMap;
use richer_strategy::strategy::{classify_point_type, classify_sell_point_type};
use richer_strategy::FactorResults;
use serde_json::{json, Map, Value};

// ───────────────────────────── sha256 (test-only) ─────────────────────────────

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = String::new();
    for x in h.iter() {
        out.push_str(&format!("{:08x}", x));
    }
    out
}

// ───────────────────────────── fixture loading ─────────────────────────────

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."))
}

fn engine_fixture_dir() -> PathBuf {
    repo_root().join("rust/fixtures/engine")
}

#[derive(Debug, Clone)]
struct IndexEntry {
    id: String,
    file: String,
    sha256: String,
    areas: Vec<String>,
    coverage: Value,
    tags: Vec<String>,
    oracle: Option<String>,
}

impl IndexEntry {
    fn from_json(v: &Value) -> Result<Self, String> {
        let s = |k: &str| -> Result<String, String> {
            v.get(k)
                .and_then(|x| x.as_str())
                .map(|x| x.to_string())
                .ok_or_else(|| format!("index entry missing string {k}: {v}"))
        };
        let arr = |k: &str| -> Vec<String> {
            v.get(k)
                .and_then(|x| x.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default()
        };
        let coverage = v.get("coverage").cloned().unwrap_or_else(|| json!({}));
        Ok(Self {
            id: s("id")?,
            file: s("file")?,
            sha256: s("sha256")?,
            areas: arr("areas"),
            coverage,
            tags: arr("tags"),
            oracle: v.get("oracle").and_then(|x| x.as_str()).map(|x| x.to_string()),
        })
    }
}

fn load_index() -> Result<Vec<IndexEntry>, String> {
    let path = engine_fixture_dir().join("index.json");
    let text = fs::read_to_string(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let v: Value = serde_json::from_str(&text).map_err(|e| format!("parse index: {e}"))?;
    let arr = match &v {
        Value::Array(a) => a.clone(),
        Value::Object(m) => m
            .get("cases")
            .and_then(|c| c.as_array())
            .cloned()
            .ok_or_else(|| "index.json must be array or object with cases".to_string())?,
        _ => return Err("index.json must be array or object".to_string()),
    };
    arr.iter().map(IndexEntry::from_json).collect()
}

fn load_case(entry: &IndexEntry) -> Result<Value, String> {
    let path = engine_fixture_dir().join(&entry.file);
    let bytes = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let actual = sha256_hex(&bytes);
    if actual != entry.sha256 {
        return Err(format!(
            "fixture {} sha256 mismatch: index={} actual={}",
            entry.id, entry.sha256, actual
        ));
    }
    let text = String::from_utf8(bytes).map_err(|e| format!("utf8: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("parse {}: {e}", entry.id))
}

// ───────────────────────────── replay harness ─────────────────────────────

struct RunResult {
    init_error: Option<String>,
    ops_error: Option<String>,
    world: Option<World>,
    outputs: BTreeMap<String, Value>,
    kind: String,
}

fn is_empty_input(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Array(a) => a.is_empty(),
        Value::Object(m) => m.is_empty(),
        _ => false,
    }
}

fn check_unmodeled_inputs(input: &Value) -> Result<(), String> {
    // Inputs that the harness does not apply must be absent/empty, never ignored.
    let obj = input
        .as_object()
        .ok_or_else(|| "input must be an object".to_string())?;
    for (k, v) in obj {
        match k.as_str() {
            "engine" | "db" | "clock" | "fa" => {}
            "env" => {
                if !matches!(v, Value::Null) {
                    return Err("unsupported input section: env".to_string());
                }
            }
            _ => {
                if !is_empty_input(v) {
                    return Err(format!("unsupported input section: {k}"));
                }
            }
        }
    }
    if let Some(db) = input.get("db").and_then(|v| v.as_object()) {
        for (k, v) in db {
            match k.as_str() {
                "strategy_library" => {}
                "trades" | "manual_trade_requests" => {
                    if let Some(arr) = v.as_array() {
                        if arr.iter().any(|r| !r.is_object()) {
                            return Err(format!("db seed {k} must contain objects"));
                        }
                    } else if !is_empty_input(v) {
                        return Err(format!("db seed {k} must be an array"));
                    }
                }
                _ => {
                    if !is_empty_input(v) {
                        return Err(format!("unsupported db seed: {k}"));
                    }
                }
            }
        }
    }
    if let Some(clock) = input.get("clock") {
        match clock {
            Value::Null => {}
            Value::Object(m) => {
                for (k, v) in m {
                    match k.as_str() {
                        "start_ms" => {
                            if !v.is_null() && !v.is_number() {
                                return Err("input.clock.start_ms must be a number".to_string());
                            }
                        }
                        "script" => {
                            if !is_empty_input(v) {
                                return Err(
                                    "unsupported input section: clock.script (scripted clock not implemented; fail-loud)"
                                        .to_string(),
                                );
                            }
                        }
                        _ => {
                            if !is_empty_input(v) {
                                return Err(format!("unsupported input section: clock.{k}"));
                            }
                        }
                    }
                }
            }
            _ => return Err("input.clock must be an object".to_string()),
        }
    }
    if let Some(fa) = input.get("fa") {
        match fa {
            Value::Null => {}
            Value::Object(m) => {
                for (k, v) in m {
                    if k == "build_factor_results" {
                        let entries = v.as_object().ok_or_else(|| {
                            "input.fa.build_factor_results must be an object".to_string()
                        })?;
                        for (key, entry) in entries {
                            if !entry.is_object() {
                                return Err(format!(
                                    "input.fa.build_factor_results.{key} must be an object"
                                ));
                            }
                        }
                    } else if !is_empty_input(v) {
                        return Err(format!("unsupported input section: fa.{k}"));
                    }
                }
            }
            _ => return Err("input.fa must be an object".to_string()),
        }
    }
    Ok(())
}

/// Counts are derived from actually observed calls only. Service families that
/// have no engine call surface at all (`preBuyCheck`/`gmgn`/`narrative`/`opb`/
/// `corpus`, excluded by Gate 0) are *not* fabricated as zero for a running
/// world: a world-`Some` expectation on them fails loud until they are really
/// instrumented.
fn supported_call_counts(world: Option<&World>) -> BTreeMap<String, i64> {
    let mut out = BTreeMap::new();
    if let Some(w) = world {
        let hub = w.live.lock().unwrap();
        let buys = hub
            .calls
            .iter()
            .filter(|c| matches!(c, LiveCall::Buy { .. }))
            .count() as i64;
        let sells = hub
            .calls
            .iter()
            .filter(|c| matches!(c, LiveCall::Sell { .. }))
            .count() as i64;
        drop(hub);
        out.insert("trader.buyToken".to_string(), buys);
        out.insert("trader.sellToken".to_string(), sells);
        let gate = w.gate.0.borrow();
        out.insert(
            "gate.prepare".to_string(),
            gate.calls.iter().filter(|c| c.as_str() == "prepare").count() as i64,
        );
        out.insert(
            "gate.fp".to_string(),
            gate.calls.iter().filter(|c| c.as_str() == "fp").count() as i64,
        );
    }
    out
}

/// Service families structurally absent from the engine (Gate 0). For
/// `startup_fail_fast` cases no engine was ever constructed, so asserting zero
/// calls is a real proof (not a fabricated default). For a running world these
/// keys are unsupported (see `supported_call_counts`).
const STRUCTURAL_ZERO_CALL_COUNTS: [&str; 9] = [
    "trader.buyToken",
    "trader.sellToken",
    "gate.prepare",
    "gate.fp",
    "preBuyCheck",
    "gmgn",
    "narrative",
    "opb",
    "corpus",
];


// ───────────────────────────── pure / module dispatch (M5-T9) ─────────────────────────────

fn u256_of(v: &Value) -> Result<U256, String> {
    match v {
        Value::String(s) => U256::from_dec_str(s),
        Value::Number(n) => {
            let s = richer_core::js::js_number_to_string(n.as_f64().unwrap_or(f64::NAN));
            U256::from_dec_str(&s)
        }
        _ => Err(format!("expected decimal integer, got {v}")),
    }
}

fn dec_of(v: &Value) -> Result<Decimal, String> {
    match v {
        Value::String(s) => Decimal::from_str_default(s).map_err(|e| e.to_string()),
        Value::Number(n) => Ok(Decimal::from_f64_with(
            DECIMAL20,
            n.as_f64().ok_or("bad number")?,
        )),
        _ => Err(format!("expected decimal value, got {v}")),
    }
}

fn assert_arg_of(v: Option<&Value>) -> Result<AssertArg, String> {
    match v {
        None => Ok(AssertArg::Missing),
        Some(Value::Null) => Ok(AssertArg::Null),
        Some(Value::Number(n)) => Ok(AssertArg::Number(n.as_f64().ok_or("bad number")?)),
        Some(Value::String(s)) => Ok(AssertArg::Str(s.clone())),
        Some(Value::Bool(b)) => Ok(AssertArg::Str(b.to_string())),
        Some(other) => Err(format!("unsupported AssertArg: {other}")),
    }
}

struct FixtureChainRpc {
    gas_price: Option<U256>,
    fee_throws: bool,
    estimate: Option<U256>,
    estimate_throws: bool,
}

impl ChainRpc for FixtureChainRpc {
    fn get_chain_id(&self) -> Result<U256, RpcError> {
        Ok(U256::from_u64(56))
    }
    fn get_balance(&self, _addr: &str) -> Result<U256, RpcError> {
        Ok(U256::ZERO)
    }
    fn get_code(&self, _addr: &str) -> Result<String, RpcError> {
        Ok("0x".into())
    }
    fn call(&self, _to: &str, _data: &[u8], _block_tag: Option<&str>) -> Result<Vec<u8>, RpcError> {
        Err(RpcError::new("fixture rpc: call not scripted"))
    }
    fn get_fee_data(&self) -> Result<FeeData, RpcError> {
        if self.fee_throws {
            return Err(RpcError::new("fee rpc down"));
        }
        Ok(FeeData {
            gas_price: self.gas_price,
            max_fee_per_gas: None,
            max_priority_fee_per_gas: None,
        })
    }
    fn estimate_gas(&self, _tx: &TxRequest) -> Result<U256, RpcError> {
        if self.estimate_throws {
            return Err(RpcError::new("estimate rpc down"));
        }
        Ok(self.estimate.unwrap_or(U256::ZERO))
    }
    fn get_transaction_count(&self, _addr: &str, _block_tag: &str) -> Result<u64, RpcError> {
        Ok(0)
    }
    fn broadcast_raw_transaction(&self, _raw: &[u8]) -> Result<TxResponse, RpcError> {
        Err(RpcError::new("fixture rpc: broadcast not scripted"))
    }
    fn get_transaction(&self, _hash: &str) -> Result<Option<TxResponse>, RpcError> {
        Ok(None)
    }
    fn get_transaction_receipt(&self, _hash: &str) -> Result<Option<TxReceipt>, RpcError> {
        Ok(None)
    }
    fn wait_for_transaction(
        &self,
        hash: &str,
        _confirmations: u64,
        _timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError> {
        Err(RpcError::new(format!("fixture rpc: wait not scripted {hash}")))
    }
    fn get_block_number(&self) -> Result<u64, RpcError> {
        Ok(0)
    }
}

fn ordered_map_from_json(v: Option<&Value>) -> Result<Option<OrderedMap>, String> {
    match v {
        None | Some(Value::Null) => Ok(None),
        Some(val) if val.is_object() => {
            let j = jsv(val.clone());
            let mut m = OrderedMap::new();
            for (k, val) in j.own_entries() {
                m.insert(k, val);
            }
            Ok(Some(m))
        }
        Some(other) => Err(format!("active_by_id must be object/null, got {other}")),
    }
}


struct FixtureEnv {
    vars: std::collections::HashMap<String, String>,
}
impl FixtureEnv {
    fn from_json(v: Option<&Value>) -> Self {
        let mut vars = std::collections::HashMap::new();
        if let Some(m) = v.and_then(Value::as_object) {
            for (k, val) in m {
                if let Some(s) = val.as_str() {
                    vars.insert(k.clone(), s.to_string());
                }
            }
        }
        Self { vars }
    }
}
impl richer_engine::traits::EnvConfig for FixtureEnv {
    fn get_env(&self, key: &str) -> Option<String> {
        self.vars.get(key).cloned()
    }
}

struct FixtureTelegramHttp {
    responses: Mutex<std::collections::VecDeque<Result<TelegramHttpResponse, String>>>,
    requests: Mutex<Vec<(String, Value)>>,
}
impl FixtureTelegramHttp {
    fn new(responses: Vec<Result<TelegramHttpResponse, String>>) -> Self {
        Self {
            responses: Mutex::new(responses.into()),
            requests: Mutex::new(Vec::new()),
        }
    }
}
impl TelegramHttp for FixtureTelegramHttp {
    fn post_json(&self, url: &str, payload: &Value) -> Result<TelegramHttpResponse, String> {
        self.requests
            .lock()
            .map_err(|e| e.to_string())?
            .push((url.to_string(), payload.clone()));
        let mut q = self.responses.lock().map_err(|e| e.to_string())?;
        if q.is_empty() {
            Ok(TelegramHttpResponse {
                status: 200,
                status_text: "OK".into(),
                body: r#"{"ok":true,"result":{"message_id":1}}"#.into(),
            })
        } else {
            q.pop_front().unwrap()
        }
    }
}

struct FixtureEventStore {
    rows: Mutex<Vec<Value>>,
    buy_count: Option<i64>,
    fail: Option<String>,
}
impl EventStore for FixtureEventStore {
    fn insert_experiment_event(&self, row: &Value) -> Result<(), StoreError> {
        if let Some(e) = &self.fail {
            return Err(StoreError::new(e.clone()));
        }
        self.rows.lock().map_err(|e| StoreError::new(e.to_string()))?.push(row.clone());
        Ok(())
    }
    fn count_buy_signals(
        &self,
        _token_address: &str,
        _experiment_id: &str,
        _created_at: &str,
    ) -> Result<Option<i64>, StoreError> {
        Ok(self.buy_count)
    }
}

fn telegram_scenario(args: &Value) -> Value {
    let config = args.get("config").cloned().unwrap_or_else(|| json!({}));
    let env = FixtureEnv::from_json(args.get("env"));
    let responses: Vec<Result<TelegramHttpResponse, String>> = args
        .get("responses")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|r| {
                    if let Some(msg) = r.get("throw").and_then(Value::as_str) {
                        Err(msg.to_string())
                    } else {
                        Ok(TelegramHttpResponse {
                            status: r.get("status").and_then(Value::as_u64).unwrap_or(200) as u16,
                            status_text: r
                                .get("status_text")
                                .and_then(Value::as_str)
                                .unwrap_or("OK")
                                .to_string(),
                            body: r.get("body").and_then(Value::as_str).unwrap_or("{}").to_string(),
                        })
                    }
                })
                .collect()
        })
        .unwrap_or_default();
    let http = Arc::new(FixtureTelegramHttp::new(responses));
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let console = Arc::new(RecordingConsole::new());
    let n = TelegramNotifier::new(
        &config,
        &env,
        http.clone(),
        clock.clone(),
        console.clone(),
    )
    .with_timezone_offset_minutes(0);
    let mut op_results = Vec::new();
    for op in args.get("operations").and_then(Value::as_array).cloned().unwrap_or_default() {
        let kind = op.get("op").and_then(Value::as_str).unwrap_or("");
        let sleeps_before = clock.sleeps().len();
        let msg = op.get("message").and_then(Value::as_str).unwrap_or("");
        let res = match kind {
            "send" => n.send_message(msg),
            "sendWithRetry" => {
                let mr = op.get("maxRetries").and_then(Value::as_u64).map(|x| x as usize);
                n.send_with_retry(msg, mr)
            }
            "testConnection" => n.test_connection().map(|b| json!(b)),
            other => {
                op_results.push(json!({"ok": false, "error": format!("unsupported telegram op {other}")}));
                continue;
            }
        };
        let sleeps: Vec<f64> = clock.sleeps().into_iter().skip(sleeps_before).collect();
        match res {
            Ok(v) => op_results.push(json!({"ok": true, "value": v, "sleeps": sleeps})),
            Err(e) => op_results.push(json!({"ok": false, "error": e, "sleeps": sleeps})),
        }
    }
    let mut warns = Vec::new();
    for (kind, msg) in console.entries() {
        if kind == "warn" {
            warns.push(msg);
        }
    }
    let requests: Vec<Value> = http
        .requests
        .lock()
        .unwrap()
        .iter()
        .map(|(url, payload)| json!({"url": url, "payload": payload}))
        .collect();
    json!({
        "enabled": n.enabled,
        "apiUrl": n.api_url,
        "warnedNoCreds": n.warned_no_creds,
        "warns": warns,
        "ops": op_results,
        "requests": requests,
    })
}

fn telegram_utils(args: &Value) -> Value {
    let env = FixtureEnv::from_json(None);
    let http = Arc::new(FixtureTelegramHttp::new(vec![]));
    let clock = Arc::new(ManualLiveClock::new(1_700_000_000_000.0));
    let console = Arc::new(RecordingConsole::new());
    let n = TelegramNotifier::new(&json!({}), &env, http, clock, console)
        .with_timezone_offset_minutes(0);
    let mut gmgn = Vec::new();
    for c in args.get("gmgn").and_then(Value::as_array).cloned().unwrap_or_default() {
        let token = c.get("token").and_then(Value::as_str).unwrap_or("");
        let chain = c.get("chain").and_then(Value::as_str);
        gmgn.push(json!({"value": n.build_gmgn_url(token, chain)}));
    }
    let mut short = Vec::new();
    for a in args.get("shorten").and_then(Value::as_array).cloned().unwrap_or_default() {
        let addr = a.as_str().unwrap_or("");
        short.push(json!({"value": n.shorten_address(addr)}));
    }
    let mut numbers = Vec::new();
    for c in args.get("formatNumber").and_then(Value::as_array).cloned().unwrap_or_default() {
        let num = c.get("num").and_then(Value::as_f64).unwrap_or(f64::NAN);
        let md = c.get("maxDecimals").and_then(Value::as_u64).unwrap_or(2) as usize;
        numbers.push(json!({"value": n.format_number(num, md)}));
    }
    let mut percents = Vec::new();
    for c in args.get("formatPercent").and_then(Value::as_array).cloned().unwrap_or_default() {
        let v = c.get("value").and_then(Value::as_f64).unwrap_or(f64::NAN);
        percents.push(json!({"value": n.format_percent(v)}));
    }
    let mut dates = Vec::new();
    for c in args.get("formatDate").and_then(Value::as_array).cloned().unwrap_or_default() {
        let ms = c.get("ms").and_then(Value::as_f64).unwrap_or(f64::NAN);
        dates.push(json!({"value": n.format_date(ms)}));
    }
    json!({
        "gmgn": gmgn,
        "shorten": short,
        "formatNumber": numbers,
        "formatPercent": percents,
        "formatDate": dates,
    })
}

fn event_scenario(args: &Value) -> Value {
    let env = FixtureEnv::from_json(args.get("env"));
    let store = Arc::new(FixtureEventStore {
        rows: Mutex::new(Vec::new()),
        buy_count: args.get("buyCount").and_then(Value::as_i64),
        fail: args.get("failInsert").and_then(Value::as_str).map(|s| s.to_string()),
    });
    let logger = Arc::new(RecordingEventLogger::new());
    let svc = ExperimentEventService::new(Some(store.clone()), &env, logger.clone());
    for ev in args.get("events").and_then(Value::as_array).cloned().unwrap_or_default() {
        let signal = ev.get("signal").cloned().unwrap_or(Value::Null);
        let exp_info = ev.get("experimentInfo").cloned().unwrap_or(Value::Null);
        svc.create_event(&signal, &exp_info);
    }
    let logs: Vec<Value> = logger
        .entries()
        .into_iter()
        .map(|(m, msg, err)| json!({"module": m, "message": msg, "error": err}))
        .collect();
    json!({
        "rows": store.rows.lock().map(|g| g.clone()).unwrap_or_default(),
        "logs": logs,
    })
}

fn nonce_error_classify(args: &Value) -> Value {
    let msg = args.get("message").and_then(Value::as_str).unwrap_or("");
    json!({
        "nonce": BaseTrader::is_nonce_error(msg),
        "alreadyKnown": BaseTrader::is_already_known_error(msg),
    })
}

fn nonce_error_raw_tx(args: &Value) -> Value {
    let err = args.get("error").cloned().unwrap_or_else(|| json!({}));
    let mut rpc = RpcError::new("");
    if let Some(p) = err
        .get("info")
        .and_then(|x| x.get("payload"))
        .and_then(|x| x.get("params"))
        .and_then(|x| x.get(0))
        .and_then(Value::as_str)
    {
        rpc.info_payload_params0 = Some(p.to_string());
    }
    if let Some(t) = err.get("transaction") {
        if let Some(s) = t.as_str() {
            rpc.transaction = Some(s.to_string());
        } else if let Some(s) = t.get("serialized").and_then(Value::as_str) {
            rpc.transaction_serialized = Some(s.to_string());
        }
    }
    json!({"raw": BaseTrader::error_raw_tx(&rpc)})
}




fn default_projection_scenario(args: &Value) -> Result<Value, String> {
    let token = args
        .get("token")
        .and_then(Value::as_str)
        .ok_or("default_projection_scenario: token required")?;
    let created_at = args.get("createdAtMs").and_then(Value::as_f64).unwrap_or(0.0);
    let now_ms = args.get("nowMs").and_then(Value::as_f64).unwrap_or(0.0);
    let mut fa = FactorAggregator::new(
        FaConfig::default(),
        Arc::new(Mutex::new(SharedFaState::default())),
    );
    let info = TokenInfo::from_json(Some(&json!({
        "createdAtMs": created_at,
        "totalSupply": args.get("totalSupply").cloned().unwrap_or(Value::Null),
        "name": args.get("name").cloned().unwrap_or(Value::Null),
        "symbol": args.get("symbol").cloned().unwrap_or(Value::Null),
    })));
    fa.register_token(token, &info, created_at);
    let factors = fa
        .build_factor_map(token, now_ms)
        .ok_or("default_projection_scenario: build_factor_map returned None")?;
    let map = factors.to_json();
    let keys = [
        "issuerAccountState",
        "gmgnEntryChecked",
        "gmgnEntryPresent",
        "gmgnEntrySmartWallets",
        "gmgnEntryWhaleWallets",
        "gmgnEntryRenownedWallets",
    ];
    let mut six = Map::new();
    for k in keys {
        six.insert(k.to_string(), map.get(k).cloned().unwrap_or(Value::Null));
    }
    let mut has = Map::new();
    for k in ["gmgnPreBuy", "gmgnEntryObs", "pointType"] {
        has.insert(k.to_string(), Value::Bool(factors.contains_key(k)));
    }
    Ok(json!({"factors": Value::Object(six), "hasMetadataKeys": Value::Object(has)}))
}


fn js_number_to_value(v: Option<f64>) -> Value {
    match v {
        Some(x) => json!(x),
        None => Value::Null,
    }
}

fn norm_rust_trade_row(row: &Value) -> Value {
    let m = row.get("metadata").cloned().unwrap_or_else(|| json!({}));
    let opt = |k: &str| m.get(k).cloned().unwrap_or(Value::Null);
    json!({
        "direction": row.get("trade_direction").cloned().unwrap_or(Value::Null),
        "inputAmount": row.get("input_amount").cloned().unwrap_or(Value::Null),
        "outputAmount": row.get("output_amount").cloned().unwrap_or(Value::Null),
        "unitPrice": row.get("unit_price").cloned().unwrap_or(Value::Null),
        "success": row.get("success").cloned().unwrap_or(Value::Null),
        "isVirtualTrade": row.get("is_virtual_trade").cloned().unwrap_or(Value::Null),
        "txHash": row.get("tx_hash").cloned().or_else(|| m.get("txHash").cloned()).unwrap_or(Value::Null),
        "metadata": {
            "pointType": opt("pointType"),
            "pointTypeCardQuota": opt("pointTypeCardQuota"),
            "cardTrade": opt("cardTrade"),
            "amountInBnb": opt("amountInBnb"),
            "bnbUsd": opt("bnbUsd"),
            "protocol": opt("protocol"),
            "method": opt("method"),
        },
    })
}

/// live buy execution matrix target (`eng-live-buy-execution-*`).
fn live_buy_execution_scenario(args: &Value) -> Result<Value, String> {
    let cases = args
        .get("cases")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("live_buy_execution_scenario: cases required")?;
    let mut out = Vec::new();
    for c in cases {
        let id = c.get("id").and_then(Value::as_str).unwrap_or("");
        let mut w = World::new(WorldOpts {
            mode: EngineMode::Live,
            ..WorldOpts::default()
        });
        let pack = pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        );
        let mut cfg = Map::new();
        cfg.insert(
            "tradeAmount".into(),
            json!(c.get("tradeAmount").and_then(Value::as_f64).unwrap_or(0.1)),
        );
        if let Some(r) = c.get("reserveNative").and_then(Value::as_f64) {
            cfg.insert("fourmemeWs".into(), json!({"live": {"reserveNative": r}}));
        }
        if let Some(mp) = c.get("maxPositionTokens").and_then(Value::as_i64) {
            let live = cfg
                .entry("fourmemeWs".to_string())
                .or_insert_with(|| json!({"live": {}}));
            if let Some(o) = live
                .get_mut("live")
                .and_then(Value::as_object_mut)
            {
                o.insert("maxPositionTokens".into(), json!(mp));
            }
        }
        if c.get("cardsEnabled").and_then(Value::as_bool).unwrap_or(false) {
            if let Some(pc) = c.get("perCard").and_then(Value::as_f64) {
                cfg.insert("positionManagement".into(), json!({"perCardBNB": pc}));
            }
        }
        w.init(pack, Value::Object(cfg))?;
        w.alerts.borrow_mut().clear();
        if let Some(sh) = c.get("seedHolding").and_then(Value::as_str) {
            w.seed_holding(sh, "SEED", 1.0, 1.0);
        }
        if let Some(q) = c.get("cardQuota").and_then(Value::as_object) {
            for (k, v) in q {
                w.engine
                    .buy_amount_cfg
                    .point_type_card_quota
                    .insert(k.clone(), v.clone());
            }
        }
        if let Some(bal) = c.get("nativeBalances").and_then(Value::as_array) {
            for v in bal {
                if let Some(s) = v.as_str() {
                    w.live_push_native_balance("fourmeme", Ok(s));
                }
            }
        }
        if let Some(results) = c.get("buyResults").and_then(Value::as_array) {
            for r in results {
                if let Some(err) = r.get("throw").and_then(Value::as_str) {
                    w.live_push_buy_err("fourmeme", err);
                } else if r.get("success").and_then(Value::as_bool) == Some(false) {
                    let err = r.get("error").and_then(Value::as_str).unwrap_or("fail");
                    let pre = r.get("preflightReject").and_then(Value::as_bool).unwrap_or(false);
                    w.live_push_buy_failure("fourmeme", err, pre);
                } else {
                    let out_s = r.get("actualAmountOut").and_then(Value::as_str).unwrap_or("100");
                    let tx = r.get("transactionHash").and_then(Value::as_str).unwrap_or("0xtx-buy");
                    let mut br = LiveTraderHub::buy_success(out_s, tx);
                    if let Some(g) = r.get("gasUsed").and_then(Value::as_str) {
                        br.gas_used = Some(g.to_string());
                    }
                    if let Some(g) = r.get("gasPrice").and_then(Value::as_str) {
                        br.gas_price = Some(g.to_string());
                    }
                    w.live.lock().unwrap().push_buy("fourmeme", Ok(br));
                }
            }
        }
        if let Some(b) = c.get("bnbUsd").and_then(Value::as_f64) {
            let mut o = w.oracle.borrow_mut();
            o.bnb_usd = Some(b);
            o.refresh = Some(b);
            drop(o);
            w.engine.last_known_bnb_usd = b;
        }
        let token = c
            .get("signalToken")
            .and_then(Value::as_str)
            .unwrap_or("0xaaa0000000000000000000000000000000000001");
        let price = c.get("price").and_then(Value::as_f64).unwrap_or(1.5);
        let cards = c.get("cards").cloned().filter(|v| !v.is_null());
        let manual = c.get("manualAmountBnb").and_then(Value::as_f64);
        let runs_n = c.get("runs").and_then(Value::as_u64).unwrap_or(1) as usize;
        let sig_id = c.get("signalId").and_then(Value::as_str);
        let meta_arg = c.get("metadata").cloned().unwrap_or_else(|| json!({}));
        let mut runs = Vec::new();
        for _ in 0..runs_n {
            let mut sig = EngineSignal::new_buy(
                "AAA",
                token,
                "bsc",
                price,
                "leg",
                Some("buy_0_1"),
                Some("leg"),
                cards.clone(),
                json!({}),
                w.clock.now(),
            );
            sig.manual_amount_bnb = manual;
            if let Some(pt) = c.get("pointType").and_then(Value::as_str) {
                sig.metadata
                    .insert("pointType".into(), json!({"type": pt}));
            }
            let res = w
                .engine
                .execute_buy_live(&sig, sig_id, &meta_arg)
                .map_err(|e| format!("execute_buy_live: {e}"))?;
            runs.push(json!({
                "success": res.success,
                "reason": match &res.reason { Some(s) => json!(s), None => Value::Null },
                "error": match &res.error { Some(s) => json!(s), None => Value::Null },
                "txHash": match &res.tx_hash { Some(s) => json!(s), None => Value::Null },
                "priceUsd": js_number_to_value(res.price_usd),
                "priceBnb": js_number_to_value(res.price_bnb),
            }));
        }
        let hub = w.live.lock().unwrap();
        let buy_calls: Vec<Value> = hub
            .buy_calls("fourmeme")
            .into_iter()
            .map(|(tok, amount, o)| {
                json!({
                    "token": tok,
                    "amountWei": amount,
                    "slippageTolerance": o.slippage_tolerance,
                    "maxGasPrice": o.max_gas_price,
                    "minOutRatio": o.min_out_ratio,
                    "expectedTokenOut": js_number_to_value(o.expected_token_out),
                })
            })
            .collect();
        drop(hub);
        let alerts: Vec<Value> = w
            .alerts
            .borrow()
            .iter()
            .map(|(t, _)| Value::String(t.clone()))
            .collect();
        let mut streak = Map::new();
        let mut svec: Vec<(&String, &u64)> = w.engine.buy_fail_streak.iter().collect();
        svec.sort_by(|a, b| a.0.cmp(b.0));
        for (k, v) in svec {
            streak.insert(k.clone(), json!(v));
        }
        let mut cards_map = Map::new();
        for (k, v) in &w.engine.token_cards {
            cards_map.insert(k.clone(), json!(v));
        }
        let mut ledger = Map::new();
        for (k, v) in &w.engine.round_ledger {
            ledger.insert(
                k.clone(),
                json!({"buyUsd": v.buy_usd, "sellUsdGross": v.sell_usd_gross, "legCount": v.leg_count}),
            );
        }
        let blocked: Vec<Value> = {
            let mut b: Vec<String> = w.engine.buy_blocked_tokens.iter().cloned().collect();
            b.sort();
            b.into_iter().map(Value::String).collect()
        };
        let trade_rows: Vec<Value> = w
            .trades
            .0
            .borrow()
            .inserted
            .iter()
            .map(norm_rust_trade_row)
            .collect();
        out.push(json!({
            "id": id,
            "runs": runs,
            "buyCalls": buy_calls,
            "alerts": alerts,
            "buyFailStreak": Value::Object(streak),
            "buyBlocked": blocked,
            "tokenCards": Value::Object(cards_map),
            "roundLedger": Value::Object(ledger),
            "tradeRows": trade_rows,
        }));
    }
    Ok(Value::Array(out))
}


fn norm_rust_sell_trade_row(row: &Value) -> Value {
    let m = row.get("metadata").cloned().unwrap_or_else(|| json!({}));
    let opt = |k: &str| m.get(k).cloned().unwrap_or(Value::Null);
    let num_to_string = |v: &Value| -> Value {
        match v {
            Value::String(s) => json!(s),
            Value::Number(n) => json!(richer_core::js::js_number_to_string(n.as_f64().unwrap_or(0.0))),
            _ => Value::Null,
        }
    };
    let bnb_v = opt("bnbReceived");
    let bnb_s = if bnb_v.is_null() { Value::Null } else { num_to_string(&bnb_v) };
    let eno_v = opt("expectedNativeOut");
    let eno_s = if eno_v.is_null() { Value::Null } else { num_to_string(&eno_v) };
    json!({
        "direction": row.get("trade_direction").cloned().unwrap_or(Value::Null),
        "inputAmount": row.get("input_amount").cloned().unwrap_or(Value::Null),
        "outputAmount": row.get("output_amount").cloned().unwrap_or(Value::Null),
        "unitPrice": row.get("unit_price").cloned().unwrap_or(Value::Null),
        "success": row.get("success").cloned().unwrap_or(Value::Null),
        "isVirtualTrade": row.get("is_virtual_trade").cloned().unwrap_or(Value::Null),
        "txHash": row.get("tx_hash").cloned().or_else(|| m.get("txHash").cloned()).unwrap_or(Value::Null),
        "metadata": {
            "cardTrade": opt("cardTrade"),
            "bnbReceived": bnb_s,
            "sellPercentage": opt("sellPercentage"),
            "dustClose": m.get("dustClose").and_then(Value::as_bool).unwrap_or(false),
            "expectedNativeOut": eno_s,
            "protocol": opt("protocol"),
            "method": opt("method"),
        },
    })
}

/// live sell execution matrix target (`eng-live-sell-execution-*`).
fn live_sell_execution_scenario(args: &Value) -> Result<Value, String> {
    let cases = args
        .get("cases")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("live_sell_execution_scenario: cases required")?;
    let token = "0xaaa0000000000000000000000000000000000001";
    let mut out = Vec::new();
    for c in cases {
        let id = c.get("id").and_then(Value::as_str).unwrap_or("");
        let mut w = World::new(WorldOpts {
            mode: EngineMode::Live,
            ..WorldOpts::default()
        });
        let pack = pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        );
        let mut cfg = Map::new();
        cfg.insert("tradeAmount".into(), json!(0.1));
        if let Some(dl) = c.get("dustLine").and_then(Value::as_f64) {
            cfg.insert("fourmemeWs".into(), json!({"live": {"dustCloseValueBnb": dl}}));
        }
        w.init(pack, Value::Object(cfg))?;
        w.alerts.borrow_mut().clear();
        if c.get("seedHolding").and_then(Value::as_bool) != Some(false) {
            let qty = c.get("qty").and_then(Value::as_f64).unwrap_or(100.0);
            let bp = c.get("buyPrice").and_then(Value::as_f64).unwrap_or(0.1);
            w.seed_holding(token, "AAA", qty, bp);
        }
        if let Some(n) = c.get("initialCards").and_then(Value::as_i64) {
            w.engine.token_cards.insert(token.to_string(), n);
        }
        if let Some(l) = c.get("initialLedger").and_then(Value::as_object) {
            w.engine.round_ledger.insert(
                token.to_string(),
                richer_engine::r#abstract::lifecycle::RoundLedgerEntry {
                    buy_usd: l.get("buyUsd").and_then(Value::as_f64).unwrap_or(0.0),
                    sell_usd_gross: l.get("sellUsdGross").and_then(Value::as_f64).unwrap_or(0.0),
                    buy_time: l.get("buyTime").and_then(Value::as_f64).unwrap_or(0.0),
                    leg_count: l.get("legCount").and_then(Value::as_u64).unwrap_or(0),
                },
            );
        }
        if let Some(q) = c.get("onChainQty").and_then(Value::as_f64) {
            w.chain_rpc.set_erc20(token, Ok(Some(q)));
        }
        if let Some(results) = c.get("sellResults").and_then(Value::as_array) {
            for r in results {
                if let Some(err) = r.get("throw").and_then(Value::as_str) {
                    w.live_push_sell_err("fourmeme", err);
                } else if r.get("success").and_then(Value::as_bool) == Some(false) {
                    let err = r.get("error").and_then(Value::as_str).unwrap_or("fail");
                    w.live_push_sell_failure("fourmeme", err);
                } else {
                    let recv = r.get("actualReceived").and_then(Value::as_str).unwrap_or("0.0029");
                    let tx = r.get("transactionHash").and_then(Value::as_str).unwrap_or("0xsell");
                    let mut sr = LiveTraderHub::sell_success(recv, tx);
                    if let Some(g) = r.get("gasUsed").and_then(Value::as_str) {
                        sr.gas_used = Some(g.to_string());
                    }
                    if let Some(g) = r.get("gasPrice").and_then(Value::as_str) {
                        sr.gas_price = Some(g.to_string());
                    }
                    w.live.lock().unwrap().push_sell("fourmeme", Ok(sr));
                }
            }
        }
        let price = c.get("price").and_then(Value::as_f64).unwrap_or(0.03);
        let sell_pct = c.get("sellPct").and_then(Value::as_f64).unwrap_or(1.0);
        let card_trade = c.get("cardTrade").and_then(Value::as_object).map(|m| CardTrade {
            cards: m.get("cards").and_then(Value::as_i64).unwrap_or(0),
            before: m.get("before").and_then(Value::as_i64).unwrap_or(0),
            after: m.get("after").and_then(Value::as_i64).unwrap_or(0),
        });
        let runs_n = c.get("runs").and_then(Value::as_u64).unwrap_or(1) as usize;
        let mut runs = Vec::new();
        for i in 0..runs_n {
            let sig = EngineSignal::new_sell(
                "AAA",
                token,
                "bsc",
                price,
                "sell",
                Some("sell_0_0"),
                Some("sell"),
                Some(1.0),
                Some(0.0),
                Some(1.0),
                sell_pct,
                card_trade,
                Map::new(),
                json!({}),
                w.clock.now(),
            );
            let sig_id = format!("sig-{}", i + 1);
            let res = w
                .engine
                .execute_sell(&sig, Some(&sig_id), &json!({}), None)
                .map_err(|e| format!("execute_sell: {e}"))?;
            runs.push(json!({
                "success": res.success,
                "reason": match &res.reason { Some(s) => json!(s), None => Value::Null },
                "error": match &res.error { Some(s) => json!(s), None => Value::Null },
                "externalDisposal": res.external_disposal,
                "graduatedManual": res.graduated_manual,
                "dustClose": res.dust_close,
                "qtySold": js_number_to_value(res.qty_sold),
                "bnbReceived": js_number_to_value(res.bnb_received),
                "priceUsd": js_number_to_value(res.price_usd),
                "txHash": match &res.tx_hash { Some(s) => json!(s), None => Value::Null },
            }));
        }
        let hub = w.live.lock().unwrap();
        let sell_calls: Vec<Value> = hub
            .sell_calls("fourmeme")
            .into_iter()
            .map(|(tok, amount, o)| {
                let mut m = Map::new();
                m.insert("token".into(), json!(tok));
                m.insert("amountWei".into(), json!(amount));
                match o {
                    SellTokenOptions::Platform {
                        slippage_tolerance,
                        max_gas_price,
                        min_out_ratio,
                        expected_native_out,
                    } => {
                        m.insert("slippageTolerance".into(), json!(slippage_tolerance));
                        m.insert("maxGasPrice".into(), json!(max_gas_price));
                        m.insert("minOutRatio".into(), json!(min_out_ratio));
                        m.insert("expectedNativeOut".into(), js_number_to_value(expected_native_out));
                    }
                    SellTokenOptions::Pcs { .. } => {
                        m.insert("slippageTolerance".into(), Value::Null);
                        m.insert("maxGasPrice".into(), Value::Null);
                        m.insert("minOutRatio".into(), Value::Null);
                        m.insert("expectedNativeOut".into(), Value::Null);
                    }
                }
                Value::Object(m)
            })
            .collect();
        drop(hub);
        let alerts: Vec<Value> = w
            .alerts
            .borrow()
            .iter()
            .map(|(t, _)| Value::String(t.clone()))
            .collect();
        let pos = w.engine.get_holding(token).map(|h| h.amount.to_string());
        let mut cards = Map::new();
        for (k, v) in &w.engine.token_cards {
            cards.insert(k.clone(), json!(v));
        }
        let mut ledger = Map::new();
        for (k, v) in &w.engine.round_ledger {
            ledger.insert(
                k.clone(),
                json!({"buyUsd": v.buy_usd, "sellUsdGross": v.sell_usd_gross, "legCount": v.leg_count}),
            );
        }
        let mut streak = Map::new();
        for (k, v) in &w.engine.sell_fail_streak {
            streak.insert(k.clone(), json!(v));
        }
        let mut cd = Map::new();
        for (k, v) in &w.engine.sell_cooldown_until {
            cd.insert(k.clone(), json!(v));
        }
        let (pool_status, pair_count) = w
            .engine
            .token_pool
            .get_token(token, Some("bsc"))
            .map(|t| (json!(t.status), t.completed_pairs.len()))
            .unwrap_or((Value::Null, 0));
        let trade_rows: Vec<Value> = w
            .trades
            .0
            .borrow()
            .inserted
            .iter()
            .map(norm_rust_sell_trade_row)
            .collect();
        out.push(json!({
            "id": id,
            "runs": runs,
            "sellCalls": sell_calls,
            "alerts": alerts,
            "tradeRows": trade_rows,
            "final": {
                "positionAmount": match pos { Some(s) => json!(s), None => Value::Null },
                "tokenCards": Value::Object(cards),
                "roundLedger": Value::Object(ledger),
                "sellFailStreak": Value::Object(streak),
                "sellCooldownUntilMs": Value::Object(cd),
                "tokenPoolStatus": pool_status,
                "completedPairCount": pair_count,
            },
        }));
    }
    Ok(Value::Array(out))
}

/// live wallet/trader initialization matrix target (`eng-live-wallet-matrix-*`).
fn live_wallet_matrix_scenario(args: &Value) -> Result<Value, String> {
    let cases = args
        .get("cases")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("live_wallet_matrix_scenario: cases required")?;
    let mut out = Vec::new();
    for c in cases {
        let id = c.get("id").and_then(Value::as_str).unwrap_or("");
        let mut w = World::new(WorldOpts {
            mode: EngineMode::Live,
            ..WorldOpts::default()
        });
        w.inject_live_wallet = false;
        w.engine.experiment_config = c.get("config").cloned().unwrap_or_else(|| json!({}));
        if let Some(platforms) = c.get("platforms").and_then(Value::as_array) {
            w.engine.platforms = platforms
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect();
        }
        let ws_live = c.get("wsLive").cloned().unwrap_or_else(|| json!({}));
        let ws_merged = json!({"live": ws_live});
        w.engine.ws = apply_ws_config(&ws_merged);
        w.engine.ws_merged = ws_merged;
        if let Some(rows) = c.get("executorRows").and_then(Value::as_array) {
            let mut st = w.executors.0.borrow_mut();
            for r in rows {
                if let Some(rid) = r.get("id").and_then(Value::as_str) {
                    st.rows.insert(rid.to_string(), r.clone());
                }
            }
        }
        if let Some(errs) = c.get("executorErrors").and_then(Value::as_object) {
            let mut st = w.executors.0.borrow_mut();
            for (k, v) in errs {
                if let Some(s) = v.as_str() {
                    st.fail.insert(k.clone(), s.to_string());
                }
            }
        }
        if let Some(env) = c.get("env").and_then(Value::as_object) {
            let mut m = w.env_map.borrow_mut();
            for (k, v) in env {
                if let Some(s) = v.as_str() {
                    m.insert(k.clone(), s.to_string());
                }
            }
        }
        {
            let mut hub = w.live.lock().unwrap();
            if let Some(addr) = c.get("primaryAddress").and_then(Value::as_str) {
                hub.primary_address = addr.to_string();
            }
            if let Some(m) = c.get("decryptMap").and_then(Value::as_object) {
                for (k, v) in m {
                    if let Some(s) = v.as_str() {
                        hub.decrypt.insert(k.clone(), Ok(s.to_string()));
                    }
                }
            }
            if let Some(fs) = c.get("failSetWalletByPlatform").and_then(Value::as_object) {
                for (p, msg) in fs {
                    if let Some(s) = msg.as_str() {
                        hub.domains.entry(p.clone()).or_default().fail_set_wallet = Some(s.to_string());
                    }
                }
            }
            if let Some(fs) = c.get("failShareByPlatform").and_then(Value::as_object) {
                for (p, msg) in fs {
                    if let Some(s) = msg.as_str() {
                        hub.domains.entry(p.clone()).or_default().fail_share = Some(s.to_string());
                    }
                }
            }
            if let Some(s) = c.get("failCreate").and_then(Value::as_str) {
                hub.fail_create = Some(s.to_string());
            }
        }
        let result = w.engine.initialize_live_trader();
        match result {
            Err(e) => out.push(json!({
                "id": id,
                "ok": false,
                "error": e.message(),
            })),
            Ok(()) => {
                let platforms: Vec<Value> = w
                    .engine
                    .platforms
                    .iter()
                    .map(|p| Value::String(p.clone()))
                    .collect();
                let hub = w.live.lock().unwrap();
                let traders: Vec<Value> = hub
                    .created
                    .iter()
                    .map(|(p, rpc)| {
                        let d = hub.domains.get(p);
                        let none = LiveTraderDomain::default();
                        let dom = d.unwrap_or(&none);
                        json!({
                            "platform": p,
                            "rpcUrl": match rpc {
                                Some(s) => Value::String(s.clone()),
                                None => Value::Null,
                            },
                            "setWalletCalls": dom.set_wallet_calls,
                            "shareCalls": dom.share_calls,
                            "shareFrom": dom.share_from,
                            "walletPk": match &dom.wallet_pk {
                                Some(s) => Value::String(s.clone()),
                                None => Value::Null,
                            },
                            "nativeBalanceCalls": dom.get_native_balance_calls,
                            "txWaitTimeoutMs": match dom.tx_wait_timeout_ms {
                                Some(v) => json!(v),
                                None => Value::Null,
                            },
                        })
                    })
                    .collect();
                out.push(json!({
                    "id": id,
                    "ok": true,
                    "error": Value::Null,
                    "walletAddress": match &w.engine.wallet_address {
                        Some(s) => Value::String(s.clone()),
                        None => Value::Null,
                    },
                    "walletSource": match &w.engine.wallet_source {
                        Some(s) => Value::String(s.clone()),
                        None => Value::Null,
                    },
                    "reserveNative": w.engine.reserve_native.value_of(),
                    "platforms": platforms,
                    "traders": traders,
                }));
            }
        }
    }
    Ok(Value::Array(out))
}

// ───────────────────────────── route-scenario fake stores ─────────────────────────────

const FIXTURE_T0_MS: f64 = 1700000000000.0;

/// `manual-trades.routes.js` / `ManualTradeRoutes` fake store. Emulates the
/// supabase select projections (insert returns only id/status/requested_at/cards;
/// list returns the 12 selected columns) while retaining full rows for the list.
struct FixtureRouteManualStore {
    base: FakeManualStore,
    clock: Arc<ManualLiveClock>,
}

impl FixtureRouteManualStore {
    fn from_seed(seed: &Value) -> Self {
        let base = FakeManualStore::new();
        {
            let mut st = base.0.lock().unwrap();
            for e in seed
                .get("experiments")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
            {
                if let Some(id) = e.get("id").and_then(Value::as_str) {
                    st.experiments.insert(id.to_string(), e.clone());
                }
            }
            for t in seed
                .get("experiment_tokens")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
            {
                let exp = t.get("experiment_id").and_then(Value::as_str).unwrap_or("");
                let addr = t.get("token_address").and_then(Value::as_str).unwrap_or("");
                st.tokens
                    .entry(exp.to_string())
                    .or_default()
                    .push(addr.to_string());
            }
        }
        Self {
            base,
            clock: Arc::new(ManualLiveClock::new(FIXTURE_T0_MS)),
        }
    }
}

impl ManualTradeStore for FixtureRouteManualStore {
    fn list_open_manual_requests(
        &self,
        experiment_id: &str,
        statuses: &[&str],
        limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        self.base.list_open_manual_requests(experiment_id, statuses, limit)
    }
    fn claim_manual_request(&self, request_id: &str) -> Result<bool, StoreError> {
        self.base.claim_manual_request(request_id)
    }
    fn finalize_manual_request(&self, request_id: &str, patch: &Value) -> Result<(), StoreError> {
        self.base.finalize_manual_request(request_id, patch)
    }
    fn expire_or_fail_crashed(
        &self,
        request_id: &str,
        from_status: &str,
        patch: &Value,
    ) -> Result<bool, StoreError> {
        self.base.expire_or_fail_crashed(request_id, from_status, patch)
    }
    fn insert_manual_request(&self, row: &Value) -> Result<Value, StoreError> {
        let mut st = self.base.0.lock().unwrap();
        st.next_id += 1;
        let n = st.next_id;
        let requested_at = iso_from_ms(self.clock.now_ms() + (n as f64) * 1000.0);
        let full = json!({
            "id": format!("req-{}", n),
            "experiment_id": row.get("experiment_id").cloned().unwrap_or(Value::Null),
            "token_address": row.get("token_address").cloned().unwrap_or(Value::Null),
            "direction": row.get("direction").cloned().unwrap_or(Value::Null),
            "amount_bnb": row.get("amount_bnb").cloned().unwrap_or(Value::Null),
            "sell_pct": row.get("sell_pct").cloned().unwrap_or(Value::Null),
            "cards": row.get("cards").cloned().unwrap_or(Value::Null),
            "status": "pending",
            "requested_by": Value::Null,
            "requested_at": requested_at,
            "executed_at": Value::Null,
            "result": Value::Null,
            "error": Value::Null,
        });
        st.requests.push(full.clone());
        Ok(json!({
            "id": full["id"],
            "status": full["status"],
            "requested_at": full["requested_at"],
            "cards": full["cards"],
        }))
    }
    fn list_recent_manual_requests(
        &self,
        experiment_id: &str,
        limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        let st = self.base.0.lock().unwrap();
        let mut rows: Vec<Value> = st
            .requests
            .iter()
            .filter(|r| r.get("experiment_id").and_then(|v| v.as_str()) == Some(experiment_id))
            .cloned()
            .collect();
        rows.reverse();
        rows.truncate(limit);
        let cols = [
            "id", "token_address", "direction", "amount_bnb", "sell_pct", "cards", "status",
            "requested_by", "requested_at", "executed_at", "result", "error",
        ];
        Ok(rows
            .into_iter()
            .map(|r| {
                let mut m = Map::new();
                for c in cols {
                    m.insert(c.to_string(), r.get(c).cloned().unwrap_or(Value::Null));
                }
                Value::Object(m)
            })
            .collect())
    }
    fn get_experiment(&self, id: &str) -> Result<Option<Value>, StoreError> {
        self.base.get_experiment(id)
    }
    fn count_experiment_tokens(
        &self,
        experiment_id: &str,
        token_address: &str,
    ) -> Result<i64, StoreError> {
        self.base.count_experiment_tokens(experiment_id, token_address)
    }
    fn list_manual_locks(&self, experiment_id: &str, column: &str) -> Result<Vec<String>, StoreError> {
        self.base.list_manual_locks(experiment_id, column)
    }
    fn update_manual_lock(
        &self,
        experiment_id: &str,
        token_address: &str,
        column: &str,
        locked: bool,
    ) -> Result<Option<Value>, StoreError> {
        self.base
            .update_manual_lock(experiment_id, token_address, column, locked)
    }
}

fn manual_route_scenario(args: &Value) -> Result<Value, String> {
    let seed = args.get("seed").cloned().unwrap_or_else(|| json!({}));
    let ops = args
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("manual_route_scenario: operations required")?;
    let store = Arc::new(FixtureRouteManualStore::from_seed(&seed));
    let routes = ManualTradeRoutes::new(store);
    let mut out = Vec::new();
    for op in ops {
        let id = op.get("id").and_then(Value::as_str).unwrap_or("");
        let kind = op.get("op").and_then(Value::as_str).ok_or("manual route op required")?;
        let exp = op.get("experimentId").and_then(Value::as_str).unwrap_or("");
        let body = op.get("body").cloned().unwrap_or_else(|| json!({}));
        let resp = match kind {
            "manual_post" => routes.post_manual_trade(exp, &body),
            "manual_get" => routes.get_manual_trades(exp),
            "manual_put_sell_lock" => routes.put_manual_sell_lock(exp, &body),
            "manual_put_buy_lock" => routes.put_manual_buy_lock(exp, &body),
            other => return Err(format!("manual_route_scenario: unsupported op {other}")),
        };
        out.push(json!({"id": id, "status": resp.status, "body": resp.body}));
    }
    Ok(Value::Array(out))
}

/// supabase projection order for executor SAFE columns.
fn executor_safe_row(row: &Value) -> Value {
    let mut m = Map::new();
    for c in [
        "id",
        "name",
        "address",
        "blockchain",
        "reserve_native",
        "created_at",
        "updated_at",
    ] {
        m.insert(c.to_string(), row.get(c).cloned().unwrap_or(Value::Null));
    }
    Value::Object(m)
}

struct FixtureExecutorStore {
    rows: Mutex<Vec<Value>>,
    live_exps: Mutex<Vec<Value>>,
    wallet_exps: Mutex<Vec<Value>>,
    seq: Mutex<u64>,
    clock: Arc<ManualLiveClock>,
}

impl FixtureExecutorStore {
    fn from_seed(seed: &Value) -> Self {
        let mut rows = Vec::new();
        for raw in seed
            .get("executors")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            let mut r = raw;
            if let Some(o) = r.as_object_mut() {
                o.entry("blockchain".to_string())
                    .or_insert_with(|| Value::String("bsc".into()));
                o.entry("reserve_native".to_string())
                    .or_insert_with(|| json!(0.01));
            }
            rows.push(r);
        }
        let mut live_exps = Vec::new();
        let mut wallet_exps = Vec::new();
        for e in seed
            .get("experiments")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
        {
            let mode = e.get("trading_mode").and_then(Value::as_str).unwrap_or("");
            if mode == "live" {
                let mut sel = Map::new();
                for c in ["id", "experiment_name", "config"] {
                    sel.insert(c.to_string(), e.get(c).cloned().unwrap_or(Value::Null));
                }
                live_exps.push(Value::Object(sel));
                wallet_exps.push(e);
            }
        }
        Self {
            rows: Mutex::new(rows),
            live_exps: Mutex::new(live_exps),
            wallet_exps: Mutex::new(wallet_exps),
            seq: Mutex::new(0),
            clock: Arc::new(ManualLiveClock::new(FIXTURE_T0_MS)),
        }
    }
}

impl ExecutorStore for FixtureExecutorStore {
    fn list_executors(&self) -> Result<Vec<Value>, StoreError> {
        let mut rows = self.rows.lock().unwrap().clone();
        rows.reverse();
        Ok(rows.into_iter().map(|r| executor_safe_row(&r)).collect())
    }
    fn get_executor(&self, id: &str) -> Result<Option<Value>, StoreError> {
        Ok(self
            .rows
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.get("id").and_then(|v| v.as_str()) == Some(id))
            .map(executor_safe_row))
    }
    fn insert_executor(&self, row: &Value) -> Result<Value, StoreError> {
        let addr = row.get("address").and_then(Value::as_str).unwrap_or("");
        if self.rows.lock().unwrap().iter().any(|r| {
            r.get("address")
                .and_then(Value::as_str)
                .map(|a| a.eq_ignore_ascii_case(addr))
                .unwrap_or(false)
        }) {
            return Err(StoreError::with_code("23505", "duplicate key value violates unique constraint"));
        }
        let mut seq = self.seq.lock().unwrap();
        *seq += 1;
        let n = *seq;
        let t = iso_from_ms(self.clock.now_ms() + (n as f64) * 1000.0);
        let mut full = row.clone();
        if let Some(o) = full.as_object_mut() {
            o.insert("id".into(), Value::String(format!("exe-{}", n)));
            o.insert("created_at".into(), Value::String(t.clone()));
            o.insert("updated_at".into(), Value::String(t));
        }
        self.rows.lock().unwrap().push(full.clone());
        Ok(executor_safe_row(&full))
    }
    fn update_executor(&self, id: &str, patch: &Value) -> Result<Value, StoreError> {
        let mut rows = self.rows.lock().unwrap();
        let pos = rows
            .iter()
            .position(|r| r.get("id").and_then(|v| v.as_str()) == Some(id));
        let Some(p) = pos else {
            return Err(StoreError::with_code("PGRST116", "no rows"));
        };
        if let Some(addr) = patch.get("address").and_then(Value::as_str) {
            if rows.iter().enumerate().any(|(i, r)| {
                i != p
                    && r.get("address")
                        .and_then(Value::as_str)
                        .map(|a| a.eq_ignore_ascii_case(addr))
                        .unwrap_or(false)
            }) {
                return Err(StoreError::with_code("23505", "duplicate key value violates unique constraint"));
            }
        }
        if let (Some(dst), Some(src)) = (rows[p].as_object_mut(), patch.as_object()) {
            for (k, v) in src {
                dst.insert(k.clone(), v.clone());
            }
        }
        Ok(executor_safe_row(&rows[p]))
    }
    fn delete_executor(&self, id: &str) -> Result<(), StoreError> {
        self.rows
            .lock()
            .unwrap()
            .retain(|r| r.get("id").and_then(|v| v.as_str()) != Some(id));
        Ok(())
    }
    fn list_live_experiments(&self) -> Result<Vec<Value>, StoreError> {
        Ok(self.live_exps.lock().unwrap().clone())
    }
    fn list_live_experiments_for_wallets(&self, limit: usize) -> Result<Vec<Value>, StoreError> {
        let mut rows = self.wallet_exps.lock().unwrap().clone();
        rows.truncate(limit);
        Ok(rows)
    }
}

fn executor_route_scenario(args: &Value) -> Result<Value, String> {
    let seed = args.get("seed").cloned().unwrap_or_else(|| json!({}));
    let ops = args
        .get("operations")
        .and_then(Value::as_array)
        .cloned()
        .ok_or("executor_route_scenario: operations required")?;
    let store: Arc<dyn ExecutorStore> = Arc::new(FixtureExecutorStore::from_seed(&seed));
    let encryptor = crypto_secret_encryptor(Some("fixture-key".into()), None);
    let clock: Arc<dyn LiveClock> = Arc::new(ManualLiveClock::new(FIXTURE_T0_MS));
    let service = ExecutorService::new(store.clone(), encryptor, clock);
    let routes = ExecutorRoutes { service };
    let mut out = Vec::new();
    for op in ops {
        let id = op.get("id").and_then(Value::as_str).unwrap_or("");
        let kind = op.get("op").and_then(Value::as_str).ok_or("executor route op required")?;
        let arg_id = op.get("idArg").and_then(Value::as_str).unwrap_or("");
        let body = op.get("body").cloned().unwrap_or_else(|| json!({}));
        let resp = match kind {
            "exec_list" => routes.get_list(),
            "exec_get" => routes.get_by_id(arg_id),
            "exec_post" => routes.post(&body),
            "exec_put" => routes.put(arg_id, &body),
            "exec_delete" => routes.delete(arg_id),
            "live_wallets" => live_wallets_response(store.as_ref()),
            other => return Err(format!("executor_route_scenario: unsupported op {other}")),
        };
        out.push(json!({"id": id, "status": resp.status, "body": resp.body}));
    }
    Ok(Value::Array(out))
}

fn dispatch_module_call(target: &str, args: &Value) -> Result<Value, String> {
    match target {
        "traders.assert_min_out" => {
            let expected = assert_arg_of(args.get("expectedOut"))?;
            let decimals = assert_arg_of(args.get("decimals"))?;
            let quote_raw = match args.get("quoteOutRaw") {
                Some(Value::String(s)) => QuoteOutRaw::Str(s.clone()),
                Some(Value::Number(n)) => {
                    QuoteOutRaw::Str(richer_core::js::js_number_to_string(n.as_f64().unwrap_or(f64::NAN)))
                }
                Some(other) => return Err(format!("quoteOutRaw unsupported: {other}")),
                None => return Err("quoteOutRaw required".into()),
            };
            let ratio = assert_arg_of(args.get("minOutRatio"))?;
            let context = args.get("context").and_then(Value::as_str).unwrap_or("");
            match assert_min_out(&expected, &decimals, &quote_raw, &ratio, context) {
                Ok(r) => Ok(json!({"ok": true, "ratio": r.ratio, "quoteOutUi": r.quote_out_ui})),
                Err(e) => Ok(json!({"ok": false, "error": e})),
            }
        }
        "traders.apply_gas_bid" => {
            let chain = u256_of(args.get("chainPriceWei").ok_or("chainPriceWei")?)?;
            let max = u256_of(args.get("maxWei").ok_or("maxWei")?)?;
            let mult = args.get("multiplier").and_then(Value::as_f64).unwrap_or(0.0);
            let min = args.get("minGwei").and_then(Value::as_f64).unwrap_or(0.0);
            match apply_gas_bid(&chain, &max, mult, min) {
                Ok(v) => Ok(json!({"wei": v.to_dec_string()})),
                Err(e) => Ok(json!({"error": e})),
            }
        }
        "traders.resolve_gas_price" => {
            let gas_price = match args.get("feeDataGasPriceWei") {
                None | Some(Value::Null) => None,
                Some(v) => Some(u256_of(v)?),
            };
            let rpc = FixtureChainRpc {
                gas_price,
                fee_throws: args.get("feeDataThrows").and_then(Value::as_bool).unwrap_or(false),
                estimate: None,
                estimate_throws: false,
            };
            let params = GasPriceParams {
                class_name: "FixtureTrader".into(),
                gas_strategy: args.get("gasStrategy").and_then(Value::as_str).unwrap_or("dynamic").into(),
                gas_bid_multiplier: args.get("multiplier").and_then(Value::as_f64).unwrap_or(0.0),
                gas_bid_min_gwei: args.get("minGwei").and_then(Value::as_f64).unwrap_or(0.0),
                trading_max_gas_price: args.get("tradingMaxGwei").and_then(Value::as_f64).unwrap_or(10.0),
            };
            let max_arg = args.get("maxArgGwei").and_then(Value::as_f64);
            let mut logs: Vec<String> = Vec::new();
            let out = resolve_gas_price(&rpc, &params, max_arg, &mut |_lvl, msg| logs.push(msg.into()));
            match out {
                Ok(v) => Ok(json!({"wei": v.to_dec_string()})),
                Err(e) => Ok(json!({"error": e})),
            }
        }
        "traders.resolve_gas_limit" => {
            let rpc = FixtureChainRpc {
                gas_price: None,
                fee_throws: false,
                estimate: match args.get("estimate") {
                    None | Some(Value::Null) => None,
                    Some(v) => Some(u256_of(v)?),
                },
                estimate_throws: args.get("estimateThrows").and_then(Value::as_bool).unwrap_or(false),
            };
            let fallback = u256_of(args.get("fallback").ok_or("fallback")?)?;
            let hard_cap = u256_of(args.get("hardCap").ok_or("hardCap")?)?;
            let strategy = args.get("strategy").and_then(Value::as_str).unwrap_or("dynamic");
            let limit = resolve_gas_limit(
                &rpc,
                "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "0x1111111111111111111111111111111111111111",
                &[],
                &U256::ZERO,
                fallback,
                hard_cap,
                strategy,
                &mut |_lvl, _msg| {},
            );
            Ok(json!({"limit": limit.to_dec_string()}))
        }
        "traders.evaluate_buy_tax" => {
            let addr = args.get("tokenAddress").and_then(Value::as_str).unwrap_or("");
            let max = args.get("maxTaxBps").and_then(Value::as_f64).unwrap_or(300.0);
            let state = match args.get("tokenState") {
                None | Some(Value::Null) => TaxTokenState::Null,
                Some(Value::Object(m)) => TaxTokenState::from_fields(
                    m.get("buyTaxRate"),
                    m.get("sellTaxRate"),
                    m.get("12"),
                    m.get("13"),
                ),
                Some(other) => return Err(format!("unsupported tokenState: {other}")),
            };
            let r = evaluate_buy_tax(addr, &state, max);
            let mut out = Map::new();
            out.insert("allowed".into(), Value::Bool(r.allowed));
            if let Some(v) = r.buy_tax_rate {
                out.insert("buyTaxRate".into(), json!(v));
            }
            if let Some(v) = r.sell_tax_rate {
                out.insert("sellTaxRate".into(), json!(v));
            }
            if let Some(e) = r.error {
                out.insert("error".into(), Value::String(e));
            }
            Ok(Value::Object(out))
        }
        "traders.keep_bps" => {
            let slip = if args.get("hasSlippage").and_then(Value::as_bool).unwrap_or(false) {
                match args.get("slippageTolerance") {
                    Some(Value::Number(n)) => Some(n.as_f64().ok_or("bad number")?),
                    _ => None,
                }
            } else {
                None
            };
            let opts = TradeOptions {
                slippage_tolerance: slip,
                ..TradeOptions::default()
            };
            match keep_bps(&opts) {
                Ok(v) => Ok(json!({"bps": v.to_dec_string()})),
                Err(e) => Ok(json!({"error": e})),
            }
        }
        "traders.pcs_build_sell_path" => {
            let token = args.get("token").and_then(Value::as_str).ok_or("token")?;
            let quote = args.get("quoteToken").and_then(Value::as_str);
            let path = PancakeSwapV2Trader::build_sell_path(token, quote);
            Ok(json!({"path": path}))
        }
        "traders.pcs_amount_out" => {
            let amount_in = u256_of(args.get("amountIn").ok_or("amountIn")?)?;
            let r_in = u256_of(args.get("reserveIn").ok_or("reserveIn")?)?;
            let r_out = u256_of(args.get("reserveOut").ok_or("reserveOut")?)?;
            match PancakeSwapV2Trader::calculate_amount_out(&amount_in, &r_in, &r_out) {
                Some(v) => Ok(json!({"out": v.to_dec_string()})),
                None => Ok(json!({"error": "out-of-range"})),
            }
        }
        "traders.pcs_amount_in" => {
            let amount_out = u256_of(args.get("amountOut").ok_or("amountOut")?)?;
            let r_in = u256_of(args.get("reserveIn").ok_or("reserveIn")?)?;
            let r_out = u256_of(args.get("reserveOut").ok_or("reserveOut")?)?;
            match PancakeSwapV2Trader::calculate_amount_in(&amount_out, &r_in, &r_out) {
                Some(v) => Ok(json!({"out": v.to_dec_string()})),
                None => Ok(json!({"error": "Division by zero"})),
            }
        }
        "traders.abi_selectors" => {
            Ok(json!({"selectors": {
                "buyTokenAMAP": format!("0x{}", hex_encode_lower(&abi::selector_buy_token_amap())),
                "buyToken": format!("0x{}", hex_encode_lower(&abi::selector_buy_token())),
                "sellToken4": format!("0x{}", hex_encode_lower(&abi::selector_sell_token_4())),
                "sellToken7": format!("0x{}", hex_encode_lower(&abi::selector_sell_token_7())),
                "approve": format!("0x{}", hex_encode_lower(&abi::selector_approve())),
                "balanceOf": format!("0x{}", hex_encode_lower(&abi::selector_balance_of())),
                "allowance": format!("0x{}", hex_encode_lower(&abi::selector_allowance())),
                "decimals": format!("0x{}", hex_encode_lower(&abi::selector_decimals())),
                "quoteExactInput": format!("0x{}", hex_encode_lower(&abi::selector_quote_exact_input())),
                "swapExactInput": format!("0x{}", hex_encode_lower(&abi::selector_swap_exact_input())),
                "getTokenV8Safe": format!("0x{}", hex_encode_lower(&abi::selector_get_token_v8_safe())),
                "getAmountsOut": format!("0x{}", hex_encode_lower(&abi::selector_get_amounts_out())),
            }}))
        }
        "traders.abi_encode_buy_token_amap" => {
            let token = args.get("token").and_then(Value::as_str).ok_or("token")?;
            let funds = u256_of(args.get("funds").ok_or("funds")?)?;
            let min = u256_of(args.get("minAmount").ok_or("minAmount")?)?;
            abi::encode_buy_token_amap(token, &funds, &min)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_buy_token" => {
            let token = args.get("token").and_then(Value::as_str).ok_or("token")?;
            let amount = u256_of(args.get("amount").ok_or("amount")?)?;
            let max = u256_of(args.get("maxFunds").ok_or("maxFunds")?)?;
            abi::encode_buy_token(token, &amount, &max)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_sell_token_4" => {
            let origin = u256_of(args.get("origin").ok_or("origin")?)?;
            let token = args.get("token").and_then(Value::as_str).ok_or("token")?;
            let amount = u256_of(args.get("amount").ok_or("amount")?)?;
            let min = u256_of(args.get("minFunds").ok_or("minFunds")?)?;
            abi::encode_sell_token_4(&origin, token, &amount, &min)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_sell_token_7" => {
            let origin = u256_of(args.get("origin").ok_or("origin")?)?;
            let token = args.get("token").and_then(Value::as_str).ok_or("token")?;
            let from = args.get("from").and_then(Value::as_str).ok_or("from")?;
            let amount = u256_of(args.get("amount").ok_or("amount")?)?;
            let min = u256_of(args.get("minFunds").ok_or("minFunds")?)?;
            let fee_rate = u256_of(args.get("feeRate").ok_or("feeRate")?)?;
            let recip = args.get("feeRecipient").and_then(Value::as_str).ok_or("feeRecipient")?;
            abi::encode_sell_token_7(&origin, token, from, &amount, &min, &fee_rate, recip)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_approve" => {
            let spender = args.get("spender").and_then(Value::as_str).ok_or("spender")?;
            let amount = u256_of(args.get("amount").ok_or("amount")?)?;
            abi::encode_approve(spender, &amount)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_get_amounts_out" => {
            let amount_in = u256_of(args.get("amountIn").ok_or("amountIn")?)?;
            let path: Vec<String> = args
                .get("path")
                .and_then(Value::as_array)
                .ok_or("path")?
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect();
            abi::encode_get_amounts_out(&amount_in, &path)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_get_token_v8_safe" => {
            let token = args.get("token").and_then(Value::as_str).ok_or("token")?;
            abi::encode_get_token_v8_safe(token)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_quote_exact_input" => {
            let input_token = args.get("inputToken").and_then(Value::as_str).ok_or("inputToken")?;
            let output_token = args.get("outputToken").and_then(Value::as_str).ok_or("outputToken")?;
            let amount = u256_of(args.get("inputAmount").ok_or("inputAmount")?)?;
            abi::encode_quote_exact_input(input_token, output_token, &amount)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "traders.abi_encode_swap_exact_input" => {
            let input_token = args.get("inputToken").and_then(Value::as_str).ok_or("inputToken")?;
            let output_token = args.get("outputToken").and_then(Value::as_str).ok_or("outputToken")?;
            let amount = u256_of(args.get("inputAmount").ok_or("inputAmount")?)?;
            let min_out = u256_of(args.get("minOutputAmount").ok_or("minOutputAmount")?)?;
            let permit = hex_decode(args.get("permitDataHex").and_then(Value::as_str).unwrap_or("0x"))?;
            abi::encode_swap_exact_input(input_token, output_token, &amount, &min_out, &permit)
                .map(|b| json!({"data": hex_encode_0x(&b)}))
                .or_else(|e| Ok(json!({"error": e})))
        }
        "core.decimal_mul_to_number" => {
            let a = dec_of(args.get("a").ok_or("a")?)?;
            let b = dec_of(args.get("b").ok_or("b")?)?;
            Ok(json!({"value": a.times(&b).to_number()}))
        }
        "core.decimal_to_string" => {
            let a = dec_of(args.get("a").ok_or("a")?)?;
            Ok(json!({"value": a.to_string()}))
        }
        "core.decimal_to_fixed" => {
            let a = dec_of(args.get("a").ok_or("a")?)?;
            let dp = args.get("dp").and_then(Value::as_i64).unwrap_or(0) as i32;
            Ok(json!({"value": a.to_fixed(dp)}))
        }
        "core.decimal_div_to_number" => {
            let a = dec_of(args.get("a").ok_or("a")?)?;
            let b = dec_of(args.get("b").ok_or("b")?)?;
            Ok(json!({"value": a.div(&b).to_number()}))
        }
        "core.decimal_expected_out_raw" => {
            let ex = dec_of(args.get("expectedOut").ok_or("expectedOut")?)?;
            let one_e18 = Decimal::from_f64_with(DECIMAL20, 1e18);
            let fixed = ex.times(&one_e18).to_fixed(0);
            let raw = U256::from_dec_str(&fixed).map_err(|e| e)?;
            Ok(json!({"raw": raw.to_dec_string()}))
        }
        "engine.trend_factors" => {
            let factors = args.get("factors").ok_or("factors")?;
            Ok(build_factor_values_for_time_series(&jsv(factors.clone())))
        }
        "support.observation.evaluate_core" => {
            let factors = args.get("factors").cloned().unwrap_or_else(|| json!({}));
            let st = args.get("state").cloned().unwrap_or_else(|| json!({}));
            let cfgv = args.get("cfg").cloned().unwrap_or_else(|| json!({}));
            let state = ObservationState {
                count: st.get("count").and_then(Value::as_i64).unwrap_or(0),
                last_at: st.get("lastAt").and_then(Value::as_f64).unwrap_or(0.0),
            };
            let cfg = ObservationConfig {
                max_per_token: cfgv.get("maxPerToken").and_then(Value::as_i64).unwrap_or(3),
                interval_ms: cfgv.get("intervalMs").and_then(Value::as_i64).unwrap_or(60000),
                market_cap_threshold: cfgv.get("marketCapThreshold").and_then(Value::as_i64).unwrap_or(16),
            };
            let now_ms = args.get("nowMs").and_then(Value::as_f64).unwrap_or(0.0);
            let already = args.get("alreadyBought").and_then(Value::as_bool).unwrap_or(false);
            match evaluate_core(&factors, &state, &cfg, now_ms, already) {
                ObservationVerdict::Skip { reason } => Ok(json!({"shouldRecord": false, "reason": reason})),
                ObservationVerdict::Record { trigger, rating, market_cap, index } => {
                    let mut o = Map::new();
                    o.insert("shouldRecord".into(), Value::Bool(true));
                    o.insert("trigger".into(), Value::String(trigger.into()));
                    o.insert("rating".into(), match rating { Some(r) => json!(r), None => Value::Null });
                    if let Some(mc) = market_cap {
                        o.insert("marketCap".into(), json!(mc));
                    }
                    o.insert("index".into(), json!(index));
                    Ok(Value::Object(o))
                }
            }
        }
        "support.crypto.encrypt_salt_iv" => {
            let key = args.get("key").and_then(Value::as_str).ok_or("key")?;
            let text = args.get("text").and_then(Value::as_str).ok_or("text")?;
            let salt = hex_decode(args.get("saltHex").and_then(Value::as_str).ok_or("saltHex")?)?;
            let iv = hex_decode(args.get("ivHex").and_then(Value::as_str).ok_or("ivHex")?)?;
            let cu = CryptoUtils::with_key_only(key);
            match cu.encrypt_with_salt_iv(text, &salt, &iv) {
                Ok(v) => Ok(json!({"value": v})),
                Err(e) => Ok(json!({"error": e})),
            }
        }
        "support.crypto.decrypt" => {
            let text = args.get("text").and_then(Value::as_str).unwrap_or("");
            let cu = match args.get("key").and_then(Value::as_str) {
                Some(k) => CryptoUtils::with_key_only(k),
                None => CryptoUtils::without_key(None),
            };
            match cu.decrypt(text) {
                Ok(v) => Ok(json!({"ok": true, "value": v})),
                Err(e) => Ok(json!({"ok": false, "error": e})),
            }
        }
        "support.crypto.is_evm_private_key" => {
            let v = args.get("value").and_then(Value::as_str);
            Ok(json!({"result": richer_engine::support::crypto::is_evm_plain_private_key(v)}))
        }
        "support.telegram.scenario" => Ok(telegram_scenario(args)),
        "support.telegram.utils" => Ok(telegram_utils(args)),
        "support.event.scenario" => Ok(event_scenario(args)),
        "traders.nonce_error_classify" => Ok(nonce_error_classify(args)),
        "traders.nonce_error_raw_tx" => Ok(nonce_error_raw_tx(args)),
        "traders.flap_native_quote_error" => {
            let err = args.get("error").cloned().unwrap_or(Value::Null);
            let mut rpc = RpcError::new("");
            match &err {
                Value::String(s) => rpc.data = Some(s.clone()),
                Value::Object(_) => {
                    if let Some(s) = err.get("data").and_then(Value::as_str) {
                        rpc.data = Some(s.to_string());
                    }
                    if let Some(s) = err
                        .get("error")
                        .and_then(|e| e.get("data"))
                        .and_then(Value::as_str)
                    {
                        rpc.inner_error_data = Some(s.to_string());
                    }
                    if let Some(s) = err
                        .get("info")
                        .and_then(|e| e.get("error"))
                        .and_then(|e| e.get("data"))
                        .and_then(Value::as_str)
                    {
                        rpc.info_error_data = Some(s.to_string());
                    }
                    match err.get("revert") {
                        Some(Value::String(s)) => rpc.revert_data = Some(s.clone()),
                        Some(Value::Object(_)) => {
                            if let Some(s) = err
                                .get("revert")
                                .and_then(|e| e.get("data"))
                                .and_then(Value::as_str)
                            {
                                rpc.revert_data = Some(s.to_string());
                            }
                        }
                        _ => {}
                    }
                    if let Some(s) = err.get("message").and_then(Value::as_str) {
                        rpc.message = s.to_string();
                    }
                }
                _ => {}
            }
            Ok(json!({"hit": rpc.is_native_to_quote_swap_not_supported()}))
        }
        "support.live_sell_execution.scenario" => live_sell_execution_scenario(args),
        "support.live_buy_execution.scenario" => live_buy_execution_scenario(args),
        "support.default_projection.scenario" => default_projection_scenario(args),
        "support.live_wallet_matrix.scenario" => live_wallet_matrix_scenario(args),
        "support.manual_routes.scenario" => manual_route_scenario(args),
        "support.executors.routes.scenario" => executor_route_scenario(args),
        other => Err(format!("unsupported module target: {other}")),
    }
}

fn dispatch_pure_op(op_val: &Value, outputs: &mut BTreeMap<String, Value>) -> Result<(), String> {
    let op = op_val.get("op").and_then(Value::as_str).unwrap_or("");
    match op {
        "module_call" => {
            let id = op_val.get("id").and_then(Value::as_str).ok_or("module_call.id required")?;
            let target = op_val.get("target").and_then(Value::as_str).ok_or("module_call.target required")?;
            let args = op_val.get("args").cloned().unwrap_or_else(|| json!({}));
            let out = dispatch_module_call(target, &args)?;
            outputs.insert(id.to_string(), out);
        }
        "classify_point_type" => {
            let id = op_val.get("id").and_then(Value::as_str).unwrap_or("pt");
            let factors = op_val.get("factors").cloned().unwrap_or_else(|| json!({}));
            let active = ordered_map_from_json(op_val.get("active_by_id"))?;
            let fr = FactorResults::from_fixture_json(&factors)?;
            let out = classify_point_type(&fr, active.as_ref())
                .map(|info| jsval_to_fixture_json(&info.to_js_val()))
                .unwrap_or(Value::Null);
            outputs.insert(id.to_string(), out);
        }
        "classify_sell_point_type" => {
            let id = op_val.get("id").and_then(Value::as_str).unwrap_or("spt");
            let factors = op_val.get("factors").cloned().unwrap_or_else(|| json!({}));
            let active = ordered_map_from_json(op_val.get("active_by_id"))?;
            let policy = ordered_map_from_json(op_val.get("policy_by_id"))?;
            let fr = FactorResults::from_fixture_json(&factors)?;
            let out = classify_sell_point_type(&fr, active.as_ref(), policy.as_ref())
                .map(|info| jsval_to_fixture_json(&info.to_js_val()))
                .unwrap_or(Value::Null);
            outputs.insert(id.to_string(), out);
        }
        "arm_evaluate" => {
            let id = op_val.get("id").and_then(Value::as_str).unwrap_or("arm");
            let snapshot = op_val.get("snapshot").cloned().unwrap_or_else(|| json!({}));
            let opts = op_val.get("opts").cloned().unwrap_or_else(|| json!({}));
            let res = richer_analysis::factor_checks::eval::evaluate_factor_pre_buy(
                &jsv(snapshot),
                &jsv(opts),
            )
            .map_err(|e| format!("evaluate_factor_pre_buy threw: {}", e.message))?;
            let r = jsval_to_fixture_json(&res);
            let mut gate_ids: Vec<String> = Vec::new();
            if let Some(gates) = r.get("gates").and_then(Value::as_array) {
                for g in gates {
                    if let Some(gid) = g.get("id").and_then(Value::as_str) {
                        if !gate_ids.iter().any(|x| x == gid) {
                            gate_ids.push(gid.to_string());
                        }
                    }
                }
            }
            let reason = match r.get("reason") {
                Some(Value::String(s)) => json!(s),
                _ => Value::Null,
            };
            let out = json!({
                "pass": r.get("pass").and_then(Value::as_bool).unwrap_or(false),
                "reason": reason,
                "arms": r.get("arms").cloned().unwrap_or_else(|| json!([])),
                "rawHits": r.get("rawHits").cloned().unwrap_or_else(|| json!([])),
                "gateIds": gate_ids,
            });
            outputs.insert(id.to_string(), out);
        }
        other => return Err(format!("unsupported pure op: {other}")),
    }
    Ok(())
}

fn jsval_to_fixture_json(v: &richer_strategy::JsVal) -> Value {
    richer_engine::r#abstract::lifecycle::jsval_to_json(v)
}

fn is_pure_kind(kind: &str) -> bool {
    matches!(
        kind,
        "module_contract" | "point_type_classify" | "sell_point_type_classify" | "arm_evaluate"
    )
}

fn seed_holding_exact(w: &mut World, addr: &str, symbol: &str, qty: &Decimal, price: f64) {
    w.seed_token(addr, symbol, "bought", Some(price), Some(w.clock.now()));
    if let Some(pf) = w
        .engine
        .portfolio_manager
        .portfolios
        .get_mut(&w.engine.portfolio_id)
    {
        let price_dec = Decimal::from_f64_with(DECIMAL20, price);
        let dec = qty.clone();
        let cost = dec.times(&price_dec);
        pf.cash_balance = pf.cash_balance.minus(&cost);
        pf.positions.insert(
            addr.to_lowercase(),
            richer_engine::ledger::Position {
                token_address: addr.to_lowercase(),
                token_symbol: symbol.to_string(),
                blockchain: "bsc".into(),
                amount: dec.clone(),
                average_price: price_dec.clone(),
                current_price: price_dec.clone(),
                value: cost,
                win_rate: 0.0,
                trades: 1.0,
                last_updated_ms: w.clock.now(),
                total_cost: None,
                total_buy_amount: Some(dec),
                total_buy_value: None,
                initial_amount: Some(Decimal::from_i64_with(DECIMAL20, 0)),
                initial_value: Some(Decimal::from_i64_with(DECIMAL20, 0)),
                pnl: Value::Null,
            },
        );
    }
    w.fa.snapshot(
        addr,
        richer_engine::r#abstract::lifecycle::FaTokenSnapshot {
            last_tick_at: Some(w.clock.now()),
            last_substantial_tick_at: Some(w.clock.now()),
            graduated: false,
            last_funds_bnb: 0.0,
            current_price_bnb: 0.001,
            platform: Some("fourmeme".into()),
            symbol: Some(symbol.into()),
            total_supply: 1e9,
            creator_address: Some("0xcreator".into()),
            quote_token: None,
            tick_count: 1,
        },
    );
}

fn inspect_manual_json(w: &World) -> Value {
    let mut rows = w.manual.all_requests();
    rows.sort_by(|a, b| {
        let ia = a.get("id").and_then(Value::as_str).unwrap_or("");
        let ib = b.get("id").and_then(Value::as_str).unwrap_or("");
        ia.cmp(ib)
    });
    let out: Vec<Value> = rows
        .iter()
        .map(|r| {
            json!({
                "id": r.get("id").cloned().unwrap_or(Value::Null),
                "status": r.get("status").cloned().unwrap_or(Value::Null),
                "error": match r.get("error") {
                    Some(Value::String(s)) => json!(s),
                    Some(Value::Null) | None => json!(null),
                    Some(other) => json!(other.to_string()),
                },
                "executed_at": match r.get("executed_at") {
                    Some(Value::String(s)) => json!(s),
                    Some(Value::Null) | None => json!(null),
                    Some(other) => json!(other.to_string()),
                },
            })
        })
        .collect();
    Value::Array(out)
}


fn norm_trade_row(row: &Value) -> Value {
    json!({
        "trade_direction": row.get("trade_direction").cloned().unwrap_or(Value::Null),
        "input_amount": row.get("input_amount").cloned().unwrap_or(Value::Null),
        "output_amount": row.get("output_amount").cloned().unwrap_or(Value::Null),
        "unit_price": row.get("unit_price").cloned().unwrap_or(Value::Null),
        "success": row.get("success").cloned().unwrap_or(Value::Null),
        "is_virtual_trade": row.get("is_virtual_trade").cloned().unwrap_or(Value::Null),
    })
}

fn virtual_observation(w: &World, addr: &str, success: bool) -> Value {
    let trade = w.trades.0.borrow().inserted.last().map(norm_trade_row);
    let cash = w
        .engine
        .portfolio_manager
        .get_portfolio(&w.engine.portfolio_id)
        .map(|p| p.cash_balance.to_string())
        .unwrap_or_default();
    let pos = w.engine.get_holding(addr).map(|h| h.amount.to_string());
    let cards = w.engine.token_cards.get(addr).copied();
    let ledger = w.engine.round_ledger.get(addr).map(|l| {
        json!({
            "buyUsd": l.buy_usd,
            "sellUsdGross": l.sell_usd_gross,
            "legCount": l.leg_count,
        })
    });
    json!({
        "success": success,
        "trade": trade,
        "cash": cash,
        "positionAmount": pos,
        "cards": cards,
        "roundLedger": ledger,
    })
}


fn recovery_json(w: &World) -> Value {
    let pf = w.engine.portfolio_manager.get_portfolio(&w.engine.portfolio_id);
    let mut positions = BTreeMap::new();
    if let Some(p) = pf {
        for (addr, pos) in &p.positions {
            positions.insert(addr.clone(), pos.amount.to_string());
        }
    }
    let mut token_cards = BTreeMap::new();
    for (addr, n) in &w.engine.token_cards {
        token_cards.insert(addr.clone(), json!(n));
    }
    let mut token_pool_status = BTreeMap::new();
    for addr in positions.keys() {
        if let Some(t) = w.engine.get_token(addr) {
            token_pool_status.insert(addr.clone(), json!(t.status));
        }
    }
    let errors = w
        .logger
        .0
        .entries()
        .into_iter()
        .filter(|(lvl, _, m)| *lvl == LogLevel::Error && m.contains("持仓重放单票失败已跳过"))
        .count();
    let mut registered: Vec<Value> = w
        .fa
        .borrow()
        .registered
        .iter()
        .map(|(token, _)| json!(token))
        .collect();
    registered.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    json!({
        "positions": positions,
        "cash": pf.map(|p| p.cash_balance.to_string()),
        "tokenCards": token_cards,
        "tokenPoolStatus": token_pool_status,
        "errorLogCount": errors,
        "registeredTokens": registered,
    })
}
fn run_fixture(case: &Value) -> Result<RunResult, String> {
    if case.get("schema").and_then(|v| v.as_str()) != Some("m5-engine-case/v1") {
        return Err("schema must be m5-engine-case/v1".to_string());
    }
    let input = case.get("input").ok_or("missing input")?;
    let kind = case.get("kind").and_then(Value::as_str).unwrap_or("").to_string();
    let script = case
        .get("script")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if is_pure_kind(&kind) {
        let mut outputs = BTreeMap::new();
        for op_val in &script {
            dispatch_pure_op(op_val, &mut outputs)
                .map_err(|e| format!("pure op failed: {e}"))?;
        }
        return Ok(RunResult {
            init_error: None,
            ops_error: None,
            world: None,
            outputs,
            kind,
        });
    }
    check_unmodeled_inputs(input)?;
    let eng = input.get("engine").ok_or("missing input.engine")?;
    let class = eng.get("class").and_then(|v| v.as_str()).unwrap_or("");
    if class != "fourmeme" && class != "flap" {
        return Err(format!("unsupported engine class: {class}"));
    }
    let trading_mode = eng.get("trading_mode").and_then(|v| v.as_str()).unwrap_or("virtual");
    let mode = match trading_mode {
        "virtual" => EngineMode::Virtual,
        "live" => EngineMode::Live,
        other => return Err(format!("unsupported trading_mode: {other}")),
    };
    let experiment = eng.get("experiment").ok_or("missing input.engine.experiment")?;
    let exp_id = experiment.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if exp_id != "exp-1" {
        return Err(format!("unsupported experiment id (harness World assumes exp-1): {exp_id}"));
    }
    let config = experiment.get("config").cloned().unwrap_or_else(|| json!({}));
    let strategy_id = config.get("strategyId").and_then(|v| v.as_str()).unwrap_or("");
    let pack = input
        .get("db")
        .and_then(|d| d.get("strategy_library"))
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(strategy_id))
                .or_else(|| arr.first())
        })
        .cloned()
        .ok_or_else(|| "missing strategy pack in input.db.strategy_library".to_string())?;
    let base_config = eng.get("base_config").cloned().unwrap_or_else(|| json!({}));
    let start_ms = input
        .get("clock")
        .and_then(|c| c.get("start_ms"))
        .and_then(|v| v.as_f64())
        .unwrap_or(1_700_000_000_000.0);

    let mut world: Option<World> = None;
    let mut init_error: Option<String> = None;
    let mut ops_error: Option<String> = None;
    let mut outputs: BTreeMap<String, Value> = BTreeMap::new();
    for op_val in script {
        let op = op_val.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "initialize" => {
                let mut w = World::new(WorldOpts {
                    mode,
                    start_ms,
                    ..WorldOpts::default()
                });
                w.inject_live_wallet = true;
                w.engine.ports.base_root = base_config.clone();
                if let Some(ib) = eng
                    .get("engine_config")
                    .and_then(|c| c.get("initialBalance"))
                    .and_then(|v| v.as_f64())
                {
                    w.engine.initial_balance = Some(ib);
                }
                if let Some(db) = input.get("db") {
                    if let Some(trades) = db.get("trades").and_then(Value::as_array) {
                        w.trades.0.borrow_mut().rows = trades.clone();
                    }
                    if let Some(reqs) = db.get("manual_trade_requests").and_then(Value::as_array) {
                        for r in reqs {
                            w.manual.push_request(r.clone());
                        }
                    }
                }
                match w.init(pack.clone(), config.clone()) {
                    Ok(()) => world = Some(w),
                    Err(e) => {
                        init_error = Some(e);
                        break;
                    }
                }
            }
            "start" => match world.as_mut() {
                Some(w) => {
                    if let Err(e) = w.engine.start() {
                        ops_error = Some(format!("start: {}", e.message()));
                        break;
                    }
                }
                None => return Err("start before initialize".to_string()),
            },
            "stop" => match world.as_mut() {
                Some(w) => w.engine.stop(),
                None => return Err("stop before initialize".to_string()),
            },
            "emit_factors_updated" => {
                let w = world.as_mut().ok_or("emit_factors_updated before initialize")?;
                let token = op_val
                    .get("token")
                    .and_then(|v| v.as_str())
                    .ok_or("emit_factors_updated.token required")?;
                let factors_key = op_val
                    .get("factors_key")
                    .and_then(|v| v.as_str())
                    .unwrap_or(token);
                let entry = input
                    .get("fa")
                    .and_then(|f| f.get("build_factor_results"))
                    .and_then(|m| m.get(factors_key))
                    .ok_or_else(|| format!("fa.build_factor_results missing key {factors_key}"))?;
                let factors = entry.get("factors").cloned().unwrap_or_else(|| entry.clone());
                let tick = op_val.get("tick").cloned();
                let factors_js = jsv(factors);
                w.engine
                    .on_factors_updated(token, &factors_js, tick.as_ref());
            }
            "advance_timers_ms" => {
                let w = world.as_mut().ok_or("advance_timers_ms before initialize")?;
                let ms = op_val.get("ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                w.advance_and_fire(ms);
            }
            "inspect_default_projection" => {
                let w = world.as_ref().ok_or("inspect_default_projection before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("proj");
                outputs.insert(
                    id.to_string(),
                    json!({
                        "observationService": w.engine.observation_service.is_some(),
                        "liveTraders": w.engine.live_traders.len(),
                    }),
                );
            }
            "seed_holding" => {
                let w = world.as_mut().ok_or("seed_holding before initialize")?;
                let token = op_val.get("token").and_then(Value::as_str).ok_or("seed_holding.token")?;
                let symbol = op_val.get("symbol").and_then(Value::as_str).unwrap_or("SYM");
                let qty = dec_of(op_val.get("qty").ok_or("seed_holding.qty")?)?;
                let price = op_val.get("price").and_then(Value::as_f64).unwrap_or(1.0);
                seed_holding_exact(w, token, symbol, &qty, price);
            }
            "live_record_trade" => {
                let w = world.as_mut().ok_or("live_record_trade before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("lr");
                let dir = op_val.get("direction").and_then(Value::as_str).ok_or("live_record_trade.direction")?;
                let token = op_val.get("token").and_then(Value::as_str).ok_or("live_record_trade.token")?;
                let amount = dec_of(op_val.get("amount").ok_or("live_record_trade.amount")?)?;
                let price = op_val.get("priceUsd").and_then(Value::as_f64).unwrap_or(0.0);
                let booked = w.engine.live_record_trade_engine(dir, token, &amount, price);
                let pos = w.engine.get_holding(token).map(|h| h.amount.to_string());
                let entries = w.logger.0.entries();
                let clamp = entries.iter().any(|(_, _, m)| m.contains("钳到账面持有量"));
                let insufficient = entries
                    .iter()
                    .any(|(lvl, _, m)| *lvl == LogLevel::Error && m.contains("Insufficient token balance"));
                outputs.insert(
                    id.to_string(),
                    json!({
                        "booked": booked.is_some(),
                        "positionAmount": pos,
                        "warnHasClamp": clamp,
                        "errorHasInsufficient": insufficient,
                    }),
                );
            }
            "consume_manual_trades" => {
                let w = world.as_mut().ok_or("consume_manual_trades before initialize")?;
                if let Err(e) = w.engine.consume_manual_trades() {
                    ops_error = Some(format!("consume_manual_trades: {e}"));
                    break;
                }
            }
            "inspect_manual_requests" => {
                let w = world.as_ref().ok_or("inspect_manual_requests before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("manual");
                outputs.insert(id.to_string(), inspect_manual_json(w));
            }
            "module_call" | "classify_point_type" | "classify_sell_point_type" | "arm_evaluate" => {
                dispatch_pure_op(&op_val, &mut outputs)?;
            }
            "inspect_recovery" => {
                let w = world.as_ref().ok_or("inspect_recovery before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("rec");
                outputs.insert(id.to_string(), recovery_json(w));
            }
            "chain_set_erc20" => {
                let w = world.as_mut().ok_or("chain_set_erc20 before initialize")?;
                let token = op_val.get("token").and_then(Value::as_str).ok_or("chain_set_erc20.token")?;
                if let Some(err) = op_val.get("error").and_then(Value::as_str) {
                    w.chain_rpc.set_erc20(token, Err(err.to_string()));
                } else if let Some(v) = op_val.get("value").and_then(Value::as_f64) {
                    w.chain_rpc.set_erc20(token, Ok(Some(v)));
                } else {
                    w.chain_rpc.set_erc20(token, Ok(None));
                }
            }
            "live_push_sell_ok" => {
                let w = world.as_ref().ok_or("live_push_sell_ok before initialize")?;
                let kind = op_val.get("kind").and_then(Value::as_str).unwrap_or("fourmeme");
                let received = op_val.get("actual_received").and_then(Value::as_str).unwrap_or("0");
                let tx = op_val.get("tx").and_then(Value::as_str).unwrap_or("0xtx");
                w.live_push_sell_ok(kind, received, tx);
            }
            "execute_live_sell" => {
                let w = world.as_mut().ok_or("execute_live_sell before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("sell");
                let token = op_val.get("token").and_then(Value::as_str).ok_or("execute_live_sell.token")?;
                let symbol = op_val.get("symbol").and_then(Value::as_str).unwrap_or("SYM");
                let price = op_val.get("price").and_then(Value::as_f64).unwrap_or(0.0);
                let pct = op_val.get("sellPercentage").and_then(Value::as_f64).unwrap_or(1.0);
                let sig_id = op_val.get("sigId").and_then(Value::as_str).unwrap_or("sig-1");
                let sig = EngineSignal::new_sell(
                    symbol,
                    token,
                    "bsc",
                    price,
                    "sell",
                    Some("sell_0_1"),
                    Some("sell"),
                    None,
                    None,
                    None,
                    pct,
                    None,
                    Map::new(),
                    json!({}),
                    w.clock.now(),
                );
                let alerts_before = w.alerts.borrow().len();
                let out = w
                    .engine
                    .execute_sell(&sig, Some(sig_id), &json!({}), None)
                    .map_err(|e| format!("execute_live_sell: {e}"))?;
                let alerts_after = w.alerts.borrow().len();
                let sells = w.live.lock().unwrap().sell_calls("fourmeme").len();
                let trade_row = w.trades.0.borrow().inserted.last().cloned().map(|row| {
                    let meta = row.get("metadata").cloned().unwrap_or_else(|| json!({}));
                    let dust = meta.get("dustClose").and_then(Value::as_bool).unwrap_or(false);
                    let exp_native = match meta.get("expectedNativeOut") {
                        Some(Value::String(s)) => json!(s),
                        Some(Value::Number(n)) => json!(richer_core::js::js_number_to_string(n.as_f64().unwrap_or(0.0))),
                        _ => Value::Null,
                    };
                    json!({
                        "trade_direction": row.get("trade_direction").cloned().unwrap_or(Value::Null),
                        "input_amount": row.get("input_amount").cloned().unwrap_or(Value::Null),
                        "output_amount": row.get("output_amount").cloned().unwrap_or(Value::Null),
                        "unit_price": row.get("unit_price").cloned().unwrap_or(Value::Null),
                        "success": row.get("success").cloned().unwrap_or(Value::Null),
                        "is_virtual_trade": row.get("is_virtual_trade").cloned().unwrap_or(Value::Null),
                        "metadataDustClose": dust,
                        "metadataExpectedNativeOut": exp_native,
                    })
                });
                let pos = w.engine.get_holding(token).map(|h| h.amount.to_string());
                outputs.insert(id.to_string(), json!({
                    "success": out.success,
                    "dustClose": out.dust_close,
                    "qtySold": out.qty_sold,
                    "bnbReceived": out.bnb_received,
                    "positionAmount": pos,
                    "sellCalls": sells,
                    "alertCount": alerts_after - alerts_before,
                    "tradeRow": trade_row,
                }));
            }
            "seed_token" => {
                let w = world.as_mut().ok_or("seed_token before initialize")?;
                let token = op_val.get("token").and_then(Value::as_str).ok_or("seed_token.token")?;
                let symbol = op_val.get("symbol").and_then(Value::as_str).unwrap_or("SYM");
                let price = op_val.get("price").and_then(Value::as_f64).unwrap_or(1.0);
                let now = w.clock.now();
                w.seed_token(token, symbol, "bought", Some(price), Some(now));
            }
            "virtual_buy" => {
                let w = world.as_mut().ok_or("virtual_buy before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("buy");
                let token = op_val.get("token").and_then(Value::as_str).ok_or("virtual_buy.token")?;
                let symbol = op_val.get("symbol").and_then(Value::as_str).unwrap_or("SYM");
                let price = op_val.get("price").and_then(Value::as_f64).unwrap_or(0.0);
                let cards = match op_val.get("cards") {
                    None | Some(Value::Null) => None,
                    Some(v) => Some(v.clone()),
                };
                let sig = EngineSignal::new_buy(
                    symbol,
                    token,
                    "bsc",
                    price,
                    "buy",
                    Some("buy_0_1"),
                    Some("buy"),
                    cards,
                    json!({}),
                    w.clock.now(),
                );
                let out = w
                    .engine
                    .execute_buy(&sig, Some("sig-buy"), &json!({}))
                    .map_err(|e| format!("virtual_buy: {e}"))?;
                outputs.insert(id.to_string(), virtual_observation(w, token, out.success));
            }
            "virtual_sell" => {
                let w = world.as_mut().ok_or("virtual_sell before initialize")?;
                let id = op_val.get("id").and_then(Value::as_str).unwrap_or("sell");
                let token = op_val.get("token").and_then(Value::as_str).ok_or("virtual_sell.token")?;
                let symbol = op_val.get("symbol").and_then(Value::as_str).unwrap_or("SYM");
                let price = op_val.get("price").and_then(Value::as_f64).unwrap_or(0.0);
                let pct = op_val.get("sellPercentage").and_then(Value::as_f64).unwrap_or(1.0);
                let sig = EngineSignal::new_sell(
                    symbol,
                    token,
                    "bsc",
                    price,
                    "sell",
                    Some("sell_0_1"),
                    Some("sell"),
                    None,
                    None,
                    None,
                    pct,
                    None,
                    Map::new(),
                    json!({}),
                    w.clock.now(),
                );
                let out = w
                    .engine
                    .execute_sell(&sig, Some("sig-sell"), &json!({}), None)
                    .map_err(|e| format!("virtual_sell: {e}"))?;
                outputs.insert(id.to_string(), virtual_observation(w, token, out.success));
            }
            other => {
                return Err(format!("unsupported op: {other}"));
            }
        }
    }
    Ok(RunResult {
        init_error,
        ops_error,
        world,
        outputs,
        kind,
    })
}

fn verify_expect(case: &Value, run: &RunResult) -> Result<(), String> {
    let expect = case.get("expect").ok_or("missing expect")?;
    let exit = expect.get("exit").and_then(|v| v.as_str()).unwrap_or("");
    match exit {
        "startup_fail_fast" => {
            let err = match &run.init_error {
                Some(e) => e,
                None => return Err("expected startup_fail_fast but initialize succeeded".to_string()),
            };
            if let Some(code) = expect.get("error_code").and_then(|v| v.as_str()) {
                if !err.contains(code) {
                    return Err(format!("error_code {code} not in error message: {err}"));
                }
            }
            if let Some(contains) = expect.get("error_contains").and_then(|v| v.as_array()) {
                let mut pos = 0usize;
                for item in contains {
                    let needle = item.as_str().ok_or("error_contains must be strings")?;
                    match err[pos..].find(needle) {
                        Some(idx) => pos += idx + needle.len(),
                        None => {
                            return Err(format!(
                                "error_contains missing/out-of-order: {needle}\nin: {err}"
                            ))
                        }
                    }
                }
            }
            if run.world.is_some() {
                return Err("startup_fail_fast must not produce an initialized engine".to_string());
            }
        }
        "ok" => {
            if let Some(e) = &run.init_error {
                return Err(format!("unexpected initialize error: {e}"));
            }
            if let Some(e) = &run.ops_error {
                return Err(format!("unexpected ops error: {e}"));
            }
            if !is_pure_kind(&run.kind) && run.world.is_none() {
                return Err("expected ok but no engine initialized".to_string());
            }
        }
        other => return Err(format!("unsupported expect.exit: {other}")),
    }
    if let Some(counts) = expect.get("call_counts").and_then(|v| v.as_object()) {
        let actual = supported_call_counts(run.world.as_ref());
        for (k, v) in counts {
            let want = v.as_i64().ok_or_else(|| format!("call_counts.{k} must be integer"))?;
            match actual.get(k) {
                Some(got) => {
                    if *got != want {
                        return Err(format!("call_counts.{k}: expected {want}, got {got}"));
                    }
                }
                None => {
                    let structural_zero = run.world.is_none()
                        && want == 0
                        && STRUCTURAL_ZERO_CALL_COUNTS.contains(&k.as_str());
                    if !structural_zero {
                        return Err(format!(
                            "unsupported call_counts key (not instrumented): {k}"
                        ));
                    }
                }
            }
        }
    }
    if let Some(outputs_exp) = expect.get("outputs").and_then(|v| v.as_object()) {
        for (k, want) in outputs_exp {
            let got = run
                .outputs
                .get(k)
                .ok_or_else(|| format!("expect.outputs.{k}: missing output"))?;
            let diffs = compare_json(want, got, &CompareOptions::default());
            if !diffs.is_empty() {
                return Err(format!(
                    "expect.outputs.{k} mismatch: {diffs:?} (js={want}, rust={got})"
                ));
            }
        }
    } else if expect.get("outputs").is_some() {
        return Err("expect.outputs must be an object".to_string());
    }
    if let Some(calls) = expect.get("calls") {
        if !is_empty_input(calls) {
            return Err("expect.calls assertions not implemented in this harness (fail-loud)".to_string());
        }
    }
    if let Some(state) = expect.get("state") {
        if !is_empty_input(state) {
            return Err("expect.state assertions not implemented in this harness (fail-loud)".to_string());
        }
    }
    if let Some(de) = expect.get("db_effects") {
        let non_empty = de.as_object().map(|m| {
            m.iter().any(|(_, v)| match v {
                Value::Array(a) => !a.is_empty(),
                Value::Object(o) => !o.is_empty(),
                Value::Null => false,
                _ => true,
            })
        }).unwrap_or(false);
        if non_empty {
            return Err("db_effects assertions not implemented in this harness".to_string());
        }
    }
    if let Some(obs) = expect.get("observation_exclude") {
        let arr = obs
            .as_array()
            .ok_or_else(|| "observation_exclude must be array".to_string())?;
        let mut seen = BTreeSet::new();
        for item in arr {
            let s = item
                .as_str()
                .ok_or_else(|| "observation_exclude entries must be strings".to_string())?;
            if s.is_empty() {
                return Err("observation_exclude entries must be non-empty".to_string());
            }
            if !seen.insert(s.to_string()) {
                return Err(format!("duplicate observation_exclude entry: {s}"));
            }
        }
    }
    Ok(())
}

// ───────────────────────────── tests ─────────────────────────────

#[test]
fn fixture_index_hashes_schema_and_coverage_are_consistent() {
    let entries = load_index().expect("index load");
    assert!(!entries.is_empty(), "engine fixture index must not be empty");
    let mut ids = BTreeSet::new();
    for entry in &entries {
        assert!(ids.insert(entry.id.clone()), "duplicate fixture id {}", entry.id);
        let case = load_case(entry).unwrap_or_else(|e| panic!("{}", e));
        assert_eq!(case["schema"], "m5-engine-case/v1");
        assert_eq!(case["id"], entry.id.as_str());
        assert_eq!(
            case.get("areas").cloned().unwrap_or_else(|| json!([])),
            json!(entry.areas)
        );
        assert_eq!(
            case.get("coverage").cloned().unwrap_or_else(|| json!({})),
            entry.coverage
        );
        assert_eq!(
            case.get("oracle").and_then(|v| v.as_str()).map(|s| s.to_string()),
            entry.oracle
        );
        assert!(entry.tags.iter().all(|t| !t.is_empty()));
    }

    // coverage.json: section maps item -> [fixtureId]
    let cov_path = engine_fixture_dir().join("coverage.json");
    let cov_text = fs::read_to_string(&cov_path).expect("coverage.json");
    let cov: Value = serde_json::from_str(&cov_text).expect("parse coverage.json");
    let obj = cov.as_object().expect("coverage object");
    for required in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
        assert!(obj.get(required).map(|v| v.is_object()).unwrap_or(false), "coverage.{required} must be object");
    }
    // build merged coverage from fixtures
    let mut expected: BTreeMap<String, BTreeMap<String, Vec<String>>> = BTreeMap::new();
    for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
        expected.insert(sec.to_string(), BTreeMap::new());
    }
    for entry in &entries {
        let case = load_case(entry).expect("case reload");
        let c = case.get("coverage").and_then(|v| v.as_object()).expect("coverage object");
        for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
            let arr = c.get(sec).and_then(|v| v.as_array()).expect("coverage array");
            let dst = expected.get_mut(sec).expect("section");
            for item in arr {
                let s = item.as_str().expect("coverage item string");
                dst.entry(s.to_string()).or_default().push(entry.id.clone());
            }
        }
    }
    for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
        let got: BTreeMap<String, Vec<String>> = serde_json::from_value(cov[sec].clone())
            .unwrap_or_else(|e| panic!("coverage.{sec} shape: {e}"));
        let exp = expected.get(sec).cloned().unwrap_or_default();
        assert_eq!(got, exp, "coverage.json.{sec} must equal merged fixture coverage");
    }

    // every covered item must exist in the matrix universe; un-covered items are
    // reported by the coverage gate separately (M5-T9 JS recording pending).
    let matrix_path = repo_root().join("docs/rust-migration/pointtype-arm-matrix.json");
    if matrix_path.exists() {
        let matrix: Value =
            serde_json::from_str(&fs::read_to_string(&matrix_path).expect("matrix")).expect("matrix json");
        let pts: BTreeSet<String> = matrix["pointTypes"]
            .as_array()
            .expect("pointTypes")
            .iter()
            .filter_map(|x| x["id"].as_str().map(|s| s.to_string()))
            .collect();
        let spts: BTreeSet<String> = matrix["sellPointTypes"]
            .as_array()
            .expect("sellPointTypes")
            .iter()
            .filter_map(|x| x["id"].as_str().map(|s| s.to_string()))
            .collect();
        let arms: BTreeSet<String> = matrix["gateArms"]["codes"]
            .as_array()
            .expect("gateArms.codes")
            .iter()
            .filter_map(|x| x.as_str().map(|s| s.to_string()))
            .collect();
        let keys: BTreeSet<String> = matrix["factorKeys"]["keys"]
            .as_array()
            .expect("factorKeys.keys")
            .iter()
            .filter_map(|x| x.as_str().map(|s| s.to_string()))
            .collect();
        for (sec, universe) in [
            ("pointTypes", &pts),
            ("sellPointTypes", &spts),
            ("gateArms", &arms),
            ("factorKeys", &keys),
        ] {
            for item in expected.get(sec).map(|m| m.keys().cloned().collect::<Vec<_>>()).unwrap_or_default() {
                assert!(universe.contains(&item), "coverage.{sec} unknown item {item}");
            }
        }
        assert_eq!(pts.len(), 29);
        assert_eq!(spts.len(), 7);
        assert_eq!(arms.len(), 119);
        assert_eq!(keys.len(), 490);
    }
}

#[test]
fn fixture_runner_replays_indexed_cases() {
    let args: Vec<String> = std::env::args().collect();
    let only_case = args
        .windows(2)
        .find(|w| w[0] == "--case")
        .map(|w| w[1].clone());
    let entries = load_index().expect("index load");
    let mut ran = 0usize;
    for entry in &entries {
        if let Some(only) = &only_case {
            if only != &entry.id {
                continue;
            }
        }
        let case = load_case(entry).unwrap_or_else(|e| panic!("{}", e));
        let run = run_fixture(&case).unwrap_or_else(|e| panic!("{}: harness error: {e}", entry.id));
        verify_expect(&case, &run).unwrap_or_else(|e| panic!("{}: {e}", entry.id));
        ran += 1;
    }
    if let Some(only) = only_case {
        assert!(ran == 1, "case {only} not found in index");
    } else {
        assert!(ran >= 2);
    }
}

#[test]
fn fixture_runner_refuses_unmodeled_inputs_and_unsupported_ops() {
    let mut case = json!({
        "schema": "m5-engine-case/v1",
        "id": "probe",
        "input": {
            "engine": {
                "class": "fourmeme",
                "trading_mode": "virtual",
                "experiment": {"id": "exp-1", "config": {"strategyId": "p"}}
            },
            "db": {"strategy_library": [{"id": "p", "definition": {"buyLegs": [{"condition": "tokenAgeSec >= 3"}], "sellLegs": [{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]}}], "wss_events": [{"x": 1}]}
        },
        "script": [{"op": "initialize"}],
        "expect": {"exit": "ok"}
    });
    let err = match run_fixture(&case) {
        Err(e) => e,
        Ok(_) => panic!("expected unsupported db seed error"),
    };
    assert!(err.contains("unsupported db seed: wss_events"), "{err}");
    case["input"]["db"]["wss_events"] = json!([]);
    case["script"] = json!([{"op": "initialize"}, {"op": "emit_external_price"}]);
    let err = match run_fixture(&case) {
        Err(e) => e,
        Ok(_) => panic!("expected unsupported op error"),
    };
    assert!(err.contains("unsupported op: emit_external_price"), "{err}");
}

#[test]
fn fixture_runner_fa_input_is_validated_and_replayable_with_emit_factors_updated() {
    // `input.fa` is modelled for `emit_factors_updated` (previously contradicted
    // the unmodeled-input gate and made replay impossible).
    let ok_input = json!({
        "fa": {"build_factor_results": {"fire-1": {"factors": {"tokenAgeSec": 10.0}}}}
    });
    check_unmodeled_inputs(&ok_input).unwrap();

    let bad_fa = json!({"fa": {"build_factor_results": []}});
    assert!(check_unmodeled_inputs(&bad_fa).unwrap_err().contains("build_factor_results"));
    let unknown_fa = json!({"fa": {"token_snapshots": [{"x": 1}]}});
    assert!(check_unmodeled_inputs(&unknown_fa)
        .unwrap_err()
        .contains("unsupported input section: fa.token_snapshots"));

    let case = json!({
        "schema": "m5-engine-case/v1",
        "id": "probe-fa",
        "input": {
            "engine": {
                "class": "fourmeme",
                "trading_mode": "virtual",
                "experiment": {
                    "id": "exp-1",
                    "config": {"strategyId": "pack-pure", "tradeAmount": 0.1}
                },
                "base_config": {}
            },
            "db": {
                "strategy_library": [{
                    "id": "pack-pure",
                    "name": "pure",
                    "version": 1,
                    "definition": {
                        "buyLegs": [{"condition": "tokenAgeSec >= 3"}],
                        "sellLegs": [{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]
                    }
                }]
            },
            "clock": {"start_ms": 1_700_000_000_000_i64},
            "fa": {
                "build_factor_results": {
                    "fire-1": {"factors": {
                        "tokenAgeSec": 10.0,
                        "currentPrice": 2.0,
                        "currentPriceBnb": 0.0033333333333333335
                    }}
                }
            }
        },
        "script": [
            {"op": "initialize"},
            {"op": "start"},
            {"op": "emit_factors_updated", "token": "0xaaa", "factors_key": "fire-1"},
            {"op": "stop"}
        ],
        "expect": {"exit": "ok"}
    });
    let run = run_fixture(&case).unwrap_or_else(|e| panic!("fa replay failed: {e}"));
    verify_expect(&case, &run).unwrap();
    assert!(run.world.is_some());
}

#[test]
fn fixture_runner_fails_loud_for_silent_unmodeled_sections() {
    let base = json!({});
    check_unmodeled_inputs(&base).unwrap();

    // clock.script is not executed → fail loud rather than silently ignore.
    let clock_script = json!({"clock": {"start_ms": 1, "script": [{"op": "now", "returns": 2}]}});
    assert!(check_unmodeled_inputs(&clock_script)
        .unwrap_err()
        .contains("clock.script"));
    // unknown top-level input section
    let typo = json!({"faa": {"x": 1}});
    assert!(check_unmodeled_inputs(&typo).unwrap_err().contains("unsupported input section: faa"));
    // explicit empty optional sections remain accepted
    check_unmodeled_inputs(&json!({
        "clock": {"start_ms": 1, "script": []},
        "gate_responses": {},
        "trader_script": []
    }))
    .unwrap();

    let failed_run = RunResult {
        init_error: Some("boom".into()),
        ops_error: None,
        world: None,
        outputs: BTreeMap::new(),
        kind: String::new(),
    };
    let calls_case = json!({"expect": {"exit": "startup_fail_fast", "calls": [{"target": "gate.prepare", "count": 1}]}});
    assert!(verify_expect(&calls_case, &failed_run)
        .unwrap_err()
        .contains("expect.calls"));
    let state_case = json!({"expect": {"exit": "startup_fail_fast", "state": {"status": "running"}}});
    assert!(verify_expect(&state_case, &failed_run)
        .unwrap_err()
        .contains("expect.state"));
    // empty calls/state accepted
    let empty_case = json!({"expect": {"exit": "startup_fail_fast", "calls": [], "state": {}}});
    verify_expect(&empty_case, &failed_run).unwrap();
    // structural-zero counts are only accepted for startup_fail_fast (world None)
    let zero_case = json!({"expect": {"exit": "startup_fail_fast", "call_counts": {"preBuyCheck": 0}}});
    verify_expect(&zero_case, &failed_run).unwrap();
    let nonzero_case = json!({"expect": {"exit": "startup_fail_fast", "call_counts": {"preBuyCheck": 1}}});
    assert!(verify_expect(&nonzero_case, &failed_run)
        .unwrap_err()
        .contains("unsupported call_counts key"));

    let ok_run = RunResult {
        init_error: None,
        ops_error: None,
        world: Some(World::virtual_default()),
        outputs: BTreeMap::new(),
        kind: String::new(),
    };
    let running_zero = json!({"expect": {"exit": "ok", "call_counts": {"preBuyCheck": 0}}});
    assert!(verify_expect(&running_zero, &ok_run)
        .unwrap_err()
        .contains("unsupported call_counts key (not instrumented): preBuyCheck"));
    let running_measured = json!({"expect": {"exit": "ok", "call_counts": {"trader.buyToken": 0, "gate.prepare": 0}}});
    verify_expect(&running_measured, &ok_run).unwrap();

    // observation_exclude must be an array of unique non-empty strings
    let bad_obs = json!({"expect": {"exit": "startup_fail_fast", "observation_exclude": [""]}});
    assert!(verify_expect(&bad_obs, &failed_run)
        .unwrap_err()
        .contains("non-empty"));
    let dup_obs = json!({"expect": {"exit": "startup_fail_fast", "observation_exclude": ["logs", "logs"]}});
    assert!(verify_expect(&dup_obs, &failed_run)
        .unwrap_err()
        .contains("duplicate"));
    let good_obs = json!({"expect": {"exit": "startup_fail_fast", "observation_exclude": ["logs", "latencyTrace"]}});
    verify_expect(&good_obs, &failed_run).unwrap();
}

#[test]
fn fixture_runner_replays_m5_t9_engine_families() {
    let entries = load_index().expect("index load");
    let ids = [
        "eng-live-pre-trade-check-001",
        "eng-live-gas-bid-001",
        "eng-live-flap-tax-quote-001",
        "eng-live-pcs-route-001",
        "eng-live-fourmeme-abi-001",
        "eng-live-decimal-parity-001",
        "eng-live-observation-001",
        "eng-live-crypto-vectors-001",
        "eng-key-trend-factors-001",
        "eng-live-record-trade-clamp-001",
        "eng-live-record-trade-clamp-002",
        "eng-live-record-trade-clamp-004",
        "eng-live-manual-queue-001",
        "eng-virtual-execution-001",
        "eng-virtual-execution-002",
        "eng-recover-virtual-001",
        "eng-recover-virtual-002",
        "eng-recover-virtual-003",
        "eng-live-dust-close-001",
        "eng-live-dust-close-002",
        "eng-pt-normal-001",
        "eng-pt-market_maker_regular_pit-001",
        "eng-spt-normal-001",
        "eng-spt-mega_cap-001",
        "eng-arm-dev_unwound-001",
        "eng-arm-fam_holding-001",
    ];
    for id in ids {
        let entry = entries
            .iter()
            .find(|e| e.id == id)
            .unwrap_or_else(|| panic!("missing fixture {id}"));
        let case = load_case(entry).unwrap_or_else(|e| panic!("{}", e));
        let run = run_fixture(&case).unwrap_or_else(|e| panic!("{id}: harness error: {e}"));
        verify_expect(&case, &run).unwrap_or_else(|e| panic!("{id}: {e}"));
        if !is_pure_kind(&run.kind) && run.kind != "engine_scenario" {
            assert!(run.world.is_some(), "{id}: engine fixture must initialize a world");
        }
        if run.kind != "" && run.kind != "engine_scenario" {
            assert!(!run.outputs.is_empty(), "{id}: pure fixture must produce outputs");
        }
    }

    // Fail-loud for unknown pure target / bad output expectation (no fabricated pass).
    let mut bad = json!({
        "schema": "m5-engine-case/v1",
        "id": "probe-t9",
        "kind": "module_contract",
        "input": {"module_calls": [{"id": "x", "target": "nope.target", "args": {}}]},
        "script": [{"op": "module_call", "id": "x", "target": "nope.target", "args": {}}],
        "expect": {"exit": "ok", "outputs": {"x": {}}}
    });
    let err = match run_fixture(&bad) {
        Err(e) => e,
        Ok(_) => panic!("expected unsupported module target error"),
    };
    assert!(err.contains("unsupported module target: nope.target"), "{err}");
    bad["script"] = json!([{"op": "module_call", "id": "x", "target": "traders.assert_min_out", "args": {"expectedOut": "100", "decimals": 18, "quoteOutRaw": "60000000000000000000", "minOutRatio": 0.5, "context": "t"}}]);
    let run = run_fixture(&bad).unwrap();
    bad["expect"] = json!({"exit": "ok", "outputs": {"x": {"ok": true, "ratio": "0.600000", "quoteOutUi": "60.00000000"}}});
    verify_expect(&bad, &run).unwrap();
    bad["expect"] = json!({"exit": "ok", "outputs": {"x": {"ok": true, "ratio": "0.700000", "quoteOutUi": "60.00000000"}}});
    let err = verify_expect(&bad, &run).unwrap_err();
    assert!(err.contains("expect.outputs.x mismatch"), "{err}");
}
