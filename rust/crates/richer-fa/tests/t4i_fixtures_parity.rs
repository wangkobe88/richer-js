//! M1-T4i JS↔Rust fixture parity + fixture metadata validation.
//!
//! Runs every `rust/fixtures/fa/t4i/*.json` through a harness mirroring
//! `scripts/rust-parity/fa-t4i-fixture-harness.cjs`: all-own-keys +
//! `keySetSorted` projection, metadata/sections/requires/jsOnly checks,
//! jsOracle key-set audit, and consumer-side ConditionEvaluator ops using a
//! test-local parser/evaluator (richer-fa must not depend on richer-strategy).

use std::cell::RefCell;
use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use indexmap::{IndexMap, IndexSet};
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::jsnum;
use richer_fa::encode::is_allowed_state_field;
use richer_fa::prefilter::parse_age_ranges;
use richer_fa::util::{
    value_is_js_undefined, value_is_nullish, value_string_opt, value_strict_number_opt,
    value_to_number, value_to_opt_f64, value_truthy,
};
use richer_fa::types::{BuyState, FactorValue};
use richer_fa::{
    is_organic_shape_matched, FaConfig, FaError, FaLogger, FaTick, FactorAggregator, FactorMap,
    ProcessOptions, SharedFaState, TokenInfo, T4A_KEYS, T4B_KEYS, T4C_KEYS, T4D_KEYS, T4E_KEYS,
    T4F_KEYS, T4G_KEYS, T4H_KEYS, ALL_FACTOR_KEYS_COUNT, ALL_FACTOR_KEYS_SHA256,
    ORGANIC_SHAPE_DEPENDENCY_KEYS, SUBSET_FAST_KEYS, SUBSET_FAST_KEYS_SHA256, TRIGGER_CHEAP_KEYS,
    TRIGGER_CHEAP_KEYS_SHA256, ORGANIC_SHAPE_DEPENDENCY_KEYS_SHA256,
};
use serde_json::{Map, Value};

static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

const BASELINE_COMMIT: &str = "093732b3";
const GENERATED_BY: &str = "scripts/rust-parity/record-fa-t4i-fixtures.cjs";
const FULL_KEYS_SHA256: &str = "07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039";
const EMPTY_KEYS_SHA256: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const EXPECTED_SOURCE_SHA256: [(&str, &str); 7] = [
    (
        "src/services/FourMemeFactorAggregator.js",
        "46a010caab88d5d05682db64fa2cd33a16c92048e11a78b1d5b6c053cfbfb82f",
    ),
    (
        "src/strategies/ConditionEvaluator.js",
        "b1c3576be271ba6f0b08d55ea0737b5c46ec453c9be8b2b349562c53b18cd639",
    ),
    (
        "src/strategies/StrategyEngine.js",
        "caef728431bb4d3dfd9501c6545253d8dc0891f366fc4cfc5b2d375cbcd4994a",
    ),
    (
        "src/trading-engine/implementations/BacktestEngine.js",
        "f64add1ab9ce0f25e5c003d27eee739097280201d8e210270f9fd200bb82f504",
    ),
    (
        "src/market-analysis/point-type-router.js",
        "93d3e96d88a9755c494498f9d9e91fcacbf4633fea43d586b9a94a0726b3f537",
    ),
    (
        "src/market-analysis/sell-point-type-router.js",
        "08d7bc9834b8990b9bdb149f405f49c653c93b5953f1cbad324d5ccc6497bce7",
    ),
    (
        "scripts/deploy-trading-strategy.cjs",
        "32272ff4d15143b7db05a3d7e12a983bf55ffe8d826dd02c57de01bc386ef673",
    ),
];
const KNOWN_PREREQS: [&str; 9] = ["T4a", "T4b", "T4c", "T4d", "T4e", "T4f", "T4g", "T4h", "T4i"];

fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
        0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
        0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
        0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
        0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
        0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
        0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
        0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
        0x1f83d9ab, 0x5be0cd19,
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
                chunk[i * 4], chunk[i * 4 + 1], chunk[i * 4 + 2], chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7)
                ^ w[i - 15].rotate_right(18)
                ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17)
                ^ w[i - 2].rotate_right(19)
                ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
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
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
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
    h.iter().map(|x| format!("{:08x}", x)).collect()
}

fn fixture_dir() -> PathBuf {
    match std::env::var("RICER_FA_T4I_FIXTURES") {
        Ok(p) if !p.is_empty() => PathBuf::from(p),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fa/t4i"),
    }
}

fn integration_enabled() -> bool {
    match std::env::var("T4I_INTEGRATION") {
        Ok(v) => {
            let t = v.trim().to_ascii_lowercase();
            !(t.is_empty() || t == "0" || t == "false" || t == "off")
        }
        Err(_) => false,
    }
}

fn js_undefined_json() -> Value {
    jsnum::encode_value(&jsnum::JsValue::Undefined)
}

fn js_undefined() -> Value {
    js_undefined_json()
}

fn factor_value_to_json(fv: &FactorValue) -> Value {
    fv.to_json()
}

fn decode_factor_value_json(v: &Value) -> FactorValue {
    match v {
        Value::Number(n) => FactorValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => FactorValue::StrOwned(s.clone()),
        Value::Bool(b) => FactorValue::Bool(*b),
        Value::Null => FactorValue::Null,
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
            if let Some(x) = value_strict_number_opt(Some(v)) {
                FactorValue::Number(x)
            } else {
                FactorValue::Number(f64::NAN)
            }
        }
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsUndefined") => {
            FactorValue::Undefined
        }
        _ => FactorValue::Null,
    }
}

fn parse_factors_map_opt(v: Option<&Value>) -> Option<FactorMap> {
    let obj = match v {
        Some(Value::Object(m)) => m,
        _ => return None,
    };
    let mut out = FactorMap::new();
    for (k, val) in obj {
        out.fields.insert(k.clone().into(), decode_factor_value_json(val));
    }
    Some(out)
}

/// All-own-keys + keySetSorted projection (JS `projectAllWithKeySet`).
fn project_all(factors: Option<&FactorMap>) -> Value {
    let map = match factors {
        None => return Value::Null,
        Some(m) => m,
    };
    let mut out = Map::new();
    for (k, v) in &map.fields {
        out.insert(k.as_ref().to_string(), factor_value_to_json(v));
    }
    let mut keys: Vec<String> = map.keys().map(|k| k.as_ref().to_string()).collect();
    keys.sort();
    out.insert(
        "keySetSorted".to_string(),
        Value::Array(keys.into_iter().map(Value::String).collect()),
    );
    Value::Object(out)
}

fn strict_number_value(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
            richer_core::js::decode_js_number_encoding(v)
        }
        _ => None,
    }
}

fn decode_token_arg(v: Option<&Value>) -> Option<String> {
    match v {
        None => None,
        Some(Value::Null) => None,
        Some(x) if value_is_nullish(x) => None,
        Some(x) if !value_truthy(x) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other) => Some(jsnum::to_string_value(&jsnum::decode_value(other))),
    }
}

fn decode_truthy_token(v: Option<&Value>) -> Option<String> {
    decode_token_arg(v)
}

fn decode_lookup_token(v: Option<&Value>) -> Option<String> {
    decode_truthy_token(v)
}

fn parse_wallet_list(v: &Value) -> Option<Vec<String>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match item {
            Value::String(s) => out.push(s.clone()),
            other => out.push(jsnum::to_string_value(&jsnum::decode_value(other))),
        }
    }
    Some(out)
}

fn parse_pairs_winrates(v: &Value) -> Option<Vec<(String, f64)>> {
    let arr = v.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for pair in arr {
        let p = pair.as_array()?;
        if p.len() != 2 {
            continue;
        }
        let addr = match &p[0] {
            Value::String(s) => s.clone(),
            other => jsnum::to_string_value(&jsnum::decode_value(other)),
        };
        let w = value_to_number(&p[1]);
        out.push((addr, w));
    }
    Some(out)
}

fn parse_famous_behavior(v: &Value) -> Option<Vec<(String, String)>> {
    let mut out = Vec::new();
    match v {
        Value::Array(items) => {
            for item in items {
                if let Value::Array(p) = item {
                    if p.len() == 2 {
                        let a = value_string_opt(Some(&p[0])).unwrap_or_default();
                        let g = value_string_opt(Some(&p[1])).unwrap_or_default();
                        out.push((a, g));
                    }
                }
            }
        }
        Value::Object(m) => {
            for (k, val) in m {
                let g = value_string_opt(Some(val)).unwrap_or_default();
                out.push((k.clone(), g));
            }
        }
        _ => {}
    }
    Some(out)
}

fn parse_state_fields(v: &Value) -> Result<Vec<String>, HarnessError> {
    let arr = v
        .as_array()
        .ok_or_else(|| HarnessError::error("[harness] getTokenState.fields 须为数组"))?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = match item {
            Value::String(s) => s.clone(),
            _ => return Err(HarnessError::error("[harness] getTokenState.fields 须为数组")),
        };
        if !is_allowed_state_field(&s) {
            return Err(HarnessError::error(format!(
                "[harness] getTokenState 非白名单字段: {}",
                s
            )));
        }
        out.push(s);
    }
    Ok(out)
}

fn parse_needed_keys(op: &Value) -> Result<Option<Vec<String>>, HarnessError> {
    let v = match op.get("neededKeys") {
        None => return Ok(None),
        Some(Value::Null) => return Ok(None),
        Some(x) if value_is_nullish(x) => return Ok(None),
        Some(v) => v,
    };
    let arr = match v {
        Value::Array(a) => a.clone(),
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsSet") => match m.get("$jsSet") {
            Some(Value::Array(a)) => a.clone(),
            _ => {
                return Err(HarnessError::error(
                    "[harness] buildTriggerFactorMap.neededKeys $jsSet 非数组",
                ))
            }
        },
        _ => {
            return Err(HarnessError::error(
                "[harness] buildTriggerFactorMap.neededKeys 须为 null/数组/Set",
            ))
        }
    };
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        match item {
            Value::String(s) => out.push(s),
            other => out.push(jsnum::to_string_value(&jsnum::decode_value(&other))),
        }
    }
    Ok(Some(out))
}

