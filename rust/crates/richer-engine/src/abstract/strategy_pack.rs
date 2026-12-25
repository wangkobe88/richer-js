//! Strategy pack resolution + Gate 0 startup fail-fast
//! (abstract-engine-mechanisms.md §3.2/§3.5/§3.6).
//!
//! Shared ownership with M2 (`richer-engine::abstract::strategy_pack`, frozen path).
//! Gate 0 semantics are aligned byte-for-byte with M2 `richer-backtest/src/gate0.rs`
//! (which is the current de-facto shared reference; see engine slice report for the
//! pending M2→engine single-owner migration): E1 gang → E5 (preBuyCheck +
//! knownFactorShortCircuit, no short-circuit) → E6 → E7 → E8 (section-major service
//! scan, root last) → E2 M3 helper (own-key order) → E2b unified-v2 U1/U2/U3 →
//! E3/E4 per-leg scan (buy legs, sell legs; 7 fields fixed order per leg).
//!
//! `Gate0Error` preserves `code` + structured `violations` (with `to_json()`), and
//! `into_strategy_error()` returns `PackResolveError` carrying both the JS-compatible
//! message and the structured Gate 0 payload (code/violations not discarded).

use richer_core::platforms::{resolve_platforms, resolve_platforms_value};
use richer_strategy::strategy::gate0::collect_gate0_jev_module_violations;
use richer_strategy::strategy::pack::{PackResolveDeps, PackRow, ResolvedStrategyPack};
use richer_strategy::strategy::value::JsVal;
use richer_strategy::strategy::{
    resolve_strategy_pack, resolve_strategy_pack_with_registry, PointTypeEntry, StrategyError,
    BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY, GATE0_JEV_MODULES,
};

use crate::traits::{RepoError, StrategyPackRepo};
use serde_json::{json, Value};

/// Unique Gate 0 error code (reuses M3 constant).
pub const GATE0_ERROR_CODE: &str = BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY;

/// Unique Gate 0 aggregate header (byte-for-byte with M3/M2).
pub const GATE0_AGGREGATE_HEADER: &str = "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：";

/// Seven fail-fast leg fields in fixed per-leg scan order (E3 four → E4 three).
pub const GATE0_LEG_FIELDS: [(&str, &str); 7] = [
    (
        "preBuyCheckCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
    ),
    (
        "repeatBuyCheckCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
    ),
    (
        "gmgnCheckCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
    ),
    (
        "cheatCheckCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移",
    ),
    (
        "narrativeCallCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy 叙事直调/触发/预触发不迁移",
    ),
    (
        "narrativeTriggerCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy 叙事直调/触发/预触发不迁移",
    ),
    (
        "narrativePrefetchCondition",
        "策略腿字段 {field}（{leg_kind}[{idx}] id={id}）={value} —— legacy 叙事直调/触发/预触发不迁移",
    ),
];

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

/// E8 default-off service set (observationSignals excluded per Lead B3).
pub const DEFAULT_OFF_SERVICES: [&str; 4] = [
    "gmgnPreBuy",
    "gmgnWalletStats",
    "accountHealthCheck",
    "gmgnEntryCheck",
];

// ───────────────────────────── violations ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Gate0ViolationKind {
    LegField,
    Config,
    JevModule,
    UnifiedModule,
    ServiceEnabled,
    Gang,
}

