//! Backtest full-coverage matrix validator and differential gate
//! (backtest-engine.md §6.3 / §11.3, B7).
//!
//! Universe = `docs/rust-migration/pointtype-arm-matrix.json` (29 pointTypes /
//! 7 sellPointTypes / 119 gateArms / 490 factorKeys), cross-checked against the
//! embedded PT333/SPT8/FP183 registry snapshots. All functions are pure: they
//! accept parsed JSON values and fixture index entries.

use std::collections::{BTreeMap, BTreeSet};

use richer_strategy::strategy::normalize::{normalize_signal_gate, SignalGate};
use richer_strategy::strategy::point_type::parse_point_types_registry;
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Value};

use crate::gate0::Gate0PackInput;

pub const EXPECTED_POINT_TYPES: usize = 29;
pub const EXPECTED_SELL_POINT_TYPES: usize = 7;
pub const EXPECTED_GATE_ARMS: usize = 119;
pub const EXPECTED_FACTOR_KEYS: usize = 490;
/// Normal fallback type has no registry condition; minimal legal leg uses this
/// generic condition (no `pointType` binding => classifies as `normal`).
pub const NORMAL_MINIMAL_CONDITION: &str = "tokenAgeSec >= 0";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoverageError(pub String);

impl std::fmt::Display for CoverageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for CoverageError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Universe {
    pub point_types: Vec<String>,
    pub sell_point_types: Vec<String>,
    pub gate_arms: Vec<String>,
    pub factor_keys: Vec<String>,
    /// Metadata from the matrix: policy reference codes not found in gateArms.
    pub policy_missing_arms: Vec<String>,
}

fn string_array(v: Option<&Value>, what: &str) -> Result<Vec<String>, CoverageError> {
    let arr = v
        .and_then(|x| x.as_array())
        .ok_or_else(|| CoverageError(format!("矩阵缺少数组字段: {what}")))?;
    let mut out = Vec::with_capacity(arr.len());
    let mut seen = BTreeSet::new();
    for (idx, item) in arr.iter().enumerate() {
        let s = item
            .as_str()
            .ok_or_else(|| CoverageError(format!("矩阵字段 {what}[{idx}] 不是字符串")))?;
        if !seen.insert(s.to_string()) {
            return Err(CoverageError(format!("矩阵字段 {what} 含重复项: {s}")));
        }
        out.push(s.to_string());
    }
    Ok(out)
}

impl Universe {
    pub fn from_matrix_json(matrix: &Value) -> Result<Universe, CoverageError> {
        let pts = matrix
            .get("pointTypes")
            .and_then(|v| v.as_array())
            .ok_or_else(|| CoverageError("矩阵缺少 pointTypes 数组".to_string()))?;
        let mut point_types = Vec::with_capacity(pts.len());
        let mut seen = BTreeSet::new();
        for (idx, item) in pts.iter().enumerate() {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| CoverageError(format!("pointTypes[{idx}] 缺字符串 id")))?;
            if !seen.insert(id.to_string()) {
                return Err(CoverageError(format!("pointTypes 含重复 id: {id}")));
            }
            point_types.push(id.to_string());
        }
        let spts = matrix
            .get("sellPointTypes")
            .and_then(|v| v.as_array())
            .ok_or_else(|| CoverageError("矩阵缺少 sellPointTypes 数组".to_string()))?;
        let mut sell_point_types = Vec::with_capacity(spts.len());
        let mut seen_s = BTreeSet::new();
        for (idx, item) in spts.iter().enumerate() {
            let id = item
                .get("id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| CoverageError(format!("sellPointTypes[{idx}] 缺字符串 id")))?;
            if !seen_s.insert(id.to_string()) {
                return Err(CoverageError(format!("sellPointTypes 含重复 id: {id}")));
            }
            sell_point_types.push(id.to_string());
        }
        let gate_arms_v = matrix
            .get("gateArms")
            .ok_or_else(|| CoverageError("矩阵缺少 gateArms".to_string()))?;
        let gate_arms = string_array(gate_arms_v.get("codes"), "gateArms.codes")?;
        let policy_missing_arms = match gate_arms_v.get("policyMissingFromGateArms") {
            Some(v) => string_array(Some(v), "gateArms.policyMissingFromGateArms")?,
            None => Vec::new(),
        };
        let factor_keys_v = matrix
            .get("factorKeys")
            .ok_or_else(|| CoverageError("矩阵缺少 factorKeys".to_string()))?;
        let factor_keys = string_array(factor_keys_v.get("keys"), "factorKeys.keys")?;
        Ok(Universe {
            point_types,
            sell_point_types,
            gate_arms,
            factor_keys,
            policy_missing_arms,
        })
    }