#[derive(Debug, Clone)]
struct HarnessError {
    name: String,
    message: String,
}
impl HarnessError {
    fn error(msg: impl Into<String>) -> Self {
        Self {
            name: "Error".to_string(),
            message: msg.into(),
        }
    }
    fn from_fa(e: FaError) -> Self {
        Self {
            name: e.name().to_string(),
            message: e.message(),
        }
    }
    fn to_json(&self) -> Value {
        let mut inner = Map::new();
        inner.insert("name".to_string(), Value::String(self.name.clone()));
        inner.insert("message".to_string(), Value::String(self.message.clone()));
        let mut outer = Map::new();
        outer.insert("$jsThrow".to_string(), Value::Object(inner));
        Value::Object(outer)
    }
}

struct CaptureLogger {
    warns: Rc<RefCell<Vec<String>>>,
}
impl FaLogger for CaptureLogger {
    fn warn(&self, message: &str) {
        self.warns.borrow_mut().push(message.to_string());
    }
}

struct TempDir {
    path: PathBuf,
}
impl TempDir {
    fn new() -> Self {
        let n = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "fa-t4i-rs-{}-{}",
            std::process::id(),
            n
        ));
        let _ = fs::create_dir_all(&path);
        Self { path }
    }
    fn as_str(&self) -> String {
        self.path.to_string_lossy().to_string()
    }
}
impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn resolve_tmp(p: &str, tmp_dir: &str) -> String {
    if let Some(rest) = p.strip_prefix("__TMP__") {
        format!("{}{}", tmp_dir, rest)
    } else {
        p.to_string()
    }
}

fn parse_config(v: Option<&Value>, tmp_dir: &str) -> FaConfig {
    let mut cfg = match v {
        Some(val) => FaConfig::from_json(val),
        None => FaConfig::default(),
    };
    if let Some(p) = cfg.flap_p0_cache_path.take() {
        cfg.flap_p0_cache_path = Some(resolve_tmp(&p, tmp_dir));
    }
    cfg
}

struct InstanceRec {
    fa: FactorAggregator,
    clock_now_ms: f64,
    #[allow(dead_code)]
    warnings: Rc<RefCell<Vec<String>>>,
    epoch: u64,
}

struct OracleRec {
    expect_id: String,
    full_key_count: usize,
    full_keys_sha256: String,
    full_keys_sorted: Vec<String>,
    full_keys_insertion_order: Vec<String>,
}

struct Harness {
    shared: Arc<Mutex<SharedFaState>>,
    instances: IndexMap<String, InstanceRec>,
    active: String,
    epoch: u64,
    default_config: FaConfig,
    default_clock: f64,
    tmp_dir: TempDir,
    expect: Map<String, Value>,
    events: Vec<Value>,
    repo_roster_dir: String,
    oracle_get_factor_keys: Vec<OracleRec>,
}

impl Harness {
    fn new(def: &Value, tmp_dir: TempDir) -> Result<Self, HarnessError> {
        let shared = Arc::new(Mutex::new(SharedFaState::default()));
        let tmp_str = tmp_dir.as_str();
        let default_config = parse_config(def.get("config"), &tmp_str);
        let default_clock = def
            .get("clock")
            .and_then(|c| c.get("nowMs"))
            .and_then(|v| value_to_opt_f64(Some(v)))
            .unwrap_or(0.0);
        let repo_roster_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../config/rosters")
            .to_string_lossy()
            .to_string();
        {
            let mut guard = shared.lock().unwrap_or_else(|p| p.into_inner());
            guard.set_roster_dir(repo_roster_dir.clone());
            let feed = def
                .get("shared")
                .and_then(|s| s.get("marketFeedEnabled"))
                .map(value_truthy)
                .unwrap_or(false);
            guard.set_market_feed_enabled(feed);
        }
        let mut h = Harness {
            shared,
            instances: IndexMap::new(),
            active: "default".to_string(),
            epoch: 1,
            default_config: default_config.clone(),
            default_clock,
            tmp_dir,
            expect: Map::new(),
            events: Vec::new(),
            repo_roster_dir,
            oracle_get_factor_keys: Vec::new(),
        };
        h.create_instance("default", default_config, default_clock);
        h.apply_shared(def.get("shared"))?;
        Ok(h)
    }

    fn create_instance(&mut self, name: &str, config: FaConfig, clock_now_ms: f64) {
        let warnings = Rc::new(RefCell::new(Vec::new()));
        let logger = CaptureLogger {
            warns: Rc::clone(&warnings),
        };
        let fa = FactorAggregator::with_logger(
            config,
            Arc::clone(&self.shared),
            Some(Box::new(logger)),
        );
        self.instances.insert(
            name.to_string(),
            InstanceRec {
                fa,
                clock_now_ms,
                warnings,
                epoch: self.epoch,
            },
        );
        self.active = name.to_string();
    }