impl Gate0ViolationKind {
    pub fn name(&self) -> &'static str {
        match self {
            Gate0ViolationKind::LegField => "leg_field",
            Gate0ViolationKind::Config => "config",
            Gate0ViolationKind::JevModule => "jev_module",
            Gate0ViolationKind::UnifiedModule => "unified_module",
            Gate0ViolationKind::ServiceEnabled => "service_enabled",
            Gate0ViolationKind::Gang => "gang",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gate0Violation {
    pub kind: Gate0ViolationKind,
    pub field: Option<String>,
    pub path: Option<String>,
    pub leg_kind: Option<String>,
    pub leg_index: Option<usize>,
    pub leg_id: Option<String>,
    pub module: Option<String>,
    pub key: Option<String>,
    /// JS `JSON.stringify(value)` text; serialized as JSON string in `to_json()`.
    pub value: Option<String>,
    pub message: String,
}

impl Gate0Violation {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("kind".into(), json!(self.kind.name()));
        if let Some(f) = &self.field {
            m.insert("field".into(), json!(f));
        }
        if let Some(p) = &self.path {
            m.insert("path".into(), json!(p));
        }
        if let Some(lk) = &self.leg_kind {
            m.insert("legKind".into(), json!(lk));
        }
        if let Some(li) = self.leg_index {
            m.insert("legIndex".into(), json!(li));
        }
        if let Some(id) = &self.leg_id {
            m.insert("legId".into(), json!(id));
        }
        if let Some(md) = &self.module {
            m.insert("module".into(), json!(md));
        }
        if let Some(k) = &self.key {
            m.insert("key".into(), json!(k));
        }
        if let Some(v) = &self.value {
            m.insert("value".into(), json!(v));
        }
        m.insert("message".into(), json!(self.message));
        Value::Object(m)
    }
}

fn violation_with(kind: Gate0ViolationKind, message: String) -> Gate0Violation {
    Gate0Violation {
        kind,
        field: None,
        path: None,
        leg_kind: None,
        leg_index: None,
        leg_id: None,
        module: None,
        key: None,
        value: None,
        message,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gate0Error {
    pub code: String,
    pub message: String,
    pub violations: Vec<Gate0Violation>,
}

impl Gate0Error {
    pub fn new(violations: Vec<Gate0Violation>) -> Self {
        let body = violations
            .iter()
            .map(|v| v.message.as_str())
            .collect::<Vec<_>>()
            .join("\n  - ");
        Self {
            code: GATE0_ERROR_CODE.to_string(),
            message: format!("{}\n  - {}", GATE0_AGGREGATE_HEADER, body),
            violations,
        }
    }

    pub fn from_violations(violations: Vec<Gate0Violation>) -> Self {
        Self::new(violations)
    }

    pub fn to_json(&self) -> Value {
        json!({
            "code": self.code,
            "message": self.message,
            "violations": self.violations.iter().map(|v| v.to_json()).collect::<Vec<_>>(),
        })
    }

    pub fn code(&self) -> &str {
        &self.code
    }

    pub fn violations(&self) -> &[Gate0Violation] {
        &self.violations
    }

    /// Converts to the engine pack-resolution error WITHOUT discarding the
    /// Gate 0 code/structured violations (QA B1).
    pub fn into_strategy_error(self) -> PackResolveError {
        PackResolveError::from_gate0(self)
    }
}

impl std::fmt::Display for Gate0Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Gate0Error {}

/// Unified pack resolution error: carries the JS-compatible `StrategyError`
/// message plus (for Gate 0 rejections) the structured `Gate0Error` whose
/// `code` / `violations` remain accessible.
#[derive(Debug, Clone, PartialEq)]
pub struct PackResolveError {
    pub strategy_error: StrategyError,
    pub gate0: Option<Gate0Error>,
}

impl PackResolveError {
    pub fn from_gate0(gate0: Gate0Error) -> Self {
        Self {
            strategy_error: StrategyError::error(gate0.message.clone()),
            gate0: Some(gate0),
        }
    }

    pub fn from_strategy(strategy_error: StrategyError) -> Self {
        Self {
            strategy_error,
            gate0: None,
        }
    }

    /// Alias of [`PackResolveError::from_gate0`] (legacy helper name).
    pub fn gate0(gate0: Gate0Error) -> Self {
        Self::from_gate0(gate0)
    }

    pub fn message(&self) -> &str {
        self.strategy_error.message()
    }

    pub fn code(&self) -> Option<&str> {
        self.gate0.as_ref().map(|g| g.code.as_str())
    }

    pub fn violations(&self) -> Option<&[Gate0Violation]> {
        self.gate0.as_ref().map(|g| g.violations.as_slice())
    }

    pub fn gate0_error(&self) -> Option<&Gate0Error> {
        self.gate0.as_ref()
    }

    pub fn to_json(&self) -> Value {
        match &self.gate0 {
            Some(g) => g.to_json(),
            None => json!({
                "name": self.strategy_error.name(),
                "message": self.strategy_error.message,
            }),
        }
    }
}

impl std::fmt::Display for PackResolveError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.strategy_error.message())
    }
}

