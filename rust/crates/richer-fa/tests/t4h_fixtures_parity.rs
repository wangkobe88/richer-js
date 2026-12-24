//! M1-T4h JS↔Rust fixture parity: runs every `rust/fixtures/fa/t4h/*.json`
//! fixture through the same op script as the JS harness and compares expected
//! values + emitted events (projection = T4H 67 keys ∪ fixture integrationKeys)
//! with `compare`.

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
use richer_fa::flap_p0::js_dirname;
use richer_fa::prefilter::parse_age_ranges;
use richer_fa::util::{
    value_is_js_undefined, value_is_nullish, value_string_opt, value_strict_number_opt,
    value_to_number, value_to_opt_f64, value_truthy,
};
use richer_core::fa_shared_constants::{BurstCooldownConfig, BURST_COOLDOWN_DEFAULTS};
use richer_fa::{
    cls_tracks, dip, epr, market, mm_shape, organic, post_peak,
    FaConfig, FaError, FaLogger, FaTick, FactorAggregator, FactorMap, FactorValue, FlapFitTick,
    ProcessOptions, SharedFaState, TokenInfo, T4E_KEYS, T4F_KEYS, T4H_KEYS, T4H_KEY_HASH,
};
use richer_fa::types::{BuyState, EntryPremiseInput, JsOptF64, PremiseArg};
use richer_fa::rosters::{self, RosterStub};
use richer_fa::types::{DumpBest, JsKey, SmartPosEv, SmartPosPeak, SmartPosState, TimeMs};
use richer_fa::util::{decode_map_entries, decode_string_set};
use serde_json::{Map, Value};

static TEMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