    fn apply_shared(&mut self, shared_val: Option<&Value>) -> Result<(), HarnessError> {
        let s = match shared_val {
            Some(Value::Object(m)) => m,
            _ => return Ok(()),
        };
        let mut guard = self.shared.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(v) = s.get("freshWalletProfiles") {
            if !value_is_nullish(v) {
                let pairs = parse_pairs_winrates(v)
                    .ok_or_else(|| HarnessError::error("shared.freshWalletProfiles 须为 null / pairs 数组"))?;
                guard.set_fresh_wallet_profiles_values(Some(pairs));
            }
        }
        if let Some(v) = s.get("sybilClusters") {
            if !value_is_nullish(v) {
                let w = parse_wallet_list(v).unwrap_or_default();
                guard.set_sybil_clusters_for_test(Some(w));
            }
        }
        if let Some(Value::Object(rosters)) = s.get("rosters") {
            for (key, val) in rosters {
                if value_is_nullish(val) {
                    continue;
                }
                match key.as_str() {
                    "smartBot" => guard.set_smart_bot_wallets_for_test(parse_wallet_list(val)),
                    "sniper" => guard.set_sniper_wallets_for_test(parse_wallet_list(val)),
                    "copy" => guard.set_copy_wallets_for_test(parse_wallet_list(val)),
                    "gmgnProfiled" => {
                        guard.set_gmgn_profiled_wallets_for_test(parse_wallet_list(val))
                    }
                    "famousCopy" => guard.set_famous_copy_wallets_for_test(parse_wallet_list(val)),
                    "notorious" => guard.set_notorious_wallets_for_test(parse_wallet_list(val)),
                    "smartMoney" => {
                        guard.set_smart_money_wallets_for_test(parse_wallet_list(val))
                    }
                    "machine" => guard.set_machine_wallets_for_test(parse_wallet_list(val)),
                    "cheatCrew" => guard.set_cheat_crew_wallets_for_test(parse_wallet_list(val)),
                    "sybil" => guard.set_sybil_clusters_for_test(parse_wallet_list(val)),
                    "famousBehavior" => {
                        let entries = parse_famous_behavior(val);
                        guard.set_famous_behavior_groups_for_test(entries);
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }

    fn target_name(&self, op: &Value) -> String {
        match op.get("instance") {
            Some(Value::String(s)) => s.clone(),
            _ => self.active.clone(),
        }
    }

    fn drain_all_events(&mut self) {
        let names: Vec<String> = self.instances.keys().cloned().collect();
        for name in names {
            let evs = match self.instances.get_mut(&name) {
                Some(rec) => rec.fa.drain_events(),
                None => Vec::new(),
            };
            for ev in evs {
                let factors_key_count = ev.factors.len();
                let factors = project_all(Some(&ev.factors));
                let mut obj = Map::new();
                obj.insert("instance".to_string(), Value::String(name.clone()));
                obj.insert(
                    "name".to_string(),
                    Value::String("factorsUpdated".to_string()),
                );
                obj.insert(
                    "tokenAddress".to_string(),
                    Value::String(ev.token_address.clone()),
                );
                obj.insert("tick".to_string(), ev.tick.to_json());
                obj.insert("factors".to_string(), factors);
                obj.insert(
                    "factorsKeyCount".to_string(),
                    Value::Number((factors_key_count as i64).into()),
                );
                self.events.push(Value::Object(obj));
            }
        }
    }

    fn run(mut self, def: &Value) -> Result<(Map<String, Value>, Vec<Value>, Vec<OracleRec>), HarnessError> {
        let ops = def
            .get("ops")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        for (i, op) in ops.iter().enumerate() {
            let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
            if kind.is_empty() {
                return Err(HarnessError::error(format!("[harness] ops[{}] 非法", i)));
            }
            if matches!(op.get("jsOnly"), Some(Value::Bool(true))) {
                continue;
            }
            let result = self.run_op(op);
            self.drain_all_events();
            if let Some(expect_id) = op.get("expectId").and_then(|v| v.as_str()) {
                let encoded = match result {
                    Ok(v) => v,
                    Err(e) => e.to_json(),
                };
                self.expect.insert(expect_id.to_string(), encoded);
            } else if let Err(e) = result {
                return Err(HarnessError::error(format!(
                    "[harness] op[{}] {} 未声明 expectId 但抛错: {}",
                    i, kind, e.message
                )));
            }
        }
        Ok((self.expect, self.events, self.oracle_get_factor_keys))
    }

    fn run_op(&mut self, op: &Value) -> Result<Value, HarnessError> {
        let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match kind {
            "newFa" => {
                let name = op
                    .get("instance")
                    .and_then(|v| v.as_str())
                    .unwrap_or("default")
                    .to_string();
                let cfg = match op.get("config") {
                    Some(v) if !value_is_nullish(v) => {
                        parse_config(Some(v), &self.tmp_dir.as_str())
                    }
                    _ => self.default_config.clone(),
                };
                let clock = match op.get("clockNowMs").and_then(|v| value_to_opt_f64(Some(v))) {
                    Some(c) => c,
                    None => self.default_clock,
                };
                self.create_instance(&name, cfg, clock);
                Ok(js_undefined())
            }
            "useInstance" => {
                let name = op
                    .get("instance")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match self.instances.get(&name) {
                    None => {
                        return Err(HarnessError::error(format!(
                            "[harness] useInstance 不存在: {}",
                            name
                        )));
                    }
                    Some(rec) if rec.epoch != self.epoch => {
                        return Err(HarnessError::error(format!(
                            "[harness] resetShared 后禁止复用旧实例 {}",
                            name
                        )));
                    }
                    _ => {}
                }
                self.active = name;
                Ok(js_undefined())
            }
            "resetShared" => {
                if let Ok(mut guard) = self.shared.lock() {
                    guard.set_fresh_wallet_profiles_values(None);
                    guard.set_market_feed_enabled(false);
                    guard.set_sybil_clusters_for_test(None);
                    guard.set_smart_bot_wallets_for_test(None);
                    guard.set_sniper_wallets_for_test(None);
                    guard.set_copy_wallets_for_test(None);
                    guard.set_famous_copy_wallets_for_test(None);
                    guard.set_notorious_wallets_for_test(None);
                    guard.set_smart_money_wallets_for_test(None);
                    guard.set_machine_wallets_for_test(None);
                    guard.set_gmgn_profiled_wallets_for_test(None);
                    guard.set_cheat_crew_wallets_for_test(None);
                    guard.set_famous_behavior_groups_for_test(None);
                }
                let mut fresh = SharedFaState::default();
                fresh.set_roster_dir(self.repo_roster_dir.clone());
                fresh.set_market_feed_enabled(false);
                self.shared = Arc::new(Mutex::new(fresh));
                self.epoch += 1;
                Ok(js_undefined())
            }
            _ => self.run_instance_op(op, kind),
        }
    }

    fn run_instance_op(&mut self, op: &Value, kind: &str) -> Result<Value, HarnessError> {
        // Pure / static consumer ops (no instance state mutation).
        match kind {
            "getTriggerCheapKeys" => {
                return Ok(Value::Array(
                    TRIGGER_CHEAP_KEYS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                ))
            }
            "getOrganicDependencyKeys" => {
                return Ok(Value::Array(
                    ORGANIC_SHAPE_DEPENDENCY_KEYS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                ))
            }
            "readSubsetFastKeys" => {
                return Ok(Value::Array(
                    SUBSET_FAST_KEYS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                ))
            }
            "isOrganicShapeMatched" => {
                let fm = parse_factors_map_opt(op.get("factors"));
                return Ok(Value::Bool(is_organic_shape_matched(fm.as_ref())));
            }
            "collectFactorKeys" => {
                let cond = cond_str_arg(op)?;
                let mut keys = collect_factor_keys(&cond)
                    .map_err(|e| HarnessError::error(format!("[harness] parse: {}", e)))?;
                keys.sort();
                return Ok(Value::Array(keys.into_iter().map(Value::String).collect()));
            }
            "extractBuyRangeFromCondition" => {
                let cond = cond_str_arg(op)?;
                return Ok(extract_buy_range(&cond));
            }
            "evaluateTri" => {
                let cond = cond_str_arg(op)?;
                let ast = parse_condition(&cond)
                    .map_err(|e| HarnessError::error(format!("[harness] parse: {}", e)))?;
                let factors = match op.get("factors") {
                    Some(Value::Object(m)) => m.clone(),
                    _ => Map::new(),
                };
                let known: Option<IndexSet<String>> = match op.get("knownKeys") {
                    None | Some(Value::Null) => None,
                    Some(Value::Array(a)) => {
                        let mut s = IndexSet::new();
                        for x in a {
                            if let Some(st) = x.as_str() {
                                s.insert(st.to_string());
                            }
                        }
                        Some(s)
                    }
                    Some(_) => {
                        return Err(HarnessError::error(
                            "[harness] evaluateTri.knownKeys 须为数组/Set/null",
                        ))
                    }
                };
                return Ok(match evaluate_tri(&ast, &factors, known.as_ref()) {
                    Tri::True => Value::Bool(true),
                    Tri::False => Value::Bool(false),
                    Tri::Unknown => Value::Null,
                });
            }
            "deriveTriggerKeys" => {
                let legs = op
                    .get("legs")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut buy_keys: IndexSet<String> = IndexSet::new();
                for leg in legs {
                    let action = leg.get("action").and_then(|v| v.as_str()).unwrap_or("");
                    let cond = match leg.get("condition") {
                        Some(Value::String(s)) if !s.is_empty() => s,
                        _ => continue,
                    };
                    if action != "buy" {
                        continue;
                    }
                    if let Ok(keys) = collect_factor_keys(cond) {
                        for k in keys {
                            buy_keys.insert(k);
                        }
                    }
                }
                let buy_trigger_keys = if buy_keys.is_empty() {
                    Value::Null
                } else {
                    let mut v: Vec<String> = buy_keys.iter().cloned().collect();
                    v.sort();
                    Value::Array(v.into_iter().map(Value::String).collect())
                };
                let mut cheap: Vec<String> = TRIGGER_CHEAP_KEYS
                    .iter()
                    .filter(|k| buy_keys.contains(**k))
                    .map(|k| (*k).to_string())
                    .collect();
                cheap.sort();
                let trigger_cheap_keys = if cheap.is_empty() {
                    Value::Null
                } else {
                    Value::Array(cheap.into_iter().map(Value::String).collect())
                };
                let mut out = Map::new();
                out.insert("buyTriggerKeys".to_string(), buy_trigger_keys);
                out.insert("triggerCheapKeys".to_string(), trigger_cheap_keys);
                return Ok(Value::Object(out));
            }
            _ => {}
        }
        let name = self.target_name(op);
        if !self.instances.contains_key(&name) {
            return Err(HarnessError::error(format!(
                "[harness] 实例不存在: {}",
                name
            )));
        }
        let cur_epoch = self.epoch;
        let rec = match self.instances.get_mut(&name) {
            Some(r) => {
                if r.epoch != cur_epoch {
                    return Err(HarnessError::error(format!(
                        "[harness] resetShared 后禁止复用旧实例 {}（须重新 newFa）",
                        name
                    )));
                }
                r
            }
            None => return Err(HarnessError::error("[harness] 实例不存在")),
        };
        let now = if let Some(v) = op.get("now") {
            match value_to_opt_f64(Some(v)) {
                Some(n) => n,
                None => rec.clock_now_ms,
            }
        } else {
            rec.clock_now_ms
        };

        match kind {
            "registerToken" => {
                let token = match op.get("token") {
                    Some(Value::String(s)) => s.clone(),
                    _ => return Ok(js_undefined()),
                };
                let info = TokenInfo::from_json(op.get("info"));
                let now_for_reg = if let Some(v) = op.get("now") {
                    value_to_opt_f64(Some(v)).unwrap_or(rec.clock_now_ms)
                } else {
                    rec.clock_now_ms
                };
                rec.fa.register_token(&token, &info, now_for_reg);
                Ok(js_undefined())
            }
            "setPreFilter" => {
                let ranges = parse_age_ranges(op.get("ranges"));
                rec.fa.set_pre_filter(ranges);
                Ok(js_undefined())
            }
            "getPreFilter" => Ok(match rec.fa.get_pre_filter() {
                None => Value::Null,
                Some(ranges) => Value::Array(
                    ranges
                        .iter()
                        .map(|r| {
                            let mut m = Map::new();
                            m.insert("minAgeMinutes".to_string(), r.min_raw.clone());
                            m.insert("maxAgeMinutes".to_string(), r.max_raw.clone());
                            Value::Object(m)
                        })
                        .collect(),
                ),
            }),
            "getPreFilterSkipped" => Ok(Value::Number(rec.fa.get_pre_filter_skipped().into())),
            "shouldSkipTickBuild" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let now_arg = if let Some(v) = op.get("now") {
                    value_to_opt_f64(Some(v)).unwrap_or(now)
                } else {
                    now
                };
                Ok(Value::Bool(rec.fa.should_skip_tick_build(&token, now_arg)))
            }
            "processTick" => {
                let tick = match op.get("tick") {
                    Some(v) => FaTick::from_json(v),
                    None => return Err(HarnessError::error("[harness] processTick.tick 缺失")),
                };
                let opts = ProcessOptions::from_json(op.get("opts"));
                match rec.fa.process_tick(&tick, opts).map_err(HarnessError::from_fa)? {
                    None => Ok(Value::Null),
                    Some(res) => {
                        let mut m = Map::new();
                        m.insert("factors".to_string(), project_all(res.factors.as_ref()));
                        m.insert(
                            "priceAccepted".to_string(),
                            Value::Bool(res.price_accepted),
                        );
                        m.insert("priceOutlier".to_string(), Value::Bool(res.price_outlier));
                        Ok(Value::Object(m))
                    }
                }
            }
            "applyWalletTick" => {
                let tick = match op.get("tick") {
                    Some(v) => FaTick::from_json(v),
                    None => {
                        return Err(HarnessError::error("[harness] applyWalletTick.tick 缺失"))
                    }
                };
                let opts = ProcessOptions::from_json(op.get("opts"));
                match rec.fa.apply_wallet_tick(&tick, opts) {
                    Ok(None) => Ok(Value::Null),
                    Ok(Some(fmap)) => Ok(project_all(Some(&fmap))),
                    Err(e) => Err(HarnessError::from_fa(e)),
                }
            }
            "buildFactorMap" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let built = rec.fa.build_factor_map(&token, now);
                Ok(project_all(built.as_ref()))
            }
            "buildTriggerFactorMap" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let needed = parse_needed_keys(op)?;
                let keys_vec: Option<Vec<String>> = needed;
                match rec.fa.build_trigger_factor_map(&token, now, keys_vec.as_deref()) {
                    Ok(f) => Ok(project_all(f.as_ref())),
                    Err(e) => Err(HarnessError::from_fa(e)),
                }
            }
            "getFactorKeys" => {
                let keys = rec.fa.get_factor_keys(now);
                let insertion: Vec<String> = keys.iter().cloned().collect();
                let mut sorted = insertion.clone();
                sorted.sort();
                let sha = sha256_hex(sorted.join("\n").as_bytes());
                let expect_id = op
                    .get("expectId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                self.oracle_get_factor_keys.push(OracleRec {
                    expect_id,
                    full_key_count: sorted.len(),
                    full_keys_sha256: sha,
                    full_keys_sorted: sorted.clone(),
                    full_keys_insertion_order: insertion,
                });
                let mut m = Map::new();
                m.insert(
                    "$jsSet".to_string(),
                    Value::Array(sorted.into_iter().map(Value::String).collect()),
                );
                Ok(Value::Object(m))
            }
            "getTokenState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if let Some(fv) = op.get("fields") {
                    let fields = parse_state_fields(fv)?;
                    match rec.fa.snapshot_state_encoded(&token, Some(&fields)) {
                        Some(v) => Ok(v),
                        None => Ok(Value::Null),
                    }
                } else {
                    let fields: Vec<String> = richer_fa::encode::DEFAULT_STATE_FIELDS
                        .iter()
                        .map(|s| (*s).to_string())
                        .collect();
                    match rec.fa.snapshot_state_encoded(&token, Some(&fields)) {
                        Some(v) => Ok(v),
                        None => Ok(Value::Null),
                    }
                }
            }
            "getInstanceState" => {
                let snap = rec.fa.instance_snapshot_encoded();
                let mut out = Map::new();
                if let Value::Object(m) = snap {
                    for k in [
                        "stats",
                        "trackedTokens",
                        "preFilter",
                        "preFilterSkipped",
                        "maxTrackedTokens",
                    ] {
                        if let Some(v) = m.get(k) {
                            out.insert(k.to_string(), v.clone());
                        }
                    }
                }
                Ok(Value::Object(out))
            }
            "getStats" => Ok(rec.fa.get_stats_json()),
            "getTrackedTokens" => Ok(Value::Array(
                rec.fa
                    .get_tracked_tokens()
                    .into_iter()
                    .map(Value::String)
                    .collect(),
            )),
            "setBuyState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let position_key = match op.get("positionKey") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "default".to_string(),
                };
                if rec.fa.get_token_state(&token).is_some() {
                    match op.get("buyState") {
                        None => {
                            return Err(HarnessError {
                                name: "TypeError".to_string(),
                                message:
                                    "Cannot read properties of undefined (reading 'buyPriceBnb')"
                                        .to_string(),
                            })
                        }
                        Some(Value::Null) => {
                            return Err(HarnessError {
                                name: "TypeError".to_string(),
                                message: "Cannot read properties of null (reading 'buyPriceBnb')"
                                    .to_string(),
                            })
                        }
                        Some(x) if value_is_js_undefined(x) => {
                            return Err(HarnessError {
                                name: "TypeError".to_string(),
                                message:
                                    "Cannot read properties of undefined (reading 'buyPriceBnb')"
                                        .to_string(),
                            })
                        }
                        Some(_) => {}
                    }
                }
                if rec.fa.get_token_state(&token).is_none() {
                    return Ok(js_undefined());
                }
                let empty_map = Map::new();
                let bs_obj = match op.get("buyState") {
                    Some(Value::Object(m)) => m,
                    _ => &empty_map,
                };
                let opt_num = |k: &str| -> Option<f64> {
                    match bs_obj.get(k) {
                        None => None,
                        Some(x) if value_is_nullish(x) => None,
                        Some(x) => match value_strict_number_opt(Some(x)) {
                            Some(n) => Some(n),
                            None => Some(value_to_number(x)),
                        },
                    }
                };
                let buy_state = BuyState {
                    buy_price_bnb: opt_num("buyPriceBnb"),
                    buy_price_usd: opt_num("buyPriceUsd"),
                    buy_time: opt_num("buyTime"),
                    buy_signal_at: opt_num("buySignalAt"),
                    buy_executed_price_bnb: opt_num("buyExecutedPriceBnb"),
                };
                rec.fa
                    .set_buy_state(&token, &buy_state, &position_key, now);
                Ok(js_undefined())
            }
            "clearBuyState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let key = match op.get("positionKey") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "default".to_string(),
                };
                rec.fa.clear_buy_state(&token, &key);
                Ok(js_undefined())
            }
            "setNarrativeFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(
                    rec.fa.set_narrative_factors(token.as_deref(), snap),
                ))
            }
            "setAccountHealthFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(
                    rec.fa.set_account_health_factors(token.as_deref(), snap),
                ))
            }
            "setCheatFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(rec.fa.set_cheat_factors(token.as_deref(), snap)))
            }
            "setFactorPreBuyFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(
                    rec.fa.set_factor_pre_buy_factors(token.as_deref(), snap),
                ))
            }
            "markCheatGateEvaluated" => {
                let token = decode_truthy_token(op.get("token"));
                let vs = op
                    .get("vsLaunchPct")
                    .and_then(strict_number_value)
                    .unwrap_or(f64::NAN);
                Ok(Value::Bool(
                    rec.fa.mark_cheat_gate_evaluated(token.as_deref(), vs),
                ))
            }
            "getCheatGatePriceAnchor" => {
                let token = decode_lookup_token(op.get("token"));
                match rec.fa.get_cheat_gate_price_anchor(token.as_deref()) {
                    Some(a) => Ok(a.to_encoded()),
                    None => Ok(Value::Null),
                }
            }
            other => Err(HarnessError::error(format!(
                "[harness] 未知 op: {}",
                other
            ))),
        }
    }
}

