//! Strategy pack resolution + Gate 0 startup fail-fast
//! (abstract-engine-mechanisms.md §3.2/§3.5/§3.6).
//!
//! Shared ownership with M2 (`richer-engine::abstract::strategy_pack`, frozen path).
//! Pure parsing is delegated to `richer_strategy::strategy::{pack, gate0,
//! module_registry, point_type, sell_point_type, normalize}`; this module adds:
//! - Gate 0 config checks E1/E5/E6/E7/E8 (experiment own keys only)
//! - unified-v2 completeness E2b (U1/U2/U3) using M3 `gate0` helper first
//! - leg field checks E3/E4 (buy+sell, 7 fields)
//! - fixed aggregation order + exact message header/items
//! - §3.5 strategy leg array assembly (exact key order)
//! - repo-backed orchestration (sync `StrategyPackRepo` fake in tests)
//!
//! Zero DB / network / clock (timestamp injected).

use richer_core::platforms::{resolve_platforms, resolve_platforms_value};
use richer_strategy::strategy::{assert_gate0_jev_modules_allowed, collect_gate0_jev_module_violations};
use richer_strategy::strategy::pack::{
    PackResolveDeps, PackRow, ResolvedStrategyPack,
};
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{
    resolve_strategy_pack, StrategyError, BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY,
    GATE0_JEV_MODULES,
};

use crate::traits::{RepoError, StrategyPackRepo};
use serde_json::Value;

/// Unique Gate 0 aggregate header (byte-for-byte with M3 `gate0.rs`).
pub const GATE0_AGGREGATE_HEADER: &str = "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：";

pub const LEGACY_CONDITION_FIELDS: [&str; 4] = [
    "preBuyCheckCondition",
    "repeatBuyCheckCondition",
    "gmgnCheckCondition",
    "cheatCheckCondition",
];

pub const NARRATIVE_CONDITION_FIELDS: [&str; 3] = [
    "narrativeCallCondition",
    "narrativeTriggerCondition",
    "narrativePrefetchCondition",
];

pub const DEFAULT_OFF_SERVICES: [&str; 4] = [
    "gmgnPreBuy",
    "gmgnWalletStats",
    "accountHealthCheck",
    "gmgnEntryCheck",
];

// ───────────────────────────── violations ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate0ViolationKind {
    JevModule,
    UnifiedModule,
    LegField,
    Config,
    ServiceEnabled,
    Gang,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gate0Violation {
    pub kind: Gate0ViolationKind,
    pub module: Option<String>,
    pub key: Option<String>,
    pub value: Option<JsVal>,
    pub field: Option<String>,
    pub path: Option<String>,
    pub leg_kind: Option<String>,
    pub leg_index: Option<usize>,
    pub leg_id: Option<String>,
    pub message: String,
}