struct TempDir {
    path: PathBuf,
}
impl TempDir {
    fn new() -> Self {
        let n = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
        let path = std::env::temp_dir().join(format!(
            "fa-t4a-rs-{}-{}",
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

struct InstanceRec {
    fa: FactorAggregator,
    clock_now_ms: f64,
    warnings: Rc<RefCell<Vec<String>>>,
    epoch: u64,
}

struct Harness {
    shared: Arc<Mutex<SharedFaState>>,
    instances: IndexMap<String, InstanceRec>,
    active: String,
    epoch: u64,
    projection_keys: Vec<String>,
    default_config: FaConfig,
    default_clock: f64,
    tmp_dir: TempDir,
    expect: Map<String, Value>,
    events: Vec<Value>,
    repo_roster_dir: String,
    fake_roster_dir: Option<String>,
    fs_stubs: IndexMap<String, RosterStub>,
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

fn factor_value_to_json(fv: &FactorValue) -> Value {
    match fv {
        FactorValue::Number(x) => jsnum::encode_number(*x),
        FactorValue::Bool(b) => Value::Bool(*b),
        FactorValue::Str(s) => Value::String((*s).to_string()),
        FactorValue::StrOwned(s) => Value::String(s.clone()),
        FactorValue::Null => Value::Null,
        FactorValue::Undefined => jsnum::encode_value(&jsnum::JsValue::Undefined),
    }
}


fn has_own(op: &Value, key: &str) -> bool {
    op.as_object().map_or(false, |m| m.contains_key(key))
}

fn js_number_arg(v: &Value) -> f64 {
    match v {
        Value::Null => 0.0,
        x if value_is_js_undefined(x) => f64::NAN,
        other => value_to_number(other),
    }
}

fn decode_factor_value_json(v: &Value) -> FactorValue {
    match v {
        Value::Number(n) => FactorValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => FactorValue::StrOwned(s.clone()),
        Value::Null => FactorValue::Null,
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
            let x = match m.get("$jsNumber").and_then(|x| x.as_str()) {
                Some("NaN") => f64::NAN,
                Some("Infinity") => f64::INFINITY,
                Some("-Infinity") => f64::NEG_INFINITY,
                Some("-0") => -0.0,
                Some(other) => jsnum::string_to_number(other),
                None => f64::NAN,
            };
            FactorValue::Number(x)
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

fn parse_chain_key_json(v: &Value) -> Option<epr::EprChainKey> {
    let obj = match v.as_object() {
        Some(m) => m,
        None => return None,
    };
    let bn = match obj.get("bn") {
        None => None,
        Some(x) if value_is_nullish(x) => None,
        Some(x) => Some(value_to_number(x)),
    };
    let li = match obj.get("li") {
        None => None,
        Some(x) if value_is_nullish(x) => None,
        Some(x) => Some(value_to_number(x)),
    };
    let ts = obj.get("ts").map(js_number_arg).unwrap_or(f64::NAN);
    let seq = obj
        .get("seq")
        .map(|x| js_number_arg(x) as i64)
        .unwrap_or(0);
    Some(epr::EprChainKey { bn, li, ts, seq })
}

fn project_factors_keys(
    factors: Option<&FactorMap>,
    keys: &[String],
    label: Option<&str>,
) -> Result<Value, HarnessError> {
    let map = match factors {
        None => return Ok(Value::Null),
        Some(m) => m,
    };
    // T4h strict projection (JS fullFactorsProjected): own-property required
    // for every projection key; undefined stays `$jsUndefined` (never omitted).
    let mut out = Map::new();
    for k in keys {
        match map.get(k.as_str()) {
            Some(fv) => {
                out.insert(k.clone(), factor_value_to_json(fv));
            }
            None => {
                let msg = match label {
                    Some(l) => format!(
                        "projectFactors({}): JS factors 缺少投影键 {}",
                        l, k
                    ),
                    None => format!("projectFactors: JS factors 缺少投影键 {}", k),
                };
                return Err(HarnessError::error(msg));
            }
        }
    }
    Ok(Value::Object(out))
}

fn projection_keys_for_op(
    op: &Value,
    default_keys: &[String],
) -> Result<Vec<String>, HarnessError> {
    match op.get("expectKeys") {
        None => Ok(default_keys.to_vec()),
        Some(Value::Array(arr)) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let s = item
                    .as_str()
                    .ok_or_else(|| HarnessError::error("[harness] op.expectKeys 须为数组"))?;
                out.push(s.to_string());
            }
            Ok(out)
        }
        Some(_) => Err(HarnessError::error("[harness] op.expectKeys 须为数组")),
    }
}

fn js_undefined_json() -> Value {
    jsnum::encode_value(&jsnum::JsValue::Undefined)
}

/// T4h snapshot channel token argument (fixture raw value -> JS Map key).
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


const T4F_EXTRA_STATE_FIELDS: &[&str] = &[
    "_positions", "_lastPositionKey", "_firstBlockBuyerBnb", "_slamRing", "_pendingBuyFire",
    "_boughtByPointType", "_entryActTotalBnb30s", "_entryWeakZhuangShape", "_entryPremise",
    "_lastExitKind", "_lastExitAt", "_rebought", "_lastExitWeakZhuang", "_bcRing", "_bcArm",
    "_maxEqualBundleWallets", "_bundleCountingSince", "_entryBundleBuyClusters",
    "_entryBundlePairMinGapSec", "_bundleClusterTs", "_walletEvents", "_activityEvents",
    "_walletNetTokens", "_rtWalletBuyTok", "_rtWalletSellTok", "_sbEqBnbPairCount",
    "_famousNearLaunchBuys", "_famousNearLaunchBuyBnb", "_famousLaunchZoneBuyBnb",
    "_famousLaunchZoneSellBnb", "_entrySmallSellBlocks", "_entrySmallSellBundleCandidateBlocks",
    "_walletFirstBuyBlock", "_entrySmallSellBundlePruneAt", "holderCount", "currentPriceBnb",
    "lastImpliedBnbUsd", "_relPriceBnb", "createdAtMs", "totalSupply", "firstBlockNumber",
];

const T4G_EXTRA_STATE_FIELDS: &[&str] = &[
    "_secVol", "_postPeakBuyBnb", "_postPeakBuyCnt", "_postPeakSmallBuyBnb08",
    "_postPeakSmallBuyCnt10", "_dipHighDeque", "_dipState", "_dipLastTriggerTs",
    "_shakeoutState", "_mmShapeBrokenSinceMs", "_mmShapeLastEvalMs",
    "_mmShapeStrictBrokenSinceMs", "_mmShapeStrictLastEvalMs",
    "_organicShapeLastMs", "_organicShapeLastEvalMs",
    "_eprHasPeak", "_eprPeakPrice", "_eprPeakAt", "_eprPeakSeq", "_eprPeakKey",
    "_eprPostPeakLow", "_eprPostPeakLowAt", "_eprRowSeq", "_eprCumBuy", "_eprCumSell",
    "_eprRelDeque", "_eprUpLegNetBnb", "_eprPendingWallet", "_eprPendingCount",
    "_eprWalletNet", "_eprWalletFirstBuyKey", "_eprWaveMembers", "_eprWaveBuyerCount",
    "_eprWaveStillLongCount", "_eprPendingHeap",
    "_clsTicks", "_relHighestPriceUsd", "_afterFirst9sPeakPriceBnb",
    "_runningMinAfterFirst9sBnb", "_beforeFirst9sPeakMinBnb", "_afterFirst9sReliableCount",
    "_lastBigTickAt",
];

fn t4g_default_state_fields() -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for f in richer_fa::encode::DEFAULT_STATE_FIELDS
        .iter()
        .chain(T4G_EXTRA_STATE_FIELDS.iter())
    {
        if !out.iter().any(|x| x == f) {
            out.push((*f).to_string());
        }
    }
    out
}

fn js_undefined() -> Value {
    jsnum::encode_value(&jsnum::JsValue::Undefined)
}

fn opt_num_json(v: Option<f64>) -> Value {
    match v {
        Some(x) => jsnum::encode_number(x),
        None => Value::Null,
    }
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

fn js_stringify_serde(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => (if *b { "true" } else { "false" }).to_string(),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                i.to_string()
            } else if let Some(u) = n.as_u64() {
                u.to_string()
            } else if let Some(f) = n.as_f64() {
                jsnum::json_stringify_number(f)
            } else {
                "null".to_string()
            }
        }
        Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        Value::Array(items) => {
            let parts: Vec<String> = items.iter().map(js_stringify_serde).collect();
            format!("[{}]", parts.join(","))
        }
        Value::Object(m) => {
            let parts: Vec<String> = m
                .iter()
                .map(|(k, val)| {
                    format!(
                        "{}:{}",
                        serde_json::to_string(k).unwrap_or_else(|_| "\"\"".to_string()),
                        js_stringify_serde(val)
                    )
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

fn set_result_value(set: &IndexSet<String>) -> Value {
    let mut sorted: Vec<String> = set.iter().cloned().collect();
    sorted.sort();
    let mut m = Map::new();
    m.insert("isNull".to_string(), Value::Bool(false));
    m.insert("kind".to_string(), Value::String("Set".to_string()));
    m.insert("size".to_string(), Value::Number((sorted.len() as i64).into()));
    m.insert(
        "sorted".to_string(),
        Value::Array(sorted.into_iter().map(Value::String).collect()),
    );
    Value::Object(m)
}

fn map_result_value(map: &IndexMap<String, String>) -> Value {
    let mut m = Map::new();
    m.insert("isNull".to_string(), Value::Bool(false));
    m.insert("kind".to_string(), Value::String("Map".to_string()));
    m.insert("size".to_string(), Value::Number((map.len() as i64).into()));
    m.insert(
        "entries".to_string(),
        Value::Array(
            map.iter()
                .map(|(k, v)| {
                    Value::Array(vec![
                        Value::String(k.clone()),
                        Value::String(v.clone()),
                    ])
                })
                .collect(),
        ),
    );
    Value::Object(m)
}

fn parse_needed_keys(op: &Value, key: &str) -> Option<IndexSet<String>> {
    match op.get(key) {
        None => None,
        Some(v) if value_is_nullish(v) => None,
        Some(Value::Array(items)) => {
            let mut out = IndexSet::new();
            for item in items {
                out.insert(jsnum::to_string_value(&jsnum::decode_value(item)));
            }
            Some(out)
        }
        Some(Value::Object(m)) if m.len() == 1 && m.get("$jsSet").is_some() => {
            let vs = decode_string_set(op.get(key).unwrap_or(&Value::Null)).unwrap_or_default();
            Some(vs.into_iter().collect())
        }
        Some(other) => {
            let mut out = IndexSet::new();
            out.insert(jsnum::to_string_value(&jsnum::decode_value(other)));
            Some(out)
        }
    }
}

fn parse_block_wallet_map(v: Option<&Value>) -> IndexMap<i64, IndexSet<String>> {
    let mut out = IndexMap::new();
    let val = match v {
        None => return out,
        Some(x) if value_is_nullish(x) => return out,
        Some(x) => x,
    };
    let entries = match decode_map_entries(val) {
        Some(e) => e,
        None => return out,
    };
    for (k, wv) in entries {
        let key = value_to_number(&k);
        if !key.is_finite() {
            continue;
        }
        let set: IndexSet<String> = if value_is_nullish(&wv) {
            IndexSet::new()
        } else {
            decode_string_set(&wv)
                .unwrap_or_default()
                .into_iter()
                .collect()
        };
        out.insert(key as i64, set);
    }
    out
}

fn parse_block_bnb_map(v: Option<&Value>) -> IndexMap<i64, f64> {
    let mut out = IndexMap::new();
    let val = match v {
        None => return out,
        Some(x) if value_is_nullish(x) => return out,
        Some(x) => x,
    };
    let entries = match decode_map_entries(val) {
        Some(e) => e,
        None => return out,
    };
    for (k, bv) in entries {
        let key = value_to_number(&k);
        if !key.is_finite() {
            continue;
        }
        out.insert(key as i64, value_to_number(&bv));
    }
    out
}

fn dump_best_json(best: &Option<DumpBest>) -> Value {
    match best {
        None => Value::Null,
        Some(b) => {
            let mut m = Map::new();
            m.insert("wallet".to_string(), Value::String(b.wallet.clone()));
            m.insert("mb".to_string(), jsnum::encode_number(b.mb));
            m.insert(
                "lastSellTs".to_string(),
                jsnum::encode_number(b.last_sell_ts),
            );
            Value::Object(m)
        }
    }
}

fn parse_smart_state(v: Option<&Value>) -> SmartPosState {
    let get = |k: &str| -> f64 {
        match v.and_then(|x| x.get(k)) {
            Some(x) => value_to_number(x),
            None => f64::NAN,
        }
    };
    SmartPosState {
        net: get("net"),
        pk: get("pk"),
        pc: get("pc"),
        bt: get("bt"),
        bb: get("bb"),
    }
}

fn encode_smart_state(s: &SmartPosState) -> Value {
    let mut m = Map::new();
    m.insert("net".to_string(), jsnum::encode_number(s.net));
    m.insert("pk".to_string(), jsnum::encode_number(s.pk));
    m.insert("pc".to_string(), jsnum::encode_number(s.pc));
    m.insert("bt".to_string(), jsnum::encode_number(s.bt));
    m.insert("bb".to_string(), jsnum::encode_number(s.bb));
    Value::Object(m)
}

fn parse_smart_ev(v: &Value) -> SmartPosEv {
    let get = |k: &str| -> f64 {
        match v.get(k) {
            Some(x) => value_to_number(x),
            None => f64::NAN,
        }
    };
    SmartPosEv {
        s: get("s"),
        d: get("d"),
        t: get("t"),
        b: get("b"),
    }
}

fn encode_smart_ev(e: &SmartPosEv) -> Value {
    let mut m = Map::new();
    m.insert("s".to_string(), jsnum::encode_number(e.s));
    m.insert("d".to_string(), jsnum::encode_number(e.d));
    m.insert("t".to_string(), jsnum::encode_number(e.t));
    m.insert("b".to_string(), jsnum::encode_number(e.b));
    Value::Object(m)
}

fn parse_smart_peak(v: &Value) -> SmartPosPeak {
    let base = match v.get("base") {
        Some(x) if !value_is_nullish(x) => parse_smart_state(Some(x)),
        _ => SmartPosState::default(),
    };
    let cur = match v.get("cur") {
        Some(x) if !value_is_nullish(x) => parse_smart_state(Some(x)),
        _ => SmartPosState::default(),
    };
    let mut evs = Vec::new();
    if let Some(Value::Array(arr)) = v.get("evs") {
        for item in arr {
            evs.push(parse_smart_ev(item));
        }
    }
    let last_seq = match v.get("lastSeq") {
        Some(x) => value_to_opt_f64(Some(x)).unwrap_or(f64::NAN),
        None => f64::NAN,
    };
    SmartPosPeak {
        base,
        cur,
        evs,
        last_seq,
    }
}

fn encode_smart_peak(p: &SmartPosPeak) -> Value {
    let mut m = Map::new();
    m.insert("base".to_string(), encode_smart_state(&p.base));
    m.insert("cur".to_string(), encode_smart_state(&p.cur));
    m.insert(
        "evs".to_string(),
        Value::Array(p.evs.iter().map(encode_smart_ev).collect()),
    );
    m.insert("lastSeq".to_string(), jsnum::encode_number(p.last_seq));
    Value::Object(m)
}

fn num_arg_or_default(op: &Value, key: &str, default: f64) -> f64 {
    match op.get(key) {
        None => default,
        Some(v) => value_to_number(v),
    }
}

fn num_arg_nan(op: &Value, key: &str) -> f64 {
    match op.get(key) {
        None => f64::NAN,
        Some(v) => value_to_number(v),
    }
}

fn bool_arg(op: &Value, key: &str) -> bool {
    match op.get(key) {
        None => false,
        Some(v) => value_truthy(v),
    }
}

fn str_arg(op: &Value, key: &str) -> String {
    match op.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) => String::new(),
        Some(v) if value_is_nullish(v) => String::new(),
        Some(other) => jsnum::to_string_value(&jsnum::decode_value(other)),
        None => String::new(),
    }
}

fn state_mut<'a>(rec: &'a mut InstanceRec, token: &str, label: &str) -> Result<&'a mut richer_fa::TokenState, HarnessError> {
    rec.fa.get_token_state_mut(token).ok_or_else(|| {
        HarnessError::error(format!("[harness] {}: token {} 无 state", label, token))
    })
}

const ALLOWED_INTEGRATION_KEYS: [&str; 1] = ["priceBackToAlmostLaunch"];

fn parse_projection_keys(def: &Value, name: &str) -> Result<Vec<String>, String> {
    let proj = def
        .get("projection")
        .ok_or_else(|| format!("{}: projection missing", name))?;
    let slice: Vec<String> = proj
        .get("sliceKeys")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("{}: projection.sliceKeys not array", name))?
        .iter()
        .map(|x| {
            x.as_str()
                .map(|s| s.to_string())
                .ok_or_else(|| format!("{}: sliceKeys entry not string", name))
        })
        .collect::<Result<_, _>>()?;
    let expected: Vec<String> = T4H_KEYS.iter().map(|s| (*s).to_string()).collect();
    if slice != expected {
        return Err(format!("{}: projection.sliceKeys mismatch", name));
    }
    if proj.get("sliceKeyCount").and_then(|v| v.as_i64()) != Some(67) {
        return Err(format!("{}: projection.sliceKeyCount != 67", name));
    }
    if proj.get("sliceKeySha256").and_then(|v| v.as_str()) != Some(T4H_KEY_HASH) {
        return Err(format!("{}: projection.sliceKeySha256 mismatch", name));
    }
    if proj.get("fullFactorsProjected").and_then(|v| v.as_bool()) != Some(true) {
        return Err(format!("{}: projection.fullFactorsProjected must be true", name));
    }
    let integration: Vec<String> = match proj.get("integrationKeys") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                let k = item
                    .as_str()
                    .ok_or_else(|| format!("{}: integrationKeys entry not string", name))?;
                if !ALLOWED_INTEGRATION_KEYS.contains(&k) {
                    return Err(format!("{}: invalid integrationKeys entry {:?}", name, k));
                }
                if out.iter().any(|x| x == k) {
                    return Err(format!("{}: duplicate integrationKeys {:?}", name, k));
                }
                out.push(k.to_string());
            }
            out
        }
        Some(_) => return Err(format!("{}: projection.integrationKeys not array", name)),
    };
    if let Some(top) = def.get("integrationKeys") {
        let top_arr: Vec<String> = match top {
            Value::Array(arr) => arr
                .iter()
                .map(|x| x.as_str().map(|s| s.to_string()))
                .collect::<Option<Vec<_>>>()
                .ok_or_else(|| format!("{}: integrationKeys entry not string", name))?,
            _ => return Err(format!("{}: integrationKeys not array", name)),
        };
        if top_arr != integration {
            return Err(format!("{}: top integrationKeys != projection.integrationKeys", name));
        }
    }
    let mut projection_keys = expected.clone();
    projection_keys.extend(integration.iter().cloned());
    if let Some(pk) = proj.get("projectionKeys") {
        let pk_arr: Vec<String> = pk
            .as_array()
            .ok_or_else(|| format!("{}: projectionKeys not array", name))?
            .iter()
            .map(|x| x.as_str().map(|s| s.to_string()))
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| format!("{}: projectionKeys entry not string", name))?;
        if pk_arr != projection_keys {
            return Err(format!("{}: projectionKeys mismatch", name));
        }
    }
    if proj.get("projectionKeyCount").and_then(|v| v.as_i64()) != Some(projection_keys.len() as i64) {
        return Err(format!("{}: projectionKeyCount mismatch", name));
    }
    if let (Some(pe), Some(e)) = (proj.get("expectIds"), def.get("expectIds")) {
        if pe != e {
            return Err(format!("{}: projection.expectIds != expectIds", name));
        }
    }
    Ok(projection_keys)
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
            let mut guard = match shared.lock() {
                Ok(g) => g,
                Err(p) => p.into_inner(),
            };
            guard.set_roster_dir(repo_roster_dir.clone());
            let feed = def
                .get("shared")
                .and_then(|s| s.get("marketFeedEnabled"))
                .map(value_truthy)
                .unwrap_or(false);
            guard.set_market_feed_enabled(feed);
        }
        let projection_keys = parse_projection_keys(def, "fixture")
            .map_err(HarnessError::error)?;
        let mut h = Harness {
            shared,
            instances: IndexMap::new(),
            active: "default".to_string(),
            epoch: 1,
            projection_keys,
            default_config: default_config.clone(),
            default_clock,
            tmp_dir,
            expect: Map::new(),
            events: Vec::new(),
            repo_roster_dir,
            fake_roster_dir: None,
            fs_stubs: IndexMap::new(),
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
        let mut guard = match self.shared.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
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

    fn drain_all_events(&mut self) -> Result<(), HarnessError> {
        let names: Vec<String> = self.instances.keys().cloned().collect();
        let keys = self.projection_keys.clone();
        for name in names {
            let evs = match self.instances.get_mut(&name) {
                Some(rec) => rec.fa.drain_events(),
                None => Vec::new(),
            };
            for ev in evs {
                let label = format!("event:{}", name);
                let factors = project_factors_keys(Some(&ev.factors), &keys, Some(&label))?;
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
                self.events.push(Value::Object(obj));
            }
        }
        Ok(())
    }

    fn run_with_limit(
        mut self,
        def: &Value,
        op_limit: Option<usize>,
    ) -> Result<(Map<String, Value>, Vec<Value>), HarnessError> {
        let all_ops = def
            .get("ops")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        let ops: Vec<Value> = match op_limit {
            Some(n) => all_ops.iter().take(n).cloned().collect(),
            None => all_ops.clone(),
        };
        let js_only_ids: IndexSet<String> = def
            .get("jsOnlyExpectIds")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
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
            self.drain_all_events()?;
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
        if op_limit.is_none() {
            if let Some(expected_events) = def.get("eventsExpectCount").and_then(|v| v.as_i64()) {
                if self.events.len() as i64 != expected_events {
                    return Err(HarnessError::error(format!(
                        "[harness] eventsExpectCount 不符: 期望 {} 实得 {}",
                        expected_events,
                        self.events.len()
                    )));
                }
            }
        }
        if let Some(expect_ids) = def.get("expectIds").and_then(|v| v.as_array()) {
            let declared: IndexSet<String> = expect_ids
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect();
            let from_ops: IndexSet<String> = ops
                .iter()
                .filter(|o| !matches!(o.get("jsOnly"), Some(Value::Bool(true))))
                .filter_map(|o| o.get("expectId").and_then(|v| v.as_str()).map(|s| s.to_string()))
                .collect();
            for id in &from_ops {
                if !declared.contains(id) {
                    return Err(HarnessError::error(format!(
                        "[harness] expectIds 少声明 ops expectId: {}",
                        id
                    )));
                }
            }
            if op_limit.is_none() {
                for id in &declared {
                    if js_only_ids.contains(id) {
                        continue;
                    }
                    if !from_ops.contains(id) {
                        return Err(HarnessError::error(format!(
                            "[harness] expectIds 多声明（ops 无此 expectId）: {}",
                            id
                        )));
                    }
                    if !self.expect.contains_key(id) {
                        return Err(HarnessError::error(format!("[harness] expect 缺 {}", id)));
                    }
                }
            }
            for id in self.expect.keys() {
                if !declared.contains(id) {
                    return Err(HarnessError::error(format!("[harness] expect 多 {}", id)));
                }
            }
        }
        Ok((self.expect, self.events))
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
                // Mirror JS harness: old module globals are cleared via public
                // setters (fresh becomes injected-empty, market off, rosters
                // null), then a fresh module is loaded for future instances.
                // Existing instances keep the old (cleared) shared handle.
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
            "fsStub" => {
                const ROSTER_FILES: [&str; 9] = [
                    "copy-wallet-roster.json",
                    "famous-copy-wallets.json",
                    "notorious-wallets.json",
                    "smartmoney-accum.json",
                    "machine-wallets.json",
                    "gmgn-profiled-wallets.json",
                    "sybil-clusters.json",
                    "sybil-clusters-manual.json",
                    "cheat-crew-wallets.json",
                ];
                let target = op
                    .get("target")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| HarnessError::error("[harness] fsStub.target 必填"))?;
                let base = Path::new(target)
                    .file_name()
                    .map(|x| x.to_string_lossy().to_string())
                    .unwrap_or_default();
                if !ROSTER_FILES.contains(&base.as_str()) {
                    return Err(HarnessError::error(format!(
                        "[harness] fsStub 未知 roster 文件: {}",
                        target
                    )));
                }
                let kind_s = op.get("kind").and_then(|v| v.as_str()).unwrap_or("");
                let stub = match kind_s {
                    "enoent" => RosterStub::Enoent,
                    "corrupt" => {
                        let raw = match op.get("data") {
                            Some(Value::String(s)) => s.clone(),
                            Some(v) => js_stringify_serde(v),
                            None => String::new(),
                        };
                        RosterStub::Text(raw)
                    }
                    "json" => {
                        let data = op.get("data").cloned().unwrap_or(Value::Null);
                        RosterStub::Text(js_stringify_serde(&data))
                    }
                    other => {
                        return Err(HarnessError::error(format!(
                            "[harness] 未知 fsStub kind: {}",
                            other
                        )))
                    }
                };
                self.fs_stubs.insert(base, stub);
                Ok(js_undefined())
            }
            "fsStubClear" => {
                match op.get("target").and_then(|v| v.as_str()) {
                    Some(target) if !target.is_empty() => {
                        let base = Path::new(target)
                            .file_name()
                            .map(|x| x.to_string_lossy().to_string())
                            .unwrap_or_default();
                        self.fs_stubs.shift_remove(&base);
                    }
                    _ => self.fs_stubs.clear(),
                }
                Ok(js_undefined())
            }
            "setRosterPathOverride" => {
                match op.get("dir") {
                    None | Some(Value::Null) => self.fake_roster_dir = None,
                    Some(v) if value_is_nullish(v) => self.fake_roster_dir = None,
                    Some(v) => {
                        self.fake_roster_dir = Some(jsnum::to_string_value(&jsnum::decode_value(v)));
                    }
                }
                Ok(js_undefined())
            }
            "callLoader" => self.run_call_loader(op),
            _ => self.run_instance_op(op, kind),
        }
    }

    fn run_call_loader(&mut self, op: &Value) -> Result<Value, HarnessError> {
        let which = op.get("which").and_then(|v| v.as_str()).unwrap_or("");
        let dir = self
            .fake_roster_dir
            .clone()
            .unwrap_or_else(|| self.repo_roster_dir.clone());
        let stubs = self.fs_stubs.clone();
        let mut guard = match self.shared.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        guard.roster_loader.dir = dir;
        guard.roster_loader.stubs = stubs;
        guard.roster_loader.overrides.clear();
        if let Some(po) = op.get("pathOverride") {
            if !value_is_nullish(po) {
                let file = po.get("file").and_then(|v| v.as_str()).unwrap_or("");
                let path = po.get("path").and_then(|v| v.as_str()).unwrap_or("");
                guard.set_roster_override(file, path.to_string());
            }
        }
        let res: Result<Value, HarnessError> = match which {
            "copy" => match rosters::load_copy_wallet_roster(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "famousCopy" => match rosters::load_famous_copy_wallets(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "famousBehavior" => match rosters::load_famous_behavior_groups(&mut guard) {
                Ok(map) => Ok(map_result_value(&map)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "notorious" => match rosters::load_notorious_wallets(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "smartMoney" => match rosters::load_smart_money_wallets(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "machine" => match rosters::load_machine_wallets(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "gmgnProfiled" => match rosters::load_gmgn_profiled_wallets(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "sybil" => match rosters::load_sybil_clusters(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            "cheatCrew" => match rosters::load_cheat_crew_wallets(&mut guard) {
                Ok(set) => Ok(set_result_value(&set)),
                Err(e) => Err(HarnessError {
                    name: e.name,
                    message: e.message,
                }),
            },
            other => Err(HarnessError::error(format!(
                "[harness] 未知 loader: {}",
                other
            ))),
        };
        guard.roster_loader.overrides.clear();
        res
    }

    fn run_instance_op(&mut self, op: &Value, kind: &str) -> Result<Value, HarnessError> {
        let name = self.target_name(op);
        if !self.instances.contains_key(&name) {
            return Err(HarnessError::error(format!(
                "[harness] 实例不存在: {}",
                name
            )));
        }
        // Static (module-level / pure) T4d ops run before borrowing the active
        // instance; gmgnEntry and roster loaders target the current module
        // shared state, matching JS `this.FA` static calls.
        match kind {
            "setGmgnEntryFactors" => {
                let token = decode_truthy_token(op.get("token"));
                let snapshot = op.get("snapshot").cloned().unwrap_or(Value::Null);
                let mut guard = match self.shared.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let ok = guard.set_gmgn_entry_factors(token.as_deref(), snapshot);
                return Ok(Value::Bool(ok));
            }
            "getGmgnEntryFactors" => {
                let token = decode_lookup_token(op.get("token"));
                let guard = match self.shared.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                return Ok(match guard.get_gmgn_entry_factors(token.as_deref()) {
                    Some(v) => v,
                    None => Value::Null,
                });
            }
            "clearGmgnEntryFactors" => {
                let token = decode_lookup_token(op.get("token"));
                let mut guard = match self.shared.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let ok = guard.clear_gmgn_entry_factors(token.as_deref());
                return Ok(Value::Bool(ok));
            }
            "callParseFamousBehaviorSection" => {
                let roster_path = match op.get("rosterPath") {
                    None => "/__roster__/famous-copy-wallets.json".to_string(),
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Null) => "null".to_string(),
                    Some(v) => jsnum::to_string_value(&jsnum::decode_value(v)),
                };
                let famous: Option<IndexSet<String>> = match op.get("famousWallets") {
                    None => None,
                    Some(Value::Null) => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(v) => Some(
                        parse_wallet_list(v)
                            .unwrap_or_default()
                            .into_iter()
                            .collect(),
                    ),
                };
                let raw_js = op.get("raw").map(|v| jsnum::decode_value(v));
                let parsed = rosters::parse_famous_behavior_section_full(
                    raw_js.as_ref(),
                    &roster_path,
                    famous.as_ref(),
                );
                return match parsed {
                    Ok(p) => {
                        let mut m = Map::new();
                        m.insert(
                            "entries".to_string(),
                            Value::Array(
                                p.map.iter()
                                    .map(|(k, v)| {
                                        Value::Array(vec![
                                            Value::String(k.clone()),
                                            Value::String(v.clone()),
                                        ])
                                    })
                                    .collect(),
                            ),
                        );
                        m.insert(
                            "warns".to_string(),
                            Value::Array(p.warns.into_iter().map(Value::String).collect()),
                        );
                        Ok(Value::Object(m))
                    }
                    Err(e) => Err(HarnessError {
                        name: e.name,
                        message: e.message,
                    }),
                };
            }
            "callSweepBlockStats" => {
                let wb = parse_block_wallet_map(op.get("walletsByBlk"));
                let bb = parse_block_bnb_map(op.get("bnbByBlk"));
                let st = richer_fa::concentration::sweep_block_stats(&wb, &bb);
                let mut m = Map::new();
                m.insert(
                    "maxWallets".to_string(),
                    Value::Number(st.max_wallets.into()),
                );
                m.insert(
                    "sweepBlk".to_string(),
                    match st.sweep_blk {
                        Some(v) => Value::Number(v.into()),
                        None => Value::Null,
                    },
                );
                m.insert(
                    "postBlkN".to_string(),
                    Value::Number(st.post_blk_n.into()),
                );
                m.insert(
                    "medPostBuyBnb".to_string(),
                    match st.med_post_buy_bnb {
                        Some(v) => jsnum::encode_number(v),
                        None => Value::Null,
                    },
                );
                return Ok(Value::Object(m));
            }
            _ => {}
        }
        let tmp_str = self.tmp_dir.as_str();
        let op_keys = projection_keys_for_op(op, &self.projection_keys)?;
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
                            m.insert(
                                "minAgeMinutes".to_string(),
                                jsnum::encode_number(r.min_age_minutes),
                            );
                            m.insert(
                                "maxAgeMinutes".to_string(),
                                jsnum::encode_number(r.max_age_minutes),
                            );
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
            "setSubstantialTickBnb" => {
                let val = op
                    .get("value")
                    .and_then(strict_number_value)
                    .unwrap_or(f64::NAN);
                rec.fa.set_substantial_tick_bnb(val);
                Ok(js_undefined())
            }
            "setBurstCrewRingEnabled" => {
                let strict = matches!(op.get("value"), Some(Value::Bool(true)));
                rec.fa.set_burst_crew_ring_enabled(strict);
                Ok(js_undefined())
            }
            "setMarketFeedEnabled" => {
                let on = op.get("on").map(value_truthy).unwrap_or(false);
                FactorAggregator::set_market_feed_enabled(&rec.fa.shared_handle(), on);
                Ok(js_undefined())
            }
            "setFreshWalletProfiles" => {
                let arg = match op.get("winrates") {
                    None => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(v) => Some(
                        parse_pairs_winrates(v)
                            .ok_or_else(|| HarnessError::error("setFreshWalletProfiles.winrates 须为 null / pairs 数组"))?,
                    ),
                };
                rec.fa.set_fresh_wallet_profiles(arg);
                Ok(js_undefined())
            }
            "setSybilClustersForTest" => {
                let arg = match op.get("wallets") {
                    Some(v) if !value_is_nullish(v) => parse_wallet_list(v),
                    _ => None,
                };
                rec.fa.set_sybil_clusters_for_test(arg);
                Ok(js_undefined())
            }
            "setSmartBotWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_smart_bot_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setSniperWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_sniper_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setCopyWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_copy_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setFamousCopyWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_famous_copy_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setNotoriousWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_notorious_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setSmartMoneyWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_smart_money_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setMachineWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_machine_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setGmgnProfiledWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_gmgn_profiled_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setCheatCrewWalletsForTest" => {
                let arg = roster_arg(op);
                rec.fa.set_cheat_crew_wallets_for_test(arg);
                Ok(js_undefined())
            }
            "setFamousBehaviorGroupsForTest" => {
                if let Some(g) = op.get("groups") {
                    if !value_is_nullish(g) {
                        rec.fa.set_famous_behavior_groups_for_test(parse_famous_behavior(g));
                    } else if matches!(g, Value::Null) {
                        rec.fa.set_famous_behavior_groups_for_test(None);
                    }
                }
                Ok(js_undefined())
            }
            "setLaunchPriceBnb" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let p0 = op
                    .get("p0Bnb")
                    .and_then(|v| value_to_opt_f64(Some(v)))
                    .unwrap_or(f64::NAN);
                rec.fa.set_launch_price_bnb(&token, p0);
                Ok(js_undefined())
            }
            "noteGraduation" => {
                let token = op.get("token").and_then(|v| v.as_str());
                let funds = op
                    .get("fundsBnb")
                    .and_then(|v| value_to_opt_f64(Some(v)));
                let quote = op.get("quoteToken").and_then(|v| v.as_str());
                rec.fa.note_graduation(token, funds, quote);
                Ok(js_undefined())
            }
            "pruneStaleTokens" => {
                let max_age = op
                    .get("maxAgeMs")
                    .map(value_to_number)
                    .unwrap_or(f64::NAN);
                let held: IndexSet<String> = match op.get("heldTokens") {
                    Some(v) if !value_is_nullish(v) => {
                        parse_wallet_list(v).unwrap_or_default().into_iter().collect()
                    }
                    _ => IndexSet::new(),
                };
                let now_ms = match op.get("nowMs").and_then(|v| value_to_opt_f64(Some(v))) {
                    Some(n) => n,
                    None => now,
                };
                let pruned = rec.fa.prune_stale_tokens(max_age, &held, now_ms);
                Ok(Value::Number(pruned.into()))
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
                        let label = format!(
                            "processTick:{}",
                            op.get("expectId").and_then(|v| v.as_str()).unwrap_or("")
                        );
                        m.insert(
                            "factors".to_string(),
                            project_factors_keys(
                                res.factors.as_ref(),
                                &op_keys,
                                Some(&label),
                            )?,
                        );
                        m.insert(
                            "priceAccepted".to_string(),
                            Value::Bool(res.price_accepted),
                        );
                        m.insert(
                            "priceOutlier".to_string(),
                            Value::Bool(res.price_outlier),
                        );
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
                    Ok(Some(fmap)) => {
                        let label = format!(
                            "applyWalletTick:{}",
                            op.get("expectId").and_then(|v| v.as_str()).unwrap_or("")
                        );
                        project_factors_keys(Some(&fmap), &op_keys, Some(&label))
                    }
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
                let label = format!(
                    "buildFactorMap:{}",
                    op.get("expectId").and_then(|v| v.as_str()).unwrap_or("")
                );
                project_factors_keys(built.as_ref(), &op_keys, Some(&label))
            }
            "buildNeededFactorMap" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let nk = parse_needed_keys(op, "neededKeys").ok_or_else(|| {
                    HarnessError::error("[harness] buildNeededFactorMap.neededKeys 必填")
                })?;
                let built = rec.fa.build_factor_map_with_needed(&token, now, Some(&nk));
                let map = match built {
                    None => return Ok(Value::Null),
                    Some(m) => m,
                };
                let mut present: Vec<String> = Vec::new();
                let mut absent: Vec<String> = Vec::new();
                let mut values = Map::new();
                for k in T4E_KEYS.iter() {
                    match map.get(k) {
                        Some(fv) => {
                            present.push((*k).to_string());
                            values.insert((*k).to_string(), factor_value_to_json(fv));
                        }
                        None => {
                            absent.push((*k).to_string());
                        }
                    }
                }
                let mut m = Map::new();
                m.insert(
                    "presentKeys".to_string(),
                    Value::Array(present.into_iter().map(Value::String).collect()),
                );
                m.insert(
                    "absentKeys".to_string(),
                    Value::Array(absent.into_iter().map(Value::String).collect()),
                );
                m.insert("values".to_string(), Value::Object(values));
                Ok(Value::Object(m))
            }
            "buildSubsetFactorMap" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let mut requested: Vec<String> = op
                    .get("requestedKeys")
                    .and_then(|v| v.as_array())
                    .map(|a| {
                        a.iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect()
                    })
                    .unwrap_or_default();
                requested.sort();
                match rec.fa.build_trigger_factor_map(&token, now, Some(&requested)) {
                    Err(e) => Err(HarnessError::from_fa(e)),
                    Ok(None) => Ok(Value::Null),
                    Ok(Some(map)) => {
                        let actual: Vec<String> = map.keys().map(|k| k.as_ref().to_string()).collect();
                        let mut values = Map::new();
                        for k in actual.iter() {
                            if let Some(fv) = map.get(k) {
                                values.insert(k.clone(), factor_value_to_json(fv));
                            }
                        }
                        let mut m = Map::new();
                        m.insert(
                            "requestedKeys".to_string(),
                            Value::Array(requested.into_iter().map(Value::String).collect()),
                        );
                        m.insert(
                            "actualKeys".to_string(),
                            Value::Array(actual.into_iter().map(Value::String).collect()),
                        );
                        m.insert("values".to_string(), Value::Object(values));
                        Ok(Value::Object(m))
                    }
                }
            }
            "callBundleClusterFactors" => {
                let token = str_arg(op, "token");
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => return Ok(Value::Null),
                };
                let circ_den = match op.get("circDen") {
                    Some(v) if !value_is_nullish(v) => value_to_number(v),
                    _ => richer_fa::t4e_factors::compute_circ_den(state),
                };
                let fp = rec.fa.factor_params().clone();
                let mut out = richer_fa::t4e_factors::BundleClusterOut::default();
                let val = richer_fa::t4e_factors::bundle_cluster_factors(
                    state,
                    now,
                    &fp,
                    circ_den,
                    Some(&mut out),
                );
                let mut factors = Map::new();
                factors.insert(
                    "bundleClusterSize".to_string(),
                    jsnum::encode_number(val.bundle_cluster_size as f64),
                );
                factors.insert(
                    "bundleClusterSharePct".to_string(),
                    jsnum::encode_number(val.bundle_cluster_share_pct),
                );
                factors.insert(
                    "bundleClusterAmountRatio".to_string(),
                    jsnum::encode_number(val.bundle_cluster_amount_ratio),
                );
                factors.insert(
                    "bundleClusterEvenGap".to_string(),
                    jsnum::encode_number(val.bundle_cluster_even_gap as f64),
                );
                factors.insert(
                    "bundleClusterSameTrader".to_string(),
                    jsnum::encode_number(val.bundle_cluster_same_trader),
                );
                factors.insert(
                    "bundleClusterHoldCircPct".to_string(),
                    jsnum::encode_number(val.bundle_cluster_hold_circ_pct),
                );
                factors.insert(
                    "top2BundleClusterHoldCircPct".to_string(),
                    jsnum::encode_number(val.top2_bundle_cluster_hold_circ_pct),
                );
                factors.insert(
                    "top3BundleClusterHoldCircPct".to_string(),
                    jsnum::encode_number(val.top3_bundle_cluster_hold_circ_pct),
                );
                factors.insert(
                    "evenClusterHoldCircPct".to_string(),
                    jsnum::encode_number(val.even_cluster_hold_circ_pct),
                );
                factors.insert(
                    "evenClusterWallets".to_string(),
                    jsnum::encode_number(val.even_cluster_wallets as f64),
                );
                factors.insert(
                    "evenClusterGroups".to_string(),
                    jsnum::encode_number(val.even_cluster_groups as f64),
                );
                let mut outm = Map::new();
                outm.insert(
                    "blk".to_string(),
                    match out.blk {
                        Some(b) => Value::Number(b.into()),
                        None => Value::Null,
                    },
                );
                outm.insert(
                    "wallets".to_string(),
                    Value::Array(out.wallets.into_iter().map(Value::String).collect()),
                );
                outm.insert(
                    "windowBuyBnb".to_string(),
                    jsnum::encode_number(out.window_buy_bnb),
                );
                outm.insert(
                    "circTokens".to_string(),
                    jsnum::encode_number(out.circ_tokens),
                );
                outm.insert(
                    "maxBlockBuyTokens".to_string(),
                    jsnum::encode_number(out.max_block_buy_tokens),
                );
                outm.insert(
                    "maxBlockBuyBlk".to_string(),
                    match out.max_block_buy_blk {
                        Some(b) => Value::Number(b.into()),
                        None => Value::Null,
                    },
                );
                outm.insert(
                    "maxAllBlockHoldTokens".to_string(),
                    jsnum::encode_number(out.max_all_block_hold_tokens),
                );
                outm.insert(
                    "top2UnionHoldTokens".to_string(),
                    jsnum::encode_number(out.top2_union_hold_tokens),
                );
                outm.insert(
                    "top3UnionHoldTokens".to_string(),
                    jsnum::encode_number(out.top3_union_hold_tokens),
                );
                outm.insert(
                    "evenUnionHoldTokens".to_string(),
                    jsnum::encode_number(out.even_union_hold_tokens),
                );
                let mut m = Map::new();
                m.insert("factors".to_string(), Value::Object(factors));
                m.insert("out".to_string(), Value::Object(outm));
                Ok(Value::Object(m))
            }
            "callBundledAvgTradeFactors" => {
                let token = str_arg(op, "token");
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => return Ok(Value::Null),
                };
                let fp = rec.fa.factor_params().clone();
                let v = richer_fa::t4e_factors::bundled_avg_trade_factors(state, now, &fp);
                let mut m = Map::new();
                m.insert("winBuyBnb".to_string(), jsnum::encode_number(v.win_buy_bnb));
                m.insert(
                    "nBuyers".to_string(),
                    jsnum::encode_number(v.n_buyers as f64),
                );
                m.insert(
                    "bundleEntities".to_string(),
                    jsnum::encode_number(v.bundle_entities as f64),
                );
                m.insert(
                    "effBuyers".to_string(),
                    jsnum::encode_number(v.eff_buyers as f64),
                );
                Ok(Value::Object(m))
            }
            "callCurBlockPriceFactors" => {
                let token = str_arg(op, "token");
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => return Ok(Value::Null),
                };
                let v = richer_fa::cur_block::cur_block_price_factors(state);
                let enc = |x: Option<f64>| match x {
                    Some(n) => jsnum::encode_number(n),
                    None => Value::Null,
                };
                let mut m = Map::new();
                m.insert("curBlockChgPct".to_string(), enc(v.cur_block_chg_pct));
                m.insert("curBlockTotalBnb".to_string(), enc(v.cur_block_total_bnb));
                m.insert("curBlockSellSharePct".to_string(), enc(v.cur_block_sell_share_pct));
                m.insert("curBlockBuyBnb".to_string(), enc(v.cur_block_buy_bnb));
                Ok(Value::Object(m))
            }
            "callPrevBlockPriceFactors" => {
                let token = str_arg(op, "token");
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => return Ok(Value::Null),
                };
                let (sell, chg, streak) = richer_fa::cur_block::prev_block_price_factors(state);
                let enc = |x: Option<f64>| match x {
                    Some(n) => jsnum::encode_number(n),
                    None => Value::Null,
                };
                let mut m = Map::new();
                m.insert("prevBlockSellSharePct".to_string(), enc(sell));
                m.insert("prevBlockChgPct".to_string(), enc(chg));
                m.insert("sellStreakBlocks".to_string(), jsnum::encode_number(streak as f64));
                Ok(Value::Object(m))
            }
            "callPeakMcapFactor" => {
                let token = str_arg(op, "token");
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => return Ok(Value::Null),
                };
                Ok(match richer_fa::cur_block::peak_mcap_factor(state) {
                    Some(n) => jsnum::encode_number(n),
                    None => Value::Null,
                })
            }
            "callCurBlockSellBundleDump" => {
                let token = str_arg(op, "token");
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => return Ok(Value::Null),
                };
                Ok(match richer_fa::cur_block::cur_block_sell_bundle_dump(state) {
                    Some(n) => jsnum::encode_number(n),
                    None => Value::Null,
                })
            }
            "buildFactorMapNeeded" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let nk = match op.get("neededKeys") {
                    None => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(_) => parse_needed_keys(op, "neededKeys"),
                };
                let nk = match nk {
                    Some(s) => s,
                    None => {
                        return Err(HarnessError::error(
                            "[harness] buildFactorMapNeeded.neededKeys 不能为 null",
                        ))
                    }
                };
                let built = rec.fa.build_factor_map_with_needed(&token, now, Some(&nk));
                project_factors_keys(built.as_ref(), &op_keys, None)
            }
            "countFactorKeys" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let nk = match op.get("neededKeys") {
                    None => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(_) => parse_needed_keys(op, "neededKeys"),
                };
                let mode = op.get("mode").and_then(|v| v.as_str()).unwrap_or("full");
                let built = if mode == "trigger" {
                    let keys_vec: Option<Vec<String>> =
                        nk.as_ref().map(|s| s.iter().cloned().collect());
                    match rec.fa.build_trigger_factor_map(
                        &token,
                        now,
                        keys_vec.as_deref(),
                    ) {
                        Ok(v) => v,
                        Err(e) => return Err(HarnessError::from_fa(e)),
                    }
                } else if let Some(keys) = &nk {
                    rec.fa.build_factor_map_with_needed(&token, now, Some(keys))
                } else {
                    rec.fa.build_factor_map(&token, now)
                };
                match built {
                    None => Ok(Value::Null),
                    Some(map) => {
                        // JS counts raw `Object.keys(_buildFactorMap(...))` over
                        // the full 445-key base (467 full / 445 neededAge);
                        // T4d slice implements T4A+T4B+T4C+T4D only (252/243
                        // keys here), so add the documented out-of-slice key
                        // overhead when comparing against the JS oracle count.
                        // T4e slice = T4A+T4B+T4C+T4D+T4E (333 literal keys);
                        // JS oracle counts 467 full / 445 neededAge; T4f keys
                        // present in the probe map are projected out first.
                        const JS_FULL_OVERHEAD: usize = 467 - 333;
                        const JS_NEEDED_OVERHEAD: usize = 445 - 312;
                        let overhead = if nk.is_none() {
                            JS_FULL_OVERHEAD
                        } else {
                            JS_NEEDED_OVERHEAD
                        };
                        let mut m = Map::new();
                        let t4f_present = map
                            .keys()
                            .filter(|k| T4F_KEYS.iter().any(|x| *x == k.as_ref()))
                            .count();
                        m.insert(
                            "count".to_string(),
                            Value::Number(
                                (map.len() - t4f_present + overhead).into(),
                            ),
                        );
                        Ok(Value::Object(m))
                    }
                }
            }
            "buildTriggerFactorMap" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let needed = match op.get("neededKeys") {
                    None => None,
                    Some(v) if matches!(v, Value::Null) => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(Value::Array(_)) => parse_needed_keys(op, "neededKeys"),
                    Some(Value::Object(m)) if m.len() == 1 && m.contains_key("$jsSet") => {
                        parse_needed_keys(op, "neededKeys")
                    }
                    Some(_) => {
                        return Err(HarnessError::error(
                            "[harness] buildTriggerFactorMap.neededKeys 须为 null/数组/Set",
                        ))
                    }
                };
                let keys_vec: Option<Vec<String>> =
                    needed.as_ref().map(|s| s.iter().cloned().collect());
                match rec.fa.build_trigger_factor_map(
                    &token,
                    now,
                    keys_vec.as_deref(),
                ) {
                    Ok(f) => {
                        let label = format!(
                            "buildTriggerFactorMap:{}",
                            op.get("expectId").and_then(|v| v.as_str()).unwrap_or("")
                        );
                        project_factors_keys(f.as_ref(), &op_keys, Some(&label))
                    }
                    Err(e) => Err(HarnessError::from_fa(e)),
                }
            }
            "getFactorKeys" => {
                let keys = rec.fa.get_factor_keys(now);
                let mut sorted: Vec<String> = keys.iter().cloned().collect();
                sorted.sort();
                let mut m = Map::new();
                if sorted.len() == richer_fa::GRADUAL_KEYS.len() {
                    // preFilter out-of-window: JS returns the sorted 23 gradual keys.
                    m.insert(
                        "$jsSet".to_string(),
                        Value::Array(sorted.into_iter().map(Value::String).collect()),
                    );
                    return Ok(Value::Object(m));
                }
                if sorted.len() != 490 {
                    return Err(HarnessError::error(format!(
                        "[harness] T4h getFactorKeys 全量应 490 键，得 {}",
                        sorted.len()
                    )));
                }
                let sha = sha256_hex(sorted.join("\n").as_bytes());
                if sha != "07d95b246e88e620210e0d12bdc840b2fe46a09a1c65d6de6f07a1ddb2735039" {
                    return Err(HarnessError::error(format!(
                        "[harness] T4h getFactorKeys sha 异常: {}",
                        sha
                    )));
                }
                for k in T4H_KEYS {
                    if !keys.contains(k) {
                        return Err(HarnessError::error(format!(
                            "[harness] getFactorKeys 缺 T4h 键 {}",
                            k
                        )));
                    }
                }
                let mut out: Vec<String> =
                    T4H_KEYS.iter().map(|s| (*s).to_string()).collect();
                out.sort();
                m.insert(
                    "$jsSet".to_string(),
                    Value::Array(out.into_iter().map(Value::String).collect()),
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
                    let fields = t4g_default_state_fields();
                    match rec.fa.snapshot_state_encoded(&token, Some(&fields)) {
                        Some(v) => Ok(v),
                        None => Ok(Value::Null),
                    }
                }
            }
            "getInstanceState" => Ok(rec.fa.instance_snapshot_encoded()),
            "getStats" => Ok(rec.fa.get_stats_json()),
            "getTrackedTokens" => Ok(Value::Array(
                rec.fa
                    .get_tracked_tokens()
                    .into_iter()
                    .map(Value::String)
                    .collect(),
            )),
            "patchTokenState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if rec.fa.get_token_state(&token).is_none() {
                    return Err(HarnessError::error(format!(
                        "[harness] patchTokenState: token {} 无 state",
                        token
                    )));
                }
                let fields_obj = match op.get("fields") {
                    Some(Value::Object(m)) => m,
                    _ => {
                        return Err(HarnessError::error(
                            "[harness] patchTokenState.fields 须为对象",
                        ))
                    }
                };
                for k in fields_obj.keys() {
                    if !is_allowed_state_field(k) {
                        return Err(HarnessError::error(format!(
                            "[harness] patchTokenState 非白名单字段: {}",
                            k
                        )));
                    }
                }
                let entries: Vec<(String, Value)> = fields_obj
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect();
                match rec.fa.patch_state_encoded(&token, &entries) {
                    Ok(_) => Ok(js_undefined()),
                    Err(e) => Err(HarnessError::error(e)),
                }
            }
            "computeMarketSnapshot" => {
                let call_now = match op.get("now") {
                    None => now,
                    Some(v) if value_is_js_undefined(v) => now,
                    Some(Value::Null) => now,
                    Some(v) => value_to_opt_f64(Some(v)).unwrap_or(f64::NAN),
                };
                Ok(match rec.fa.compute_market_snapshot(call_now) {
                    Some(s) => s.to_json(),
                    None => Value::Null,
                })
            }
            "getMarketRegistrySize" => {
                Ok(Value::Number(rec.fa.get_market_registry_size().into()))
            }
            "callPostPeakLiqPctOf" => {
                let sec_vol: Option<Vec<Option<f64>>> = match op.get("secVol") {
                    Some(Value::Array(a)) => Some(
                        a.iter()
                            .map(|item| {
                                if value_is_nullish(item) {
                                    None
                                } else {
                                    Some(value_to_number(item))
                                }
                            })
                            .collect(),
                    ),
                    _ => None,
                };
                let res = post_peak::post_peak_liq_pct_of(sec_vol.as_deref());
                Ok(opt_num_json(res))
            }
            "callIsOrganicShapeMatched" => {
                let fm = parse_factors_map_opt(op.get("factors"));
                Ok(Value::Bool(organic::is_organic_shape_matched(fm.as_ref())))
            }
            "callIsMmShapeAlive" => {
                let mode = op.get("mode").and_then(|v| v.as_str()).unwrap_or("loose");
                if mode != "loose" && mode != "strict" {
                    return Err(HarnessError::error(format!(
                        "[harness] callIsMmShapeAlive.mode 非法: {}",
                        mode
                    )));
                }
                let fm = parse_factors_map_opt(op.get("factors"));
                let res = if mode == "loose" {
                    mm_shape::is_mm_shape_alive_loose(fm.as_ref())
                } else {
                    mm_shape::is_mm_shape_alive_strict(fm.as_ref())
                };
                Ok(match res {
                    Some(b) => Value::Bool(b),
                    None => Value::Null,
                })
            }
            "callNoteMmShapeState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let strict = matches!(op.get("strict"), Some(Value::Bool(true)));
                let call_now = if has_own(op, "now") {
                    match op.get("now") {
                        Some(Value::Null) => f64::NAN,
                        Some(v) if value_is_js_undefined(v) => f64::NAN,
                        Some(v) => value_to_opt_f64(Some(v)).unwrap_or(f64::NAN),
                        None => f64::NAN,
                    }
                } else {
                    now
                };
                let fm = parse_factors_map_opt(op.get("factors"));
                let st = state_mut(rec, &token, "callNoteMmShapeState")?;
                mm_shape::note_mm_shape_state(st, strict, call_now, fm.as_ref());
                Ok(js_undefined())
            }
            "callMmShapeBrokenSecAt" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let strict = matches!(op.get("strict"), Some(Value::Bool(true)));
                let call_now = if has_own(op, "now") {
                    match op.get("now") {
                        Some(Value::Null) => f64::NAN,
                        Some(v) if value_is_js_undefined(v) => f64::NAN,
                        Some(v) => value_to_opt_f64(Some(v)).unwrap_or(f64::NAN),
                        None => f64::NAN,
                    }
                } else {
                    now
                };
                let st = rec
                    .fa
                    .get_token_state(&token)
                    .ok_or_else(|| HarnessError::error(format!("[harness] callMmShapeBrokenSecAt: token {} 无 state", token)))?;
                Ok(jsnum::encode_number(mm_shape::mm_shape_broken_sec_at(
                    st, strict, call_now,
                )))
            }
            "callNoteOrganicShapeState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let call_now = if has_own(op, "now") {
                    match op.get("now") {
                        Some(Value::Null) => f64::NAN,
                        Some(v) if value_is_js_undefined(v) => f64::NAN,
                        Some(v) => value_to_opt_f64(Some(v)).unwrap_or(f64::NAN),
                        None => f64::NAN,
                    }
                } else {
                    now
                };
                let fm = parse_factors_map_opt(op.get("factors"));
                let st = state_mut(rec, &token, "callNoteOrganicShapeState")?;
                let res = organic::note_organic_shape_state(st, call_now, fm.as_ref());
                Ok(opt_num_json(res))
            }
            "callEprTickKey" => {
                let tick = match op.get("tick") {
                    Some(v) => FaTick::from_json(v),
                    None => FaTick::default(),
                };
                Ok(Value::String(epr::epr_tick_key(&tick)))
            }
            "callEprKeyCmp" => {
                let a = op.get("a").and_then(parse_chain_key_json);
                let b = op.get("b").and_then(parse_chain_key_json);
                let res = epr::epr_key_cmp(a.as_ref(), b.as_ref());
                Ok(jsnum::encode_number(res))
            }
            "callUpdateDipState" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let ts = op.get("ts").map(js_number_arg).unwrap_or(f64::NAN);
                let price = op
                    .get("priceBnb")
                    .map(js_number_arg)
                    .unwrap_or(f64::NAN);
                let st = state_mut(rec, &token, "callUpdateDipState")?;
                dip::update_dip_state(st, ts, price);
                Ok(js_undefined())
            }
            "callEarlyPullbackHoldFactors" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let call_now = if has_own(op, "now") {
                    match op.get("now") {
                        Some(Value::Null) => 0.0,
                        Some(v) if value_is_js_undefined(v) => f64::NAN,
                        Some(v) => value_to_opt_f64(Some(v)).unwrap_or(f64::NAN),
                        None => f64::NAN,
                    }
                } else {
                    now
                };
                let st = rec
                    .fa
                    .get_token_state(&token)
                    .ok_or_else(|| HarnessError::error(format!("[harness] callEarlyPullbackHoldFactors: token {} 无 state", token)))?;
                let r = epr::early_pullback_hold_factors(st, call_now);
                let mut m = Map::new();
                m.insert(
                    "postPeakLowAgeSec".to_string(),
                    opt_num_json(r.post_peak_low_age_sec),
                );
                m.insert(
                    "reboundFromPostPeakLowPct".to_string(),
                    opt_num_json(r.rebound_from_post_peak_low_pct),
                );
                m.insert(
                    "maxDrawdownFromPeakPct".to_string(),
                    opt_num_json(r.max_drawdown_from_peak_pct),
                );
                m.insert("upLegNetBnb".to_string(), opt_num_json(r.up_leg_net_bnb));
                m.insert(
                    "waveBuyerStillLongPct".to_string(),
                    opt_num_json(r.wave_buyer_still_long_pct),
                );
                Ok(Value::Object(m))
            }
            "callPruneClsTicks" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let call_now = if has_own(op, "now") {
                    match op.get("now") {
                        Some(Value::Null) => 0.0,
                        Some(v) if value_is_js_undefined(v) => f64::NAN,
                        Some(v) => value_to_opt_f64(Some(v)).unwrap_or(f64::NAN),
                        None => f64::NAN,
                    }
                } else {
                    now
                };
                let fp = rec.fa.factor_params().clone();
                let st = state_mut(rec, &token, "callPruneClsTicks")?;
                cls_tracks::prune_cls_ticks(st, call_now, &fp);
                Ok(js_undefined())
            }
            "callMarketOnTick" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let ts = op.get("ts").map(js_number_arg).unwrap_or(f64::NAN);
                let is_buy = op.get("isBuy").map(value_truthy).unwrap_or(false);
                let bnb = op.get("bnbAmount").map(js_number_arg).unwrap_or(0.0);
                let price = op.get("priceBnb").map(js_number_arg).unwrap_or(0.0);
                let price_reliable = op
                    .get("priceReliable")
                    .map(value_truthy)
                    .unwrap_or(false);
                let wallet = match op.get("wallet") {
                    Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
                    _ => None,
                };
                let mut guard = match self.shared.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                market::on_tick(
                    &mut guard,
                    &token,
                    ts,
                    is_buy,
                    bnb,
                    price,
                    price_reliable,
                    wallet.as_deref(),
                )
                .map_err(HarnessError::from_fa)?;
                Ok(js_undefined())
            }
            "fitFlapP0" => {
                let ticks: Vec<FlapFitTick> = match op.get("ticks") {
                    Some(Value::Array(a)) => a.iter().map(FlapFitTick::from_json).collect(),
                    _ => Vec::new(),
                };
                let p0 = rec.fa.fit_flap_p0_ticks(&ticks);
                Ok(opt_num_json(p0))
            }
            "perTokenLaunch" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => {
                        return Err(HarnessError::error(format!(
                            "[harness] perTokenLaunch: token {} 无 state",
                            token
                        )))
                    }
                };
                let launch = rec.fa.per_token_launch(state);
                Ok(opt_num_json(launch))
            }
            "pruneRecentTicks" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if rec.fa.get_token_state(&token).is_none() {
                    return Err(HarnessError::error(format!(
                        "[harness] pruneRecentTicks: token {} 无 state",
                        token
                    )));
                }
                rec.fa.prune_recent_ticks(&token, now);
                Ok(js_undefined())
            }
            "pruneActivityEvents" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if rec.fa.get_token_state(&token).is_none() {
                    return Err(HarnessError::error(format!(
                        "[harness] pruneActivityEvents: token {} 无 state",
                        token
                    )));
                }
                rec.fa.prune_activity_events(&token, now);
                Ok(js_undefined())
            }
            "pruneBundleEvents" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if rec.fa.get_token_state(&token).is_none() {
                    return Err(HarnessError::error(format!(
                        "[harness] pruneBundleEvents: token {} 无 state",
                        token
                    )));
                }
                rec.fa.prune_bundle_events(&token, now);
                Ok(js_undefined())
            }
            "readCacheFile" => {
                let p = op.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let resolved = resolve_tmp(p, &tmp_str);
                match fs::read_to_string(&resolved) {
                    Ok(txt) => Ok(Value::String(txt)),
                    Err(e) => Err(HarnessError::error(e.to_string())),
                }
            }
            "writeCacheFile" => {
                let p = op.get("path").and_then(|v| v.as_str()).unwrap_or("");
                let resolved = resolve_tmp(p, &tmp_str);
                let dir = js_dirname(&resolved);
                let _ = fs::create_dir_all(&dir);
                let text = op
                    .get("text")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match fs::write(&resolved, text) {
                    Ok(_) => Ok(js_undefined()),
                    Err(e) => Err(HarnessError::error(e.to_string())),
                }
            }
            "getLoggerWarnCount" => Ok(Value::Number(
                (rec.warnings.borrow().len() as i64).into(),
            )),
            "pruneRelPriceTrend" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if rec.fa.get_token_state(&token).is_none() {
                    return Err(HarnessError::error(format!(
                        "[harness] pruneRelPriceTrend: token {} 无 state",
                        token
                    )));
                }
                rec.fa.prune_rel_price_trend(&token, now);
                Ok(js_undefined())
            }
            "setNarrativeFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(
                    rec.fa.set_narrative_factors(token.as_deref(), snap),
                ))
            }
            "getNarrativeFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(rec.fa.get_narrative_factors(token.as_deref()).unwrap_or(Value::Null))
            }
            "clearNarrativeFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(Value::Bool(rec.fa.clear_narrative_factors(token.as_deref())))
            }
            "setAccountHealthFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(rec.fa.set_account_health_factors(token.as_deref(), snap)))
            }
            "getAccountHealthFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(rec.fa
                    .get_account_health_factors(token.as_deref())
                    .unwrap_or(Value::Null))
            }
            "clearAccountHealthFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(Value::Bool(rec.fa.clear_account_health_factors(token.as_deref())))
            }
            "setCheatFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(rec.fa.set_cheat_factors(token.as_deref(), snap)))
            }
            "getCheatFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(rec.fa.get_cheat_factors(token.as_deref()).unwrap_or(Value::Null))
            }
            "clearCheatFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(Value::Bool(rec.fa.clear_cheat_factors(token.as_deref())))
            }
            "setFactorPreBuyFactors" => {
                let token = decode_token_arg(op.get("token"));
                let snap = op.get("snapshot").cloned().unwrap_or_else(js_undefined_json);
                Ok(Value::Bool(rec.fa.set_factor_pre_buy_factors(token.as_deref(), snap)))
            }
            "getFactorPreBuyFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(rec.fa
                    .get_factor_pre_buy_factors(token.as_deref())
                    .unwrap_or(Value::Null))
            }
            "clearFactorPreBuyFactors" => {
                let token = decode_token_arg(op.get("token"));
                Ok(Value::Bool(rec.fa.clear_factor_pre_buy_factors(token.as_deref())))
            }
            "setNarrativeFactorConfig" => {
                let null = Value::Null;
                rec.fa
                    .set_narrative_factor_config(op.get("cfg").unwrap_or(&null));
                Ok(js_undefined())
            }
            "getNarrativeFactorDefaults" => {
                Ok(rec.fa.narrative_factor_defaults().to_value())
            }
            "markCheatGateEvaluated" => {
                let token = decode_truthy_token(op.get("token"));
                let vs = op
                    .get("vsLaunchPct")
                    .and_then(strict_number_value)
                    .unwrap_or(f64::NAN);
                let res = rec
                    .fa
                    .mark_cheat_gate_evaluated(token.as_deref(), vs);
                Ok(Value::Bool(res))
            }
            "getCheatGatePriceAnchor" => {
                let token = decode_lookup_token(op.get("token"));
                match rec.fa.get_cheat_gate_price_anchor(token.as_deref()) {
                    Some(a) => Ok(a.to_encoded()),
                    None => Ok(Value::Null),
                }
            }
            "clearCheatGatePriceAnchor" => {
                let token = decode_lookup_token(op.get("token"));
                let res = rec.fa.clear_cheat_gate_price_anchor(token.as_deref());
                Ok(Value::Bool(res))
            }
            "callDumpScan" => {
                let token = str_arg(op, "token");
                let state = state_mut(rec, &token, "callDumpScan")?;
                let best = richer_fa::dump::dump_scan(state);
                Ok(dump_best_json(&best))
            }
            "callDumpTouch" => {
                let token = str_arg(op, "token");
                let addr = str_arg(op, "addr");
                let state = state_mut(rec, &token, "callDumpTouch")?;
                richer_fa::dump::dump_touch(state, &addr);
                Ok(js_undefined())
            }
            "callNoteSmartPosition" => {
                let token = str_arg(op, "token");
                let wallet = str_arg(op, "wallet");
                let is_buy = bool_arg(op, "isBuy");
                let bnb = num_arg_nan(op, "bnbAmount");
                let tok_amt = num_arg_nan(op, "tokenAmount");
                let seq = num_arg_nan(op, "seq");
                let state = state_mut(rec, &token, "callNoteSmartPosition")?;
                richer_fa::smart::note_smart_position(
                    state, &wallet, is_buy, bnb, tok_amt, seq,
                );
                Ok(js_undefined())
            }
            "callNoteSmartInflow" => {
                let token = str_arg(op, "token");
                let wallet_key = match op.get("wallet") {
                    None => JsKey::Undefined,
                    Some(v) => JsKey::from_value(v),
                };
                let block_key: Option<JsKey> = match op.get("blockNumber") {
                    None => Some(JsKey::Undefined),
                    Some(Value::Null) => None,
                    Some(v) if value_is_nullish(v) => Some(JsKey::Undefined),
                    Some(v) => Some(JsKey::from_value(v)),
                };
                let price = num_arg_nan(op, "priceBnb");
                let bnb = num_arg_nan(op, "bnbAmount");
                let tok_amt = num_arg_nan(op, "tokenAmount");
                let ts = num_arg_nan(op, "ts");
                let is_buy = bool_arg(op, "isBuy");
                let fp = rec.fa.factor_params().clone();
                let state = state_mut(rec, &token, "callNoteSmartInflow")?;
                richer_fa::inflow::note_smart_inflow(
                    state,
                    &wallet_key,
                    price,
                    bnb,
                    tok_amt,
                    ts,
                    block_key.as_ref(),
                    is_buy,
                    &fp,
                );
                Ok(js_undefined())
            }
            "callEvalInflowEvent" => {
                let token = str_arg(op, "token");
                let fp = rec.fa.factor_params().clone();
                let state = state_mut(rec, &token, "callEvalInflowEvent")?;
                richer_fa::inflow::eval_inflow_event(state, &fp);
                Ok(js_undefined())
            }
            "callNoteFollowCrowd" => {
                let token = str_arg(op, "token");
                let wallet: Option<String> = match op.get("wallet") {
                    None => None,
                    Some(Value::Null) => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(v) => Some(jsnum::to_string_value(&jsnum::decode_value(v))),
                };
                let is_buy = bool_arg(op, "isBuy");
                let ts = num_arg_nan(op, "ts");
                let shared_handle = rec.fa.shared_handle();
                let guard = match shared_handle.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let state = state_mut(rec, &token, "callNoteFollowCrowd")?;
                richer_fa::famous::note_follow_crowd(
                    state,
                    wallet.as_deref(),
                    is_buy,
                    ts,
                    &guard,
                );
                Ok(js_undefined())
            }
            "callNoteFamousFlow" => {
                let token = str_arg(op, "token");
                let is_buy = bool_arg(op, "isBuy");
                let bnb = num_arg_nan(op, "bnbAmount");
                let ts = num_arg_nan(op, "ts");
                let fp = rec.fa.factor_params().clone();
                let state = state_mut(rec, &token, "callNoteFamousFlow")?;
                richer_fa::famous::note_famous_flow(state, is_buy, bnb, ts, &fp);
                Ok(js_undefined())
            }
            "callNoteFamousLifetimeBuy" => {
                let token = str_arg(op, "token");
                let wallet = str_arg(op, "wallet");
                let bnb = num_arg_nan(op, "bnbAmount");
                let ts_opt: Option<TimeMs> = match op.get("ts") {
                    None => None,
                    Some(v) if value_is_nullish(v) => None,
                    Some(v) => value_to_opt_f64(Some(v)),
                };
                let shared_handle = rec.fa.shared_handle();
                let guard = match shared_handle.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let state = state_mut(rec, &token, "callNoteFamousLifetimeBuy")?;
                richer_fa::famous::note_famous_lifetime_buy(
                    state, &wallet, bnb, ts_opt, &guard,
                );
                Ok(js_undefined())
            }
            "callNoteSmartFlow" => {
                let token = str_arg(op, "token");
                let is_buy = bool_arg(op, "isBuy");
                let bnb = num_arg_nan(op, "bnbAmount");
                let ts = num_arg_nan(op, "ts");
                let fp = rec.fa.factor_params().clone();
                let state = state_mut(rec, &token, "callNoteSmartFlow")?;
                richer_fa::famous::note_smart_flow(state, is_buy, bnb, ts, &fp);
                Ok(js_undefined())
            }
            "callNoteSmartLifetimeBuy" => {
                let token = str_arg(op, "token");
                let wallet = str_arg(op, "wallet");
                let bnb = num_arg_nan(op, "bnbAmount");
                let shared_handle = rec.fa.shared_handle();
                let guard = match shared_handle.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                let state = state_mut(rec, &token, "callNoteSmartLifetimeBuy")?;
                richer_fa::famous::note_smart_lifetime_buy(state, &wallet, bnb, &guard);
                Ok(js_undefined())
            }
            "callNoteFamousLaunchZoneFlow" => {
                let token = str_arg(op, "token");
                let price = num_arg_nan(op, "priceBnb");
                let is_buy = bool_arg(op, "isBuy");
                let bnb = num_arg_or_default(op, "bnbAmount", 0.0);
                let ignore = rec.fa.ignore_launch_price_bnb();
                let state = state_mut(rec, &token, "callNoteFamousLaunchZoneFlow")?;
                richer_fa::famous::note_famous_launch_zone_flow(
                    state, price, is_buy, bnb, ignore,
                );
                Ok(js_undefined())
            }
            "callCountFamousNearLaunchBuy" => {
                let token = str_arg(op, "token");
                let price = num_arg_nan(op, "priceBnb");
                let bnb = num_arg_or_default(op, "bnbAmount", 0.0);
                let ignore = rec.fa.ignore_launch_price_bnb();
                let state = state_mut(rec, &token, "callCountFamousNearLaunchBuy")?;
                richer_fa::famous::count_famous_near_launch_buy(
                    state, price, bnb, ignore,
                );
                Ok(js_undefined())
            }
            "callSmartPosStep" => {
                let mut cur = parse_smart_state(op.get("cur"));
                let mut evs = Vec::new();
                if let Some(Value::Array(arr)) = op.get("evs") {
                    for item in arr {
                        evs.push(parse_smart_ev(item));
                    }
                }
                let from_f = num_arg_nan(op, "from");
                let to_f = num_arg_nan(op, "to");
                if from_f.is_finite() && to_f.is_finite() {
                    let from = if from_f < 0.0 { 0usize } else { from_f as usize };
                    let to = if to_f < 0.0 { 0usize } else { to_f as usize };
                    richer_fa::smart::smart_pos_step(&mut cur, &evs, from, to);
                }
                Ok(encode_smart_state(&cur))
            }
            "callSmartPosReplay" => {
                let pval = op.get("p").cloned().unwrap_or(Value::Null);
                let mut p = parse_smart_peak(&pval);
                richer_fa::smart::smart_pos_replay(&mut p);
                Ok(encode_smart_peak(&p))
            }
            "callIsInflowWallet" => {
                let wallet = str_arg(op, "wallet");
                let shared_handle = rec.fa.shared_handle();
                let guard = match shared_handle.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                Ok(Value::Bool(richer_fa::inflow::is_inflow_wallet(
                    &wallet, &guard,
                )))
            }
            "callIsFreshWallet" => {
                let wallet = str_arg(op, "wallet");
                let shared_handle = rec.fa.shared_handle();
                let guard = match shared_handle.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                Ok(Value::Bool(guard.is_fresh_wallet(&wallet)))
            }
            // ── T4f 持仓 / 入场 / 离场 / 硬出口 API ──
            "setBuyState" => {
                let token = str_arg(op, "token");
                let position_key = match op.get("positionKey") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "default".to_string(),
                };
                if rec.fa.get_token_state(&token).is_some() {
                    match op.get("buyState") {
                        None => {
                            return Err(HarnessError {
                                name: "TypeError".to_string(),
                                message: "Cannot read properties of undefined (reading 'buyPriceBnb')"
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
                                message: "Cannot read properties of undefined (reading 'buyPriceBnb')"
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
                let token = str_arg(op, "token");
                let key = match op.get("positionKey") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "default".to_string(),
                };
                rec.fa.clear_buy_state(&token, &key);
                Ok(js_undefined())
            }
            "markBuyFire" => {
                let token = str_arg(op, "token");
                let val = match op.get("firePriceBnb") {
                    None => f64::NAN,
                    Some(x) if value_is_nullish(x) => f64::NAN,
                    Some(x) => match value_strict_number_opt(Some(x)) {
                        Some(n) => n,
                        None => value_to_number(x),
                    },
                };
                rec.fa.mark_buy_fire(&token, val);
                Ok(js_undefined())
            }
            "clearBuyFire" => {
                let token = str_arg(op, "token");
                rec.fa.clear_buy_fire(&token);
                Ok(js_undefined())
            }
            "markBoughtByPointType" => {
                let token = str_arg(op, "token");
                let pt: Option<&str> = match op.get("pointType") {
                    Some(Value::String(s)) => Some(s.as_str()),
                    _ => None,
                };
                rec.fa.mark_bought_by_point_type(&token, pt);
                Ok(js_undefined())
            }
            "markEntryActivity" => {
                let token = str_arg(op, "token");
                let as_of = match op.get("asOfMs") {
                    Some(x) if !value_is_nullish(x) => match value_strict_number_opt(Some(x)) {
                        Some(n) => n,
                        None => f64::NAN,
                    },
                    _ => f64::NAN,
                };
                rec.fa.mark_entry_activity(&token, as_of);
                Ok(js_undefined())
            }
            "markEntryWeakZhuang" => {
                let token = str_arg(op, "token");
                match op.get("isWeak") {
                    Some(Value::Bool(b)) => rec.fa.mark_entry_weak_zhuang(&token, *b),
                    Some(Value::Null) | None => {}
                    Some(x) if value_is_js_undefined(x) => {}
                    Some(_) => {}
                }
                Ok(js_undefined())
            }
            "setEntryPremise" => {
                let token = str_arg(op, "token");
                let arg = parse_premise_arg(op.get("premise"));
                let ok = rec.fa.set_entry_premise(&token, arg);
                Ok(Value::Bool(ok))
            }
            "markEntryPremiseFailed" => {
                let token = str_arg(op, "token");
                Ok(Value::Bool(rec.fa.mark_entry_premise_failed(&token)))
            }
            "getEntryPremise" => {
                let token = str_arg(op, "token");
                match rec.fa.get_entry_premise(&token) {
                    Some(p) => Ok(p.to_json()),
                    None => Ok(Value::Null),
                }
            }
            "markEntryPremiseChecking" => {
                let token = str_arg(op, "token");
                Ok(Value::Bool(rec.fa.mark_entry_premise_checking(&token)))
            }
            "releaseEntryPremiseChecking" => {
                let token = str_arg(op, "token");
                rec.fa.release_entry_premise_checking(&token);
                Ok(js_undefined())
            }
            "confirmEntryPremise" => {
                let token = str_arg(op, "token");
                let at_ms = parse_opt_time(op.get("atMs"));
                Ok(Value::Bool(rec.fa.confirm_entry_premise(&token, at_ms)))
            }
            "revertEntryAnchors" => {
                let token = str_arg(op, "token");
                Ok(Value::Bool(rec.fa.revert_entry_anchors(&token)))
            }
            "markLastExitKind" => {
                let token = str_arg(op, "token");
                let kind = match op.get("kind") {
                    Some(Value::String(s)) => s.clone(),
                    _ => String::new(),
                };
                let at_ms = parse_opt_time(op.get("atMs"));
                rec.fa.mark_last_exit_kind(&token, &kind, at_ms);
                Ok(js_undefined())
            }
            "markLastExitWeakZhuang" => {
                let token = str_arg(op, "token");
                let hit = match op.get("hit") {
                    Some(Value::Bool(b)) => *b,
                    Some(Value::Null) | None => false,
                    Some(x) if value_is_js_undefined(x) => false,
                    Some(x) => value_truthy(x),
                };
                rec.fa.mark_last_exit_weak_zhuang(&token, hit);
                Ok(js_undefined())
            }
            "markRebought" => {
                let token = str_arg(op, "token");
                rec.fa.mark_rebought(&token);
                Ok(js_undefined())
            }
            "getSlamNoCoverExit" => {
                let token = str_arg(op, "token");
                let now_ms = num_arg_nan(op, "nowMs");
                match rec.fa.get_slam_no_cover_exit(&token, now_ms) {
                    Ok(Some(hit)) => Ok(hit.to_json()),
                    Ok(None) => Ok(Value::Null),
                    Err(e) => Err(HarnessError::from_fa(e)),
                }
            }
            "noteSlamEvent" => {
                let token = str_arg(op, "token");
                let ts = num_arg_nan(op, "ts");
                let bn = parse_coord_opt(op.get("bn"));
                let li = parse_coord_opt(op.get("li"));
                let is_buy = matches!(op.get("isBuy"), Some(Value::Bool(true)));
                let bnb = num_arg_nan(op, "bnb");
                let wallet_owned: Option<String> = match op.get("wallet") {
                    None | Some(Value::Null) => None,
                    Some(x) if value_is_js_undefined(x) => None,
                    Some(Value::String(s)) => {
                        if s.is_empty() {
                            None
                        } else {
                            Some(s.clone())
                        }
                    }
                    Some(x) if value_truthy(x) => Some(jsnum::to_string_value(
                        &jsnum::decode_value(x),
                    )),
                    _ => None,
                };
                let price_acc = match op.get("priceAcceptedBnb") {
                    None | Some(Value::Null) => None,
                    Some(x) if value_is_js_undefined(x) => None,
                    Some(x) => Some(value_to_number(x)),
                };
                if let Some(state) = rec.fa.get_token_state_mut(&token) {
                    richer_fa::position::note_slam_event(
                        state,
                        ts,
                        bn,
                        li,
                        is_buy,
                        bnb,
                        wallet_owned.as_deref(),
                        price_acc,
                    );
                }
                Ok(js_undefined())
            }
            "getFirstBlockBuyerExit" => {
                let token = str_arg(op, "token");
                let key = opt_key_str(op);
                match rec.fa.get_first_block_buyer_exit(&token, key.as_deref()) {
                    Some(v) => Ok(v.to_json()),
                    None => Ok(Value::Null),
                }
            }
            "clearFirstBlockBuyerExit" => {
                let token = str_arg(op, "token");
                let key = opt_key_str(op);
                rec.fa.clear_first_block_buyer_exit(&token, key.as_deref());
                Ok(js_undefined())
            }
            "getPostFillBuyStats" => {
                let token = str_arg(op, "token");
                let key = opt_key_str(op);
                match rec.fa.get_post_fill_buy_stats(&token, key.as_deref()) {
                    Some(v) => Ok(v.to_json()),
                    None => Ok(Value::Null),
                }
            }
            "getPostFillWashStats" => {
                let token = str_arg(op, "token");
                let key = opt_key_str(op);
                match rec.fa.get_post_fill_wash_stats(&token, key.as_deref()) {
                    Some(v) => Ok(v.to_json()),
                    None => Ok(Value::Null),
                }
            }
            "getPostFillRtWaveStats" => {
                let token = str_arg(op, "token");
                let key = opt_key_str(op);
                let now_opt = parse_js_opt_f64(op.get("nowMs"));
                match rec
                    .fa
                    .get_post_fill_rt_wave_stats(&token, key.as_deref(), now_opt)
                {
                    Some(v) => Ok(v.to_json()),
                    None => Ok(Value::Null),
                }
            }
            "getHolderFactors" => {
                let token = str_arg(op, "token");
                let key = match op.get("positionKey") {
                    Some(Value::String(s)) => s.clone(),
                    _ => "default".to_string(),
                };
                match rec.fa.get_holder_factors(&token, &key, now) {
                    Some(pf) => Ok(pf.to_json()),
                    None => Ok(Value::Null),
                }
            }
            "getOpenPositions" => {
                let token = str_arg(op, "token");
                let positions = rec.fa.get_open_positions(&token, now);
                Ok(Value::Array(
                    positions.iter().map(|p| p.to_json()).collect(),
                ))
            }
            "armBurstCooldown" => {
                let token = str_arg(op, "token");
                let t0 = match op.get("t0Ms") {
                    Some(x) => strict_number_value(x).unwrap_or(f64::NAN),
                    None => f64::NAN,
                };
                let own: Vec<String> = match op.get("ownWallets") {
                    Some(v) if !value_is_nullish(v) => {
                        parse_wallet_list(v).unwrap_or_default()
                    }
                    _ => Vec::new(),
                };
                Ok(Value::Bool(rec.fa.arm_burst_cooldown(&token, t0, &own)))
            }
            "getBurstCooldownView" => {
                let token = str_arg(op, "token");
                let cfg = parse_burst_cfg(op.get("cfg"));
                match rec.fa.get_burst_cooldown_view(&token, Some(&cfg)) {
                    Some(v) => Ok(burst_view_to_json(&v)),
                    None => Ok(Value::Null),
                }
            }
            "clearBurstCooldown" => {
                let token = str_arg(op, "token");
                rec.fa.clear_burst_cooldown(&token);
                Ok(js_undefined())
            }
            "probeEntryPremiseCopy" => {
                let token = str_arg(op, "token");
                let fresh = rec.fa.get_entry_premise(&token);
                let mut mutated = fresh.clone();
                if let Some(ref mut p) = mutated {
                    p.confirmed = true;
                    p.confirm_type_id = "__mutated__".to_string();
                }
                let mut m = Map::new();
                m.insert(
                    "mutatedCopy".to_string(),
                    match mutated {
                        Some(p) => p.to_json(),
                        None => Value::Null,
                    },
                );
                m.insert(
                    "fresh".to_string(),
                    match fresh {
                        Some(p) => p.to_json(),
                        None => Value::Null,
                    },
                );
                Ok(Value::Object(m))
            }
            "probeSlamRingMeta" => {
                let token = str_arg(op, "token");
                let state = rec.fa.get_token_state(&token);
                let ring = state.and_then(|s| s._slam_ring.as_ref());
                let mut m = Map::new();
                match ring {
                    None => {
                        m.insert("isNull".to_string(), Value::Bool(true));
                        m.insert("length".to_string(), Value::Number(0.into()));
                    }
                    Some(ring) => {
                        m.insert("isNull".to_string(), Value::Bool(false));
                        m.insert(
                            "length".to_string(),
                            Value::Number((ring.len() as i64).into()),
                        );
                        let first = ring.first();
                        let last = ring.last();
                        m.insert(
                            "firstTs".to_string(),
                            first.map_or(Value::Null, |e| jsnum::encode_number(e.ts)),
                        );
                        m.insert(
                            "firstBn".to_string(),
                            first.map_or(Value::Null, |e| opt_i64_json_val(e.bn)),
                        );
                        m.insert(
                            "firstLi".to_string(),
                            first.map_or(Value::Null, |e| opt_i64_json_val(e.li)),
                        );
                        m.insert(
                            "lastTs".to_string(),
                            last.map_or(Value::Null, |e| jsnum::encode_number(e.ts)),
                        );
                        m.insert(
                            "lastBn".to_string(),
                            last.map_or(Value::Null, |e| opt_i64_json_val(e.bn)),
                        );
                        m.insert(
                            "lastLi".to_string(),
                            last.map_or(Value::Null, |e| opt_i64_json_val(e.li)),
                        );
                    }
                }
                Ok(Value::Object(m))
            }
            "probeBcRingMeta" => {
                let token = str_arg(op, "token");
                let mut m = Map::new();
                let state = match rec.fa.get_token_state(&token) {
                    Some(s) => s,
                    None => {
                        m.insert("noState".to_string(), Value::Bool(true));
                        return Ok(Value::Object(m));
                    }
                };
                match &state._bc_ring {
                    None => {
                        m.insert("isUndefined".to_string(), Value::Bool(true));
                        m.insert("isNull".to_string(), Value::Bool(false));
                        m.insert("length".to_string(), Value::Number(0.into()));
                    }
                    Some(None) => {
                        m.insert("isUndefined".to_string(), Value::Bool(false));
                        m.insert("isNull".to_string(), Value::Bool(true));
                        m.insert("length".to_string(), Value::Number(0.into()));
                    }
                    Some(Some(ring)) => {
                        m.insert("isUndefined".to_string(), Value::Bool(false));
                        m.insert("isNull".to_string(), Value::Bool(false));
                        m.insert(
                            "length".to_string(),
                            Value::Number((ring.len() as i64).into()),
                        );
                        let first = ring.first();
                        let last = ring.last();
                        let put_entry = |m: &mut Map<String, Value>, prefix: &str, e: Option<&richer_fa::types::BcRingEntry>| {
                            let get_num = |f: &richer_fa::types::JsField<f64>| -> Value {
                                match f {
                                    richer_fa::types::JsField::Missing
                                    | richer_fa::types::JsField::Undefined => js_undefined(),
                                    richer_fa::types::JsField::Null => Value::Null,
                                    richer_fa::types::JsField::Value(x) => jsnum::encode_number(*x),
                                }
                            };
                            let get_str = |f: &richer_fa::types::JsField<String>| -> Value {
                                match f {
                                    richer_fa::types::JsField::Missing
                                    | richer_fa::types::JsField::Undefined => js_undefined(),
                                    richer_fa::types::JsField::Null => Value::Null,
                                    richer_fa::types::JsField::Value(s) => Value::String(s.clone()),
                                }
                            };
                            match e {
                                None => {
                                    m.insert(format!("{}Ms", prefix), Value::Null);
                                    m.insert(format!("{}W", prefix), Value::Null);
                                    m.insert(format!("{}Side", prefix), Value::Null);
                                    m.insert(format!("{}Bnb", prefix), Value::Null);
                                }
                                Some(e) => {
                                    m.insert(format!("{}Ms", prefix), get_num(&e.ms));
                                    m.insert(format!("{}W", prefix), get_str(&e.w));
                                    m.insert(format!("{}Side", prefix), get_str(&e.side));
                                    m.insert(format!("{}Bnb", prefix), get_num(&e.bnb));
                                }
                            }
                        };
                        put_entry(&mut m, "first", first);
                        put_entry(&mut m, "last", last);
                    }
                }
                Ok(Value::Object(m))
            }
            _ => Err(HarnessError::error(format!("[harness] 未知 op: {}", kind))),
        }
    }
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

/// JS `tokenAddress` truthiness for static mark API: falsy (null/undefined/""/0/false/NaN)
/// -> None; truthy values use `String(x)`.
fn decode_truthy_token(v: Option<&Value>) -> Option<String> {
    match v {
        None => None,
        Some(Value::Null) => None,
        Some(x) if value_is_nullish(x) => None,
        Some(x) if !value_truthy(x) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(other) => Some(jsnum::to_string_value(&jsnum::decode_value(other))),
    }
}

/// JS `String(tokenAddress || '').toLowerCase()` lookup key: falsy -> empty string.
fn decode_lookup_token(v: Option<&Value>) -> Option<String> {
    match decode_truthy_token(v) {
        Some(s) => Some(s),
        None => None,
    }
}

fn roster_arg(op: &Value) -> Option<Vec<String>> {
    match op.get("wallets") {
        Some(v) if !value_is_nullish(v) => parse_wallet_list(v),
        _ => None,
    }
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

fn opt_key_str(op: &Value) -> Option<String> {
    match op.get("positionKey") {
        Some(Value::String(s)) => Some(s.clone()),
        _ => None,
    }
}

fn opt_i64_json_val(v: Option<i64>) -> Value {
    match v {
        Some(x) => Value::Number(x.into()),
        None => Value::Null,
    }
}

fn parse_coord_opt(v: Option<&Value>) -> Option<i64> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) if value_is_js_undefined(x) => None,
        Some(x) => {
            let n = value_to_number(x);
            if n.is_finite() {
                Some(n as i64)
            } else {
                None
            }
        }
    }
}