impl std::error::Error for PackResolveError {}

/// Aggregate header + `\n  - ` joined items (unique template).
pub fn gate0_error_message(violations: &[Gate0Violation]) -> String {
    Gate0Error::new(violations.to_vec()).message
}

fn prop_jsv(v: &JsVal, key: &str) -> JsVal {
    v.prop(key)
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn object_has_own(v: &JsVal, key: &str) -> bool {
    matches!(v, JsVal::Object(entries) if entries.iter().any(|(k, _)| k == key))
}

fn object_get<'a>(v: &'a JsVal, key: &str) -> Option<&'a JsVal> {
    match v {
        JsVal::Object(entries) => entries.iter().find(|(k, _)| k == key).map(|(_, val)| val),
        _ => None,
    }
}

fn leg_condition_nonempty(v: &JsVal) -> bool {
    if is_nullish(v) {
        return false;
    }
    let s = v.js_to_string();
    !richer_strategy::numeric::js_trim(&s).is_empty()
}

fn leg_id_string(leg: &JsVal) -> String {
    match object_get(leg, "id") {
        Some(v) => v.js_to_string(),
        None => "undefined".to_string(),
    }
}

fn config_sections_for_platform(platform: &str) -> Vec<&'static str> {
    match platform {
        "flap" => vec!["flapWs"],
        "both" => vec!["fourmemeWs", "flapWs"],
        _ => vec!["fourmemeWs"],
    }
}

fn platform_of_config(config: &JsVal) -> String {
    object_get(config, "platform")
        .and_then(|v| match v {
            JsVal::String(s) => Some(s.clone()),
            _ => None,
        })
        .unwrap_or_else(|| "fourmeme".to_string())
}

// ───────────────────────────── E1/E5/E6/E7/E8 (config) ─────────────────────────────

pub struct Gate0ConfigInput<'a> {
    /// `experiment.config`
    pub experiment_config: &'a JsVal,
    /// Resolved `_wsPlatforms()` for E1 gang check (`None` → derive from config.platform).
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

fn resolved_platforms_vec(input: &Gate0ConfigInput<'_>) -> Vec<String> {
    if let Some(p) = &input.resolved_platforms {
        return p.clone();
    }
    let platform = prop_jsv(input.experiment_config, "platform");
    match platform.as_str() {
        Some(s) => resolve_platforms(Some(s))
            .into_iter()
            .map(|x| x.to_string())
            .collect(),
        None => resolve_platforms_value(None)
            .into_iter()
            .map(|x| x.to_string())
            .collect(),
    }
}

/// E1 (`gang` platform sources): config.platform → resolved platforms → token meta.
pub fn collect_e1_violations(input: &Gate0ConfigInput<'_>) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let cfg_platform = prop_jsv(input.experiment_config, "platform");
    let platform_is_gang = matches!(&cfg_platform, JsVal::String(s) if s == "gang");
    let mut push = |source: &str| {
        out.push(Gate0Violation {
            kind: Gate0ViolationKind::Gang,
            field: None,
            path: None,
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            module: None,
            key: Some(source.to_string()),
            value: None,
            message: format!("平台 gang 不迁移（来源={source}）"),
        });
    };
    if platform_is_gang {
        push("config.platform");
    }
    let platforms = resolved_platforms_vec(input);
    let platforms_has_gang = platforms.iter().any(|p| p == "gang");
    if platforms_has_gang && !platform_is_gang {
        push("resolved platforms");
    }
    if input.token_meta_platforms.iter().any(|p| p == "gang") {
        push("token meta");
    }
    out
}