impl Gate0Violation {
    fn simple(kind: Gate0ViolationKind, message: String) -> Self {
        Self {
            kind,
            module: None,
            key: None,
            value: None,
            field: None,
            path: None,
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            message,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gate0Error {
    pub code: &'static str,
    pub violations: Vec<Gate0Violation>,
    pub message: String,
}

impl Gate0Error {
    pub fn new(violations: Vec<Gate0Violation>) -> Self {
        Self {
            code: BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY,
            message: gate0_error_message(&violations),
            violations,
        }
    }
    pub fn into_strategy_error(self) -> StrategyError {
        StrategyError::error(self.message)
    }
}

impl std::fmt::Display for Gate0Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Gate0Error {}

/// Aggregate header + `\n  - ` joined items (unique template, same as M3 helper).
pub fn gate0_error_message(violations: &[Gate0Violation]) -> String {
    let body = violations
        .iter()
        .map(|v| v.message.as_str())
        .collect::<Vec<_>>()
        .join("\n  - ");
    format!("{}\n  - {}", GATE0_AGGREGATE_HEADER, body)
}

fn prop_jsv(v: &JsVal, key: &str) -> JsVal {
    v.prop(key)
}

fn js_string_is_trimmed_nonempty(v: &JsVal) -> bool {
    if v.is_nullish() {
        return false;
    }
    let s = v.js_to_string();
    !s.trim().is_empty()
}

// ───────────────────────────── E1/E5/E6/E7/E8 (config) ─────────────────────────────

pub struct Gate0ConfigInput<'a> {
    /// `experiment.config`
    pub experiment_config: &'a JsVal,
    /// Resolved `_wsPlatforms()`; when `None`, derived via `resolvePlatforms(config.platform)`.
    pub resolved_platforms: Option<Vec<String>>,
    /// Token meta platforms loaded during recovery (any `gang` → E1).
    pub token_meta_platforms: &'a [String],
}

impl<'a> Gate0ConfigInput<'a> {
    pub fn from_config(experiment_config: &'a JsVal) -> Self {
        Self {
            experiment_config,
            resolved_platforms: None,
            token_meta_platforms: &[],
        }
    }
}

fn effective_platforms(input: &Gate0ConfigInput<'_>) -> Vec<String> {
    if let Some(p) = &input.resolved_platforms {
        return p.clone();
    }
    let platform = prop_jsv(input.experiment_config, "platform");
    match platform.as_str() {
        Some(s) => resolve_platforms(Some(s)).into_iter().map(|x| x.to_string()).collect(),
        None => resolve_platforms_value(None).into_iter().map(|x| x.to_string()).collect(),
    }
}

/// E1 (`gang` platform sources).
pub fn collect_e1_violations(input: &Gate0ConfigInput<'_>) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let cfg_platform = prop_jsv(input.experiment_config, "platform");
    let config_gang = matches!(cfg_platform.as_str(), Some("gang"));
    if config_gang {
        out.push(Gate0Violation::simple(
            Gate0ViolationKind::Gang,
            "平台 gang 不迁移（来源=config.platform）".to_string(),
        ));
    }
    if !config_gang {
        let platforms = effective_platforms(input);
        if platforms.iter().any(|p| p == "gang") {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::Gang,
                "平台 gang 不迁移（来源=resolved platforms）".to_string(),
            ));
        }
    }
    if input.token_meta_platforms.iter().any(|p| p == "gang") {
        out.push(Gate0Violation::simple(
            Gate0ViolationKind::Gang,
            "平台 gang 不迁移（来源=token meta）".to_string(),
        ));
    }
    out
}

/// E5 (`experiment.config.preBuyCheck` own key).
pub fn collect_e5_violations(experiment_config: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    if experiment_config.has_own("preBuyCheck") {
        let pre = experiment_config.prop("preBuyCheck");
        if !pre.is_nullish() {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::Config,
                format!(
                    "实验配置 config.preBuyCheck 在场（={}）—— legacy preBuy 链不迁移",
                    pre.js_json_stringify()
                ),
            ));
            return out;
        }
    }
    let pre = experiment_config.prop("preBuyCheck");
    if pre.is_plain_object() {
        let kfs = pre.prop("knownFactorShortCircuit");
        if !kfs.is_nullish() {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::Config,
                format!(
                    "实验配置 config.preBuyCheck.knownFactorShortCircuit 在场（={}）—— legacy preBuy 链不迁移",
                    kfs.js_json_stringify()
                ),
            ));
        }
    }
    out
}

/// E6 (`experiment.config.strategiesConfig.permanentBlockCondition`).
pub fn collect_e6_violations(experiment_config: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let strategies_cfg = prop_jsv(experiment_config, "strategiesConfig");
    if strategies_cfg.is_plain_object() {
        let cond = strategies_cfg.prop("permanentBlockCondition");
        if js_string_is_trimmed_nonempty(&cond) {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::Config,
                format!(
                    "实验配置 config.strategiesConfig.permanentBlockCondition 在场（={}）—— legacy 永久阻断链不迁移",
                    cond.js_json_stringify()
                ),
            ));
        }
    }
    out
}

fn enabled_true_jsval(v: &JsVal) -> bool {
    matches!(v, JsVal::Bool(true))
}