fn parse_opt_time(v: Option<&Value>) -> Option<f64> {
    match v {
        None | Some(Value::Null) => None,
        Some(x) if value_is_js_undefined(x) => None,
        Some(x) => value_strict_number_opt(Some(x)),
    }
}

fn parse_js_opt_f64(v: Option<&Value>) -> JsOptF64 {
    match v {
        None => JsOptF64::Undefined,
        Some(Value::Null) => JsOptF64::Null,
        Some(x) if value_is_js_undefined(x) => JsOptF64::Undefined,
        Some(x) => match value_strict_number_opt(Some(x)) {
            Some(n) => JsOptF64::Number(n),
            None => JsOptF64::Number(f64::NAN),
        },
    }
}

fn parse_premise_arg(v: Option<&Value>) -> PremiseArg {
    match v {
        None => PremiseArg::Clear,
        Some(Value::Null) => PremiseArg::Clear,
        Some(x) if value_is_js_undefined(x) => PremiseArg::Clear,
        Some(Value::Object(m)) => {
            let confirm_type_id = match m.get("confirmTypeId") {
                Some(Value::String(s)) => Some(s.clone()),
                _ => None,
            };
            let num = |k: &str| -> Option<f64> {
                match m.get(k) {
                    Some(x) if !value_is_nullish(x) => value_strict_number_opt(Some(x)),
                    _ => None,
                }
            };
            let since_ms = num("sinceMs");
            let timeout_ms = num("timeoutMs");
            let confirm_gate = match m.get("confirmGate") {
                Some(Value::Bool(false)) => Some(false),
                Some(Value::Bool(true)) => Some(true),
                _ => None,
            };
            let (confirm_condition, invalid) = match m.get("confirmCondition") {
                None => (None, false),
                Some(Value::Null) => (None, false),
                Some(x) if value_is_js_undefined(x) => (None, false),
                Some(Value::String(s)) => (Some(s.clone()), false),
                Some(_) => (None, true),
            };
            PremiseArg::Set(EntryPremiseInput {
                confirm_type_id,
                since_ms,
                timeout_ms,
                confirm_gate,
                confirm_condition,
                confirm_condition_invalid: invalid,
            })
        }
        Some(_) => PremiseArg::Set(EntryPremiseInput::default()),
    }
}

