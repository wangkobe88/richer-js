//! M2-T5/T6/T7 production loop runtime: real buy path (T110, pointType, unified
//! v2 gate layer via M3 services, signal rows/metadata, execution), real sell
//! execution core (`_emitSellSignal`/`_forceSellAllRemaining`), and integration
//! with `BacktestExecution` + `ReplaySink` (WriteBuffer seam).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};

use richer_core::sell_debounce::{
    resolve_sell_leg_debounce, sell_debounce_bypass_trace, sell_debounce_fire_trace, FireInfo,
};
use richer_core::sell_confirm_debouncer::SellLegOpts;
use richer_core::fp_retry_tracker::{
    FpRegisterInput, FpRetryTracker, FpTickCheck,
};
use richer_engine::factor_adapter::adapter_for_frame;
use richer_engine::ledger::sell_card_sizing;
use richer_engine::token_pool::PoolToken;
use richer_strategy::condition_evaluator::KnownKeys;
use richer_strategy::strategy::value::{JsVal, OrderedMap};
use richer_strategy::strategy::{
    classify_point_type, classify_point_type_with, classify_point_type_with_token_type,
    EvalOptions, PointTypeEntry, PointTypeRuntime, Strategy, StrategyEngine,
};
use richer_strategy::strategy::token_lifecycle::{
    compile_token_lifecycle_config, validate_token_type_refs_against, LifecycleSegmentBuilder,
    LifecycleSegment, TokenLifecycleConfig, TokenLifecycleTracker,
};
use richer_strategy::FactorKeySet;
use serde_json::{json, Map, Value};

use crate::backtest_exec::{
    build_signal_row, BacktestExecution, ExecutionConfig, PointTypeCardQuota,
};
use crate::backtest_io::{build_signal_status_update, decimal_from_f64};
use crate::config::{BacktestConfig, ParsedStopLoss};
use crate::determinism::{Clock, ClockSite, IdGenerator};
use crate::init::BacktestStrategyBundle;
use crate::js_json::{self, JsonValue};
use crate::logging::LogLevel;
use crate::prebuy::{
    build_pre_buy_check_factor_values, default_pre_buy_check_metadata,
    default_pre_buy_check_projection,
};
use crate::pure::{stop_loss_hit, StopLossKind};
use crate::replay::{
    ForceSellOutcome, ForceSellRequest, HardExitKind, LoopFa, LoopRuntime, PremiseConfirmGate,
    PremiseVerdict, ReplayCtx, ReplayState,
};
use crate::engine_load::ReplayTick;
use crate::write_disabled::js_truthy_pub;
use richer_engine::r#abstract::buy_path::evaluate_gate_layer_pure;
use richer_engine::r#abstract::gate_orchestrator::{AnalysisGateServices, GateLayerContext};
use richer_engine::r#abstract::lifecycle::{
    build_factor_values_for_time_series, factor_results_to_jsval, jsval_to_json,
    pool_token_eligibility_jsval,
    pool_token_fsf_jsval,
    pool_token_to_jsval,
};
use richer_engine::r#abstract::signals::TradeOutcome;
use richer_engine::r#abstract::hard_exit::{
    first_block_exit_strategy, is_stall_sell_leg, stop_loss_price_strategy, stop_loss_time_strategy,
};
use richer_fa::types::FactorMap;
use richer_analysis::buy_point::service::{BuyPointCheckService, PullTicks, ServiceDeps as BpDeps};
use richer_analysis::cheat_service::{CheatCheckService, ServiceDeps as CheatDeps};
use richer_analysis::tpa_service::TpaGateService;
use richer_analysis::tpa_io::TpaDeps;
use richer_analysis::engine_contract::stall_trigger_context;
use richer_engine::r#abstract::sell_gate_wrapper::{sell_debounce_type_key, SellGateWrapper};
use richer_engine::r#abstract::scans::burst_cooldown_desc;
use richer_engine::r#abstract::premise::{
    premise_arm_at_fill, premise_confirm_gate, premise_leg_yields, premise_observe,
    premise_throttle_unanchor, revert_premise_round, PremiseConfirmGateCall,
    PremiseConfirmGateOutcome, PremiseEvaluator, PremiseObserveVerdict, PremiseState,
    PREMISE_CONFIRMED_GATE_LOG, PREMISE_CONFIRMED_LOG, PREMISE_EVAL_ERROR_LOG,
    PREMISE_FAIL_EXIT_LOG,
};
use richer_engine::r#abstract::hard_exit::{
    is_premise_fail_leg, burst_cooldown_strategy, first_block_exit_hit, no_buy_exit_hit, no_buy_exit_strategy,
    post_fill_rt_wave_exit_hit, post_fill_rt_wave_exit_strategy, post_fill_wash_exit_hit,
    post_fill_wash_exit_strategy, slam_no_cover_exit_hit, slam_no_cover_exit_strategy,
    HardExitView,
};
use richer_engine::r#abstract::lifecycle::factor_map_to_jsval;
use richer_engine::r#abstract::gate_orchestrator::FactorChecksPreBuyJudge;

struct CtxClock<'a> {
    clock: &'a dyn Clock,
    site: ClockSite,
}
impl richer_engine::traits::Clock for CtxClock<'_> {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms(self.site).map(|v| v as f64).unwrap_or(0.0)
    }
}

fn ordered_map_to_js(m: &OrderedMap) -> JsVal {
    JsVal::object_from(m.entries().to_vec())
}

fn extract_sell_gate(fsf: &JsVal) -> Option<(Value, Value)> {
    let gl = fsf.prop("gateLayer");
    if !gl.js_truthy() {
        return None;
    }
    let pt = fsf.prop("pointType");
    Some((jsval_to_json(&pt), jsval_to_json(&gl)))
}

struct FaPremiseAdapter<'a> {
    fa: &'a mut dyn LoopFa,
}
impl PremiseState for FaPremiseAdapter<'_> {
    fn get_entry_premise(&self, token: &str) -> Option<richer_fa::types::EntryPremise> {
        self.fa.get_entry_premise(token)
    }
    fn set_entry_premise(&mut self, token: &str, arg: richer_fa::types::PremiseArg) -> bool {
        self.fa.set_entry_premise(token, arg)
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        self.fa.mark_entry_premise_checking(token)
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        self.fa.release_entry_premise_checking(token)
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        self.fa.confirm_entry_premise(token, at_ms)
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        self.fa.mark_entry_premise_failed(token)
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.fa.revert_entry_anchors(token)
    }
}

struct RuntimeHardView<'a> {
    fa: &'a mut dyn LoopFa,
    _state: &'a ReplayState,
}
impl HardExitView for RuntimeHardView<'_> {
    fn first_block_buyer_exit(&self, token: &str) -> Option<richer_fa::types::FirstBlockExit> {
        self.fa.get_first_block_buyer_exit(token)
    }
    fn clear_first_block_buyer_exit(&mut self, token: &str) {
        self.fa.clear_first_block_buyer_exit(token);
    }
    fn entry_premise(&self, token: &str) -> Option<richer_fa::types::EntryPremise> {
        self.fa.get_entry_premise(token)
    }
    fn post_fill_buy_stats(&self, token: &str) -> Option<richer_fa::types::PostFillBuyStats> {
        self.fa.get_post_fill_buy_stats(token, "default", 0.0)
    }
    fn post_fill_wash_stats(&self, token: &str) -> Option<richer_fa::types::PostFillWashStats> {
        self.fa.get_post_fill_wash_stats(token, "default", 0.0)
    }
    fn post_fill_rt_wave_stats(
        &self,
        token: &str,
        now_ms: Option<f64>,
    ) -> Option<richer_fa::types::PostFillRtWaveStats> {
        self.fa.get_post_fill_rt_wave_stats(token, "default", now_ms.unwrap_or(0.0))
    }
    fn slam_no_cover_exit(&self, token: &str, now_ms: f64) -> Option<richer_fa::types::SlamHit> {
        self.fa.get_slam_no_cover_exit(token, now_ms)
    }
}

fn jsval_to_serde(v: &JsVal) -> Value {
    jsval_to_json(v)
}

pub struct RuntimeInit {
    pub experiment_id: String,
    pub initial_balance: f64,
    pub trade_amount: f64,
    pub per_card_bnb: Option<f64>,
    pub write_normal_signals: bool,
    pub signal_gate_real: bool,
    pub unified_gate_layer: bool,
    pub pack_cheat_check: bool,
    pub pack_act_front: bool,
    pub pack_buy_point: bool,
    pub pack_factor_check: bool,
    pub pack_point_type: bool,
    pub ws_cfg_raw: Value,
    pub tpa_gate: Value,
    pub tpa_load_active: bool,
    pub factor_sell_filter: Option<Value>,
    pub stop_loss: ParsedStopLoss,
    pub sell_hard_exits_enabled: bool,
    pub burst_cooldown: bool,
    pub burst_cooldown_config: Option<richer_core::fa_shared_constants::BurstCooldownConfig>,
    pub stalled_sell_leg_scan_enabled: bool,
    pub stalled_scan_after_sec: f64,
    pub max_sell_debounce_ms: f64,
    pub premise_enabled: bool,
    pub premise_fail_exit_active: bool,
    pub cum_loss_lock_pct: Option<f64>,
    pub strategy_engine: StrategyEngine,
    pub buy_trigger_keys: Option<Vec<String>>,
    pub trigger_cheap_keys: Option<Vec<String>>,
    pub sg_excluded_ids: Option<Vec<String>>,
    pub point_type_active_by_id: Option<OrderedMap>,
    pub point_type_card_quota: Option<OrderedMap>,
    pub sell_point_type_active_by_id: OrderedMap,
    pub sell_point_type_policy_by_id: Option<OrderedMap>,
    pub premise_by_type: Vec<(String, richer_strategy::strategy::NormalizedPremise)>,
    pub premise_leg_ids: richer_strategy::strategy::PremiseLegIds,
}

impl RuntimeInit {
    pub fn from_backtest(base: &BacktestConfig, bundle: &BacktestStrategyBundle) -> Result<Self, String> {
        let cards_enabled = base.per_card_bnb.is_some();
        let _ = cards_enabled;
        let init_bal = base.initial_balance.js_to_number();
        let initial_balance = if init_bal.is_finite() { init_bal } else { 100.0 };
        let ws_cfg_raw = jsval_to_serde(&JsVal::from_json_value(&{
            let s = base.ws_cfg_raw.stringify();
            serde_json::from_str(&s).unwrap_or(Value::Object(Map::new()))
        }));
        Ok(Self {
            experiment_id: base.experiment_id.clone().unwrap_or_default(),
            initial_balance,
            trade_amount: base.trade_amount,
            per_card_bnb: base.per_card_bnb,
            write_normal_signals: base.write_normal_signals,
            signal_gate_real: base.signal_gate_real,
            unified_gate_layer: bundle.unified_gate_layer,
            pack_cheat_check: bundle.pack_cheat_check,
            pack_act_front: bundle.pack_act_front,
            pack_buy_point: bundle.pack_buy_point,
            pack_factor_check: bundle.pack_factor_check,
            pack_point_type: bundle.pack_point_type,
            ws_cfg_raw,
            tpa_gate: jsval_to_serde(&JsVal::from_json_value(&{
                let s = base.tpa_gate.stringify();
                serde_json::from_str(&s).unwrap_or(Value::Object(Map::new()))
            })),
            tpa_load_active: bundle.tpa_load_active,
            factor_sell_filter: base.factor_sell_filter.as_ref().map(|v| {
                serde_json::from_str(&v.stringify()).unwrap_or(Value::Null)
            }),
            stop_loss: base.stop_loss.clone(),
            sell_hard_exits_enabled: base.sell_hard_exits_enabled,
            burst_cooldown: bundle.burst_cooldown.is_some(),
            burst_cooldown_config: bundle.burst_cooldown.clone(),
            stalled_sell_leg_scan_enabled: bundle.stalled_sell_leg_scan_enabled,
            stalled_scan_after_sec: bundle.stalled_scan_after_sec,
            max_sell_debounce_ms: bundle.max_sell_debounce_ms,
            premise_enabled: bundle.premise_enabled,
            premise_fail_exit_active: bundle.premise_fail_exit_active,
            cum_loss_lock_pct: bundle.cum_loss_lock_pct,
            strategy_engine: build_engine_from_bundle(bundle)?,
            buy_trigger_keys: bundle.buy_trigger_keys.clone(),
            trigger_cheap_keys: bundle.trigger_cheap_keys.clone(),
            sg_excluded_ids: bundle.sg_excluded_ids.clone(),
            point_type_active_by_id: bundle.point_type_active_by_id.clone(),
            point_type_card_quota: bundle.point_type_card_quota.clone(),
            sell_point_type_active_by_id: bundle.sell_point_type_active_by_id.clone(),
            sell_point_type_policy_by_id: bundle.sell_point_type_policy_by_id.clone(),
            premise_by_type: bundle.premise_by_type.clone(),
            premise_leg_ids: bundle.premise_leg_ids.clone(),
        })
    }
}

/// StrategyEngine has no Clone; rebuild an equivalent engine from the resolved
/// backtest strategy config (same assembled legs the bundle loaded).
fn build_engine_from_bundle(
    bundle: &crate::init::BacktestStrategyBundle,
) -> Result<StrategyEngine, String> {
    let legs = richer_engine::r#abstract::strategy_pack::assemble_backtest_strategy_array(
        &bundle.strategy_config,
    );
    let mut eng = StrategyEngine::new();
    eng.load_strategies(&legs, None, None, None)
        .map_err(|e| e.message().to_string())?;
    Ok(eng)
}

// ───────────────────────────── memory pull ticks ─────────────────────────────

struct MemPullTicks {
    index: Arc<Mutex<Vec<(String, Vec<JsonValue>)>>>,
}

impl PullTicks for MemPullTicks {
    fn pull(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        // Direct `JsonValue slice -> JsVal` pull (no intermediate deep-cloned
        // `Vec<JsonValue>`): equivalent to `mem_pull_ticks_from_index` +
        // `js_json_to_jsval` row conversion, including in-place block_time
        // patching on the shared index rows and the capped head/tail merge.
        let mut g = self
            .index
            .lock()
            .map_err(|_| "tick index poisoned".to_string())?;
        let token_lower = token.to_lowercase();
        let rows: &mut Vec<JsonValue> = match g.iter_mut().find(|(k, _)| *k == token_lower) {
            Some((_, v)) => v,
            None => {
                return Ok(JsVal::object_pairs([
                    ("rows", JsVal::array(Vec::new())),
                    ("anchorTickCount", JsVal::Number(0.0)),
                    ("capped", JsVal::Bool(false)),
                    ("partial", JsVal::Bool(false)),
                ]))
            }
        };
        if rows.is_empty() {
            return Ok(JsVal::object_pairs([
                ("rows", JsVal::array(Vec::new())),
                ("anchorTickCount", JsVal::Number(0.0)),
                ("capped", JsVal::Bool(false)),
                ("partial", JsVal::Bool(false)),
            ]));
        }
        let mut cut = rows.len();
        if let Some(anchor) = anchor_ms {
            if anchor.is_finite() && anchor > 0.0 {
                let mut lo = 0usize;
                let mut hi = rows.len();
                while lo < hi {
                    let mid = lo + (hi - lo) / 2;
                    let ts = crate::pure::tick_ts_for_anchor(&rows[mid]);
                    if ts <= anchor {
                        lo = mid + 1;
                    } else {
                        hi = mid;
                    }
                }
                cut = lo;
            }
        }
        crate::pure::apply_block_time_patch(&mut rows[..cut])?;
        if cut <= crate::pure::PULL_LIMIT {
            let converted: Vec<JsVal> = rows[..cut].iter().map(js_json_to_jsval).collect();
            return Ok(JsVal::object_pairs([
                ("rows", JsVal::array(converted)),
                ("anchorTickCount", JsVal::Number(cut as f64)),
                ("capped", JsVal::Bool(false)),
                ("partial", JsVal::Bool(false)),
            ]));
        }
        let tail_start = cut - crate::pure::PULL_LIMIT;
        let tail = &rows[tail_start..cut];
        let head_end = rows.len().min(crate::pure::HEAD_LIMIT);
        let mut seen: Vec<String> = Vec::with_capacity(tail.len());
        for r in tail {
            seen.push(format!(
                "{}:{}",
                crate::pure::template_field(r, "block_number"),
                crate::pure::template_field(r, "log_index")
            ));
        }
        let mut out: Vec<JsVal> = Vec::new();
        for r in &rows[..head_end] {
            let key = format!(
                "{}:{}",
                crate::pure::template_field(r, "block_number"),
                crate::pure::template_field(r, "log_index")
            );
            if !seen.iter().any(|s| *s == key) {
                out.push(js_json_to_jsval(r));
            }
        }
        out.extend(tail.iter().map(js_json_to_jsval));
        Ok(JsVal::object_pairs([
            ("rows", JsVal::array(out)),
            ("anchorTickCount", JsVal::Number(tail.len() as f64)),
            ("capped", JsVal::Bool(true)),
            ("partial", JsVal::Bool(false)),
        ]))
    }
}

impl richer_analysis::cheat_service::types::PullTicksSource for MemPullTicks {
    fn pull_ticks(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        PullTicks::pull(self, token, anchor_ms)
    }
}

pub fn js_json_to_jsval(v: &JsonValue) -> JsVal {
    match v {
        JsonValue::Null => JsVal::Null,
        JsonValue::Bool(b) => JsVal::Bool(*b),
        JsonValue::Number(n) => JsVal::Number(*n),
        JsonValue::String(s) => JsVal::String(s.clone()),
        JsonValue::Array(items) => JsVal::array(items.iter().map(js_json_to_jsval).collect()),
        JsonValue::Object(entries) => JsVal::object_from(
            entries
                .iter()
                .map(|(k, v)| (k.clone(), js_json_to_jsval(v)))
                .collect(),
        ),
        JsonValue::Raw(raw) => js_json::parse_json(raw)
            .map(|x| js_json_to_jsval(&x))
            .unwrap_or(JsVal::Undefined),
    }
}

fn lowercase_key(s: &str) -> std::borrow::Cow<'_, str> {
    if s.bytes().all(|b| b < 0x80 && !b.is_ascii_uppercase()) {
        std::borrow::Cow::Borrowed(s)
    } else {
        std::borrow::Cow::Owned(s.to_lowercase())
    }
}

fn tick_num_json(x: f64) -> JsonValue {
    if !x.is_finite() {
        JsonValue::Null
    } else if x == 0.0 {
        JsonValue::Number(0.0)
    } else {
        JsonValue::Number(x)
    }
}

fn tick_num_jsval(x: f64) -> JsVal {
    if !x.is_finite() {
        JsVal::Null
    } else if x == 0.0 {
        JsVal::Number(0.0)
    } else {
        JsVal::Number(x)
    }
}

fn replay_tick_block_time(t: &ReplayTick, synth: bool) -> Option<String> {
    if let Some(bt) = &t.block_time {
        return Some(bt.clone());
    }
    if synth {
        if let Ok(iso) = crate::time_iso::to_iso_string(t.timestamp) {
            return Some(iso);
        }
    }
    None
}