/// E7 (`onlineProfile` default-off service, experiment own keys only).
pub fn collect_e7_violations(experiment_config: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let mut push_if = |path: &str, enabled: bool| {
        if enabled {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::ServiceEnabled,
                format!(
                    "实验配置 {}.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
                    path
                ),
            ));
        }
    };
    let root_op = prop_jsv(experiment_config, "onlineProfile");
    push_if(
        "config.onlineProfile",
        root_op.is_plain_object() && enabled_true_jsval(&root_op.prop("enabled")),
    );
    for section in ["fourmemeWs", "flapWs"] {
        let sec = prop_jsv(experiment_config, section);
        let op = sec.is_plain_object().then(|| sec.prop("onlineProfile"));
        let enabled = match op {
            Some(v) => v.is_plain_object() && enabled_true_jsval(&v.prop("enabled")),
            None => false,
        };
        push_if(&format!("config.{}.onlineProfile", section), enabled);
    }
    out
}

/// E8 (default-off services explicitly enabled on experiment own keys).
/// `observationSignals` is intentionally NOT in this set (Lead B3 exception).
pub fn collect_e8_violations(input: &Gate0ConfigInput<'_>) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let platforms = effective_platforms(input);
    let mut sections: Vec<&str> = Vec::new();
    if platforms.iter().any(|p| p == "fourmeme") {
        sections.push("fourmemeWs");
    }
    if platforms.iter().any(|p| p == "flap") {
        sections.push("flapWs");
    }
    for svc in DEFAULT_OFF_SERVICES {
        let root = prop_jsv(input.experiment_config, svc);
        if root.is_plain_object() && enabled_true_jsval(&root.prop("enabled")) {
            out.push(service_violation(&format!("config.{}", svc), svc));
        }
        for section in &sections {
            let sec = prop_jsv(input.experiment_config, section);
            if !sec.is_plain_object() {
                continue;
            }
            let svc_cfg = sec.prop(svc);
            if svc_cfg.is_plain_object() && enabled_true_jsval(&svc_cfg.prop("enabled")) {
                out.push(service_violation(&format!("config.{}.{}", section, svc), svc));
            }
        }
    }
    out
}

fn service_violation(path: &str, svc: &str) -> Gate0Violation {
    Gate0Violation::simple(
        Gate0ViolationKind::ServiceEnabled,
        format!(
            "实验配置 {}.enabled=true（{} 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移",
            path, svc
        ),
    )
}

/// All experiment-config Gate 0 checks in fixed order E1→E5→E6→E7→E8.
pub fn collect_config_gate0_violations(input: &Gate0ConfigInput<'_>) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    out.extend(collect_e1_violations(input));
    out.extend(collect_e5_violations(input.experiment_config));
    out.extend(collect_e6_violations(input.experiment_config));
    out.extend(collect_e7_violations(input.experiment_config));
    out.extend(collect_e8_violations(input));
    out
}

// ───────────────────────────── E2 helper + E2b unified-v2 ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UnifiedV2Mode {
    /// U1: gates complete (`cheatCheck`/`actFrontGate`/`buyPointCheck` === "v2")
    /// + `factorCheck` present → unified v2 gate layer.
    Unified,
    /// U3: no gate keys, no factorCheck, no signalGate leg → pure condition pack.
    PureCondition,
}

impl UnifiedV2Mode {
    pub fn is_unified(self) -> bool {
        matches!(self, UnifiedV2Mode::Unified)
    }
}

fn modules_object(modules: &JsVal) -> Option<&[(String, JsVal)]> {
    modules.as_object()
}

fn own_key<'a>(entries: &'a [(String, JsVal)], key: &str) -> Option<&'a JsVal> {
    entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

/// `def.buyLegs.some(l => l && l.signalGate != null)`.
pub fn has_signal_gate_leg(buy_legs: &JsVal) -> bool {
    match buy_legs.as_array() {
        Some(items) => items.iter().any(|leg| {
            leg.js_truthy() && leg.is_plain_object() && !leg.prop("signalGate").is_nullish()
        }),
        None => false,
    }
}