/// E5 (`experiment.config.preBuyCheck` own key) — aggregates BOTH
/// `config.preBuyCheck` and `config.preBuyCheck.knownFactorShortCircuit`
/// without short-circuiting.
pub fn collect_e5_violations(experiment_config: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let push = |out: &mut Vec<Gate0Violation>, path: &str, value: &JsVal| {
        out.push(Gate0Violation {
            kind: Gate0ViolationKind::Config,
            field: None,
            path: Some(path.to_string()),
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            module: None,
            key: None,
            value: Some(value.js_json_stringify()),
            message: format!(
                "实验配置 {} 在场（={}）—— legacy preBuy 链不迁移",
                path,
                value.js_json_stringify()
            ),
        });
    };
    if object_has_own(experiment_config, "preBuyCheck") {
        if let Some(v) = object_get(experiment_config, "preBuyCheck") {
            if !is_nullish(v) {
                push(&mut out, "config.preBuyCheck", v);
            }
            if let Some(k) = object_get(v, "knownFactorShortCircuit") {
                if !is_nullish(k) {
                    push(
                        &mut out,
                        "config.preBuyCheck.knownFactorShortCircuit",
                        k,
                    );
                }
            }
        }
    }
    out
}

/// E6 (`experiment.config.strategiesConfig.permanentBlockCondition`).
pub fn collect_e6_violations(experiment_config: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    if let Some(sc) = object_get(experiment_config, "strategiesConfig") {
        if let Some(pb) = object_get(sc, "permanentBlockCondition") {
            if !is_nullish(pb) {
                let text = pb.js_to_string();
                if !richer_strategy::numeric::js_trim(&text).is_empty() {
                    out.push(Gate0Violation {
                        kind: Gate0ViolationKind::Config,
                        field: None,
                        path: Some("config.strategiesConfig.permanentBlockCondition".to_string()),
                        leg_kind: None,
                        leg_index: None,
                        leg_id: None,
                        module: None,
                        key: None,
                        value: Some(pb.js_json_stringify()),
                        message: format!(
                            "实验配置 config.strategiesConfig.permanentBlockCondition 在场（={}）—— legacy 永久阻断链不迁移",
                            pb.js_json_stringify()
                        ),
                    });
                }
            }
        }
    }
    out
}

/// E7 (`onlineProfile` default-off service, experiment own keys only):
/// root first, then fourmemeWs, flapWs.
pub fn collect_e7_violations(experiment_config: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let check_online = |out: &mut Vec<Gate0Violation>, path: &str, svc: &JsVal| {
        if matches!(object_get(svc, "enabled"), Some(JsVal::Bool(true))) {
            out.push(Gate0Violation {
                kind: Gate0ViolationKind::ServiceEnabled,
                field: None,
                path: Some(format!("{path}.enabled")),
                leg_kind: None,
                leg_index: None,
                leg_id: None,
                module: None,
                key: None,
                value: Some("true".to_string()),
                message: format!(
                    "实验配置 {path}.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移"
                ),
            });
        }
    };
    if let Some(op) = object_get(experiment_config, "onlineProfile") {
        check_online(&mut out, "config.onlineProfile", op);
    }
    for section in ["fourmemeWs", "flapWs"] {
        if let Some(ws) = object_get(experiment_config, section) {
            if let Some(op) = object_get(ws, "onlineProfile") {
                check_online(
                    &mut out,
                    &format!("config.{section}.onlineProfile"),
                    op,
                );
            }
        }
    }
    out
}