/// Direct `ReplayTick` -> `JsonValue` row (exact mirror of the historical
/// `to_json()` + optional `vt`/`block_time` insert + stringify/parse round-trip).
fn replay_tick_to_jsonvalue(t: &ReplayTick, synth_block_time: bool) -> JsonValue {
    let mut out: Vec<(String, JsonValue)> = Vec::with_capacity(18);
    out.push(("token_address".into(), JsonValue::String(t.token_address.clone())));
    out.push(("trade_type".into(), JsonValue::String(t.trade_type.clone())));
    out.push(("trader_address".into(), JsonValue::String(t.trader_address.clone())));
    out.push((
        "sender_address".into(),
        match &t.sender_address {
            Some(s) => JsonValue::String(s.clone()),
            None => JsonValue::Null,
        },
    ));
    out.push(("price_bnb".into(), tick_num_json(t.price_bnb)));
    out.push((
        "price_usd".into(),
        match t.price_usd {
            Some(x) => tick_num_json(x),
            None => JsonValue::Null,
        },
    ));
    out.push(("bnb_amount".into(), tick_num_json(t.bnb_amount)));
    out.push(("token_amount".into(), tick_num_json(t.token_amount)));
    out.push(("block_number".into(), js_json::from_serde_value(&t.block_number_raw)));
    out.push(("timestamp".into(), tick_num_json(t.timestamp)));
    out.push(("tx_hash".into(), JsonValue::String(t.tx_hash.clone())));
    out.push(("log_index".into(), js_json::from_serde_value(&t.log_index_raw)));
    out.push(("price_outlier".into(), js_json::from_serde_value(&t.price_outlier)));
    out.push(("platform".into(), JsonValue::String(t.platform.clone())));
    out.push((
        "quote_token".into(),
        match &t.quote_token {
            Some(s) => JsonValue::String(s.clone()),
            None => JsonValue::Null,
        },
    ));
    if let Some(vt) = t.vt {
        out.push(("vt".into(), tick_num_json(vt)));
    }
    if let Some(bt) = replay_tick_block_time(t, synth_block_time) {
        out.push(("block_time".into(), JsonValue::String(bt)));
    }
    JsonValue::Object(out)
}

/// Direct `ReplayTick` -> `JsVal` mirror of the tick_vals path
/// (`to_json()` + synth block_time + `JsVal::from_json_value`).
fn replay_tick_to_jsval(t: &ReplayTick, synth_block_time: bool) -> JsVal {
    let mut out: Vec<(String, JsVal)> = Vec::with_capacity(18);
    out.push(("token_address".into(), JsVal::String(t.token_address.clone())));
    out.push(("trade_type".into(), JsVal::String(t.trade_type.clone())));
    out.push(("trader_address".into(), JsVal::String(t.trader_address.clone())));
    out.push((
        "sender_address".into(),
        match &t.sender_address {
            Some(s) => JsVal::String(s.clone()),
            None => JsVal::Null,
        },
    ));
    out.push(("price_bnb".into(), tick_num_jsval(t.price_bnb)));
    out.push((
        "price_usd".into(),
        match t.price_usd {
            Some(x) => tick_num_jsval(x),
            None => JsVal::Null,
        },
    ));
    out.push(("bnb_amount".into(), tick_num_jsval(t.bnb_amount)));
    out.push(("token_amount".into(), tick_num_jsval(t.token_amount)));
    out.push(("block_number".into(), JsVal::from_json_value(&t.block_number_raw)));
    out.push(("timestamp".into(), tick_num_jsval(t.timestamp)));
    out.push(("tx_hash".into(), JsVal::String(t.tx_hash.clone())));
    out.push(("log_index".into(), JsVal::from_json_value(&t.log_index_raw)));
    out.push(("price_outlier".into(), JsVal::from_json_value(&t.price_outlier)));
    out.push(("platform".into(), JsVal::String(t.platform.clone())));
    out.push((
        "quote_token".into(),
        match &t.quote_token {
            Some(s) => JsVal::String(s.clone()),
            None => JsVal::Null,
        },
    ));
    if let Some(vt) = t.vt {
        out.push(("vt".into(), tick_num_jsval(vt)));
    }
    if let Some(bt) = replay_tick_block_time(t, synth_block_time) {
        out.push(("block_time".into(), JsVal::String(bt)));
    }
    JsVal::object_from(out)
}

fn build_pull_index(ticks: &[ReplayTick]) -> Vec<(String, Vec<JsonValue>)> {
    let mut out: Vec<(String, Vec<JsonValue>)> = Vec::new();
    let mut pos: HashMap<String, usize> = HashMap::new();
    for t in ticks {
        let jv = replay_tick_to_jsonvalue(t, false);
        let key = lowercase_key(&t.token_address).into_owned();
        if let Some(&idx) = pos.get(&key) {
            out[idx].1.push(jv);
        } else {
            let idx = out.len();
            pos.insert(key.clone(), idx);
            out.push((key, vec![jv]));
        }
    }
    out
}

// ───────────────────────────── runtime ─────────────────────────────

#[derive(Clone)]
struct EligTokenCache {
    pairs: usize,
    execs: Vec<(String, u64, Option<u64>)>,
    js: JsVal,
}

pub struct BacktestRuntime {
    pub init: RuntimeInit,
    pub exec: BacktestExecution,
    pub clock: Arc<dyn Clock>,
    pub ids: Arc<dyn IdGenerator>,
    pub cards_enabled: bool,
    pub per_card_bnb: f64,
    gate_services: Option<AnalysisGateServices>,
    fsf: SellGateWrapper,
    premise_eval: PremiseEvaluator,
    /// Test/experiment parameterization seam: alternate point-type registry
    /// (default `None` = embedded production registry `point_types()`).
    point_type_runtime: Option<PointTypeRuntime<'static>>,
    fp_retry: FpRetryTracker,
    fp_inflight: HashSet<String>,
    sell_active_js: JsVal,
    sell_policy_js: JsVal,
    pull_index: Arc<Mutex<Vec<(String, Vec<JsonValue>)>>>,
    pull_ready: bool,
    tpa_wallet_ticks_injected: bool,
    trigger_counts: HashMap<String, HashMap<String, u64>>,
    trigger_last_at: HashMap<String, HashMap<String, f64>>,
    /// Precomputed `FactorKeySet` for `init.trigger_cheap_keys` (avoids rebuilding
    /// a ~108-key HashSet on every buy fire in `run_buy_evaluation`).
    cheap_key_set: Option<FactorKeySet>,
    pub buy_eval_count: u64,
    /// Cached minimal eligibility token-data JsVal (`pool_token_eligibility_jsval`)
    /// keyed by token: rebuilt only when completed_pairs / strategy_executions
    /// change. The shared empty object covers the common no-executions case.
    elig_empty_js: std::cell::RefCell<Option<JsVal>>,
    elig_cache: std::cell::RefCell<HashMap<String, EligTokenCache>>,
    pub buy_skipped_cheap: u64,
    pub buy_signal_rows: u64,
    pub gate_calls: u64,
    pub gate_skips: u64,
    /// 代币生命周期分类（实验 config.tokenLifecycle；None=关闭）。
    lifecycle_config: Option<TokenLifecycleConfig>,
    lifecycle_tracker: TokenLifecycleTracker,
    lifecycle_segments: LifecycleSegmentBuilder,
    lifecycle_last: HashMap<String, (i64, f64)>,
    lifecycle_run_id: Option<i64>,
}

impl BacktestRuntime {
    pub fn new(
        init: RuntimeInit,
        clock: Arc<dyn Clock>,
        ids: Arc<dyn IdGenerator>,
    ) -> Result<Self, String> {
        let cards_enabled = init.per_card_bnb.is_some();
        let per_card_bnb = init.per_card_bnb.unwrap_or(0.0);
        let exec = BacktestExecution::new(
            ExecutionConfig {
                experiment_id: init.experiment_id.clone(),
                initial_balance: decimal_from_f64(init.initial_balance),
                cards_enabled,
                per_card_bnb,
                trade_amount: init.trade_amount,
            },
            clock.clone(),
            ids.clone(),
        )?;
        let sell_active_js = ordered_map_to_js(&init.sell_point_type_active_by_id);
        let sell_policy_js = init
            .sell_point_type_policy_by_id
            .as_ref()
            .map(ordered_map_to_js)
            .unwrap_or(JsVal::Null);
        let cheap_key_set = init
            .trigger_cheap_keys
            .as_ref()
            .map(|keys| FactorKeySet::from_strings(keys.iter().cloned()));
        let mut fsf = SellGateWrapper::new();
        let raw_cfg_js = init
            .factor_sell_filter
            .as_ref()
            .map(JsVal::from_json_value);
        let fsf_logs = fsf
            .init(raw_cfg_js.as_ref(), &init.experiment_id, &sell_policy_js)
            .map_err(|e| format!("因子卖出过滤配置非法: {}", e.message))?;
        let mut init = init;
        init.factor_sell_filter = None;
        let _ = fsf_logs;
        let pull_index = Arc::new(Mutex::new(Vec::new()));
        let gate_services = if init.signal_gate_real
            && init.unified_gate_layer
            && (init.pack_cheat_check || init.pack_act_front || init.pack_buy_point)
        {
            Some(build_gate_services(&init, pull_index.clone())?)
        } else {
            None
        };
        Ok(Self {
            init,
            exec,
            clock,
            ids,
            cards_enabled,
            per_card_bnb,
            gate_services,
            fsf,
            premise_eval: PremiseEvaluator::new(),
            point_type_runtime: None,
            fp_retry: FpRetryTracker::default(),
            fp_inflight: HashSet::new(),
            sell_active_js,
            sell_policy_js,
            pull_index,
            pull_ready: false,
            tpa_wallet_ticks_injected: false,
            trigger_counts: HashMap::new(),
            trigger_last_at: HashMap::new(),
            cheap_key_set,
            buy_eval_count: 0,
            elig_empty_js: std::cell::RefCell::new(None),
            elig_cache: std::cell::RefCell::new(HashMap::new()),
            buy_skipped_cheap: 0,
            buy_signal_rows: 0,
            gate_calls: 0,
            gate_skips: 0,
            lifecycle_config: None,
            lifecycle_tracker: TokenLifecycleTracker::default(),
            lifecycle_segments: LifecycleSegmentBuilder::default(),
            lifecycle_last: HashMap::new(),
            lifecycle_run_id: None,
        })
    }

    /// 装载实验级代币生命周期分类配置（`config.tokenLifecycle`）；未知因子或
    /// 点位判据引用未定义类别时启动 fail-fast。
    pub fn set_token_lifecycle_config(&mut self, raw: &Value) -> Result<(), String> {
        let known_keys: HashSet<String> = richer_strategy::FactorKeySets::baseline()
            .fa
            .iter()
            .filter_map(|v| match v {
                richer_strategy::js_value::JsValue::String(s) => Some(s.to_string()),
                _ => None,
            })
            .collect();
        let cfg = compile_token_lifecycle_config(raw, Some(&known_keys))?;
        if let Some(c) = cfg.as_ref() {
            for t in richer_strategy::strategy::point_types() {
                if let Some(expr) = &t.condition_v2 {
                    validate_token_type_refs_against(c, &t.id, expr)?;
                }
            }
        }
        self.lifecycle_config = cfg;
        self.lifecycle_tracker = TokenLifecycleTracker::default();
        self.lifecycle_segments = LifecycleSegmentBuilder::default();
        self.lifecycle_last.clear();
        self.lifecycle_run_id = None;
        Ok(())
    }

    pub fn token_lifecycle_meta(&self, token: &str) -> Option<Value> {
        self.lifecycle_tracker.metadata_for(token)
    }

    fn persist_lifecycle(&mut self, segs: Vec<LifecycleSegment>, ctx: &mut ReplayCtx) {
        if segs.is_empty() {
            return;
        }
        let Some(cfg) = self.lifecycle_config.as_ref() else {
            return;
        };
        if self.lifecycle_run_id.is_none() {
            match ctx.sink.ensure_lifecycle_run(
                &self.init.experiment_id,
                &cfg.version,
                &cfg.definitions_json(),
                "engine",
            ) {
                Ok(id) => self.lifecycle_run_id = Some(id),
                Err(e) => {
                    ctx.logger.log(
                        LogLevel::Warn,
                        Some(&self.init.experiment_id),
                        "TokenLifecycle",
                        &format!("生命周期分类 run 初始化失败（不阻断回测）: {e}"),
                    );
                    return;
                }
            }
        }
        let run_id = self.lifecycle_run_id.unwrap_or(-1);
        if run_id < 0 {
            return;
        }
        let rows: Vec<Value> = segs
            .iter()
            .map(|s| lifecycle_segment_row(run_id, s))
            .collect();
        if let Err(e) = ctx.sink.upsert_lifecycle_segments(run_id, &rows) {
            ctx.logger.log(
                LogLevel::Warn,
                Some(&self.init.experiment_id),
                "TokenLifecycle",
                &format!("生命周期分类段落库失败（不阻断回测）: {e}"),
            );
        }
    }

    pub fn has_gate_services(&self) -> bool {
        self.gate_services.is_some()
    }

    /// Public FP-retry registration seam (same core as gate-FP-reject path;
    /// `signal_id` is the existing signal row id).
    pub fn fp_retry_register(
        &mut self,
        token_address: &str,
        leg_id: &str,
        signal_id: &str,
        budget: f64,
        now_ms: f64,
        strategy_name: &str,
    ) -> bool {
        let budget_json = serde_json::Number::from_f64(budget)
            .map(Value::Number)
            .unwrap_or(Value::Null);
        self.fp_retry
            .register(
                token_address,
                FpRegisterInput {
                    leg_id: Some(Value::String(leg_id.to_string())),
                    signal_id: Some(Value::String(signal_id.to_string())),
                    budget: budget_json,
                    now_ms: richer_core::js::JsNum::Number(now_ms),
                    strategy_name: Some(Value::String(strategy_name.to_string())),
                },
            )
            .is_some()
    }

    pub fn has_tpa_service(&self) -> bool {
        self.gate_services
            .as_ref()
            .map(|s| s.tpa.is_some())
            .unwrap_or(false)
    }

    /// Inject an alternate point-type registry (test/experiment parameterization
    /// seam; production default = embedded `point_types()`). Call after the
    /// strategy bundle has been resolved with the same registry so
    /// `point_type_active_by_id` matches.
    pub fn set_point_type_registry(&mut self, entries: Vec<PointTypeEntry>) {
        let registry_conditions: Vec<(String, String)> = entries
            .iter()
            .filter_map(|t| t.condition.clone().map(|c| (t.id.clone(), c)))
            .collect();
        self.premise_eval = PremiseEvaluator::with_registry(&registry_conditions);
        self.point_type_runtime = Some(PointTypeRuntime::from_owned(entries));
    }

    fn classify_point_type_current(
        &self,
        factors: &richer_strategy::FactorResults,
        token: &str,
    ) -> Option<richer_strategy::strategy::PointTypeInfo> {
        let tt = self
            .lifecycle_tracker
            .get(token)
            .map(|s| s.token_type.as_str());
        match &self.point_type_runtime {
            Some(rt) => classify_point_type_with_token_type(
                factors,
                self.init.point_type_active_by_id.as_ref(),
                rt,
                tt,
            ),
            None => classify_point_type_with_token_type(
                factors,
                self.init.point_type_active_by_id.as_ref(),
                richer_strategy::strategy::point_type::point_type_runtime(),
                tt,
            ),
        }
    }

    /// 注入代币级实际扣费率（lowercase addr → (buyRate, sellRate)），回测成交按此扣费。
    pub fn set_token_tax_fees(&mut self, fees: std::collections::HashMap<String, (f64, f64)>) {
        self.exec.set_token_tax_fees(fees);
    }

    /// Preload token_profiles rows (already fetched for `tokens`) into the
    /// runtime's TPA service cache (JS `preloadTokenProfiles` per-chunk effect).
    pub fn preload_tpa_token_profile_rows(
        &mut self,
        tokens: &[String],
        rows: Vec<richer_strategy::strategy::value::JsVal>,
    ) -> usize {
        let Some(svc) = self.gate_services.as_mut() else {
            return 0;
        };
        let Some(tpa) = svc.tpa.as_mut() else {
            return 0;
        };
        let mut resolved: HashMap<String, richer_strategy::strategy::value::JsVal> =
            HashMap::new();
        for r in rows {
            if !r.js_truthy() {
                continue;
            }
            let addr = r.prop("token_address");
            let key = match addr {
                richer_strategy::strategy::value::JsVal::String(s) => s,
                other => other.js_to_string(),
            };
            resolved.entry(key).or_insert(r);
        }
        for a in tokens {
            if tpa.token_profile_cache.contains_key(a.as_str()) {
                continue;
            }
            let row = resolved
                .get(a)
                .filter(|v| v.js_truthy())
                .cloned()
                .unwrap_or(richer_strategy::strategy::value::JsVal::Null);
            let norm = TpaGateService::normalize_token_profile(&row);
            tpa.token_profile_cache.insert(a.clone(), norm);
        }
        tpa.token_profile_cache.len()
    }

    /// Inject the full replay tick list into the runtime's TPA wallet index.
    /// Returns trader count reported by the service.
    pub fn set_tpa_wallet_ticks_index(&mut self, ticks: &[ReplayTick]) -> usize {
        let mut tick_vals: Vec<richer_strategy::strategy::value::JsVal> =
            Vec::with_capacity(ticks.len());
        for t in ticks {
            tick_vals.push(replay_tick_to_jsval(t, true));
        }
        if let Some(svc) = self.gate_services.as_mut() {
            if let Some(tpa) = svc.tpa.as_mut() {
                let n = tpa.set_wallet_ticks_index(
                    &richer_strategy::strategy::value::JsVal::array(tick_vals),
                );
                self.tpa_wallet_ticks_injected = true;
                return n;
            }
        }
        0
    }

    fn ensure_pull_index(&mut self, ctx: &ReplayCtx) {
        if self.pull_ready {
            return;
        }
        let idx = build_pull_index(ctx.ticks);
        if let Ok(mut g) = self.pull_index.lock() {
            *g = idx;
        }
        // TPA wallet/token tick index. The load pipeline already injects it
        // when TPA is active (`RuntimeTpaPort::set_wallet_ticks_index`), and no
        // gate reads TPA when no point type activates tpaCheck — skip the full
        // 330k-tick JsVal conversion + index rebuild in the inactive case.
        if self.init.tpa_load_active && !self.tpa_wallet_ticks_injected {
            let mut tick_vals: Vec<JsVal> = Vec::with_capacity(ctx.ticks.len());
            for t in ctx.ticks {
                tick_vals.push(replay_tick_to_jsval(t, true));
            }
            if let Some(svc) = self.gate_services.as_mut() {
                if let Some(tpa) = svc.tpa.as_mut() {
                    tpa.set_wallet_ticks_index(&JsVal::array(tick_vals));
                }
            }
        }
        self.pull_ready = true;
    }

    fn eligibility_token_jsval(&self, token_address: &str, token: &PoolToken) -> JsVal {
        let pairs = token.completed_pairs.len();
        let n_exec = token.strategy_executions.len();
        if n_exec == 0 && pairs == 0 {
            let mut empty = self.elig_empty_js.borrow_mut();
            if empty.is_none() {
                *empty = Some(pool_token_eligibility_jsval(token));
            }
            if let Some(v) = empty.as_ref() {
                return v.clone();
            }
        }
        {
            let cache = self.elig_cache.borrow();
            if let Some(c) = cache.get(token_address) {
                if c.pairs == pairs
                    && c.execs.len() == n_exec
                    && c.execs.iter().zip(token.strategy_executions.iter()).all(
                        |((id, count, last), (k, ex))| {
                            id == k
                                && *count == ex.count
                                && *last == ex.last_executed.map(f64::to_bits)
                        },
                    )
                {
                    return c.js.clone();
                }
            }
        }
        let js = pool_token_eligibility_jsval(token);
        let execs = token
            .strategy_executions
            .iter()
            .map(|(k, ex)| (k.clone(), ex.count, ex.last_executed.map(f64::to_bits)))
            .collect();
        self.elig_cache.borrow_mut().insert(
            token_address.to_string(),
            EligTokenCache {
                pairs,
                execs,
                js: js.clone(),
            },
        );
        js
    }

