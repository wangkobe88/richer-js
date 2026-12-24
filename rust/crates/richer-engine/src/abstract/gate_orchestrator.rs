//! Unified v2 gate-layer orchestration (`_gateLayerEvaluate`, §5.3).
//!
//! Shared with M2 (frozen path `richer-engine::abstract::gate_orchestrator`).
//!
//! M3 factor-checks gate-layer kernel (`richer-analysis::factor_checks::gate_layer`)
//! is still in flight (uncommitted WIP while this slice landed); the orchestration
//! therefore consumes the pure kernel through the `GateDecisionKernel` port and
//! the four services through `GateServices`. The production adapter delegates
//! `GateDecisionKernel` to `richer_analysis::factor_checks::gate_layer::*` and
//! `GateServices` to the analysis services; tests script both (zero DB/clock).
//!
//! Locks: service call order/counts, usage pruning (unused gates are never
//! called), TPA laziness, FP arm options, cheat `{}` args, BP plan flags,
//! `deferWriteRow` (live only), five-section + gateLayer metadata payload.

use richer_strategy::strategy::value::JsVal;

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
    ) -> JsVal;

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
    ) -> JsVal;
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
    /// five sections + `gateLayer` (+ optional `tpaFactors`) combined metadata
    /// payload for `_queueSignalMetadataWrite`.
    pub meta_update: JsVal,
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
    let created_at_ms = match token.prop("createdAt") {
        JsVal::Number(n) if n.is_finite() => JsVal::Number(n * 1000.0),
        _ => JsVal::Null,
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
        services.evaluate_factor_pre_buy(token_address, &meta, &context, &opts)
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
        services.evaluate_factor_bp(&prep, &context, &opts)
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
    let meta_update = object_pairs(meta_entries);

    let t189 = matches!(dec.prop("t189SbwBurst"), JsVal::Bool(true));
    Ok(GateLayerOutcome {
        pass,
        reason: dec.prop("reason"),
        primary,
        t189_sbw_burst: t189,
        activation,
        gate_layer,
        sections,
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
