//! Buy path orchestration: `_onFactorsUpdated` (sell + buy branches),
//! debounce driver, `_runBuyEvaluation`, `_evaluateBuyPath` full order,
//! T110 / trigger consumption / unified gate-layer wiring, premise glue
//! (abstract-engine-mechanisms.md §4.1–§4.4, §5.1–§5.3).

use richer_analysis::factor_checks::registry::strip_confirm_gate_skip_arms;
use richer_core::js::js_number_to_string;
use richer_core::jsnum;
use richer_core::jsnum::JsValue;
use richer_core::tick_debouncer::TickFireEvent;
use richer_core::timer::FiredTimer;
use richer_strategy::strategy::EvalOptions;
use richer_strategy::js_value::FactorResults;
use richer_strategy::strategy::value::JsVal;
use serde_json::{Map, Value};

use crate::config::to_js_number;
use crate::entities::TradeSignal;
use crate::js_format::js_to_fixed;
use crate::r#abstract::fp_retry::{FpRetryResume, FpRetryTickResult};
use crate::r#abstract::gate_orchestrator::{
    evaluate_gate_layer as orch_evaluate_gate_layer, signal_gate_excluded_ids,
    signal_gate_per_tick_excluded_ids, FactorChecksGateKernel, GateLayerContext, GateLayerOutcome,
};
use crate::r#abstract::hard_exit::{
    first_block_exit_hit, no_buy_exit_hit, post_fill_rt_wave_exit_hit, post_fill_wash_exit_hit,
    slam_no_cover_exit_hit, stop_loss_hit, HardExitView,
};
use crate::r#abstract::lifecycle::{
    build_factor_values_for_time_series, jsval_to_json, pool_token_to_jsval, AbstractEngine,
};
use crate::r#abstract::premise::{
    premise_arm_at_fill, premise_confirm_leg_strategy, premise_leg_yields, premise_observe,
    premise_throttle_unanchor, premise_type_of_confirm, PremiseObserveVerdict, PremiseState,
    PREMISE_CONFIRMED_GATE_LOG, PREMISE_EVAL_ERROR_LOG, PREMISE_FAIL_EXIT_LOG,
    PREMISE_CONFIRM_GATE_STRATEGY_NAME,
};
use crate::r#abstract::sell_path::{factor_results_from_jsval, strategy_jsval};
use crate::r#abstract::signals::{EngineSignal, TradeOutcome};
use crate::token_pool::{BuyDecision, PoolToken};

#[derive(Debug, Clone, Default)]
pub struct ResumeOpts {
    pub resume: Option<FpRetryResume>,
    pub eval_exclude_ids: Option<Vec<String>>,
}

impl ResumeOpts {
    pub fn new() -> Self {
        Self::default()
    }
}

/// `_gateLayerEvaluate` production wiring (§5.3) + side effects in JS order.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_gate_layer_pure(
    services: &mut dyn crate::r#abstract::gate_orchestrator::GateServices,
    token_address: &str,
    token_js: &JsVal,
    fa_state: &JsVal,
    signal_id: Option<&str>,
    strategy: &JsVal,
    ctx: &GateLayerContext,
    experiment_id: &str,
    act_front_gate_enabled: bool,
    is_live: bool,
) -> Result<GateLayerOutcome, String> {
    let kernel = FactorChecksGateKernel;
    orch_evaluate_gate_layer(
        services,
        &kernel,
        token_address,
        token_js,
        fa_state,
        signal_id,
        strategy,
        ctx,
        experiment_id,
        act_front_gate_enabled,
        is_live,
        None,
    )
}

/// Engine adapter for the gate-layer memory ring pull (`_gateLayerPullTicks` /
/// `_cheatRingPull`): selects the collector matching the token's platform
/// (falling back to the first collector) and calls `Collector::pull_token_ticks`.
pub struct EnginePullTicks {
    collectors: std::rc::Rc<std::cell::RefCell<Vec<Box<dyn crate::traits::Collector>>>>,
    preferred_platform: std::rc::Rc<std::cell::RefCell<Option<String>>>,
}

impl EnginePullTicks {
    fn pull_inner(&mut self, token: &str, _anchor_ms: Option<f64>) -> Result<JsVal, String> {
        let pref = self.preferred_platform.borrow().clone();
        let collectors = self.collectors.borrow();
        // JS `_cheatRingPull`: single collector → first; multi-collector (both)
        // selects by token platform; unknown/mismatched platform → null (never
        // fall back to another platform's ring).
        let selected = if collectors.len() == 1 {
            collectors.first()
        } else {
            pref.as_deref()
                .and_then(|p| collectors.iter().find(|c| c.platform_label() == p))
        };
        let c = match selected {
            Some(c) => c,
            None => return Ok(JsVal::Null),
        };
        match c.pull_token_ticks(token) {
            Some(p) => {
                let rows: Vec<JsVal> = p
                    .rows
                    .iter()
                    .map(|r| JsVal::from_json_value(r))
                    .collect();
                Ok(JsVal::object_from(vec![
                    ("rows".to_string(), JsVal::array(rows)),
                    (
                        "anchorTickCount".to_string(),
                        JsVal::Number(p.anchor_tick_count as f64),
                    ),
                    ("capped".to_string(), JsVal::Bool(p.capped)),
                    ("partial".to_string(), JsVal::Bool(p.partial)),
                ]))
            }
            None => Ok(JsVal::Null),
        }
    }
}

impl richer_analysis::buy_point::service::PullTicks for EnginePullTicks {
    fn pull(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        self.pull_inner(token, anchor_ms)
    }
}

impl richer_analysis::cheat_service::types::PullTicksSource for EnginePullTicks {
    fn pull_ticks(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String> {
        self.pull_inner(token, anchor_ms)
    }
}

impl AbstractEngine {
    // ── helpers ──

    pub fn all_strategies_jsval(&self) -> Vec<JsVal> {
        self.strategy_engine
            .strategies()
            .iter()
            .map(strategy_jsval)
            .collect()
    }

    pub fn fa_state_jsval(&self, token_address: &str) -> JsVal {
        match self.ports.fa.token_snapshot(token_address) {
            Some(st) => {
                let mut entries: Vec<(String, JsVal)> = vec![
                    (
                        "platform".to_string(),
                        st.platform
                            .clone()
                            .map(JsVal::String)
                            .unwrap_or(JsVal::Null),
                    ),
                    ("totalSupply".to_string(), JsVal::Number(st.total_supply)),
                    (
                        "creatorAddress".to_string(),
                        st.creator_address
                            .clone()
                            .map(JsVal::String)
                            .unwrap_or(JsVal::Null),
                    ),
                    (
                        "currentPriceBnb".to_string(),
                        JsVal::Number(st.current_price_bnb),
                    ),
                    (
                        "symbol".to_string(),
                        st.symbol.clone().map(JsVal::String).unwrap_or(JsVal::Null),
                    ),
                ];
                // TPA gate reads raw FA state `_walletNetTokens` / `_walletRoutedBuyBnb`
                // / total buy-sell token (live engine parity with JS getTokenState).
                if let Some(ws) = self.ports.fa.wallet_state(token_address) {
                    let map = |pairs: &[(String, f64)]| -> JsVal {
                        JsVal::object_from(
                            pairs
                                .iter()
                                .map(|(k, v)| (k.clone(), JsVal::Number(*v)))
                                .collect(),
                        )
                    };
                    entries.push((
                        "totalBuyTokens".to_string(),
                        JsVal::Number(ws.total_buy_tokens),
                    ));
                    entries.push((
                        "totalSellTokens".to_string(),
                        JsVal::Number(ws.total_sell_tokens),
                    ));
                    entries.push((
                        "_walletNetTokens".to_string(),
                        map(&ws.wallet_net_tokens),
                    ));
                    entries.push((
                        "_walletRoutedBuyBnb".to_string(),
                        map(&ws.wallet_routed_buy_bnb),
                    ));
                }
                JsVal::object_pairs(entries)
            }
            None => JsVal::Undefined,
        }
    }