/// E8 (default-off services explicitly enabled on experiment own keys).
/// Order matches M2: platform sections (fourmemeWs/flapWs per `config.platform`,
/// service-order within each section) first, then root `config.<svc>` last.
pub fn collect_e8_violations(input: &Gate0ConfigInput<'_>) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let platform = platform_of_config(input.experiment_config);
    let check_services = |out: &mut Vec<Gate0Violation>, prefix: &str, container: &JsVal| {
        for svc in DEFAULT_OFF_SERVICES {
            if let Some(entry) = object_get(container, svc) {
                if matches!(object_get(entry, "enabled"), Some(JsVal::Bool(true))) {
                    let path = format!("{prefix}.{svc}");
                    out.push(Gate0Violation {
                        kind: Gate0ViolationKind::ServiceEnabled,
                        field: None,
                        path: Some(format!("{path}.enabled")),
                        leg_kind: None,
                        leg_index: None,
                        leg_id: None,
                        module: None,
                        key: None,
                        value: Some("true".to_string()),
                        message: format!(
                            "实验配置 {path}.enabled=true（{svc} 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移"
                        ),
                    });
                }
            }
        }
    };
    for section in config_sections_for_platform(&platform) {
        if let Some(ws) = object_get(input.experiment_config, section) {
            check_services(&mut out, &format!("config.{section}"), ws);
        }
    }
    check_services(&mut out, "config", input.experiment_config);
    out
}

/// All experiment-config Gate 0 checks in fixed order E1→E5→E6→E7→E8.
pub fn collect_config_gate0_violations(input: &Gate0ConfigInput<'_>) -> Vec<Gate0Violation> {
    let mut out = collect_e1_violations(input);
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

/// `def.buyLegs.some(l => l && l.signalGate != null)`.
pub fn has_signal_gate_leg(buy_legs: &JsVal) -> bool {
    match buy_legs.as_array() {
        Some(items) => items.iter().any(|leg| {
            leg.js_truthy()
                && matches!(object_get(leg, "signalGate"), Some(v) if !is_nullish(v))
        }),
        None => false,
    }
}

/// M3 helper violations (own-key order, exact M3 messages).
pub fn collect_e2_violations(modules: &JsVal) -> Vec<Gate0Violation> {
    collect_gate0_jev_module_violations(modules)
        .into_iter()
        .map(|v| Gate0Violation {
            kind: Gate0ViolationKind::JevModule,
            field: None,
            path: None,
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            module: Some(v.module),
            key: v.key,
            value: Some(v.value.js_json_stringify()),
            message: v.message,
        })
        .collect()
}

fn unified_missing_module(module: &str) -> Gate0Violation {
    Gate0Violation {
        kind: Gate0ViolationKind::UnifiedModule,
        field: None,
        path: None,
        leg_kind: None,
        leg_index: None,
        leg_id: None,
        module: Some(module.to_string()),
        key: None,
        value: None,
        message: format!(
            "策略包 modules.{} 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            module
        ),
    }
}

fn unified_factor_check_missing() -> Gate0Violation {
    Gate0Violation {
        kind: Gate0ViolationKind::UnifiedModule,
        field: None,
        path: None,
        leg_kind: None,
        leg_index: None,
        leg_id: None,
        module: Some("factorCheck".to_string()),
        key: None,
        value: None,
        message: "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）".to_string(),
    }
}

fn unified_signal_gate_reason() -> Gate0Violation {
    violation_with(
        Gate0ViolationKind::UnifiedModule,
        "策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）"
            .to_string(),
    )
}

/// E2b unified-v2 completeness check (U1/U2/U3), aligned with M2 `scan_modules`.
pub fn collect_e2b_violations(
    modules: &JsVal,
    buy_legs: &JsVal,
) -> (Vec<Gate0Violation>, Option<UnifiedV2Mode>) {
    let has_any_gate_key = GATE0_JEV_MODULES
        .iter()
        .any(|m| object_has_own(modules, m));
    let has_factor_check = object_has_own(modules, "factorCheck");
    let has_sg = has_signal_gate_leg(buy_legs);

    let mut out = Vec::new();
    let needs_gates = has_any_gate_key || (!has_any_gate_key && (has_factor_check || has_sg));
    if needs_gates {
        for m in GATE0_JEV_MODULES {
            let own = object_get(modules, m);
            let missing = own.is_none();
            let non_v2_present = own.map(|v| !matches!(v, JsVal::String(s) if s == "v2")).unwrap_or(false);
            if missing {
                out.push(unified_missing_module(m));
            } else if non_v2_present {
                // Reported by E2 helper first; no duplicate missing entry.
            }
        }
        if !has_factor_check {
            out.push(unified_factor_check_missing());
        }
    }
    if !has_any_gate_key && has_sg {
        out.push(unified_signal_gate_reason());
    }
    if out.is_empty() && has_any_gate_key {
        (Vec::new(), Some(UnifiedV2Mode::Unified))
    } else if out.is_empty() && !has_any_gate_key && !has_factor_check && !has_sg {
        (Vec::new(), Some(UnifiedV2Mode::PureCondition))
    } else if out.is_empty() && !has_any_gate_key {
        // factorCheck present but no gate keys: needs_gates true so missing gates were pushed.
        (out, None)
    } else {
        (out, None)
    }
}

/// Evaluate unified-v2 mode after the M3 helper check. Returns violations
/// (M3 helper first, then E2b items) or the allowed mode.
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
        // Fail-loud if classification produced no violations and no mode.
        None => Err(vec![violation_with(
            Gate0ViolationKind::UnifiedModule,
            "策略包 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）".to_string(),
        )]),
    }
}