    #[allow(dead_code)]
    fn all_strategies_jsval(&self) -> Vec<JsVal> {
        self.init
            .strategy_engine
            .strategies()
            .iter()
            .map(|s| JsVal::from_json_value(&s.to_fixture_json()))
            .collect()
    }

    fn signal_gate_excluded_ids(&self, token_address: &str, now_ms: f64) -> Option<Vec<String>> {
        // Hot path (called on every buy fire): bail out on the trigger-count map
        // BEFORE touching any leg metadata, and read normalized SignalGate fields
        // straight from the loaded strategies instead of converting all strategies
        // to JsVal (to_fixture_json) on every call.
        let counts = self.trigger_counts.get(token_address)?;
        if counts.is_empty() {
            return None;
        }
        let last_at = self.trigger_last_at.get(token_address);
        let mut out = Vec::new();
        for s in self.init.strategy_engine.strategies() {
            let sg = match &s.signal_gate {
                Some(sg) => sg,
                None => continue,
            };
            let id = match &s.id {
                JsVal::String(id) => id,
                _ => continue,
            };
            let count = counts.get(id.as_str()).copied().unwrap_or(0) as f64;
            if count >= sg.max_triggers {
                out.push(id.clone());
                continue;
            }
            let cd_sec = sg.trigger_cooldown_sec;
            if cd_sec.is_finite() && cd_sec > 0.0 && now_ms.is_finite() {
                if let Some(last) = last_at.and_then(|m| m.get(id.as_str())) {
                    if now_ms - *last < cd_sec * 1000.0 {
                        out.push(id.clone());
                    }
                }
            }
        }
        if out.is_empty() {
            None
        } else {
            Some(out)
        }
    }

    fn trigger_count(&self, token: &str, leg_id: &str) -> u64 {
        self.trigger_counts
            .get(token)
            .and_then(|m| m.get(leg_id))
            .copied()
            .unwrap_or(0)
    }

    fn record_trigger(&mut self, token: &str, leg_id: &str, now_ms: f64) {
        let c = self
            .trigger_counts
            .entry(token.to_string())
            .or_default()
            .entry(leg_id.to_string())
            .or_insert(0);
        *c += 1;
        self.trigger_last_at
            .entry(token.to_string())
            .or_default()
            .insert(leg_id.to_string(), now_ms);
    }

    fn point_type_card_quota(&self, pt_type: Option<&str>) -> PointTypeCardQuota {
        let Some(t) = pt_type else {
            return PointTypeCardQuota::default();
        };
        let ratio = self
            .init
            .point_type_card_quota
            .as_ref()
            .and_then(|m| m.get(t))
            .map(|v| v.js_to_number())
            .filter(|n| n.is_finite() && *n > 0.0 && *n <= 1.0);
        match ratio {
            Some(r) => PointTypeCardQuota {
                quota_type: Some(t.to_string()),
                ratio: r,
                configured: true,
            },
            None => PointTypeCardQuota::default(),
        }
    }

    fn sync_state_from_exec(&self, state: &mut ReplayState) {
        state.cash = self.exec.current_balance().to_number();
        state.cash_decimal = Some(self.exec.current_balance().value_of());
        state.total_value_decimal = Some(self.exec.total_value().value_of());
        let positions = self.exec.positions();
        let mut new_holdings = indexmap::IndexMap::new();
        for (addr, amount, avg_price) in positions {
            let token = state.get_pool_token(&addr, Some("bsc")).cloned();
            let symbol = token
                .as_ref()
                .and_then(|t| t.symbol.clone())
                .unwrap_or_default();
            let buy_time = token.as_ref().and_then(|t| t.buy_time);
            new_holdings.insert(
                addr.clone(),
                crate::replay::Holding {
                    token_address: addr,
                    token_symbol: symbol,
                    amount: amount.to_number(),
                    entry_price: avg_price.to_number(),
                    buy_time,
                },
            );
        }
        state.holdings = new_holdings;
    }

    /// `_evaluateBuyPath` implementation (non-resume path + core resume).
    fn evaluate_buy_path(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        factors: &FactorMap,
        tick: Option<&Value>,
        now_ts: f64,
        trigger_only: bool,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) {
        if state.buying_tokens.contains(token_address) {
            return;
        }
        if state.token_blacklist.contains(token_address)
            || state.token_locks.contains(token_address)
        {
            return;
        }
        if let Some(lock) = self.init.cum_loss_lock_pct {
            let total = state.cum_loss_totals.get(token_address).copied().unwrap_or(0.0);
            if total <= lock {
                return;
            }
        }
        state.buying_tokens.insert(token_address.to_string());
        let _ = self.do_evaluate_buy_path(token_address, token, factors, tick, now_ts, trigger_only, ctx, state);
        state.buying_tokens.shift_remove(token_address);
        ctx.fa.clear_buy_fire(token_address);
    }

    #[allow(clippy::too_many_arguments)]
    fn do_evaluate_buy_path(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        factors: &FactorMap,
        tick: Option<&Value>,
        now_ts: f64,
        trigger_only: bool,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> Result<(), String> {
        // 1. init strategy executions when empty
        if state
            .get_pool_token(token_address, Some("bsc"))
            .map(|t| t.strategy_executions.is_empty())
            .unwrap_or(false)
        {
            let ids: Vec<String> = self
                .init
                .strategy_engine
                .strategies()
                .iter()
                .map(|s| s.id.js_to_string())
                .collect();
            let clk = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolScanNow };
            state
                .token_pool
                .init_strategy_executions(token_address, Some("bsc"), &ids);
            let _ = clk;
        }
        // 2. exclude ids
        let mut excl: Vec<String> = Vec::new();
        if self.init.signal_gate_real {
            if let Some(ids) = self.signal_gate_excluded_ids(token_address, now_ts) {
                excl.extend(ids);
            }
        } else if let Some(ids) = &self.init.sg_excluded_ids {
            excl.extend(ids.iter().cloned());
        }
        let opts = if excl.is_empty() {
            None
        } else {
            Some(EvalOptions::with_exclude_ids(excl.clone()))
        };

        // 3. strategy eval (fresh adapter frame)
        let factor_results = adapter_for_frame(factors);
        let strategy: Strategy = {
            let token_js = self.eligibility_token_jsval(token_address, token);
            match self.init.strategy_engine.evaluate(
                &factor_results,
                now_ts,
                Some(&token_js),
                Some("buy"),
                opts.as_ref(),
            ) {
                Ok(Some(s)) => s.clone(),
                Ok(None) => return Ok(()),
                Err(e) => {
                    ctx.logger.log(
                        LogLevel::Error,
                        Some(&self.init.experiment_id),
                        "BuyEval",
                        &format!("买入策略评估失败: {}", e.message()),
                    );
                    return Ok(());
                }
            }
        };

        // 4. triggerOnly full rebuild
        let mut factor_results_current = factor_results;
        let mut factors_current_owned: Option<FactorMap> = None;
        if trigger_only {
            if let Some(full) = ctx.fa.build_factor_map(token_address, now_ts) {
                factor_results_current = adapter_for_frame(&full);
                factors_current_owned = Some(full);
            }
        }
        let factors_ref: &FactorMap = factors_current_owned.as_ref().unwrap_or(factors);

        // 6. log
        let price = factor_field_number(factors_ref, "currentPrice").unwrap_or(0.0);
        let strat_name = strategy.name.js_to_string();
        ctx.logger.log(
            LogLevel::Info,
            Some(&self.init.experiment_id),
            "BuyEval",
            &format!("触发买入策略(回放): {} | price={:.4e}", strat_name, price),
        );

        // 5. premise leg yields (confirm leg already fired → early buy leg yields)
        if self.init.premise_enabled {
            let leg_id = strategy.id.js_to_string();
            let token_key = token_address.to_string();
            let confirm = premise_leg_yields(
                &leg_id,
                &self.init.premise_leg_ids,
                &|leg| self.trigger_count(&token_key, leg),
            );
            if let Some(cid) = confirm {
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "EntryPremise",
                    &format!("前提腿让位（确认腿已发过信号 {}）| {}", cid, leg_id),
                );
                return Ok(());
            }
        }

        // 8. T110 throttle
        let trade_count = factor_field_number(factors_ref, "tradeCount");
        let admission = ctx.buy_signal_throttle.admit(token_address, now_ts, trade_count);
        if !admission.ok {
            return Ok(());
        }
        if self.init.premise_enabled {
            premise_throttle_unanchor(
                true,
                &self.init.premise_leg_ids,
                &strategy.id.js_to_string(),
                token_address,
                now_ts,
                ctx.buy_signal_throttle,
            );
        }

        // 9. price
        let latest_price = price;
        if !(latest_price > 0.0) {
            return Ok(());
        }
        // 10. mark buy fire
        let fire_price_bnb = factor_field_number(factors_ref, "currentPriceBnb").unwrap_or(0.0);
        ctx.fa.mark_buy_fire(token_address, fire_price_bnb);

        // 11. pointType pre-classification
        let sg_leg_real = strategy.signal_gate.is_some() && self.init.signal_gate_real;
        let pt_info = if sg_leg_real && self.init.pack_point_type {
            self.classify_point_type_current(&factor_results_current, token_address)
        } else {
            None
        };
        let skip_normal_signal_write = pt_info
            .as_ref()
            .map(|p| p.type_id == "normal")
            .unwrap_or(false)
            && !self.init.write_normal_signals;

        // 12. signal construction / insert
        let factors_val = factor_map_to_jsval(factors_ref);
        let trend_factors = build_factor_values_for_time_series(&factors_val);
        let mut metadata = Map::new();
        metadata.insert("price".into(), Value::from(latest_price));
        metadata.insert(
            "strategyId".into(),
            jsval_to_serde(&strategy.id),
        );
        metadata.insert(
            "strategyName".into(),
            Value::String(strat_name.clone()),
        );
        let mut signal_gate_obj: Option<Value> = None;
        if let Some(sg) = &strategy.signal_gate {
            if self.init.signal_gate_real {
                let trigger_no = self.trigger_count(token_address, &strategy.id.js_to_string()) + 1;
                let sg_val = json!({
                    "legId": strategy.id.js_to_string(),
                    "triggerNo": trigger_no,
                    "maxTriggers": sg.max_triggers,
                    "cheatRecheck": sg.cheat_recheck,
                    "recheckCondition": sg.recheck_condition,
                    "bpPassLevels": sg.bp_pass_levels,
                });
                metadata.insert("signalGate".into(), sg_val.clone());
                signal_gate_obj = Some(sg_val);
            }
        }
        metadata.insert("trendFactors".into(), trend_factors.clone());
        let lifecycle_meta = self.token_lifecycle_meta(token_address);
        if let Some(lc) = &lifecycle_meta {
            metadata.insert("tokenLifecycle".into(), lc.clone());
        }

        let mut signal_id: Option<String> = None;
        if skip_normal_signal_write {
            state.metrics.total_signals += 1;
        } else {
            let signal_type = "BUY";
            let row = build_signal_row(
                &*self.ids,
                &self.init.experiment_id,
                token_address,
                token
                    .symbol
                    .as_deref()
                    .unwrap_or_default(),
                signal_type,
                "buy",
                80.0,
                &strat_name,
                Value::Object(metadata),
                now_ts,
            )?;
            let id = row
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or_default()
                .to_string();
            signal_id = Some(id.clone());
            ctx.sink.add_signal_insert(row);
            state.metrics.total_signals += 1;
            self.buy_signal_rows += 1;
        }

        // 13. gate section
        let mut t189_sbw_burst = false;
        if let Some(_sg) = &strategy.signal_gate {
            if self.init.signal_gate_real {
                // pointType stamp
                if pt_info.is_some() || lifecycle_meta.is_some() {
                    if let Some(sid) = &signal_id {
                        let mut upd = Map::new();
                        if let Some(pt) = &pt_info {
                            upd.insert("pointType".into(), jsval_to_serde(&pt.to_js_val()));
                        }
                        if let Some(lc) = &lifecycle_meta {
                            upd.insert("tokenLifecycle".into(), lc.clone());
                        }
                        ctx.sink.add_signal_update(
                            Value::String(sid.clone()),
                            json!({"metadata": Value::Object(upd)}),
                        );
                    }
                }
                if pt_info.as_ref().map(|p| p.type_id == "normal").unwrap_or(false) {
                    self.record_trigger(token_address, &strategy.id.js_to_string(), now_ts);
                    if let Some(sid) = &signal_id {
                        ctx.sink.add_signal_update(
                            Value::String(sid.clone()),
                            json!({"metadata": {
                                "execution_status": "blocked",
                                "execution_reason": "未归入任何点位类型（丢弃不交易）"
                            }}),
                        );
                    }
                    ctx.logger.log(
                        LogLevel::Info,
                        Some(&self.init.experiment_id),
                        "SignalGate",
                        &format!("🚫 点位类型未捕捉，丢弃不交易 | {}", token.symbol.clone().unwrap_or_default()),
                    );
                    return Ok(());
                }
                self.record_trigger(token_address, &strategy.id.js_to_string(), now_ts);
                if self.gate_services.is_some() {
                    self.ensure_pull_index(ctx);
                }
                let strategy_js = JsVal::from_json_value(&Value::Object({
                    let mut m = Map::new();
                    m.insert(
                        "id".into(),
                        jsval_to_serde(&strategy.id),
                    );
                    m.insert("name".into(), Value::String(strat_name.clone()));
                    m.insert("action".into(), Value::String("buy".into()));
                    if let Some(sg_o) = &signal_gate_obj {
                        m.insert("signalGate".into(), sg_o.clone());
                    }
                    m
                }));
                let token_js = gate_token_jsval(token, ctx.token_meta, token_address);
                let fa_state = ctx
                    .fa
                    .fa_state_jsval(token_address)
                    .unwrap_or(JsVal::Null);
                let policy = pt_info
                    .as_ref()
                    .map(|p| p.policy.clone())
                    .unwrap_or(JsVal::Null);
                let gl_ctx = GateLayerContext {
                    anchor_ms: Some(now_ts),
                    fire_price_bnb: Some(fire_price_bnb),
                    strategy_name: Some(strat_name.clone()),
                    signal_created_at: Some(now_ts),
                    point_type_policy: policy,
                    fire_factors: factors_val.clone(),
                    point_type_info: pt_info
                        .as_ref()
                        .map(|p| p.to_js_val())
                        .unwrap_or(JsVal::Null),
                };
                let outcome_res = match self.gate_services.as_mut() {
                    Some(svc) => {
                        self.gate_calls += 1;
                        evaluate_gate_layer_pure(
                            svc,
                            token_address,
                            &token_js,
                            &fa_state,
                            signal_id.as_deref(),
                            &strategy_js,
                            &gl_ctx,
                            &self.init.experiment_id,
                            self.init.pack_act_front,
                            false,
                        )
                    }
                    None => Err("门层服务未构造".to_string()),
                };
                let outcome = match outcome_res {
                    Ok(o) => o,
                    Err(e) => {
                        ctx.logger.log(
                            LogLevel::Warn,
                            Some(&self.init.experiment_id),
                            "GateLayer",
                            &format!("因子门异常: {}", e),
                        );
                        // fail-open on evaluation exception (spec gate layer catch)
                        if let Some(sid) = &signal_id {
                            ctx.sink.add_signal_update(
                                Value::String(sid.clone()),
                                build_signal_status_update(
                                    "failed",
                                    Some(&json!({"reason": format!("因子门异常: {}", e)})),
                                ),
                            );
                        }
                        return Ok(());
                    }
                };
                // effects: metadata → status failed → FA projection
                if let (Some(sid), Some(meta)) = (&signal_id, outcome.meta_update.as_ref()) {
                    ctx.sink.add_signal_update(
                        Value::String(sid.clone()),
                        json!({"metadata": jsval_to_serde(meta)}),
                    );
                }
                if let (Some(sid), Some(su)) = (&signal_id, outcome.status_update.as_ref()) {
                    let su_json = jsval_to_serde(su);
                    ctx.sink.add_signal_update(
                        Value::String(sid.clone()),
                        build_signal_status_update("failed", Some(&su_json)),
                    );
                }
                if let Some(proj) = outcome.fa_projection.as_ref() {
                    if !ctx
                        .fa
                        .set_factor_pre_buy_factors(token_address, &jsval_to_serde(proj))
                    {
                        ctx.logger.log(
                            LogLevel::Warn,
                            Some(&self.init.experiment_id),
                            "GateLayer",
                            &format!("FA setFactorPreBuyFactors 失败 | {}", token.symbol.clone().unwrap_or_default()),
                        );
                    }
                }
                t189_sbw_burst = outcome.t189_sbw_burst;
                if !outcome.pass {
                    let primary_gate_fp = matches!(
                        outcome.primary.prop("gate"),
                        JsVal::String(ref s) if s == "fp"
                    );
                    if primary_gate_fp {
                        if let (Some(sg), Some(sid)) = (&strategy.signal_gate, &signal_id) {
                            if sg.fp_retry > 0.0 {
                                let leg_id = strategy.id.js_to_string();
                                let budget_json = serde_json::Number::from_f64(sg.fp_retry)
                                    .map(Value::Number)
                                    .unwrap_or(Value::Null);
                                ctx.logger.log(
                                    LogLevel::Info,
                                    Some(&self.init.experiment_id),
                                    "FpRetry",
                                    &format!(
                                        "FP 拒后挂起重试 | budget={} signalId={}",
                                        sg.fp_retry, sid
                                    ),
                                );
                                if self
                                    .fp_retry
                                    .register(
                                        token_address,
                                        FpRegisterInput {
                                            leg_id: Some(Value::String(leg_id.clone())),
                                            signal_id: Some(Value::String(sid.clone())),
                                            budget: budget_json.clone(),
                                            now_ms: richer_core::js::JsNum::Number(now_ts),
                                            strategy_name: Some(Value::String(strat_name.clone())),
                                        },
                                    )
                                    .is_some()
                                {
                                    ctx.sink.add_signal_update(
                                        Value::String(sid.clone()),
                                        json!({"metadata": {"fpRetry": {
                                            "budget": budget_json,
                                            "firePriceBnb": fire_price_bnb,
                                            "signalCreatedAt": now_ts,
                                            "attempts": []
                                        }}}),
                                    );
                                }
                            }
                        }
                    }
                    return Ok(());
                }
            }
        }

        // 16. pass metadata default projection
        let prebuy_proj = default_pre_buy_check_projection();
        let prebuy_meta = default_pre_buy_check_metadata();
        let prebuy_factors_js = build_pre_buy_check_factor_values(Some(
            &js_json::parse_json(&prebuy_proj.to_json().stringify()).unwrap_or(JsonValue::Null),
        ));
        let prebuy_factors_val =
            serde_json::from_str(&prebuy_factors_js.stringify()).unwrap_or(Value::Object(Map::new()));
        let token_create_time = token.created_at;
        if let Some(sid) = &signal_id {
            let md = json!({
                "tokenCreateTime": token_create_time,
                "trendFactors": trend_factors,
                "narrativeCall": Value::Null,
                "narrativeLeaderCheck": Value::Null,
                "gmgnCheck": Value::Null,
                "preBuyCheckFactors": prebuy_factors_val,
                "preBuyCheckResult": json!({"canBuy": prebuy_meta.can_buy, "reason": prebuy_meta.reason}),
            });
            ctx.sink.add_signal_update(
                Value::String(sid.clone()),
                json!({"metadata": md}),
            );
        }

