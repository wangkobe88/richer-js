//! Unified v2 gate-layer orchestration (`_gateLayerEvaluate`, §5.3).
//!
//! Shared with M2 (frozen path `richer-engine::abstract::gate_orchestrator`).
//!
//! Production adapters (landed after M3 factor-checks owner):
//! - [`FactorChecksGateKernel`] delegates `GateDecisionKernel` to
//!   `richer_analysis::factor_checks::gate_layer::*` + `tpa_gate::build_tpa_factors_snapshot_val`.
//! - [`AnalysisGateServices`] wraps the landed M3 `BuyPointCheckService` /
//!   `CheatCheckService` / optional `TpaGateService`.
//! Tests script the ports for service-side edge cases and also exercise the real
//! kernel + real services (zero DB/network/clock).
//!
//! Locks: service call order/counts, usage pruning (unused gates are never
//! called), TPA laziness, FP arm options, cheat `{}` args, BP plan flags,
//! `deferWriteRow` (live only), five-section + gateLayer metadata payload.

use richer_strategy::strategy::value::JsVal;
use serde_json::Value;

/// Dynamic `GateServices` construction seam. When injected and
/// `ports.gate_services` is `None`, the engine calls [`Self::create`] once
/// after resolving the strategy pack, passing the resolved `modules` object
/// (or `None` when the pack declares no modules). Production uses this to
/// derive `GateModuleFlags` from the real pack instead of build-time defaults.
pub trait GateServicesFactory {
    fn create(
        &self,
        ws_merged: &Value,
        modules: Option<&JsVal>,
        experiment_config: &Value,
    ) -> Result<Box<dyn GateServices>, String>;
}