    pub fn sg_trigger_count(&self, token_address: &str, leg_id: &str) -> u64 {
        self.signal_source_trigger_counts
            .get(token_address)
            .and_then(|m| m.get(leg_id))
            .copied()
            .unwrap_or(0)
    }

    pub fn sg_record_trigger(&mut self, token_address: &str, leg_id: &str, now_ms: f64) {
        *self
            .signal_source_trigger_counts
            .entry(token_address.to_string())
            .or_default()
            .entry(leg_id.to_string())
            .or_insert(0) += 1;
        if now_ms.is_finite() {
            self.signal_source_last_trigger_at
                .entry(token_address.to_string())
                .or_default()
                .insert(leg_id.to_string(), now_ms);
        }
    }

    pub fn signal_gate_excluded_ids_for(
        &self,
        token_address: &str,
        now_ms: f64,
    ) -> Option<Vec<String>> {
        let strategies = self.all_strategies_jsval();
        signal_gate_excluded_ids(
            &strategies,
            &self.signal_source_trigger_counts,
            &self.signal_source_last_trigger_at,
            token_address,
            now_ms,
        )
    }

    fn per_tick_excluded_ids(&mut self) -> Option<Vec<String>> {
        if self.sg_per_tick_excluded_ids.is_none() {
            let strategies = self.all_strategies_jsval();
            let res = signal_gate_per_tick_excluded_ids(&strategies);
            self.sg_per_tick_excluded_ids = Some(res);
        }
        self.sg_per_tick_excluded_ids.clone().flatten()
    }

    // ── premise glue (§4.4) ──

    pub fn premise_arm_at_fill_for(
        &mut self,
        token_address: &str,
        point_type_id: Option<&str>,
        fill_ms: f64,
    ) -> bool {
        let enabled = self.premise_enabled;
        let by_type = self.premise_by_type.clone();
        let state: &mut dyn PremiseState = &mut *self.ports.fa;
        let ok = premise_arm_at_fill(enabled, &by_type, point_type_id, fill_ms, state, token_address);
        if ok {
            let p = by_type
                .iter()
                .find(|(k, _)| Some(k.as_str()) == point_type_id)
                .map(|(_, p)| p.clone());
            if let Some(p) = p {
                let msg = format!(
                    "早买待确认 | 前提={} 时限={}s",
                    p.confirm_type_id,
                    js_number_to_string(p.timeout_ms / 1000.0)
                );
                self.log_info("EntryPremise", &msg);
            }
        }
        ok
    }

    pub fn premise_throttle_unanchor_for(
        &mut self,
        strategy_id: &str,
        token_address: &str,
        now_ms: f64,
    ) -> bool {
        let enabled = self.premise_enabled;
        premise_throttle_unanchor(
            enabled,
            &self.premise_leg_ids,
            strategy_id,
            token_address,
            now_ms,
            &mut self.buy_signal_throttle,
        )
    }

    pub fn premise_observe_for(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        now_ms: f64,
    ) -> PremiseObserveVerdict {
        let enabled = self.premise_enabled;
        if !enabled {
            return PremiseObserveVerdict::None;
        }
        let p = self.ports.fa.get_entry_premise(token_address);
        let holds = match &p {
            Some(p) if !p.confirmed && !p.checking && !p.failed => {
                let fr = FactorResults::from_js_value(&factors.to_js_value());
                self.premise_eval.holds(
                    &p.confirm_type_id,
                    Some(&fr),
                    p.confirm_condition.as_deref(),
                )
            }
            _ => false,
        };
        let unified = self.unified_gate_layer;
        let state: &mut dyn PremiseState = &mut *self.ports.fa;
        let verdict = premise_observe(enabled, state, token_address, holds, unified, now_ms);
        if verdict == PremiseObserveVerdict::Confirmed {
            self.log_info("EntryPremise", "前提已确认");
        }
        verdict
    }