fn parse_burst_cfg(v: Option<&Value>) -> BurstCooldownConfig {
    let default = BURST_COOLDOWN_DEFAULTS;
    let obj = match v {
        Some(Value::Object(m)) => Some(m),
        _ => None,
    };
    let field = |name: &str, def: f64| -> f64 {
        match obj.and_then(|m| m.get(name)) {
            None => def,
            Some(x) if value_is_nullish(x) => def,
            Some(x) => {
                let n = value_strict_number_opt(Some(x))
                    .or_else(|| value_to_opt_f64(Some(x)))
                    .unwrap_or(f64::NAN);
                if n == 0.0 || n.is_nan() {
                    def
                } else {
                    n
                }
            }
        }
    };
    BurstCooldownConfig {
        check1_sec: field("check1Sec", default.check1_sec),
        check1_min_absorb_bnb: field("check1MinAbsorbBnb", default.check1_min_absorb_bnb),
        check2_confirm_sec: field("check2ConfirmSec", default.check2_confirm_sec),
        check2_sec: field("check2Sec", default.check2_sec),
        check2_min_absorb_bnb: field("check2MinAbsorbBnb", default.check2_min_absorb_bnb),
    }
}

fn burst_view_to_json(v: &richer_core::fa_pure_monitors::BurstCooldownView) -> Value {
    let mut m = Map::new();
    m.insert("t0Ms".to_string(), jsnum::encode_number(v.t0_ms));
    m.insert(
        "crewSize".to_string(),
        Value::Number((v.crew_size as i64).into()),
    );
    m.insert("crewBnb".to_string(), jsnum::encode_number(v.crew_bnb));
    m.insert("w1Bnb".to_string(), jsnum::encode_number(v.w1_bnb));
    m.insert("w2Bnb".to_string(), jsnum::encode_number(v.w2_bnb));
    m.insert(
        "w2SoFarBnb".to_string(),
        jsnum::encode_number(v.w2_so_far_bnb),
    );
    m.insert(
        "lastAbs1Ms".to_string(),
        match v.last_abs1_ms {
            Some(x) => jsnum::encode_number(x),
            None => Value::Null,
        },
    );
    m.insert(
        "lastAbs2Ms".to_string(),
        match v.last_abs2_ms {
            Some(x) => jsnum::encode_number(x),
            None => Value::Null,
        },
    );
    Value::Object(m)
}