    pub fn counts(&self) -> (usize, usize, usize, usize) {
        (
            self.point_types.len(),
            self.sell_point_types.len(),
            self.gate_arms.len(),
            self.factor_keys.len(),
        )
    }

    pub fn matches_baseline_counts(&self) -> bool {
        self.counts()
            == (
                EXPECTED_POINT_TYPES,
                EXPECTED_SELL_POINT_TYPES,
                EXPECTED_GATE_ARMS,
                EXPECTED_FACTOR_KEYS,
            )
    }

    /// Cross-check pointType ids, sellPointType ids and factor keys against the
    /// embedded PT333/SPT8/FP183 baselines. Returns human-readable mismatches.
    pub fn cross_check_builtin(&self) -> Vec<String> {
        let mut problems = Vec::new();
        match parse_point_types_registry(richer_strategy::strategy::constants::POINT_TYPES_BASELINE_JSON) {
            Ok(entries) => {
                let registry: Vec<String> = entries.iter().map(|e| e.id.clone()).collect();
                if registry != self.point_types {
                    problems.push(format!(
                        "pointTypes 与内嵌注册表不一致: 矩阵 {} 项 / 注册表 {} 项",
                        self.point_types.len(),
                        registry.len()
                    ));
                }
            }
            Err(e) => problems.push(format!("内嵌 pointType 注册表解析失败: {e}")),
        }
        let sell_baseline: Vec<&str> = richer_strategy::strategy::constants::SELL_POINT_TYPE_IDS.to_vec();
        if sell_baseline != self.sell_point_types.iter().map(|s| s.as_str()).collect::<Vec<_>>() {
            problems.push("sellPointTypes 与内嵌 SPT8 注册表不一致".to_string());
        }
        let fa_baseline: Vec<String> = richer_strategy::strategy::constants::FA_BASELINE_FACTOR_IDS
            .iter()
            .map(|s| (*s).to_string())
            .collect();
        let matrix_set: BTreeSet<&String> = self.factor_keys.iter().collect();
        let baseline_set: BTreeSet<&String> = fa_baseline.iter().collect();
        if matrix_set != baseline_set {
            let missing: Vec<&String> = baseline_set.difference(&matrix_set).copied().collect();
            let extra: Vec<&String> = matrix_set.difference(&baseline_set).copied().collect();
            problems.push(format!(
                "factorKeys 与内嵌 FA 490 键不一致: missing={} extra={}",
                missing.len(),
                extra.len()
            ));
        }
        problems
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Coverage {
    pub point_types: BTreeMap<String, Vec<String>>,
    pub sell_point_types: BTreeMap<String, Vec<String>>,
    pub gate_arms: BTreeMap<String, Vec<String>>,
    pub factor_keys: BTreeMap<String, Vec<String>>,
}

fn parse_coverage_section(
    v: Option<&Value>,
    section: &str,
) -> Result<BTreeMap<String, Vec<String>>, CoverageError> {
    let mut out = BTreeMap::new();
    let Some(obj) = v.and_then(|x| x.as_object()) else {
        return Err(CoverageError(format!("coverage.{section} 须为对象")));
    };
    for (key, val) in obj {
        let arr = val
            .as_array()
            .ok_or_else(|| CoverageError(format!("coverage.{section}.{key} 须为 fixtureId 字符串数组")))?;
        let mut ids = Vec::with_capacity(arr.len());
        for (i, item) in arr.iter().enumerate() {
            let s = item
                .as_str()
                .ok_or_else(|| CoverageError(format!("coverage.{section}.{key}[{i}] 须为字符串")))?;
            if s.is_empty() {
                return Err(CoverageError(format!("coverage.{section}.{key}[{i}] 为空串")));
            }
            ids.push(s.to_string());
        }
        out.insert(key.clone(), ids);
    }
    Ok(out)
}

impl Coverage {
    pub fn from_json(v: &Value) -> Result<Coverage, CoverageError> {
        let obj = v
            .as_object()
            .ok_or_else(|| CoverageError("coverage 须为对象".to_string()))?;
        for required in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
            if !obj.contains_key(required) {
                return Err(CoverageError(format!("coverage 缺字段 {required}")));
            }
        }
        Ok(Coverage {
            point_types: parse_coverage_section(v.get("pointTypes"), "pointTypes")?,
            sell_point_types: parse_coverage_section(v.get("sellPointTypes"), "sellPointTypes")?,
            gate_arms: parse_coverage_section(v.get("gateArms"), "gateArms")?,
            factor_keys: parse_coverage_section(v.get("factorKeys"), "factorKeys")?,
        })
    }

    /// Shared M5 fixture shape: `expect.coverage` lists item ids covered by
    /// this fixture (`{pointTypes:[...], sellPointTypes:[...], gateArms:[...],
    /// factorKeys:[...]}`), normalized to `item -> [fixture_id]`.
    pub fn from_item_arrays(v: &Value, fixture_id: &str) -> Result<Coverage, CoverageError> {
        let obj = v
            .as_object()
            .ok_or_else(|| CoverageError("expect.coverage 须为对象".to_string()))?;
        let mut cover = Coverage::default();
        for (field, dst) in [
            ("pointTypes", &mut cover.point_types),
            ("sellPointTypes", &mut cover.sell_point_types),
            ("gateArms", &mut cover.gate_arms),
            ("factorKeys", &mut cover.factor_keys),
        ] {
            let Some(val) = obj.get(field) else {
                continue;
            };
            let arr = val
                .as_array()
                .ok_or_else(|| CoverageError(format!("expect.coverage.{field} 须为字符串数组")))?;
            for (i, item) in arr.iter().enumerate() {
                let s = item.as_str().ok_or_else(|| {
                    CoverageError(format!("expect.coverage.{field}[{i}] 须为字符串"))
                })?;
                if s.is_empty() {
                    return Err(CoverageError(format!(
                        "expect.coverage.{field}[{i}] 为空串"
                    )));
                }
                dst.insert(s.to_string(), vec![fixture_id.to_string()]);
            }
        }
        Ok(cover)
    }

    pub fn merge(&mut self, other: &Coverage) {
        fn merge_map(dst: &mut BTreeMap<String, Vec<String>>, src: &BTreeMap<String, Vec<String>>) {
            for (k, ids) in src {
                let entry = dst.entry(k.clone()).or_default();
                for id in ids {
                    if !entry.contains(id) {
                        entry.push(id.clone());
                    }
                }
            }
        }
        merge_map(&mut self.point_types, &other.point_types);
        merge_map(&mut self.sell_point_types, &other.sell_point_types);
        merge_map(&mut self.gate_arms, &other.gate_arms);
        merge_map(&mut self.factor_keys, &other.factor_keys);
    }

    pub fn to_json(&self) -> Value {
        fn section(m: &BTreeMap<String, Vec<String>>) -> Value {
            let mut obj = serde_json::Map::new();
            for (k, v) in m {
                obj.insert(k.clone(), json!(v));
            }
            Value::Object(obj)
        }
        json!({
            "pointTypes": section(&self.point_types),
            "sellPointTypes": section(&self.sell_point_types),
            "gateArms": section(&self.gate_arms),
            "factorKeys": section(&self.factor_keys),
        })
    }
}

pub const EXPECT_EXIT_OK: &str = "ok";
pub const EXPECT_EXIT_STARTUP_FAIL_FAST: &str = "startup_fail_fast";
pub const M5_ENGINE_CASE_SCHEMA: &str = "m5-engine-case/v1";

/// Parsed/normalized startup expect shape shared by M2 §7.3 and M5 §13.3.2.
#[derive(Debug, Clone, PartialEq)]
pub struct FixtureExpectSchema {
    pub exit: String,
    pub error_code: Option<String>,
    pub error_contains: Vec<String>,
    pub calls: Vec<Value>,
    pub call_counts: Vec<(String, f64)>,
    pub gate0_failfast: bool,
}

/// Validate the `expect.exit / error_code / error_contains / calls / call_counts`
/// contract (r4, B4) plus startup fail-fast fixture shape rules.
pub fn validate_fixture_expect_schema(fixture: &Value) -> Result<FixtureExpectSchema, Vec<String>> {
    let mut errors: Vec<String> = Vec::new();
    let fixture_id = fixture
        .get("fixtureId")
        .or_else(|| fixture.get("id"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let is_m5 = fixture.get("schema").and_then(|v| v.as_str()) == Some(M5_ENGINE_CASE_SCHEMA);
    let is_gate0_id = fixture_id.starts_with("eng-gate0-")
        || fixture_id.starts_with("bt-t1-gate0-");
    let expect = match fixture.get("expect").and_then(|v| v.as_object()) {
        Some(m) => m,
        None => {
            return Err(vec!["fixture 缺 expect 对象".to_string()]);
        }
    };
    let exit = match expect.get("exit").and_then(|v| v.as_str()) {
        Some(x) if x == EXPECT_EXIT_OK || x == EXPECT_EXIT_STARTUP_FAIL_FAST => x.to_string(),
        Some(other) => {
            errors.push(format!(
                "expect.exit 非法: {other}（仅支持 ok|startup_fail_fast）"
            ));
            String::new()
        }
        None => {
            errors.push("expect.exit 缺失（须为 ok|startup_fail_fast）".to_string());
            String::new()
        }
    };
    let error_code = match expect.get("error_code") {
        None | Some(Value::Null) => None,
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(other) => {
            errors.push(format!("expect.error_code 须为非空字符串或 null: {other}"));
            None
        }
    };
    let mut error_contains: Vec<String> = Vec::new();
    match expect.get("error_contains") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) => {
            for (i, item) in items.iter().enumerate() {
                match item.as_str() {
                    Some(s) if !s.is_empty() => error_contains.push(s.to_string()),
                    _ => errors.push(format!("expect.error_contains[{i}] 须为非空字符串")),
                }
            }
        }
        Some(_) => errors.push("expect.error_contains 须为字符串数组".to_string()),
    }
    let mut calls: Vec<Value> = Vec::new();
    match expect.get("calls") {
        None | Some(Value::Null) => {}
        Some(Value::Array(items)) => calls = items.clone(),
        Some(_) => errors.push("expect.calls 须为数组".to_string()),
    }
    let mut call_counts: Vec<(String, f64)> = Vec::new();
    match expect.get("call_counts") {
        None | Some(Value::Null) => {}
        Some(Value::Object(obj)) => {
            for (k, v) in obj {
                match v.as_f64() {
                    Some(n) if n >= 0.0 && n.is_finite() => call_counts.push((k.clone(), n)),
                    _ => errors.push(format!("expect.call_counts.{k} 须为非负数")),
                }
            }
        }
        Some(_) => errors.push("expect.call_counts 须为对象".to_string()),
    }
    let gate0_failfast = is_gate0_id
        || error_code.as_deref() == Some(crate::gate0::GATE0_ERROR_CODE);
    if exit == EXPECT_EXIT_STARTUP_FAIL_FAST {
        match &error_code {
            Some(c) if !c.is_empty() => {}
            _ => errors.push("startup_fail_fast 必填 expect.error_code".to_string()),
        }
        if error_contains.is_empty() {
            errors.push("startup_fail_fast 必填 expect.error_contains（有序前缀数组）".to_string());
        }
        if expect.get("calls").map(|v| !v.is_array()).unwrap_or(true) {
            errors.push("startup_fail_fast 必填 expect.calls 数组（Gate0 留空）".to_string());
        }
        if expect.get("call_counts").map(|v| !v.is_object()).unwrap_or(true) {
            errors.push("startup_fail_fast 必填 expect.call_counts 对象".to_string());
        }
        if fixture.get("expectMode").and_then(|v| v.as_str()) != Some("exact") {
            errors.push("startup_fail_fast 须 expectMode=exact".to_string());
        }
        match fixture.get("clockScript") {
            Some(Value::Object(m)) if m.is_empty() => {}
            _ => errors.push("startup_fail_fast 须 clockScript={}".to_string()),
        }
        match fixture.get("idScript") {
            Some(Value::Object(m)) if m.is_empty() => {}
            _ => errors.push("startup_fail_fast 须 idScript={}".to_string()),
        }
        match fixture.get("settleScript") {
            Some(ss) if ss.as_array().map(|a| a.is_empty()).unwrap_or(false) => {}
            _ => errors.push("startup_fail_fast 须 settleScript=[]".to_string()),
        }
        for key in [
            "ticksCount",
            "signals",
            "trades",
            "snapshots",
            "tokenMeta",
            "tokenStatuses",
            "experimentsWrites",
            "experimentStats",
            "metrics",
            "counters",
            "statsTradesPages",
        ] {
            if expect.contains_key(key) {
                errors.push(format!(
                    "startup_fail_fast 须省略回放产物字段 expect.{key}"
                ));
            }
        }
        if gate0_failfast {
            if error_code.as_deref() != Some(crate::gate0::GATE0_ERROR_CODE) {
                errors.push(format!(
                    "Gate0 拒启 fixture error_code 须为 {}",
                    crate::gate0::GATE0_ERROR_CODE
                ));
            }
            if error_contains.first().map(|s| s.as_str())
                != Some(crate::gate0::GATE0_AGGREGATE_HEADER)
            {
                errors.push(
                    "Gate0 拒启 fixture error_contains[0] 须为唯一聚合头".to_string(),
                );
            }
            if !calls.is_empty() {
                errors.push("Gate0 拒启 fixture expect.calls 须为空数组".to_string());
            }
            if call_counts.iter().any(|(_, n)| *n != 0.0) {
                errors.push("Gate0 拒启 fixture expect.call_counts 须全为 0".to_string());
            }
        }
    } else if exit == EXPECT_EXIT_OK {
        if error_code.is_some() {
            errors.push("exit=ok 时 expect.error_code 应为 null".to_string());
        }
        if !error_contains.is_empty() {
            errors.push("exit=ok 时 expect.error_contains 应为空".to_string());
        }
    }
    // eng-gate0-* schema requirement applies to BOTH positive and fail-fast
    // fixtures (previously only checked inside the startup_fail_fast branch).
    if fixture_id.starts_with("eng-gate0-") && !is_m5 {
        errors.push(format!(
            "eng-gate0-* fixture 须 schema={M5_ENGINE_CASE_SCHEMA}"
        ));
    }
    if errors.is_empty() {
        Ok(FixtureExpectSchema {
            exit,
            error_code,
            error_contains,
            calls,
            call_counts,
            gate0_failfast,
        })
    } else {
        Err(errors)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FixtureCoverageEntry {
    pub fixture_id: String,
    pub coverage: Coverage,
    pub expect_mode: Option<String>,
    pub has_clock_script: bool,
    pub has_id_script: bool,
    pub exists: bool,
    pub passed: bool,
    pub expect_schema: Option<FixtureExpectSchema>,
    pub schema_errors: Vec<String>,
}

impl FixtureCoverageEntry {
    /// Build from a `rust/fixtures/backtest/<slice>/<id>.json` root object
    /// (also accepts shared M5 `m5-engine-case/v1` shape: `id` + `expect.coverage`).
    pub fn from_fixture_json(fixture: &Value, exists: bool, passed: bool) -> Result<FixtureCoverageEntry, CoverageError> {
        let fixture_id = fixture
            .get("fixtureId")
            .or_else(|| fixture.get("id"))
            .and_then(|v| v.as_str())
            .ok_or_else(|| CoverageError("fixture 缺 fixtureId/id".to_string()))?
            .to_string();
        let coverage = if let Some(coverage_v) = fixture.get("coverage") {
            Coverage::from_json(coverage_v)?
        } else if let Some(ec) = fixture.get("expect").and_then(|e| e.get("coverage")) {
            Coverage::from_item_arrays(ec, &fixture_id)?
        } else {
            return Err(CoverageError(format!("fixture {fixture_id} 缺 coverage 段")));
        };
        let expect_mode = fixture
            .get("expectMode")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string());
        let has_clock_script = fixture.get("clockScript").map(|v| !v.is_null()).unwrap_or(false);
        let has_id_script = fixture.get("idScript").map(|v| !v.is_null()).unwrap_or(false);
        let (expect_schema, schema_errors) = match validate_fixture_expect_schema(fixture) {
            Ok(s) => (Some(s), Vec::new()),
            Err(e) => (None, e),
        };
        Ok(FixtureCoverageEntry {
            fixture_id,
            coverage,
            expect_mode,
            has_clock_script,
            has_id_script,
            exists,
            passed,
            expect_schema,
            schema_errors,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvalidFixture {
    pub fixture_id: String,
    pub reasons: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CoverageReport {
    pub ok: bool,
    pub universe_counts: (usize, usize, usize, usize),
    pub covered_counts: (usize, usize, usize, usize),
    /// Universe-scale/builtin cross-check errors (only populated when baseline
    /// validation is enforced; see [`check_coverage`] vs
    /// [`check_coverage_with_baseline`]).
    pub universe_errors: Vec<String>,
    pub missing_point_types: Vec<String>,
    pub missing_sell_point_types: Vec<String>,
    pub missing_gate_arms: Vec<String>,
    pub missing_factor_keys: Vec<String>,
    pub unknown_point_types: Vec<String>,
    pub unknown_sell_point_types: Vec<String>,
    pub unknown_gate_arms: Vec<String>,
    pub unknown_factor_keys: Vec<String>,
    pub invalid_fixtures: Vec<InvalidFixture>,
}

impl CoverageReport {
    pub fn missing_total(&self) -> usize {
        self.missing_point_types.len()
            + self.missing_sell_point_types.len()
            + self.missing_gate_arms.len()
            + self.missing_factor_keys.len()
    }

    pub fn to_json(&self) -> Value {
        json!({
            "ok": self.ok,
            "universeCounts": {
                "pointTypes": self.universe_counts.0,
                "sellPointTypes": self.universe_counts.1,
                "gateArms": self.universe_counts.2,
                "factorKeys": self.universe_counts.3,
            },
            "coveredCounts": {
                "pointTypes": self.covered_counts.0,
                "sellPointTypes": self.covered_counts.1,
                "gateArms": self.covered_counts.2,
                "factorKeys": self.covered_counts.3,
            },
            "universeErrors": self.universe_errors,
            "missing": {
                "pointTypes": self.missing_point_types,
                "sellPointTypes": self.missing_sell_point_types,
                "gateArms": self.missing_gate_arms,
                "factorKeys": self.missing_factor_keys,
            },
            "unknown": {
                "pointTypes": self.unknown_point_types,
                "sellPointTypes": self.unknown_sell_point_types,
                "gateArms": self.unknown_gate_arms,
                "factorKeys": self.unknown_factor_keys,
            },
            "invalidFixtures": self.invalid_fixtures.iter().map(|f| json!({
                "fixtureId": f.fixture_id,
                "reasons": f.reasons,
            })).collect::<Vec<_>>(),
        })
    }
}

fn fixture_validity(entry: &FixtureCoverageEntry) -> Vec<String> {
    let mut reasons = Vec::new();
    reasons.extend(entry.schema_errors.iter().cloned());
    if !entry.exists {
        reasons.push("fixture file missing".to_string());
    }
    if !entry.passed {
        reasons.push("fixture did not pass".to_string());
    }
    if entry.expect_mode.as_deref() != Some("exact") {
        reasons.push(format!(
            "expectMode must be exact (got {})",
            entry.expect_mode.as_deref().unwrap_or("missing")
        ));
    }
    if !entry.has_clock_script {
        reasons.push("missing clockScript".to_string());
    }
    if !entry.has_id_script {
        reasons.push("missing idScript".to_string());
    }
    reasons
}

fn differential_gate(
    universe: &[String],
    field: &str,
    fixtures: &[FixtureCoverageEntry],
    valid: &BTreeMap<String, bool>,
    invalid: &mut BTreeMap<String, Vec<String>>,
) -> (Vec<String>, Vec<String>, Vec<String>) {
    let universe_set: BTreeSet<&String> = universe.iter().collect();
    let mut covered: BTreeSet<String> = BTreeSet::new();
    let mut unknown: BTreeSet<String> = BTreeSet::new();
    let mut referenced: BTreeSet<String> = BTreeSet::new();
    for entry in fixtures {
        let map = match field {
            "pointTypes" => &entry.coverage.point_types,
            "sellPointTypes" => &entry.coverage.sell_point_types,
            "gateArms" => &entry.coverage.gate_arms,
            _ => &entry.coverage.factor_keys,
        };
        for (item, ids) in map {
            if !universe_set.contains(item) {
                unknown.insert(item.clone());
            }
            for fid in ids {
                referenced.insert(fid.clone());
                match valid.get(fid) {
                    Some(true) => {
                        covered.insert(item.clone());
                    }
                    Some(false) => {
                        invalid
                            .entry(fid.clone())
                            .or_default()
                            .push(format!("{field}.{item} references invalid fixture {fid}"));
                    }
                    None => {
                        invalid
                            .entry(fid.clone())
                            .or_default()
                            .push(format!("{field}.{item} references unknown fixture {fid}"));
                    }
                }
            }
        }
    }
    let missing: Vec<String> = universe
        .iter()
        .filter(|item| !covered.contains(*item))
        .cloned()
        .collect();
    (
        missing,
        unknown.into_iter().collect(),
        referenced.into_iter().collect(),
    )
}

/// Coverage differential gate: `missing == all - covered` must be empty for all
/// four dimensions; every referenced fixture must exist, have `expectMode:
/// "exact"`, carry `clockScript`/`idScript` and have passed. Also enforces the
/// baseline matrix scale (29/7/119/490) and builtin registry cross-check so a
/// wrong-sized matrix cannot pass the gate.
pub fn check_coverage(universe: &Universe, fixtures: &[FixtureCoverageEntry]) -> CoverageReport {
    check_coverage_with_baseline(universe, fixtures, true)
}

/// Differential gate with explicit baseline-scale enforcement. Mini universes
/// in unit tests pass `enforce_baseline=false`.
pub fn check_coverage_with_baseline(
    universe: &Universe,
    fixtures: &[FixtureCoverageEntry],
    enforce_baseline: bool,
) -> CoverageReport {
    let mut universe_errors: Vec<String> = Vec::new();
    if enforce_baseline {
        if !universe.matches_baseline_counts() {
            let (a, b, c, d) = universe.counts();
            universe_errors.push(format!(
                "universe 规模与基线不一致: got {a}/{b}/{c}/{d} expected {EXPECTED_POINT_TYPES}/{EXPECTED_SELL_POINT_TYPES}/{EXPECTED_GATE_ARMS}/{EXPECTED_FACTOR_KEYS}"
            ));
        }
        universe_errors.extend(universe.cross_check_builtin());
    }
    let mut valid_map: BTreeMap<String, bool> = BTreeMap::new();
    let mut invalid: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for entry in fixtures {
        let reasons = fixture_validity(entry);
        if reasons.is_empty() {
            valid_map.entry(entry.fixture_id.clone()).or_insert(true);
        } else {
            valid_map.insert(entry.fixture_id.clone(), false);
            invalid
                .entry(entry.fixture_id.clone())
                .or_default()
                .extend(reasons);
        }
    }
    let (m_pt, u_pt, _r1) = differential_gate(
        &universe.point_types,
        "pointTypes",
        fixtures,
        &valid_map,
        &mut invalid,
    );
    let (m_spt, u_spt, _r2) = differential_gate(
        &universe.sell_point_types,
        "sellPointTypes",
        fixtures,
        &valid_map,
        &mut invalid,
    );
    let (m_arm, u_arm, _r3) = differential_gate(
        &universe.gate_arms,
        "gateArms",
        fixtures,
        &valid_map,
        &mut invalid,
    );
    let (m_key, u_key, _r4) = differential_gate(
        &universe.factor_keys,
        "factorKeys",
        fixtures,
        &valid_map,
        &mut invalid,
    );
    let covered_pt = universe.point_types.len() - m_pt.len();
    let covered_spt = universe.sell_point_types.len() - m_spt.len();
    let covered_arm = universe.gate_arms.len() - m_arm.len();
    let covered_key = universe.factor_keys.len() - m_key.len();
    let ok = m_pt.is_empty()
        && m_spt.is_empty()
        && m_arm.is_empty()
        && m_key.is_empty()
        && u_pt.is_empty()
        && u_spt.is_empty()
        && u_arm.is_empty()
        && u_key.is_empty()
        && invalid.is_empty()
        && universe_errors.is_empty();
    let invalid_fixtures: Vec<InvalidFixture> = invalid
        .into_iter()
        .map(|(fixture_id, reasons)| InvalidFixture { fixture_id, reasons })
        .collect();
    CoverageReport {
        ok,
        universe_counts: universe.counts(),
        covered_counts: (covered_pt, covered_spt, covered_arm, covered_key),
        universe_errors,
        missing_point_types: m_pt,
        missing_sell_point_types: m_spt,
        missing_gate_arms: m_arm,
        missing_factor_keys: m_key,
        unknown_point_types: u_pt,
        unknown_sell_point_types: u_spt,
        unknown_gate_arms: u_arm,
        unknown_factor_keys: u_key,
        invalid_fixtures,
    }
}

/// Suggested fixture-id prefix for coverage registration (§11.3).
pub fn suggested_fixture_prefix(kind: &str, item: &str) -> Result<String, CoverageError> {
    match kind {
        "pointTypes" => Ok(format!("bt-pt-{item}-")),
        "sellPointTypes" => Ok(format!("bt-spt-{item}-")),
        "gateArms" => Ok(format!("bt-arm-{item}-")),
        "factorKeys" => Ok(format!("bt-key-{item}-")),
        other => Err(CoverageError(format!("未知覆盖维度: {other}"))),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MinimalLeg {
    pub id: String,
    pub priority: u32,
    pub buy_phase: String,
    pub point_type: Option<String>,
    pub condition: String,
    pub condition_source: String,
    pub signal_gate: SignalGate,
}

#[derive(Debug, Clone, PartialEq)]
pub struct MinimalPointTypePack {
    pub legs: Vec<MinimalLeg>,
    pub non_bindable_normal_fallback: bool,
}

impl MinimalLeg {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("id".into(), json!(self.id));
        m.insert("priority".into(), json!(self.priority));
        m.insert("buyPhase".into(), json!(self.buy_phase));
        if let Some(pt) = &self.point_type {
            m.insert("pointType".into(), json!(pt));
        }
        m.insert("condition".into(), json!(self.condition));
        m.insert("signalGate".into(), self.signal_gate.to_fixture_json());
        Value::Object(m)
    }
}

/// Unified v2 modules required by the latest Gate 0 ruling (U1) whenever legs
/// carry `signalGate`, plus `pointType` v1 for pointType bindings.
pub fn minimal_unified_modules() -> Value {
    json!({
        "cheatCheck": "v2",
        "actFrontGate": "v2",
        "buyPointCheck": "v2",
        "factorCheck": "v1",
        "pointType": "v1",
    })
}

/// Generate 29 minimal legal buy legs (28 bound to their registry condition +
/// `normal` fallback leg without binding). `normal` uses
/// [`NORMAL_MINIMAL_CONDITION`] because the registry condition is null.
pub fn generate_minimal_point_type_legs() -> Result<Vec<MinimalLeg>, CoverageError> {
    let registry = parse_point_types_registry(
        richer_strategy::strategy::constants::POINT_TYPES_BASELINE_JSON,
    )
    .map_err(CoverageError)?;
    let signal_gate = normalize_signal_gate(&JsVal::object())
        .normalized
        .ok_or_else(|| CoverageError("默认 signalGate 归一化失败".to_string()))?;
    let mut legs = Vec::with_capacity(registry.len());
    for (idx, entry) in registry.iter().enumerate() {
        let priority = (idx as u32) + 1;
        if entry.id == "normal" {
            legs.push(MinimalLeg {
                id: "bt_normal".to_string(),
                priority,
                buy_phase: "first".to_string(),
                point_type: None,
                condition: NORMAL_MINIMAL_CONDITION.to_string(),
                condition_source: "normal_fallback".to_string(),
                signal_gate: signal_gate.clone(),
            });
            continue;
        }
        let Some(cond) = &entry.condition else {
            return Err(CoverageError(format!(
                "pointType {} 缺注册表 condition，无法生成最小合法腿",
                entry.id
            )));
        };
        if cond.trim().is_empty() {
            return Err(CoverageError(format!(
                "pointType {} 注册表 condition 为空",
                entry.id
            )));
        }
        legs.push(MinimalLeg {
            id: format!("bt_{}", entry.id),
            priority,
            buy_phase: "first".to_string(),
            point_type: Some(entry.id.clone()),
            condition: cond.clone(),
            condition_source: "registry".to_string(),
            signal_gate: signal_gate.clone(),
        });
    }
    Ok(legs)
}

/// Minimal legal sell leg (passes pack validation: bypassDebounce form).
pub fn minimal_legal_sell_leg() -> Value {
    json!({
        "id": "bt_sell_1",
        "priority": 1,
        "condition": "profitPercent > 100",
        "bypassDebounce": true,
    })
}

/// Generate a minimal legal strategy-pack definition containing the 29
/// pointType legs + unified v2 modules (passes Gate 0 U1; one leg per type).
pub fn generate_minimal_point_type_pack() -> Result<Value, CoverageError> {
    let legs = generate_minimal_point_type_legs()?;
    validate_minimal_legs(&legs)?;
    let def = json!({
        "modules": minimal_unified_modules(),
        "buyLegs": legs.iter().map(|l| l.to_json()).collect::<Vec<_>>(),
        "sellLegs": [minimal_legal_sell_leg()],
    });
    // Self-check Gate 0 on an empty experiment config.
    let def_js = crate::gate0::parse_js_val(&def.to_string())
        .map_err(CoverageError)?;
    let pack = Gate0PackInput::from_definition(Some(&def_js));
    let cfg = JsVal::object();
    let input = crate::gate0::Gate0Input::new(&cfg, Some(&pack));
    crate::gate0::check_gate0(&input).map_err(|e| CoverageError(format!("最小合法包未通过 Gate0: {}", e.message)))?;
    Ok(def)
}

/// Validate generated minimal legs: unique ids/priorities, buyPhase first,
/// non-empty conditions, pointType bindings non-normal and unique.
pub fn validate_minimal_legs(legs: &[MinimalLeg]) -> Result<(), CoverageError> {
    let mut ids = BTreeSet::new();
    let mut priorities = BTreeSet::new();
    let mut types = BTreeSet::new();
    for leg in legs {
        if !ids.insert(leg.id.clone()) {
            return Err(CoverageError(format!("重复腿 id: {}", leg.id)));
        }
        if !priorities.insert(leg.priority) {
            return Err(CoverageError(format!("重复 priority: {}", leg.priority)));
        }
        if leg.buy_phase != "first" {
            return Err(CoverageError(format!("腿 {} buyPhase 须为 first", leg.id)));
        }
        if leg.condition.trim().is_empty() {
            return Err(CoverageError(format!("腿 {} condition 为空", leg.id)));
        }
        if let Some(pt) = &leg.point_type {
            if pt == "normal" {
                return Err(CoverageError("normal 类型不可绑定 pointType".to_string()));
            }
            if !types.insert(pt.clone()) {
                return Err(CoverageError(format!("重复 pointType 绑定: {pt}")));
            }
        }
    }
    Ok(())
}
