//! Gate 0 Jev v1 runtime fail-fast helper (M3/M2/M5 consumption entrypoints).
//!
//! T2 `module_registry.rs` pure resolution stays byte-for-byte with the JS oracle
//! (`cheatCheck:v1 → D3.81`, `actFrontGate:v1 → AF1`, `buyPointCheck:v1 → BP69`
//! resolve successfully; existing T2 fixtures/tests unchanged). This helper is a
//! *runtime* guard for engines/backtests: when a strategy pack declares
//! `modules.cheatCheck|actFrontGate|buyPointCheck` present with a value other
//! than `"v2"` (Jev generation / unknown), fail fast BEFORE `resolveModules`,
//! without resolving Jev question-set versions or instantiating the v1 chain.
//!
//! Allowed: all three modules absent, all `"v2"`, `factorCheck:"v1"` (pure code
//! FP183), `pointType:"v1"` (PT333).

use super::error::StrategyError;
use super::value::JsVal;

/// Gate 0 unsupported-dependency error code (BacktestEngine §2.7).
pub const BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY: &str = "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY";

/// Runtime fail-fast locator phrase (`AbstractTradingEngine.resolveStrategyPack` /
/// engine start / BacktestEngine §2.7).
pub const JEV_V1_MODULE_EXCLUDED_BY_GATE0: &str = "Jev v1 module excluded by Gate 0";

/// Modules whose Jev-generation (`v1`) keys are excluded by Gate 0.
pub const GATE0_JEV_MODULES: [&str; 3] = ["cheatCheck", "actFrontGate", "buyPointCheck"];

/// One Gate 0 Jev-module violation.
#[derive(Debug, Clone, PartialEq)]
pub struct Gate0JevModuleViolation {
    pub module: String,
    /// Raw module version value as parsed (`JsVal`).
    pub value: JsVal,
    /// `Some(key)` when the value is a string key (`"v1"` etc.).
    pub key: Option<String>,
    /// Exact per-violation message (BacktestEngine §2.7 template).
    pub message: String,
}

/// Collect Gate 0 Jev-module violations in `modules` own-key order.
/// Non-object/array/nullish `modules` yields no violations (shape errors are
/// left to `resolveModules` / `assertModuleKey`).
pub fn collect_gate0_jev_module_violations(modules: &JsVal) -> Vec<Gate0JevModuleViolation> {
    let mut out = Vec::new();
    let entries = match modules {
        JsVal::Object(entries) => entries.as_ref().clone(),
        _ => return out,
    };
    for (name, value) in entries {
        if !GATE0_JEV_MODULES.contains(&name.as_str()) {
            continue;
        }
        if matches!(&value, JsVal::String(s) if s == "v2") {
            continue;
        }
        let key = match &value {
            JsVal::String(s) => Some(s.clone()),
            _ => None,
        };
        let message = format!(
            "策略包 modules.{}={} 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移",
            name,
            value.js_json_stringify()
        );
        out.push(Gate0JevModuleViolation {
            module: name,
            value,
            key,
            message,
        });
    }
    out
}

/// `true` iff `modules` has at least one Gate 0 Jev-module violation.
pub fn has_gate0_jev_module_violation(modules: &JsVal) -> bool {
    !collect_gate0_jev_module_violations(modules).is_empty()
}

/// Full error message text for a non-empty violation list (deterministic order:
/// `Object.entries(modules)` original order; joined with `"\n  - "`).
pub fn gate0_jev_module_error_message(violations: &[Gate0JevModuleViolation]) -> String {
    let body = violations
        .iter()
        .map(|v| v.message.as_str())
        .collect::<Vec<_>>()
        .join("\n  - ");
    format!(
        "[T-Gate0/B1] {}（{} / {}）：\n  - {}",
        BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY,
        JEV_V1_MODULE_EXCLUDED_BY_GATE0,
        "存在未迁移的 Gate 0 停用服务依赖",
        body
    )
}

/// Runtime fail-fast entry for engines / pack resolve / BacktestEngine §2.7.
/// Call BEFORE `resolveModules`; returns `Err(StrategyError)` containing both
/// `BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY` and `Jev v1 module excluded by Gate 0`
/// plus the per-module locator (`modules.<name>=<JSON key>`).
pub fn assert_gate0_jev_modules_allowed(modules: &JsVal) -> Result<(), StrategyError> {
    let violations = collect_gate0_jev_module_violations(modules);
    if violations.is_empty() {
        return Ok(());
    }
    Err(StrategyError::error(gate0_jev_module_error_message(
        &violations,
    )))
}