fn fixture_dir() -> PathBuf {
    match std::env::var("RICER_FA_T4H_FIXTURES") {
        Ok(p) if !p.is_empty() => PathBuf::from(p),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fa/t4h"),
    }
}


fn check_rounded_keys_exact(js: &Value, rust: &Value, path: &str, out: &mut Vec<String>) {
    const STRICT: [&str; 5] = [
        "tradesPerSecSinceLaunch",
        "freshWalletHoldPct",
        "buyCountRatioPct",
        "secSinceLastExit",
        "secSinceEntrySmallSellBundle",
    ];
    match (js, rust) {
        (Value::Object(jm), Value::Object(rm)) => {
            for k in STRICT {
                if let (Some(jv), Some(rv)) = (jm.get(k), rm.get(k)) {
                    if let (Some(jf), Some(rf)) = (jv.as_f64(), rv.as_f64()) {
                        if jf.to_bits() != rf.to_bits() {
                            out.push(format!(
                                "{}.{}: rounded key not exact js={} rust={}",
                                path, k, jf, rf
                            ));
                        }
                    }
                }
            }
            let mut keys: Vec<&String> = jm.keys().chain(rm.keys()).collect();
            keys.sort();
            keys.dedup();
            for k in keys {
                if let (Some(jv), Some(rv)) = (jm.get(k), rm.get(k)) {
                    check_rounded_keys_exact(jv, rv, &format!("{}.{}", path, k), out);
                }
            }
        }
        (Value::Array(ja), Value::Array(ra)) => {
            if ja.len() == ra.len() {
                for (i, (jv, rv)) in ja.iter().zip(ra.iter()).enumerate() {
                    check_rounded_keys_exact(jv, rv, &format!("{}[{}]", path, i), out);
                }
            }
        }
        _ => {}
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum FixtureMode {
    Full,
    IndependentOnly,
}

struct FixtureMeta {
    scope: String,
    requires: Vec<String>,
    independent_ids: IndexSet<String>,
    integration_ids: IndexSet<String>,
}

const KNOWN_PREREQS: [&str; 9] = [
    "T4a", "T4b", "T4c", "T4d", "T4e", "T4f", "T4g", "T4h", "T4i",
];

/// Prerequisite slices whose Rust implementation has landed in this workspace.
fn prereq_landed(req: &str) -> bool {
    matches!(req, "T4a" | "T4b" | "T4c" | "T4d" | "T4e" | "T4f" | "T4g" | "T4h")
}

fn integration_enabled() -> bool {
    match std::env::var("T4H_INTEGRATION") {
        Ok(v) => {
            let t = v.trim().to_ascii_lowercase();
            !(t.is_empty() || t == "0" || t == "false" || t == "off")
        }
        Err(_) => false,
    }
}

fn parse_string_set(
    v: Option<&Value>,
    name: &str,
    field: &str,
) -> Result<IndexSet<String>, String> {
    match v {
        None => Ok(IndexSet::new()),
        Some(Value::Array(arr)) => {
            let mut out = IndexSet::new();
            for item in arr {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("{}: {} entry not string", name, field))?;
                out.insert(s.to_string());
            }
            Ok(out)
        }
        Some(_) => Err(format!("{}: {} not array", name, field)),
    }
}

fn fixture_meta(def: &Value, name: &str) -> Result<FixtureMeta, String> {
    let scope = def
        .get("scope")
        .and_then(|v| v.as_str())
        .unwrap_or("independent")
        .to_string();
    if !matches!(scope.as_str(), "independent" | "both" | "integration") {
        return Err(format!("{}: invalid scope {:?}", name, scope));
    }
    let requires = match def.get("requires") {
        None => Vec::new(),
        Some(Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("{}: requires entry not string", name))?;
                if !KNOWN_PREREQS.contains(&s) {
                    return Err(format!("{}: unknown requires {:?}", name, s));
                }
                out.push(s.to_string());
            }
            out
        }
        Some(_) => return Err(format!("{}: requires not array", name)),
    };
    let expect_ids = parse_string_set(def.get("expectIds"), name, "expectIds")?;
    let js_only_ids = parse_string_set(def.get("jsOnlyExpectIds"), name, "jsOnlyExpectIds")?;
    for id in &js_only_ids {
        if !expect_ids.contains(id) {
            return Err(format!(
                "{}: jsOnlyExpectIds {} not declared in expectIds",
                name, id
            ));
        }
    }
    if let Some(ops) = def.get("ops").and_then(|v| v.as_array()) {
        for op in ops {
            if matches!(op.get("jsOnly"), Some(Value::Bool(true))) {
                if let Some(id) = op.get("expectId").and_then(|v| v.as_str()) {
                    if !js_only_ids.contains(id) {
                        return Err(format!(
                            "{}: jsOnly op expectId {} not declared in jsOnlyExpectIds",
                            name, id
                        ));
                    }
                }
            }
        }
    }
    parse_projection_keys(def, name)?;
    let mut independent_ids: IndexSet<String> = IndexSet::new();
    let mut integration_ids: IndexSet<String> = IndexSet::new();
    if let Some(seg) = def.get("segmentExpectIds") {
        let obj = seg
            .as_object()
            .ok_or_else(|| format!("{}: segmentExpectIds not object", name))?;
        for (k, v) in obj {
            let ids = parse_string_set(Some(v), name, &format!("segmentExpectIds.{}", k))?;
            match k.as_str() {
                "independent" => independent_ids = ids,
                "integration" => integration_ids = ids,
                other => {
                    return Err(format!(
                        "{}: unknown segmentExpectIds key {:?}",
                        name, other
                    ))
                }
            }
        }
        for id in &independent_ids {
            if !expect_ids.contains(id) {
                return Err(format!(
                    "{}: segmentExpectIds.independent {} not in expectIds",
                    name, id
                ));
            }
            if integration_ids.contains(id) {
                return Err(format!("{}: expectId {} in both segments", name, id));
            }
        }
        for id in &integration_ids {
            if !expect_ids.contains(id) {
                return Err(format!(
                    "{}: segmentExpectIds.integration {} not in expectIds",
                    name, id
                ));
            }
        }
        for id in &expect_ids {
            if !independent_ids.contains(id) && !integration_ids.contains(id) {
                return Err(format!(
                    "{}: expectId {} missing from segmentExpectIds",
                    name, id
                ));
            }
        }
        if scope == "independent" && !integration_ids.is_empty() {
            return Err(format!(
                "{}: scope independent but segmentExpectIds.integration non-empty",
                name
            ));
        }
        if scope == "integration" && !independent_ids.is_empty() {
            return Err(format!(
                "{}: scope integration but segmentExpectIds.independent non-empty",
                name
            ));
        }
        if scope == "both" && (independent_ids.is_empty() || integration_ids.is_empty()) {
            return Err(format!(
                "{}: scope both requires both independent and integration expectIds",
                name
            ));
        }
    } else {
        match scope.as_str() {
            "independent" => {
                independent_ids = expect_ids.clone();
            }
            "integration" => {
                integration_ids = expect_ids.clone();
            }
            _ => return Err(format!("{}: scope both requires segmentExpectIds", name)),
        }
    }
    Ok(FixtureMeta {
        scope,
        requires,
        independent_ids,
        integration_ids,
    })
}