// ───────────────────────────── E3/E4 leg fields ─────────────────────────────

/// E3/E4 scan: per leg (buyLegs then sellLegs), fixed 7-field order inside each leg.
pub fn collect_leg_gate0_violations(definition: &JsVal) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let buy_legs = definition.prop("buyLegs");
    let sell_legs = definition.prop("sellLegs");
    for (leg_kind, legs) in [("buy", &buy_legs), ("sell", &sell_legs)] {
        let items = match legs.as_array() {
            Some(a) => a,
            None => continue,
        };
        for (idx, leg) in items.iter().enumerate() {
            let leg_id = leg_id_string(leg);
            for (field, template) in GATE0_LEG_FIELDS {
                let value = match object_get(leg, field) {
                    Some(v) => v,
                    None => continue,
                };
                if !leg_condition_nonempty(value) {
                    continue;
                }
                let value_json = value.js_json_stringify();
                let message = template
                    .replace("{field}", field)
                    .replace("{leg_kind}", leg_kind)
                    .replace("{idx}", &idx.to_string())
                    .replace("{id}", &leg_id)
                    .replace("{value}", &value_json);
                out.push(Gate0Violation {
                    kind: Gate0ViolationKind::LegField,
                    field: Some(field.to_string()),
                    path: None,
                    leg_kind: Some(leg_kind.to_string()),
                    leg_index: Some(idx),
                    leg_id: Some(leg_id.clone()),
                    module: None,
                    key: None,
                    value: Some(value_json),
                    message,
                });
            }
        }
    }
    out
}

// ───────────────────────────── combined Gate 0 ─────────────────────────────

