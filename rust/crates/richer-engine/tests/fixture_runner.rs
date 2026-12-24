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

use m5_orchestration_support::*;
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::decimal::{Decimal, DECIMAL20};
use richer_engine::r#abstract::lifecycle::{build_factor_values_for_time_series, EngineMode};
use richer_engine::r#abstract::signals::EngineSignal;
use richer_engine::r#abstract::live::adapters::{ChainRpc, FeeData, RpcError, TxReceipt, TxRequest, TxResponse};
use richer_engine::support::crypto::CryptoUtils;
use richer_engine::support::observation::{evaluate_core, ObservationConfig, ObservationState, ObservationVerdict};
use richer_engine::traders::abi;
use richer_engine::traders::flap::{evaluate_buy_tax, keep_bps, TaxTokenState};
use richer_engine::traders::gas::{apply_gas_bid, resolve_gas_limit, resolve_gas_price, GasPriceParams};
use richer_engine::traders::pancake_v2::PancakeSwapV2Trader;
use richer_engine::traders::pre_trade_check::{assert_min_out, AssertArg, QuoteOutRaw};
use richer_engine::traders::uint::U256;
use richer_engine::traders::util::{hex_decode, hex_encode_0x, hex_encode_lower};
use richer_engine::traders::TradeOptions;
use richer_engine::traits::LogLevel;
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
