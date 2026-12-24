//! M1-T4c JS↔Rust fixture parity: runs every `rust/fixtures/fa/t4c/*.json`
//! fixture through the same op script as the JS harness and compares expected
//! values + emitted events (projection T4a∪T4b∪T4c = 200 keys, T4c progressive
//! keys conditional presence).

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
    value_is_nullish, value_string_opt, value_to_number, value_to_opt_f64,
    value_truthy,
};
use richer_core::jsnum::JsValue;
use richer_fa::holder_trend_detector::HolderTrendDetector;
use richer_fa::rsi::rsi;
use richer_fa::trend_detector::TrendDetector;
use richer_fa::window_floor::{dual_window_floor_stats, window_floor_stats};
use richer_fa::{
    FaConfig, FaError, FaLogger, FaTick, FactorAggregator, FactorMap, FactorValue, FlapFitTick,
    ProcessOptions, SharedFaState, TokenInfo, T4A_KEYS, T4B_KEYS, T4C_KEYS,
};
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
}

struct Harness {
    shared: Arc<Mutex<SharedFaState>>,
    instances: IndexMap<String, InstanceRec>,
    active: String,
    default_config: FaConfig,
    default_clock: f64,
    tmp_dir: TempDir,
    expect: Map<String, Value>,
    events: Vec<Value>,
    trend_det: Option<TrendDetector>,
    holder_det: Option<HolderTrendDetector>,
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

fn project_factors(factors: Option<&FactorMap>) -> Result<Value, HarnessError> {
    let map = match factors {
        None => return Ok(Value::Null),
        Some(m) => m,
    };
    let mut out = Map::new();
    // T4a/T4b keys must be present (strict).
    for k in T4A_KEYS.iter().chain(T4B_KEYS.iter()) {
        if T4C_KEYS.contains(k) {
            continue;
        }
        match map.get(k) {
            Some(fv) => {
                out.insert((*k).to_string(), factor_value_to_json(fv));
            }
            None => {
                return Err(HarnessError::error(format!(
                    "projectFactors: JS factors 缺少 T4a∪T4b 投影键 {}",
                    k
                )))
            }
        }
    }
    // T4c keys: conditional presence (progressive keys omitted when absent).
    for k in T4C_KEYS.iter() {
        if let Some(fv) = map.get(k) {
            out.insert((*k).to_string(), factor_value_to_json(fv));
        }
    }
    Ok(Value::Object(out))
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
        let mut h = Harness {
            shared,
            instances: IndexMap::new(),
            active: "default".to_string(),
            default_config: default_config.clone(),
            default_clock,
            tmp_dir,
            expect: Map::new(),
            events: Vec::new(),
            trend_det: None,
            holder_det: None,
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
        for name in names {
            let evs = match self.instances.get_mut(&name) {
                Some(rec) => rec.fa.drain_events(),
                None => Vec::new(),
            };
            for ev in evs {
                let factors = project_factors(Some(&ev.factors))?;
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

    fn run(mut self, def: &Value) -> Result<(Map<String, Value>, Vec<Value>), HarnessError> {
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
        if let Some(expected_events) = def.get("eventsExpectCount").and_then(|v| v.as_i64()) {
            if self.events.len() as i64 != expected_events {
                return Err(HarnessError::error(format!(
                    "[harness] eventsExpectCount 不符: 期望 {} 实得 {}",
                    expected_events,
                    self.events.len()
                )));
            }
        }
        if let Some(expect_ids) = def.get("expectIds").and_then(|v| v.as_array()) {
            let declared: IndexSet<String> = expect_ids
                .iter()
                .filter_map(|x| x.as_str().map(|s| s.to_string()))
                .collect();
            let from_ops: IndexSet<String> = ops
                .iter()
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
            for id in &declared {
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
                if !self.instances.contains_key(&name) {
                    return Err(HarnessError::error(format!(
                        "[harness] useInstance 不存在: {}",
                        name
                    )));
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
                self.shared = Arc::new(Mutex::new(SharedFaState::default()));
                Ok(js_undefined())
            }
            "getDetectors" | "callDetector" => self.run_detector_op(op, kind),
            _ => self.run_instance_op(op, kind),
        }
    }

    fn run_instance_op(&mut self, op: &Value, kind: &str) -> Result<Value, HarnessError> {
        let name = self.target_name(op);
        if !self.instances.contains_key(&name) {
            return Err(HarnessError::error(format!(
                "[harness] 实例不存在: {}",
                name
            )));
        }
        let tmp_str = self.tmp_dir.as_str();
        let rec = match self.instances.get_mut(&name) {
            Some(r) => r,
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
                        m.insert(
                            "factors".to_string(),
                            project_factors(res.factors.as_ref())?,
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
                    Ok(Some(fmap)) => project_factors(Some(&fmap)),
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
                project_factors(built.as_ref())
            }
            "buildTriggerFactorMap" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let needed = op.get("neededKeys");
                let is_null_like = match needed {
                    None => true,
                    Some(v) => value_is_nullish(v),
                };
                if !is_null_like {
                    return Err(HarnessError::error(
                        "[harness] buildTriggerFactorMap 非 null neededKeys 属 M1-T4i，不进 T4a 运行集",
                    ));
                }
                match rec.fa.build_trigger_factor_map(&token, now, None) {
                    Ok(f) => project_factors(f.as_ref()),
                    Err(e) => Err(HarnessError::from_fa(e)),
                }
            }
            "getFactorKeys" => {
                let keys = rec.fa.get_factor_keys(now);
                let mut sorted: Vec<String> = keys.into_iter().collect();
                sorted.sort();
                if sorted.len() == 23 {
                    let mut m = Map::new();
                    m.insert(
                        "$jsSet".to_string(),
                        Value::Array(sorted.into_iter().map(Value::String).collect()),
                    );
                    return Ok(Value::Object(m));
                }
                let set: IndexSet<&str> = sorted.iter().map(|s| s.as_str()).collect();
                for k in T4A_KEYS.iter().chain(T4B_KEYS.iter()).chain(T4C_KEYS.iter()) {
                    if !set.contains(k) {
                        return Err(HarnessError::error(format!(
                            "[harness] getFactorKeys 缺 T4c 投影键 {}",
                            k
                        )));
                    }
                }
                // T4d adds 75 keys to the full probe; project back onto the T4c
                // slice union (matching the JS T4c harness).
                let mut union: Vec<String> = T4A_KEYS
                    .iter()
                    .chain(T4B_KEYS.iter())
                    .chain(T4C_KEYS.iter())
                    .map(|s| (*s).to_string())
                    .collect();
                union.sort();
                let mut m = Map::new();
                m.insert(
                    "$jsSet".to_string(),
                    Value::Array(union.into_iter().map(Value::String).collect()),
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
                    match rec.fa.snapshot_state_encoded(&token, None) {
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
            "callWindowFloorStats" => {
                let (arr, lp, now_f, win_sec) = floor_call_args(op, now, true);
                let res = window_floor_stats(&arr, lp.as_ref(), now_f, win_sec);
                Ok(res.to_json())
            }
            "callDualWindowFloorStats" => {
                let (arr, lp, now_f, _) = floor_call_args(op, now, false);
                let res = dual_window_floor_stats(&arr, lp.as_ref(), now_f);
                Ok(res.to_json())
            }
            "callWindowFloorBatch" => {
                let cases = op
                    .get("cases")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default();
                let mut out = Vec::with_capacity(cases.len());
                for c in &cases {
                    let arr = match c.get("arr") {
                        Some(Value::Array(a)) => a.clone(),
                        _ => Vec::new(),
                    };
                    let lp = match c.get("lastPruned") {
                        Some(v) if !value_is_nullish(v) => Some(v.clone()),
                        _ => None,
                    };
                    let now_f = num_arg(c.get("now"));
                    let win_sec = match c.get("winSec") {
                        None => 180.0,
                        Some(v) => num_arg(Some(v)),
                    };
                    let w = window_floor_stats(&arr, lp.as_ref(), now_f, win_sec);
                    let dual = dual_window_floor_stats(&arr, lp.as_ref(), now_f);
                    let mut entry = Map::new();
                    entry.insert("w".to_string(), w.to_json());
                    entry.insert("dual".to_string(), dual.to_json());
                    out.push(Value::Object(entry));
                }
                Ok(Value::Array(out))
            }
            "callRsi" => {
                let closes: Vec<f64> = match op.get("closes") {
                    Some(Value::Array(a)) => a.iter().map(value_to_number).collect(),
                    _ => Vec::new(),
                };
                let period = num_arg(op.get("period"));
                match rsi(&closes, period) {
                    Some(v) => Ok(jsnum::encode_number(v)),
                    None => Ok(Value::Null),
                }
            }
            "callFlexFallLegFactors" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match rec.fa.call_flex_fall_leg_factors_encoded(&token, now) {
                    Some(v) => Ok(v),
                    None => Err(HarnessError::error(format!(
                        "[harness] callFlexFallLegFactors: token {} 无 state",
                        token
                    ))),
                }
            }
            "callTrendCognitionFactors" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let needed = parse_needed_keys(op.get("neededKeys"))?;
                match rec
                    .fa
                    .call_trend_cognition_factors_encoded(&token, now, needed.as_ref())
                {
                    Some(v) => Ok(v),
                    None => Err(HarnessError::error(format!(
                        "[harness] callTrendCognitionFactors: token {} 无 state",
                        token
                    ))),
                }
            }
            "callHolderHistoryFactors" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match rec.fa.call_holder_history_factors_encoded(&token, None) {
                    Some(v) => Ok(v),
                    None => Err(HarnessError::error(format!(
                        "[harness] callHolderHistoryFactors: token {} 无 state",
                        token
                    ))),
                }
            }
            "callBlockRiseLegFactors" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match rec.fa.call_block_rise_leg_factors_encoded(&token) {
                    Some(v) => Ok(v),
                    None => Err(HarnessError::error(format!(
                        "[harness] callBlockRiseLegFactors: token {} 无 state",
                        token
                    ))),
                }
            }
            "callTradedBlockChgFactors" => {
                let token = op
                    .get("token")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                match rec.fa.call_traded_block_chg_factors_encoded(&token) {
                    Some(v) => Ok(v),
                    None => Err(HarnessError::error(format!(
                        "[harness] callTradedBlockChgFactors: token {} 无 state",
                        token
                    ))),
                }
            }
            _ => Err(HarnessError::error(format!("[harness] 未知 op: {}", kind))),
        }
    }

    fn ensure_trend_det(&mut self, config: Option<&Value>, force_fresh: bool) {
        if force_fresh || self.trend_det.is_none() {
            let jv = match config {
                Some(v) => jsnum::decode_value(v),
                None => JsValue::Object(Vec::new()),
            };
            self.trend_det = Some(TrendDetector::from_config(Some(&jv)));
        }
    }

    fn ensure_holder_det(&mut self, config: Option<&Value>, force_fresh: bool) {
        if force_fresh || self.holder_det.is_none() {
            let jv = match config {
                Some(v) => jsnum::decode_value(v),
                None => JsValue::Object(Vec::new()),
            };
            self.holder_det = Some(HolderTrendDetector::from_config(Some(&jv)));
        }
    }

    fn run_detector_op(&mut self, op: &Value, kind: &str) -> Result<Value, HarnessError> {
        if kind == "getDetectors" {
            self.ensure_trend_det(None, false);
            self.ensure_holder_det(None, false);
            let mut m = Map::new();
            if let Some(det) = self.trend_det.as_ref() {
                m.insert(
                    "_trendDetector".to_string(),
                    jsnum::encode_value(&det.to_js_value()),
                );
            }
            if let Some(det) = self.holder_det.as_ref() {
                m.insert(
                    "_holderTrendDetector".to_string(),
                    jsnum::encode_value(&det.to_js_value()),
                );
            }
            return Ok(Value::Object(m));
        }
        let which = op.get("which").and_then(|v| v.as_str()).unwrap_or("");
        if which != "trend" && which != "holderTrend" {
            return Err(HarnessError::error(format!(
                "[harness] 未知 detector: {}",
                which
            )));
        }
        let method = op.get("method").and_then(|v| v.as_str()).unwrap_or("");
        let cfg_val = op.get("config");
        let force_fresh = match cfg_val {
            None => false,
            Some(v) => !matches!(jsnum::decode_value(v), JsValue::Undefined),
        };
        let input_jv = match op.get("input") {
            Some(v) => jsnum::decode_value(v),
            None => JsValue::Undefined,
        };
        let arr_input = |jv: &JsValue| -> Option<Vec<f64>> {
            match jv {
                JsValue::Array(items) => {
                    Some(items.iter().map(jsnum::to_number_value).collect())
                }
                _ => None,
            }
        };
        if which == "trend" {
            self.ensure_trend_det(cfg_val, force_fresh);
            if method == "updateConfig" {
                if let Some(det) = self.trend_det.as_mut() {
                    return Ok(jsnum::encode_value(&det.update_config(&input_jv)));
                }
            }
            let det = match self.trend_det.as_ref() {
                Some(d) => d,
                None => return Err(HarnessError::error("[harness] detector 不存在")),
            };
            return match method {
                "detect" => {
                    let nums = arr_input(&input_jv);
                    Ok(jsnum::encode_value(&det.detect_js(nums.as_deref())))
                }
                "calculateCV" => {
                    let nums = arr_input(&input_jv).unwrap_or_default();
                    Ok(jsnum::encode_number(det.calculate_cv(&nums)))
                }
                "confirmDirection" => {
                    let nums = arr_input(&input_jv).unwrap_or_default();
                    Ok(jsnum::encode_value(&det.confirm_direction_js(&nums)))
                }
                "calculateTrendStrength" => {
                    let nums = arr_input(&input_jv).unwrap_or_default();
                    Ok(jsnum::encode_value(&det.calculate_trend_strength_js(&nums)))
                }
                "linearRegressionSlope" | "calculateLinearRegressionSlope" => {
                    let nums = arr_input(&input_jv).unwrap_or_default();
                    Ok(jsnum::encode_number(
                        det.calculate_linear_regression_slope(&nums),
                    ))
                }
                "median" => {
                    let nums = arr_input(&input_jv).unwrap_or_default();
                    Ok(jsnum::encode_number(det.median(&nums)))
                }
                "fourStepMethod" => {
                    let nums = arr_input(&input_jv).unwrap_or_default();
                    Ok(jsnum::encode_value(&det.four_step_method_js(&nums)))
                }
                _ => Err(HarnessError::error(format!(
                    "[harness] 未知 detector method: {}",
                    method
                ))),
            };
        }
        self.ensure_holder_det(cfg_val, force_fresh);
        if method == "updateConfig" {
            if let Some(det) = self.holder_det.as_mut() {
                return Ok(jsnum::encode_value(&det.update_config(&input_jv)));
            }
        }
        let det = match self.holder_det.as_ref() {
            Some(d) => d,
            None => return Err(HarnessError::error("[harness] detector 不存在")),
        };
        match method {
            "detect" => {
                let nums = arr_input(&input_jv);
                Ok(jsnum::encode_value(&det.detect_js(nums.as_deref())))
            }
            "calculateCV" => {
                let nums = arr_input(&input_jv).unwrap_or_default();
                Ok(jsnum::encode_number(det.calculate_cv(&nums)))
            }
            "confirmDirection" => {
                let nums = arr_input(&input_jv).unwrap_or_default();
                Ok(jsnum::encode_value(&det.confirm_direction_js(&nums)))
            }
            "calculateTrendStrength" => {
                let nums = arr_input(&input_jv).unwrap_or_default();
                Ok(jsnum::encode_value(&det.calculate_trend_strength_js(&nums)))
            }
            "calculateDecreaseStats" => {
                let nums = arr_input(&input_jv);
                Ok(jsnum::encode_value(
                    &det.calculate_decrease_stats(nums.as_deref()),
                ))
            }
            "linearRegressionSlope" | "calculateLinearRegressionSlope" => {
                let nums = arr_input(&input_jv).unwrap_or_default();
                Ok(jsnum::encode_number(
                    det.calculate_linear_regression_slope(&nums),
                ))
            }
            "median" => {
                let nums = arr_input(&input_jv).unwrap_or_default();
                Ok(jsnum::encode_number(det.median(&nums)))
            }
            "fourStepMethod" => {
                let nums = arr_input(&input_jv).unwrap_or_default();
                Ok(jsnum::encode_value(&det.four_step_method_js(&nums)))
            }
            _ => Err(HarnessError::error(format!(
                "[harness] 未知 detector method: {}",
                method
            ))),
        }
    }
}

fn num_arg(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(x) => match value_to_opt_f64(Some(x)) {
            Some(n) => n,
            None => f64::NAN,
        },
    }
}

fn floor_call_args(
    op: &Value,
    clock_now: f64,
    _with_win: bool,
) -> (Vec<Value>, Option<Value>, f64, f64) {
    if let Some(Value::Array(args)) = op.get("args") {
        let arr = match args.first() {
            Some(Value::Array(a)) => a.clone(),
            _ => Vec::new(),
        };
        let lp = match args.get(1) {
            Some(v) if !value_is_nullish(v) => Some(v.clone()),
            _ => None,
        };
        let now_f = num_arg(args.get(2));
        let win = num_arg(args.get(3));
        return (arr, lp, now_f, win);
    }
    let arr = match op.get("arr") {
        Some(Value::Array(a)) => a.clone(),
        _ => Vec::new(),
    };
    let lp = match op.get("lastPruned") {
        Some(v) if !value_is_nullish(v) => Some(v.clone()),
        _ => None,
    };
    let now_f = match op.get("now") {
        Some(v) => num_arg(Some(v)),
        None => clock_now as f64,
    };
    let win = match op.get("winSec") {
        Some(v) => num_arg(Some(v)),
        None => f64::NAN,
    };
    (arr, lp, now_f, win)
}

fn parse_needed_keys(v: Option<&Value>) -> Result<Option<IndexSet<String>>, HarnessError> {
    match v {
        None => Ok(None),
        Some(x) if value_is_nullish(x) => Ok(None),
        Some(Value::Array(a)) => {
            let mut set = IndexSet::new();
            for item in a {
                if let Value::String(s) = item {
                    set.insert(s.clone());
                } else {
                    set.insert(jsnum::to_string_value(&jsnum::decode_value(item)));
                }
            }
            Ok(Some(set))
        }
        Some(Value::Object(m)) if m.len() == 1 && m.contains_key("$jsSet") => {
            let mut set = IndexSet::new();
            if let Some(Value::Array(a)) = m.get("$jsSet") {
                for item in a {
                    if let Value::String(s) = item {
                        set.insert(s.clone());
                    } else {
                        set.insert(jsnum::to_string_value(&jsnum::decode_value(item)));
                    }
                }
            }
            Ok(Some(set))
        }
        _ => Err(HarnessError::error(
            "[harness] callTrendCognitionFactors.neededKeys 须为 null/数组/Set",
        )),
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

fn fixture_dir() -> PathBuf {
    match std::env::var("RICER_FA_T4C_FIXTURES") {
        Ok(p) if !p.is_empty() => PathBuf::from(p),
        _ => PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/fa/t4c"),
    }
}


fn check_rounded_keys_exact(js: &Value, rust: &Value, path: &str, out: &mut Vec<String>) {
    const STRICT: [&str; 40] = [
        "tradesPerSecSinceLaunch",
        "freshWalletHoldPct",
        "buyCountRatioPct",
        "athVsFloorPct",
        "athVsLaunchPct",
        "currentVsFloorPct",
        "currentVsLaunchPct",
        "launchConstVsPct",
        "launchMinVsFloorPct",
        "minVsFirstPricePct",
        "mcapFromPeakPct",
        "minCurVs180sPct",
        "minCurVs300sPct",
        "priceVsMean180Pct",
        "riseLegSec",
        "riseLegAmplPct",
        "riseLegStartVsFirstPct",
        "riseConcentrationPct",
        "riseConcentrationEndPct",
        "riseLegTailJumpSharePct",
        "surgeStartSec",
        "fallLegSec",
        "fallLegDepthPct",
        "fallLegSecAfterEntry",
        "fallLegDepthPctAfterEntry",
        "fallLegMaxDrop3sPct",
        "tradedBlkConcPct",
        "fallLegSecFlex",
        "fallLegDepthPctFlex",
        "fallLegSecFlexAfterEntry",
        "fallLegDepthPctFlexAfterEntry",
        "legMaxGapSec",
        "legGapRatioPct",
        "legPreGapBuyBnb",
        "legPostGapBuyBnb",
        "legPrePostBuyRatioPct",
        "tradedBlkChg5Pct",
        "tradedBlkChg10Pct",
        "tradedBlkChg20Pct",
        "minMaxBlockSpan",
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

fn run_fixture_file(path: &Path) -> Result<(), String> {
    let name = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let text = fs::read_to_string(path).map_err(|e| format!("{}: read: {}", name, e))?;
    let def: Value =
        serde_json::from_str(&text).map_err(|e| format!("{}: parse: {}", name, e))?;
    let tmp = TempDir::new();
    let harness = Harness::new(&def, tmp).map_err(|e| format!("{}: init: {}", name, e.message))?;
    let (expect_actual, events_actual) = harness
        .run(&def)
        .map_err(|e| format!("{}: run: {}", name, e.message))?;

    let opts = CompareOptions {
        float_abs_tol: 1e-9,
        float_rel_tol: 1e-9,
        max_diffs: 40,
    };
    let expect_js = def.get("expect").cloned().unwrap_or(Value::Null);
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

    let events_js = def
        .get("events")
        .cloned()
        .unwrap_or(Value::Array(Vec::new()));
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
fn t4c_all_fixtures_parity() {
    let dir = fixture_dir();
    if !dir.is_dir() {
        eprintln!("T4c fixtures dir missing ({:?}); skipping", dir);
        return;
    }
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("read fixture dir")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "json").unwrap_or(false))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no T4c fixtures found in {:?}", dir);
    let mut failures = Vec::new();
    let mut passed = 0usize;
    for f in &files {
        match run_fixture_file(f) {
            Ok(()) => {
                passed += 1;
            }
            Err(e) => failures.push(e),
        }
    }
    if !failures.is_empty() {
        panic!(
            "T4c fixtures: {}/{} passed, failures:\n{}",
            passed,
            files.len(),
            failures.join("\n")
        );
    }
    eprintln!("T4c fixtures: {}/{} PASS", passed, files.len());
}


#[test]
fn t4c_fixture_projection_metadata_matches_keys() {
    let dir = fixture_dir();
    if !dir.is_dir() {
        eprintln!("T4c fixtures dir missing ({:?}); skipping", dir);
        return;
    }
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("read fixture dir")
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.extension().map(|x| x == "json").unwrap_or(false))
        .collect();
    files.sort();
    assert!(!files.is_empty());
    let expected_sha = "62cec88441a81b71ebb77f8a1c331fa24687430a6f568c4907d21b866231fa86";
    for f in files {
        let text = fs::read_to_string(&f).expect("read fixture");
        let def: Value = serde_json::from_str(&text).expect("parse fixture");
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
        let expected: Vec<String> = T4C_KEYS.iter().map(|s| (*s).to_string()).collect();
        assert_eq!(keys, expected, "sliceKeys mismatch in {:?}", f);
        assert_eq!(
            proj.get("sliceKeySha256").and_then(|v| v.as_str()),
            Some(expected_sha),
            "sha mismatch in {:?}",
            f
        );
        assert_eq!(def.get("schemaVersion").and_then(|v| v.as_i64()), Some(1));
    }
}