// ──────────────────────── test-local ConditionEvaluator ────────────────────────

#[derive(Clone, Debug)]
enum Ast {
    And(Box<Ast>, Box<Ast>),
    Or(Box<Ast>, Box<Ast>),
    IsNull(String),
    IsNotNull(String),
    Cmp {
        operator: String,
        left: String,
        right: String,
        right_string: bool,
    },
}

fn cond_str_arg(op: &Value) -> Result<String, HarnessError> {
    match op.get("cond") {
        Some(Value::String(s)) => Ok(s.clone()),
        _ => Err(HarnessError::error("[harness] cond 须为字符串")),
    }
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '.'
}

fn parse_condition(input: &str) -> Result<Ast, String> {
    if input.is_empty() {
        return Err("条件表达式必须是字符串".to_string());
    }
    let chars: Vec<char> = input.trim().chars().collect();
    let mut pos = 0usize;
    fn skip_ws(chars: &[char], pos: &mut usize) {
        while *pos < chars.len() && chars[*pos].is_whitespace() {
            *pos += 1;
        }
    }
    fn parse_or(chars: &[char], pos: &mut usize) -> Result<Ast, String> {
        let mut left = parse_and(chars, pos)?;
        loop {
            skip_ws(chars, pos);
            if *pos + 2 <= chars.len()
                && chars[*pos].to_ascii_uppercase() == 'O'
                && chars[*pos + 1].to_ascii_uppercase() == 'R'
            {
                *pos += 2;
                skip_ws(chars, pos);
                let right = parse_and(chars, pos)?;
                left = Ast::Or(Box::new(left), Box::new(right));
            } else {
                break;
            }
        }
        Ok(left)
    }
    fn parse_and(chars: &[char], pos: &mut usize) -> Result<Ast, String> {
        let mut left = parse_primary(chars, pos)?;
        loop {
            skip_ws(chars, pos);
            if *pos + 3 <= chars.len()
                && chars[*pos].to_ascii_uppercase() == 'A'
                && chars[*pos + 1].to_ascii_uppercase() == 'N'
                && chars[*pos + 2].to_ascii_uppercase() == 'D'
            {
                *pos += 3;
                skip_ws(chars, pos);
                let right = parse_primary(chars, pos)?;
                left = Ast::And(Box::new(left), Box::new(right));
            } else {
                break;
            }
        }
        Ok(left)
    }
    fn parse_primary(chars: &[char], pos: &mut usize) -> Result<Ast, String> {
        skip_ws(chars, pos);
        if *pos < chars.len() && chars[*pos] == '(' {
            *pos += 1;
            let expr = parse_or(chars, pos)?;
            skip_ws(chars, pos);
            if *pos < chars.len() && chars[*pos] == ')' {
                *pos += 1;
                return Ok(expr);
            }
            return Err("括号不匹配".to_string());
        }
        parse_comparison(chars, pos)
    }
    fn parse_comparison(chars: &[char], pos: &mut usize) -> Result<Ast, String> {
        skip_ws(chars, pos);
        let start = *pos;
        while *pos < chars.len() && is_word_char(chars[*pos]) {
            *pos += 1;
        }
        let left: String = chars[start..*pos].iter().collect::<String>().trim().to_string();
        if left.is_empty() {
            return Err("期望操作数".to_string());
        }
        skip_ws(chars, pos);
        let rest_upper: Vec<char> = chars[*pos..].iter().map(|c| c.to_ascii_uppercase()).collect();
        if rest_upper.len() >= 6 && rest_upper[..6] == ['I', 'S', ' ', 'N', 'O', 'T'] {
            *pos += 6;
            skip_ws(chars, pos);
            let rest: Vec<char> = chars[*pos..].iter().map(|c| c.to_ascii_uppercase()).collect();
            if rest.len() >= 4 && rest[..4] == ['N', 'U', 'L', 'L'] {
                *pos += 4;
                return Ok(Ast::IsNotNull(left));
            }
            return Err("IS NOT 后期望 NULL".to_string());
        }
        if rest_upper.len() >= 2 && rest_upper[..2] == ['I', 'S'] {
            *pos += 2;
            skip_ws(chars, pos);
            let rest: Vec<char> = chars[*pos..].iter().map(|c| c.to_ascii_uppercase()).collect();
            if rest.len() >= 4 && rest[..4] == ['N', 'U', 'L', 'L'] {
                *pos += 4;
                return Ok(Ast::IsNull(left));
            }
            return Err("IS 后期望 NULL".to_string());
        }
        let mut operator: Option<String> = None;
        if *pos + 2 <= chars.len() {
            let two: String = chars[*pos..*pos + 2].iter().collect();
            if matches!(two.as_str(), ">=" | "<=" | "==" | "!=") {
                operator = Some(two);
                *pos += 2;
            }
        }
        if operator.is_none() && *pos < chars.len() {
            let c = chars[*pos];
            if matches!(c, '>' | '<' | '=') {
                operator = Some(c.to_string());
                *pos += 1;
            }
        }
        let operator = match operator {
            Some(o) => o,
            None => return Err("期望比较运算符".to_string()),
        };
        skip_ws(chars, pos);
        if *pos < chars.len() && chars[*pos] == '\'' {
            let close = chars[*pos + 1..].iter().position(|c| *c == '\'');
            match close {
                Some(rel) => {
                    let s: String = chars[*pos + 1..*pos + 1 + rel].iter().collect();
                    *pos = *pos + 1 + rel + 1;
                    return Ok(Ast::Cmp {
                        operator,
                        left,
                        right: s,
                        right_string: true,
                    });
                }
                None => return Err("字符串字面量未闭合（缺右单引号）".to_string()),
            }
        }
        let right_start = *pos;
        while *pos < chars.len() && (chars[*pos] == '-' || is_word_char(chars[*pos])) {
            *pos += 1;
        }
        let right: String = chars[right_start..*pos]
            .iter()
            .collect::<String>()
            .trim()
            .to_string();
        if right.is_empty() {
            return Err("期望右操作数".to_string());
        }
        Ok(Ast::Cmp {
            operator,
            left,
            right,
            right_string: false,
        })
    }
    parse_or(&chars, &mut pos)
}