/// For `scope:"both"` Phase-1 runs: all ops up to (and including) the last
/// independent-segment expect op; integration setup ops that follow are not
/// executed and integration expects are not compared.
fn independent_op_limit(def: &Value, meta: &FixtureMeta, name: &str) -> Result<usize, String> {
    let ops = def
        .get("ops")
        .and_then(|v| v.as_array())
        .ok_or_else(|| format!("{}: ops not array", name))?;
    let mut last_ind: Option<usize> = None;
    let mut first_int: Option<usize> = None;
    for (i, op) in ops.iter().enumerate() {
        if let Some(id) = op.get("expectId").and_then(|v| v.as_str()) {
            if meta.integration_ids.contains(id) {
                if first_int.is_none() {
                    first_int = Some(i);
                }
            }
            if meta.independent_ids.contains(id) {
                if let Some(fi) = first_int {
                    return Err(format!(
                        "{}: independent expectId {} (op {}) after integration expectId (op {})",
                        name, id, i, fi
                    ));
                }
                last_ind = Some(i);
            }
        }
    }
    let limit = last_ind.map(|i| i + 1).unwrap_or(0);
    let mut seen: IndexSet<String> = IndexSet::new();
    for op in ops.iter().take(limit) {
        if let Some(id) = op.get("expectId").and_then(|v| v.as_str()) {
            if meta.independent_ids.contains(id) {
                seen.insert(id.to_string());
            }
        }
    }
    for id in &meta.independent_ids {
        if !seen.contains(id) {
            return Err(format!(
                "{}: independent expectId {} has no op before integration segment",
                name, id
            ));
        }
    }
    Ok(limit)
}