        // 17. execute buy
        let timestamp_str = crate::time_iso::to_iso_string(now_ts).unwrap_or_default();
        let mut trade_meta = Map::new();
        trade_meta.insert(
            "signalId".into(),
            signal_id
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        trade_meta.insert("loopCount".into(), json!(ctx.loop_count));
        trade_meta.insert("timestamp".into(), Value::String(timestamp_str));
        trade_meta.insert("factors".into(), json!({"trendFactors": trend_factors}));
        let quota = self.point_type_card_quota(
            pt_info.as_ref().map(|p| p.type_id.as_str()),
        );
        let signal_cards = strategy.to_fixture_json().get("cards").cloned();
        let result = self.exec.execute_buy(
            token_address,
            token.symbol.as_deref().unwrap_or_default(),
            latest_price,
            signal_id.as_deref(),
            signal_cards.as_ref(),
            &quota,
            Value::Object(trade_meta),
            Some(now_ts),
            ctx.sink,
        );
        if result.executed_attempt {
            state.metrics.total_trades += 1;
            if result.success {
                state.metrics.successful_trades += 1;
            } else {
                state.metrics.failed_trades += 1;
                if let Some(pm) = &result.pm_error {
                    ctx.logger.log(
                        LogLevel::Error,
                        Some(&self.init.experiment_id),
                        "BacktestEngine",
                        &format!(
                            "PM 交易异常(回放) | {} buy {}",
                            token.symbol.clone().unwrap_or_default(),
                            pm
                        ),
                    );
                }
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "BacktestEngine",
                    &format!(
                        "买入失败(回放) | {} reason={}",
                        token.symbol.clone().unwrap_or_default(),
                        result.reason.clone().unwrap_or_default()
                    ),
                );
            }
        }
        if result.success {
            // 18. success side effects
            state.mark_token_bought(
                token_address,
                Some("bsc"),
                Some(latest_price),
                Some(now_ts),
            );
            sync_token_cards(state, token_address, self.exec.cards.get(token_address), self.cards_enabled);
            self.sync_state_from_exec(state);
            let clk = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolScanNow };
            state
                .token_pool
                .record_strategy_execution(
                    token_address,
                    Some("bsc"),
                    &strategy.id.js_to_string(),
                    Some(now_ts),
                    &clk,
                );
            ctx.sink
                .add_token_status_update_direct(token_address, "bought");
            let fa_state = ctx.fa.get_state(token_address);
            let buy_price_bnb = fa_state
                .as_ref()
                .map(|s| s.current_price_bnb)
                .unwrap_or(0.0);
            ctx.fa
                .set_buy_state_default(token_address, buy_price_bnb, latest_price, now_ts, now_ts, now_ts);
            let pt_type = pt_info.as_ref().map(|p| p.type_id.clone());
            ctx.fa
                .mark_bought_by_point_type(token_address, pt_type.as_deref());
            ctx.fa.mark_entry_activity(token_address, now_ts);
            ctx.fa.mark_entry_weak_zhuang(
                token_address,
                pt_type.as_deref() == Some("suspected_weak_zhuang"),
            );
            {
                let mut adapter = FaPremiseAdapter { fa: ctx.fa };
                premise_arm_at_fill(
                    self.init.premise_enabled,
                    &self.init.premise_by_type,
                    pt_type.as_deref(),
                    now_ts,
                    &mut adapter,
                    token_address,
                );
            }
            if strategy.buy_phase.as_str() == Some("repeat") {
                ctx.fa.mark_rebought(token_address);
            }
            if self.init.burst_cooldown {
                if t189_sbw_burst {
                    ctx.fa.arm_burst_cooldown(token_address, now_ts, &[]);
                } else {
                    ctx.logger.log(
                        LogLevel::Info,
                        Some(&self.init.experiment_id),
                        "BurstCooldown",
                        &format!(
                            "⏭️ sbw 未确认 burst → 不 arm 承接冷盘 | {}",
                            token.symbol.clone().unwrap_or_default()
                        ),
                    );
                }
                if let Some(sid) = &signal_id {
                    ctx.sink.add_signal_update(
                        Value::String(sid.clone()),
                        json!({"metadata": {"burstCooldownArm": {"armed": t189_sbw_burst}}}),
                    );
                }
            }
            if let Some(sid) = &signal_id {
                ctx.sink.add_signal_update(
                    Value::String(sid.clone()),
                    build_signal_status_update("executed", None),
                );
            }
            state.metrics.executed_signals += 1;
            ctx.logger.log(
                LogLevel::Info,
                Some(&self.init.experiment_id),
                "BacktestEngine",
                &format!(
                    "✅ 买入成功(回放) | {} price={} amount={}",
                    token.symbol.clone().unwrap_or_default(),
                    latest_price,
                    result.amount_in_bnb.unwrap_or(0.0)
                ),
            );
            let graduated_now = ctx
                .fa
                .get_state(token_address)
                .map(|s| s.graduated)
                .unwrap_or(false)
                || state.graduated_tokens.contains(token_address);
            if graduated_now && !state.graduation_sold_tokens.contains(token_address) {
                if let Some(gfactors) = ctx.fa.build_factor_map(token_address, now_ts) {
                    let gstrategy = json!({
                        "id": "graduationSell",
                        "name": "毕业事件全清",
                        "action": "sell",
                        "sellPercentage": 1,
                        "cards": "all",
                        "bypassDebounce": true,
                        "priority": 0,
                        "lockTokenAfterSell": false,
                        "maxExecutions": null,
                        "cumulativeLossLockPct": null,
                    });
                    let token_now = state
                        .get_pool_token(token_address, Some("bsc"))
                        .cloned()
                        .unwrap_or_else(|| token.clone());
                    let gres = self.emit_sell_signal_inner(
                        &token_now,
                        &gstrategy,
                        None,
                        &gfactors,
                        now_ts,
                        None,
                        None,
                        None,
                        ctx,
                        state,
                    );
                    if gres.success {
                        state.graduation_sold_tokens.insert(token_address.to_string());
                    }
                }
            }
        } else {
            let trade_result_json = result.to_signal_trade_result();
            if let Some(sid) = &signal_id {
                ctx.sink.add_signal_update(
                    Value::String(sid.clone()),
                    json!({
                        "executed": false,
                        "metadata": {
                            "execution_status": "failed",
                            "tradeResult": trade_result_json
                        }
                    }),
                );
            }
        }
        let _ = tick;
        Ok(())
    }

    // ── T6 sell path helpers ──

    #[allow(clippy::too_many_arguments)]
    fn fsf_eval(
        &mut self,
        token: &PoolToken,
        strategy_js: &JsVal,
        factors: &FactorMap,
        factors_js_pre: Option<&JsVal>,
        now_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> JsVal {
        let detection = matches!(strategy_js.prop("sellKind"), JsVal::String(ref s) if s == "detection");
        if !self.fsf.cfg_present() && !detection {
            return JsVal::object_pairs([
                ("blocked", JsVal::Bool(false)),
                ("rule", JsVal::Null),
                ("info", JsVal::Null),
            ]);
        }
        // Factor-sell-filter + blocked-signal shape only read token/symbol;
        // skip projecting raw_api_data/executions/completed pairs per held tick.
        let token_js = pool_token_fsf_jsval(token);
        let factors_js_owned;
        let factors_js: &JsVal = match factors_js_pre {
            Some(v) => v,
            None => {
                factors_js_owned = factor_map_to_jsval(factors);
                &factors_js_owned
            }
        };
        let outcome = self.fsf.evaluate(
            Some(&self.sell_active_js),
            Some(&self.sell_policy_js),
            &token_js,
            strategy_js,
            factors_js,
            now_ts,
            &self.init.experiment_id,
        );
        for l in &outcome.logs {
            ctx.logger.log(
                LogLevel::Info,
                Some(&self.init.experiment_id),
                "SellEval",
                l,
            );
        }
        if let Some(_persisted) = &outcome.persisted {
            let fallback = now_ts;
            let now_js = JsVal::Number(now_ts);
            let shape = SellGateWrapper::blocked_signal_shape(
                &JsVal::String(self.init.experiment_id.clone()),
                &token_js,
                strategy_js,
                factors_js,
                &outcome.result,
                &now_js,
                fallback,
            );
            let mut meta = Map::new();
            for (k, v) in &shape.metadata {
                if matches!(v, JsVal::Undefined) {
                    continue;
                }
                meta.insert(k.clone(), jsval_to_json(v));
            }
            let row = build_signal_row(
                &*self.ids,
                &self.init.experiment_id,
                &token.token,
                token.symbol.as_deref().unwrap_or_default(),
                "SELL",
                "sell",
                0.0,
                &shape.reason,
                Value::Object(meta),
                shape.created_at_ms,
            );
            match row {
                Ok(r) => ctx.sink.direct_signal_insert(r),
                Err(e) => {
                    ctx.logger.log(
                        LogLevel::Warn,
                        Some(&self.init.experiment_id),
                        "SellEval",
                        &format!("因子卖出过滤拦截行构造失败（已吞）: {}", e),
                    );
                }
            }
        }
        let _ = state;
        outcome.result
    }

    fn start_sell_leg_cooldown(
        &self,
        token: &PoolToken,
        strategy_js: &JsVal,
        now_ms: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) {
        let cd = strategy_js.prop("cooldownSec");
        if matches!(cd, JsVal::Null | JsVal::Undefined) {
            return;
        }
        if let JsVal::String(id) = strategy_js.prop("id") {
            let clk = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolScanNow };
            state.token_pool.touch_strategy_cooldown(
                &token.token,
                Some(&token.chain),
                &id,
                Some(now_ms),
                &clk,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn evaluate_sell_path_at(
        &mut self,
        token_address: &str,
        pre_token: Option<&PoolToken>,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        let token_owned;
        let token: &PoolToken = match pre_token {
            Some(t) => t,
            None => {
                let Some(t) = state.get_pool_token(token_address, Some("bsc")).cloned() else {
                    return TradeOutcome::fail("非持有状态");
                };
                token_owned = t;
                &token_owned
            }
        };
        if token.status != "bought" {
            return TradeOutcome::fail("非持有状态");
        }
        if state.selling_tokens.contains(token_address) {
            return TradeOutcome::fail("卖出执行中");
        }
        let factor_results = adapter_for_frame(factors);
        let token_js = self.eligibility_token_jsval(token_address, token);
        let strategy: Strategy = match self.init.strategy_engine.evaluate(
            &factor_results,
            now_ts,
            Some(&token_js),
            Some("sell"),
            None,
        ) {
            Ok(Some(s)) => s.clone(),
            Ok(None) => {
                ctx.sell_confirm_debouncer.clear(token_address);
                return TradeOutcome::fail("无触发卖出策略");
            }
            Err(e) => {
                let msg = format!("卖出策略评估失败: {}", e.message());
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "SellEval",
                    &msg,
                );
                return TradeOutcome::fail(msg);
            }
        };
        let leg_value = strategy.to_fixture_json();
        let leg_js = JsVal::from_json_value(&leg_value);
        // One FactorMap -> JsVal conversion per held tick, shared by the
        // factor-sell-filter gate and the sell-debounce type-key classifier.
        let factors_js = factor_map_to_jsval(factors);
        let fsf = self.fsf_eval(token, &leg_js, factors, Some(&factors_js), now_ts, ctx, state);
        if matches!(fsf.prop("blocked"), JsVal::Bool(true)) {
            ctx.sell_confirm_debouncer.clear(token_address);
            self.start_sell_leg_cooldown(token, &leg_js, now_ts, ctx, state);
            let rule = match fsf.prop("rule") {
                JsVal::String(s) => s,
                _ => String::new(),
            };
            return TradeOutcome::fail(format!("因子卖出过滤拦截（{}）", rule));
        }
        let type_key = sell_debounce_type_key(
            Some(&factors_js),
            Some(&fsf),
            Some(&leg_js),
            Some(&self.sell_active_js),
        );
        let sd = match resolve_sell_leg_debounce(Some(&leg_value), type_key.as_deref()) {
            Ok(sd) => sd,
            Err(e) => {
                let msg = format!("卖出腿去抖配置非法: {}", e);
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "SellEval",
                    &msg,
                );
                return TradeOutcome::fail(msg);
            }
        };
        let gate_layers = extract_sell_gate(&fsf);
        if sd.immediate {
            ctx.sell_confirm_debouncer.clear(token_address);
            let trace = serde_json::to_value(sell_debounce_bypass_trace()).unwrap_or(Value::Null);
            return self.emit_sell_signal_inner(
                token,
                &leg_value,
                Some(&strategy),
                factors,
                now_ts,
                tick,
                gate_layers.as_ref().map(|(p, g)| (p, g)),
                Some(trace),
                ctx,
                state,
            );
        }
        let params = match &sd.params {
            Some(p) => p,
            None => return TradeOutcome::fail("卖出确认去抖中"),
        };
        let opts = SellLegOpts::from_f64s(
            Some(params.debounce_ms),
            Some(params.min_ticks),
            Some(params.max_wait_ms),
            sd.type_key.as_deref(),
        );
        let tick_val = tick.map(|t| t.to_json());
        if let Ok(events) = ctx
            .sell_confirm_debouncer
            .touch_virtual(token_address, tick_val.as_ref(), Some(&opts))
        {
            for ev in events {
                let info = ev.info.clone();
                let fire_ts = ev.fire_ts.to_number();
                let _ = self.reconfirm_and_sell_at(
                    token_address,
                    fire_ts,
                    info.as_ref(),
                    ctx,
                    state,
                );
            }
        }
        TradeOutcome::fail("卖出确认去抖中")
    }

    fn reconfirm_and_sell_at(
        &mut self,
        token_address: &str,
        now_ts: f64,
        fire_info: Option<&FireInfo>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        let Some(token) = state.get_pool_token(token_address, Some("bsc")).cloned() else {
            return TradeOutcome::fail("非持有状态");
        };
        if token.status != "bought" {
            return TradeOutcome::fail("非持有状态");
        }
        if state.selling_tokens.contains(token_address) {
            return TradeOutcome::fail("卖出执行中");
        }
        let Some(factors) = ctx.fa.build_factor_map(token_address, now_ts) else {
            return TradeOutcome::fail("无有效因子");
        };
        let factor_results = adapter_for_frame(&factors);
        let token_js = self.eligibility_token_jsval(token_address, &token);
        let strategy: Strategy = match self.init.strategy_engine.evaluate(
            &factor_results,
            now_ts,
            Some(&token_js),
            Some("sell"),
            None,
        ) {
            Ok(Some(s)) => s.clone(),
            Ok(None) => return TradeOutcome::fail("条件恢复，不卖"),
            Err(e) => {
                return TradeOutcome::fail(format!("卖出策略评估失败: {}", e.message()));
            }
        };
        let leg_value = strategy.to_fixture_json();
        let leg_js = JsVal::from_json_value(&leg_value);
        let fsf = self.fsf_eval(&token, &leg_js, &factors, None, now_ts, ctx, state);
        if matches!(fsf.prop("blocked"), JsVal::Bool(true)) {
            self.start_sell_leg_cooldown(&token, &leg_js, now_ts, ctx, state);
            let rule = match fsf.prop("rule") {
                JsVal::String(s) => s,
                _ => String::new(),
            };
            return TradeOutcome::fail(format!("因子卖出过滤拦截（{}）", rule));
        }
        let trace = fire_info.map(|info| {
            serde_json::to_value(sell_debounce_fire_trace(info, now_ts)).unwrap_or(Value::Null)
        });
        let gate_layers = extract_sell_gate(&fsf);
        self.emit_sell_signal_inner(
            &token,
            &leg_value,
            Some(&strategy),
            &factors,
            now_ts,
            None,
            gate_layers.as_ref().map(|(p, g)| (p, g)),
            trace,
            ctx,
            state,
        )
    }

    // ── T5 FP retry/resume helpers ──

    fn update_signal_fp_meta(&self, sid: &str, fp: Value, ctx: &mut ReplayCtx) {
        ctx.sink.add_signal_update(
            Value::String(sid.to_string()),
            json!({"metadata": {"fpRetry": fp}}),
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn resume_after_gate_pass(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        strategy: &Strategy,
        strategy_js: &JsVal,
        signal_id: &str,
        factors: &FactorMap,
        pt_info: Option<&richer_strategy::strategy::PointTypeInfo>,
        t189_sbw_burst: bool,
        entry_activity_at: f64,
        now_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) {
        let factors_val = factor_map_to_jsval(factors);
        let trend_factors = build_factor_values_for_time_series(&factors_val);
        let prebuy_proj = default_pre_buy_check_projection();
        let prebuy_meta = default_pre_buy_check_metadata();
        let prebuy_factors_js = build_pre_buy_check_factor_values(Some(
            &js_json::parse_json(&prebuy_proj.to_json().stringify()).unwrap_or(JsonValue::Null),
        ));
        let prebuy_factors_val =
            serde_json::from_str(&prebuy_factors_js.stringify()).unwrap_or(Value::Object(Map::new()));
        ctx.sink.add_signal_update(
            Value::String(signal_id.to_string()),
            json!({"metadata": {
                "tokenCreateTime": token.created_at,
                "trendFactors": trend_factors,
                "narrativeCall": Value::Null,
                "narrativeLeaderCheck": Value::Null,
                "gmgnCheck": Value::Null,
                "preBuyCheckFactors": prebuy_factors_val,
                "preBuyCheckResult": json!({"canBuy": prebuy_meta.can_buy, "reason": prebuy_meta.reason}),
            }}),
        );
        let latest_price = factor_field_number(factors, "currentPrice").unwrap_or(0.0);
        let timestamp_str = crate::time_iso::to_iso_string(now_ts).unwrap_or_default();
        let mut trade_meta = Map::new();
        trade_meta.insert("signalId".into(), Value::String(signal_id.to_string()));
        trade_meta.insert("loopCount".into(), json!(ctx.loop_count));
        trade_meta.insert("timestamp".into(), Value::String(timestamp_str));
        trade_meta.insert("factors".into(), json!({"trendFactors": trend_factors}));
        let quota = self.point_type_card_quota(pt_info.map(|p| p.type_id.as_str()));
        let signal_cards = strategy.to_fixture_json().get("cards").cloned();
        let result = self.exec.execute_buy(
            token_address,
            token.symbol.as_deref().unwrap_or_default(),
            latest_price,
            Some(signal_id),
            signal_cards.as_ref(),
            &quota,
            Value::Object(trade_meta),
            Some(now_ts),
            ctx.sink,
        );
        if result.executed_attempt {
            state.metrics.total_trades += 1;
            if result.success {
                state.metrics.successful_trades += 1;
            } else {
                state.metrics.failed_trades += 1;
                if let Some(pm) = &result.pm_error {
                    ctx.logger.log(
                        LogLevel::Error,
                        Some(&self.init.experiment_id),
                        "BacktestEngine",
                        &format!(
                            "PM 交易异常(回放) | {} buy {}",
                            token.symbol.clone().unwrap_or_default(),
                            pm
                        ),
                    );
                }
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "BacktestEngine",
                    &format!(
                        "买入失败(回放) | {} reason={}",
                        token.symbol.clone().unwrap_or_default(),
                        result.reason.clone().unwrap_or_default()
                    ),
                );
            }
        }
        if result.success {
            state.mark_token_bought(token_address, Some("bsc"), Some(latest_price), Some(now_ts));
            sync_token_cards(state, token_address, self.exec.cards.get(token_address), self.cards_enabled);
            self.sync_state_from_exec(state);
            ctx.sink.add_token_status_update_direct(token_address, "bought");
            let buy_price_bnb = ctx
                .fa
                .get_state(token_address)
                .map(|s| s.current_price_bnb)
                .unwrap_or(0.0);
            ctx.fa
                .set_buy_state_default(token_address, buy_price_bnb, latest_price, now_ts, now_ts, now_ts);
            let pt_type = pt_info.map(|p| p.type_id.clone());
            ctx.fa
                .mark_bought_by_point_type(token_address, pt_type.as_deref());
            let clk = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolScanNow };
            state.token_pool.record_strategy_execution(
                token_address,
                Some("bsc"),
                &strategy.id.js_to_string(),
                Some(now_ts),
                &clk,
            );
            ctx.fa.mark_entry_activity(token_address, entry_activity_at);
            ctx.fa.mark_entry_weak_zhuang(
                token_address,
                pt_type.as_deref() == Some("suspected_weak_zhuang"),
            );
            if strategy.buy_phase.as_str() == Some("repeat") {
                ctx.fa.mark_rebought(token_address);
            }
            if self.init.burst_cooldown {
                if t189_sbw_burst {
                    ctx.fa.arm_burst_cooldown(token_address, now_ts, &[]);
                } else {
                    ctx.logger.log(
                        LogLevel::Info,
                        Some(&self.init.experiment_id),
                        "BurstCooldown",
                        &format!(
                            "⏭️ sbw 未确认 burst → 不 arm 承接冷盘 | {}",
                            token.symbol.clone().unwrap_or_default()
                        ),
                    );
                }
                ctx.sink.add_signal_update(
                    Value::String(signal_id.to_string()),
                    json!({"metadata": {"burstCooldownArm": {"armed": t189_sbw_burst}}}),
                );
            }
            {
                let mut adapter = FaPremiseAdapter { fa: ctx.fa };
                premise_arm_at_fill(
                    self.init.premise_enabled,
                    &self.init.premise_by_type,
                    pt_type.as_deref(),
                    now_ts,
                    &mut adapter,
                    token_address,
                );
            }
            ctx.sink.add_signal_update(
                Value::String(signal_id.to_string()),
                build_signal_status_update("executed", None),
            );
            state.metrics.executed_signals += 1;
            ctx.logger.log(
                LogLevel::Info,
                Some(&self.init.experiment_id),
                "BacktestEngine",
                &format!(
                    "✅ 买入成功(回放) | {} price={} amount={}",
                    token.symbol.clone().unwrap_or_default(),
                    latest_price,
                    result.amount_in_bnb.unwrap_or(0.0)
                ),
            );
            let graduated_now = ctx
                .fa
                .get_state(token_address)
                .map(|s| s.graduated)
                .unwrap_or(false)
                || state.graduated_tokens.contains(token_address);
            if graduated_now && !state.graduation_sold_tokens.contains(token_address) {
                if let Some(gfactors) = ctx.fa.build_factor_map(token_address, now_ts) {
                    let gstrategy = json!({
                        "id": "graduationSell", "name": "毕业事件全清", "action": "sell",
                        "sellPercentage": 1, "cards": "all", "bypassDebounce": true,
                        "priority": 0, "lockTokenAfterSell": false,
                        "maxExecutions": null, "cumulativeLossLockPct": null,
                    });
                    let token_now = state
                        .get_pool_token(token_address, Some("bsc"))
                        .cloned()
                        .unwrap_or_else(|| token.clone());
                    let gres = self.emit_sell_signal_inner(
                        &token_now, &gstrategy, None, &gfactors, now_ts, None, None, None, ctx, state,
                    );
                    if gres.success {
                        state.graduation_sold_tokens.insert(token_address.to_string());
                    }
                }
            }
        } else {
            let tr = result.to_signal_trade_result();
            ctx.sink.add_signal_update(
                Value::String(signal_id.to_string()),
                json!({"executed": false, "metadata": {
                    "execution_status": "failed", "tradeResult": tr
                }}),
            );
        }
        let _ = strategy_js;
    }

    #[allow(clippy::too_many_arguments)]
    fn fp_retry_try_inner(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        factors: Option<&FactorMap>,
        tick_now: f64,
        st: FpTickCheck,
        pending: &richer_core::fp_retry_tracker::FpPending,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> bool {
        let signal_id = match &pending.signal_id {
            Value::String(s) => s.clone(),
            Value::Number(n) => n
                .as_f64()
                .map(richer_core::js::js_number_to_string)
                .unwrap_or_default(),
            _ => {
                self.fp_retry.clear(token_address);
                return true;
            }
        };
        if signal_id.is_empty() {
            self.fp_retry.clear(token_address);
            return true;
        }
        // 1. expired
        if let FpTickCheck::Expired { budget, attempts } = st {
            self.fp_retry.clear(token_address);
            let mut fp = Map::new();
            fp.insert("budget".into(), budget.to_json_value());
            fp.insert(
                "attempts".into(),
                serde_json::to_value(&attempts).unwrap_or(Value::Array(Vec::new())),
            );
            if pending.skips > 0 {
                fp.insert("skipped".into(), Value::from(pending.skips));
            }
            fp.insert("expired".into(), Value::Bool(true));
            self.update_signal_fp_meta(&signal_id, Value::Object(fp), ctx);
            return true;
        }
        // 2. strategy lookup (buy + signalGate + legId match)
        let leg_want = match &pending.leg_id {
            Value::String(s) => Some(s.clone()),
            _ => None,
        };
        let strategy = self
            .init
            .strategy_engine
            .strategies()
            .iter()
            .find(|s| {
                s.is_buy()
                    && s.signal_gate.is_some()
                    && match (&s.id, &leg_want) {
                        (JsVal::String(id), Some(want)) => id == want,
                        _ => false,
                    }
            })
            .cloned();
        let Some(strategy) = strategy else {
            self.fp_retry.clear(token_address);
            return true;
        };
        let Some(fm) = factors
            .cloned()
            .or_else(|| ctx.fa.build_factor_map(token_address, tick_now))
        else {
            return true;
        };
        let fr = adapter_for_frame(&fm);
        // 3. T203d leg condition gate (AST direct; false/err skips without burning budget)
        let passes = if strategy.condition_text.trim().is_empty() {
            true
        } else {
            match self
                .init
                .strategy_engine
                .evaluator()
                .evaluate_ast(strategy.condition.as_ref(), &fr)
            {
                Ok(b) => b,
                Err(e) => {
                    ctx.logger.log(
                        LogLevel::Warn,
                        Some(&self.init.experiment_id),
                        "FpRetry",
                        &format!("FP Retry 条件复评异常: {}", e.message()),
                    );
                    false
                }
            }
        };
        if !passes {
            self.fp_retry.note_skip(token_address);
            ctx.logger.log(
                LogLevel::Debug,
                Some(&self.init.experiment_id),
                "FpRetry",
                &format!("[FP Retry] 条件已翻假，跳过本次重评（不烧预算）| {}", token_address),
            );
            return true;
        }
        if !self.init.unified_gate_layer {
            ctx.logger.log(
                LogLevel::Error,
                Some(&self.init.experiment_id),
                "FpRetry",
                "FP Retry 需要 unified v2 门层（当前包模式不支持）",
            );
            return true;
        }
        // 4. re-evaluate unified gate layer (no anchorMs on retry)
        let pt_info = if self.init.pack_point_type {
            self.classify_point_type_current(&fr, token_address)
        } else {
            None
        };
        let policy = pt_info.as_ref().map(|p| p.policy.clone()).unwrap_or(JsVal::Null);
        let pt_js = pt_info
            .as_ref()
            .map(|p| p.to_js_val())
            .unwrap_or(JsVal::Null);
        {
            let mut upd = Map::new();
            if let Some(pt) = pt_info.as_ref() {
                upd.insert("pointType".into(), jsval_to_serde(&pt.to_js_val()));
            }
            if let Some(lc) = self.token_lifecycle_meta(token_address) {
                upd.insert("tokenLifecycle".into(), lc);
            }
            if !upd.is_empty() {
                ctx.sink.add_signal_update(
                    Value::String(signal_id.clone()),
                    json!({"metadata": Value::Object(upd)}),
                );
            }
        }
        let factors_js = factor_results_to_jsval(&fr);
        let token_js = gate_token_jsval(token, ctx.token_meta, token_address);
        let fa_state = ctx.fa.fa_state_jsval(token_address).unwrap_or(JsVal::Null);
        let leg_js = JsVal::from_json_value(&strategy.to_fixture_json());
        let p_name = match &pending.strategy_name {
            Value::String(s) => s.clone(),
            _ => String::new(),
        };
        let fire_price_bnb = factor_field_number(&fm, "currentPriceBnb").unwrap_or(0.0);
        ctx.fa.mark_buy_fire(token_address, fire_price_bnb);
        let gl_ctx = GateLayerContext {
            anchor_ms: Some(tick_now),
            fire_price_bnb: Some(fire_price_bnb),
            strategy_name: Some(p_name),
            signal_created_at: Some(tick_now),
            point_type_policy: policy,
            fire_factors: factors_js,
            point_type_info: pt_js,
        };
        let exp = self.init.experiment_id.clone();
        let act_front = self.init.pack_act_front;
        let gl = {
            let services = self.gate_services.as_mut();
            match services {
                Some(svc) => evaluate_gate_layer_pure(
                    svc,
                    token_address,
                    &token_js,
                    &fa_state,
                    Some(&signal_id),
                    &leg_js,
                    &gl_ctx,
                    &exp,
                    act_front,
                    false,
                ),
                None => Err("门层服务未构造".to_string()),
            }
        };
        let gl = match gl {
            Ok(gl) => gl,
            Err(e) => {
                ctx.logger.log(
                    LogLevel::Warn,
                    Some(&self.init.experiment_id),
                    "FpRetry",
                    &format!("FP Retry 门层重评异常: {}", e),
                );
                return true;
            }
        };
        if let Some(meta) = gl.meta_update.as_ref() {
            ctx.sink.add_signal_update(
                Value::String(signal_id.clone()),
                json!({"metadata": jsval_to_serde(meta)}),
            );
        }
        if let Some(su) = gl.status_update.as_ref() {
            let su_json = jsval_to_serde(su);
            ctx.sink.add_signal_update(
                Value::String(signal_id.clone()),
                build_signal_status_update("failed", Some(&su_json)),
            );
        }
        if let Some(proj) = gl.fa_projection.as_ref() {
            ctx.fa
                .set_factor_pre_buy_factors(token_address, &jsval_to_serde(proj));
        }
        // 5. record result
        let primary_gate_fp = matches!(gl.primary.prop("gate"), JsVal::String(ref s) if s == "fp");
        let fp_pass = !primary_gate_fp;
        let reason_val = if fp_pass {
            Value::Null
        } else {
            let reason = gl.sections.prop("factorCheck").prop("reason");
            let reason_str = match reason {
                JsVal::String(s) => s,
                JsVal::Undefined | JsVal::Null => "null".to_string(),
                other => other.js_to_string(),
            };
            Value::String(format!("因子门拒买（{}）", reason_str))
        };
        let rec = self
            .fp_retry
            .record_result(token_address, &Value::Bool(fp_pass), &reason_val, tick_now);
        let Some(rec) = rec else { return true; };
        let mut fp = Map::new();
        fp.insert("budget".into(), pending.budget.to_json_value());
        fp.insert(
            "attempts".into(),
            serde_json::to_value(&rec.attempts).unwrap_or(Value::Array(Vec::new())),
        );
        if pending.skips > 0 {
            fp.insert("skipped".into(), Value::from(pending.skips));
        }
        if rec.exhausted {
            fp.insert("exhausted".into(), Value::Bool(true));
        }
        self.update_signal_fp_meta(&signal_id, Value::Object(fp), ctx);
        if rec.pass {
            // F8: normal classification is resolved after gate re-eval +
            // recordResult (JS records the attempt/clears pending first).
            if pt_info.as_ref().map(|p| p.type_id == "normal").unwrap_or(false) {
                ctx.sink.add_signal_update(
                    Value::String(signal_id.clone()),
                    json!({"metadata": {
                        "execution_status": "blocked",
                        "execution_reason": "未归入任何点位类型（丢弃不交易）",
                    }}),
                );
                return true;
            }
            ctx.logger.log(
                LogLevel::Info,
                Some(&self.init.experiment_id),
                "FpRetry",
                &format!(
                    "FpRetry 重评通过（第 {} 次）→ 续跑 | {} leg={} signal={}",
                    rec.attempts.len(),
                    token_address,
                    strategy.id.js_to_string(),
                    signal_id
                ),
            );
            self.resume_after_gate_pass(
                token_address,
                token,
                &strategy,
                &leg_js,
                &signal_id,
                &fm,
                pt_info.as_ref(),
                gl.t189_sbw_burst,
                {
                    let reg = pending.registered_at.to_number();
                    if reg.is_finite() { reg } else { tick_now }
                },
                tick_now,
                ctx,
                state,
            );
            return true;
        }
        let remaining = rec.remaining.to_number();
        ctx.logger.log(
            LogLevel::Info,
            Some(&self.init.experiment_id),
            "FpRetry",
            &if rec.exhausted {
                format!(
                    "FpRetry 重评仍拒（预算耗尽→终态）| {} leg={}",
                    token_address,
                    strategy.id.js_to_string()
                )
            } else {
                format!(
                    "FpRetry 重评仍拒（剩 {} 次）| {} leg={}",
                    remaining,
                    token_address,
                    strategy.id.js_to_string()
                )
            },
        );
        true
    }

    // ── T5 premise helpers ──

    fn premise_observe_inner(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        now_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> PremiseVerdict {
        if !self.init.premise_enabled {
            return PremiseVerdict::None;
        }
        let p = ctx.fa.get_entry_premise(token_address);
        let holds = match &p {
            Some(p) if !p.confirmed && !p.checking && !p.failed => {
                let fr = adapter_for_frame(factors);
                self.premise_eval.holds(
                    &p.confirm_type_id,
                    Some(&fr),
                    p.confirm_condition.as_deref(),
                )
            }
            _ => false,
        };
        let verdict = {
            let mut adapter = FaPremiseAdapter { fa: ctx.fa };
            premise_observe(
                true,
                &mut adapter,
                token_address,
                holds,
                self.init.unified_gate_layer,
                now_ts,
            )
        };
        match verdict {
            PremiseObserveVerdict::Confirmed => {
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "EntryPremise",
                    PREMISE_CONFIRMED_LOG,
                );
                PremiseVerdict::Confirmed
            }
            PremiseObserveVerdict::Holds => PremiseVerdict::Holds,
            PremiseObserveVerdict::Due => {
                // JS timeout `due` does NOT latch failed=true; factor
                // entryPremiseFailed is derived from overdue as-of now.
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "EntryPremise",
                    PREMISE_FAIL_EXIT_LOG,
                );
                let _ = state;
                PremiseVerdict::Due
            }
            _ => PremiseVerdict::None,
        }
    }

    fn premise_confirm_gate_inner(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        now_ts: f64,
        ctx: &mut ReplayCtx,
        _state: &mut ReplayState,
    ) -> PremiseConfirmGate {
        if !self.init.premise_enabled {
            return PremiseConfirmGate::Pass;
        }
        let token_js = gate_token_jsval(token, ctx.token_meta, &token.token);
        let fa_state = ctx
            .fa
            .fa_state_jsval(&token.token)
            .unwrap_or(JsVal::Null);
        let factors_js = factor_map_to_jsval(factors);
        let factor_results = adapter_for_frame(factors);
        let fire_price_bnb = factor_field_number(factors, "currentPriceBnb").unwrap_or(0.0);
        let by_type = self.init.premise_by_type.clone();
        let leg_ids = self.init.premise_leg_ids.clone();
        let active = self.init.point_type_active_by_id.clone();
        let pack_pt = self.init.pack_point_type;
        let exp = self.init.experiment_id.clone();
        let act_front = self.init.pack_act_front;
        let strategies: Vec<(String, JsVal)> = self
            .init
            .strategy_engine
            .strategies()
            .iter()
            .map(|s| {
                let sg = if s.signal_gate.is_some() {
                    JsVal::from_json_value(
                        &s.to_fixture_json().get("signalGate").cloned().unwrap_or(Value::Null),
                    )
                } else {
                    JsVal::Null
                };
                (s.id.js_to_string(), sg)
            })
            .collect();
        let custom_runtime = self.point_type_runtime.as_ref();
        let mut services = self.gate_services.as_mut();
        let classify = |fr: &richer_strategy::FactorResults| -> Option<richer_strategy::strategy::PointTypeInfo> {
            if pack_pt {
                match custom_runtime {
                    Some(rt) => classify_point_type_with(fr, active.as_ref(), rt),
                    None => classify_point_type(fr, active.as_ref()),
                }
            } else {
                None
            }
        };
        let mut gate_eval = |call: &PremiseConfirmGateCall| -> Result<bool, String> {
            let Some(svc) = services.as_deref_mut() else {
                return Err("门层服务未构造".to_string());
            };
            let gl_ctx = GateLayerContext {
                anchor_ms: call.anchor_ms,
                fire_price_bnb: Some(call.fire_price_bnb),
                strategy_name: Some(call.strategy_name.to_string()),
                signal_created_at: Some(call.signal_created_at),
                point_type_policy: call.point_type_policy.clone(),
                fire_factors: factors_js.clone(),
                point_type_info: call.point_type_info.clone(),
            };
            let out = evaluate_gate_layer_pure(
                svc,
                &call.token_address,
                &token_js,
                &fa_state,
                None,
                &call.confirm_leg_strategy,
                &gl_ctx,
                &exp,
                act_front,
                false,
            )?;
            Ok(out.pass)
        };
        let outcome = {
            let mut adapter = FaPremiseAdapter { fa: ctx.fa };
            premise_confirm_gate(
                true,
                &mut adapter,
                &token.token,
                &factor_results,
                fire_price_bnb,
                now_ts,
                Some(now_ts),
                &by_type,
                &leg_ids,
                &strategies,
                &classify,
                &mut gate_eval,
            )
        };
        match outcome {
            PremiseConfirmGateOutcome::Failed => {
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "EntryPremise",
                    PREMISE_FAIL_EXIT_LOG,
                );
                PremiseConfirmGate::Due
            }
            PremiseConfirmGateOutcome::Confirmed => {
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "EntryPremise",
                    PREMISE_CONFIRMED_GATE_LOG,
                );
                PremiseConfirmGate::Pass
            }
            PremiseConfirmGateOutcome::Error => {
                ctx.logger.log(
                    LogLevel::Warn,
                    Some(&self.init.experiment_id),
                    "EntryPremise",
                    PREMISE_EVAL_ERROR_LOG,
                );
                PremiseConfirmGate::Pass
            }
            PremiseConfirmGateOutcome::None => PremiseConfirmGate::Pass,
        }
    }

    // ── sell signal / execution core (T6 base + T7 rows) ──

    #[allow(clippy::too_many_arguments)]
    fn emit_sell_signal_inner(
        &mut self,
        token: &PoolToken,
        strategy_val: &Value,
        strategy: Option<&Strategy>,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        sell_gate_layers: Option<(&Value, &Value)>,
        debounce_trace: Option<Value>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        let addr = token.token.clone();
        if state.selling_tokens.contains(&addr) {
            return TradeOutcome::fail("卖出执行中");
        }
        state.selling_tokens.insert(addr.clone());
        let res = self.emit_sell_signal_body(
            token,
            strategy_val,
            strategy,
            factors,
            now_ts,
            tick,
            sell_gate_layers,
            debounce_trace,
            ctx,
            state,
        );
        state.selling_tokens.shift_remove(&addr);
        res
    }

    #[allow(clippy::too_many_arguments)]
    fn emit_sell_signal_body(
        &mut self,
        token: &PoolToken,
        strategy_val: &Value,
        strategy: Option<&Strategy>,
        factors: &FactorMap,
        now_ts: f64,
        _tick: Option<&ReplayTick>,
        sell_gate_layers: Option<(&Value, &Value)>,
        debounce_trace: Option<Value>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        let addr = token.token.clone();
        let strat_name = strategy_val
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string();
        let strat_id = strategy_val.get("id").cloned().unwrap_or(Value::Null);
        let latest_price = factor_field_number(factors, "currentPrice").unwrap_or(0.0);
        if !(latest_price > 0.0) {
            return TradeOutcome::fail("无有效价格");
        }
        ctx.logger.log(
            LogLevel::Info,
            Some(&self.init.experiment_id),
            "SellEval",
            &format!("触发卖出策略(回放): {}", strat_name),
        );
        let buy_price = token.buy_price;
        let profit_percent = match (buy_price, latest_price) {
            (Some(bp), p) if bp != 0.0 && js_truthy_f64(p) => Some((p - bp) / bp * 100.0),
            _ => None,
        };
        let hold_duration = token.buy_time.map(|bt| (now_ts - bt) / 1000.0);
        let cards_val = strategy_val.get("cards").cloned();
        let token_cards = state.token_cards.get(&addr).copied().unwrap_or(0.0);
        let (sell_pct, card_trade) =
            sell_card_sizing(self.cards_enabled, cards_val.as_ref(), token_cards);

        let factors_val = factor_map_to_jsval(factors);
        let trend_factors = build_factor_values_for_time_series(&factors_val);
        let strategy_js = JsVal::from_json_value(strategy_val);
        let mut metadata = Map::new();
        metadata.insert("price".into(), Value::from(latest_price));
        metadata.insert("strategyId".into(), strat_id.clone());
        metadata.insert("strategyName".into(), Value::String(strat_name.clone()));
        metadata.insert(
            "buyPrice".into(),
            buy_price.map(Value::from).unwrap_or(Value::Null),
        );
        metadata.insert(
            "profitPercent".into(),
            profit_percent.map(Value::from).unwrap_or(Value::Null),
        );
        metadata.insert(
            "holdDuration".into(),
            hold_duration.map(Value::from).unwrap_or(Value::Null),
        );
        metadata.insert("trendFactors".into(), trend_factors);
        if is_stall_sell_leg(Some(&strategy_js)) {
            if let Some(sc) = stall_trigger_context(Some(&factors_val), Some(&strategy_js)) {
                metadata.insert("stallClose".into(), jsval_to_json(&sc));
            }
        }
        if let Some((pt, gl)) = sell_gate_layers {
            metadata.insert("sellPointType".into(), pt.clone());
            metadata.insert("sellGateLayer".into(), gl.clone());
        }
        if let Some(trace) = &debounce_trace {
            metadata.insert("sellDebounce".into(), trace.clone());
        }
        let row = match build_signal_row(
            &*self.ids,
            &self.init.experiment_id,
            &addr,
            token.symbol.as_deref().unwrap_or_default(),
            "SELL",
            "sell",
            80.0,
            &strat_name,
            Value::Object(metadata),
            now_ts,
        ) {
            Ok(r) => r,
            Err(e) => {
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "BacktestEngine",
                    &format!("信号保存失败 | {} {}", token.symbol.clone().unwrap_or_default(), e),
                );
                return TradeOutcome::fail(format!("信号保存失败: {}", e));
            }
        };
        let signal_id = row
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        ctx.sink.add_signal_insert(row);
        state.metrics.total_signals += 1;

        let timestamp_str = crate::time_iso::to_iso_string(now_ts).unwrap_or_default();
        let mut tmeta = Map::new();
        tmeta.insert("signalId".into(), Value::String(signal_id.clone()));
        tmeta.insert("loopCount".into(), json!(ctx.loop_count));
        tmeta.insert("timestamp".into(), Value::String(timestamp_str));
        tmeta.insert(
            "buyPrice".into(),
            buy_price.map(Value::from).unwrap_or(Value::Null),
        );
        tmeta.insert(
            "profitPercent".into(),
            profit_percent.map(Value::from).unwrap_or(Value::Null),
        );
        tmeta.insert(
            "holdDuration".into(),
            hold_duration.map(Value::from).unwrap_or(Value::Null),
        );
        tmeta.insert("sellPercentage".into(), Value::from(sell_pct));
        if let Some(ct) = card_trade.as_ref() {
            tmeta.insert("cardTrade".into(), ct.to_json());
        }
        let result = self.exec.execute_sell(
            &addr,
            token.symbol.as_deref().unwrap_or_default(),
            latest_price,
            sell_pct,
            Some(&signal_id),
            card_trade,
            Value::Object(tmeta),
            Some(now_ts),
            ctx.sink,
        );
        if result.executed_attempt {
            state.metrics.total_trades += 1;
            if result.success {
                state.metrics.successful_trades += 1;
            } else {
                state.metrics.failed_trades += 1;
                if let Some(pm) = &result.pm_error {
                    ctx.logger.log(
                        LogLevel::Error,
                        Some(&self.init.experiment_id),
                        "BacktestEngine",
                        &format!(
                            "PM 交易异常(回放) | {} sell {}",
                            token.symbol.clone().unwrap_or_default(),
                            pm
                        ),
                    );
                }
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "BacktestEngine",
                    &format!(
                        "卖出失败(回放) | {} reason={}",
                        token.symbol.clone().unwrap_or_default(),
                        result.reason.clone().unwrap_or_default()
                    ),
                );
            }
        }
        if result.success {
            // success side effects
            let clk = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolScanNow };
            state.token_pool.record_strategy_execution(
                &addr,
                Some("bsc"),
                &strategy_val
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or(""),
                Some(now_ts),
                &clk,
            );
            ctx.sell_confirm_debouncer.clear(&addr);
            let exit_kind = richer_engine::r#abstract::hard_exit::classify_exit_kind(&strategy_js);
            ctx.fa.mark_last_exit_kind(&addr, exit_kind, Some(now_ts));
            if exit_kind == "stall" {
                let wz_hit = sell_gate_layers
                    .as_ref()
                    .map(|(_, gl)| {
                        gl.get("rows")
                            .and_then(|r| r.as_array())
                            .map(|rows| {
                                rows.iter().any(|r| {
                                    r.get("id").and_then(|v| v.as_str()) == Some("weak_zhuang")
                                        && r.get("hit").and_then(|v| v.as_bool()) == Some(true)
                                })
                            })
                            .unwrap_or(false)
                    })
                    .unwrap_or(false);
                ctx.fa.mark_last_exit_weak_zhuang(&addr, wz_hit);
            }
            // cumulative loss lock
            if let Some(lock) = self.init.cum_loss_lock_pct {
                let cur = state.cum_loss_totals.get(&addr).copied().unwrap_or(0.0);
                let pct = profit_percent.unwrap_or(f64::NAN);
                let new_total = if pct.is_finite() {
                    cur + pct * sell_pct
                } else {
                    cur
                };
                state.cum_loss_totals.insert(addr.clone(), new_total);
                if new_total <= lock {
                    ctx.logger.log(
                        LogLevel::Info,
                        Some(&self.init.experiment_id),
                        "cumLossLock",
                        &format!("累计亏损达到锁定线，禁止买入 | {}", addr),
                    );
                }
            }
            let lock_after_sell = strategy
                .map(|s| s.lock_token_after_sell)
                .unwrap_or_else(|| {
                    strategy_val
                        .get("lockTokenAfterSell")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false)
                });
            if lock_after_sell {
                state.token_locks.insert(addr.clone());
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "stopLossLock",
                    &format!("卖出后锁定代币禁止买入 | {}", addr),
                );
            }
            sync_token_cards(
                state,
                &addr,
                self.exec.cards.get(&addr),
                self.cards_enabled,
            );
            self.sync_state_from_exec(state);
            if result.fully_closed {
                let chain = Some(token.chain.as_str());
                if let Some(bt) = token.buy_time {
                    let (ret, pnl) = result.close_return.unwrap_or((0.0, 0.0));
                    state.token_pool.add_completed_pair(
                        &addr,
                        chain,
                        richer_engine::token_pool::CompletedPair {
                            buy_time: Some(bt),
                            sell_time: Some(now_ts),
                            return_rate: Some(ret),
                            pnl: Some(pnl),
                        },
                    );
                    ctx.logger.log(
                        LogLevel::Info,
                        Some(&self.init.experiment_id),
                        "BacktestEngine",
                        &format!(
                            "已完成交易对(回放，全清归并) | {} returnRate={}%",
                            token.symbol.clone().unwrap_or_default(),
                            ret
                        ),
                    );
                }
                let clk2 = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolSoldAt };
                state.token_pool.mark_as_sold(&addr, chain, &clk2);
                state.holdings.shift_remove(&addr);
                ctx.sink.add_token_status_update_direct(&addr, "sold");
                ctx.fa.clear_buy_state(&addr, "default");
            } else {
                ctx.logger.log(
                    LogLevel::Info,
                    Some(&self.init.experiment_id),
                    "BacktestEngine",
                    &format!(
                        "部分卖出(回放) {}% | {} 腿所得={} 余仓={}{}",
                        sell_pct * 100.0,
                        token.symbol.clone().unwrap_or_default(),
                        result.proceeds_usd,
                        self.exec.holding_amount(&addr).to_number(),
                        card_trade
                            .map(|c| format!(" [余卡={}]", c.after))
                            .unwrap_or_default()
                    ),
                );
            }
            if is_premise_fail_leg(&strategy_js) {
                let mut adapter = FaPremiseAdapter { fa: ctx.fa };
                revert_premise_round(
                    self.init.premise_enabled,
                    &mut state.token_pool,
                    &mut adapter,
                    &addr,
                    Some("bsc"),
                    now_ts,
                );
            }
            ctx.sink.add_signal_update(
                Value::String(signal_id.clone()),
                build_signal_status_update("executed", None),
            );
            state.metrics.executed_signals += 1;
            TradeOutcome::ok()
        } else {
            let tr_json = result.to_signal_trade_result();
            ctx.sink.add_signal_update(
                Value::String(signal_id.clone()),
                json!({
                    "executed": false,
                    "metadata": {
                        "execution_status": "failed",
                        "tradeResult": tr_json
                    }
                }),
            );
            TradeOutcome::fail(result.reason.clone().unwrap_or_else(|| "卖出执行失败".to_string()))
        }
    }
}