    pub fn premise_confirm_gate_for(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        now_ms: f64,
    ) -> crate::r#abstract::premise::PremiseConfirmGateOutcome {
        use crate::r#abstract::premise::PremiseConfirmGateOutcome;
        let enabled = self.premise_enabled;
        let p = match self.ports.fa.get_entry_premise(token_address) {
            Some(p) if enabled && !p.confirmed && p.checking => p,
            _ => return PremiseConfirmGateOutcome::None,
        };
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => {
                self.ports.fa.release_entry_premise_checking(token_address);
                return PremiseConfirmGateOutcome::None;
            }
        };
        let pt_info = self.classify_point_type_engine_at(factors, token_address);
        let stripped_policy: Option<JsVal> = match &pt_info {
            Some(info) => match strip_confirm_gate_skip_arms(&info.policy) {
                Some(np) => Some(np),
                None => Some(info.policy.clone()),
            },
            None => None,
        };
        let pt_info_js = match &pt_info {
            Some(info) => info.to_js_val(),
            None => JsVal::object_pairs([
                ("type", JsVal::String(p.confirm_type_id.clone())),
                ("label", JsVal::String(p.confirm_type_id.clone())),
                (
                    "policy",
                    stripped_policy.clone().unwrap_or(JsVal::Null),
                ),
                ("version", JsVal::Null),
                ("snapshot", JsVal::object()),
            ]),
        };
        let confirm_type_id = premise_type_of_confirm(&self.premise_by_type, &p.confirm_type_id);
        let strategies_pairs: Vec<(String, JsVal)> = self
            .strategy_engine
            .strategies()
            .iter()
            .map(|s| {
                (
                    s.id.js_to_string(),
                    if s.signal_gate.is_some() {
                        strategy_jsval(s).prop("signalGate")
                    } else {
                        JsVal::Null
                    },
                )
            })
            .collect();
        let confirm_leg_strategy = premise_confirm_leg_strategy(
            confirm_type_id.as_deref(),
            &self.premise_leg_ids,
            &strategies_pairs,
        );
        let fire_price_bnb = match factors.prop("currentPriceBnb") {
            JsVal::Number(n) if n.is_finite() && n > 0.0 => n,
            _ => 0.0,
        };
        let fa_state = self.fa_state_jsval(token_address);
        let ctx = GateLayerContext {
            anchor_ms: None,
            fire_price_bnb: Some(fire_price_bnb),
            strategy_name: Some(PREMISE_CONFIRM_GATE_STRATEGY_NAME.to_string()),
            signal_created_at: Some(now_ms),
            point_type_policy: stripped_policy.clone().unwrap_or(JsVal::Null),
            fire_factors: factors.clone(),
            point_type_info: pt_info_js,
        };
        let gl = self.evaluate_gate_layer(
            token_address,
            &token,
            &fa_state,
            None,
            &confirm_leg_strategy,
            factors,
            &ctx,
        );
        let still_present = self.ports.fa.get_entry_premise(token_address).is_some();
        let outcome = if !still_present {
            PremiseConfirmGateOutcome::None
        } else {
            match gl {
                Err(_) => {
                    self.log_warn("EntryPremise", PREMISE_EVAL_ERROR_LOG);
                    PremiseConfirmGateOutcome::Error
                }
                Ok(gl) if gl.pass => {
                    self.ports.fa.confirm_entry_premise(token_address, Some(now_ms));
                    self.log_info("EntryPremise", PREMISE_CONFIRMED_GATE_LOG);
                    PremiseConfirmGateOutcome::Confirmed
                }
                Ok(_) => {
                    self.ports.fa.mark_entry_premise_failed(token_address);
                    self.log_info("EntryPremise", PREMISE_FAIL_EXIT_LOG);
                    PremiseConfirmGateOutcome::Failed
                }
            }
        };
        self.ports.fa.release_entry_premise_checking(token_address);
        outcome
    }

    // ── unified gate-layer evaluation (§5.3) ──

    #[allow(clippy::too_many_arguments)]
    /// Wire the engine memory ring pull into injected `GateServices` (BP + cheat).
    pub fn install_gate_pull_ticks(&mut self) {
        if self.ports.gate_services.is_none() {
            return;
        }
        let collectors = self.collectors_rc.clone();
        let preferred = self.gate_pull_platform.clone();
        let bp_pull: Box<dyn richer_analysis::buy_point::service::PullTicks> =
            Box::new(EnginePullTicks {
                collectors: collectors.clone(),
                preferred_platform: preferred.clone(),
            });
        let cheat_pull: Box<dyn richer_analysis::cheat_service::types::PullTicksSource> =
            Box::new(EnginePullTicks {
                collectors,
                preferred_platform: preferred,
            });
        if let Some(services) = self.ports.gate_services.as_mut() {
            services.set_pull_ticks(Some(bp_pull));
            services.set_cheat_pull_ticks(Some(cheat_pull));
        }
    }

    pub fn evaluate_gate_layer(
        &mut self,
        token_address: &str,
        token: &PoolToken,
        fa_state: &JsVal,
        signal_id: Option<&str>,
        strategy: &JsVal,
        _factors: &JsVal,
        ctx: &GateLayerContext,
    ) -> Result<GateLayerOutcome, String> {
        let token_js = pool_token_to_jsval(token);
        let exp_id = self.experiment_id.clone();
        let act_enabled = self.act_front_gate_enabled;
        let is_live = self.is_live();
        let preferred = self.platform_for_token(token_address);
        *self.gate_pull_platform.borrow_mut() = preferred;
        let services = self
            .ports
            .gate_services
            .as_mut()
            .ok_or_else(|| "门层服务未注入".to_string())?;
        let outcome_res = evaluate_gate_layer_pure(
            &mut **services,
            token_address,
            &token_js,
            fa_state,
            signal_id,
            strategy,
            ctx,
            &exp_id,
            act_enabled,
            is_live,
        );
        *self.gate_pull_platform.borrow_mut() = None;
        let outcome = outcome_res?;
        // effects in JS order: metadata queue → status failed → FA projection
        if let (Some(sid), Some(meta)) = (signal_id, outcome.meta_update.as_ref()) {
            self.queue_signal_metadata_write(sid, jsval_to_json(meta));
        }
        if let (Some(sid), Some(su)) = (signal_id, outcome.status_update.as_ref()) {
            self.update_signal_status(sid, "failed", Some(&jsval_to_json(su)), None);
        }
        if let Some(proj) = outcome.fa_projection.as_ref() {
            if !self
                .ports
                .fa
                .set_factor_pre_buy_factors(token_address, &jsval_to_json(proj))
            {
                self.log_warn("GateLayer", "FA setFactorPreBuyFactors 失败");
            }
        }
        let sym = token.symbol.clone().unwrap_or_default();
        let gl_v = match outcome.gate_layer.prop("v") {
            JsVal::String(s) => s,
            _ => "GL2".to_string(),
        };
        let summary = if outcome.pass {
            format!("🧮 因子过滤门层 {gl_v} | {sym} 放行")
        } else {
            let code = outcome.primary.prop("code").js_to_string();
            format!("🧮 因子过滤门层 {gl_v} | {sym} 拒 {code}")
        };
        self.log_info("GateLayer", &summary);
        Ok(outcome)
    }

    // ── `_onFactorsUpdated` (§5.1) ──

    pub fn on_factors_updated(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        tick: Option<&Value>,
    ) {
        let now = self.now_ms();
        self.metrics.last_factors_updated_at = Some(now);
        self.metrics.factors_updated_count += 1;

        // 2b. 代币生命周期分类：每个新区块推进一次（同块/迟到旧块由 tracker 保持）
        if self.token_lifecycle_config.is_some() {
            self.observe_token_lifecycle_for_tick(token_address, tick, factors);
        }

        // 3. token pool lookup
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return,
        };

        // 4. restart anchor placement
        if let Some(anchor) = self.restore_anchors.get(token_address).cloned() {
            let state = self.ports.fa.token_snapshot(token_address);
            if let Some(st) = state {
                if st.current_price_bnb > 0.0 {
                    let buy_state = crate::r#abstract::lifecycle::make_buy_state(
                        Some(st.current_price_bnb),
                        Some(anchor.buy_price_usd),
                        Some(anchor.buy_time),
                        None,
                        None,
                    );
                    self.ports
                        .fa
                        .set_buy_state(token_address, &buy_state, now);
                    self.ports
                        .fa
                        .mark_bought_by_point_type(token_address, anchor.point_type.as_deref());
                    self.restore_anchors.shift_remove(token_address);
                    let msg = format!(
                        "重启持仓锚点落位 | {} 首价={} BNB（重启后首价近似；buyUsd={}）",
                        token_address,
                        js_number_to_string(st.current_price_bnb),
                        js_number_to_string(anchor.buy_price_usd)
                    );
                    self.log_info("HoldingsRestore", &msg);
                }
            }
        }

        // 5. sell branch
        if token.status == "bought" && !self.buying_tokens.contains(token_address) {
            let mut effective_factors = factors.clone();
            if self.premise_enabled {
                let verdict = self.premise_observe_for(token_address, &effective_factors, now);
                match verdict {
                    PremiseObserveVerdict::Holds => {
                        let _ = self.premise_confirm_gate_for(token_address, &effective_factors, now);
                        return;
                    }
                    PremiseObserveVerdict::Confirmed => {
                        if let Some(f) = self.build_factors_jsval(token_address, now) {
                            effective_factors = f;
                        }
                    }
                    _ => {}
                }
            }
            let hard_enabled = self.ws.sell_hard_exits_enabled;
            let fb_hit = {
                let view: &mut dyn HardExitView = &mut *self.ports.fa;
                first_block_exit_hit(view, token_address, Some(&effective_factors), hard_enabled)
            };
            if fb_hit.is_some() {
                let _ = self.emit_first_block_exit_sell(
                    token_address,
                    &effective_factors,
                    fb_hit.as_ref(),
                );
                return;
            }
            let nb_hit = {
                let view: &dyn HardExitView = &*self.ports.fa;
                no_buy_exit_hit(view, token_address, Some(&effective_factors), now, hard_enabled)
            };
            if nb_hit.is_some() {
                let _ = self.emit_no_buy_exit_sell(token_address, &effective_factors, nb_hit.as_ref());
                return;
            }
            let slam_hit = {
                let view: &dyn HardExitView = &*self.ports.fa;
                slam_no_cover_exit_hit(view, token_address, Some(&effective_factors), now, hard_enabled)
            };
            if slam_hit.is_some() {
                let _ = self.emit_slam_no_cover_exit_sell(
                    token_address,
                    &effective_factors,
                    slam_hit.as_ref(),
                );
                return;
            }
            let wash_hit = {
                let view: &dyn HardExitView = &*self.ports.fa;
                post_fill_wash_exit_hit(view, token_address, Some(&effective_factors), hard_enabled)
            };
            if wash_hit.is_some() {
                let _ = self.emit_post_fill_wash_exit_sell(
                    token_address,
                    &effective_factors,
                    wash_hit.as_ref(),
                );
                return;
            }
            let rt_hit = {
                let view: &dyn HardExitView = &*self.ports.fa;
                post_fill_rt_wave_exit_hit(
                    view,
                    token_address,
                    Some(&effective_factors),
                    now,
                    hard_enabled,
                )
            };
            if rt_hit.is_some() {
                let _ = self.emit_post_fill_rt_wave_exit_sell(
                    token_address,
                    &effective_factors,
                    rt_hit.as_ref(),
                );
                return;
            }
            let hit = stop_loss_hit(
                self.stop_loss.enabled,
                self.stop_loss.price_stop_pct,
                self.stop_loss.time_stop_sec,
                &effective_factors,
            );
            if let Some(h) = hit {
                let _ = self.emit_stop_loss_sell(
                    token_address,
                    &effective_factors,
                    &h,
                    tick,
                );
                return;
            }
            let _ = self.evaluate_sell_path(token_address, &effective_factors, tick);
            return;
        }

        // 6. buy branch
        if self.buying_tokens.contains(token_address) || token.status == "bought" {
            return;
        }
        // 6.1 graduation / graduation-sold guard: stale FA events must never
        // re-enter the buy branch for a token already sold by the graduation
        // exit, or sold and then marked graduated (QA M5 B1 defensive rule;
        // the ordered bridge event stream keeps pre-graduation ticks ahead of
        // graduation). A monitoring token whose FA state is graduated stays
        // buyable to preserve the JS graduation-race post-fill sell parity.
        if self.token_buy_blocked_by_graduation(token_address, &token.status) {
            return;
        }
        // 6.2 observation signal (default off, explicit enabled only)
        if self.observation_service.is_some() {
            let token_json = crate::r#abstract::lifecycle::pool_token_to_json(&token);
            let factors_json = jsval_to_json(factors);
            let trend = build_factor_values_for_time_series(factors);
            let tick_ts = tick
                .and_then(|t| t.get("timestamp"))
                .and_then(|v| v.as_f64())
                .unwrap_or(now);
            let row = {
                let svc = match self.observation_service.as_mut() {
                    Some(s) => s,
                    None => return,
                };
                svc.evaluate(
                    &token_json,
                    &factors_json,
                    tick_ts,
                    trend,
                    &*self.ports.ids,
                    &*self.ports.clock,
                )
            };
            if let Some(ts) = row {
                match ts.to_database_format() {
                    Ok(db_row) => {
                        if let Some(repo) = self.ports.signal_repo.as_deref() {
                            if let Err(e) = repo.insert_signal(&db_row) {
                                let tag = self.exp_tag();
                                self.log_warn(&tag, &format!("观察信号落库失败: {e}"));
                            }
                        }
                    }
                    Err(e) => {
                        let tag = self.exp_tag();
                        self.log_warn(&tag, &format!("观察信号落库失败: {e}"));
                    }
                }
            }
        }
        // 6.3 FP retry takeover (expired also consumes the tick)
        if self.fp_retry.pending_of(token_address).is_some()
            && self.fp_retry.tick_check(token_address, now).is_some()
        {
            match self.fp_retry_tick(token_address, factors, now) {
                FpRetryTickResult::Resume(resume) => {
                    let mut opts = ResumeOpts::new();
                    opts.resume = Some(resume);
                    let _ = self.evaluate_buy_path(token_address, factors, tick, opts);
                }
                _ => {}
            }
            return;
        }
        // 6.4 per-tick trigger leg evaluation (default off)
        if self.ws.signal_gate_per_tick_eval {
            if let Some(sg_excl) = self.per_tick_excluded_ids() {
                let exhausted = self.signal_gate_excluded_ids_for(token_address, now);
                let excl = match exhausted {
                    Some(mut ex) => {
                        for id in &sg_excl {
                            if !ex.contains(id) {
                                ex.push(id.clone());
                            }
                        }
                        ex
                    }
                    None => sg_excl.clone(),
                };
                let fr = factor_results_from_jsval(factors);
                let token_js = pool_token_to_jsval(&token);
                let eopts = EvalOptions {
                    exclude_strategy_ids: Some(
                        excl.iter().map(|s| JsVal::String(s.clone())).collect(),
                    ),
                };
                let hit = self.strategy_engine.evaluate(
                    &fr,
                    now,
                    Some(&token_js),
                    Some("buy"),
                    Some(&eopts),
                );
                let hit_id = match hit {
                    Ok(Some(s)) => Some(s.id.js_to_string()),
                    _ => None,
                };
                if hit_id.is_some() {
                    self.buy_debouncer
                        .clear_with_scheduler(&mut *self.ports.timer, token_address);
                    let msg = format!(
                        "signalGate 触发腿 per-tick 命中(绕 debounce) | {}",
                        token.symbol.clone().unwrap_or_default()
                    );
                    self.log_info("BuyEval", &msg);
                    let mut opts = ResumeOpts::new();
                    opts.eval_exclude_ids = Some(sg_excl);
                    let _ = self.evaluate_buy_path(token_address, factors, tick, opts);
                    return;
                }
            }
        }
        // 6.5 schedule debounced buy
        self.schedule_debounced_buy(token_address, tick);
    }

    fn schedule_debounced_buy(&mut self, token_address: &str, tick: Option<&Value>) {
        if self.buy_debouncer.pending_snapshot().iter().any(|(t, _)| t == token_address) {
            self.metrics.debounce_suppressed += 1;
        }
        let now = self.now_ms();
        let events = self.buy_debouncer.touch_real(
            &mut *self.ports.timer,
            token_address,
            tick,
            now,
        );
        for ev in events {
            self.handle_buy_debounce_fire(ev);
        }
    }

    fn handle_buy_debounce_fire(&mut self, ev: TickFireEvent) {
        self.metrics.debounce_fired += 1;
        let token = ev.token.clone();
        let tick = ev.tick.clone();
        let _ = self.run_buy_evaluation(&token, tick.as_ref());
    }

    pub fn on_buy_debounce_timer(&mut self, fired: &FiredTimer) {
        let ev = self
            .buy_debouncer
            .on_timer_fired(&mut *self.ports.timer, fired);
        if let Some(ev) = ev {
            self.handle_buy_debounce_fire(ev);
        }
    }

    /// Graduated / graduation-sold guard for the buy path (QA M5 B1): block
    /// (re)buying a token already sold by the graduation exit, or a sold token
    /// whose FA state is graduated. A monitoring token with FA state graduated
    /// stays buyable (JS graduation-race parity: buy succeeds then post-fill
    /// graduation sell runs).
    fn token_buy_blocked_by_graduation(&self, token_address: &str, token_status: &str) -> bool {
        if self.graduation_sold_tokens.contains(token_address) {
            return true;
        }
        if token_status == "sold" {
            if let Some(st) = self.ports.fa.token_snapshot(token_address) {
                if st.graduated {
                    return true;
                }
            }
        }
        false
    }

    /// `_runBuyEvaluation(tokenAddress, tick)`.
    pub fn run_buy_evaluation(
        &mut self,
        token_address: &str,
        tick: Option<&Value>,
    ) -> TradeOutcome {
        let now = self.now_ms();
        self.metrics.last_buy_eval_at = Some(now);
        let factors = match self.build_factors_jsval(token_address, now) {
            Some(f) => f,
            None => return TradeOutcome::fail("无因子表"),
        };
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("token 不在池中"),
        };
        if self.buying_tokens.contains(token_address) {
            return TradeOutcome::fail("买入评估中");
        }
        if token.status == "bought" {
            return TradeOutcome::fail("已持仓");
        }
        if self.token_buy_blocked_by_graduation(token_address, &token.status) {
            return TradeOutcome::fail("已毕业代币不再买入");
        }
        if self.token_locks.contains(token_address) {
            return TradeOutcome::fail("token 已锁定禁止买入");
        }
        if let Some(lock) = self.cumulative_loss_lock_pct {
            let cum = self.cum_loss_totals.get(token_address).copied().unwrap_or(0.0);
            if cum <= lock {
                return TradeOutcome::fail("累计亏损闩锁禁止买入");
            }
        }
        if self.manual_buy_locks.contains(token_address) {
            return TradeOutcome::fail("禁止买入锁定中");
        }
        self.evaluate_buy_path(token_address, &factors, tick, ResumeOpts::new())
    }

    // ── `_evaluateBuyPath` (§5.2) ──

    pub fn evaluate_buy_path(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        tick: Option<&Value>,
        opts: ResumeOpts,
    ) -> TradeOutcome {
        if self.buying_tokens.contains(token_address) {
            return TradeOutcome::fail("买入评估中");
        }
        self.buying_tokens.insert(token_address.to_string());
        let outcome = self.evaluate_buy_path_inner(token_address, factors, tick, &opts);
        self.buying_tokens.shift_remove(token_address);
        self.ports.fa.clear_buy_fire(token_address);
        if self
            .native_balance_prefetch
            .as_ref()
            .map(|p| p.token_address == token_address)
            .unwrap_or(false)
        {
            self.native_balance_prefetch = None;
        }
        outcome
    }

    fn evaluate_buy_path_inner(
        &mut self,
        token_address: &str,
        factors: &JsVal,
        tick: Option<&Value>,
        opts: &ResumeOpts,
    ) -> TradeOutcome {
        let token = match self.get_token(token_address).cloned() {
            Some(t) => t,
            None => return TradeOutcome::fail("token 不在池中"),
        };
        if self.token_buy_blocked_by_graduation(token_address, &token.status) {
            return TradeOutcome::fail("已毕业代币不再买入");
        }
        let tag = self.exp_tag();
        let now = self.now_ms();
        let resume = opts.resume.as_ref();
        let is_resume = resume.is_some();
        // 1. init strategy execution map
        if token.strategy_executions.is_empty() {
            let ids: Vec<String> = self
                .strategy_engine
                .strategies()
                .iter()
                .map(|s| s.id.js_to_string())
                .collect();
            self.token_pool.init_strategy_executions(
                &token.token,
                Some(&token.chain),
                &ids,
            );
        }
        // 2. exclusion set
        let excl_base = self.signal_gate_excluded_ids_for(token_address, now);
        let excl: Option<Vec<String>> = match (&excl_base, opts.eval_exclude_ids.as_ref()) {
            (_, Some(e)) if !e.is_empty() => {
                let mut v = excl_base.clone().unwrap_or_default();
                for id in e {
                    if !v.contains(id) {
                        v.push(id.clone());
                    }
                }
                Some(v)
            }
            (Some(base), _) => Some(base.clone()),
            _ => None,
        };
        // 3. strategy evaluation
        let strategy_js: JsVal = if let Some(r) = resume {
            r.strategy.clone()
        } else {
            let fr = factor_results_from_jsval(factors);
            let token_js = pool_token_to_jsval(&token);
            let eopts = excl.as_ref().map(|ids| EvalOptions {
                exclude_strategy_ids: Some(
                    ids.iter().map(|s| JsVal::String(s.clone())).collect(),
                ),
            });
            let eval = self.strategy_engine.evaluate(
                &fr,
                now,
                Some(&token_js),
                Some("buy"),
                eopts.as_ref(),
            );
            match eval {
                Ok(Some(s)) => strategy_jsval(s),
                Ok(None) => return TradeOutcome::fail("无触发买入策略"),
                Err(e) => {
                    let msg = format!("买入策略评估失败: {}", e.message());
                    self.log_error("BuyEval", &msg);
                    return TradeOutcome::fail(msg);
                }
            }
        };
        let strategy_id = match strategy_js.prop("id") {
            JsVal::String(s) => s,
            _ => String::new(),
        };
        let strategy_name = match strategy_js.prop("name") {
            JsVal::String(s) => s,
            _ => String::new(),
        };
        // 4. premise leg yields (non-resume, premise enabled)
        if !is_resume && self.premise_enabled {
            let trigger_counts = &self.signal_source_trigger_counts;
            let token_counts = trigger_counts.get(token_address);
            let yields = premise_leg_yields(&strategy_id, &self.premise_leg_ids, &|id| {
                token_counts.and_then(|m| m.get(id)).copied().unwrap_or(0)
            });
            if let Some(confirm_leg) = yields {
                let msg = format!(
                    "{} 前提腿让位 | 确认腿 {} 已对该票发过信号（被门拒也算）",
                    token.symbol.clone().unwrap_or_else(|| token.token.clone()),
                    confirm_leg
                );
                self.log_info("EntryPremise", &msg);
                return TradeOutcome::fail(format!(
                    "前提腿让位: 确认腿 {} 已对该票发过信号",
                    confirm_leg
                ));
            }
        }
        // 5. log
        {
            let price = match factors.prop("currentPrice") {
                JsVal::Number(n) if n.is_finite() => {
                    jsnum::to_exponential(n, Some(&JsValue::Number(4.0)))
                        .unwrap_or_else(|_| js_number_to_string(n))
                }
                JsVal::Undefined => "undefined".to_string(),
                _ => "NaN".to_string(),
            };
            let early = match factors.prop("earlyReturn") {
                JsVal::Number(n) => js_to_fixed(n, 1),
                _ => "NaN".to_string(),
            };
            let age = match factors.prop("age") {
                JsVal::Number(n) => js_to_fixed(n, 2),
                _ => "NaN".to_string(),
            };
            let msg = format!(
                "{} 触发买入策略: {} | price={} earlyReturn={}% age={}min tick={}",
                token.symbol.clone().unwrap_or_default(),
                strategy_name,
                price,
                early,
                age,
                if tick.is_some() { "y" } else { "n" }
            );
            self.log_info("BuyEval", &msg);
        }
        // 7. buy circuit breaker
        if self.buy_blocked_tokens.contains(token_address) {
            return TradeOutcome::fail("买入熔断短路（连续链上买入失败已拉黑）");
        }
        // 9. T110 throttle (skipped on resume)
        if !is_resume {
            let tick_count = match factors.prop("tradeCount") {
                JsVal::Number(n) => Some(n),
                _ => None,
            };
            let admit = self
                .buy_signal_throttle
                .admit(token_address, now, tick_count);
            if !admit.ok {
                self.metrics.buy_signal_throttled += 1;
                let reason = admit.reason.clone().unwrap_or_default();
                let msg = format!(
                    "{} 买信号未发射（节流）: {}",
                    token.symbol.clone().unwrap_or_default(),
                    reason
                );
                self.log_debug("BuyEval", &msg);
                return TradeOutcome::fail(format!("买信号节流拦截: {}", reason));
            }
            if self.premise_enabled {
                self.premise_throttle_unanchor_for(&strategy_id, token_address, now);
            }
        }
        // 10. price
        let latest_price = match factors.prop("currentPrice") {
            JsVal::Number(n) if n.is_finite() && n != 0.0 => n,
            _ => 0.0,
        };
        if !(latest_price > 0.0) {
            return TradeOutcome::fail("无有效价格（USD 换算未就绪）");
        }
        // 11. fire anchor
        let fire_price_bnb = match factors.prop("currentPriceBnb") {
            JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
            _ => None,
        };
        let mark_fire = fire_price_bnb.unwrap_or_else(|| {
            match factors.prop("currentPriceBnb") {
                JsVal::Number(n) if n.is_finite() && n != 0.0 => n,
                _ => 0.0,
            }
        });
        self.ports.fa.mark_buy_fire(&token.token, mark_fire);
        // 12. signal object
        let trend = build_factor_values_for_time_series(factors);
        let mut factors_obj = Map::new();
        factors_obj.insert("trendFactors".into(), trend.clone());
        let cards = match strategy_js.prop("cards") {
            JsVal::Null | JsVal::Undefined => None,
            v => Some(jsval_to_json(&v)),
        };
        let chain = if token.chain.is_empty() {
            "bsc".to_string()
        } else {
            token.chain.clone()
        };
        let mut signal = EngineSignal::new_buy(
            token.symbol.as_deref().unwrap_or(""),
            &token.token,
            &chain,
            latest_price,
            &strategy_name,
            Some(&strategy_id),
            Some(&strategy_name),
            cards,
            Value::Object(factors_obj),
            now,
        );
        // 13. save signal (non-resume)
        let mut signal_id: Option<String> = resume.and_then(|r| {
            if r.signal_id.is_empty() {
                None
            } else {
                Some(r.signal_id.clone())
            }
        });
        if !is_resume {
            if self.is_live() {
                self.start_native_balance_prefetch(token_address);
                self.prefetch_live_nonce();
            }
            let mut meta = Map::new();
            meta.insert("price".into(), serde_json::json!(latest_price));
            meta.insert(
                "strategyId".into(),
                match strategy_js.prop("id") {
                    JsVal::String(s) => Value::String(s),
                    _ => Value::Null,
                },
            );
            meta.insert("strategyName".into(), Value::String(strategy_name.clone()));
            let sg = strategy_js.prop("signalGate");
            if sg.is_plain_object() {
                let mut sgm = Map::new();
                sgm.insert("legId".into(), Value::String(strategy_id.clone()));
                sgm.insert(
                    "triggerNo".into(),
                    Value::from(self.sg_trigger_count(token_address, &strategy_id) + 1),
                );
                let max_triggers = match sg.prop("maxTriggers") {
                    JsVal::Null | JsVal::Undefined => JsVal::Number(1.0),
                    v => v,
                };
                sgm.insert("maxTriggers".into(), jsval_to_json(&max_triggers));
                sgm.insert(
                    "cheatRecheck".into(),
                    Value::Bool(matches!(sg.prop("cheatRecheck"), JsVal::Bool(true))),
                );
                let recheck = sg.prop("recheckCondition");
                sgm.insert(
                    "recheckCondition".into(),
                    if recheck.js_truthy() {
                        jsval_to_json(&recheck)
                    } else {
                        Value::Null
                    },
                );
                let levels = sg.prop("bpPassLevels");
                sgm.insert(
                    "bpPassLevels".into(),
                    if levels.js_truthy() {
                        jsval_to_json(&levels)
                    } else {
                        serde_json::json!(["good", "neutral"])
                    },
                );
                meta.insert("signalGate".into(), Value::Object(sgm));
            }
            if let Some(Value::Object(f)) = &signal.factors {
                for (k, v) in f {
                    meta.insert(k.clone(), v.clone());
                }
            }
            let signal_row = TradeSignal::new_basic(
                self.ports.ids.uuid_v4(),
                &self.experiment_id,
                &token.token,
                signal.symbol.as_str(),
                &signal.chain,
                "BUY",
                "buy",
                serde_json::json!(signal.confidence),
                &signal.reason,
                Value::Object(meta),
                signal.timestamp_ms,
            );
            if self.is_live() {
                let id = self.enqueue_signal_insert(signal_row);
                signal_id = Some(id);
            } else {
                match self.save_virtual_signal(&signal_row) {
                    Ok((id, _row)) => signal_id = Some(id),
                    Err(e) => {
                        let msg = format!(
                            "信号保存失败 | {} {e}",
                            token.symbol.clone().unwrap_or_default()
                        );
                        self.log_error("BuyEval", &msg);
                        return TradeOutcome::fail(format!("信号保存失败: {e}"));
                    }
                }
            }
        }
        // 14. gate chain (only signalGate legs)
        let sg = strategy_js.prop("signalGate");
        let mut t189_sbw_burst = false;
        if sg.is_plain_object() {
            let pt_info = self.classify_point_type_engine_at(factors, token_address);
            let pt_js = match &pt_info {
                Some(info) => info.to_js_val(),
                None => JsVal::Undefined,
            };
            if pt_info.is_some() {
                signal
                    .metadata
                    .insert("pointType".into(), jsval_to_json(&pt_js));
            }
            let lifecycle_meta = self.token_lifecycle_meta(token_address);
            if let Some(lc) = &lifecycle_meta {
                signal.metadata.insert("tokenLifecycle".into(), lc.clone());
            }
            if let (Some(info), Some(sid)) = (&pt_info, signal_id.as_deref()) {
                let meta = jsval_to_json(&info.to_js_val());
                let mut update = Map::new();
                update.insert("pointType".into(), meta);
                if let Some(lc) = &lifecycle_meta {
                    update.insert("tokenLifecycle".into(), lc.clone());
                }
                if self.is_live() {
                    self.queue_signal_metadata_write(sid, Value::Object(update));
                } else {
                    self.update_signal_metadata(sid, &Value::Object(update), None);
                }
            } else if let (Some(sid), Some(lc)) = (signal_id.as_deref(), &lifecycle_meta) {
                let mut update = Map::new();
                update.insert("tokenLifecycle".into(), lc.clone());
                if self.is_live() {
                    self.queue_signal_metadata_write(sid, Value::Object(update));
                } else {
                    self.update_signal_metadata(sid, &Value::Object(update), None);
                }
            }
            if matches!(&pt_info, Some(info) if info.type_id == "normal") {
                if !is_resume {
                    self.sg_record_trigger(token_address, &strategy_id, self.now_ms());
                }
                let exec_status = "blocked";
                let exec_reason = "未归入任何点位类型（丢弃不交易）";
                signal
                    .metadata
                    .insert("execution_status".into(), Value::String(exec_status.into()));
                signal
                    .metadata
                    .insert("execution_reason".into(), Value::String(exec_reason.into()));
                if let Some(sid) = signal_id.as_deref() {
                    let mut patch = Map::new();
                    patch.insert("execution_status".into(), Value::String(exec_status.into()));
                    patch.insert("execution_reason".into(), Value::String(exec_reason.into()));
                    if self.is_live() {
                        self.queue_signal_metadata_write(sid, Value::Object(patch));
                    } else {
                        self.update_signal_metadata(sid, &Value::Object(patch), None);
                    }
                }
                let msg = format!(
                    "🚫 点位类型未捕捉，丢弃不交易 | {}",
                    token
                        .symbol
                        .clone()
                        .unwrap_or_else(|| token.token.chars().take(10).collect())
                );
                self.log_info("BuyEval", &msg);
                return TradeOutcome::fail("未归入任何点位类型（丢弃不交易）");
            }
            let point_type_policy = match &pt_info {
                Some(info) => info.policy.clone(),
                None => JsVal::Null,
            };
            let point_type_info_js = match &pt_info {
                Some(info) => info.to_js_val(),
                None => JsVal::Null,
            };
            if !self.unified_gate_layer {
                self.log_error(&tag, "signalGate 腿需要 unified v2 门层（Gate 0 应已拦截）");
                return TradeOutcome::fail("门层未启用（unified v2 必需）");
            }
            if !is_resume {
                self.sg_record_trigger(token_address, &strategy_id, self.now_ms());
            }
            let gl: GateLayerOutcome = if let Some(gl) = resume.and_then(|r| r.gate_layer.clone())
            {
                gl
            } else {
                let fa_state = self.fa_state_jsval(token_address);
                let ctx = GateLayerContext {
                    anchor_ms: None,
                    fire_price_bnb,
                    strategy_name: Some(strategy_name.clone()),
                    signal_created_at: Some(signal.timestamp_ms),
                    point_type_policy,
                    fire_factors: factors.clone(),
                    point_type_info: point_type_info_js,
                };
                match self.evaluate_gate_layer(
                    token_address,
                    &token,
                    &fa_state,
                    signal_id.as_deref(),
                    &strategy_js,
                    factors,
                    &ctx,
                ) {
                    Ok(gl) => gl,
                    Err(e) => {
                        let msg = format!("门层评估失败: {e}");
                        self.log_error("GateLayer", &msg);
                        return TradeOutcome::fail(msg);
                    }
                }
            };
            t189_sbw_burst = gl.t189_sbw_burst;
            if !gl.pass {
                let primary_gate_fp =
                    matches!(gl.primary.prop("gate"), JsVal::String(ref s) if s == "fp");
                if !is_resume && primary_gate_fp {
                    self.fp_retry_on_reject(
                        token_address,
                        &strategy_js,
                        signal_id.as_deref(),
                        fire_price_bnb,
                        Some(signal.timestamp_ms),
                        &strategy_name,
                    );
                }
                let reason = match gl.reason {
                    JsVal::String(s) => s,
                    JsVal::Undefined | JsVal::Null => "门层拒买".to_string(),
                    v => v.js_to_string(),
                };
                return TradeOutcome::fail(reason);
            }
        }
        // 15-17. legacy preBuy / CD158 cheat / GMGN skipped (Gate 0 fields empty)
        // 18. manual buy lock recheck
        if self.manual_buy_locks.contains(token_address) {
            let msg = format!(
                "🚫 禁止买入拦截（检查窗内上锁，执行前收口） | {}{} {}",
                token
                    .symbol
                    .clone()
                    .unwrap_or_else(|| token.token.chars().take(10).collect()),
                if strategy_name.is_empty() {
                    String::new()
                } else {
                    format!("（策略={strategy_name}）")
                },
                token_address
            );
            self.log_warn("ManualBuyLock", &msg);
            if let Some(sid) = signal_id.as_deref() {
                let patch = serde_json::json!({
                    "message": "预检查通过但禁止买入锁定中（检查窗内上锁）",
                    "reason": "手动买入锁定中（禁止买入）",
                });
                self.update_signal_status(sid, "failed", Some(&patch), None);
            }
            return TradeOutcome::fail("手动买入锁定中（禁止买入）");
        }
        // 20. pass-path metadata write
        if let Some(sid) = signal_id.as_deref() {
            let mut meta = Map::new();
            let token_create_time = if token.created_at != 0.0 && token.created_at.is_finite() {
                Value::from(token.created_at.floor() as i64)
            } else {
                Value::Null
            };
            meta.insert("tokenCreateTime".into(), token_create_time);
            meta.insert("trendFactors".into(), trend.clone());
            meta.insert("narrativeCall".into(), Value::Null);
            meta.insert("narrativeLeaderCheck".into(), Value::Null);
            meta.insert("gmgnCheck".into(), Value::Null);
            meta.insert(
                "preBuyCheckFactors".into(),
                build_pre_buy_check_factor_values_skipped(),
            );
            let mut pbr = Map::new();
            pbr.insert("canBuy".into(), Value::Bool(true));
            pbr.insert("reason".into(), Value::String("跳过购买前检查".into()));
            pbr.insert("failedConditions".into(), Value::Null);
            meta.insert("preBuyCheckResult".into(), Value::Object(pbr));
            self.queue_signal_metadata_write(sid, Value::Object(meta));
        }
        // 21. execute
        let result = match self.process_signal(&signal, signal_id.as_deref()) {
            Ok(r) => r,
            Err(e) => TradeOutcome::fail(e),
        };
        // 22. success branch
        if result.success {
            let exec_price_usd = match result.price_usd {
                Some(p) if p != 0.0 && !p.is_nan() => p,
                _ => latest_price,
            };
            let buy_decision = BuyDecision {
                buy_price: Some(exec_price_usd),
                buy_time: Some(self.now_ms()),
            };
            self.token_pool.mark_as_bought(
                &token.token,
                Some(&chain),
                &buy_decision,
                &*self.ports.clock,
            );
            self.token_pool.record_strategy_execution(
                &token.token,
                Some(&chain),
                &strategy_id,
                None,
                &*self.ports.clock,
            );
            let fa_state2 = self.ports.fa.token_snapshot(&token.token);
            let buy_price_bnb = fire_price_bnb.unwrap_or_else(|| {
                fa_state2
                    .as_ref()
                    .map(|s| s.current_price_bnb)
                    .filter(|v| *v != 0.0 && !v.is_nan())
                    .unwrap_or(0.0)
            });
            let now_fill = self.now_ms();
            let buy_state = crate::r#abstract::lifecycle::make_buy_state(
                Some(buy_price_bnb),
                Some(exec_price_usd),
                Some(now_fill),
                Some(signal.timestamp_ms),
                result.price_bnb,
            );
            self.ports
                .fa
                .set_buy_state(&token.token, &buy_state, now_fill);
            let pt_type = signal
                .metadata
                .get("pointType")
                .and_then(|p| p.get("type"))
                .and_then(|t| t.as_str())
                .map(|s| s.to_string());
            self.ports
                .fa
                .mark_bought_by_point_type(&token.token, pt_type.as_deref());
            let activity_as_of = resume
                .and_then(|r| r.signal_registered_at)
                .filter(|v| v.is_finite())
                .unwrap_or(signal.timestamp_ms);
            self.ports
                .fa
                .mark_entry_activity(&token.token, activity_as_of);
            self.ports.fa.mark_entry_weak_zhuang(
                &token.token,
                pt_type.as_deref() == Some("suspected_weak_zhuang"),
            );
            self.premise_arm_at_fill_for(&token.token, pt_type.as_deref(), now_fill);
            if matches!(strategy_js.prop("buyPhase"), JsVal::String(ref s) if s == "repeat") {
                self.ports.fa.mark_rebought(&token.token);
            }
            if !self.is_live() {
                let graduated = fa_state2.as_ref().map(|s| s.graduated).unwrap_or(false);
                if graduated && !self.graduation_sold_tokens.contains(&token.token) {
                    let funds = fa_state2.as_ref().map(|s| s.last_funds_bnb);
                    let _ = self.emit_graduation_sell(&token.token, funds);
                }
            }
            if let Some(bc) = self.burst_cooldown {
                let _ = bc;
                if t189_sbw_burst {
                    let own = self.own_wallet_addresses();
                    self.ports
                        .fa
                        .arm_burst_cooldown(token_address, self.now_ms(), &own);
                } else {
                    let msg = format!(
                        "⏭️ sbw 未确认 burst → 不 arm 承接冷盘 | {}（买点门链 sbw=none/缺席）",
                        token.symbol.clone().unwrap_or_default()
                    );
                    self.log_info("BurstCooldown", &msg);
                }
                if let Some(sid) = signal_id.as_deref() {
                    let patch = serde_json::json!({"burstCooldownArm": {"armed": t189_sbw_burst}});
                    self.update_signal_metadata(sid, &patch, None);
                }
            }
            let _ = self.write_token_status(&token.token, "bought");
            let amount = self.buy_amount_for_signal(&signal);
            let balance = self.current_balance();
            let price_str = jsnum::to_exponential(exec_price_usd, Some(&JsValue::Number(4.0)))
                .unwrap_or_else(|_| js_number_to_string(exec_price_usd));
            let cards_suffix = if self.cards_enabled {
                let n = match &signal.cards {
                    Some(v) => to_js_number(v),
                    None => 1.0,
                };
                format!("({}卡)", js_number_to_string(n))
            } else {
                String::new()
            };
            let msg = format!(
                "✅ 买入成功{} | {} price={} amount={}{} 余额={}",
                if self.is_live() { "(live)" } else { "" },
                token.symbol.clone().unwrap_or_default(),
                price_str,
                js_number_to_string(amount),
                cards_suffix,
                js_to_fixed(balance, 4)
            );
            self.log_info("BuyEval", &msg);
            return TradeOutcome::ok();
        }
        // 23. failure
        let reason = result
            .reason
            .or(result.message)
            .unwrap_or_else(|| "交易执行失败".to_string());
        TradeOutcome::fail(reason)
    }
}

