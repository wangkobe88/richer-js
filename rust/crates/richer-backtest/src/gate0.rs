//! Gate 0 startup fail-fast for backtest (abstract-engine r2 §3.6 + §3.7
//! S1/S2/S3/S4/S9/S10, synced with backtest-engine §2.7).
//!
//! Latest Lead rulings applied here:
//! - U1: `cheatCheck`/`actFrontGate`/`buyPointCheck` all strictly `"v2"` +
//!   `factorCheck` present => unified v2 valid.
//! - U2: any missing/non-v2 gate key, or gate-less pack that still has
//!   `factorCheck` / `signalGate` buy legs => fail-fast (reuse
//!   `richer_strategy::gate0` helper; predicate is "non-v2", before
//!   `resolveModules`).
//! - U3: no three gate modules, no `factorCheck`, no `signalGate` => pure
//!   condition pack allowed (legacy four-hook gate chain is not implemented).
//! - Seven fail-fast leg fields (buy + sell): preBuyCheckCondition,
//!   repeatBuyCheckCondition, gmgnCheckCondition, cheatCheckCondition,
//!   narrativeCallCondition, narrativeTriggerCondition,
//!   narrativePrefetchCondition.
//! - Experiment-owned explicit `enabled:true` on default-off services
//!   `S={gmgnPreBuy,gmgnWalletStats,accountHealthCheck,gmgnEntryCheck}` and
//!   `onlineProfile` => fail-fast; `observationSignals` is excluded (abstract
//!   r5 Lead B3: in scope, default-off, explicit enabled never fail-fast;
//!   Backtest has zero wiring); base config `preBuyCheck` and `corpusEnrich`
//!   base `true` never trigger.
//! - `preBuyCheckResult.reason` shared rules live in [`crate::prebuy`].

use richer_strategy::strategy::gate0::{
    collect_gate0_jev_module_violations, BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY,
    GATE0_JEV_MODULES,
};
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Value};

pub const GATE0_ERROR_CODE: &str = BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY;
pub const GATE0_AGGREGATE_HEADER: &str = "[T-Gate0/B1] BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY（Jev v1 module excluded by Gate 0 / 存在未迁移的 Gate 0 停用服务依赖）：";

/// Seven fail-fast leg fields in fixed scan order (E3 then E4).
pub const GATE0_LEG_FIELDS: &[(&str, &str)] = &[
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

/// E8 default-off service set (abstract r5: `observationSignals` excluded).
pub const DEFAULT_OFF_SERVICES: &[&str] = &[
    "gmgnPreBuy",
    "gmgnWalletStats",
    "accountHealthCheck",
    "gmgnEntryCheck",
];

#[derive(Debug, Clone, PartialEq, Eq)]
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
    /// JS `JSON.stringify(value)` text (`value.js_json_stringify()`); in
    /// [`Gate0Violation::to_json`] this is serialized as a JSON **string**
    /// (e.g. `"\"v1\""`) matching the JS violation schema, not as a parsed
    /// JSON value. Consumers needing the raw value must parse it.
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
            // Structured violation `value` is the JS `JSON.stringify` text
            // (kept as a string for exact parity with JS violation objects).
            m.insert("value".into(), json!(v));
        }
        m.insert("message".into(), json!(self.message));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct Gate0Error {
    pub code: String,
    pub message: String,
    pub violations: Vec<Gate0Violation>,
}

impl std::fmt::Display for Gate0Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Gate0Error {}

impl Gate0Error {
    pub fn from_violations(violations: Vec<Gate0Violation>) -> Gate0Error {
        let body = violations
            .iter()
            .map(|v| v.message.as_str())
            .collect::<Vec<_>>()
            .join("\n  - ");
        Gate0Error {
            code: GATE0_ERROR_CODE.to_string(),
            message: format!("{}\n  - {}", GATE0_AGGREGATE_HEADER, body),
            violations,
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "code": self.code,
            "message": self.message,
            "violations": self.violations.iter().map(|v| v.to_json()).collect::<Vec<_>>(),
        })
    }
}

/// Parse JSON text into ordered `JsVal` (preserves object key order).
pub fn parse_js_val(text: &str) -> Result<JsVal, String> {
    serde_json::from_str::<JsVal>(text).map_err(|e| format!("JSON 解析失败: {e}"))
}

/// Convert a `JsonValue` (ordered) to `JsVal` for the shared Gate 0 helper.
pub fn json_value_to_js_val(v: &crate::js_json::JsonValue) -> JsVal {
    use crate::js_json::JsonValue;
    match v {
        JsonValue::Null => JsVal::Null,
        JsonValue::Bool(b) => JsVal::Bool(*b),
        JsonValue::Number(n) => JsVal::Number(*n),
        JsonValue::String(s) => JsVal::String(s.clone()),
        JsonValue::Array(items) => JsVal::array(items.iter().map(json_value_to_js_val).collect()),
        JsonValue::Object(entries) => JsVal::object_from(
            entries
                .iter()
                .map(|(k, val)| (k.clone(), json_value_to_js_val(val)))
                .collect(),
        ),
        JsonValue::Raw(text) => parse_js_val(text).unwrap_or(JsVal::Null),
    }
}