fn sync_token_cards(state: &mut ReplayState, addr: &str, cards: f64, enabled: bool) {
    if !enabled {
        return;
    }
    if cards > 0.0 {
        state.token_cards.insert(addr.to_string(), cards);
    } else {
        state.token_cards.remove(addr);
    }
}

fn js_truthy_f64(x: f64) -> bool {
    x.is_finite() && x != 0.0
}

fn factor_field_number(map: &FactorMap, key: &str) -> Option<f64> {
    match map.get(key) {
        Some(richer_fa::types::FactorValue::Number(n)) => Some(*n),
        _ => None,
    }
}

fn gate_token_jsval(
    token: &PoolToken,
    meta: &crate::data_sources::TokenMetaMap,
    token_address: &str,
) -> JsVal {
    let base = pool_token_to_jsval(token);
    let Some(m) = meta.get(token_address) else {
        return base;
    };
    let mut entries: Vec<(String, JsVal)> = match &base {
        JsVal::Object(e) => (**e).clone(),
        _ => Vec::new(),
    };
    if matches!(base.prop("symbol"), JsVal::Null | JsVal::Undefined) {
        if let Some(s) = m.get("symbol").filter(|v| js_truthy_pub(&serde_value(v))) {
            set_js_prop(&mut entries, "symbol", JsVal::String(v_to_string(s)));
        }
    }
    if matches!(base.prop("name"), JsVal::Null | JsVal::Undefined) {
        if let Some(n) = m.get("name").filter(|v| js_truthy_pub(&serde_value(v))) {
            set_js_prop(&mut entries, "name", JsVal::String(v_to_string(n)));
        }
    }
    let platform_missing = match base.prop("platform") {
        JsVal::Null | JsVal::Undefined => true,
        JsVal::String(s) => s.is_empty(),
        _ => false,
    };
    if platform_missing {
        if let Some(p) = m.get("platform").filter(|v| js_truthy_pub(&serde_value(v))) {
            set_js_prop(&mut entries, "platform", JsVal::String(v_to_string(p)));
        }
    }
    if matches!(base.prop("creatorAddress"), JsVal::Null | JsVal::Undefined) {
        if let Some(c) = m.get("creator").filter(|v| js_truthy_pub(&serde_value(v))) {
            set_js_prop(&mut entries, "creatorAddress", JsVal::String(v_to_string(c)));
        }
    }
    JsVal::object_from(entries)
}