/// M3 helper violations converted to Gate 0 violations (own-key order, exact
/// M3 messages). Called before E2b / `resolveModules`.
pub fn collect_e2_violations(modules: &JsVal) -> Vec<Gate0Violation> {
    collect_gate0_jev_module_violations(modules)
        .into_iter()
        .map(|v| Gate0Violation {
            kind: Gate0ViolationKind::JevModule,
            module: Some(v.module),
            key: v.key,
            value: Some(v.value),
            field: None,
            path: None,
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            message: v.message,
        })
        .collect()
}

/// E2b unified-v2 completeness check (U1/U2/U3), after M3 helper passed or
/// aggregated after it. `buy_legs` defaults to empty when definition absent.
pub fn collect_e2b_violations(
    modules: &JsVal,
    buy_legs: &JsVal,
) -> (Vec<Gate0Violation>, Option<UnifiedV2Mode>) {
    let entries = modules_object(modules);
    let has_any_gate_key = match entries {
        Some(list) => GATE0_JEV_MODULES.iter().any(|m| own_key(list, m).is_some()),
        None => false,
    };
    let has_factor_check = matches!(entries, Some(list) if own_key(list, "factorCheck").is_some());
    let has_sg = has_signal_gate_leg(buy_legs);

    let mut out = Vec::new();
    if has_any_gate_key {
        // U1: require complete gate keys + factorCheck.
        for module in GATE0_JEV_MODULES {
            let present = matches!(entries, Some(list) if own_key(list, module).is_some());
            if !present {
                out.push(unified_missing_module(module));
            }
            // Present non-v2 values are reported by the M3 helper (E2), not here.
        }
        if !has_factor_check {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::UnifiedModule,
                "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）".to_string(),
            ));
        }
        if out.is_empty() {
            (Vec::new(), Some(UnifiedV2Mode::Unified))
        } else {
            (out, None)
        }
    } else if has_factor_check || has_sg {
        // U2: fail-fast listing missing gate keys + factorCheck + signalGate reason.
        for module in GATE0_JEV_MODULES {
            out.push(unified_missing_module(module));
        }
        if !has_factor_check {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::UnifiedModule,
                "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）".to_string(),
            ));
        }
        if has_sg {
            out.push(Gate0Violation::simple(
                Gate0ViolationKind::UnifiedModule,
                "策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）"
                    .to_string(),
            ));
        }
        (out, None)
    } else {
        // U3: pure condition pack allowed.
        (Vec::new(), Some(UnifiedV2Mode::PureCondition))
    }
}

fn unified_missing_module(module: &str) -> Gate0Violation {
    Gate0Violation {
        kind: Gate0ViolationKind::UnifiedModule,
        module: Some(module.to_string()),
        key: None,
        value: None,
        field: None,
        path: None,
        leg_kind: None,
        leg_index: None,
        leg_id: None,
        message: format!(
            "策略包 modules.{} 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            module
        ),
    }
}

/// Evaluate unified-v2 mode after the M3 helper check. Returns violations
/// (including M3 helper violations first, then E2b items) or the allowed mode.
pub fn classify_unified_v2(
    modules: &JsVal,
    buy_legs: &JsVal,
) -> Result<UnifiedV2Mode, Vec<Gate0Violation>> {
    let e2 = collect_e2_violations(modules);
    let (e2b, mode) = collect_e2b_violations(modules, buy_legs);
    if !e2.is_empty() || !e2b.is_empty() {
        let mut all = e2;
        all.extend(e2b);
        return Err(all);
    }
    match mode {
        Some(m) => Ok(m),
        // Defensive: unreachable by construction (valid partition). Treat as U2 fail-fast.
        None => Err(vec![Gate0Violation::simple(
            Gate0ViolationKind::UnifiedModule,
            "策略包 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）".to_string(),
        )]),
    }
}

// ───────────────────────────── E3/E4 leg fields ─────────────────────────────