fn is_numeric_literal(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    let bytes: Vec<char> = t.chars().collect();
    let mut i = 0;
    if i < bytes.len() && (bytes[i] == '+' || bytes[i] == '-') {
        i += 1;
    }
    let mut digits_before = 0;
    while i < bytes.len() && bytes[i].is_ascii_digit() {
        digits_before += 1;
        i += 1;
    }
    let mut digits_after = 0;
    let mut has_dot = false;
    if i < bytes.len() && bytes[i] == '.' {
        has_dot = true;
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            digits_after += 1;
            i += 1;
        }
    }
    if digits_before == 0 && digits_after == 0 {
        return false;
    }
    let _ = has_dot;
    if i < bytes.len() && (bytes[i] == 'e' || bytes[i] == 'E') {
        i += 1;
        if i < bytes.len() && (bytes[i] == '+' || bytes[i] == '-') {
            i += 1;
        }
        let mut exp_digits = 0;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            exp_digits += 1;
            i += 1;
        }
        if exp_digits == 0 {
            return false;
        }
    }
    i == bytes.len()
}

fn collect_walk(ast: &Ast, out: &mut IndexSet<String>) {
    match ast {
        Ast::And(l, r) | Ast::Or(l, r) => {
            collect_walk(l, out);
            collect_walk(r, out);
        }
        Ast::IsNull(op) | Ast::IsNotNull(op) => {
            out.insert(op.clone());
        }
        Ast::Cmp {
            left,
            right,
            right_string,
            ..
        } => {
            out.insert(left.clone());
            if !*right_string && !right.is_empty() && !is_numeric_literal(right) {
                out.insert(right.clone());
            }
        }
    }
}

fn collect_factor_keys(cond: &str) -> Result<Vec<String>, String> {
    if cond.is_empty() {
        return Err("条件表达式必须是字符串".to_string());
    }
    let ast = parse_condition(cond)?;
    let mut out = IndexSet::new();
    collect_walk(&ast, &mut out);
    Ok(out.into_iter().collect())
}

#[derive(Clone, Copy, Debug)]
struct RangeOpt {
    min: Option<f64>,
    max: Option<f64>,
}

fn js_min(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a < b || (a == 0.0 && b == 0.0 && a.is_sign_negative()) {
        a
    } else {
        b
    }
}
fn js_max(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else if a > b || (a == 0.0 && b == 0.0 && a.is_sign_positive()) {
        a
    } else {
        b
    }
}