fn run_fixture_file(path: &Path, mode: FixtureMode) -> Result<(), String> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let text = fs::read_to_string(path).map_err(|e| format!("{}: read: {}", name, e))?;
    let def: Value =
        serde_json::from_str(&text).map_err(|e| format!("{}: parse: {}", name, e))?;
    let meta = fixture_meta(&def, &name)?;
    let op_limit = match mode {
        FixtureMode::Full => None,
        FixtureMode::IndependentOnly => Some(independent_op_limit(&def, &meta, &name)?),
    };
    let tmp = TempDir::new();
    let harness = Harness::new(&def, tmp).map_err(|e| format!("{}: init: {}", name, e.message))?;
    let (expect_actual, events_actual) = harness
        .run_with_limit(&def, op_limit)
        .map_err(|e| format!("{}: run: {}", name, e.message))?;

    let opts = CompareOptions {
        float_abs_tol: 1e-9,
        float_rel_tol: 1e-9,
        max_diffs: 40,
    };
    let js_only_ids = parse_string_set(def.get("jsOnlyExpectIds"), &name, "jsOnlyExpectIds")?;
    let mut expect_js = def.get("expect").cloned().unwrap_or(Value::Null);
    if let Some(map) = expect_js.as_object_mut() {
        for id in &js_only_ids {
            map.remove(id);
        }
        if mode == FixtureMode::IndependentOnly {
            let extra: Vec<String> = map
                .keys()
                .filter(|k| !meta.independent_ids.contains(*k))
                .cloned()
                .collect();
            for k in extra {
                map.remove(&k);
            }
        }
    }
    let mut expect_actual = expect_actual;
    for id in &js_only_ids {
        expect_actual.remove(id);
    }
    if mode == FixtureMode::IndependentOnly {
        let extra: Vec<String> = expect_actual
            .keys()
            .filter(|k| !meta.independent_ids.contains(*k))
            .cloned()
            .collect();
        for k in extra {
            expect_actual.remove(&k);
        }
    }
    let actual_expect_val = Value::Object(expect_actual);
    let diffs = compare_json(&expect_js, &actual_expect_val, &opts);
    if !diffs.is_empty() {
        let mut msg = format!("{}: expect diffs ({}):", name, diffs.len());
        for d in diffs.iter().take(12) {
            msg.push_str(&format!(
                "\n  {} [{}] js={:?} rust={:?}",
                d.path, d.reason, d.js, d.rust
            ));
        }
        return Err(msg);
    }

    let mut exact_issues = Vec::new();
    check_rounded_keys_exact(&expect_js, &actual_expect_val, "$", &mut exact_issues);
    if !exact_issues.is_empty() {
        return Err(format!(
            "{}: rounded-key exact diffs:\n  {}",
            name,
            exact_issues.join("\n  ")
        ));
    }

    let events_js_all = def
        .get("events")
        .cloned()
        .unwrap_or(Value::Array(Vec::new()));
    let events_js = match mode {
        FixtureMode::Full => events_js_all,
        FixtureMode::IndependentOnly => {
            let arr = events_js_all
                .as_array()
                .cloned()
                .ok_or_else(|| format!("{}: events not array", name))?;
            if events_actual.len() > arr.len() {
                return Err(format!(
                    "{}: independent segment emitted {} events > fixture total {}",
                    name,
                    events_actual.len(),
                    arr.len()
                ));
            }
            Value::Array(arr[..events_actual.len()].to_vec())
        }
    };
    let events_actual_val = Value::Array(events_actual);
    let ev_diffs = compare_json(&events_js, &events_actual_val, &opts);
    if !ev_diffs.is_empty() {
        let mut msg = format!("{}: events diffs ({}):", name, ev_diffs.len());
        for d in ev_diffs.iter().take(12) {
            msg.push_str(&format!(
                "\n  {} [{}] js={:?} rust={:?}",
                d.path, d.reason, d.js, d.rust
            ));
        }
        return Err(msg);
    }
    let mut ev_exact = Vec::new();
    check_rounded_keys_exact(&events_js, &events_actual_val, "$events", &mut ev_exact);
    if !ev_exact.is_empty() {
        return Err(format!(
            "{}: events rounded-key exact diffs:\n  {}",
            name,
            ev_exact.join("\n  ")
        ));
    }
    Ok(())
}