/// Pack-level inputs for Gate 0.
#[derive(Debug, Clone, PartialEq)]
pub struct Gate0PackInput {
    /// `definition.modules` (Undefined/absent allowed).
    pub modules: JsVal,
    pub buy_legs: Vec<JsVal>,
    pub sell_legs: Vec<JsVal>,
}

impl Gate0PackInput {
    /// Build from a parsed pack `definition` object.
    pub fn from_definition(definition: Option<&JsVal>) -> Gate0PackInput {
        let Some(def) = definition else {
            return Gate0PackInput {
                modules: JsVal::Undefined,
                buy_legs: Vec::new(),
                sell_legs: Vec::new(),
            };
        };
        let modules = def.prop("modules");
        let legs = |key: &str| -> Vec<JsVal> {
            match def.prop(key) {
                JsVal::Array(items) => items.as_ref().clone(),
                _ => Vec::new(),
            }
        };
        Gate0PackInput {
            modules,
            buy_legs: legs("buyLegs"),
            sell_legs: legs("sellLegs"),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Gate0Input<'a> {
    pub experiment_config: &'a JsVal,
    pub pack: Option<&'a Gate0PackInput>,
    /// Resolved platforms (e.g. case member union); defaults to resolvePlatforms(platform).
    pub platforms: Option<&'a [String]>,
    pub has_gang_token_meta: bool,
}

impl<'a> Gate0Input<'a> {
    pub fn new(experiment_config: &'a JsVal, pack: Option<&'a Gate0PackInput>) -> Self {
        Gate0Input {
            experiment_config,
            pack,
            platforms: None,
            has_gang_token_meta: false,
        }
    }
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn is_exact_true(v: &JsVal) -> bool {
    matches!(v, JsVal::Bool(true))
}

fn is_exact_string(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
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

/// Scan experiment config only (E5/E6/E7/E8 + M2-only backtest.knownFactorShortCircuit).
/// Order: E5 (preBuyCheck own key / knownFactorShortCircuit / backtest.knownFactorShortCircuit),
/// E6 permanentBlockCondition, E7 onlineProfile (root + both ws sections), E8 default-off services.
fn scan_config(config: &JsVal, platform: &str) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let push_config = |out: &mut Vec<Gate0Violation>, path: &str, value: &JsVal, msg: String| {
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
            message: msg,
        });
    };

    // E5: experiment-owned preBuyCheck key / knownFactorShortCircuit + M2 backtest.knownFactorShortCircuit.
    if object_has_own(config, "preBuyCheck") {
        if let Some(v) = object_get(config, "preBuyCheck") {
            if !is_nullish(v) {
                push_config(
                    &mut out,
                    "config.preBuyCheck",
                    v,
                    format!(
                        "实验配置 config.preBuyCheck 在场（={}）—— legacy preBuy 链不迁移",
                        v.js_json_stringify()
                    ),
                );
            }
            if let Some(k) = object_get(v, "knownFactorShortCircuit") {
                if !is_nullish(k) {
                    push_config(
                        &mut out,
                        "config.preBuyCheck.knownFactorShortCircuit",
                        k,
                        format!(
                            "实验配置 config.preBuyCheck.knownFactorShortCircuit 在场（={}）—— legacy preBuy 链不迁移",
                            k.js_json_stringify()
                        ),
                    );
                }
            }
        }
    }
    if let Some(bt) = object_get(config, "backtest") {
        if let Some(k) = object_get(bt, "knownFactorShortCircuit") {
            if !is_nullish(k) {
                push_config(
                    &mut out,
                    "config.backtest.knownFactorShortCircuit",
                    k,
                    format!(
                        "实验配置 config.backtest.knownFactorShortCircuit 在场（={}）—— legacy preBuy 链不迁移",
                        k.js_json_stringify()
                    ),
                );
            }
        }
    }
    // E6: permanentBlockCondition (experiment override only).
    if let Some(sc) = object_get(config, "strategiesConfig") {
        if let Some(pb) = object_get(sc, "permanentBlockCondition") {
            if !is_nullish(pb) {
                let text = pb.js_to_string();
                if !richer_strategy::numeric::js_trim(&text).is_empty() {
                    push_config(
                        &mut out,
                        "config.strategiesConfig.permanentBlockCondition",
                        pb,
                        format!(
                            "实验配置 config.strategiesConfig.permanentBlockCondition 在场（={}）—— legacy 永久阻断链不迁移",
                            pb.js_json_stringify()
                        ),
                    );
                }
            }
        }
    }
    // E7: onlineProfile explicit enabled:true (experiment own keys only, root + both ws sections).
    let check_online = |out: &mut Vec<Gate0Violation>, path: &str, svc: &JsVal| {
        if object_get(svc, "enabled").map(is_exact_true).unwrap_or(false) {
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
    if let Some(op) = object_get(config, "onlineProfile") {
        check_online(&mut out, "config.onlineProfile", op);
    }
    for section in ["fourmemeWs", "flapWs"] {
        if let Some(ws) = object_get(config, section) {
            if let Some(op) = object_get(ws, "onlineProfile") {
                check_online(&mut out, &format!("config.{section}.onlineProfile"), op);
            }
        }
    }
    // E8: default-off services explicit enabled:true in experiment-owned keys
    // (ws sections per platform: both => both, single => corresponding; plus root).
    let check_services = |out: &mut Vec<Gate0Violation>, prefix: &str, container: &JsVal| {
        for svc in DEFAULT_OFF_SERVICES {
            if let Some(entry) = object_get(container, svc) {
                if object_get(entry, "enabled").map(is_exact_true).unwrap_or(false) {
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
    for section in config_sections_for_platform(platform) {
        if let Some(ws) = object_get(config, section) {
            check_services(&mut out, &format!("config.{section}"), ws);
        }
    }
    check_services(&mut out, "config", config);
    out
}

fn scan_gang(config: &JsVal, platforms: Option<&[String]>, has_gang_token_meta: bool) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    let manifest_platform = object_get(config, "platform");
    let platform_is_gang = manifest_platform.map(|v| is_exact_string(v, "gang")).unwrap_or(false);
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
    let platforms_has_gang = platforms
        .map(|ps| ps.iter().any(|p| p == "gang"))
        .unwrap_or(false);
    if platforms_has_gang && !platform_is_gang {
        push("resolved platforms");
    }
    if has_gang_token_meta {
        push("token meta");
    }
    out
}

fn scan_modules(pack: &Gate0PackInput) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    // E2: M3 helper (non-v2 present modules, object key order, no short-circuit).
    for v in collect_gate0_jev_module_violations(&pack.modules) {
        out.push(Gate0Violation {
            kind: Gate0ViolationKind::JevModule,
            field: None,
            path: None,
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            module: Some(v.module.clone()),
            key: v.key.clone(),
            value: Some(v.value.js_json_stringify()),
            message: v.message,
        });
    }
    // E2b unified-v2 completeness (new Lead ruling U1/U2/U3).
    let has_any_gate_key = GATE0_JEV_MODULES
        .iter()
        .any(|m| object_has_own(&pack.modules, m));
    let has_factor_check = object_has_own(&pack.modules, "factorCheck");
    let has_signal_gate_leg = pack.buy_legs.iter().any(|leg| match object_get(leg, "signalGate") {
        Some(v) => !is_nullish(v),
        None => false,
    });
    for m in GATE0_JEV_MODULES {
        let own = object_get(&pack.modules, m);
        let missing = own.is_none();
        let non_v2_present = own
            .map(|v| !is_exact_string(v, "v2"))
            .unwrap_or(false);
        if has_any_gate_key || (!has_any_gate_key && (has_factor_check || has_signal_gate_leg)) {
            if missing {
                out.push(Gate0Violation {
                    kind: Gate0ViolationKind::UnifiedModule,
                    field: None,
                    path: None,
                    leg_kind: None,
                    leg_index: None,
                    leg_id: None,
                    module: Some((*m).to_string()),
                    key: None,
                    value: None,
                    message: format!(
                        "策略包 modules.{m} 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）"
                    ),
                });
            } else if non_v2_present {
                // Non-v2 present already reported by E2 helper; no duplicate missing entry.
            }
        }
    }
    if has_any_gate_key || (!has_any_gate_key && (has_factor_check || has_signal_gate_leg)) {
        if !has_factor_check {
            out.push(Gate0Violation {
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
            });
        }
    }
    if !has_any_gate_key && has_signal_gate_leg {
        out.push(Gate0Violation {
            kind: Gate0ViolationKind::UnifiedModule,
            field: None,
            path: None,
            leg_kind: None,
            leg_index: None,
            leg_id: None,
            module: None,
            key: None,
            value: None,
            message: "策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）".to_string(),
        });
    }
    out
}

fn scan_legs(pack: &Gate0PackInput) -> Vec<Gate0Violation> {
    let mut out = Vec::new();
    for (leg_kind, legs) in [("buy", &pack.buy_legs), ("sell", &pack.sell_legs)] {
        for (idx, leg) in legs.iter().enumerate() {
            let leg_id = leg_id_string(leg);
            for (field, template) in GATE0_LEG_FIELDS {
                let Some(value) = object_get(leg, field) else {
                    continue;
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
                    field: Some((*field).to_string()),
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

fn platform_of(config: &JsVal) -> String {
    object_get(config, "platform")
        .and_then(|v| match v {
            JsVal::String(s) => Some(s.clone()),
            _ => None,
        })
        .unwrap_or_else(|| "fourmeme".to_string())
}

fn collect_config_violations(input: &Gate0Input) -> Vec<Gate0Violation> {
    let platform = platform_of(input.experiment_config);
    let mut violations: Vec<Gate0Violation> = Vec::new();
    violations.extend(scan_gang(
        input.experiment_config,
        input.platforms,
        input.has_gang_token_meta,
    ));
    violations.extend(scan_config(input.experiment_config, &platform));
    violations
}

fn to_gate0_result(violations: Vec<Gate0Violation>) -> Result<(), Gate0Error> {
    if violations.is_empty() {
        Ok(())
    } else {
        Err(Gate0Error::from_violations(violations))
    }
}

/// Phase 1 (fixed order ①): experiment config E1 gang -> E5 -> E6 -> E7 -> E8.
pub fn check_gate0_config(input: &Gate0Input) -> Result<(), Gate0Error> {
    to_gate0_result(collect_config_violations(input))
}

/// Phase 2 (fixed order ③④): pack `modules` E2 helper (M3, own-key order) ->
/// E2b unified-v2 completeness (U1/U2/U3). Must run BEFORE `resolveModules`.
pub fn check_gate0_modules(input: &Gate0Input) -> Result<(), Gate0Error> {
    let mut violations = Vec::new();
    if let Some(pack) = input.pack {
        violations.extend(scan_modules(pack));
    }
    to_gate0_result(violations)
}

/// Phase 3 (fixed order ⑦): E3/E4 buyLegs/sellLegs seven legacy fields. Must
/// run AFTER `resolveModules`/standard pack validation.
pub fn check_gate0_legs(input: &Gate0Input) -> Result<(), Gate0Error> {
    let mut violations = Vec::new();
    if let Some(pack) = input.pack {
        violations.extend(scan_legs(pack));
    }
    to_gate0_result(violations)
}

/// Evaluate all Gate 0 checks. Aggregates all violations in fixed order (r4):
/// config E1 (gang) -> E5 -> E6 -> E7 -> E8 -> modules (E2 helper -> E2b)
/// -> buyLegs -> sellLegs.
///
/// Engine startup calls the phase functions separately so E3/E4 run only after
/// `resolveModules`/standard validation (M5 §3.6.2).
pub fn check_gate0(input: &Gate0Input) -> Result<(), Gate0Error> {
    let mut violations = collect_config_violations(input);
    if let Some(pack) = input.pack {
        violations.extend(scan_modules(pack));
        violations.extend(scan_legs(pack));
    }
    to_gate0_result(violations)
}

/// Convenience entry: parse config JSON text + optional pack definition JSON
/// text, then run [`check_gate0`].
pub fn check_gate0_jsons(
    experiment_config_json: &str,
    pack_definition_json: Option<&str>,
    platforms: Option<&[String]>,
    has_gang_token_meta: bool,
) -> Result<(), Gate0Error> {
    let empty_cfg = JsVal::object();
    let cfg = parse_js_val(experiment_config_json);
    let cfg_ref = match &cfg {
        Ok(v) => v,
        Err(e) => {
            return Err(Gate0Error::from_violations(vec![Gate0Violation {
                kind: Gate0ViolationKind::Config,
                field: None,
                path: Some("config".to_string()),
                leg_kind: None,
                leg_index: None,
                leg_id: None,
                module: None,
                key: None,
                value: None,
                message: format!("实验配置 JSON 解析失败: {e}"),
            }]))
        }
    };
    let pack_owned: Option<Gate0PackInput> = match pack_definition_json {
        Some(text) => match parse_js_val(text) {
            Ok(def) => Some(Gate0PackInput::from_definition(Some(&def))),
            Err(e) => {
                return Err(Gate0Error::from_violations(vec![Gate0Violation {
                    kind: Gate0ViolationKind::Config,
                    field: None,
                    path: Some("pack.definition".to_string()),
                    leg_kind: None,
                    leg_index: None,
                    leg_id: None,
                    module: None,
                    key: None,
                    value: None,
                    message: format!("策略包 definition JSON 解析失败: {e}"),
                }]))
            }
        },
        None => None,
    };
    let _ = &empty_cfg;
    let input = Gate0Input {
        experiment_config: cfg_ref,
        pack: pack_owned.as_ref(),
        platforms,
        has_gang_token_meta,
    };
    check_gate0(&input)
}