/// Gate-layer service call surface (M3 `BuyPointCheckService` / `CheatCheckService` / `TpaGateService`).
pub trait GateServices {
    fn prepare_gate_layer(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> JsVal;

    fn evaluate_factor_pre_buy(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String>;

    fn evaluate_act_front(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> JsVal;

    fn gate_buy_point(
        &mut self,
        token_address: &str,
        arg1: &JsVal,
        arg2: &JsVal,
        arg3: &JsVal,
    ) -> Result<JsVal, String>;

    fn tpa_evaluate(&mut self, input: &JsVal) -> Result<JsVal, String>;

    fn evaluate_factor_bp(
        &mut self,
        prep: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String>;

    /// Whether a TPA service instance is wired (JS `_tpaGateService` present).
    /// When false the orchestrator emits `{status:'fail',reason:'tpa_service_absent',lines:null}`
    /// without calling `tpa_evaluate`.
    fn has_tpa_service(&self) -> bool {
        true
    }
    /// Engine-side memory ring pull wiring: BP gate (`_gateLayerPullTicks`).
    fn set_pull_ticks(
        &mut self,
        _pull: Option<Box<dyn richer_analysis::buy_point::service::PullTicks>>,
    ) {
    }
    /// Engine-side memory ring pull wiring: cheat gate (`_cheatRingPull`).
    fn set_cheat_pull_ticks(
        &mut self,
        _pull: Option<Box<dyn richer_analysis::cheat_service::types::PullTicksSource>>,
    ) {
    }
}

/// Side-effect sink for the gate layer's coupled writes/projections (§5.3 step 13).
pub trait GateLayerEffects {
    fn queue_signal_metadata_write(&mut self, signal_id: &str, metadata: &JsVal);
    fn update_signal_status_failed(
        &mut self,
        signal_id: Option<&str>,
        status_update: &JsVal,
    );
    fn set_factor_pre_buy_factors(&mut self, token_address: &str, projection: &JsVal);
}

/// No-op effects sink.
pub struct NoopGateLayerEffects;

impl GateLayerEffects for NoopGateLayerEffects {
    fn queue_signal_metadata_write(&mut self, _signal_id: &str, _metadata: &JsVal) {}
    fn update_signal_status_failed(&mut self, _signal_id: Option<&str>, _update: &JsVal) {}
    fn set_factor_pre_buy_factors(&mut self, _token_address: &str, _projection: &JsVal) {}
}

/// Pure decision kernel port (to be backed by `richer-analysis::factor_checks::gate_layer`).
pub trait GateDecisionKernel {
    fn resolve_activation(&self, policy: &JsVal) -> JsVal;
    fn gate_usage(&self, activation: &JsVal) -> JsVal;
    fn fp_effective_pass(&self, activation: &JsVal, prep: &JsVal, fp: &JsVal) -> bool;
    fn bp_plan(
        &self,
        activation: &JsVal,
        prep: &JsVal,
        fp: &JsVal,
        tpa: &JsVal,
        af: &JsVal,
        cheat: &JsVal,
    ) -> JsVal;
    fn decide(
        &self,
        activation: &JsVal,
        prep: &JsVal,
        fp: &JsVal,
        tpa: &JsVal,
        af: &JsVal,
        cheat: &JsVal,
        bp: &JsVal,
        pass_levels: &JsVal,
    ) -> Result<JsVal, String>;
    fn build_section(
        &self,
        activation: &JsVal,
        prep: &JsVal,
        rows: &JsVal,
        primary: &JsVal,
        pass: bool,
        point_type_info: &JsVal,
    ) -> JsVal;

    /// Optional `buildTpaFactorsSnapshot(tpa)` (only `assessed` yields a value).
    fn tpa_factors_snapshot(&self, _tpa: &JsVal) -> Option<JsVal> {
        None
    }
}

#[derive(Debug, Clone)]
pub struct GateLayerContext {
    pub anchor_ms: Option<f64>,
    pub fire_price_bnb: Option<f64>,
    pub strategy_name: Option<String>,
    pub signal_created_at: Option<f64>,
    pub point_type_policy: JsVal,
    pub fire_factors: JsVal,
    pub point_type_info: JsVal,
}

impl GateLayerContext {
    pub fn new(point_type_policy: JsVal, fire_factors: JsVal) -> Self {
        Self {
            anchor_ms: None,
            fire_price_bnb: None,
            strategy_name: None,
            signal_created_at: None,
            point_type_policy,
            fire_factors,
            point_type_info: JsVal::Null,
        }
    }
}

#[derive(Debug, Clone)]
pub struct GateLayerOutcome {
    pub pass: bool,
    pub reason: JsVal,
    pub primary: JsVal,
    pub t189_sbw_burst: bool,
    pub activation: JsVal,
    pub gate_layer: JsVal,
    pub sections: JsVal,
    /// `dec.statusUpdate` (present only when the decision produced one, e.g. FP
    /// reject / AF reject / BP fail) — caller/effects must write signal failed.
    pub status_update: Option<JsVal>,
    /// `dec.faProjection` (present only when FP was assessed) — FA projection
    /// `{blocked:0|1, reason}`; must reach FA `setFactorPreBuyFactors`.
    pub fa_projection: Option<JsVal>,
    /// five sections + `gateLayer` (+ optional `tpaFactors`) combined metadata
    /// payload, gated by `if (signalId)` (JS): `None` when `signal_id` is None.
    pub meta_update: Option<JsVal>,
}

fn object_pairs(mut entries: Vec<(String, JsVal)>) -> JsVal {
    // preserve insertion order, filter out `Undefined` property values (JS spread of undefined
    // does not occur here because callers only push present keys).
    entries.retain(|(_, v)| !matches!(v, JsVal::Undefined));
    JsVal::Object(std::sync::Arc::new(entries))
}

fn truthy_prop(v: &JsVal, key: &str) -> bool {
    v.is_plain_object() && v.prop(key).js_truthy()
}

fn is_finite_positive(v: Option<f64>) -> Option<f64> {
    match v {
        Some(x) if x.is_finite() && x > 0.0 => Some(x),
        _ => None,
    }
}

/// `_gateLayerEvaluate` orchestration (steps 1–14, §5.3).
#[allow(clippy::too_many_arguments)]
pub fn evaluate_gate_layer(
    services: &mut dyn GateServices,
    kernel: &dyn GateDecisionKernel,
    token_address: &str,
    token: &JsVal,
    fa_state: &JsVal,
    signal_id: Option<&str>,
    strategy: &JsVal,
    ctx: &GateLayerContext,
    experiment_id: &str,
    act_front_gate_enabled: bool,
    is_live: bool,
    effects: Option<&mut dyn GateLayerEffects>,
) -> Result<GateLayerOutcome, String> {
    // 2. activation + usage
    let activation = kernel.resolve_activation(&ctx.point_type_policy);
    let usage = kernel.gate_usage(&activation);

    // 3. anchorMs
    let anchor_ms = is_finite_positive(ctx.anchor_ms);

    // 4. meta
    let platform = if truthy_prop(token, "platform") {
        token.prop("platform")
    } else if truthy_prop(fa_state, "platform") {
        fa_state.prop("platform")
    } else {
        JsVal::Null
    };
    let creator = if truthy_prop(token, "creatorAddress") {
        token.prop("creatorAddress")
    } else if truthy_prop(fa_state, "creatorAddress") {
        fa_state.prop("creatorAddress")
    } else {
        JsVal::Null
    };
    let symbol = if truthy_prop(token, "symbol") {
        token.prop("symbol")
    } else {
        JsVal::Null
    };
    let name = if truthy_prop(token, "name") {
        token.prop("name")
    } else {
        JsVal::Null
    };
    // JS `token.createdAt ? token.createdAt * 1000 : null` (truthiness, not just Number)
    let created_raw = token.prop("createdAt");
    let created_at_ms = if created_raw.js_truthy() {
        JsVal::Number(created_raw.js_to_number() * 1000.0)
    } else {
        JsVal::Null
    };
    let total_supply = match fa_state.prop("totalSupply") {
        JsVal::Null | JsVal::Undefined => JsVal::Null,
        other => other,
    };
    let meta = object_pairs(vec![
        ("address".into(), token.prop("token")),
        ("symbol".into(), symbol),
        ("name".into(), name),
        ("platform".into(), platform),
        ("createdAtMs".into(), created_at_ms),
        ("creatorAddress".into(), creator),
        ("totalSupply".into(), total_supply),
    ]);

    // 5. context
    let context = object_pairs(vec![
        ("experimentId".into(), JsVal::String(experiment_id.to_string())),
        (
            "signalId".into(),
            signal_id
                .map(|s| JsVal::String(s.to_string()))
                .unwrap_or(JsVal::Null),
        ),
        (
            "signalCreatedAt".into(),
            ctx.signal_created_at
                .map(JsVal::Number)
                .unwrap_or(JsVal::Null),
        ),
        (
            "firePriceBnb".into(),
            ctx.fire_price_bnb.map(JsVal::Number).unwrap_or(JsVal::Null),
        ),
        (
            "strategyName".into(),
            ctx.strategy_name
                .clone()
                .map(JsVal::String)
                .unwrap_or(JsVal::Null),
        ),
    ]);

    // 6. prepare once
    // NOTE: `pullTicks` is captured by the `GateServices` implementation at
    // construction (engine memory ring pull); the opts object carries only the
    // per-call dynamic `anchorMs`.
    let mut prep_opts_entries: Vec<(String, JsVal)> = Vec::new();
    if let Some(a) = anchor_ms {
        prep_opts_entries.push(("anchorMs".to_string(), JsVal::Number(a)));
    }
    let prep_opts = object_pairs(prep_opts_entries);
    let prep = services.prepare_gate_layer(token_address, &meta, &context, &prep_opts);
    let prep_ok = matches!(prep.prop("ok"), JsVal::Bool(true));

    // 7. FP (only prepOk && usage.fp)
    let fp = if prep_ok && truthy_prop(&usage, "fp") {
        let fp_mode = match activation.prop("fp") {
            JsVal::String(s) => s,
            _ => String::new(),
        };
        let fp_exempt = activation.prop("fpExempt");
        let fp_active_arms = activation.prop("fpActiveArms");
        let mut opts = Vec::new();
        opts.push(("prebuilt".to_string(), prep.clone()));
        if fp_mode == "cheatOnly" {
            opts.push(("armClass".to_string(), JsVal::String("cheat".to_string())));
        }
        if fp_mode != "skip" && fp_exempt.js_truthy() && array_len(&fp_exempt) > 0 {
            opts.push(("armExempt".to_string(), fp_exempt.clone()));
        }
        let active_arms_nonempty = fp_active_arms.js_truthy() && array_len(&fp_active_arms) > 0;
        if fp_mode == "skip" && active_arms_nonempty {
            opts.push(("armAllow".to_string(), fp_active_arms.clone()));
        }
        if fp_mode != "skip" && active_arms_nonempty {
            opts.push(("armAdd".to_string(), fp_active_arms.clone()));
        }
        opts.push(("pruneInactiveArms".to_string(), JsVal::Bool(true)));
        opts.push(("trendFactors".to_string(), ctx.fire_factors.clone()));
        let opts = object_pairs(opts);
        services.evaluate_factor_pre_buy(token_address, &meta, &context, &opts)?
    } else {
        JsVal::Undefined
    };

    // 8. AF (only prepOk)
    let af = if prep_ok {
        if truthy_prop(&usage, "af") && act_front_gate_enabled {
            let opts = object_pairs(vec![("prebuilt".to_string(), prep.clone())]);
            services.evaluate_act_front(token_address, &meta, &context, &opts)
        } else {
            JsVal::Undefined
        }
    } else {
        JsVal::Undefined
    };

    // 9. cheat (independent of prepOk)
    let cheat = if truthy_prop(&usage, "cheat") {
        let a1 = JsVal::object();
        let a2 = object_pairs(vec![
            ("experimentId".into(), JsVal::String(experiment_id.to_string())),
            (
                "signalId".into(),
                signal_id
                    .map(|s| JsVal::String(s.to_string()))
                    .unwrap_or(JsVal::Null),
            ),
        ]);
        let a3 = JsVal::object();
        match services.gate_buy_point(token_address, &a1, &a2, &a3) {
            Ok(v) => v,
            Err(_) => object_pairs(vec![
                ("status".into(), JsVal::String("fail".into())),
                ("reason".into(), JsVal::String("factor_error".into())),
            ]),
        }
    } else {
        JsVal::Undefined
    };

    // 10. TPA lazy
    let tpa_active = matches!(activation.prop("tpa"), JsVal::String(ref s) if s == "active");
    let tpa = if tpa_active && kernel.fp_effective_pass(&activation, &prep, &fp) {
        if !services.has_tpa_service() {
            object_pairs(vec![
                ("status".into(), JsVal::String("fail".into())),
                ("reason".into(), JsVal::String("tpa_service_absent".into())),
                ("lines".into(), JsVal::Null),
            ])
        } else {
            let input = object_pairs(vec![
                ("tokenAddress".into(), JsVal::String(token_address.to_string())),
                ("faState".into(), fa_state.clone()),
                (
                    "asOfMs".into(),
                    anchor_ms.map(JsVal::Number).unwrap_or(JsVal::Null),
                ),
            ]);
            match services.tpa_evaluate(&input) {
                Ok(v) => v,
                Err(e) => object_pairs(vec![
                    ("status".into(), JsVal::String("fail".into())),
                    ("reason".into(), JsVal::String(e)),
                    ("lines".into(), JsVal::Null),
                ]),
            }
        }
    } else {
        JsVal::Undefined
    };

    // 11. BP plan + call
    let plan = kernel.bp_plan(&activation, &prep, &fp, &tpa, &af, &cheat);
    let bp = if prep_ok && truthy_prop(&usage, "bp") {
        let mut opts = vec![
            ("stuffingOnly".to_string(), plan.prop("stuffingOnly")),
            ("writeRow".to_string(), plan.prop("writeBpRow")),
        ];
        if is_live {
            opts.push(("deferWriteRow".to_string(), JsVal::Bool(true)));
        }
        let opts = object_pairs(opts);
        services.evaluate_factor_bp(&prep, &context, &opts)?
    } else {
        JsVal::Undefined
    };

    // 12. decision
    let sg = strategy.prop("signalGate");
    let pass_levels = if sg.is_plain_object() {
        let lv = sg.prop("bpPassLevels");
        if lv.as_array().map(|a| !a.is_empty()).unwrap_or(false) {
            lv
        } else {
            default_pass_levels()
        }
    } else {
        default_pass_levels()
    };
    let dec = kernel.decide(
        &activation,
        &prep,
        &fp,
        &tpa,
        &af,
        &cheat,
        &bp,
        &pass_levels,
    )?;

    let pass = matches!(dec.prop("pass"), JsVal::Bool(true));
    let primary = dec.prop("primary");
    let sections = dec.prop("sections");
    let factor_check_gates = if sections.is_plain_object() {
        sections.prop("factorCheck").prop("gates")
    } else {
        JsVal::Undefined
    };

    // 13. build gateLayer section + metadata payload
    let gate_layer = kernel.build_section(
        &activation,
        &prep,
        &factor_check_gates,
        &primary,
        pass,
        &ctx.point_type_info,
    );
    let meta_update = if signal_id.is_some() {
        let mut meta_entries: Vec<(String, JsVal)> = Vec::new();
        if let Some(entries) = sections.as_object() {
            for (k, v) in entries {
                meta_entries.push((k.clone(), v.clone()));
            }
        }
        meta_entries.push(("gateLayer".to_string(), gate_layer.clone()));
        if let Some(snap) = kernel.tpa_factors_snapshot(&tpa) {
            meta_entries.push(("tpaFactors".to_string(), snap));
        }
        Some(object_pairs(meta_entries))
    } else {
        None
    };

    let status_update = match dec.prop("statusUpdate") {
        JsVal::Null | JsVal::Undefined => None,
        other if other.js_truthy() => Some(other),
        _ => None,
    };
    let fa_projection = match dec.prop("faProjection") {
        JsVal::Null | JsVal::Undefined => None,
        other if other.js_truthy() => Some(other),
        _ => None,
    };

    // Execute the coupled side effects in JS order: metadata queue → status failed → FA projection.
    if let Some(effects) = effects {
        if let (Some(sid), Some(meta)) = (signal_id, meta_update.as_ref()) {
            effects.queue_signal_metadata_write(sid, meta);
        }
        if let Some(su) = status_update.as_ref() {
            effects.update_signal_status_failed(signal_id, su);
        }
        if let Some(proj) = fa_projection.as_ref() {
            effects.set_factor_pre_buy_factors(token_address, proj);
        }
    }

    let t189 = matches!(dec.prop("t189SbwBurst"), JsVal::Bool(true));
    Ok(GateLayerOutcome {
        pass,
        reason: dec.prop("reason"),
        primary,
        t189_sbw_burst: t189,
        activation,
        gate_layer,
        sections,
        status_update,
        fa_projection,
        meta_update,
    })
}

fn array_len(v: &JsVal) -> usize {
    v.as_array().map(|a| a.len()).unwrap_or(0)
}

fn default_pass_levels() -> JsVal {
    JsVal::array(vec![
        JsVal::String("good".to_string()),
        JsVal::String("neutral".to_string()),
    ])
}

/// Signal-gate trigger exclusion set (`_signalGateExcludedIds`, §4.2).
/// Returns the excluded leg ids (`None` when empty). Iteration order follows
/// `getAllStrategies()` order; sells without `signalGate` are skipped.
pub fn signal_gate_excluded_ids(
    strategies: &[JsVal],
    trigger_counts: &std::collections::HashMap<String, std::collections::HashMap<String, u64>>,
    last_trigger_at: &std::collections::HashMap<String, std::collections::HashMap<String, f64>>,
    token_address: &str,
    now_ms: f64,
) -> Option<Vec<String>> {
    let counts = trigger_counts.get(token_address)?;
    if counts.is_empty() {
        return None;
    }
    let last_at = last_trigger_at.get(token_address);
    let mut out = Vec::new();
    for s in strategies {
        let sg = s.prop("signalGate");
        if !sg.is_plain_object() {
            continue;
        }
        let id = match s.prop("id") {
            JsVal::String(id) => id,
            _ => continue,
        };
        let max_triggers = match sg.prop("maxTriggers") {
            JsVal::Null | JsVal::Undefined => 1.0,
            JsVal::Number(n) => n,
            _ => 1.0,
        };
        let count = counts.get(&id).copied().unwrap_or(0) as f64;
        if count >= max_triggers {
            out.push(id);
            continue;
        }
        let cd_sec = sg.prop("triggerCooldownSec").js_to_number();
        if cd_sec.is_finite()
            && cd_sec > 0.0
            && now_ms.is_finite()
        {
            if let Some(map) = last_at {
                if let Some(last) = map.get(&id) {
                    if now_ms - *last < cd_sec * 1000.0 {
                        out.push(id);
                    }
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


/// `_signalGatePerTickExcludedIds()` (T132): cached; null when no buy leg has
/// signalGate; otherwise ids of all buy legs WITHOUT signalGate.
pub fn signal_gate_per_tick_excluded_ids(strategies: &[JsVal]) -> Option<Vec<String>> {
    let mut has_sg = false;
    let mut ids = Vec::new();
    for s in strategies {
        let action = s.prop("action");
        if !matches!(action, JsVal::String(ref a) if a == "buy") {
            continue;
        }
        if s.prop("signalGate").is_plain_object() {
            has_sg = true;
        } else if let JsVal::String(id) = s.prop("id") {
            ids.push(id);
        }
    }
    if has_sg {
        Some(ids)
    } else {
        None
    }
}

// ───────────────────────────── production adapters (M3 factor-checks owner) ─────────────────────────────

use richer_analysis::buy_point::service::{BuyPointCheckService, FactorPreBuyJudge, PrepareOpts};
use richer_analysis::cheat_service::CheatCheckService;
use richer_analysis::factor_checks::gate_layer as gl;
use richer_analysis::tpa_service::{FaStateView, TpaGateService};

/// Production `GateDecisionKernel` backed by the landed M3 factor-checks
/// gate-layer pure core (`richer_analysis::factor_checks::gate_layer`) and
/// `tpa_gate::build_tpa_factors_snapshot_val`.
pub struct FactorChecksGateKernel;

impl GateDecisionKernel for FactorChecksGateKernel {
    fn resolve_activation(&self, policy: &JsVal) -> JsVal {
        gl::resolve_activation_val(policy)
    }

    fn gate_usage(&self, activation: &JsVal) -> JsVal {
        gl::gate_usage_val(activation)
    }

    fn fp_effective_pass(&self, activation: &JsVal, prep: &JsVal, fp: &JsVal) -> bool {
        let input = JsVal::object_from(vec![
            ("activation".to_string(), activation.clone()),
            ("prep".to_string(), prep.clone()),
            ("fp".to_string(), fp.clone()),
        ]);
        gl::fp_effective_pass_input(&input)
    }

    fn bp_plan(
        &self,
        activation: &JsVal,
        prep: &JsVal,
        fp: &JsVal,
        tpa: &JsVal,
        af: &JsVal,
        cheat: &JsVal,
    ) -> JsVal {
        let input = JsVal::object_from(vec![
            ("activation".to_string(), activation.clone()),
            ("prep".to_string(), prep.clone()),
            ("fp".to_string(), fp.clone()),
            ("tpa".to_string(), tpa.clone()),
            ("af".to_string(), af.clone()),
            ("cheat".to_string(), cheat.clone()),
        ]);
        gl::gate_layer_bp_plan(&input)
    }

    fn decide(
        &self,
        activation: &JsVal,
        prep: &JsVal,
        fp: &JsVal,
        tpa: &JsVal,
        af: &JsVal,
        cheat: &JsVal,
        bp: &JsVal,
        pass_levels: &JsVal,
    ) -> Result<JsVal, String> {
        let input = JsVal::object_from(vec![
            ("activation".to_string(), activation.clone()),
            ("prep".to_string(), prep.clone()),
            ("fp".to_string(), fp.clone()),
            ("tpa".to_string(), tpa.clone()),
            ("af".to_string(), af.clone()),
            ("cheat".to_string(), cheat.clone()),
            ("bp".to_string(), bp.clone()),
            ("passLevels".to_string(), pass_levels.clone()),
        ]);
        gl::decide_gate_layer(&input).map_err(|e| e.message)
    }

    fn build_section(
        &self,
        activation: &JsVal,
        prep: &JsVal,
        rows: &JsVal,
        primary: &JsVal,
        pass: bool,
        point_type_info: &JsVal,
    ) -> JsVal {
        let input = JsVal::object_from(vec![
            ("activation".to_string(), activation.clone()),
            ("prep".to_string(), prep.clone()),
            ("rows".to_string(), rows.clone()),
            ("primary".to_string(), primary.clone()),
            ("pass".to_string(), JsVal::Bool(pass)),
            ("pointTypeInfo".to_string(), point_type_info.clone()),
        ]);
        gl::build_gate_layer_section(&input)
    }

    fn tpa_factors_snapshot(&self, tpa: &JsVal) -> Option<JsVal> {
        let snap = richer_analysis::tpa_gate::build_tpa_factors_snapshot_val(tpa);
        if snap.is_nullish() {
            None
        } else {
            Some(snap)
        }
    }
}

/// FP judge adapter: delegates M3 `BuyPointCheckService` prebuilt judge to the
/// factor-checks owner `evaluate_factor_pre_buy`.
pub struct FactorChecksPreBuyJudge;

impl FactorPreBuyJudge for FactorChecksPreBuyJudge {
    fn judge(&mut self, snapshot: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
        richer_analysis::factor_checks::evaluate_factor_pre_buy(snapshot, opts)
            .map_err(|e| e.message)
    }
}

/// Production `GateServices` wrapping landed M3 `BuyPointCheckService`,
/// `CheatCheckService` and optional `TpaGateService`.
///
/// `pullTicks` is captured by `BuyPointCheckService` at construction
/// (`set_pull_ticks`/ServiceDeps); the per-call opts carry only `anchorMs`
/// (spec §5.3 literal `pullTicks` is bound to the service instance).
pub struct AnalysisGateServices {
    pub buy_point: BuyPointCheckService,
    pub cheat: CheatCheckService,
    pub tpa: Option<TpaGateService>,
}

impl GateServices for AnalysisGateServices {
    fn prepare_gate_layer(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> JsVal {
        let token = JsVal::String(token_address.to_string());
        let prepare_opts = PrepareOpts::from_jsval(opts);
        self.buy_point
            .prepare_gate_layer(&token, meta, context, &prepare_opts)
    }

    fn evaluate_factor_pre_buy(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        let token = JsVal::String(token_address.to_string());
        self.buy_point
            .evaluate_factor_pre_buy(&token, meta, context, opts)
            .map_err(|e| e.message)
    }

    fn evaluate_act_front(
        &mut self,
        token_address: &str,
        meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> JsVal {
        let token = JsVal::String(token_address.to_string());
        self.cheat.evaluate_act_front(&token, meta, context, opts)
    }

    fn gate_buy_point(
        &mut self,
        token_address: &str,
        arg1: &JsVal,
        arg2: &JsVal,
        arg3: &JsVal,
    ) -> Result<JsVal, String> {
        let token = JsVal::String(token_address.to_string());
        Ok(self.cheat.gate_buy_point(&token, arg1, arg2, arg3))
    }

    fn tpa_evaluate(&mut self, input: &JsVal) -> Result<JsVal, String> {
        let tpa = match self.tpa.as_mut() {
            Some(t) => t,
            None => return Err("tpa_service_absent".to_string()),
        };
        let token = input.prop("tokenAddress").js_to_string();
        let fa_state_v = input.prop("faState");
        let fa_view = FaStateView::from_jsval(&fa_state_v);
        let as_of_ms = match input.prop("asOfMs") {
            JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
            _ => None,
        };
        let out: serde_json::Value = tpa.evaluate_memory(&token, &fa_view, as_of_ms);
        Ok(JsVal::from_json_value(&out))
    }

    fn evaluate_factor_bp(
        &mut self,
        prep: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        self.buy_point
            .evaluate_factor_bp(prep, context, opts)
            .map_err(|e| e.message)
    }

    fn has_tpa_service(&self) -> bool {
        self.tpa.is_some()
    }

    fn set_pull_ticks(
        &mut self,
        pull: Option<Box<dyn richer_analysis::buy_point::service::PullTicks>>,
    ) {
        self.buy_point.set_pull_ticks(pull);
    }

    fn set_cheat_pull_ticks(
        &mut self,
        pull: Option<Box<dyn richer_analysis::cheat_service::types::PullTicksSource>>,
    ) {
        self.cheat.deps.pull_ticks = pull;
    }
}