/// Scan legs for a field list in fixed field order.
fn scan_leg_fields(
    legs: &JsVal,
    leg_kind: &str,
    fields: &[&str],
    is_narrative: bool,
) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let items = match legs.as_array() {
        Some(a) => a,
        None => return out,
    };
    for (idx, leg) in items.iter().enumerate() {
        if !leg.js_truthy() || !leg.is_plain_object() {
            continue;
        }
        let leg_id = leg.prop("id");
        let leg_id_str = leg_id.js_to_string();
        for field in fields {
            let value = leg.prop(field);
            if !js_string_is_trimmed_nonempty(&value) {
                continue;
            }
            let tail = if is_narrative {
                "legacy 叙事直调/触发/预触发不迁移"
            } else {
                "legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移"
            };
            out.push(Gate0Violation {
                kind: Gate0ViolationKind::LegField,
                module: None,
                key: None,
                value: Some(value.clone()),
                field: Some((*field).to_string()),
                path: None,
                leg_kind: Some(leg_kind.to_string()),
                leg_index: Some(idx),
                leg_id: Some(leg_id_str.clone()),
                message: format!(
                    "策略腿字段 {}（{}[{}] id={}）={} —— {}",
                    field,
                    leg_kind,
                    idx,
                    leg_id_str,
                    value.js_json_stringify(),
                    tail
                ),
            });
        }
    }
    out
}

/// E3/E4 scan: buyLegs (E3 then E4) → sellLegs (E3 then E4).
pub fn collect_leg_gate0_violations(definition: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let buy_legs = definition.prop("buyLegs");
    let sell_legs = definition.prop("sellLegs");
    out.extend(scan_leg_fields(
        &buy_legs,
        "buy",
        &LEGACY_CONDITION_FIELDS,
        false,
    ));
    out.extend(scan_leg_fields(
        &buy_legs,
        "buy",
        &NARRATIVE_CONDITION_FIELDS,
        true,
    ));
    out.extend(scan_leg_fields(
        &sell_legs,
        "sell",
        &LEGACY_CONDITION_FIELDS,
        false,
    ));
    out.extend(scan_leg_fields(
        &sell_legs,
        "sell",
        &NARRATIVE_CONDITION_FIELDS,
        true,
    ));
    out
}

// ───────────────────────────── combined Gate 0 ─────────────────────────────

/// Full Gate 0 check in fixed order:
/// config (E1→E5→E6→E7→E8) → modules (M3 helper → E2b) → legs (E3→E4).
pub fn collect_startup_gate0_violations(
    config_input: &Gate0ConfigInput<'_>,
    definition: Option<&JsVal>,
) -> Vec<Gate0Violation> {
    let mut out = collect_config_gate0_violations(config_input);
    if let Some(def) = definition {
        let modules = def.prop("modules");
        let buy_legs = def.prop("buyLegs");
        out.extend(collect_e2_violations(&modules));
        let (e2b, _) = collect_e2b_violations(&modules, &buy_legs);
        out.extend(e2b);
        out.extend(collect_leg_gate0_violations(def));
    }
    out
}

/// Assert Gate 0 for already-loaded experiment config + pack definition.
pub fn assert_startup_gate0(
    config_input: &Gate0ConfigInput<'_>,
    definition: Option<&JsVal>,
) -> Result<UnifiedV2Mode, Gate0Error> {
    let violations = collect_startup_gate0_violations(config_input, definition);
    if !violations.is_empty() {
        return Err(Gate0Error::new(violations));
    }
    let mode = match definition {
        Some(def) => {
            let modules = def.prop("modules");
            let buy_legs = def.prop("buyLegs");
            classify_unified_v2(&modules, &buy_legs).unwrap_or(UnifiedV2Mode::PureCondition)
        }
        None => UnifiedV2Mode::PureCondition,
    };
    Ok(mode)
}

/// Convenience: assert config-only checks (before strategy pack read).
pub fn assert_config_gate0(input: &Gate0ConfigInput<'_>) -> Result<(), Gate0Error> {
    let violations = collect_config_gate0_violations(input);
    if violations.is_empty() {
        Ok(())
    } else {
        Err(Gate0Error::new(violations))
    }
}

// ───────────────────────────── repo-backed resolution ─────────────────────────────