fn walk_buy_range(node: &Ast) -> Option<RangeOpt> {
    match node {
        Ast::And(l, r) => match (walk_buy_range(l), walk_buy_range(r)) {
            (None, None) => None,
            (None, Some(r)) => Some(r),
            (Some(l), None) => Some(l),
            (Some(l), Some(r)) => Some(RangeOpt {
                min: match (l.min, r.min) {
                    (None, None) => None,
                    (Some(a), None) => Some(a),
                    (None, Some(b)) => Some(b),
                    (Some(a), Some(b)) => Some(js_max(a, b)),
                },
                max: match (l.max, r.max) {
                    (None, None) => None,
                    (Some(a), None) => Some(a),
                    (None, Some(b)) => Some(b),
                    (Some(a), Some(b)) => Some(js_min(a, b)),
                },
            }),
        },
        Ast::Or(l, r) => {
            let lv = walk_buy_range(l)?;
            let rv = walk_buy_range(r)?;
            let lo = js_min(
                lv.min.unwrap_or(f64::NEG_INFINITY),
                rv.min.unwrap_or(f64::NEG_INFINITY),
            );
            let hi = js_max(
                lv.max.unwrap_or(f64::INFINITY),
                rv.max.unwrap_or(f64::INFINITY),
            );
            Some(RangeOpt {
                min: if lo.is_finite() { Some(lo) } else { None },
                max: if hi.is_finite() { Some(hi) } else { None },
            })
        }
        Ast::Cmp {
            operator,
            left,
            right,
            ..
        } => {
            let num = value_to_number(&Value::String(right.clone()));
            if !num.is_finite() {
                return None;
            }
            if left == "age" {
                if operator == "<" || operator == "<=" {
                    return Some(RangeOpt {
                        min: None,
                        max: Some(num),
                    });
                }
                if operator == ">" || operator == ">=" {
                    return Some(RangeOpt {
                        min: Some(num),
                        max: None,
                    });
                }
            }
            if left == "tokenAgeSec" {
                if operator == "<" || operator == "<=" {
                    return Some(RangeOpt {
                        min: None,
                        max: Some(num / 60.0),
                    });
                }
                if operator == ">" || operator == ">=" {
                    return Some(RangeOpt {
                        min: Some(num / 60.0),
                        max: None,
                    });
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_buy_range(cond: &str) -> Value {
    if cond.is_empty() {
        return Value::Null;
    }
    let ast = match parse_condition(cond) {
        Ok(a) => a,
        Err(_) => return Value::Null,
    };
    match walk_buy_range(&ast) {
        None => Value::Null,
        Some(r) => {
            let mut m = Map::new();
            if let Some(v) = r.min {
                m.insert("minAgeMinutes".to_string(), jsnum::encode_number(v));
            }
            if let Some(v) = r.max {
                m.insert("maxAgeMinutes".to_string(), jsnum::encode_number(v));
            }
            Value::Object(m)
        }
    }
}

#[derive(Clone, Debug)]
enum JsVal {
    Number(f64),
    Str(String),
    Bool(bool),
    Null,
    Undefined,
}

impl JsVal {
    fn is_nullish(&self) -> bool {
        matches!(self, JsVal::Null | JsVal::Undefined)
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Tri {
    True,
    False,
    Unknown,
}

// JS parseFloat prefix behavior (null if NaN).
fn js_parse_float(s: &str) -> Option<f64> {
    let t = s.trim_start();
    let chars: Vec<char> = t.chars().collect();
    let mut i = 0usize;
    if i < chars.len() && (chars[i] == '+' || chars[i] == '-') {
        i += 1;
    }
    let mut digits = 0usize;
    while i < chars.len() && chars[i].is_ascii_digit() {
        digits += 1;
        i += 1;
    }
    if i < chars.len() && chars[i] == '.' {
        i += 1;
        while i < chars.len() && chars[i].is_ascii_digit() {
            digits += 1;
            i += 1;
        }
    }
    if digits == 0 {
        return None;
    }
    let mut end = i;
    if i < chars.len() && (chars[i] == 'e' || chars[i] == 'E') {
        let mut j = i + 1;
        if j < chars.len() && (chars[j] == '+' || chars[j] == '-') {
            j += 1;
        }
        let mut exp_digits = 0;
        while j < chars.len() && chars[j].is_ascii_digit() {
            exp_digits += 1;
            j += 1;
        }
        if exp_digits > 0 {
            end = j;
        }
    }
    let sub: String = chars[..end].iter().collect();
    match value_to_number(&Value::String(sub)) {
        x if x.is_nan() => None,
        x => Some(x),
    }
}

fn tri_operand(name: &str, factors: &Map<String, Value>, known: Option<&IndexSet<String>>) -> Result<JsVal, ()> {
    if let Some(lit) = js_parse_float(name) {
        return Ok(JsVal::Number(lit));
    }
    if let Some(k) = known {
        if !k.contains(name) {
            return Err(());
        }
    }
    Ok(match factors.get(name) {
        None => JsVal::Undefined,
        Some(Value::Null) => JsVal::Null,
        Some(Value::Number(n)) => JsVal::Number(n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => JsVal::Str(s.clone()),
        Some(Value::Bool(b)) => JsVal::Bool(*b),
        Some(v) if value_is_js_undefined(v) => JsVal::Undefined,
        Some(v) => {
            if let Some(x) = strict_number_value(v) {
                JsVal::Number(x)
            } else {
                JsVal::Undefined
            }
        }
    })
}

fn strict_equal(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => x == y,
        (JsVal::Str(x), JsVal::Str(y)) => x == y,
        (JsVal::Bool(x), JsVal::Bool(y)) => x == y,
        (JsVal::Null, JsVal::Null) => true,
        (JsVal::Undefined, JsVal::Undefined) => true,
        _ => false,
    }
}

fn tri_eval(node: &Ast, factors: &Map<String, Value>, known: Option<&IndexSet<String>>) -> Tri {
    match node {
        Ast::And(l, r) => {
            let lv = tri_eval(l, factors, known);
            if lv == Tri::False {
                return Tri::False;
            }
            let rv = tri_eval(r, factors, known);
            if rv == Tri::False {
                return Tri::False;
            }
            if lv == Tri::True && rv == Tri::True {
                Tri::True
            } else {
                Tri::Unknown
            }
        }
        Ast::Or(l, r) => {
            let lv = tri_eval(l, factors, known);
            if lv == Tri::True {
                return Tri::True;
            }
            let rv = tri_eval(r, factors, known);
            if rv == Tri::True {
                return Tri::True;
            }
            if lv == Tri::False && rv == Tri::False {
                Tri::False
            } else {
                Tri::Unknown
            }
        }
        Ast::IsNull(op) => match tri_operand(op, factors, known) {
            Err(()) => Tri::Unknown,
            Ok(v) => {
                if v.is_nullish() {
                    Tri::True
                } else {
                    Tri::False
                }
            }
        },
        Ast::IsNotNull(op) => match tri_operand(op, factors, known) {
            Err(()) => Tri::Unknown,
            Ok(v) => {
                if v.is_nullish() {
                    Tri::False
                } else {
                    Tri::True
                }
            }
        },
        Ast::Cmp {
            operator,
            left,
            right,
            right_string,
        } => {
            let lv = match tri_operand(left, factors, known) {
                Err(()) => return Tri::Unknown,
                Ok(v) => v,
            };
            let rv = if *right_string {
                JsVal::Str(right.clone())
            } else {
                match tri_operand(right, factors, known) {
                    Err(()) => return Tri::Unknown,
                    Ok(v) => v,
                }
            };
            if lv.is_nullish() || rv.is_nullish() {
                return Tri::False;
            }
            let is_eq_op = matches!(operator.as_str(), "==" | "=" | "!=");
            if !is_eq_op
                && (matches!(lv, JsVal::Str(_)) || matches!(rv, JsVal::Str(_)))
            {
                return Tri::False;
            }
            let res = match operator.as_str() {
                ">" => match (&lv, &rv) {
                    (JsVal::Number(a), JsVal::Number(b)) => a > b,
                    (JsVal::Str(a), JsVal::Str(b)) => a > b,
                    _ => false,
                },
                "<" => match (&lv, &rv) {
                    (JsVal::Number(a), JsVal::Number(b)) => a < b,
                    (JsVal::Str(a), JsVal::Str(b)) => a < b,
                    _ => false,
                },
                ">=" => match (&lv, &rv) {
                    (JsVal::Number(a), JsVal::Number(b)) => a >= b,
                    (JsVal::Str(a), JsVal::Str(b)) => a >= b,
                    _ => false,
                },
                "<=" => match (&lv, &rv) {
                    (JsVal::Number(a), JsVal::Number(b)) => a <= b,
                    (JsVal::Str(a), JsVal::Str(b)) => a <= b,
                    _ => false,
                },
                "==" | "=" => strict_equal(&lv, &rv),
                "!=" => !strict_equal(&lv, &rv),
                _ => false,
            };
            if res {
                Tri::True
            } else {
                Tri::False
            }
        }
    }
}

fn evaluate_tri(node: &Ast, factors: &Map<String, Value>, known: Option<&IndexSet<String>>) -> Tri {
    tri_eval(node, factors, known)
}

// ─────────────────────── metadata validation ───────────────────────

struct FixtureMeta {
    scope: String,
    requires: Vec<String>,
    independent_ids: IndexSet<String>,
    integration_ids: IndexSet<String>,
    js_only_ids: IndexSet<String>,
}

fn parse_string_set(v: Option<&Value>, name: &str, field: &str) -> Result<IndexSet<String>, String> {
    match v {
        None => Ok(IndexSet::new()),
        Some(Value::Array(arr)) => {
            let mut out = IndexSet::new();
            for item in arr {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("{}: {} entry not string", name, field))?;
                if !out.insert(s.to_string()) {
                    return Err(format!("{}: {} duplicate {:?}", name, field, s));
                }
            }
            Ok(out)
        }
        Some(_) => Err(format!("{}: {} not array", name, field)),
    }
}

fn rust_key_universe_sorted() -> (Vec<String>, String) {
    let shared = Arc::new(Mutex::new(SharedFaState::default()));
    let mut fa = FactorAggregator::new_simple(FaConfig::default(), shared);
    let keys = fa.get_factor_keys(1_700_000_000_000.0);
    let mut sorted: Vec<String> = keys.iter().cloned().collect();
    sorted.sort();
    let sha = sha256_hex(sorted.join("\n").as_bytes());
    (sorted, sha)
}

fn validate_fixture_meta(
    def: &Value,
    stem: &str,
    file_name: &str,
    text: &str,
) -> Result<FixtureMeta, String> {
    let name = format!("{} ({})", stem, file_name);
    if def.get("schemaVersion").and_then(|v| v.as_i64()) != Some(1) {
        return Err(format!("{}: schemaVersion != 1", name));
    }
    if def.get("fixtureId").and_then(|v| v.as_str()) != Some(stem) {
        return Err(format!("{}: fixtureId != filename stem", name));
    }
    if def.get("slice").and_then(|v| v.as_str()) != Some("M1-T4i") {
        return Err(format!("{}: slice != M1-T4i", name));
    }
    if def.get("file").and_then(|v| v.as_str()) != Some(file_name) {
        return Err(format!("{}: file != filename", name));
    }
    if def.get("module").and_then(|v| v.as_str()) != Some("richer-fa::t4i") {
        return Err(format!("{}: module != richer-fa::t4i", name));
    }
    if def.get("baselineCommit").and_then(|v| v.as_str()) != Some(BASELINE_COMMIT) {
        return Err(format!("{}: baselineCommit mismatch", name));
    }
    if def.get("generatedBy").and_then(|v| v.as_str()) != Some(GENERATED_BY) {
        return Err(format!("{}: generatedBy mismatch", name));
    }
    if def.get("nodeVersion").and_then(|v| v.as_str()).map(|s| s.is_empty()).unwrap_or(true) {
        return Err(format!("{}: missing nodeVersion", name));
    }
    let src = def
        .get("sourceSha256")
        .and_then(|v| v.as_object())
        .ok_or_else(|| format!("{}: sourceSha256 not object", name))?;
    if src.len() != EXPECTED_SOURCE_SHA256.len() {
        return Err(format!("{}: sourceSha256 key count mismatch", name));
    }
    for (path, sha) in EXPECTED_SOURCE_SHA256 {
        match src.get(path).and_then(|v| v.as_str()) {
            Some(s) if s == sha => {}
            _ => return Err(format!("{}: sourceSha256 mismatch for {}", name, path)),
        }
    }
    // fixtureSha256 recompute from raw text (serializer-stable JSON.stringify 2-space).
    let sha_recorded = def
        .get("fixtureSha256")
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("{}: missing fixtureSha256", name))?;
    if sha_recorded.len() != 64 || !sha_recorded.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("{}: fixtureSha256 not 64 hex", name));
    }
    let key_pos = text
        .rfind("\"fixtureSha256\"")
        .ok_or_else(|| format!("{}: fixtureSha256 not in text", name))?;
    let line_start = text[..key_pos]
        .rfind('\n')
        .map(|i| i + 1)
        .unwrap_or(0);
    let before = &text[..line_start];
    let before_trimmed = before
        .strip_suffix(",\n")
        .ok_or_else(|| format!("{}: unexpected fixtureSha256 layout", name))?;
    let body = format!("{}\n}}", before_trimmed);
    if sha256_hex(body.as_bytes()) != sha_recorded {
        return Err(format!("{}: fixtureSha256 does not match file body", name));
    }
    for bad in ["/Users/", "/var/folders", "/home/", "__TMP__"] {
        if text.contains(bad) {
            return Err(format!("{}: path leak {}", name, bad));
        }
    }

    let scope = def
        .get("scope")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    if !matches!(scope.as_str(), "independent" | "both" | "integration") {
        return Err(format!("{}: invalid scope {:?}", name, scope));
    }
    let requires = match def.get("requires") {
        Some(Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("{}: requires entry not string", name))?;
                if !KNOWN_PREREQS.contains(&s) {
                    return Err(format!("{}: unknown requires {:?}", name, s));
                }
                if out.iter().any(|x| x == s) {
                    return Err(format!("{}: duplicate requires {:?}", name, s));
                }
                if !matches!(s, "T4a" | "T4b" | "T4c" | "T4d" | "T4e" | "T4f" | "T4g" | "T4h") {
                    return Err(format!("{}: requires {:?} not landed", name, s));
                }
                out.push(s.to_string());
            }
            out
        }
        Some(_) => return Err(format!("{}: requires not array", name)),
        None => return Err(format!("{}: requires missing", name)),
    };

    let expect_ids = parse_string_set(def.get("expectIds"), &name, "expectIds")?;
    let expect_obj = def
        .get("expect")
        .and_then(|v| v.as_object())
        .ok_or_else(|| format!("{}: expect missing", name))?;
    let expect_keys: IndexSet<String> = expect_obj.keys().cloned().collect();
    if expect_keys != expect_ids {
        return Err(format!("{}: expect keys != expectIds", name));
    }
    let js_only_ids = parse_string_set(def.get("jsOnlyExpectIds"), &name, "jsOnlyExpectIds")?;
    for id in &js_only_ids {
        if !expect_ids.contains(id) {
            return Err(format!("{}: jsOnlyExpectIds {} not in expectIds", name, id));
        }
    }
    let ops = def
        .get("ops")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("{}: ops missing", name))?;
    if ops.is_empty() {
        return Err(format!("{}: ops empty", name));
    }
    let mut from_ops: IndexSet<String> = IndexSet::new();
    for op in ops {
        let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
        if kind.is_empty() {
            return Err(format!("{}: op missing name", name));
        }
        let is_js_only = matches!(op.get("jsOnly"), Some(Value::Bool(true)));
        if let Some(id) = op.get("expectId").and_then(|v| v.as_str()) {
            if !from_ops.insert(id.to_string()) {
                return Err(format!("{}: duplicate op expectId {}", name, id));
            }
            if is_js_only && !js_only_ids.contains(id) {
                return Err(format!(
                    "{}: jsOnly op {} not in jsOnlyExpectIds",
                    name, id
                ));
            }
            if !is_js_only && js_only_ids.contains(id) {
                return Err(format!(
                    "{}: expectId {} in jsOnlyExpectIds but op not jsOnly",
                    name, id
                ));
            }
        } else if is_js_only {
            return Err(format!("{}: jsOnly op without expectId", name));
        }
    }
    if from_ops != expect_ids {
        return Err(format!("{}: op expectIds != expectIds", name));
    }

    let seg = def
        .get("segmentExpectIds")
        .and_then(|v| v.as_object())
        .ok_or_else(|| format!("{}: segmentExpectIds missing", name))?;
    for k in seg.keys() {
        if k != "independent" && k != "integration" {
            return Err(format!("{}: unknown segmentExpectIds key {}", name, k));
        }
    }
    let independent_ids = parse_string_set(seg.get("independent"), &name, "segmentExpectIds.independent")?;
    let integration_ids = parse_string_set(seg.get("integration"), &name, "segmentExpectIds.integration")?;
    let mut seg_all: IndexSet<String> = independent_ids.clone();
    for id in &integration_ids {
        if !seg_all.insert(id.clone()) {
            return Err(format!("{}: segmentExpectIds duplicate {}", name, id));
        }
    }
    if seg_all != expect_ids {
        return Err(format!("{}: segmentExpectIds partition != expectIds", name));
    }
    if scope == "independent" && !integration_ids.is_empty() {
        return Err(format!("{}: independent scope has integration ids", name));
    }
    if scope == "integration" && !independent_ids.is_empty() {
        return Err(format!("{}: integration scope has independent ids", name));
    }
    if scope == "both" && (independent_ids.is_empty() || integration_ids.is_empty()) {
        return Err(format!("{}: both scope needs both segments non-empty", name));
    }

    let events = def
        .get("events")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("{}: events missing", name))?;
    let ev_count = def
        .get("eventsExpectCount")
        .and_then(|v| v.as_i64())
        .ok_or_else(|| format!("{}: eventsExpectCount missing", name))?;
    if events.len() as i64 != ev_count {
        return Err(format!("{}: events length != eventsExpectCount", name));
    }
    for (i, ev) in events.iter().enumerate() {
        let obj = ev
            .as_object()
            .ok_or_else(|| format!("{}: event[{}] not object", name, i))?;
        if obj.get("name").and_then(|v| v.as_str()) != Some("factorsUpdated") {
            return Err(format!("{}: event[{}] name != factorsUpdated", name, i));
        }
        if !obj.get("instance").map(|v| v.is_string()).unwrap_or(false) {
            return Err(format!("{}: event[{}] instance missing", name, i));
        }
        if !obj.get("tokenAddress").map(|v| v.is_string()).unwrap_or(false) {
            return Err(format!("{}: event[{}] tokenAddress missing", name, i));
        }
        let fk = obj
            .get("factorsKeyCount")
            .and_then(|v| v.as_i64())
            .ok_or_else(|| format!("{}: event[{}] factorsKeyCount missing", name, i))?;
        let fobj = obj
            .get("factors")
            .and_then(|v| v.as_object())
            .ok_or_else(|| format!("{}: event[{}] factors not object", name, i))?;
        let key_set_sorted = fobj
            .get("keySetSorted")
            .and_then(|v| v.as_array())
            .ok_or_else(|| format!("{}: event[{}] keySetSorted missing", name, i))?;
        let own: Vec<String> = fobj
            .keys()
            .filter(|k| k.as_str() != "keySetSorted")
            .cloned()
            .collect();
        let mut own_sorted = own.clone();
        own_sorted.sort();
        let ks: Vec<String> = key_set_sorted
            .iter()
            .map(|x| x.as_str().unwrap_or("").to_string())
            .collect();
        if ks != own_sorted {
            return Err(format!("{}: event[{}] keySetSorted mismatch", name, i));
        }
        if fk as usize != own.len() {
            return Err(format!("{}: event[{}] factorsKeyCount mismatch", name, i));
        }
    }

    let proj = def
        .get("projection")
        .and_then(|v| v.as_object())
        .ok_or_else(|| format!("{}: projection missing", name))?;
    if proj.get("slice").and_then(|v| v.as_str()) != Some("M1-T4i")
        || proj.get("mode").and_then(|v| v.as_str()) != Some("cross-slice")
    {
        return Err(format!("{}: projection slice/mode invalid", name));
    }
    if proj.get("sliceKeys").and_then(|v| v.as_array()).map(|a| a.len()) != Some(0) {
        return Err(format!("{}: projection.sliceKeys must be []", name));
    }
    if proj.get("sliceKeyCount").and_then(|v| v.as_i64()) != Some(0) {
        return Err(format!("{}: projection.sliceKeyCount must be 0", name));
    }
    if proj.get("sliceKeySha256").and_then(|v| v.as_str()) != Some(EMPTY_KEYS_SHA256) {
        return Err(format!("{}: projection.sliceKeySha256 mismatch", name));
    }
    if proj.get("fullFactorsProjected").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!("{}: projection.fullFactorsProjected must be true", name));
    }
    if proj.get("resultProjection").and_then(|v| v.as_str()) != Some("all-own-keys+keySetSorted") {
        return Err(format!("{}: projection.resultProjection mismatch", name));
    }
    if proj.get("keyUniverse").and_then(|v| v.as_str()) != Some("ALL_FACTOR_KEYS(490)") {
        return Err(format!("{}: projection.keyUniverse mismatch", name));
    }
    if proj.get("projectionKeyCount").and_then(|v| v.as_i64()) != Some(490) {
        return Err(format!("{}: projection.projectionKeyCount != 490", name));
    }
    if proj.get("projectionKeySha256").and_then(|v| v.as_str()) != Some(FULL_KEYS_SHA256) {
        return Err(format!("{}: projection.projectionKeySha256 mismatch", name));
    }
    if proj.get("factorKeysProjection").and_then(|v| v.as_str()) != Some("all(490)") {
        return Err(format!("{}: projection.factorKeysProjection mismatch", name));
    }
    if proj.get("expectIds") != def.get("expectIds") {
        return Err(format!("{}: projection.expectIds != expectIds", name));
    }
    let proj_keys: Vec<String> = proj
        .get("projectionKeys")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("{}: projectionKeys missing", name))?
        .iter()
        .map(|x| {
            x.as_str()
                .map(|s| s.to_string())
                .ok_or_else(|| format!("{}: projectionKeys entry not string", name))
        })
        .collect::<Result<_, _>>()?;
    let (rust_keys, rust_sha) = rust_key_universe_sorted();
    if rust_keys.len() != ALL_FACTOR_KEYS_COUNT || rust_sha != ALL_FACTOR_KEYS_SHA256 {
        return Err(format!(
            "{}: Rust key universe drift ({} keys, sha {})",
            name, rust_keys.len(), rust_sha
        ));
    }
    if proj_keys != rust_keys {
        return Err(format!("{}: projectionKeys != Rust 490-key universe", name));
    }

    // jsOracle internal consistency
    if let Some(oracle) = def.get("jsOracle") {
        let o = oracle
            .as_object()
            .ok_or_else(|| format!("{}: jsOracle not object", name))?;
        let arr = o
            .get("getFactorKeys")
            .and_then(|v| v.as_array())
            .ok_or_else(|| format!("{}: jsOracle.getFactorKeys not array", name))?;
        for item in arr {
            let obj = item
                .as_object()
                .ok_or_else(|| format!("{}: jsOracle entry not object", name))?;
            let count = obj
                .get("fullKeyCount")
                .and_then(|v| value_to_opt_f64(Some(v)))
                .ok_or_else(|| format!("{}: jsOracle fullKeyCount missing", name))?;
            let sha = obj
                .get("fullKeysSha256")
                .and_then(|v| v.as_str())
                .ok_or_else(|| format!("{}: jsOracle fullKeysSha256 missing", name))?;
            if let Some(list) = obj.get("fullKeysSorted") {
                let arr: Vec<String> = list
                    .as_array()
                    .ok_or_else(|| format!("{}: fullKeysSorted not array", name))?
                    .iter()
                    .map(|x| x.as_str().unwrap_or("").to_string())
                    .collect();
                if arr.len() as f64 != count {
                    return Err(format!("{}: fullKeysSorted length mismatch", name));
                }
                for i in 1..arr.len() {
                    if !(arr[i - 1] < arr[i]) {
                        return Err(format!("{}: fullKeysSorted not strictly sorted", name));
                    }
                }
                if sha256_hex(arr.join("\n").as_bytes()) != sha {
                    return Err(format!("{}: fullKeysSorted sha mismatch", name));
                }
            }
            if let Some(list) = obj.get("fullKeysInsertionOrder") {
                let arr: Vec<String> = list
                    .as_array()
                    .ok_or_else(|| format!("{}: fullKeysInsertionOrder not array", name))?
                    .iter()
                    .map(|x| x.as_str().unwrap_or("").to_string())
                    .collect();
                if arr.len() as f64 != count {
                    return Err(format!("{}: fullKeysInsertionOrder length mismatch", name));
                }
                let mut s = arr.clone();
                s.sort();
                if sha256_hex(s.join("\n").as_bytes()) != sha {
                    return Err(format!("{}: fullKeysInsertionOrder sha mismatch", name));
                }
            }
        }
    } else if stem == "fa-t4i-keys-001" {
        return Err(format!("{}: keys fixture must contain jsOracle", name));
    }

    Ok(FixtureMeta {
        scope,
        requires,
        independent_ids,
        integration_ids,
        js_only_ids,
    })
}