fn serde_value(v: &JsonValue) -> Value {
    js_json::to_serde_value(v)
}

fn v_to_string(v: &JsonValue) -> String {
    v.js_to_string()
}

fn set_js_prop(entries: &mut Vec<(String, JsVal)>, key: &str, val: JsVal) {
    if let Some(slot) = entries.iter_mut().find(|(k, _)| k == key) {
        slot.1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

// ───────────────────────────── gate services construction ─────────────────────────────

fn build_gate_services(
    init: &RuntimeInit,
    pull_index: Arc<Mutex<Vec<(String, Vec<JsonValue>)>>>,
) -> Result<AnalysisGateServices, String> {
    let ws = &init.ws_cfg_raw;
    // cheatCheck config: {...ws.cheatCheck, persist:false, settleDelayMs:0, enabled: packMod}
    let mut cheat_cfg = ws
        .get("cheatCheck")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    cheat_cfg.insert("persist".into(), Value::Bool(false));
    cheat_cfg.insert("settleDelayMs".into(), json!(0));
    cheat_cfg.insert("enabled".into(), Value::Bool(init.pack_cheat_check));
    let cheat_cfg_js = JsVal::from_json_value(&Value::Object(cheat_cfg));
    let cheat = CheatCheckService::new(
        &cheat_cfg_js,
        CheatDeps {
            factor_mode: init.pack_cheat_check,
            factor_judge: None,
            pull_ticks: Some(Box::new(MemPullTicks {
                index: pull_index.clone(),
            })),
            ..Default::default()
        },
    )
    .map_err(|e| format!("CheatCheckService 构造失败: {}", e.message))?;

    let mut bp_cfg = ws
        .get("buyPointCheck")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    bp_cfg.insert("persist".into(), Value::Bool(false));
    bp_cfg.insert("settleDelayMs".into(), json!(0));
    bp_cfg.insert("enabled".into(), Value::Bool(init.pack_buy_point));
    let mut fc_cfg = bp_cfg
        .get("factorCheck")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    fc_cfg.insert("enabled".into(), Value::Bool(init.pack_factor_check));
    bp_cfg.insert("factorCheck".into(), Value::Object(fc_cfg));
    let bp_cfg_js = JsVal::from_json_value(&Value::Object(bp_cfg));
    let bp = BuyPointCheckService::new(
        &bp_cfg_js,
        BpDeps {
            pull_ticks: Some(Box::new(MemPullTicks {
                index: pull_index.clone(),
            })),
            factor_mode: init.pack_buy_point,
            prebuy_judge: Some(Box::new(FactorChecksPreBuyJudge)),
            arb_bot_wallets: Some(vec![]),
            ..Default::default()
        },
    );
    let tpa_cfg_js = JsVal::from_json_value(&init.tpa_gate);
    let tpa = TpaGateService::new(
        &tpa_cfg_js,
        TpaDeps {
            align_classified_as_of: true,
            ..Default::default()
        },
    )
    .map_err(|e| format!("TpaGateService 构造失败: {}", e))?;
    let services = AnalysisGateServices {
        buy_point: bp,
        cheat,
        tpa: Some(tpa),
    };
    Ok(services)
}

// ───────────────────────────── LoopRuntime impl ─────────────────────────────

impl BacktestRuntime {
    /// Shared hard-exit predicate implementation. `f_js` is the precomputed
    /// JsVal view of `factors` for non-stop-loss kinds (None skips without
    /// conversion when hard exits are disabled or kind is StopLoss).
    #[allow(clippy::too_many_arguments)]
    fn hard_exit_hit_with_js(
        &mut self,
        kind: HardExitKind,
        token_address: &str,
        factors: &FactorMap,
        f_js: Option<&JsVal>,
        tick_ts: f64,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> bool {
        match kind {
            HardExitKind::StopLoss => {
                if !(self.init.stop_loss.price_pct.is_some()
                    || self.init.stop_loss.time_sec.is_some())
                {
                    return false;
                }
                let cfg = self.init.stop_loss.hit_config();
                let profit = factor_field_number(factors, "profitPercent");
                let real_hold = factor_field_number(factors, "realHoldDuration");
                stop_loss_hit(&cfg, profit, real_hold).is_some()
            }
            _ => {
                if !self.init.sell_hard_exits_enabled {
                    return false;
                }
                let Some(f_js) = f_js else {
                    return false;
                };
                let f_opt = Some(f_js);
                let mut view = RuntimeHardView { fa: ctx.fa, _state: state };
                match kind {
                    HardExitKind::FirstBlock => first_block_exit_hit(
                        &mut view,
                        token_address,
                        f_opt,
                        self.init.sell_hard_exits_enabled,
                    )
                    .is_some(),
                    HardExitKind::NoBuy => no_buy_exit_hit(
                        &view,
                        token_address,
                        f_opt,
                        tick_ts,
                        self.init.sell_hard_exits_enabled,
                    )
                    .is_some(),
                    HardExitKind::SlamNoCover => slam_no_cover_exit_hit(
                        &view,
                        token_address,
                        f_opt,
                        tick_ts,
                        self.init.sell_hard_exits_enabled,
                    )
                    .is_some(),
                    HardExitKind::PostFillWash => post_fill_wash_exit_hit(
                        &view,
                        token_address,
                        f_opt,
                        self.init.sell_hard_exits_enabled,
                    )
                    .is_some(),
                    HardExitKind::PostFillRtWave => post_fill_rt_wave_exit_hit(
                        &view,
                        token_address,
                        f_opt,
                        tick_now,
                        self.init.sell_hard_exits_enabled,
                    )
                    .is_some(),
                    HardExitKind::StopLoss => false,
                }
            }
        }
    }
}

fn lifecycle_segment_row(run_id: i64, seg: &LifecycleSegment) -> Value {
    let mut ev = Map::new();
    for (k, v) in &seg.evidence {
        ev.insert(k.clone(), v.clone());
    }
    json!({
        "run_id": run_id,
        "token_address": seg.token_address,
        "token_type": seg.token_type,
        "label": seg.label,
        "family": seg.family,
        "start_block": seg.start_block,
        "start_time": richer_engine::traits::iso_from_ms(seg.start_time as f64),
        "end_block": seg.end_block,
        "end_time": richer_engine::traits::iso_from_ms(seg.end_time as f64),
        "rule": seg.rule,
        "evidence": Value::Object(ev),
    })
}

impl LoopRuntime for BacktestRuntime {
    fn needs_buy_tick_json(&self) -> bool {
        // `run_buy_evaluation` passes the tick through to
        // `do_evaluate_buy_path`, which ignores it (`let _ = tick;`); the
        // JSON tick is never observed on this runtime.
        false
    }

    fn pre_lifecycle_tick(
        &mut self,
        token_address: &str,
        block_number: i64,
        tick_ts: f64,
        ctx: &mut ReplayCtx,
        _state: &mut ReplayState,
    ) {
        let Some(cfg) = self.lifecycle_config.clone() else {
            return;
        };
        if block_number <= 0 {
            return;
        }
        let Some((last_block, last_ts)) = self.lifecycle_last.get(token_address).copied() else {
            return; // 首块等 tick 处理完再播种
        };
        if block_number <= last_block {
            return;
        }
        // process_tick 之前重建上一 tick 时刻因子 = 截至上一区块末的快照（无本块前视）
        let Some(fr) = ctx
            .fa
            .build_factor_map(token_address, last_ts)
            .map(|m| adapter_for_frame(&m))
        else {
            return;
        };
        let st = self.lifecycle_tracker.observe(token_address, &cfg, block_number, &fr);
        self.lifecycle_segments
            .observe(token_address, block_number, tick_ts.round() as i64, &st);
        self.lifecycle_last
            .insert(token_address.to_string(), (block_number, tick_ts));
        let mut segs = self.lifecycle_segments.take_completed();
        if let Some(open) = self.lifecycle_segments.open_segment(token_address) {
            segs.push(open);
        }
        self.persist_lifecycle(segs, ctx);
    }

    fn observe_lifecycle_tick(
        &mut self,
        token_address: &str,
        block_number: i64,
        tick_ts: f64,
        ctx: &mut ReplayCtx,
        _state: &mut ReplayState,
    ) {
        let Some(cfg) = self.lifecycle_config.clone() else {
            return;
        };
        if block_number <= 0 {
            return;
        }
        if self.lifecycle_last.contains_key(token_address) {
            return; // 已有状态：区块推进在 pre_lifecycle_tick 完成
        }
        let Some(fr) = ctx
            .fa
            .build_factor_map(token_address, tick_ts)
            .map(|m| adapter_for_frame(&m))
        else {
            return;
        };
        let st = self.lifecycle_tracker.observe(token_address, &cfg, block_number, &fr);
        self.lifecycle_segments
            .observe(token_address, block_number, tick_ts.round() as i64, &st);
        self.lifecycle_last
            .insert(token_address.to_string(), (block_number, tick_ts));
        let mut segs = self.lifecycle_segments.take_completed();
        if let Some(open) = self.lifecycle_segments.open_segment(token_address) {
            segs.push(open);
        }
        self.persist_lifecycle(segs, ctx);
    }

    fn finalize_lifecycle(&mut self, ctx: &mut ReplayCtx, _state: &mut ReplayState) {
        let segs = self.lifecycle_segments.close_all();
        self.persist_lifecycle(segs, ctx);
    }

    fn run_buy_evaluation(
        &mut self,
        token_address: &str,
        tick: Option<&Value>,
        fire_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) {
        self.buy_eval_count += 1;
        // Cheap pre-screen borrows the pool token; the full PoolToken clone is
        // deferred until we actually enter evaluate_buy_path (cheap-rejected
        // fires used to clone the entire token every time).
        let use_trigger_map: bool;
        let is_bought: bool;
        {
            let Some(token) = state.get_pool_token(token_address, Some("bsc")) else {
                return;
            };
            is_bought = token.status == "bought";
            if state.buying_tokens.contains(token_address)
                || state.token_blacklist.contains(token_address)
                || state.token_locks.contains(token_address)
            {
                return;
            }
            if let Some(lock) = self.init.cum_loss_lock_pct {
                let total = state.cum_loss_totals.get(token_address).copied().unwrap_or(0.0);
                if total <= lock {
                    return;
                }
            }
            use_trigger_map = self
                .init
                .buy_trigger_keys
                .as_ref()
                .map(|k| !k.is_empty())
                .unwrap_or(false)
                && !is_bought;
            // cheap pre-screen
            if use_trigger_map {
                if let Some(cheap) = self.init.trigger_cheap_keys.as_ref() {
                    let cheap_factors = ctx.fa.build_trigger_factor_map(
                        token_address,
                        fire_ts,
                        Some(cheap.as_slice()),
                    );
                    let Some(cf) = cheap_factors else {
                        return;
                    };
                    let fr = adapter_for_frame(&cf);
                    let excl = if self.init.signal_gate_real {
                        self.signal_gate_excluded_ids(token_address, fire_ts)
                    } else {
                        self.init.sg_excluded_ids.clone()
                    };
                    let key_set_owned;
                    let key_set: &FactorKeySet = match self.cheap_key_set.as_ref() {
                        Some(s) => s,
                        None => {
                            key_set_owned = FactorKeySet::from_strings(cheap.iter().cloned());
                            &key_set_owned
                        }
                    };
                    let opts = excl.as_ref().filter(|v| !v.is_empty()).map(|v| {
                        EvalOptions::with_exclude_ids(v.clone())
                    });
                    let token_js = self.eligibility_token_jsval(token_address, token);
                    let possible = self.init.strategy_engine.may_trigger(
                        &fr,
                        fire_ts,
                        Some(&token_js),
                        Some("buy"),
                        opts.as_ref(),
                        KnownKeys::Set(key_set),
                    );
                    if !possible {
                        self.buy_skipped_cheap += 1;
                        return;
                    }
                }
            }
        }
        if is_bought {
            // Historical order: bought tokens skipped cheap screen and still
            // performed the full factor build before returning.
            if !use_trigger_map {
                let _ = ctx.fa.build_factor_map(token_address, fire_ts);
            }
            return;
        }
        // full / trigger factor build
        let factors = if use_trigger_map {
            ctx.fa
                .build_trigger_factor_map(token_address, fire_ts, self.init.buy_trigger_keys.as_deref())
        } else {
            ctx.fa.build_factor_map(token_address, fire_ts)
        };
        let Some(factors) = factors else {
            return;
        };
        let Some(token) = state.get_pool_token(token_address, Some("bsc")).cloned() else {
            return;
        };
        if token.status == "bought" {
            return;
        }
        self.evaluate_buy_path(
            token_address,
            &token,
            &factors,
            tick,
            fire_ts,
            use_trigger_map,
            ctx,
            state,
        );
    }

    fn fp_retry_due(
        &mut self,
        token_address: &str,
        tick_now: f64,
        _ctx: &mut ReplayCtx,
        _state: &mut ReplayState,
    ) -> bool {
        self.fp_retry.tick_check(token_address, tick_now).is_some()
    }

    fn try_fp_retry(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        factors: Option<&FactorMap>,
        _tick: &ReplayTick,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> bool {
        let Some(st) = self.fp_retry.tick_check(token_address, tick_now) else {
            return false;
        };
        if self.fp_inflight.contains(token_address) {
            return false;
        }
        let Some(pending) = self.fp_retry.pending_of(token_address) else {
            return false;
        };
        self.fp_inflight.insert(token_address.to_string());
        let result = self.fp_retry_try_inner(
            token_address,
            token,
            factors,
            tick_now,
            st,
            &pending,
            ctx,
            state,
        );
        self.fp_inflight.remove(token_address);
        ctx.fa.clear_buy_fire(token_address);
        result
    }

    fn premise_observe(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> PremiseVerdict {
        self.premise_observe_inner(token_address, factors, tick_ts, ctx, state)
    }

    fn premise_confirm_gate(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        tick_ts: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> PremiseConfirmGate {
        self.premise_confirm_gate_inner(token, factors, tick_ts, ctx, state)
    }

    fn hard_exit_hit_chain(
        &mut self,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> Option<HardExitKind> {
        // Convert the 490-key factor map to JsVal at most once per held tick
        // and reuse across all five non-stop-loss kinds (was one full
        // conversion per kind = 5× per held tick). When hard exits are
        // disabled the conversion is skipped entirely.
        let f_js = if self.init.sell_hard_exits_enabled {
            Some(factor_map_to_jsval(factors))
        } else {
            None
        };
        for kind in [
            HardExitKind::FirstBlock,
            HardExitKind::NoBuy,
            HardExitKind::SlamNoCover,
            HardExitKind::PostFillWash,
            HardExitKind::PostFillRtWave,
            HardExitKind::StopLoss,
        ] {
            if self.hard_exit_hit_with_js(
                kind,
                token_address,
                factors,
                f_js.as_ref(),
                tick_ts,
                tick_now,
                ctx,
                state,
            ) {
                return Some(kind);
            }
        }
        None
    }

    fn hard_exit_hit(
        &mut self,
        kind: HardExitKind,
        token_address: &str,
        factors: &FactorMap,
        tick_ts: f64,
        tick_now: f64,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> bool {
        let f_js = if matches!(kind, HardExitKind::StopLoss)
            || !self.init.sell_hard_exits_enabled
        {
            None
        } else {
            Some(factor_map_to_jsval(factors))
        };
        self.hard_exit_hit_with_js(
            kind,
            token_address,
            factors,
            f_js.as_ref(),
            tick_ts,
            tick_now,
            ctx,
            state,
        )
    }

    fn emit_hard_exit_sell(
        &mut self,
        kind: HardExitKind,
        token: &PoolToken,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        let f_js = factor_map_to_jsval(factors);
        let strategy = match kind {
            HardExitKind::StopLoss => {
                let profit = factor_field_number(factors, "profitPercent").unwrap_or(f64::NAN);
                let cfg = self.init.stop_loss.hit_config();
                let hit = stop_loss_hit(&cfg, Some(profit), factor_field_number(factors, "realHoldDuration"));
                match hit.map(|h| h.kind) {
                    Some(StopLossKind::Price) => stop_loss_price_strategy(cfg.price_pct.unwrap_or(0.0)),
                    Some(StopLossKind::Time) => {
                        let mins = (self.init.stop_loss.time_sec.unwrap_or(0.0) / 60.0).round();
                        stop_loss_time_strategy(mins)
                    }
                    None => return TradeOutcome::fail("止损条件不满足"),
                }
            }
            HardExitKind::FirstBlock => {
                let mut view = RuntimeHardView { fa: ctx.fa, _state: state };
                let hit = first_block_exit_hit(
                    &mut view,
                    &token.token,
                    Some(&f_js),
                    self.init.sell_hard_exits_enabled,
                );
                if hit.is_none() {
                    return TradeOutcome::fail("首块清仓条件不满足");
                }
                first_block_exit_strategy()
            }
            HardExitKind::NoBuy => {
                let view = RuntimeHardView { fa: ctx.fa, _state: state };
                let hit = no_buy_exit_hit(
                    &view,
                    &token.token,
                    Some(&f_js),
                    now_ts,
                    self.init.sell_hard_exits_enabled,
                );
                let stats = view.post_fill_buy_stats(&token.token);
                match hit {
                    Some(h) => no_buy_exit_strategy(Some(&h), Some(h.elapsed_ms), Some(h.cum_buy_bnb)),
                    None => {
                        let _ = stats;
                        return TradeOutcome::fail("无新买盘条件不满足");
                    }
                }
            }
            HardExitKind::SlamNoCover => {
                let view = RuntimeHardView { fa: ctx.fa, _state: state };
                let hit = slam_no_cover_exit_hit(
                    &view,
                    &token.token,
                    Some(&f_js),
                    now_ts,
                    self.init.sell_hard_exits_enabled,
                );
                match hit {
                    Some(h) => slam_no_cover_exit_strategy(Some(&h)),
                    None => return TradeOutcome::fail("砸盘无承接条件不满足"),
                }
            }
            HardExitKind::PostFillWash => {
                let view = RuntimeHardView { fa: ctx.fa, _state: state };
                let hit = post_fill_wash_exit_hit(
                    &view,
                    &token.token,
                    Some(&f_js),
                    self.init.sell_hard_exits_enabled,
                );
                let stats = view.post_fill_wash_stats(&token.token);
                match hit {
                    Some(h) => post_fill_wash_exit_strategy(Some(&h), Some(h.pair_count_delta)),
                    None => {
                        let _ = stats;
                        return TradeOutcome::fail("对倒洗盘条件不满足");
                    }
                }
            }
            HardExitKind::PostFillRtWave => {
                let view = RuntimeHardView { fa: ctx.fa, _state: state };
                let hit = post_fill_rt_wave_exit_hit(
                    &view,
                    &token.token,
                    Some(&f_js),
                    now_ts,
                    self.init.sell_hard_exits_enabled,
                );
                let stats = view.post_fill_rt_wave_stats(&token.token, Some(now_ts));
                match hit {
                    Some(h) => post_fill_rt_wave_exit_strategy(Some(&h), Some(h.rt_wave_max)),
                    None => {
                        let _ = stats;
                        return TradeOutcome::fail("原数对倒波条件不满足");
                    }
                }
            }
        };
        let sv = strategy.to_jsval();
        let val = jsval_to_serde(&sv);
        self.emit_sell_signal_inner(token, &val, None, factors, now_ts, tick, None, None, ctx, state)
    }

    fn evaluate_sell_path(
        &mut self,
        token: &PoolToken,
        factors: &FactorMap,
        tick: &ReplayTick,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        self.evaluate_sell_path_at(&token.token, Some(token), factors, tick.timestamp, Some(tick), ctx, state)
    }

    fn on_sell_debounce_fire(
        &mut self,
        token_address: &str,
        _tick: Option<&Value>,
        fire_ts: f64,
        info: Option<&richer_core::sell_debounce::FireInfo>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) {
        let Some(token) = state.get_pool_token(token_address, Some("bsc")).cloned() else {
            return;
        };
        if token.status != "bought" || state.buying_tokens.contains(token_address) {
            return;
        }
        let _ = self.reconfirm_and_sell_at(token_address, fire_ts, info, ctx, state);
    }

    fn scan_stalled_sell_legs(&mut self, tick_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState) {
        if !self.init.stalled_sell_leg_scan_enabled {
            return;
        }
        let pre_scan_ms = self.init.stalled_scan_after_sec * 1000.0;
        let holdings: Vec<String> = state.holdings.keys().cloned().collect();
        for addr in holdings {
            if state.selling_tokens.contains(&addr) || state.buying_tokens.contains(&addr) {
                continue;
            }
            let Some(token) = state.get_pool_token(&addr, Some("bsc")).cloned() else {
                continue;
            };
            if token.status != "bought" {
                continue;
            }
            let Some(st) = ctx.fa.get_state(&addr) else {
                continue;
            };
            let water = match (st.last_substantial_tick_at, st.last_tick_at) {
                (Some(a), _) => Some(a),
                (None, Some(b)) => Some(b),
                _ => None,
            };
            let Some(water_at) = water else {
                continue;
            };
            if tick_ts - water_at <= pre_scan_ms {
                continue;
            }
            if let Some(factors) = ctx.fa.build_factor_map(&addr, tick_ts) {
                let _ = self.evaluate_sell_path_at(&addr, None, &factors, tick_ts, None, ctx, state);
            }
        }
    }

    fn scan_burst_cooldown(&mut self, now_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState) {
        let Some(cfg) = self.init.burst_cooldown_config.clone() else {
            return;
        };
        let holdings: Vec<String> = state.holdings.keys().cloned().collect();
        for addr in holdings {
            if state.selling_tokens.contains(&addr) || state.buying_tokens.contains(&addr) {
                continue;
            }
            let Some(token) = state.get_pool_token(&addr, Some("bsc")).cloned() else {
                continue;
            };
            if token.status != "bought" {
                continue;
            }
            let view = ctx.fa.burst_cooldown_view(&addr, Some(&cfg));
            let Some(verdict) = richer_core::fa_pure_monitors::evaluate_burst_cooldown(
                view.as_ref(),
                now_ts,
                &cfg,
            ) else {
                continue;
            };
            match verdict {
                richer_core::fa_pure_monitors::BurstCooldownVerdict::Release { .. } => {
                    ctx.fa.clear_burst_cooldown(&addr);
                }
                richer_core::fa_pure_monitors::BurstCooldownVerdict::Sell {
                    batch,
                    reason,
                    info,
                } => {
                    let Some(factors) = ctx.fa.build_factor_map(&addr, now_ts) else {
                        continue;
                    };
                    let desc = burst_cooldown_desc(&batch, &cfg, &info);
                    let mut burst_info = Map::new();
                    burst_info.insert("batch".into(), Value::String(info.batch.clone()));
                    burst_info.insert("w1Bnb".into(), json!(info.w1_bnb));
                    burst_info.insert("w2Bnb".into(), json!(info.w2_bnb));
                    burst_info.insert("crewSize".into(), Value::from(info.crew_size));
                    burst_info.insert("elapsedSec".into(), Value::from(info.elapsed_sec));
                    burst_info.insert("reason".into(), Value::String(reason.clone()));
                    let info_val = Value::Object(burst_info);
                    let strat = burst_cooldown_strategy(
                        &desc,
                        JsVal::from_json_value(&info_val),
                    )
                    .to_jsval();
                    let val = jsval_to_serde(&strat);
                    let _ = self.emit_sell_signal_inner(
                        &token,
                        &val,
                        None,
                        &factors,
                        now_ts,
                        None,
                        None,
                        None,
                        ctx,
                        state,
                    );
                }
            }
        }
    }

    fn scan_premise_exit(&mut self, now_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState) {
        if !self.init.premise_enabled || !self.init.premise_fail_exit_active {
            return;
        }
        let holdings: Vec<String> = state.holdings.keys().cloned().collect();
        for addr in holdings {
            if state.selling_tokens.contains(&addr) || state.buying_tokens.contains(&addr) {
                continue;
            }
            let Some(token) = state.get_pool_token(&addr, Some("bsc")).cloned() else {
                continue;
            };
            if token.status != "bought" {
                continue;
            }
            let p = ctx.fa.get_entry_premise(&addr);
            match p {
                Some(p) if !p.confirmed => {}
                _ => continue,
            }
            let Some(factors) = ctx.fa.build_factor_map(&addr, now_ts) else {
                continue;
            };
            let verdict = self.premise_observe_inner(&addr, &factors, now_ts, ctx, state);
            match verdict {
                PremiseVerdict::Due => {
                    if let Some(f2) = ctx.fa.build_factor_map(&addr, now_ts) {
                        let _ = self.evaluate_sell_path_at(&addr, None, &f2, now_ts, None, ctx, state);
                    }
                }
                PremiseVerdict::Holds => {
                    let cg = self.premise_confirm_gate_inner(&token, &factors, now_ts, ctx, state);
                    if cg == PremiseConfirmGate::Due {
                        if let Some(f2) = ctx.fa.build_factor_map(&addr, now_ts) {
                            let _ = self.evaluate_sell_path_at(&addr, None, &f2, now_ts, None, ctx, state);
                        }
                    }
                }
                _ => {}
            }
        }
    }

    fn scan_holdings_stop_loss(&mut self, now_ts: f64, ctx: &mut ReplayCtx, state: &mut ReplayState) {
        if !(self.init.stop_loss.price_pct.is_some() || self.init.stop_loss.time_sec.is_some()) {
            return;
        }
        let holdings: Vec<String> = state
            .holdings
            .keys()
            .cloned()
            .collect();
        for addr in holdings {
            if state.selling_tokens.contains(&addr) || state.buying_tokens.contains(&addr) {
                continue;
            }
            let Some(token) = state.get_pool_token(&addr, Some("bsc")).cloned() else {
                continue;
            };
            if token.status != "bought" {
                continue;
            }
            let Some(factors) = ctx.fa.build_factor_map(&addr, now_ts) else {
                continue;
            };
            if self.hard_exit_hit(
                HardExitKind::StopLoss,
                &addr,
                &factors,
                now_ts,
                now_ts,
                ctx,
                state,
            ) {
                let _ = self.emit_hard_exit_sell(
                    HardExitKind::StopLoss,
                    &token,
                    &factors,
                    now_ts,
                    None,
                    ctx,
                    state,
                );
            }
        }
    }

    fn emit_sell_signal(
        &mut self,
        token: &PoolToken,
        strategy: &Value,
        factors: &FactorMap,
        now_ts: f64,
        tick: Option<&ReplayTick>,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> TradeOutcome {
        self.emit_sell_signal_inner(token, strategy, None, factors, now_ts, tick, None, None, ctx, state)
    }

    fn force_sell_one(
        &mut self,
        request: &ForceSellRequest,
        ctx: &mut ReplayCtx,
        state: &mut ReplayState,
    ) -> ForceSellOutcome {
        let addr = request.token_address.clone();
        let mut metadata = Map::new();
        metadata.insert("price".into(), Value::from(request.price));
        metadata.insert("reason".into(), Value::String("回放结束强平".into()));
        metadata.insert("strategyId".into(), Value::String("force_sell".into()));
        metadata.insert("strategyName".into(), Value::String("回放结束强平".into()));
        let factors_val = request
            .factors
            .as_ref()
            .map(|f| factor_map_to_jsval(f))
            .unwrap_or(JsVal::Object(Arc::new(Vec::new())));
        let trend = build_factor_values_for_time_series(&factors_val);
        metadata.insert("trendFactors".into(), trend);
        let symbol = if request.symbol.is_empty() {
            addr.clone()
        } else {
            request.symbol.clone()
        };
        let row = match build_signal_row(
            &*self.ids,
            &self.init.experiment_id,
            &addr,
            &symbol,
            "SELL",
            "sell",
            80.0,
            "回放结束强平",
            Value::Object(metadata),
            request.last_ts,
        ) {
            Ok(r) => r,
            Err(e) => {
                ctx.logger.log(
                    LogLevel::Error,
                    Some(&self.init.experiment_id),
                    "BacktestEngine",
                    &format!("强平信号保存失败 | {} {}", symbol, e),
                );
                return ForceSellOutcome::default();
            }
        };
        let signal_id = row
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        ctx.sink.add_signal_insert(row);
        let timestamp_str = crate::time_iso::to_iso_string(request.last_ts).unwrap_or_default();
        let mut tmeta = Map::new();
        tmeta.insert("signalId".into(), Value::String(signal_id.clone()));
        tmeta.insert("timestamp".into(), Value::String(timestamp_str));
        tmeta.insert(
            "buyPrice".into(),
            request
                .buy_price
                .map(Value::from)
                .unwrap_or(Value::Null),
        );
        tmeta.insert(
            "profitPercent".into(),
            request
                .profit_percent
                .map(Value::from)
                .unwrap_or(Value::Null),
        );
        tmeta.insert(
            "holdDuration".into(),
            request
                .hold_duration
                .map(Value::from)
                .unwrap_or(Value::Null),
        );
        tmeta.insert("sellPercentage".into(), Value::from(request.sell_percentage));
        let result = self.exec.execute_sell(
            &addr,
            &symbol,
            request.price,
            request.sell_percentage,
            Some(&signal_id),
            None,
            Value::Object(tmeta),
            Some(request.last_ts),
            ctx.sink,
        );
        if result.executed_attempt {
            state.metrics.total_trades += 1;
            if result.success {
                state.metrics.successful_trades += 1;
            } else {
                state.metrics.failed_trades += 1;
            }
        }
        if result.success {
            sync_token_cards(state, &addr, 0.0, self.cards_enabled);
            self.sync_state_from_exec(state);
            if result.fully_closed {
                let chain = Some("bsc");
                if let Some(bt) = state
                    .get_pool_token(&addr, Some("bsc"))
                    .and_then(|t| t.buy_time)
                {
                    let (ret, pnl) = result.close_return.unwrap_or((0.0, 0.0));
                    state.token_pool.add_completed_pair(
                        &addr,
                        chain,
                        richer_engine::token_pool::CompletedPair {
                            buy_time: Some(bt),
                            sell_time: Some(request.last_ts),
                            return_rate: Some(ret),
                            pnl: Some(pnl),
                        },
                    );
                }
                let clk = CtxClock { clock: &*ctx.clock, site: ClockSite::TokenPoolSoldAt };
                state.token_pool.mark_as_sold(&addr, chain, &clk);
                state.holdings.shift_remove(&addr);
                ctx.sink.add_token_status_update_direct(&addr, "sold");
                ctx.fa.clear_buy_state(&addr, "default");
            }
            ctx.sink.add_signal_update(
                Value::String(signal_id),
                build_signal_status_update("executed", None),
            );
            ForceSellOutcome {
                signal_saved: true,
                executed: true,
            }
        } else {
            ForceSellOutcome {
                signal_saved: true,
                executed: false,
            }
        }
    }

    fn drain_inflight(&mut self, _state: &mut ReplayState) {}
}

#[cfg(test)]
mod round3_runtime_tests {
    use super::*;

    fn rtick(token: &str, i: usize) -> ReplayTick {
        ReplayTick {
            token_address: token.to_string(),
            trade_type: if i % 2 == 0 { "buy".into() } else { "sell".into() },
            trader_address: format!("0xtrader{}", i % 7),
            sender_address: if i % 3 == 0 { None } else { Some(format!("0xsender{}", i % 5)) },
            price_bnb: if i % 11 == 0 { -0.0 } else { 0.001 + (i as f64) * 0.0001 },
            price_usd: if i % 4 == 0 { None } else { Some(1.5 + i as f64) },
            bnb_amount: if i % 17 == 0 { f64::NAN } else { 0.05 + i as f64 },
            token_amount: (i as f64) * 100.5,
            block_number: if i % 13 == 0 { f64::NAN } else { 1000.0 + i as f64 },
            block_number_raw: if i % 13 == 0 { Value::Null } else { json!(1000 + i as i64) },
            timestamp: 1_797_234_600_000.0 + (i as f64) * 37.0,
            tx_hash: format!("0x{:064x}", i + 1),
            log_index: if i % 9 == 0 { f64::NAN } else { (i % 5) as f64 },
            log_index_raw: if i % 9 == 0 { Value::Null } else { json!(i % 5) },
            price_outlier: if i % 6 == 0 { json!("yes") } else { json!(false) },
            platform: if i % 2 == 0 { "flap".into() } else { "fourmeme".into() },
            quote_token: if i % 5 == 0 { Some("0xquote".into()) } else { None },
            vt: if i % 8 == 0 { None } else if i % 8 == 1 { Some(f64::NAN) } else { Some(1_797_234_599_900.0 + i as f64 * 5.0) },
            block_time: if i % 7 == 0 { None } else { Some(format!("2026-12-23T00:00:{:02}.000Z", i % 60)) },
        }
    }

    fn legacy_row(t: &ReplayTick, synth_block_time: bool) -> JsonValue {
        let mut v = t.to_json();
        if let Some(vt) = t.vt {
            if let Some(m) = v.as_object_mut() {
                m.insert(
                    "vt".into(),
                    if vt.is_finite() {
                        serde_json::Number::from_f64(vt).map(Value::Number).unwrap_or(Value::Null)
                    } else {
                        Value::Null
                    },
                );
            }
        }
        if let Some(bt) = &t.block_time {
            if let Some(m) = v.as_object_mut() {
                m.insert("block_time".into(), Value::String(bt.clone()));
            }
        }
        if synth_block_time && t.block_time.is_none() {
            if let Some(obj) = v.as_object_mut() {
                if let Ok(iso) = crate::time_iso::to_iso_string(t.timestamp) {
                    obj.insert("block_time".into(), Value::String(iso));
                }
            }
        }
        js_json::parse_json(&v.to_string()).unwrap_or(JsonValue::Null)
    }

    fn assert_jsval_eq(a: &JsVal, b: &JsVal, path: &str) {
        match (a, b) {
            (JsVal::Undefined, JsVal::Undefined) | (JsVal::Null, JsVal::Null) => {}
            (JsVal::Bool(x), JsVal::Bool(y)) => assert_eq!(x, y, "{path}"),
            (JsVal::Number(x), JsVal::Number(y)) => {
                assert_eq!(x.to_bits(), y.to_bits(), "{path} bits {x} vs {y}")
            }
            (JsVal::String(x), JsVal::String(y)) => assert_eq!(x, y, "{path}"),
            (JsVal::Array(x), JsVal::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}");
                for (i, (xi, yi)) in x.iter().zip(y.iter()).enumerate() {
                    assert_jsval_eq(xi, yi, &format!("{path}[{i}]"));
                }
            }
            (JsVal::Object(x), JsVal::Object(y)) => {
                assert_eq!(x.len(), y.len(), "{path}");
                for (i, ((kx, vx), (ky, vy))) in x.iter().zip(y.iter()).enumerate() {
                    assert_eq!(kx, ky, "{path} key[{i}]");
                    assert_jsval_eq(vx, vy, &format!("{path}.{kx}"));
                }
            }
            _ => assert!(
                false,
                "kind mismatch {path}: {a:?} vs {b:?}"
            ),
        }
    }

    #[test]
    fn tick_json_and_jsval_helpers_match_legacy_pipeline() {
        for i in 0..300 {
            let t = rtick(&format!("0x{:040x}", i % 17), i);
            let legacy_json = legacy_row(&t, false);
            let fast_json = replay_tick_to_jsonvalue(&t, false);
            assert_eq!(format!("{fast_json:?}"), format!("{legacy_json:?}"), "json synth=false i={i}");

            let legacy_json_bt = legacy_row(&t, true);
            let legacy_q = js_json_to_jsval(&legacy_json_bt);
            let fast_q = replay_tick_to_jsval(&t, true);
            assert_jsval_eq(&fast_q, &legacy_q, &format!("jsval i={i}"));
        }
    }

    #[test]
    fn build_pull_index_matches_linear_reference_order_and_rows() {
        let mut ticks = Vec::new();
        for i in 0..900 {
            let tok = format!("0x{:040x}", ((i * 37) % 61) as usize);
            ticks.push(rtick(&tok, i));
        }
        // include an uppercase-address tick (lowercase_key path)
        let mut up = rtick("0xAbCdEf", 901);
        up.token_address = "0xAbCdEf".into();
        ticks.push(up);

        let mut expected: Vec<(String, Vec<JsonValue>)> = Vec::new();
        for t in &ticks {
            let jv = legacy_row(t, false);
            let key = t.token_address.to_lowercase();
            if let Some((_, rows)) = expected.iter_mut().find(|(k, _)| *k == key) {
                rows.push(jv);
            } else {
                expected.push((key, vec![jv]));
            }
        }
        let got = build_pull_index(&ticks);
        assert_eq!(got.len(), expected.len());
        for (gi, ei) in got.iter().zip(expected.iter()) {
            assert_eq!(gi.0, ei.0);
            assert_eq!(gi.1.len(), ei.1.len());
            for (gr, er) in gi.1.iter().zip(ei.1.iter()) {
                assert_eq!(format!("{gr:?}"), format!("{er:?}"));
            }
        }
    }
}

#[cfg(test)]
mod round4_runtime_tests {
    use super::*;

    fn jv_legacy_row(t: &ReplayTick) -> JsonValue {
        let mut v = t.to_json();
        if let Some(vt) = t.vt {
            if let Some(m) = v.as_object_mut() {
                m.insert(
                    "vt".into(),
                    if vt.is_finite() {
                        serde_json::Number::from_f64(vt).map(Value::Number).unwrap_or(Value::Null)
                    } else {
                        Value::Null
                    },
                );
            }
        }
        if let Some(bt) = &t.block_time {
            if let Some(m) = v.as_object_mut() {
                m.insert("block_time".into(), Value::String(bt.clone()));
            }
        }
        js_json::parse_json(&v.to_string()).unwrap_or(JsonValue::Null)
    }

    fn jv_rtick(token: &str, i: usize) -> ReplayTick {
        ReplayTick {
            token_address: token.to_string(),
            trade_type: if i % 2 == 0 { "buy".into() } else { "sell".into() },
            trader_address: format!("0xtrader{}", i % 11),
            sender_address: if i % 3 == 0 { None } else { Some(format!("0xsender{}", i % 7)) },
            price_bnb: 0.001 + (i as f64) * 0.0001,
            price_usd: if i % 4 == 0 { None } else { Some(1.5 + i as f64) },
            bnb_amount: if i % 17 == 0 { f64::NAN } else { 0.05 + i as f64 },
            token_amount: (i as f64) * 100.5,
            block_number: if i % 13 == 0 { f64::NAN } else { 1000.0 + (i / 5) as f64 },
            block_number_raw: if i % 13 == 0 { Value::Null } else { json!(1000 + (i / 5) as i64) },
            timestamp: 1_797_234_600_000.0 + (i as f64) * 37.0,
            tx_hash: format!("0x{:064x}", i + 1),
            log_index: (i % 5) as f64,
            log_index_raw: json!(i % 5),
            price_outlier: json!(false),
            platform: "fourmeme".into(),
            quote_token: if i % 5 == 0 { Some("0xquote".into()) } else { None },
            vt: if i % 8 == 0 { None } else { Some(1_797_234_599_900.0 + i as f64 * 5.0) },
            block_time: if i % 7 == 0 { None } else { Some(format!("2026-12-23T00:00:{:02}.000Z", i % 60)) },
        }
    }

    fn assert_jsval_eq(a: &JsVal, b: &JsVal, path: &str) {
        match (a, b) {
            (JsVal::Undefined, JsVal::Undefined) | (JsVal::Null, JsVal::Null) => {}
            (JsVal::Bool(x), JsVal::Bool(y)) => assert_eq!(x, y, "{path}"),
            (JsVal::Number(x), JsVal::Number(y)) => {
                assert_eq!(x.to_bits(), y.to_bits(), "{path} bits {x} vs {y}")
            }
            (JsVal::String(x), JsVal::String(y)) => assert_eq!(x, y, "{path}"),
            (JsVal::Array(x), JsVal::Array(y)) => {
                assert_eq!(x.len(), y.len(), "{path}");
                for (i, (xi, yi)) in x.iter().zip(y.iter()).enumerate() {
                    assert_jsval_eq(xi, yi, &format!("{path}[{i}]"));
                }
            }
            (JsVal::Object(x), JsVal::Object(y)) => {
                assert_eq!(x.len(), y.len(), "{path}");
                for (i, ((kx, vx), (ky, vy))) in x.iter().zip(y.iter()).enumerate() {
                    assert_eq!(kx, ky, "{path} key[{i}]");
                    assert_jsval_eq(vx, vy, &format!("{path}.{kx}"));
                }
            }
            _ => assert!(false, "kind mismatch {path}: {a:?} vs {b:?}"),
        }
    }

    fn legacy_pull(index: &[(String, Vec<JsonValue>)], token: &str, anchor: Option<f64>) -> JsVal {
        let mut idx = index.to_vec();
        let token_v = JsonValue::String(token.to_string());
        let res = match crate::pure::mem_pull_ticks_from_index(
            Some(idx.as_mut_slice()),
            Some(&token_v),
            anchor,
        ) {
            Ok(r) => r,
            Err(e) => {
                assert!(false, "legacy pull failed: {e}");
                return JsVal::Null;
            }
        };
        let rows: Vec<JsVal> = res.rows.iter().map(js_json_to_jsval).collect();
        JsVal::object_pairs([
            ("rows", JsVal::array(rows)),
            ("anchorTickCount", JsVal::Number(res.anchor_tick_count as f64)),
            ("capped", JsVal::Bool(res.capped)),
            ("partial", JsVal::Bool(false)),
        ])
    }

    fn direct_pull(index: &[(String, Vec<JsonValue>)], token: &str, anchor: Option<f64>) -> JsVal {
        let mut mt = MemPullTicks {
            index: Arc::new(Mutex::new(index.to_vec())),
        };
        match PullTicks::pull(&mut mt, token, anchor) {
            Ok(v) => v,
            Err(e) => {
                assert!(false, "direct pull failed: {e}");
                JsVal::Null
            }
        }
    }

    fn check_case(index: &[(String, Vec<JsonValue>)], token: &str, anchor: Option<f64>, label: &str) {
        let got = direct_pull(index, token, anchor);
        let want = legacy_pull(index, token, anchor);
        assert_jsval_eq(&got, &want, label);
    }

    #[test]
    fn mem_pull_ticks_direct_jsval_matches_legacy_reference() {
        let mut index: Vec<(String, Vec<JsonValue>)> = Vec::new();
        for i in 0..40 {
            let tok = if i % 3 == 0 { "0xAbCdEf" } else { "0xaaa111" };
            let row = jv_legacy_row(&jv_rtick(tok, i));
            let key = tok.to_lowercase();
            if let Some((_, rows)) = index.iter_mut().find(|(k, _)| *k == key) {
                rows.push(row);
            } else {
                index.push((key, vec![row]));
            }
        }
        // empty-token + missing token + unsorted/tie rows
        let empty_row = jv_legacy_row(&jv_rtick("0xempty", 1));
        index.push(("0xempty".to_string(), vec![]));
        index.push(("0xtie".to_string(), vec![
            empty_row.clone(),
            jv_legacy_row(&jv_rtick("0xtie", 2)),
            jv_legacy_row(&jv_rtick("0xtie", 3)),
        ]));
        for anchor in [None, Some(0.0), Some(f64::NAN), Some(1_797_234_600_500.0), Some(1.0e18)] {
            check_case(&index, "0xAbCdEf", anchor, &format!("upper anchor={anchor:?}"));
            check_case(&index, "0xabcdef", anchor, &format!("lower anchor={anchor:?}"));
            check_case(&index, "0xaaa111", anchor, &format!("aaa anchor={anchor:?}"));
            check_case(&index, "0xempty", anchor, &format!("empty anchor={anchor:?}"));
            check_case(&index, "0xmissing", anchor, &format!("missing anchor={anchor:?}"));
        }
        // capped path: > PULL_LIMIT rows; head (first 300) overlaps tail last 3000.
        let mut big_rows: Vec<JsonValue> = Vec::new();
        for i in 0..3200 {
            let mut t = jv_rtick("0xbig", i);
            t.block_number = (i / 3) as f64;
            t.block_number_raw = json!((i / 3) as i64);
            t.log_index = (i % 3) as f64;
            t.log_index_raw = json!(i % 3);
            big_rows.push(jv_legacy_row(&t));
        }
        let big_index = vec![("0xbig".to_string(), big_rows)];
        check_case(&big_index, "0xbig", None, "capped none");
        check_case(&big_index, "0xbig", Some(f64::INFINITY), "capped anchor-inf");
        let mid_ts = 1_797_234_600_000.0 + 500.0 * 37.0;
        check_case(&big_index, "0xbig", Some(mid_ts), "capped mid");
    }
}