#[derive(Debug, Clone)]
pub struct ResolvedPackWithMode {
    pub pack: ResolvedStrategyPack,
    pub mode: UnifiedV2Mode,
    pub definition: Option<JsVal>,
}

/// Full startup pack resolution honoring the fixed Gate 0 order:
/// ① config E1/E5/E6/E7/E8 → ② read pack → ③ M3 helper → ④ E2b →
/// ⑤ pure resolve (resolveModules/pointType/sell-leg/debounce/...) → ⑥ E3/E4 → ⑦ pack.
///
/// Gate 0 errors are returned as `StrategyError` with the aggregate message so
/// callers (`main.js` / `run-engine.js` equivalent) can fail-fast with code
/// `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY`.
pub fn resolve_strategy_pack_with_gate0(
    cfg: &JsVal,
    experiment_id: &JsVal,
    resolved_at: &str,
    repo: &dyn StrategyPackRepo,
    config_input: &Gate0ConfigInput<'_>,
) -> Result<ResolvedPackWithMode, StrategyError> {
    // ① experiment config checks first (no DB read / no service construction).
    if let Err(e) = assert_config_gate0(config_input) {
        return Err(e.into_strategy_error());
    }

    // ② read strategy pack (only when cfg.strategyId is truthy — otherwise let
    // the pure resolver produce its exact no-strategy / legacy-legs error).
    let strategy_id = cfg.prop("strategyId");
    let mut pack_row: Option<PackRow> = None;
    let mut pack_error: Option<String> = None;
    if strategy_id.js_truthy() {
        let id_str = strategy_id.js_to_string();
        match repo.find_by_id(&id_str) {
            Ok(Some(row)) => {
                let def = row
                    .get("definition")
                    .map(|d| JsVal::from_json_value(d))
                    .unwrap_or(JsVal::Undefined);
                pack_row = Some(PackRow {
                    id: JsVal::String(
                        row.get("id")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| id_str.clone()),
                    ),
                    name: JsVal::from_json_value(
                        row.get("name").unwrap_or(&Value::Null),
                    ),
                    version: JsVal::from_json_value(
                        row.get("version").unwrap_or(&Value::Null),
                    ),
                    definition: def,
                });
            }
            Ok(None) => pack_error = Some("未找到".to_string()),
            Err(RepoError::NotFound) => pack_error = Some("未找到".to_string()),
            Err(RepoError::Db(msg)) => pack_error = Some(msg),
        }
    }

    let definition_opt = pack_row.as_ref().map(|r| r.definition.clone());

    // ③ M3 gate0 helper first + ④ E2b unified-v2 check (before resolveModules).
    let mut mode = UnifiedV2Mode::PureCondition;
    if let Some(def) = &definition_opt {
        let modules = def.prop("modules");
        let buy_legs = def.prop("buyLegs");
        // M3 helper exact call first (ensures non-v2 takes priority over E2b).
        if let Err(err) = assert_gate0_jev_modules_allowed(&modules) {
            // Aggregate M3 violations + E2b violations with the same header format.
            let mut violations = collect_e2_violations(&modules);
            let (e2b, _) = collect_e2b_violations(&modules, &buy_legs);
            violations.extend(e2b);
            let _ = err;
            return Err(Gate0Error::new(violations).into_strategy_error());
        }
        match classify_unified_v2(&modules, &buy_legs) {
            Ok(m) => mode = m,
            Err(violations) => return Err(Gate0Error::new(violations).into_strategy_error()),
        }
    }

    // ⑤ pure resolve (resolveModules + pointType + sell-leg + debounce checks).
    let mut deps = PackResolveDeps::new(pack_row, resolved_at);
    deps.pack_error = pack_error;
    let pack = resolve_strategy_pack_pure(cfg, experiment_id, deps)?;

    // ⑥ E3/E4 leg field checks (after standard validation).
    if let Some(def) = &definition_opt {
        let leg_violations = collect_leg_gate0_violations(def);
        if !leg_violations.is_empty() {
            return Err(Gate0Error::new(leg_violations).into_strategy_error());
        }
    }

    Ok(ResolvedPackWithMode {
        pack,
        mode,
        definition: definition_opt,
    })
}