/// Full Gate 0 check in fixed order:
/// config (E1→E5→E6→E7→E8) → modules (M3 helper → E2b) → legs (per-leg 7 fields).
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
/// Fail-loud: never falls back to a permissive mode on classification failure.
pub fn assert_startup_gate0(
    config_input: &Gate0ConfigInput<'_>,
    definition: Option<&JsVal>,
) -> Result<UnifiedV2Mode, Gate0Error> {
    let violations = collect_startup_gate0_violations(config_input, definition);
    if !violations.is_empty() {
        return Err(Gate0Error::new(violations));
    }
    match definition {
        Some(def) => {
            let modules = def.prop("modules");
            let buy_legs = def.prop("buyLegs");
            classify_unified_v2(&modules, &buy_legs).map_err(Gate0Error::new)
        }
        None => Ok(UnifiedV2Mode::PureCondition),
    }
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
/// Gate 0 errors are returned as `PackResolveError` carrying both the exact
/// message and structured `Gate0Error` (code + violations).
pub fn resolve_strategy_pack_with_gate0(
    cfg: &JsVal,
    experiment_id: &JsVal,
    resolved_at: &str,
    repo: &dyn StrategyPackRepo,
    config_input: &Gate0ConfigInput<'_>,
) -> Result<ResolvedPackWithMode, PackResolveError> {
    resolve_strategy_pack_with_gate0_registry(
        cfg,
        experiment_id,
        resolved_at,
        repo,
        config_input,
        None,
    )
}

/// Injectable-registry form of `resolve_strategy_pack_with_gate0` (test/experiment
/// parameterization seam; `None` = embedded production registry).
pub fn resolve_strategy_pack_with_gate0_registry(
    cfg: &JsVal,
    experiment_id: &JsVal,
    resolved_at: &str,
    repo: &dyn StrategyPackRepo,
    config_input: &Gate0ConfigInput<'_>,
    point_type_registry: Option<&[PointTypeEntry]>,
) -> Result<ResolvedPackWithMode, PackResolveError> {
    // ① experiment config checks first (no DB read / no service construction).
    if let Err(e) = assert_config_gate0(config_input) {
        return Err(PackResolveError::from_gate0(e));
    }

    // ② read strategy pack (only when cfg.strategyId is truthy).
    let strategy_id = cfg.prop("strategyId");
    let mut pack_row: Option<PackRow> = None;
    let mut pack_error: Option<String> = None;
    if strategy_id.js_truthy() {
        let id_str = strategy_id.js_to_string();
        match repo.find_by_id(&id_str) {
            Ok(Some(row)) => {
                let def = row
                    .get("definition")
                    .map(JsVal::from_json_value)
                    .unwrap_or(JsVal::Undefined);
                pack_row = Some(PackRow {
                    id: JsVal::String(
                        row.get("id")
                            .and_then(|v| v.as_str())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| id_str.clone()),
                    ),
                    name: JsVal::from_json_value(row.get("name").unwrap_or(&Value::Null)),
                    version: JsVal::from_json_value(row.get("version").unwrap_or(&Value::Null)),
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
        let mut violations = collect_e2_violations(&modules);
        let (e2b, e2b_mode) = collect_e2b_violations(&modules, &buy_legs);
        violations.extend(e2b);
        if !violations.is_empty() {
            return Err(PackResolveError::from_gate0(Gate0Error::new(violations)));
        }
        mode = match e2b_mode {
            Some(m) => m,
            None => return Err(PackResolveError::from_gate0(Gate0Error::new(
                collect_e2b_violations(&modules, &buy_legs).0,
            ))),
        };
    }

    // ⑤ pure resolve (resolveModules + pointType + sell-leg + debounce checks).
    let mut deps = PackResolveDeps::new(pack_row, resolved_at);
    deps.pack_error = pack_error;
    let pack = match point_type_registry {
        Some(registry) => {
            resolve_strategy_pack_with_registry(cfg, experiment_id, &deps, Some(registry))
        }
        None => resolve_strategy_pack(cfg, experiment_id, &deps),
    }
    .map_err(PackResolveError::from_strategy)?;

    // ⑥ E3/E4 leg field checks (after standard validation).
    if let Some(def) = &definition_opt {
        let leg_violations = collect_leg_gate0_violations(def);
        if !leg_violations.is_empty() {
            return Err(PackResolveError::from_gate0(Gate0Error::new(leg_violations)));
        }
    }

    Ok(ResolvedPackWithMode {
        pack,
        mode,
        definition: definition_opt,
    })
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

/// Backtest engine strategy array assembly (M2 §2.4 / JS BacktestEngine
/// L658-729): `[['buy', buyStrategies], ['sell', sellStrategies]]` mapped
/// through ONE shared object literal (positions ids use filtered-array index).
/// Keys: id,name,description,action,condition,priority,maxExecutions,buyPhase,
/// preBuyCheckCondition,repeatBuyCheckCondition,gmgnCheckCondition,
/// cheatCheckCondition,signalGate,narrativeCallCondition,
/// narrativeTriggerCondition,bypassDebounce,lockTokenAfterSell,
/// cumulativeLossLockPct,sellDebounce,sellPercentage,cards,cooldownSec,
/// sellKind,passGate,groups,cycle,enabled. Not transmitted:
/// pointType/stalledScanAfterSec/factorSellFilter/narrativePrefetchCondition.
pub fn assemble_backtest_strategy_array(strategies_config: &JsVal) -> Vec<JsVal> {
    let mut out = Vec::new();
    for (kind, list_key) in [("buy", "buyStrategies"), ("sell", "sellStrategies")] {
        let list_val = strategies_config.prop(list_key);
        let items = match list_val.as_array() {
            Some(a) => a,
            None => continue,
        };
        for (idx, s) in items.iter().enumerate() {
            let priority = or_default(s.prop("priority"), JsVal::Number(0.0));
            let priority_disp = priority.js_to_string();
            let phase = s.prop("buyPhase");
            let phase_suffix = match phase.as_str() {
                Some("first") if kind == "buy" => "·首买",
                Some("repeat") if kind == "buy" => "·再买",
                _ => "",
            };
            let default_name = format!(
                "{}策略 P{}{}",
                if kind == "buy" { "买入" } else { "卖出" },
                priority_disp,
                phase_suffix
            );
            let id = format!("{}_{}_{}", kind, idx, priority_disp);
            let explicit_name = s.prop("name");
            let name = if explicit_name.js_truthy() {
                explicit_name
            } else {
                JsVal::String(default_name)
            };
            let cumulative = match s.prop("cumulativeLossLockPct") {
                JsVal::Number(_) => s.prop("cumulativeLossLockPct"),
                _ => JsVal::Null,
            };
            let entries = vec![
                ("id".to_string(), JsVal::String(id)),
                ("name".to_string(), name),
                (
                    "description".to_string(),
                    or_default(s.prop("description"), JsVal::String(String::new())),
                ),
                ("action".to_string(), JsVal::String(kind.to_string())),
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
                    "cheatCheckCondition".to_string(),
                    or_default(s.prop("cheatCheckCondition"), JsVal::Null),
                ),
                (
                    "signalGate".to_string(),
                    or_default(s.prop("signalGate"), JsVal::Null),
                ),
                (
                    "narrativeCallCondition".to_string(),
                    or_default(s.prop("narrativeCallCondition"), JsVal::Null),
                ),
                (
                    "narrativeTriggerCondition".to_string(),
                    or_default(s.prop("narrativeTriggerCondition"), JsVal::Null),
                ),
                (
                    "bypassDebounce".to_string(),
                    JsVal::Bool(s.prop("bypassDebounce").js_truthy()),
                ),
                (
                    "lockTokenAfterSell".to_string(),
                    JsVal::Bool(s.prop("lockTokenAfterSell").js_truthy()),
                ),
                ("cumulativeLossLockPct".to_string(), cumulative),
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
    }
    out
}

/// `_cumLossLockPct`: maximum non-null `cumulativeLossLockPct` over sell legs.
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

/// Build strategy config from a resolved pack.
pub fn build_strategy_config(pack: &ResolvedStrategyPack) -> Result<JsVal, StrategyError> {
    pack.build_strategy_config()
}

/// Compute resolved platform list from a JsVal config.
pub fn resolved_platforms_from_config(experiment_config: &JsVal) -> Vec<String> {
    let platform = experiment_config.prop("platform");
    match platform.as_str() {
        Some(s) => resolve_platforms(Some(s))
            .into_iter()
            .map(|x| x.to_string())
            .collect(),
        None => resolve_platforms_value(None)
            .into_iter()
            .map(|x| x.to_string())
            .collect(),
    }
}