fn validate_js_only_expect(def: &Value, meta: &FixtureMeta, name: &str) -> Result<(), String> {
    let expect = def
        .get("expect")
        .and_then(|v| v.as_object())
        .ok_or_else(|| format!("{}: expect missing", name))?;
    for id in &meta.js_only_ids {
        // T4i jsOnly expectations are JS-boundary quirks: either null (no-state
        // non-iterable returns null before neededKeys parsing), a $jsThrow, or
        // the 'abc' per-character key quirk. Validate the declared shape exists.
        if !expect.contains_key(id) {
            return Err(format!("{}: jsOnly expect {} missing", name, id));
        }
    }
    Ok(())
}

fn run_fixture_file(path: &Path, integration: bool) -> Result<(usize, usize), String> {
    let file_name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let text = fs::read_to_string(path).map_err(|e| format!("{}: read: {}", file_name, e))?;
    let def: Value =
        serde_json::from_str(&text).map_err(|e| format!("{}: parse: {}", file_name, e))?;
    let meta = validate_fixture_meta(&def, &stem, &file_name, &text)?;
    validate_js_only_expect(&def, &meta, &file_name)?;

    let run_full = match meta.scope.as_str() {
        "independent" => true,
        "both" | "integration" => integration,
        _ => false,
    };
    if !run_full {
        return Ok((0, 1));
    }

    let tmp = TempDir::new();
    let harness =
        Harness::new(&def, tmp).map_err(|e| format!("{}: init: {}", file_name, e.message))?;
    let (expect_actual, events_actual, oracle_actual) = harness
        .run(&def)
        .map_err(|e| format!("{}: run: {}", file_name, e.message))?;

    // Compare expect (jsOnly skipped on both sides).
    let mut expect_js = def.get("expect").cloned().unwrap_or(Value::Null);
    let mut expect_rust = expect_actual;
    if let Some(map) = expect_js.as_object_mut() {
        for id in &meta.js_only_ids {
            map.remove(id);
        }
    }
    for id in &meta.js_only_ids {
        expect_rust.remove(id);
    }
    let actual_val = Value::Object(expect_rust);
    let opts = CompareOptions {
        float_abs_tol: 1e-9,
        float_rel_tol: 1e-9,
        max_diffs: 40,
    };
    let diffs = compare_json(&expect_js, &actual_val, &opts);
    if !diffs.is_empty() {
        let mut msg = format!("{}: expect diffs ({}):", file_name, diffs.len());
        for d in diffs.iter().take(15) {
            msg.push_str(&format!(
                "\n  {} [{}] js={:?} rust={:?}",
                d.path, d.reason, d.js, d.rust
            ));
        }
        return Err(msg);
    }

    // jsOracle vs Rust getFactorKeys records.
    let declared_oracle: Vec<(String, usize, String, Option<Vec<String>>)> =
        if let Some(oracle) = def.get("jsOracle") {
            let arr = oracle
                .get("getFactorKeys")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let mut out = Vec::new();
            for item in arr {
                let id = item
                    .get("expectId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let count = item
                    .get("fullKeyCount")
                    .and_then(|v| value_to_opt_f64(Some(v)))
                    .unwrap_or(0.0) as usize;
                let sha = item
                    .get("fullKeysSha256")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let sorted = item.get("fullKeysSorted").and_then(|v| v.as_array()).map(|a| {
                    a.iter()
                        .map(|x| x.as_str().unwrap_or("").to_string())
                        .collect::<Vec<String>>()
                });
                out.push((id, count, sha, sorted));
            }
            out
        } else {
            Vec::new()
        };
    if !declared_oracle.is_empty() {
        if declared_oracle.len() != oracle_actual.len() {
            return Err(format!(
                "{}: jsOracle count {} != Rust getFactorKeys calls {}",
                file_name,
                declared_oracle.len(),
                oracle_actual.len()
            ));
        }
        for (i, (id, count, sha, sorted)) in declared_oracle.iter().enumerate() {
            let rec = &oracle_actual[i];
            if rec.expect_id != *id {
                return Err(format!(
                    "{}: jsOracle[{}] expectId {} != {}",
                    file_name, i, id, rec.expect_id
                ));
            }
            if rec.full_key_count != *count {
                return Err(format!(
                    "{}: jsOracle[{}] count {} != Rust {}",
                    file_name, i, count, rec.full_key_count
                ));
            }
            if rec.full_keys_sha256 != *sha {
                return Err(format!(
                    "{}: jsOracle[{}] sha {} != Rust {}",
                    file_name, i, sha, rec.full_keys_sha256
                ));
            }
            if let Some(sorted) = sorted {
                if *sorted != rec.full_keys_sorted {
                    return Err(format!(
                        "{}: jsOracle[{}] fullKeysSorted mismatch",
                        file_name, i
                    ));
                }
            }
        }
    }
    // Keys fixture: oracle must contain insertion order for every call.
    if stem == "fa-t4i-keys-001" {
        for rec in &oracle_actual {
            if rec.full_keys_insertion_order.len() != rec.full_key_count {
                return Err(format!(
                    "{}: keys fixture oracle insertion order corrupted",
                    file_name
                ));
            }
        }
    }

    // Compare events.
    let events_js = def
        .get("events")
        .cloned()
        .unwrap_or(Value::Array(Vec::new()));
    let events_rust = Value::Array(events_actual);
    let ev_diffs = compare_json(&events_js, &events_rust, &opts);
    if !ev_diffs.is_empty() {
        let mut msg = format!("{}: events diffs ({}):", file_name, ev_diffs.len());
        for d in ev_diffs.iter().take(12) {
            msg.push_str(&format!(
                "\n  {} [{}] js={:?} rust={:?}",
                d.path, d.reason, d.js, d.rust
            ));
        }
        return Err(msg);
    }
    Ok((1, 0))
}

fn fixture_files() -> Vec<PathBuf> {
    let dir = fixture_dir();
    assert!(
        dir.is_dir(),
        "T4i fixtures dir missing ({:?}); fixtures must exist (no silent skip)",
        dir
    );
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("read fixture dir")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "json").unwrap_or(false))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no T4i fixtures found in {:?}", dir);
    files
}