// Helper wrapper to keep the pure deps construction readable.
fn resolve_strategy_pack_pure(
    cfg: &JsVal,
    experiment_id: &JsVal,
    deps: PackResolveDeps,
) -> Result<ResolvedStrategyPack, StrategyError> {
    resolve_strategy_pack(cfg, experiment_id, &deps)
}

// ───────────────────────────── §3.5 leg array assembly ─────────────────────────────

fn or_default(v: JsVal, default: JsVal) -> JsVal {
    if v.js_truthy() {
        v
    } else {
        default
    }
}

fn as_js_number_value(v: &JsVal) -> JsVal {
    // JS `typeof x === 'number' ? x : null`
    match v {
        JsVal::Number(_) => v.clone(),
        _ => JsVal::Null,
    }
}

/// Assemble the `StrategyEngine.loadStrategies` buy leg array from
/// `strategiesConfig.buyStrategies` (`index` = post-filter array index).
pub fn assemble_buy_legs(strategies_config: &JsVal) -> Vec<JsVal> {
    let buys = strategies_config.prop("buyStrategies");
    let items = match buys.as_array() {
        Some(a) => a,
        None => return Vec::new(),
    };
    let mut out = Vec::with_capacity(items.len());
    for (idx, s) in items.iter().enumerate() {
        let priority = or_default(s.prop("priority"), JsVal::Number(0.0));
        let priority_disp = priority.js_to_string();
        let phase = s.prop("buyPhase");
        let phase_suffix = match phase.as_str() {
            Some("first") => "·首买",
            Some("repeat") => "·再买",
            _ => "",
        };
        let name = format!("买入策略 P{}{}", priority_disp, phase_suffix);
        let id = format!("buy_{}_{}", idx, priority_disp);
        let entries = vec![
            ("id".to_string(), JsVal::String(id)),
            ("name".to_string(), JsVal::String(name)),
            (
                "description".to_string(),
                or_default(s.prop("description"), JsVal::String(String::new())),
            ),
            ("action".to_string(), JsVal::String("buy".to_string())),
            ("condition".to_string(), s.prop("condition")),
            ("priority".to_string(), priority),
            (
                "maxExecutions".to_string(),
                or_default(s.prop("maxExecutions"), JsVal::Null),
            ),
            (
                "buyPhase".to_string(),
                or_default(s.prop("buyPhase"), JsVal::Null),
            ),
            (
                "preBuyCheckCondition".to_string(),
                or_default(s.prop("preBuyCheckCondition"), JsVal::Null),
            ),
            (
                "repeatBuyCheckCondition".to_string(),
                or_default(s.prop("repeatBuyCheckCondition"), JsVal::Null),
            ),
            (
                "gmgnCheckCondition".to_string(),
                or_default(s.prop("gmgnCheckCondition"), JsVal::Null),
            ),
            (
                "narrativeCallCondition".to_string(),
                or_default(s.prop("narrativeCallCondition"), JsVal::Null),
            ),
            (
                "narrativePrefetchCondition".to_string(),
                or_default(s.prop("narrativePrefetchCondition"), JsVal::Null),
            ),
            (
                "narrativeTriggerCondition".to_string(),
                or_default(s.prop("narrativeTriggerCondition"), JsVal::Null),
            ),
            (
                "cheatCheckCondition".to_string(),
                or_default(s.prop("cheatCheckCondition"), JsVal::Null),
            ),
            (
                "signalGate".to_string(),
                or_default(s.prop("signalGate"), JsVal::Null),
            ),
            ("cards".to_string(), s.prop("cards")),
            ("cooldownSec".to_string(), s.prop("cooldownSec")),
            ("groups".to_string(), s.prop("groups")),
            ("cycle".to_string(), s.prop("cycle")),
            ("enabled".to_string(), JsVal::Bool(true)),
        ];
        out.push(JsVal::object_from(entries));
    }
    out
}