#[test]
fn t4h_all_fixtures_parity() {
    let dir = fixture_dir();
    assert!(
        dir.is_dir(),
        "T4h fixtures dir missing ({:?}); fixtures must exist (no silent skip)",
        dir
    );
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("read fixture dir")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "json").unwrap_or(false))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no T4h fixtures found in {:?}", dir);
    let integration = integration_enabled();
    let mut failures = Vec::new();
    let mut passed = 0usize;
    let mut pending_integration: Vec<String> = Vec::new();
    let mut pending_both_integration: Vec<String> = Vec::new();
    let mut unmet_requires: IndexSet<String> = IndexSet::new();
    for f in &files {
        let name = f
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let text = match fs::read_to_string(f) {
            Ok(t) => t,
            Err(e) => {
                failures.push(format!("{}: read: {}", name, e));
                continue;
            }
        };
        let def: Value = match serde_json::from_str(&text) {
            Ok(d) => d,
            Err(e) => {
                failures.push(format!("{}: parse: {}", name, e));
                continue;
            }
        };
        let meta = match fixture_meta(&def, &name) {
            Ok(m) => m,
            Err(e) => {
                failures.push(e);
                continue;
            }
        };
        let mode = match meta.scope.as_str() {
            "independent" => Some(FixtureMode::Full),
            "both" => Some(if integration {
                FixtureMode::Full
            } else {
                FixtureMode::IndependentOnly
            }),
            "integration" => {
                if integration {
                    Some(FixtureMode::Full)
                } else {
                    None
                }
            }
            _ => None,
        };
        let Some(mode) = mode else {
            pending_integration.push(name);
            continue;
        };
        if meta.scope == "both" && !integration {
            pending_both_integration.push(name.clone());
        }
        if mode == FixtureMode::Full && integration {
            for r in &meta.requires {
                if !prereq_landed(r) {
                    unmet_requires.insert(r.clone());
                }
            }
        }
        match run_fixture_file(f, mode) {
            Ok(()) => {
                passed += 1;
            }
            Err(e) => failures.push(e),
        }
    }
    if !pending_integration.is_empty() || !pending_both_integration.is_empty() {
        eprintln!(
            "integration fixtures pending: {} fixtures ({}){} — set T4H_INTEGRATION=1 to run",
            pending_integration.len(),
            pending_integration.join(", "),
            if pending_both_integration.is_empty() {
                String::new()
            } else {
                format!(
                    " + {} both-fixture integration segments ({})",
                    pending_both_integration.len(),
                    pending_both_integration.join(", ")
                )
            }
        );
    }
    if integration && !unmet_requires.is_empty() {
        eprintln!(
            "note: requires {:?} not yet landed in Rust; integration fixtures ran against the current T4h workspace surface (T4H_INTEGRATION=1)",
            unmet_requires
        );
    }
    if !failures.is_empty() {
        panic!(
            "T4h fixtures: {}/{} passed, {} pending integration, failures:\n{}",
            passed,
            files.len(),
            pending_integration.len(),
            failures.join("\n")
        );
    }
    eprintln!(
        "T4h fixtures: {}/{} PASS ({} pending integration fixtures + {} pending both-integration segments, T4H_INTEGRATION={})",
        passed,
        files.len(),
        pending_integration.len(),
        pending_both_integration.len(),
        integration
    );
}

#[test]
fn t4h_fixture_projection_metadata_matches_keys() {
    let dir = fixture_dir();
    assert!(
        dir.is_dir(),
        "T4h fixtures dir missing ({:?}); fixtures must exist (no silent skip)",
        dir
    );
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("read fixture dir")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "json").unwrap_or(false))
        .collect();
    files.sort();
    assert!(!files.is_empty());
    let expected: Vec<String> = T4H_KEYS.iter().map(|s| (*s).to_string()).collect();
    for f in files {
        let name = f
            .file_name()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_default();
        let text = fs::read_to_string(&f).expect("read fixture");
        let def: Value = serde_json::from_str(&text).expect("parse fixture");
        let meta = fixture_meta(&def, &name).unwrap_or_else(|e| panic!("{}", e));
        assert_eq!(
            def.get("scope").and_then(|v| v.as_str()),
            Some(meta.scope.as_str()),
            "scope mismatch in {:?}",
            f
        );
        assert_eq!(
            def.get("slice").and_then(|v| v.as_str()),
            Some("M1-T4h"),
            "slice mismatch in {:?}",
            f
        );
        assert_eq!(
            def.get("schemaVersion").and_then(|v| v.as_i64()),
            Some(1),
            "schemaVersion mismatch in {:?}",
            f
        );
        let proj = def.get("projection").expect("projection");
        let keys: Vec<String> = proj
            .get("sliceKeys")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(|s| s.to_string()))
                    .collect()
            })
            .unwrap_or_default();
        assert_eq!(keys, expected, "sliceKeys mismatch in {:?}", f);
        assert_eq!(
            proj.get("sliceKeyCount").and_then(|v| v.as_i64()),
            Some(67),
            "sliceKeyCount mismatch in {:?}",
            f
        );
        assert_eq!(
            proj.get("sliceKeySha256").and_then(|v| v.as_str()),
            Some(T4H_KEY_HASH),
            "sha mismatch in {:?}",
            f
        );
        assert_eq!(
            proj.get("fullFactorsProjected").and_then(|v| v.as_bool()),
            Some(true),
            "fullFactorsProjected mismatch in {:?}",
            f
        );
        let pk = parse_projection_keys(&def, &name).unwrap_or_else(|e| panic!("{}", e));
        assert!(pk.starts_with(&expected));
        assert_eq!(pk.len(), 67 + if proj.get("integrationKeys").map(|v| v.as_array().map(|a| a.len()).unwrap_or(0)).unwrap_or(0) == 1 { 1 } else { 0 });
        // expect keys exact match expectIds
        let expect_ids: IndexSet<String> = def
            .get("expectIds")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let expect_keys: IndexSet<String> = def
            .get("expect")
            .and_then(|v| v.as_object())
            .map(|m| m.keys().cloned().collect())
            .unwrap_or_default();
        assert_eq!(expect_keys, expect_ids, "expect keys != expectIds in {:?}", f);
    }
}

#[test]
fn t4h_state_field_whitelist_covers_slices() {
    assert_eq!(T4G_EXTRA_STATE_FIELDS.len(), 42);
    for f in T4F_EXTRA_STATE_FIELDS.iter().chain(T4G_EXTRA_STATE_FIELDS.iter()) {
        assert!(is_allowed_state_field(f), "state whitelist missing {}", f);
    }
    let defaults = t4g_default_state_fields();
    for f in T4G_EXTRA_STATE_FIELDS.iter() {
        assert!(
            defaults.iter().any(|x| x == f),
            "default state fields missing {}",
            f
        );
    }
}