/// `buildPreBuyCheckFactorValues({canBuy:true, checkReason:'跳过购买前检查'})`.
pub fn build_pre_buy_check_factor_values_skipped() -> Value {
    let mut m = Map::new();
    let mut ins = |k: &str, v: Value| {
        m.insert(k.to_string(), v);
    };
    ins("earlyTraderBlacklistCount", Value::from(0));
    ins("earlyTraderWhitelistCount", Value::from(0));
    ins("earlyTraderUniqueParticipants", Value::from(0));
    ins("earlyTraderBlacklistRatio", Value::from(0));
    ins("earlyTraderCanBuy", Value::Null);
    ins("earlyTradesChecked", Value::from(0));
    ins("earlyTradesCheckTimestamp", Value::Null);
    ins("earlyTradesCheckDuration", Value::Null);
    ins("earlyTradesCheckTime", Value::Null);
    ins("earlyTradesWindow", Value::Null);
    ins("earlyTradesExpectedFirstTime", Value::Null);
    ins("earlyTradesExpectedLastTime", Value::Null);
    ins("earlyTradesDataFirstTime", Value::Null);
    ins("earlyTradesDataLastTime", Value::Null);
    ins("earlyTradesDataCoverage", Value::from(0));
    ins("earlyTradesActualSpan", Value::from(0));
    ins("earlyTradesRateCalcWindow", Value::from(1));
    ins("earlyTradesNoInnerData", Value::from(0));
    ins("earlyTradesVolumePerMin", Value::from(0));
    ins("earlyTradesCountPerMin", Value::from(0));
    ins("earlyTradesWalletsPerMin", Value::from(0));
    ins("earlyTradesHighValuePerMin", Value::from(0));
    ins("earlyTradesTotalCount", Value::from(0));
    ins("earlyTradesVolume", Value::from(0));
    ins("earlyTradesUniqueWallets", Value::from(0));
    ins("earlyTradesHighValueCount", Value::from(0));
    ins("earlyTradesFilteredCount", Value::from(0));
    ins("earlyTradesFinalLiquidity", Value::Null);
    ins("earlyTradesDrawdownFromHighest", Value::Null);
    ins("earlyTradesNetBuyRatio", Value::Null);
    ins("earlyTradesNetBuyCovered", Value::from(0));
    ins("earlyTradesUniformBuyWallets", Value::from(0));
    ins("earlyTradesUniformBuyClusterN", Value::from(0));
    ins("earlyTradesUniformBuyClusterRatio", Value::from(0));
    ins("earlyTradesUniformBuyCovered", Value::from(0));
    ins("earlyTradesPerWallet", Value::from(0));
    ins("earlyTradesMaxWalletTrades", Value::from(0));
    ins("gmgnUserPct", Value::Null);
    ins("earlyTradesSniperHoldingPct", Value::from(0));
    ins("earlyTradesSniperWallets", Value::from(0));
    ins("earlyTradesSniperHolders", Value::from(0));
    ins("earlyTradesSniperCovered", Value::from(0));
    ins("earlyTradesTop1BuySharePct", Value::from(0));
    ins("earlyTradesTop1BuyBnb", Value::from(0));
    ins("earlyTradesBuyBnb", Value::from(0));
    ins("earlyTradesTop1BuyCovered", Value::from(0));
    ins("earlyTradesRouterPct", Value::from(0));
    ins("earlyTradesRouterCovered", Value::from(0));
    ins("earlyTradesRouterLowSideSeen", Value::Null);
    ins("earlyTradesRouterRejectCount", Value::Null);
    ins("walletTop3VolumeRatio", Value::from(0));
    ins("walletTop1VolumeRatio", Value::from(0));
    ins("walletTop3TradeRatio", Value::from(0));
    ins("walletTop1TradeRatio", Value::from(0));
    ins("walletDiversityIndex", Value::from(0));
    ins("oneShotBuyerRatio", Value::from(0));
    ins("maxBlockBuyRatio", Value::from(0));
    ins("maxBlockNumber", Value::Null);
    ins("maxBlockBuyAmount", Value::from(0));
    ins("walletLabelHasFresh", Value::from(0));
    ins("walletLabelProfitableRatio", Value::from(0));
    ins("walletLabelBuySellRatio", Value::from(0));
    ins("walletLabelMatchCount", Value::from(0));
    ins("walletLabelOnlyBuyRatio", Value::from(0));
    ins("creatorIsNotBadDevWallet", Value::Null);
    ins("drawdownFromHighest", Value::Null);
    ins("buyRound", Value::from(1));
    ins("lastPairReturnRate", Value::from(0));
    ins("platform", Value::Null);
    ins("strongTraderNetPositionRatio", Value::from(0));
    ins("strongTraderTotalBuyRatio", Value::from(0));
    ins("strongTraderTotalSellRatio", Value::from(0));
    ins("strongTraderWalletCount", Value::from(0));
    ins("strongTraderTradeCount", Value::from(0));
    ins("strongTraderSellIntensity", Value::from(0));
    ins("narrativeRating", Value::from(9));
    ins("narrativeCorpusLagSec", Value::Null);
    ins("earlyReturn", Value::Null);
    ins("narrativeLeaderHot", Value::from(0));
    ins("narrativeLeaderCount", Value::from(0));
    ins("narrativeLeaderMaxMultiple", Value::from(0));
    ins("gmgnIssuerTokenCount", Value::from(0));
    ins("gmgnBundlerWalletRatio", Value::from(0));
    ins("gmgnRiskCovered", Value::from(0));
    ins("gmgnVisitingCount", Value::from(0));
    ins("tweetAuthorType", Value::from(0));
    ins("dataCollectionRound", Value::from(0));
    ins("strictSameNameTokenCount", Value::from(0));
    ins("strictSameNameSearchCount", Value::from(0));
    ins("strictSameNameFilteredCount", Value::from(0));
    ins("strictSameNameMaxFDV", Value::from(0));
    Value::Object(m)
}

// LAT-8 live nonce prefetch: forwards to the primary trader adapter.
impl AbstractEngine {
    pub fn prefetch_live_nonce(&mut self) {
        if let Some(key) = self.primary_live_platform() {
            if let Some(trader) = self.live_traders.get_mut(&key) {
                trader.prefetch_pending_nonce();
            }
        }
    }
}