/// Assemble the `StrategyEngine.loadStrategies` sell leg array from
/// `strategiesConfig.sellStrategies` (index = full sell-leg index).
pub fn assemble_sell_legs(strategies_config: &JsVal) -> Vec<JsVal> {
    let sells = strategies_config.prop("sellStrategies");
    let items = match sells.as_array() {
        Some(a) => a,
        None => return Vec::new(),
    };
    let mut out = Vec::with_capacity(items.len());
    for (idx, s) in items.iter().enumerate() {
        let priority = or_default(s.prop("priority"), JsVal::Number(0.0));
        let priority_disp = priority.js_to_string();
        let name = format!("卖出策略 P{}", priority_disp);
        let id = format!("sell_{}_{}", idx, priority_disp);
        let entries = vec![
            ("id".to_string(), JsVal::String(id)),
            ("name".to_string(), JsVal::String(name)),
            (
                "description".to_string(),
                or_default(s.prop("description"), JsVal::String(String::new())),
            ),
            ("action".to_string(), JsVal::String("sell".to_string())),
            ("condition".to_string(), s.prop("condition")),
            ("priority".to_string(), priority),
            (
                "maxExecutions".to_string(),
                or_default(s.prop("maxExecutions"), JsVal::Null),
            ),
            (
                "bypassDebounce".to_string(),
                JsVal::Bool(s.prop("bypassDebounce").js_truthy()),
            ),
            (
                "lockTokenAfterSell".to_string(),
                JsVal::Bool(s.prop("lockTokenAfterSell").js_truthy()),
            ),
            (
                "cumulativeLossLockPct".to_string(),
                as_js_number_value(&s.prop("cumulativeLossLockPct")),
            ),
            ("sellDebounce".to_string(), s.prop("sellDebounce")),
            ("sellPercentage".to_string(), s.prop("sellPercentage")),
            ("cards".to_string(), s.prop("cards")),
            ("cooldownSec".to_string(), s.prop("cooldownSec")),
            (
                "sellKind".to_string(),
                or_default(s.prop("sellKind"), JsVal::Null),
            ),
            (
                "passGate".to_string(),
                or_default(s.prop("passGate"), JsVal::Null),
            ),
            ("groups".to_string(), s.prop("groups")),
            ("cycle".to_string(), s.prop("cycle")),
            ("enabled".to_string(), JsVal::Bool(true)),
        ];
        out.push(JsVal::object_from(entries));
    }
    out
}

/// `_cumLossLockPct`: maximum non-null `cumulativeLossLockPct` over sell legs
/// (JS `Math.max(...)` of numbers; null when none).
pub fn cumulative_loss_lock_pct(strategies_config: &JsVal) -> Option<f64> {
    let sells = strategies_config.prop("sellStrategies");
    let items = match sells.as_array() {
        Some(a) => a,
        None => return None,
    };
    let mut best: Option<f64> = None;
    for s in items.iter() {
        let v = s.prop("cumulativeLossLockPct");
        if let JsVal::Number(n) = v {
            // JS Math.max semantics: NaN propagates.
            best = match best {
                None => Some(n),
                Some(prev) => {
                    if prev.is_nan() || n.is_nan() {
                        Some(f64::NAN)
                    } else if n > prev {
                        Some(n)
                    } else {
                        Some(prev)
                    }
                }
            };
        }
    }
    best
}

/// Build strategy config from a resolved pack (filter disabled point-type legs
/// for buys; sell legs unfiltered) — `_buildStrategyConfig()`.
pub fn build_strategy_config(pack: &ResolvedStrategyPack) -> Result<JsVal, StrategyError> {
    pack.build_strategy_config()
}

/// Helper for tests/callers: compute resolved platform list from a JsVal config.
pub fn resolved_platforms_from_config(experiment_config: &JsVal) -> Vec<String> {
    let platform = experiment_config.prop("platform");
    match platform.as_str() {
        Some(s) => resolve_platforms(Some(s)).into_iter().map(|x| x.to_string()).collect(),
        None => resolve_platforms_value(None).into_iter().map(|x| x.to_string()).collect(),
    }
}