#[test]
fn t4i_all_fixtures_parity() {
    let files = fixture_files();
    let integration = integration_enabled();
    let mut failures = Vec::new();
    let mut passed = 0usize;
    let mut pending = Vec::new();
    for f in &files {
        match run_fixture_file(f, integration) {
            Ok((1, _)) => passed += 1,
            Ok((_, pending_n)) => {
                if pending_n > 0 {
                    pending.push(
                        f.file_name()
                            .map(|s| s.to_string_lossy().to_string())
                            .unwrap_or_default(),
                    );
                }
            }
            Err(e) => failures.push(e),
        }
    }
    if !pending.is_empty() {
        eprintln!(
            "T4i integration fixtures pending: {} ({}) — set T4I_INTEGRATION=1 to run",
            pending.len(),
            pending.join(", ")
        );
    }
    if !failures.is_empty() {
        panic!(
            "T4i fixtures: {}/{} passed, {} pending integration, failures:\n{}",
            passed,
            files.len(),
            pending.len(),
            failures.join("\n")
        );
    }
    eprintln!(
        "T4i fixtures: {}/{} PASS ({} pending integration, T4I_INTEGRATION={})",
        passed,
        files.len(),
        pending.len(),
        integration
    );
    assert!(
        integration || pending.is_empty(),
        "pending fixtures without integration env"
    );
}

#[test]
fn t4i_fixture_metadata_and_keys_integrity() {
    let files = fixture_files();
    // Constant list checks (no fixture dependency).
    assert_eq!(SUBSET_FAST_KEYS.len(), 176);
    assert_eq!(TRIGGER_CHEAP_KEYS.len(), 108);
    assert_eq!(ORGANIC_SHAPE_DEPENDENCY_KEYS.len(), 12);
    assert_eq!(ALL_FACTOR_KEYS_COUNT, 490);
    let uniq = |arr: &[&str]| {
        let s: IndexSet<&str> = arr.iter().copied().collect();
        s.len() == arr.len()
    };
    assert!(uniq(&SUBSET_FAST_KEYS));
    assert!(uniq(&TRIGGER_CHEAP_KEYS));
    assert!(uniq(&ORGANIC_SHAPE_DEPENDENCY_KEYS));
    let sha_sorted = |arr: &[&str]| {
        let mut v: Vec<String> = arr.iter().map(|s| (*s).to_string()).collect();
        v.sort();
        sha256_hex(v.join("\n").as_bytes())
    };
    assert_eq!(sha_sorted(&SUBSET_FAST_KEYS), SUBSET_FAST_KEYS_SHA256);
    assert_eq!(sha_sorted(&TRIGGER_CHEAP_KEYS), TRIGGER_CHEAP_KEYS_SHA256);
    assert_eq!(
        sha_sorted(&ORGANIC_SHAPE_DEPENDENCY_KEYS),
        ORGANIC_SHAPE_DEPENDENCY_KEYS_SHA256
    );
    let fast_set: IndexSet<&str> = SUBSET_FAST_KEYS.iter().copied().collect();
    for k in TRIGGER_CHEAP_KEYS.iter().chain(ORGANIC_SHAPE_DEPENDENCY_KEYS.iter()) {
        assert!(fast_set.contains(k), "{} not in fast list", k);
    }
    let cheap = TRIGGER_CHEAP_KEYS.iter().copied().collect::<IndexSet<_>>();
    let organic: IndexSet<&str> = ORGANIC_SHAPE_DEPENDENCY_KEYS.iter().copied().collect();
    let union_count = cheap.union(&organic).count();
    assert_eq!(union_count, 110);
    let inter = cheap.intersection(&organic).count();
    assert_eq!(inter, 10);

    // Slice key partition (9 slices union = 490, pairwise disjoint).
    let slices: [(&str, &[&str]); 8] = [
        ("T4a", &T4A_KEYS),
        ("T4b", &T4B_KEYS),
        ("T4c", &T4C_KEYS),
        ("T4d", &T4D_KEYS),
        ("T4e", &T4E_KEYS),
        ("T4f", &T4F_KEYS),
        ("T4g", &T4G_KEYS),
        ("T4h", &T4H_KEYS),
    ];
    let mut union: IndexSet<String> = IndexSet::new();
    for (i, (n1, a)) in slices.iter().enumerate() {
        for k in a.iter() {
            if !union.insert((*k).to_string()) {
                panic!("slice key collision {} in {}", k, n1);
            }
        }
        for (n2, b) in slices.iter().skip(i + 1) {
            for k in a.iter() {
                if b.contains(k) {
                    panic!("key {} shared by {} and {}", k, n1, n2);
                }
            }
        }
    }
    assert_eq!(union.len(), 490);
    let mut union_sorted: Vec<String> = union.iter().cloned().collect();
    union_sorted.sort();
    assert_eq!(sha256_hex(union_sorted.join("\n").as_bytes()), FULL_KEYS_SHA256);
    let (rust_keys, rust_sha) = rust_key_universe_sorted();
    assert_eq!(rust_keys.len(), 490);
    assert_eq!(rust_sha, FULL_KEYS_SHA256);
    assert_eq!(rust_keys, union_sorted);

    // Validate every fixture's metadata and declared jsOnly conventions.
    let mut scopes = IndexMap::new();
    for f in &files {
        let file_name = f
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let stem = f
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let text = fs::read_to_string(f).expect("read fixture");
        let def: Value = serde_json::from_str(&text).expect("parse fixture");
        let meta = validate_fixture_meta(&def, &stem, &file_name, &text)
            .unwrap_or_else(|e| panic!("{}", e));
        validate_js_only_expect(&def, &meta, &file_name)
            .unwrap_or_else(|e| panic!("{}", e));
        // requires must be prior slices only and non-empty where fixture declares.
        assert!(!meta.requires.is_empty(), "{} requires empty", file_name);
        *scopes.entry(meta.scope.clone()).or_insert(0usize) += 1;
        let _ = meta.independent_ids.len();
        let _ = meta.integration_ids.len();
    }
    assert!(scopes.get("independent").copied().unwrap_or(0) > 0);
}
