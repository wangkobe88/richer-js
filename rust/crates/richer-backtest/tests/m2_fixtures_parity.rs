//! M2 fixture parity tests against `rust/fixtures/backtest/**` (34 fixtures,
//! recorded from JS oracle / spec v2.1). Zero DB/network.
//!
//! Accepted Lead differences: DIV-M2-001 lone-surrogate U+FFFD replacement is
//! asserted explicitly in `tests/m2_qa_fixes.rs` (no fixture contains lone
//! surrogates; oracle is not rewritten).

use std::collections::HashSet;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::RecordingLogger;
use richer_backtest::sha::sha256_hex;
use serde_json::{json, Map, Number, Value};


fn is_dataless_file(path: &std::path::Path) -> bool {
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        return std::fs::metadata(path)
            .map(|m| (m.st_flags() & SF_DATALESS) != 0)
            .unwrap_or(false);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = path;
        false
    }
}

fn fixtures_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest")
}

fn load_fixtures(file: &str) -> Vec<Value> {
    let p = fixtures_root().join(file);
    let txt = fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {}", p.display(), e));
    let root: Value = serde_json::from_str(&txt).unwrap_or_else(|e| panic!("parse {}: {}", file, e));
    root.get("fixtures")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_else(|| panic!("missing fixtures array in {}", file))
}

fn get_fixture(file: &str, id: &str) -> Value {
    load_fixtures(file)
        .into_iter()
        .find(|f| f.get("id").and_then(|v| v.as_str()) == Some(id))
        .unwrap_or_else(|| panic!("fixture {} not found in {}", id, file))
}

// ── fixture codec helpers ──

fn is_js_undefined(v: &Value) -> bool {
    matches!(v, Value::Object(m) if m.len() == 1 && m.get("$jsUndefined").and_then(|x| x.as_bool()) == Some(true))
}

fn is_js_number_marker(v: &Value) -> Option<&str> {
    match v {
        Value::Object(m) if m.len() == 1 => m.get("$jsNumber").and_then(|x| x.as_str()),
        _ => None,
    }
}

fn is_js_throw(v: &Value) -> Option<(String, String)> {
    match v {
        Value::Object(m) if m.len() == 1 => {
            let t = m.get("$jsThrow")?.as_object()?;
            Some((
                t.get("name").and_then(|v| v.as_str()).unwrap_or("Error").to_string(),
                t.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            ))
        }
        _ => None,
    }
}

/// Decode fixture `$js*` encodings into our JsonValue model.
/// `$jsUndefined` maps to Null (callers needing undefined-vs-missing distinction
/// inspect the raw serde value first).
fn decode_input(v: &Value) -> JsonValue {
    match v {
        Value::Null => JsonValue::Null,
        Value::Bool(b) => JsonValue::Bool(*b),
        Value::Number(n) => JsonValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => JsonValue::String(s.clone()),
        Value::Array(a) => JsonValue::Array(a.iter().map(decode_input).collect()),
        Value::Object(m) => {
            if m.len() == 1 {
                if let Some(s) = is_js_number_marker(v) {
                    let x = match s {
                        "NaN" => f64::NAN,
                        "Infinity" => f64::INFINITY,
                        "-Infinity" => f64::NEG_INFINITY,
                        "-0" => -0.0,
                        other => js_json::parse_json(other)
                            .ok()
                            .and_then(|j| j.as_f64())
                            .unwrap_or_else(|| richer_core::jsnum::string_to_number(other)),
                    };
                    return JsonValue::Number(x);
                }
                if is_js_undefined(v) {
                    return JsonValue::Null;
                }
            }
            // JS object properties with `undefined` values are dropped by
            // JSON.stringify; omit them (callers needing raw undefined inspect serde).
            JsonValue::Object(
                m.iter()
                    .filter(|(_, val)| !is_js_undefined(val))
                    .map(|(k, val)| (k.clone(), decode_input(val)))
                    .collect(),
            )
        }
    }
}

/// Encode a Rust f64 in the fixture `$js*` convention.
fn num_v(x: f64) -> Value {
    if x.is_nan() {
        return json!({"$jsNumber": "NaN"});
    }
    if x == f64::INFINITY {
        return json!({"$jsNumber": "Infinity"});
    }
    if x == f64::NEG_INFINITY {
        return json!({"$jsNumber": "-Infinity"});
    }
    if x == 0.0 && x.is_sign_negative() {
        return json!({"$jsNumber": "-0"});
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 {
        return Value::Number(Number::from(x as i64));
    }
    Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn throw_v(name: &str, message: &str) -> Value {
    json!({"$jsThrow": {"name": name, "message": message}})
}

/// Encode our JsonValue to fixture-style serde_json::Value (preserving numeric fidelity).
fn encode_json(j: &JsonValue) -> Value {
    match j {
        JsonValue::Null => Value::Null,
        JsonValue::Bool(b) => Value::Bool(*b),
        JsonValue::Number(x) => num_v(*x),
        JsonValue::String(s) => Value::String(s.clone()),
        JsonValue::Array(a) => Value::Array(a.iter().map(encode_json).collect()),
        JsonValue::Object(o) => {
            let mut m = Map::new();
            for (k, v) in o {
                m.insert(k.clone(), encode_json(v));
            }
            Value::Object(m)
        }
        JsonValue::Raw(r) => serde_json::from_str(r).unwrap_or(Value::String(r.clone())),
    }
}

fn numbers_equal(a: f64, b: f64) -> bool {
    if a == b {
        return true;
    }
    if !a.is_finite() || !b.is_finite() {
        return false;
    }
    let is_int = |x: f64| x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0;
    if is_int(a) && is_int(b) {
        return false;
    }
    let diff = (a - b).abs();
    let scale = a.abs().max(b.abs()).max(1.0);
    diff <= 1e-9 || diff <= 1e-9 * scale
}

fn compare_val(actual: &Value, expected: &Value, path: &str, diffs: &mut Vec<String>) {
    if is_js_undefined(expected) {
        // Expected undefined: actual must be absent (handled at object level) or undefined marker.
        if !is_js_undefined(actual) {
            diffs.push(format!("{}: expected undefined, got {}", path, actual));
        }
        return;
    }
    if let Some(ename) = is_js_number_marker(expected) {
        match is_js_number_marker(actual) {
            Some(aname) if aname == ename => return,
            _ => {
                diffs.push(format!(
                    "{}: expected $jsNumber {}, got {}",
                    path, ename, actual
                ));
                return;
            }
        }
    }
    if let Some((ename, emsg)) = is_js_throw(expected) {
        match is_js_throw(actual) {
            Some((aname, amsg)) => {
                if aname != ename {
                    diffs.push(format!("{}: error name {} != {}", path, aname, ename));
                } else if !error_message_matches(&amsg, &emsg) {
                    diffs.push(format!("{}: error message {:?} != {:?}", path, amsg, emsg));
                }
            }
            None => diffs.push(format!("{}: expected error {}: {}, got {}", path, ename, emsg, actual)),
        }
        return;
    }
    match (actual, expected) {
        (Value::Null, Value::Null) => {}
        (Value::Bool(a), Value::Bool(b)) if a == b => {}
        (Value::String(a), Value::String(b)) if a == b => {}
        (Value::Number(a), Value::Number(b)) => {
            let af = a.as_f64().unwrap_or(f64::NAN);
            let bf = b.as_f64().unwrap_or(f64::NAN);
            if !numbers_equal(af, bf) {
                diffs.push(format!("{}: number {} != {}", path, actual, expected));
            }
        }
        (Value::Array(a), Value::Array(b)) => {
            if a.len() != b.len() {
                diffs.push(format!("{}: array len {} != {}", path, a.len(), b.len()));
                return;
            }
            for (i, (av, bv)) in a.iter().zip(b.iter()).enumerate() {
                compare_val(av, bv, &format!("{}[{}]", path, i), diffs);
            }
        }
        (Value::Object(a), Value::Object(b)) => {
            for (k, ev) in b {
                match a.get(k) {
                    Some(av) => compare_val(av, ev, &format!("{}.{}", path, k), diffs),
                    None => {
                        if !is_js_undefined(ev) {
                            diffs.push(format!("{}.{}: missing (expected {})", path, k, ev));
                        }
                    }
                }
            }
            for k in a.keys() {
                if !b.contains_key(k) {
                    diffs.push(format!("{}.{}: extra key {}", path, k, a[k]));
                }
            }
        }
        _ => diffs.push(format!("{}: type/value mismatch actual={} expected={}", path, actual, expected)),
    }
}

fn error_message_matches(actual: &str, expected: &str) -> bool {
    if actual == expected {
        return true;
    }
    // Wrapped messages with a Node/JS inner error detail that Rust cannot copy verbatim:
    // compare the stable wrapper prefix/suffix and accept any non-empty inner error.
    if expected.starts_with("装载元数据缓存损坏（") {
        if let Some(pos) = expected.find("）: ") {
            let prefix = &expected[..pos + "）: ".len()];
            if actual.starts_with(prefix) && actual.len() > prefix.len() {
                return true;
            }
        }
    }
    if expected.starts_with("frozen tick cache 读取失败（") {
        if let Some(pos) = expected.find("）——缓存文件损坏") {
            let suffix = &expected[pos..];
            if let Some(lp) = expected.find('（') {
                if let Some(cp) = expected[lp..].find(": ").map(|i| lp + i + 2) {
                    let prefix = &expected[..cp];
                    if actual.starts_with(prefix)
                        && actual.ends_with(suffix)
                        && actual.len() > prefix.len() + suffix.len()
                    {
                        return true;
                    }
                }
            }
        }
    }
    // Known non-portable Node/JS error texts: accept category prefixes when the
    // fixture expected is a Node fs/JSON error that Rust cannot reproduce verbatim.
    let prefixes = [
        "ENOENT:",
        "EISDIR:",
        "EACCES:",
        "EPERM:",
        "Unexpected token",
        "Expected property name",
        "Expected double-quoted property name",
        "Bad control character",
        "Unexpected end of JSON input",
        "Unexpected non-whitespace character",
        "JSON.parse:",
    ];
    if prefixes.iter().any(|p| expected.starts_with(p)) {
        return !actual.is_empty();
    }
    false
}

fn assert_matches(actual: &Value, expected: &Value, label: &str) {
    let mut diffs = Vec::new();
    compare_val(actual, expected, "$", &mut diffs);
    if !diffs.is_empty() {
        let shown: Vec<String> = diffs.into_iter().take(20).collect();
        panic!("{} mismatch:\n  {}", label, shown.join("\n  "));
    }
}

fn decode_time_noop() {}

// ── stats parity ──

#[test]
fn fixtures_stats_token_pnl_and_from_returns_and_log() {
    let file = "stats/stats.json";
    // token_pnl_basic / token_pnl_order
    for fid in ["bt.stats.token_pnl_basic", "bt.stats.token_pnl_order"] {
        let fx = get_fixture(file, fid);
        let cases = fx["input"]["cases"].as_array().unwrap();
        let exps = fx["expected"]["results"].as_array().unwrap();
        let mut results = Vec::new();
        for (c, exp) in cases.iter().zip(exps.iter()) {
            let label = c["label"].as_str().unwrap_or("");
            let addr = decode_input(&c["tokenAddress"]);
            let trades: Vec<JsonValue> = c["trades"]
                .as_array()
                .unwrap()
                .iter()
                .map(decode_input)
                .collect();
            let out = match richer_backtest::stats::pnl_fifo::calculate_token_pnl(&addr, &trades) {
                Some(p) => json!({
                    "ok": true,
                    "value": {
                        "returnRate": num_v(p.return_rate),
                        "totalSpent": num_v(p.total_spent),
                        "totalReceived": num_v(p.total_received),
                        "remainingCost": num_v(p.remaining_cost),
                    }
                }),
                None => json!({"ok": true, "value": null}),
            };
            results.push(json!({"label": label, "out": out}));
            let _ = exp;
        }
        let actual = json!({"results": results});
        assert_matches(&actual, &fx["expected"], fid);
    }

    // from_returns
    let fx = get_fixture(file, "bt.stats.from_returns");
    let cases = fx["input"]["cases"].as_array().unwrap();
    let mut results = Vec::new();
    for c in cases {
        let returns: Vec<richer_backtest::stats::pnl_fifo::TokenPnL> = c["tokenReturns"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| {
                let d = |k: &str| decode_input(&r[k]).as_f64().unwrap_or(0.0);
                richer_backtest::stats::pnl_fifo::TokenPnL {
                    return_rate: d("returnRate"),
                    total_spent: d("totalSpent"),
                    total_received: d("totalReceived"),
                    remaining_cost: d("remainingCost"),
                }
            })
            .collect();
        let st = richer_backtest::stats::pnl_fifo::calculate_stats_from_returns(&returns);
        results.push(json!({
            "label": c["label"],
            "out": {"ok": true, "value": {
                "totalTokens": num_v(st.total_tokens as f64),
                "profitCount": num_v(st.profit_count as f64),
                "lossCount": num_v(st.loss_count as f64),
                "winRate": num_v(st.win_rate),
                "totalReturn": num_v(st.total_return),
                "bnbChange": num_v(st.bnb_change),
                "totalSpent": num_v(st.total_spent),
                "totalReceived": num_v(st.total_received),
            }}
        }));
    }
    assert_matches(&json!({"results": results}), &fx["expected"], "bt.stats.from_returns");

    // log_format
    let fx = get_fixture(file, "bt.stats.log_format");
    let mut rendered = Vec::new();
    for c in fx["input"]["cases"].as_array().unwrap() {
        let s = &c["stats"];
        let tok = s["tokenCount"].as_f64().unwrap_or(0.0) as usize;
        let stats = richer_backtest::stats::pnl_fifo::ExperimentStats {
            token_count: tok,
            profit_count: 0,
            loss_count: 0,
            win_rate: decode_input(&s["winRate"]).js_to_number(),
            total_return: decode_input(&s["totalReturn"]).js_to_number(),
            bnb_change: decode_input(&s["bnbChange"]).js_to_number(),
            total_spent: 0.0,
            total_received: 0.0,
            calculated_at: String::new(),
        };
        rendered.push(json!({
            "label": c["label"],
            "stats": s,
            "text": richer_backtest::stats::pnl_fifo::format_stats_written_line(&stats),
        }));
    }
    let mut to_fixed = Vec::new();
    for c in fx["input"]["toFixedCases"].as_array().unwrap() {
        let x = decode_input(&c["x"]).as_f64().unwrap_or(f64::NAN);
        let digits = c["digits"].as_f64().unwrap_or(0.0);
        let text = richer_core::jsnum::to_fixed(
            x,
            Some(&richer_core::jsnum::JsValue::Number(digits)),
        )
        .unwrap_or_else(|_| "NaN".to_string());
        to_fixed.push(json!({
            "x": c["x"],
            "digits": c["digits"],
            "text": text,
            "nonNeg": x >= 0.0,
        }));
    }
    let actual = json!({"rendered": rendered, "toFixedCases": to_fixed});
    let mut exp_partial = fx["expected"].clone();
    if let Some(obj) = exp_partial.as_object_mut() {
        obj.remove("templateSource"); // JS source text (BacktestEngine.js), verified by fixture recorder
    }
    assert_matches(&actual, &exp_partial, "bt.stats.log_format");
}

// ── runner.scope_planner parity ──

fn planner_state(p: &richer_backtest::parallel_plan::Planner) -> Value {
    let tasks: Vec<Value> = p
        .tasks
        .iter()
        .map(|t| {
            json!({
                "id": t.id,
                "scope": t.scope,
                "freezable": t.freezable,
                "index": t.index,
                "status": match t.status {
                    richer_backtest::parallel_plan::TaskStatus::Pending => "pending",
                    richer_backtest::parallel_plan::TaskStatus::Running => "running",
                    richer_backtest::parallel_plan::TaskStatus::Done => "done",
                },
                "frozen": t.frozen,
                "ok": t.ok,
            })
        })
        .collect();
    let states: Vec<Value> = p
        .scope_states
        .iter()
        .map(|(k, s)| {
            json!([k, {
                "snapshotReady": s.snapshot_ready,
                "normalRunning": s.normal_running,
                "frozenRunning": s.frozen_running,
            }])
        })
        .collect();
    json!({
        "tasks": tasks,
        "scopeStates": states,
        "allDone": p.all_done(),
        "activeCount": p.active_count(),
    })
}

#[test]
fn fixtures_runner_scope_planner() {
    let fx = get_fixture("runner/scope_planner.json", "bt.runner.scope_planner");
    use richer_backtest::parallel_plan::*;

    let mut scope_results = Vec::new();
    for c in fx["input"]["scopeCases"].as_array().unwrap() {
        let exp_id = c["experimentId"].as_str().unwrap_or("");
        let config = if c["config"].is_null() {
            None
        } else {
            Some(decode_input(&c["config"]))
        };
        let sc = compute_task_scope(exp_id, config.as_ref());
        let mut value = Map::new();
        value.insert("scope".into(), json!(sc.scope));
        value.insert("freezable".into(), json!(sc.freezable));
        if sc.scope.starts_with("win-") {
            let bt = c["config"]["backtest"].clone();
            let s = richer_backtest::time_iso::js_date_value_ms(Some(&decode_input(&bt["startTime"])));
            let e = richer_backtest::time_iso::js_date_value_ms(Some(&decode_input(&bt["endTime"])));
            let ws = window_scope_key(s, e).unwrap();
            let eng = richer_backtest::tick_cache::codec::build_window_cache_scope_key(s, e)
                .unwrap_or_default();
            value.insert("windowScopeKey".into(), json!(ws));
            value.insert("engineWindowCacheScopeKey".into(), json!(eng));
        }
        scope_results.push(json!({"label": c["label"], "ok": true, "value": Value::Object(value)}));
    }
    let mut build_keys = Vec::new();
    for c in fx["input"]["keyCases"].as_array().unwrap() {
        let kind = c["kind"].as_str().unwrap();
        if kind == "window" {
            let s = c["startMs"].as_f64().unwrap();
            let e = c["endMs"].as_f64().unwrap();
            build_keys.push(json!({
                "kind": kind,
                "label": c["label"],
                "out": {
                    "planner": window_scope_key(s, e).unwrap(),
                    "engine": richer_backtest::tick_cache::codec::build_window_cache_scope_key(s, e).unwrap(),
                }
            }));
        } else {
            let id = c["id"].as_str().unwrap();
            build_keys.push(json!({
                "kind": kind,
                "label": c["label"],
                "out": {"engine": richer_backtest::tick_cache::codec::build_case_cache_scope_key(id)}
            }));
        }
    }
    let mut planner_results = Vec::new();
    for sc in fx["input"]["plannerScenarios"].as_array().unwrap() {
        let name = sc["name"].as_str().unwrap();
        let mode_str = sc["mode"].as_str().unwrap();
        let mode = match FrozenMode::parse(mode_str) {
            Ok(m) => m,
            Err(e) => {
                planner_results.push(json!({
                    "name": name, "ok": false, "error": throw_v("Error", &e), "steps": []
                }));
                continue;
            }
        };
        let tasks_in = sc["tasks"].as_array().unwrap();
        let raw: Vec<RawTask> = tasks_in
            .iter()
            .map(|t| {
                RawTask {
                    id: t["id"].as_str().unwrap_or(""),
                    scope: t["scope"].as_str().unwrap_or(""),
                    freezable: t.get("freezable").and_then(|v| v.as_bool()).unwrap_or(true),
                }
            })
            .collect();
        let mut p = Planner::new(&raw, mode);
        let mut steps_out = Vec::new();
        for st in sc["steps"].as_array().unwrap() {
            let op = st["op"].as_str().unwrap();
            let (value, ok, err): (Value, bool, Option<String>) = match op {
                "startNext" => match p.next_runnable() {
                    Some(r) => {
                        let id = p.tasks[r.task_index].id.clone();
                        p.on_start(r.task_index, r.frozen).unwrap();
                        (json!({"started": id, "frozen": r.frozen}), true, None)
                    }
                    None => (Value::Null, true, None),
                },
                "next" => match p.next_runnable() {
                    Some(r) => (
                        json!({"taskId": p.tasks[r.task_index].id, "frozen": r.frozen}),
                        true,
                        None,
                    ),
                    None => (Value::Null, true, None),
                },
                "startTask" => {
                    let tid = st["taskId"].as_str().unwrap();
                    let idx = p.tasks.iter().position(|t| t.id == tid).unwrap();
                    let frozen = st["frozen"].as_bool().unwrap_or(false);
                    match p.on_start(idx, frozen) {
                        Ok(()) => (
                            json!({"taskId": tid, "status": "running", "frozen": p.tasks[idx].frozen}),
                            true,
                            None,
                        ),
                        Err(e) => (Value::Null, false, Some(e)),
                    }
                }
                "finish" => {
                    let tid = st["taskId"].as_str().unwrap();
                    let idx = p.tasks.iter().position(|t| t.id == tid).unwrap();
                    let ok_in = st["ok"].as_bool().unwrap_or(false);
                    match p.on_finish(idx, ok_in) {
                        Ok(()) => (
                            json!({
                                "taskId": tid,
                                "status": "done",
                                "ok": p.tasks[idx].ok,
                                "frozen": p.tasks[idx].frozen,
                            }),
                            true,
                            None,
                        ),
                        Err(e) => (Value::Null, false, Some(e)),
                    }
                }
                "state" => (planner_state(&p), true, None),
                other => panic!("unknown planner step op {}", other),
            };
            if ok {
                steps_out.push(json!({"op": op, "value": value, "ok": true}));
            } else {
                steps_out.push(json!({
                    "op": op,
                    "ok": false,
                    "error": throw_v("Error", &err.unwrap_or_default()),
                }));
            }
        }
        let final_state = planner_state(&p);
        planner_results.push(json!({
            "name": name,
            "ok": true,
            "mode": mode_str,
            "steps": steps_out,
            "final": final_state,
        }));
    }
    let actual = json!({
        "scopeResults": scope_results,
        "buildKeys": build_keys,
        "plannerResults": planner_results,
    });
    assert_matches(&actual, &fx["expected"], "bt.runner.scope_planner");
}

// ── hourly_stats.pure parity ──

fn decode_by_hour_tokens(v: &Value) -> richer_backtest::stats::hourly_pure::TokensByHour {
    let mut out = richer_backtest::stats::hourly_pure::TokensByHour::default();
    for pair in v.as_array().unwrap() {
        let h = pair[0].as_f64().unwrap();
        let entries: Vec<(String, f64)> = pair[1]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                (
                    e[0].as_str().unwrap().to_string(),
                    e[1].as_f64().unwrap(),
                )
            })
            .collect();
        out.buckets.push((
            h,
            richer_backtest::stats::hourly_pure::HourPlatformCounts { entries },
        ));
    }
    out
}

fn decode_by_hour_grads(v: &Value) -> richer_backtest::stats::hourly_pure::GradsByHour {
    let mut out = richer_backtest::stats::hourly_pure::GradsByHour::default();
    for pair in v.as_array().unwrap() {
        let h = pair[0].as_f64().unwrap();
        let entries: Vec<(String, richer_backtest::stats::hourly_pure::GradCounts)> = pair[1]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| {
                (
                    e[0].as_str().unwrap().to_string(),
                    richer_backtest::stats::hourly_pure::GradCounts {
                        total: e[1]["total"].as_f64().unwrap(),
                        discovered: e[1]["discovered"].as_f64().unwrap(),
                    },
                )
            })
            .collect();
        out.buckets.push((
            h,
            richer_backtest::stats::hourly_pure::HourPlatformGrad { entries },
        ));
    }
    out
}

fn encode_hour_point(p: &richer_backtest::stats::hourly_pure::HourPoint) -> Value {
    let cell = |c: &richer_backtest::stats::hourly_pure::HourCell| {
        json!({
            "newTokens": num_v(c.new_tokens),
            "gradTotal": c.grad_total.map(num_v).unwrap_or(Value::Null),
            "gradDiscovered": c.grad_discovered.map(num_v).unwrap_or(Value::Null),
        })
    };
    let mut platforms = Map::new();
    for (k, c) in &p.platforms {
        platforms.insert(k.clone(), cell(c));
    }
    let mut heat = Map::new();
    for (k, h) in &p.heat {
        heat.insert(k.clone(), h.map(|s| json!(s)).unwrap_or(Value::Null));
    }
    json!({
        "hourStart": p.hour_start,
        "platforms": Value::Object(platforms),
        "total": cell(&p.total),
        "heat": Value::Object(heat),
    })
}

fn decode_hour_points(v: &Value) -> Vec<richer_backtest::stats::hourly_pure::HourPoint> {
    use richer_backtest::stats::hourly_pure::*;
    v.as_array()
        .unwrap()
        .iter()
        .map(|h| {
            let hs = h["hourStart"].as_str().unwrap();
            let mut platforms = Vec::new();
            if let Some(obj) = h["platforms"].as_object() {
                for (k, c) in obj {
                    platforms.push((
                        k.clone(),
                        HourCell {
                            new_tokens: c["newTokens"].as_f64().unwrap_or(0.0),
                            grad_total: c["gradTotal"].as_f64(),
                            grad_discovered: c["gradDiscovered"].as_f64(),
                        },
                    ));
                }
            }
            let total = HourCell {
                new_tokens: h["total"]["newTokens"].as_f64().unwrap_or(0.0),
                grad_total: h["total"]["gradTotal"].as_f64(),
                grad_discovered: h["total"]["gradDiscovered"].as_f64(),
            };
            let mut heat: Vec<(String, Option<&'static str>)> = Vec::new();
            if let Some(obj) = h["heat"].as_object() {
                for (k, v) in obj {
                    let label = match v.as_str() {
                        Some("hot") => Some("hot"),
                        Some("active") => Some("active"),
                        Some("calm") => Some("calm"),
                        Some("cold") => Some("cold"),
                        _ => None,
                    };
                    heat.push((k.clone(), label));
                }
            }
            HourPoint {
                hour_start: hs.to_string(),
                hour_ms: time_ms(hs),
                platforms,
                total,
                heat,
            }
        })
        .collect()
}

fn time_ms(iso: &str) -> f64 {
    richer_backtest::time_iso::js_date_parse_ms(iso)
}

#[test]
fn fixtures_hourly_stats_pure() {
    use richer_backtest::stats::hourly_pure::*;
    let fx = get_fixture("hourly/hourly_stats.json", "bt.hourly_stats.pure");
    let inp = &fx["input"];
    let exp = &fx["expected"];

    // constants (checked separately)
    assert_eq!(
        exp["constants"]["PLATFORMS"],
        json!(["fourmeme", "flap", "gang"])
    );
    assert_eq!(exp["constants"]["HOUR_MS"], json!(HOUR_MS as i64));
    assert_eq!(exp["constants"]["GRAD_CHUNK_MS"], json!(GRAD_CHUNK_MS as i64));
    assert_eq!(exp["constants"]["GRAD_WEIGHT"], json!(5));

    // expandPlatforms
    let mut ep = Vec::new();
    for (i, c) in inp["expandPlatforms"].as_array().unwrap().iter().enumerate() {
        let raw = if is_js_undefined(c) {
            None
        } else {
            c.as_str()
        };
        let val = expand_platforms(raw);
        let exp_c = &exp["expandPlatforms"][i];
        let actual_val: Vec<&str> = val.clone();
        let raw_out = if is_js_undefined(&exp_c["raw"]) {
            Value::Null
        } else {
            exp_c["raw"].clone()
        };
        // compare raw/value without re-encoding undefined
        let mut item = Map::new();
        item.insert("raw".into(), raw_out);
        item.insert("value".into(), json!(actual_val));
        ep.push(Value::Object(item));
    }
    // compare values only (raw undefined handled separately)
    let exp_values: Vec<Value> = exp["expandPlatforms"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["value"].clone())
        .collect();
    let act_values: Vec<Value> = ep.iter().map(|e| e["value"].clone()).collect();
    assert_matches(&Value::Array(act_values), &Value::Array(exp_values), "expandPlatforms");

    // computeHeatLabel
    let mut heat_out = Vec::new();
    for c in inp["computeHeatLabel"].as_array().unwrap() {
        let scope = c["scope"].as_str().unwrap();
        let nt = if c["newTokens"].is_null() {
            None
        } else {
            Some(c["newTokens"].as_f64().unwrap_or(0.0))
        };
        let gt = if c["gradTotal"].is_null() {
            None
        } else {
            Some(c["gradTotal"].as_f64().unwrap_or(0.0))
        };
        let val = compute_heat_label(scope, nt, gt);
        heat_out.push(json!({"scope": scope, "newTokens": c["newTokens"], "gradTotal": c["gradTotal"], "value": val}));
    }
    assert_matches(
        &Value::Array(heat_out),
        &exp["computeHeatLabel"],
        "computeHeatLabel",
    );

    // bucketTokensByHour
    let mut tok_out = Vec::new();
    for c in inp["bucketTokensByHour"].as_array().unwrap() {
        let rows: Vec<TokenHourRow> = c["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| TokenHourRow {
                platform: if r["platform"].is_string() {
                    r["platform"].as_str().map(|s| s.to_string())
                } else {
                    None
                },
                discovered_at: if r["discovered_at"].is_string() {
                    r["discovered_at"].as_str().map(|s| s.to_string())
                } else {
                    None
                },
            })
            .collect();
        let (by, skipped) = bucket_tokens_by_hour(&rows);
        let arr: Vec<Value> = by
            .buckets
            .iter()
            .map(|(h, pc)| {
                json!([
                    num_v(*h),
                    pc.entries.iter().map(|(p, n)| json!([p, num_v(*n)])).collect::<Vec<_>>()
                ])
            })
            .collect();
        tok_out.push(json!({
            "label": c["label"],
            "byHour": arr,
            "skippedNull": skipped,
        }));
    }
    assert_matches(
        &Value::Array(tok_out),
        &exp["bucketTokensByHour"],
        "bucketTokensByHour",
    );

    // bucketGraduationsByHour
    let mut grad_out = Vec::new();
    for c in inp["bucketGraduationsByHour"].as_array().unwrap() {
        let rows: Vec<GradHourRow> = c["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| GradHourRow {
                platform: if r["platform"].is_string() {
                    r["platform"].as_str().map(|s| s.to_string())
                } else {
                    None
                },
                token_address: r["token_address"].as_str().map(|s| s.to_string()),
                block_time: if r["block_time"].is_string() {
                    r["block_time"].as_str().map(|s| s.to_string())
                } else {
                    None
                },
            })
            .collect();
        let set: HashSet<String> = c["discoveredSet"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.to_string()))
            .collect();
        let (by, unplaced) = bucket_graduations_by_hour(&rows, &set);
        let arr: Vec<Value> = by
            .buckets
            .iter()
            .map(|(h, pg)| {
                json!([
                    num_v(*h),
                    pg.entries
                        .iter()
                        .map(|(p, g)| json!([p, {"total": num_v(g.total), "discovered": num_v(g.discovered)}]))
                        .collect::<Vec<_>>()
                ])
            })
            .collect();
        grad_out.push(json!({"label": c["label"], "byHour": arr, "unplaced": unplaced}));
    }
    assert_matches(
        &Value::Array(grad_out),
        &exp["bucketGraduationsByHour"],
        "bucketGraduationsByHour",
    );

    // buildHourSeries
    let mut hs_out = Vec::new();
    for c in inp["buildHourSeries"].as_array().unwrap() {
        let tby = decode_by_hour_tokens(&c["tokensByHour"]);
        let gby = decode_by_hour_grads(&c["gradsByHour"]);
        let failed: Vec<String> = c["failed"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.to_string()))
            .collect();
        let pl: Option<Vec<String>> = c["platformList"].as_array().map(|a| {
            a.iter()
                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                .collect()
        });
        let hours = build_hour_series(
            c["startMs"].as_f64().unwrap(),
            c["endMs"].as_f64().unwrap(),
            &tby,
            &gby,
            &failed,
            pl.as_deref(),
        );
        hs_out.push(json!({
            "label": c["label"],
            "hours": hours.iter().map(encode_hour_point).collect::<Vec<_>>(),
        }));
    }
    assert_matches(&Value::Array(hs_out), &exp["buildHourSeries"], "buildHourSeries");

    // mergeHourBuckets
    let mut mb_out = Vec::new();
    for c in inp["mergeHourBuckets"].as_array().unwrap() {
        let hours = decode_hour_points(&c["hours"]);
        let gran = if c["granularityHours"].is_null() {
            None
        } else {
            c["granularityHours"].as_f64()
        };
        let merged = merge_hour_buckets(&hours, gran);
        mb_out.push(json!({
            "label": c["label"],
            "granularityHours": c["granularityHours"],
            "hours": merged.iter().map(encode_hour_point).collect::<Vec<_>>(),
        }));
    }
    assert_matches(&Value::Array(mb_out), &exp["mergeHourBuckets"], "mergeHourBuckets");

    // buildSummary
    let mut sum_out = Vec::new();
    for c in inp["buildSummary"].as_array().unwrap() {
        let hours = decode_hour_points(&c["hours"]);
        let platforms: Vec<String> = c["platforms"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str().map(|s| s.to_string()))
            .collect();
        let sum = build_summary(&hours, &platforms);
        let cell = |cell: &HourCell| {
            json!({
                "newTokens": num_v(cell.new_tokens),
                "gradTotal": cell.grad_total.map(num_v).unwrap_or(Value::Null),
                "gradDiscovered": cell.grad_discovered.map(num_v).unwrap_or(Value::Null),
            })
        };
        let mut agg = Map::new();
        for (k, v) in &sum.platforms {
            agg.insert(k.clone(), cell(v));
        }
        let mut hc = Map::new();
        for (k, v) in &sum.heat_counts {
            hc.insert(
                k.clone(),
                json!({"hot": v.hot, "active": v.active, "calm": v.calm, "cold": v.cold}),
            );
        }
        let peak = sum
            .peak_hour
            .as_ref()
            .map(|p| json!({"hourStart": p.hour_start, "score": num_v(p.score)}))
            .unwrap_or(Value::Null);
        sum_out.push(json!({
            "label": c["label"],
            "summary": {
                "platforms": Value::Object(agg),
                "total": cell(&sum.total),
                "heatCounts": Value::Object(hc),
                "peakHour": peak,
            }
        }));
    }
    assert_matches(&Value::Array(sum_out), &exp["buildSummary"], "buildSummary");

    // constants object compare (thresholds)
    let consts = json!({
        "PLATFORMS": PLATFORMS,
        "HOUR_MS": num_v(HOUR_MS),
        "GRAD_CHUNK_MS": num_v(GRAD_CHUNK_MS),
        "GRAD_WEIGHT": num_v(GRAD_WEIGHT),
        "HEAT_THRESHOLDS": {
            "fourmeme": {"hot": 150, "active": 60, "calm": 15},
            "flap": {"hot": 30, "active": 12, "calm": 4},
            "gang": {"hot": 15, "active": 6, "calm": 2},
            "total": {"hot": 180, "active": 70, "calm": 18},
        }
    });
    assert_matches(&consts, &exp["constants"], "hourly constants");
    let _ = (decode_time_noop, js_json::parse_json);
}


#[test]
fn fixtures_stats_experiment_and_round_pnl() {
    use richer_backtest::stats::pnl_fifo::*;
    use richer_backtest::stats::round_attribution::*;
    use richer_backtest::stats::StatsError;
    use richer_core::FixedClock;

    let file = "stats/stats.json";
    let clock = FixedClock::from_i64(1_798_101_460_316);

    for fid in ["bt.stats.experiment_empty", "bt.stats.get_trades_paging"] {
        let fx = get_fixture(file, fid);
        let mut results = Vec::new();
        for c in fx["input"]["cases"].as_array().unwrap() {
            let name = c["name"].as_str().unwrap();
            let mode = c["mode"].as_str().unwrap();
            let exp_id = c["experimentId"].as_str().unwrap_or("exp");
            if mode == "getTrades" {
                #[derive(Clone)]
                struct Rule {
                    times: usize,
                    message: String,
                    code: String,
                }
                struct FixtureRepo {
                    rows: Vec<JsonValue>,
                    rules: Vec<Rule>,
                    calls: Vec<Value>,
                    order_flags_ok: bool,
                }
                impl TradesRepository for FixtureRepo {
                    fn select_page(
                        &mut self,
                        experiment_id: &str,
                        offset: usize,
                        limit: usize,
                        order_created_at_asc: bool,
                        order_id_asc: bool,
                    ) -> TradesPage {
                        if !(order_created_at_asc && order_id_asc) {
                            self.order_flags_ok = false;
                        }
                        if let Some(r) = self.rules.iter_mut().find(|r| r.times > 0) {
                            r.times -= 1;
                            // JS current query shape (no id tie; divergence documented)
                            self.calls.push(json!({
                                "table": "trades",
                                "kind": "tradesSelect",
                                "ops": [
                                    ["select", "*", null],
                                    ["eq", "experiment_id", experiment_id],
                                    ["range", offset, offset + limit - 1],
                                    ["order", "created_at", {"ascending": true}],
                                ],
                                "outcome": "error",
                                "error": {"message": r.message, "code": r.code},
                            }));
                            return TradesPage {
                                data: vec![],
                                error: Some(TradesPageError {
                                    code: Some(r.code.clone()),
                                    message: r.message.clone(),
                                }),
                            };
                        }
                        let data: Vec<JsonValue> = if offset < self.rows.len() {
                            let end = (offset + limit).min(self.rows.len());
                            self.rows[offset..end].to_vec()
                        } else {
                            vec![]
                        };
                        self.calls.push(json!({
                            "table": "trades",
                            "kind": "tradesSelect",
                            "ops": [
                                ["select", "*", null],
                                ["eq", "experiment_id", experiment_id],
                                ["range", offset, offset + limit - 1],
                                ["order", "created_at", {"ascending": true}],
                            ],
                            "outcome": "ok",
                            "dataLength": data.len(),
                        }));
                        TradesPage { data, error: None }
                    }
                }
                let mut rules = Vec::new();
                for r in c["rules"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
                    if r["mode"].as_str() == Some("error") {
                        rules.push(Rule {
                            times: r["times"].as_u64().unwrap_or(1) as usize,
                            message: r["error"]["message"].as_str().unwrap_or("").to_string(),
                            code: r["error"]["code"].as_str().unwrap_or("").to_string(),
                        });
                    }
                }
                let rows: Vec<JsonValue> = c["trades"]
                    .as_array()
                    .map(|a| a.iter().map(decode_input).collect())
                    .unwrap_or_default();
                let mut repo = FixtureRepo {
                    rows,
                    rules,
                    calls: Vec::new(),
                    order_flags_ok: true,
                };
                let out = match get_trades(&mut repo, exp_id) {
                    Ok(rows) => {
                        let ids: Vec<JsonValue> = rows
                            .iter()
                            .map(|r| r.get("id").cloned().unwrap_or(JsonValue::Null))
                            .collect();
                        let ids_json = JsonValue::Array(ids).stringify();
                        let ids_sha = sha256_hex(ids_json.as_bytes());
                        let first = rows.first().map(encode_json).unwrap_or(Value::Null);
                        let last = rows.last().map(encode_json).unwrap_or(Value::Null);
                        let mut m = Map::new();
                        m.insert("rowCount".into(), num_v(rows.len() as f64));
                        m.insert("idsSha256".into(), json!(ids_sha));
                        m.insert("firstRow".into(), first);
                        m.insert("lastRow".into(), last);
                        if rows.len() <= 20 {
                            m.insert(
                                "rows".into(),
                                Value::Array(rows.iter().map(encode_json).collect()),
                            );
                        }
                        json!({"ok": true, "value": Value::Object(m)})
                    }
                    Err(e) => json!({"ok": false, "error": throw_v("Error", &e.0)}),
                };
                assert!(repo.order_flags_ok, "repository must request (created_at asc, id asc)");
                results.push(json!({
                    "name": name,
                    "mode": mode,
                    "out": out,
                    "queries": repo.calls,
                }));
            } else {
                let console_errors: Vec<String>;
                let out;
                if let Some(msg) = c.get("getTradesThrows").and_then(|v| v.as_str()) {
                    struct ThrowSource(String);
                    impl TradesSource for ThrowSource {
                        fn get_trades(&mut self, _exp: &str) -> Result<Vec<JsonValue>, StatsError> {
                            Err(StatsError::new(self.0.clone()))
                        }
                    }
                    let mut src = ThrowSource(msg.to_string());
                    match calculate_experiment_stats_with_source(&mut src, exp_id, &clock) {
                        Ok(st) => {
                            out = json!({"ok": true, "value": encode_stats(&st)});
                            console_errors = vec![];
                        }
                        Err(e) => {
                            out = json!({"ok": false, "error": throw_v("Error", &e.0)});
                            console_errors = vec![format_calculate_console_error(exp_id, "Error", &e.0)];
                        }
                    }
                } else {
                    struct RowsSource(Vec<JsonValue>);
                    impl TradesSource for RowsSource {
                        fn get_trades(&mut self, _exp: &str) -> Result<Vec<JsonValue>, StatsError> {
                            Ok(self.0.clone())
                        }
                    }
                    let rows: Vec<JsonValue> = c["rows"]
                        .as_array()
                        .map(|a| a.iter().map(decode_input).collect())
                        .unwrap_or_default();
                    let mut src = RowsSource(rows);
                    match calculate_experiment_stats_with_source(&mut src, exp_id, &clock) {
                        Ok(st) => {
                            out = json!({"ok": true, "value": encode_stats(&st)});
                            console_errors = vec![];
                        }
                        Err(e) => {
                            out = json!({"ok": false, "error": throw_v("Error", &e.0)});
                            console_errors = vec![format_calculate_console_error(exp_id, "Error", &e.0)];
                        }
                    }
                }
                results.push(json!({
                    "name": name,
                    "mode": mode,
                    "out": out,
                    "consoleErrors": console_errors,
                }));
            }
        }
        let actual = json!({"results": results});
        // paging query divergence: for get_trades in JS current shape queries omit id tie;
        // our FixtureRepo logs JS-shaped query while asserting order_id_asc separately.
        assert_matches(&actual, &fx["expected"], fid);
    }

    // round_pnl
    let fx = get_fixture(file, "bt.round_pnl");
    let mut round_results = Vec::new();
    for c in fx["input"]["roundCases"].as_array().unwrap() {
        let label = c["label"].as_str().unwrap();
        let classify_kind = c["classify"].as_str().unwrap_or("unknown");
        let seq = std::cell::Cell::new(0usize);
        let mut classify = |_t: &JsonValue| -> Option<BuyClass> {
            match classify_kind {
                "byRoundNo" => {
                    let n = seq.get();
                    seq.set(n + 1);
                    Some(BuyClass {
                        type_: if n == 0 { "first".into() } else { "reentry".into() },
                        sym: None,
                    })
                }
                "allNull" => None,
                "constant" => Some(BuyClass {
                    type_: c["type"].as_str().unwrap_or("T").to_string(),
                    sym: c.get("sym").and_then(|v| v.as_str()).map(|s| JsonValue::String(s.to_string())),
                }),
                _ => Some(BuyClass { type_: "unknown".into(), sym: None }),
            }
        };
        let trades: Vec<JsonValue> = c["trades"]
            .as_array()
            .unwrap()
            .iter()
            .map(decode_input)
            .collect();
        let mine = attribute_rounds(&trades, &mut classify);
        let addr = JsonValue::String(c["tokenAddress"].as_str().unwrap_or("T").to_string());
        let official = calculate_token_pnl(&addr, &trades);
        let off_pnl = official
            .as_ref()
            .map(|o| o.total_received + o.remaining_cost - o.total_spent)
            .unwrap_or(0.0);
        let rounds: Vec<Value> = mine
            .rounds
            .iter()
            .map(|r| {
                let mut m = Map::new();
                m.insert("type".into(), json!(r.type_));
                if let Some(sym) = &r.sym {
                    if sym.truthy() {
                        m.insert("sym".into(), encode_json(sym));
                    }
                }
                m.insert("cost".into(), num_v(r.cost));
                m.insert("received".into(), num_v(r.received));
                m.insert("soldCost".into(), num_v(r.sold_cost));
                m.insert("remainingCost".into(), num_v(r.remaining_cost));
                m.insert("pnl".into(), num_v(r.pnl));
                m.insert("roiPct".into(), num_v(r.roi_pct));
                Value::Object(m)
            })
            .collect();
        let official_json = official
            .as_ref()
            .map(|o| {
                json!({
                    "returnRate": num_v(o.return_rate),
                    "totalSpent": num_v(o.total_spent),
                    "totalReceived": num_v(o.total_received),
                    "remainingCost": num_v(o.remaining_cost),
                })
            })
            .unwrap_or(Value::Null);
        round_results.push(json!({
            "label": label,
            "ok": true,
            "value": {
                "rounds": rounds,
                "tokenPnl": num_v(mine.token_pnl),
                "spent": num_v(mine.spent),
                "received": num_v(mine.received),
                "remainingCost": num_v(mine.remaining_cost),
            },
            "official": official_json,
            "officialPnl": num_v(off_pnl),
            "diff": num_v(mine.token_pnl - off_pnl),
            "reconcileThrows": (mine.token_pnl - off_pnl).abs() > EPS,
        }));
    }
    let mut attr_results = Vec::new();
    for c in fx["input"]["attributeExperimentCases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let exp_id = c["expId"].as_str().unwrap();
        let trades: Vec<JsonValue> = c["trades"]
            .as_array()
            .unwrap()
            .iter()
            .map(decode_input)
            .collect();
        let signals: Vec<JsonValue> = c["signals"]
            .as_array()
            .unwrap()
            .iter()
            .map(decode_input)
            .collect();
        match attribute_experiment(exp_id, &trades, &signals) {
            Ok(r) => {
                let by_type: Vec<Value> = r
                    .by_type
                    .iter()
                    .map(|(k, a)| {
                        json!([k, {
                            "n": num_v(a.n as f64),
                            "w": num_v(a.w as f64),
                            "pnl": num_v(a.pnl),
                            "cost": num_v(a.cost),
                            "rois": a.rois.iter().map(|x| num_v(*x)).collect::<Vec<_>>(),
                        }])
                    })
                    .collect();
                let per_token: Vec<Value> = r
                    .per_token
                    .iter()
                    .map(|(a, p)| json!({"addr": encode_json(a), "pnl": num_v(*p)}))
                    .collect();
                let st = r.st;
                let printed: Vec<String> = if let Some(title) = c["printTableTitle"].as_str() {
                    format_type_table_lines(title, &r.by_type)
                } else {
                    vec![]
                };
                attr_results.push(json!({
                    "name": name,
                    "ok": true,
                    "value": {
                        "byType": by_type,
                        "perToken": per_token,
                        "st": {
                            "totalTokens": num_v(st.total_tokens as f64),
                            "profitCount": num_v(st.profit_count as f64),
                            "lossCount": num_v(st.loss_count as f64),
                            "winRate": num_v(st.win_rate),
                            "totalReturn": num_v(st.total_return),
                            "bnbChange": num_v(st.bnb_change),
                            "totalSpent": num_v(st.total_spent),
                            "totalReceived": num_v(st.total_received),
                        },
                        "unmatched": r.unmatched,
                    },
                    "printedLines": printed,
                }));
            }
            Err(e) => {
                attr_results.push(json!({
                    "name": name,
                    "ok": false,
                    "error": throw_v("Error", &e.0),
                    "printedLines": [],
                }));
            }
        }
    }
    let actual = json!({
        "roundResults": round_results,
        "attributeExperimentResults": attr_results,
    });
    let mut exp_partial = fx["expected"].clone();
    // CLI DB queries belong to richer-cli (not implemented in this pure slice); drop for comparison.
    if let Some(arr) = exp_partial
        .get_mut("attributeExperimentResults")
        .and_then(|v| v.as_array_mut())
    {
        for r in arr {
            if let Some(obj) = r.as_object_mut() {
                obj.remove("queries");
            }
        }
    }
    assert_matches(&actual, &exp_partial, "bt.round_pnl");
}

fn encode_stats(st: &richer_backtest::stats::pnl_fifo::ExperimentStats) -> Value {
    json!({
        "tokenCount": num_v(st.token_count as f64),
        "profitCount": num_v(st.profit_count as f64),
        "lossCount": num_v(st.loss_count as f64),
        "winRate": num_v(st.win_rate),
        "totalReturn": num_v(st.total_return),
        "bnbChange": num_v(st.bnb_change),
        "totalSpent": num_v(st.total_spent),
        "totalReceived": num_v(st.total_received),
        "calculatedAt": st.calculated_at,
    })
}

// ── write_buffer parity ──

fn opt_field(obj: &serde_json::Map<String, Value>, key: &str) -> Option<JsonValue> {
    match obj.get(key) {
        None => None,
        Some(v) if is_js_undefined(v) => None,
        Some(v) => Some(decode_input(v)),
    }
}

fn resolve_opts_from_json(opts: Option<&Value>) -> richer_backtest::write_buffer::WriteBufferOptions {
    use richer_backtest::write_buffer::WriteBufferOptions;
    match opts {
        Some(Value::Object(m)) => WriteBufferOptions::resolve(
            opt_field(m, "dbWriteMaxAttempts").as_ref(),
            opt_field(m, "dbWriteRetryBaseMs").as_ref(),
            opt_field(m, "signalUpdateConcurrency").as_ref(),
        ),
        _ => WriteBufferOptions::resolve(None, None, None),
    }
}

#[derive(Clone)]
struct WbRule {
    kind: Option<String>,
    table: Option<String>,
    call_index: Option<usize>,
    record_id: Option<Value>,
    signal_id: Option<Value>,
    token_address: Option<String>,
    mode: String,
    error: Value,
    times: Option<usize>,
    used: usize,
}

struct WbFixtureSink {
    rules: Mutex<Vec<WbRule>>,
    table_counts: Mutex<std::collections::HashMap<String, usize>>,
    calls: Mutex<Vec<Value>>,
    writes: Mutex<Vec<Value>>,
    gate: Mutex<bool>,
    gate_cv: std::sync::Condvar,
    update_active: AtomicUsize,
    max_update_active: AtomicUsize,
}

impl WbFixtureSink {
    fn new(errors: &[Value]) -> Self {
        let rules = errors
            .iter()
            .map(|r| WbRule {
                kind: r.get("kind").and_then(|v| v.as_str()).map(|s| s.to_string()),
                table: r.get("table").and_then(|v| v.as_str()).map(|s| s.to_string()),
                call_index: r.get("callIndex").and_then(|v| v.as_u64()).map(|n| n as usize),
                record_id: r.get("recordId").cloned(),
                signal_id: r.get("signalId").cloned(),
                token_address: r.get("tokenAddress").and_then(|v| v.as_str()).map(|s| s.to_string()),
                mode: r.get("mode").and_then(|v| v.as_str()).unwrap_or("error").to_string(),
                error: r.get("error").cloned().unwrap_or(json!({"message": "boom"})),
                times: r.get("times").and_then(|v| v.as_u64()).map(|n| n as usize),
                used: 0,
            })
            .collect();
        Self {
            rules: Mutex::new(rules),
            table_counts: Mutex::new(std::collections::HashMap::new()),
            calls: Mutex::new(Vec::new()),
            writes: Mutex::new(Vec::new()),
            gate: Mutex::new(true),
            gate_cv: std::sync::Condvar::new(),
            update_active: AtomicUsize::new(0),
            max_update_active: AtomicUsize::new(0),
        }
    }
    fn pause(&self) {
        *self.gate.lock().unwrap() = false;
    }
    fn resume(&self) {
        *self.gate.lock().unwrap() = true;
        self.gate_cv.notify_all();
    }
    fn wait_gate(&self) {
        let mut g = self.gate.lock().unwrap();
        while !*g {
            g = self.gate_cv.wait(g).unwrap();
        }
    }
    fn next_index(&self, kind: &str, table: &str) -> usize {
        let key = format!("{}|{}", kind, table);
        let mut m = self.table_counts.lock().unwrap();
        let n = m.get(&key).copied().unwrap_or(0) + 1;
        m.insert(key, n);
        n
    }
    fn find_rule(&self, kind: &str, table: &str, call_index: usize, rows: Option<&[JsonValue]>, eqs: Option<&[(String, JsonValue)]>) -> Option<(String, Value)> {
        let mut rules = self.rules.lock().unwrap();
        for r in rules.iter_mut() {
            if let Some(max) = r.times {
                if r.used >= max {
                    continue;
                }
            }
            if let Some(k) = &r.kind {
                if k != kind {
                    continue;
                }
            }
            if let Some(t) = &r.table {
                if t != table {
                    continue;
                }
            }
            if let Some(ci) = r.call_index {
                if ci != call_index {
                    continue;
                }
            }
            if let Some(rid) = &r.record_id {
                match rows {
                    Some(rows) if rows.len() == 1 => {
                        let id = rows[0].get("id").map(encode_json).unwrap_or(Value::Null);
                        if &id != rid {
                            continue;
                        }
                    }
                    _ => continue,
                }
            }
            if let Some(sid) = &r.signal_id {
                match eqs {
                    Some(eqs) if eqs.iter().any(|(c, v)| c == "id" && &encode_json(v) == sid) => {}
                    _ => continue,
                }
            }
            if let Some(tok) = &r.token_address {
                match eqs {
                    Some(eqs) if eqs.iter().any(|(c, v)| c == "token_address" && v.as_str() == Some(tok.as_str())) => {}
                    _ => continue,
                }
            }
            r.used += 1;
            return Some((r.mode.clone(), r.error.clone()));
        }
        None
    }
    fn db_error_from_json(err: &Value) -> richer_backtest::write_buffer::DbError {
        let message = err.get("message").and_then(|v| v.as_str()).unwrap_or("boom").to_string();
        let code = err.get("code").and_then(|v| v.as_str()).map(|s| s.to_string());
        let status = err.get("status").and_then(|v| v.as_f64()).unwrap_or(0.0);
        richer_backtest::write_buffer::DbError::full(message, code.as_deref(), Some(status))
    }
    fn do_call(&self, kind: &str, table: &str, payload: &Value, eqs: Option<Vec<(String, JsonValue)>>, rows: Option<Vec<JsonValue>>) -> Result<(), richer_backtest::write_buffer::DbError> {
        self.wait_gate();
        let call_index = self.next_index(kind, table);
        let rule = self.find_rule(kind, table, call_index, rows.as_deref(), eqs.as_deref());
        let mut rec = Map::new();
        rec.insert("kind".into(), json!(kind));
        rec.insert("table".into(), json!(table));
        rec.insert("callIndex".into(), json!(call_index));
        if let Some(rows) = &rows {
            rec.insert("rows".into(), Value::Array(rows.iter().map(encode_json).collect()));
        }
        if kind == "update" {
            rec.insert("payload".into(), payload.clone());
        }
        if let Some(eqs) = &eqs {
            rec.insert(
                "eqs".into(),
                Value::Array(
                    eqs.iter()
                        .map(|(k, v)| json!([k, encode_json(v)]))
                        .collect(),
                ),
            );
        }
        if let Some(r) = &rule {
            if r.0 == "throw" {
                rec.insert("outcome".into(), json!("throw"));
                rec.insert("error".into(), r.1.clone());
                self.calls.lock().unwrap().push(Value::Object(rec));
                return Err(Self::db_error_from_json(&r.1));
            }
            rec.insert("outcome".into(), json!("error"));
            rec.insert("error".into(), r.1.clone());
            self.calls.lock().unwrap().push(Value::Object(rec));
            return Err(Self::db_error_from_json(&r.1));
        }
        rec.insert("outcome".into(), json!("ok"));
        self.calls.lock().unwrap().push(Value::Object(rec));
        if kind == "insert" {
            self.writes.lock().unwrap().push(json!({
                "table": table,
                "op": "insert",
                "rows": rows.unwrap().iter().map(encode_json).collect::<Vec<_>>(),
            }));
        } else if kind == "update" {
            self.writes.lock().unwrap().push(json!({
                "table": table,
                "op": "update",
                "payload": payload,
                "eqs": eqs.unwrap().iter().map(|(k, v)| json!([k, encode_json(v)])).collect::<Vec<_>>(),
            }));
        } else if kind == "upsert" {
            self.writes.lock().unwrap().push(json!({
                "table": table,
                "op": "upsert",
                "rows": rows.unwrap().iter().map(encode_json).collect::<Vec<_>>(),
                "onConflict": payload,
            }));
        }
        Ok(())
    }
    fn bump_update(&self) {
        let a = self.update_active.fetch_add(1, Ordering::SeqCst) + 1;
        let mut p = self.max_update_active.load(Ordering::SeqCst);
        while a > p {
            match self.max_update_active.compare_exchange(p, a, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => break,
                Err(cur) => p = cur,
            }
        }
    }
}

impl richer_backtest::write_buffer::WriteSink for WbFixtureSink {
    fn insert(&self, table: &str, rows: &[JsonValue]) -> Result<(), richer_backtest::write_buffer::DbError> {
        let rows_json: Vec<Value> = rows.iter().map(|r| normalize_plain_json(r)).collect();
        let _ = &rows_json;
        self.do_call("insert", table, &Value::Null, None, Some(rows.to_vec()))
    }
    fn update_signal(&self, signal_id: &JsonValue, update_data: &JsonValue) -> Result<(), richer_backtest::write_buffer::DbError> {
        self.bump_update();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let eqs = vec![("id".to_string(), signal_id.clone())];
        let res = self.do_call(
            "update",
            "strategy_signals",
            &encode_json(update_data),
            Some(eqs),
            None,
        );
        self.update_active.fetch_sub(1, Ordering::SeqCst);
        res
    }
    fn update_token_status(
        &self,
        experiment_id: &JsonValue,
        token_address: &JsonValue,
        status: &JsonValue,
        updated_at: &str,
    ) -> Result<(), richer_backtest::write_buffer::DbError> {
        self.bump_update();
        std::thread::sleep(std::time::Duration::from_millis(3));
        let payload = json!({"status": encode_json(status), "updated_at": updated_at});
        let eqs = vec![
            ("experiment_id".to_string(), experiment_id.clone()),
            ("token_address".to_string(), token_address.clone()),
        ];
        let res = self.do_call("update", "experiment_tokens", &payload, Some(eqs), None);
        self.update_active.fetch_sub(1, Ordering::SeqCst);
        res
    }
    fn upsert(&self, table: &str, rows: &[JsonValue], on_conflict: &str) -> Result<(), richer_backtest::write_buffer::DbError> {
        self.do_call("upsert", table, &json!(on_conflict), None, Some(rows.to_vec()))
    }
}

/// Draft helper (unused) — placeholder to keep helper generic conversion explicit.
fn normalize_plain_json(_j: &JsonValue) -> Value {
    Value::Null
}

fn logs_json(logger: &richer_backtest::logging::RecordingLogger) -> Value {
    let mut info = Vec::new();
    let mut warn = Vec::new();
    let mut error = Vec::new();
    for (lvl, msg) in logger.messages() {
        match lvl {
            richer_backtest::logging::LogLevel::Info => info.push(msg),
            richer_backtest::logging::LogLevel::Warn => warn.push(msg),
            richer_backtest::logging::LogLevel::Error => error.push(msg),
            _ => {}
        }
    }
    json!({"info": info, "warn": warn, "error": error})
}

fn stats_json(st: &richer_backtest::write_buffer::WriteBufferStats) -> Value {
    encode_json(&st.to_json())
}

#[test]
fn fixtures_write_buffer_opts_and_retry_table() {
    use richer_backtest::runtime::RecordingSleeper;
    use richer_backtest::write_buffer::*;
    use richer_core::FixedClock;
    let file = "write-buffer/write_buffer.json";
    let clock = FixedClock::from_i64(1_798_101_460_316);

    // opts_coercion
    let fx = get_fixture(file, "bt.write_buffer.opts_coercion");
    let mut results = Vec::new();
    for c in fx["input"]["cases"].as_array().unwrap() {
        let opts_raw = c.get("opts");
        let resolved = resolve_opts_from_json(opts_raw);
        let mut rec = Map::new();
        rec.insert("label".into(), c["label"].clone());
        rec.insert("opts".into(), opts_raw.cloned().unwrap_or(json!({})));
        rec.insert("fields".into(), json!({
            "_dbWriteMaxAttempts": num_v(resolved.db_write_max_attempts as f64),
            "_dbWriteRetryBaseMs": num_v(resolved.db_write_retry_base_ms),
            "_signalUpdateConcurrency": num_v(resolved.signal_update_concurrency as f64),
        }));
        if let Some(pr) = c.get("probeRetry") {
            let logger = RecordingLogger::new();
            let sleeper = RecordingSleeper::new();
            let sink = WbFixtureSink::new(&[json!({
                "kind": "insert", "table": "strategy_signals", "times": 99,
                "mode": "error", "error": {"message": "fetch failed"}
            })]);
            let wb = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, resolved);
            wb.add_signal_insert(decode_input(&pr["row"]));
            let st = wb.flush("exp");
            let calls: Vec<Value> = sink
                .calls
                .lock()
                .unwrap()
                .iter()
                .map(|c| {
                    let mut m = Map::new();
                    for k in ["kind", "table", "callIndex", "outcome", "error"] {
                        if let Some(v) = c.get(k) {
                            m.insert(k.to_string(), v.clone());
                        }
                    }
                    Value::Object(m)
                })
                .collect();
            rec.insert("probeRetry".into(), json!({
                "stats": stats_json(&st),
                "callsCount": calls.len(),
                "calls": calls,
                "logs": logs_json(&logger),
                "timerDelays": sleeper.recorded().iter().map(|d| num_v(*d as f64)).collect::<Vec<_>>(),
            }));
        }
        results.push(Value::Object(rec));
    }
    assert_matches(
        &json!({"results": results}),
        &fx["expected"],
        "bt.write_buffer.opts_coercion",
    );

    // retry_table
    let fx = get_fixture(file, "bt.write_buffer.retry_table");
    let mut results = Vec::new();
    for c in fx["input"]["cases"].as_array().unwrap() {
        let logger = RecordingLogger::new();
        let sleeper = RecordingSleeper::new();
        let opts = resolve_opts_from_json(c.get("opts"));
        let mode = c.get("mode").and_then(|v| v.as_str()).unwrap_or("return");
        let err_in = &c["error"];
        let message = err_in.get("message").and_then(|v| v.as_str()).unwrap_or("err").to_string();
        let code_opt = err_in.get("code").and_then(|v| v.as_str()).map(|s| s.to_string());
        let status_opt = err_in.get("status").and_then(|v| v.as_f64());
        let res = db_call_with_retry(
            Some(&logger),
            &sleeper,
            &opts,
            "exp",
            "测试操作",
            "strategy_signals",
            || {
                let db_err = DbError::full(message.clone(), code_opt.as_deref(), status_opt);
                Err(db_err)
            },
        );
        let error_out: Value = if mode == "throw" {
            let code_v = match &code_opt {
                Some(c) => json!(c),
                None => json!({"$jsUndefined": true}),
            };
            let status_v = match status_opt {
                Some(s) => num_v(s),
                None => json!({"$jsUndefined": true}),
            };
            json!({"message": message, "code": code_v, "status": status_v})
        } else {
            err_in.clone()
        };
        let result = if res.ok {
            json!({"ok": true, "error": null, "attempts": num_v(res.attempts as f64)})
        } else {
            json!({"ok": false, "error": error_out, "attempts": num_v(res.attempts as f64)})
        };
        results.push(json!({
            "label": c["label"],
            "errorInput": err_in,
            "mode": mode,
            "opts": c.get("opts").cloned().unwrap_or(Value::Null),
            "result": result,
            "logs": logs_json(&logger),
            "timerDelays": sleeper.recorded().iter().map(|d| num_v(*d as f64)).collect::<Vec<_>>(),
        }));
    }
    assert_matches(
        &json!({"results": results}),
        &fx["expected"],
        "bt.write_buffer.retry_table",
    );
}

#[test]
fn fixtures_write_buffer_scenarios() {
    use richer_backtest::runtime::RecordingSleeper;
    use richer_backtest::write_buffer::*;
    use richer_core::FixedClock;
    let file = "write-buffer/write_buffer.json";
    let clock = FixedClock::from_i64(1_798_101_460_316);
    let scenario_ids = [
        "bt.write_buffer.queue_swap",
        "bt.write_buffer.meta_merge",
        "bt.write_buffer.batch_sizes",
        "bt.write_buffer.fail_downgrade",
        "bt.write_buffer.transient_exhausted",
        "bt.write_buffer.update_pool",
        "bt.write_buffer.token_status_order",
        "bt.write_buffer.empty_flush",
        "bt.write_buffer.do_flush_phase_order",
    ];
    for fid in scenario_ids {
        let fx = get_fixture(file, fid);
        let input = &fx["input"];
        let exp_id = input["experimentId"].as_str().unwrap_or("exp").to_string();
        let opts = resolve_opts_from_json(input.get("opts"));
        let errors: Vec<Value> = input
            .get("dbConfig")
            .and_then(|d| d.get("errors"))
            .and_then(|e| e.as_array())
            .cloned()
            .unwrap_or_default();
        let compact_rows = input.get("compactRows").and_then(|v| v.as_bool()).unwrap_or(false);
        let skip_add_actions = input.get("skipAddActions").and_then(|v| v.as_bool()).unwrap_or(false);
        let logger = RecordingLogger::new();
        let sleeper = RecordingSleeper::new();
        let sink = WbFixtureSink::new(&errors);
        let wb = BacktestWriteBuffer::new(&sink, Some(&logger), &clock, &sleeper, opts);
        let actions_out: Vec<Value> = std::thread::scope(|scope| {
            let mut actions_out: Vec<Value> = Vec::new();
            let mut flush_handles: Vec<(String, Option<std::thread::ScopedJoinHandle<WriteBufferStats>>)> = Vec::new();
            for (i, a) in input["actions"].as_array().unwrap().iter().enumerate() {
                let op = a["op"].as_str().unwrap_or("");
                match op {
                    "addSignalInsert" => {
                        wb.add_signal_insert(decode_input(&a["row"]));
                        if !skip_add_actions {
                            actions_out.push(json!({"i": i, "op": op, "pendingAfter": wb.pending_count()}));
                        }
                    }
                    "addTradeInsert" => {
                        wb.add_trade_insert(decode_input(&a["row"]));
                        if !skip_add_actions {
                            actions_out.push(json!({"i": i, "op": op, "pendingAfter": wb.pending_count()}));
                        }
                    }
                    "addSnapshotInsert" => {
                        wb.add_snapshot_insert(decode_input(&a["row"]));
                        if !skip_add_actions {
                            actions_out.push(json!({"i": i, "op": op, "pendingAfter": wb.pending_count()}));
                        }
                    }
                    "addTokenInsert" => {
                        wb.add_token_insert(decode_input(&a["row"]));
                        if !skip_add_actions {
                            actions_out.push(json!({"i": i, "op": op, "pendingAfter": wb.pending_count()}));
                        }
                    }
                    "addTokenStatusUpdate" => {
                        let e = &a["entry"];
                        wb.add_token_status_update(TokenStatusUpdate {
                            experiment_id: decode_input(&e["experimentId"]),
                            token_address: decode_input(&e["tokenAddress"]),
                            status: decode_input(&e["status"]),
                        });
                        if !skip_add_actions {
                            actions_out.push(json!({"i": i, "op": op, "pendingAfter": wb.pending_count()}));
                        }
                    }
                    "addSignalUpdate" => {
                        wb.add_signal_update(decode_input(&a["signalId"]), decode_input(&a["updateData"]));
                        if !skip_add_actions {
                            actions_out.push(json!({"i": i, "op": op, "pendingAfter": wb.pending_count()}));
                        }
                    }
                    "pause" => {
                        sink.pause();
                        actions_out.push(json!({"i": i, "op": op}));
                    }
                    "resume" => {
                        sink.resume();
                        actions_out.push(json!({"i": i, "op": op}));
                    }
                    "startFlush" => {
                        let tag = a["tag"].as_str().map(|s| s.to_string()).unwrap_or_else(|| format!("f{}", i));
                        let e = a["experimentId"].as_str().map(|s| s.to_string()).unwrap_or_else(|| exp_id.clone());
                        let wb_ref = &wb;
                        let handle = scope.spawn(move || wb_ref.flush(&e));
                        // Give the spawned flush time to swap (or wait on the gate before swapping).
                        std::thread::sleep(std::time::Duration::from_millis(50));
                        actions_out.push(json!({
                            "i": i,
                            "op": op,
                            "tag": tag,
                            "pendingAfterSwap": wb.pending_count(),
                            "flushChainActive": wb.is_flushing(),
                        }));
                        flush_handles.push((tag, Some(handle)));
                    }
                    "awaitFlush" => {
                        let tag = a["tag"].as_str().unwrap_or("").to_string();
                        let idx = flush_handles.iter().position(|(t, h)| *t == tag && h.is_some()).unwrap();
                        let h = flush_handles[idx].1.take().unwrap();
                        let st = h.join().unwrap_or_else(|_| panic!("flush thread panicked"));
                        let st_json = stats_json(&st);
                        let mut m = Map::new();
                        m.insert("i".into(), json!(i));
                        m.insert("op".into(), json!(op));
                        m.insert("tag".into(), json!(tag));
                        m.insert("ok".into(), json!(true));
                        m.insert("stats".into(), st_json);
                        actions_out.push(Value::Object(m));
                    }
                    "flush" => {
                        let e = a["experimentId"].as_str().map(|s| s.to_string()).unwrap_or_else(|| exp_id.clone());
                        let st = wb.flush(&e);
                        actions_out.push(json!({
                            "i": i, "op": op, "ok": true, "stats": stats_json(&st)
                        }));
                    }
                    "inspect" => {
                        actions_out.push(json!({
                            "i": i, "op": op, "state": encode_json(&wb.snapshot_json())
                        }));
                    }
                    other => panic!("unknown write_buffer action {}", other),
                }
            }
            actions_out
        });
        let compact = |mut v: Vec<Value>| -> Vec<Value> {
            if !compact_rows {
                return v;
            }
            for item in v.iter_mut() {
                for key in ["rows"] {
                    if let Some(rows) = item.get(key).and_then(|r| r.as_array()) {
                        if rows.len() > 2 {
                            let new_rows = json!({
                                "rowCount": rows.len(),
                                "firstRow": rows[0],
                                "lastRow": rows[rows.len() - 1],
                            });
                            if let Some(obj) = item.as_object_mut() {
                                obj.insert(key.to_string(), new_rows);
                            }
                        }
                    }
                }
            }
            v
        };
        let calls = compact(sink.calls.lock().unwrap().clone());
        let writes = compact(sink.writes.lock().unwrap().clone());
        let mut actual = json!({
            "actions": actions_out,
            "finalState": encode_json(&wb.snapshot_json()),
            "calls": calls,
            "writes": writes,
            "updatePool": {"maxUpdateActive": num_v(sink.max_update_active.load(Ordering::SeqCst) as f64)},
            "logs": logs_json(&logger),
            "timerDelays": sleeper.recorded().iter().map(|d| num_v(*d as f64)).collect::<Vec<_>>(),
        });
        let mut expected = fx["expected"].clone();
        // WB-OQ-4: concurrent signal-update completion order is not deterministic.
        // Normalize only signal-update calls/writes (preserving phase positions and
        // all other call ordering): strip concurrency-dependent callIndex and sort.
        let normalize_update_order = |v: &mut Value, kind_key: &str| {
            if let Some(arr) = v.as_array_mut() {
                let is_sig_update = |item: &Value| -> bool {
                    if kind_key == "calls" {
                        item.get("kind").and_then(|x| x.as_str()) == Some("update")
                            && item.get("table").and_then(|x| x.as_str()) == Some("strategy_signals")
                    } else {
                        item.get("op").and_then(|x| x.as_str()) == Some("update")
                            && item.get("table").and_then(|x| x.as_str()) == Some("strategy_signals")
                    }
                };
                let positions: Vec<usize> = arr
                    .iter()
                    .enumerate()
                    .filter(|(_, it)| is_sig_update(it))
                    .map(|(i, _)| i)
                    .collect();
                if positions.len() > 1 {
                    let mut items: Vec<Value> = positions
                        .iter()
                        .map(|&i| {
                            let mut it = arr[i].clone();
                            if let Some(obj) = it.as_object_mut() {
                                obj.remove("callIndex");
                            }
                            it
                        })
                        .collect();
                    items.sort_by_key(|x| x.to_string());
                    for (pos, item) in positions.into_iter().zip(items.into_iter()) {
                        arr[pos] = item;
                    }
                }
            }
        };
        // Phase-2 table inserts run concurrently in Rust (JS Promise.all): the
        // interleaving across trades / portfolio_snapshots / experiment_tokens
        // is timing-dependent. Canonicalize each contiguous phase-2 insert run
        // by (table, per-table callIndex) on both sides, preserving phase
        // boundaries (all inserts before updates before token-status updates)
        // and per-table batch order.
        let normalize_phase2_inserts = |v: &mut Value, is_calls: bool| {
            if let Some(arr) = v.as_array_mut() {
                let is_p2_insert = |item: &Value| -> bool {
                    let op_key = if is_calls { "kind" } else { "op" };
                    item.get(op_key).and_then(|x| x.as_str()) == Some("insert")
                        && item.get("table").and_then(|x| x.as_str()) != Some("strategy_signals")
                };
                let mut i = 0usize;
                while i < arr.len() {
                    if !is_p2_insert(&arr[i]) {
                        i += 1;
                        continue;
                    }
                    let mut j = i;
                    while j < arr.len() && is_p2_insert(&arr[j]) {
                        j += 1;
                    }
                    if j - i > 1 {
                        let mut items: Vec<(String, i64, usize, Value)> = arr[i..j]
                            .iter()
                            .enumerate()
                            .map(|(pos, item)| {
                                let table = item
                                    .get("table")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("")
                                    .to_string();
                                let ci = item
                                    .get("callIndex")
                                    .and_then(|x| x.as_u64())
                                    .map(|n| n as i64)
                                    .unwrap_or(0);
                                (table, ci, pos, item.clone())
                            })
                            .collect();
                        items.sort_by(|a, b| {
                            (a.0.as_str(), a.1, a.2).cmp(&(b.0.as_str(), b.1, b.2))
                        });
                        for (offset, (_, _, _, item)) in items.into_iter().enumerate() {
                            arr[i + offset] = item;
                        }
                    }
                    i = j;
                }
            }
        };
        if let Some(aobj) = actual.as_object_mut() {
            if let Some(c) = aobj.get_mut("calls") {
                normalize_update_order(c, "calls");
                normalize_phase2_inserts(c, true);
            }
            if let Some(w) = aobj.get_mut("writes") {
                normalize_update_order(w, "writes");
                normalize_phase2_inserts(w, false);
            }
        }
        if let Some(eobj) = expected.as_object_mut() {
            if let Some(c) = eobj.get_mut("calls") {
                normalize_update_order(c, "calls");
                normalize_phase2_inserts(c, true);
            }
            if let Some(w) = eobj.get_mut("writes") {
                normalize_update_order(w, "writes");
                normalize_phase2_inserts(w, false);
            }
        }
        if fid == "bt.write_buffer.update_pool" {
            // WB-OQ-4: worker completion order is not compared; normalize calls/writes
            // (drop concurrency-dependent callIndex, sort by content).
            let strip_sort = |v: &Value| -> Value {
                let mut items: Vec<Value> = v
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .map(|mut c| {
                        if let Some(obj) = c.as_object_mut() {
                            obj.remove("callIndex");
                        }
                        c
                    })
                    .collect();
                items.sort_by_key(|x| x.to_string());
                Value::Array(items)
            };
            if let Some(aobj) = actual.as_object_mut() {
                aobj.insert("calls".into(), strip_sort(&aobj["calls"]));
                aobj.insert("writes".into(), strip_sort(&aobj["writes"]));
                // peak concurrency: thread timing may yield 2..4; verify range against cap 4
                let peak = aobj["updatePool"]["maxUpdateActive"].as_f64().unwrap_or(0.0);
                assert!(peak > 1.0 && peak <= 4.0, "update pool peak {} out of (1,4]", peak);
                if let Some(u) = aobj.get_mut("updatePool").and_then(|v| v.as_object_mut()) {
                    u.insert("maxUpdateActive".into(), json!(4));
                }
            }
            if let Some(eobj) = expected.as_object_mut() {
                eobj.insert("calls".into(), strip_sort(&eobj["calls"]));
                eobj.insert("writes".into(), strip_sort(&eobj["writes"]));
            }
        }
        assert_matches(&actual, &expected, fid);
    }
}

// ── tick_cache fixture helpers ──

static PARITY_TMP_COUNTER: AtomicUsize = AtomicUsize::new(0);

struct ParityTmp {
    root: PathBuf,
}

impl ParityTmp {
    fn new(prefix: &str) -> Self {
        let n = PARITY_TMP_COUNTER.fetch_add(1, Ordering::SeqCst);
        let base = std::env::temp_dir().join(format!(
            "richer-m2-parity-{}-{}-{}",
            prefix,
            std::process::id(),
            n
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(&base).unwrap();
        let root = fs::canonicalize(&base).unwrap_or(base);
        Self { root }
    }
    fn root_str(&self) -> String {
        self.root.to_string_lossy().to_string()
    }
}

impl Drop for ParityTmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn normalize_paths(v: &mut Value, root: &str) {
    match v {
        Value::String(s) => {
            if s.contains(root) {
                *s = s.replace(root, "__TMP__");
            }
            let pid_suffix = format!(".{}.tmp", std::process::id());
            if s.contains(&pid_suffix) {
                *s = s.replace(&pid_suffix, ".<PID>.tmp");
            }
        }
        Value::Array(a) => {
            for x in a {
                normalize_paths(x, root);
            }
        }
        Value::Object(m) => {
            for (_, x) in m.iter_mut() {
                normalize_paths(x, root);
            }
        }
        _ => {}
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn base64_decode(s: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' => continue,
            _ => return Err(format!("invalid base64 byte {}", c)),
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

fn apply_file_ops(case_dir: &std::path::Path, ops: &[Value]) {
    let pid = std::process::id().to_string();
    for op in ops {
        let raw_path = op["path"].as_str().unwrap_or("").replace("<PID>", &pid);
        let abs = case_dir.join(raw_path);
        match op["op"].as_str().unwrap_or("") {
            "writeText" => {
                if let Some(p) = abs.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let text = op["text"].as_str().unwrap_or("");
                fs::write(&abs, text.as_bytes()).unwrap();
            }
            "writeGzipText" => {
                if let Some(p) = abs.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let text = op["text"].as_str().unwrap_or("");
                fs::write(&abs, richer_backtest::gzip::gzip(text.as_bytes())).unwrap();
            }
            "writeB64" => {
                if let Some(p) = abs.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let bytes = base64_decode(op["b64"].as_str().unwrap_or("")).unwrap();
                fs::write(&abs, bytes).unwrap();
            }
            "appendText" => {
                use std::io::Write;
                if let Some(p) = abs.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let mut f = fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(&abs)
                    .unwrap();
                f.write_all(op["text"].as_str().unwrap_or("").as_bytes())
                    .unwrap();
            }
            "delete" => {
                let _ = fs::remove_file(&abs);
            }
            "rmrf" => {
                let _ = fs::remove_dir_all(&abs);
            }
            "mkdir" => {
                let _ = fs::create_dir_all(&abs);
            }
            "writeMeta" => {
                if let Some(p) = abs.parent() {
                    let _ = fs::create_dir_all(p);
                }
                let text = decode_input(&op["meta"]).stringify();
                fs::write(&abs, text.as_bytes()).unwrap();
            }
            "mutateJson" => {
                let txt = fs::read_to_string(&abs).unwrap();
                let mut obj = js_json::parse_json(&txt).unwrap();
                for m in op["mutate"].as_array().map(|a| a.as_slice()).unwrap_or(&[]) {
                    let path = m["path"].as_array().unwrap();
                    if let Some(JsonValue::Object(entries)) = Some(&mut obj) {
                        let key = path[0].as_str().unwrap_or("");
                        if m["op"].as_str() == Some("set") {
                            let val = decode_input(&m["value"]);
                            if let Some(slot) = entries.iter_mut().find(|(k, _)| k == key) {
                                slot.1 = val;
                            } else {
                                entries.push((key.to_string(), val));
                            }
                        } else if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
                            entries.remove(pos);
                        }
                    }
                }
                fs::write(&abs, obj.stringify().as_bytes()).unwrap();
            }
            other => panic!("unknown fileOp {}", other),
        }
    }
}

fn snapshot_artifacts(
    root: &std::path::Path,
    include_payload_text: bool,
    include_text: bool,
) -> Value {
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    let mut dirs: Vec<String> = Vec::new();
    fn walk(
        dir: &std::path::Path,
        rel: &str,
        files: &mut Vec<(String, PathBuf)>,
        dirs: &mut Vec<String>,
    ) {
        let mut entries: Vec<_> = match fs::read_dir(dir) {
            Ok(rd) => rd.filter_map(|e| e.ok()).collect(),
            Err(_) => return,
        };
        entries.sort_by(|a, b| a.file_name().cmp(&b.file_name()));
        for ent in entries {
            let name = ent.file_name().to_string_lossy().to_string();
            let r = if rel.is_empty() {
                name.clone()
            } else {
                format!("{}/{}", rel, name)
            };
            let abs = dir.join(&name);
            if ent.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                dirs.push(r.clone());
                walk(&abs, &r, files, dirs);
            } else if ent.file_type().map(|t| t.is_file()).unwrap_or(false) {
                files.push((r, abs));
            }
        }
    }
    if root.exists() {
        walk(root, "", &mut files, &mut dirs);
    }
    let mut out_files = Vec::new();
    for (rel, abs) in files {
        let buf = fs::read(&abs).unwrap_or_default();
        let mut item = Map::new();
        item.insert("path".into(), json!(rel));
        item.insert("bytes".into(), num_v(buf.len() as f64));
        item.insert("sha256".into(), json!(sha256_hex(&buf)));
        if rel.ends_with(".gz") {
            if buf.len() >= 18 {
                item.insert("headerHex10".into(), json!(hex_encode(&buf[..10])));
                item.insert(
                    "trailerHex8".into(),
                    json!(hex_encode(&buf[buf.len() - 8..])),
                );
            }
            match richer_backtest::gzip::gunzip(&buf) {
                Ok(payload) => {
                    item.insert("payloadBytes".into(), num_v(payload.len() as f64));
                    item.insert("payloadSha256".into(), json!(sha256_hex(&payload)));
                    if include_payload_text {
                        item.insert(
                            "payloadText".into(),
                            json!(String::from_utf8_lossy(&payload).to_string()),
                        );
                    }
                }
                Err(e) => {
                    item.insert(
                        "gunzipError".into(),
                        json!({"name": "Error", "message": e.0}),
                    );
                }
            }
        } else if include_text {
            let text = String::from_utf8_lossy(&buf).to_string();
            item.insert("text".into(), json!(text));
            if rel.ends_with(".json") {
                if let Ok(parsed) = js_json::parse_json(&text) {
                    item.insert("json".into(), encode_json(&parsed));
                }
            }
        }
        out_files.push(Value::Object(item));
    }
    json!({"files": out_files, "dirs": dirs})
}

/// Verify actual meta.gzipBytes self-consistency and strip implementation-dependent
/// compressed bytes / gzipBytes fields before comparing to JS oracle artifacts.
fn normalize_artifacts(v: &mut Value, verify_self_consistency: bool) {
    let mut gz_sizes: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
    if let Some(files) = v.get("files").and_then(|f| f.as_array()) {
        for f in files {
            if let Some(p) = f.get("path").and_then(|p| p.as_str()) {
                if p.ends_with(".jsonl.gz") {
                    if let Some(b) = f.get("bytes").and_then(|b| b.as_f64()) {
                        gz_sizes.insert(p.to_string(), b);
                    }
                }
            }
        }
    }
    if verify_self_consistency {
        if let Some(files) = v.get("files").and_then(|f| f.as_array()) {
            for f in files {
                let p = f.get("path").and_then(|p| p.as_str()).unwrap_or("");
                if p.ends_with(".meta.json") {
                    if let Some(gzbytes) = f
                        .get("json")
                        .and_then(|j| j.get("gzipBytes"))
                        .and_then(|x| x.as_f64())
                    {
                        let base = p.replace(".meta.json", ".jsonl.gz");
                        if let Some(actual) = gz_sizes.get(&base) {
                            assert!(
                                (gzbytes - *actual).abs() < 0.5,
                                "meta.gzipBytes {} != actual base bytes {} for {}",
                                gzbytes,
                                actual,
                                p
                            );
                        }
                    }
                }
            }
        }
    }
    if let Some(files) = v.get_mut("files").and_then(|f| f.as_array_mut()) {
        for f in files.iter_mut() {
            let p = f
                .get("path")
                .and_then(|p| p.as_str())
                .unwrap_or("")
                .to_string();
            if let Some(obj) = f.as_object_mut() {
                if p.ends_with(".jsonl.gz") {
                    obj.remove("bytes");
                    obj.remove("sha256");
                } else if p.ends_with(".meta.json") && obj.get("json").is_some() {
                    obj.remove("bytes");
                    obj.remove("sha256");
                    obj.remove("text");
                    if let Some(j) = obj.get_mut("json").and_then(|j| j.as_object_mut()) {
                        j.remove("gzipBytes");
                    }
                }
                if let Some(ge) = obj.get_mut("gunzipError").and_then(|g| g.as_object_mut()) {
                    if let Some(m) = ge.get_mut("message") {
                        if m.as_str().map(|s| !s.is_empty()).unwrap_or(false) {
                            *m = json!("__GZIP_ERROR__");
                        }
                    }
                }
            }
        }
    }
}

fn row_from_db_text(text: &str) -> richer_backtest::tick_cache::codec::TickRow {
    let v = js_json::parse_json(text).unwrap_or(JsonValue::Null);
    richer_backtest::tick_cache::codec::TickRow::from_value(&v)
}

fn row_to_value(row: &richer_backtest::tick_cache::codec::TickRow) -> Value {
    if let Some(body) = &row.body {
        return encode_json(body);
    }
    match js_json::parse_json(&row.raw) {
        Ok(v) => encode_json(&v),
        Err(_) => Value::String(row.raw.clone()),
    }
}

fn logs_json_any(logger: &richer_backtest::logging::RecordingLogger) -> Value {
    logs_json(logger)
}

struct FlowScriptedSource {
    scripts: Value,
    idx: std::collections::HashMap<String, usize>,
    calls: Vec<Value>,
}

impl FlowScriptedSource {
    fn new(scripts: Value) -> Self {
        Self {
            scripts,
            idx: std::collections::HashMap::new(),
            calls: Vec::new(),
        }
    }
    fn next(&mut self, name: &str, arg: f64) -> Result<Value, richer_backtest::tick_cache::codec::TickCacheError> {
        self.calls.push(json!({"fn": name, "arg": num_v(arg)}));
        let i = *self.idx.get(name).unwrap_or(&0);
        self.idx.insert(name.to_string(), i + 1);
        let arr = self.scripts.get(name).and_then(|a| a.as_array()).cloned().unwrap_or_default();
        if i >= arr.len() {
            return Err(richer_backtest::tick_cache::codec::TickCacheError::new(format!(
                "[harness] 未脚本化的 {} 调用 (#{}, arg={})",
                name,
                i,
                num_v(arg)
            )));
        }
        let entry = arr[i].clone();
        if let Some(t) = entry.get("throw").and_then(|v| v.as_str()) {
            return Err(richer_backtest::tick_cache::codec::TickCacheError::new(t));
        }
        Ok(entry)
    }
}

impl richer_backtest::tick_cache::state::TickSource for FlowScriptedSource {
    fn fetch_rows(
        &mut self,
        after_id: f64,
    ) -> Result<Vec<richer_backtest::tick_cache::codec::TickRow>, richer_backtest::tick_cache::codec::TickCacheError>
    {
        let entry = self.next("fetchRows", after_id)?;
        if let Some(exp) = entry.get("afterId").and_then(|v| v.as_f64()) {
            if exp != after_id {
                return Err(richer_backtest::tick_cache::codec::TickCacheError::new(format!(
                    "[harness] fetchRows afterId 不符: 期望 {} 实际 {}",
                    num_v(exp),
                    num_v(after_id)
                )));
            }
        }
        let rows_text = entry
            .get("rowsText")
            .and_then(|v| v.as_array())
            .cloned()
            .unwrap_or_default();
        Ok(rows_text
            .iter()
            .map(|t| row_from_db_text(t.as_str().unwrap_or("")))
            .collect())
    }
    fn probe_max_id(
        &mut self,
        anchor: f64,
    ) -> Result<Option<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        let entry = self.next("probeMaxId", anchor)?;
        match entry.get("value") {
            None => Ok(None),
            Some(Value::Null) => Ok(None),
            Some(Value::Number(n)) => Ok(n.as_f64()),
            Some(Value::Object(m)) if is_js_undefined(&Value::Object(m.clone())) => Ok(None),
            Some(other) => Err(richer_backtest::tick_cache::codec::TickCacheError::new(format!(
                "probe value shape: {}",
                other
            ))),
        }
    }
    fn anchor_exists(
        &mut self,
        id: f64,
    ) -> Result<bool, richer_backtest::tick_cache::codec::TickCacheError> {
        let entry = self.next("anchorExists", id)?;
        Ok(entry
            .get("value")
            .and_then(|v| v.as_bool())
            .unwrap_or(false))
    }
}

const FROZEN_NOW: i64 = 1_798_101_460_316;

#[test]
fn fixtures_tick_cache_sample_and_json_serialization() {
    let file = "tick-cache/tick_cache.json";
    // sample_js_base
    let fx = get_fixture(file, "bt.tick_cache.sample_js_base");
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let rel_path = fx["input"]["path"].as_str().unwrap();
    let abs = root.join(rel_path);
    let sample_meta_path = PathBuf::from(abs.to_string_lossy().replace(".jsonl.gz", ".meta.json"));
    if !abs.exists() || is_dataless_file(&abs) || is_dataless_file(&sample_meta_path) {
        eprintln!("sample_js_base large sample missing/dataless ({}): skip large-sample assertions", abs.display());
    } else {
        let buf = fs::read(&abs).unwrap();
        let payload = richer_backtest::gzip::gunzip(&buf).unwrap();
        let text = String::from_utf8(payload.clone()).unwrap();
        let lines: Vec<&str> = text.split('\n').collect();
        let non_empty: Vec<&str> = lines.iter().filter(|l| !l.is_empty()).cloned().collect();
        let ids: Vec<f64> = non_empty
            .iter()
            .map(|l| {
                decode_input(&serde_json::from_str::<Value>(l).unwrap())
                    .get("id")
                    .and_then(|v| v.as_f64())
                    .unwrap_or(f64::NAN)
            })
            .collect();
        let mut strictly = true;
        for i in 1..ids.len() {
            if !(ids[i - 1] < ids[i]) {
                strictly = false;
            }
        }
        let meta_path = sample_meta_path.clone();
        let meta_raw = fs::read_to_string(&meta_path).ok();
        let n_head = fx["input"]["nHead"].as_u64().unwrap_or(10) as usize;
        let n_tail = fx["input"]["nTail"].as_u64().unwrap_or(10) as usize;
        let first_row_val = serde_json::from_str::<Value>(non_empty[0]).unwrap();
        let last_row_val = serde_json::from_str::<Value>(non_empty[non_empty.len() - 1]).unwrap();
        let head_join = format!("{}\n", non_empty[..n_head].join("\n"));
        let actual = json!({
            "gzipBytes": num_v(buf.len() as f64),
            "gzipSha256": sha256_hex(&buf),
            "payloadBytes": num_v(payload.len() as f64),
            "payloadSha256": sha256_hex(&payload),
            "lineCount": num_v(non_empty.len() as f64),
            "newlineCount": num_v(text.matches('\n').count() as f64),
            "trailingSegmentEmpty": lines.last() == Some(&""),
            "headerHex10": hex_encode(&buf[..10]),
            "trailerHex8": hex_encode(&buf[buf.len() - 8..]),
            "metaRaw": meta_raw,
            "metaSha256": meta_raw.as_ref().map(|m| sha256_hex(m.as_bytes())),
            "meta": meta_raw.as_ref().and_then(|m| js_json::parse_json(m).ok()).map(|m| encode_json(&m)),
            "firstLines": non_empty[..n_head],
            "lastLines": &non_empty[non_empty.len() - n_tail..],
            "firstRowBytesWithNewline": num_v((non_empty[0].len() + 1) as f64),
            "lastRowBytesWithNewline": num_v((non_empty[non_empty.len() - 1].len() + 1) as f64),
            "firstRow": first_row_val,
            "lastRow": last_row_val,
            "idsStrictlyIncreasing": strictly,
            "firstId": num_v(ids[0]),
            "lastId": num_v(ids[ids.len() - 1]),
            "storedLineSampleSha256": sha256_hex(head_join.as_bytes()),
        });
        // meta parsed via our JsonValue encode for comparison consistency
        let exp = fx["expected"].clone();
        assert_matches(&actual, &exp, "bt.tick_cache.sample_js_base");
    }

    // json_serialization
    let fx = get_fixture(file, "bt.tick_cache.json_serialization");
    let inp = &fx["input"];
    let mut out = Map::new();
    out.insert("tzOffset".into(), json!(0));
    let mut stringify_cases = Vec::new();
    for c in inp["stringifyCases"].as_array().unwrap() {
        let v = decode_input(&c["value"]);
        let text = v.stringify();
        stringify_cases.push(json!({
            "label": c["label"],
            "text": text,
            "bytes": num_v(text.as_bytes().len() as f64),
        }));
    }
    out.insert("stringifyCases".into(), Value::Array(stringify_cases));
    let mut parse_cases = Vec::new();
    for c in inp["parseStringifyCases"].as_array().unwrap() {
        let line = c["line"].as_str().unwrap();
        let parsed = js_json::parse_json(line).unwrap();
        let text = parsed.stringify();
        let roundtrip = format!("{}\n", text) == line;
        parse_cases.push(json!({
            "label": c["label"],
            "parsed": encode_json(&parsed),
            "text": text,
            "bytes": num_v(text.as_bytes().len() as f64),
            "roundtripSame": roundtrip,
        }));
    }
    out.insert("parseStringifyCases".into(), Value::Array(parse_cases));
    let sidecar_in = decode_input(&inp["sidecarNumeric"]);
    let sidecar_text = sidecar_in.stringify();
    out.insert(
        "sidecarNumeric".into(),
        json!({"text": sidecar_text, "bytes": num_v(sidecar_text.as_bytes().len() as f64)}),
    );

    // cacheWrite
    let mut normalized_cw_expected: Option<Value> = None;
    if let Some(cw) = inp.get("cacheWrite") {
        let tmp = ParityTmp::new("json-ser");
        let root = tmp.root_str();
        let case_dir = tmp.root.join("json-ser");
        fs::create_dir_all(&case_dir).unwrap();
        let logger = RecordingLogger::new();
        let clock = richer_core::FixedClock::from_i64(FROZEN_NOW);
        let cache = richer_backtest::tick_cache::state::TickCache::new(
            &case_dir,
            Some("bt-m2".into()),
            None,
            &logger,
            &clock,
        );
        let rows: Vec<richer_backtest::tick_cache::codec::TickRow> = cw["rowsText"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| row_from_db_text(t.as_str().unwrap()))
            .collect();
        let scope = cw["scope"].as_str().unwrap_or("scope");
        let platform = cw["platform"].as_str().unwrap_or("fourmeme");
        let addresses: Vec<String> = cw["addresses"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let columns_tag = cw.get("columnsTag").and_then(|v| v.as_str());
        let mut src = SimpleVecSource { rows: rows.clone(), fetch_calls: 0 };
        let args = richer_backtest::tick_cache::state::GetOrFetchArgs {
            source_experiment_id: scope,
            platform,
            addresses: Some(&addresses),
            columns_tag,
            force_refresh: false,
            frozen: false,
        };
        let res = cache.get_or_fetch(&args, &mut src).unwrap();
        let mut art_actual = snapshot_artifacts(&case_dir, true, true);
        normalize_artifacts(&mut art_actual, true);
        let mut art_expected = fx["expected"]["cacheWrite"]["artifacts"].clone();
        normalize_artifacts(&mut art_expected, false);
        let mut cw_actual = json!({
            "source": res.source.as_str(),
            "rowIds": res.rows.iter().map(|r| num_v(r.id_number)).collect::<Vec<_>>(),
            "returnedRows": res.rows.iter().map(row_to_value).collect::<Vec<_>>(),
            "artifacts": art_actual,
            "logs": logs_json(&logger),
        });
        let mut exp = fx["expected"]["cacheWrite"].clone();
        if let Some(obj) = exp.as_object_mut() {
            obj.insert("artifacts".into(), art_expected);
        }
        normalize_paths(&mut cw_actual, &root);
        normalize_paths(&mut exp, &root);
        assert_matches(&cw_actual, &exp, "bt.tick_cache.json_serialization.cacheWrite");
        out.insert("cacheWrite".into(), cw_actual);
        normalized_cw_expected = Some(exp);
    }
    let actual = Value::Object(out);
    let mut exp = fx["expected"].clone();
    if let Some(cw_exp) = normalized_cw_expected {
        if let Some(obj) = exp.as_object_mut() {
            obj.insert("cacheWrite".into(), cw_exp);
        }
    }
    assert_matches(&actual, &exp, "bt.tick_cache.json_serialization");
}

struct SimpleVecSource {
    rows: Vec<richer_backtest::tick_cache::codec::TickRow>,
    fetch_calls: usize,
}
impl richer_backtest::tick_cache::state::TickSource for SimpleVecSource {
    fn fetch_rows(
        &mut self,
        _after_id: f64,
    ) -> Result<Vec<richer_backtest::tick_cache::codec::TickRow>, richer_backtest::tick_cache::codec::TickCacheError>
    {
        self.fetch_calls += 1;
        Ok(self.rows.clone())
    }
    fn probe_max_id(
        &mut self,
        _anchor: f64,
    ) -> Result<Option<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        Ok(None)
    }
    fn anchor_exists(
        &mut self,
        _id: f64,
    ) -> Result<bool, richer_backtest::tick_cache::codec::TickCacheError> {
        Ok(true)
    }
}

#[test]
fn fixtures_tick_cache_flows_and_helpers_and_dedup() {
    use richer_backtest::tick_cache::codec::{self, TickCacheError};
    use richer_backtest::tick_cache::state::{GetOrFetchArgs, TickCache, TickSource};
    let clock = richer_core::FixedClock::from_i64(FROZEN_NOW);
    let file = "tick-cache/tick_cache.json";

    // flows (4 fixtures)
    for fid in [
        "bt.tick_cache.synthetic_miss_stale_frozen",
        "bt.tick_cache.empty",
        "bt.tick_cache.delta_cases",
        "bt.tick_cache.frozen_errors",
    ] {
        let fx = get_fixture(file, fid);
        let tmp = ParityTmp::new("flow");
        let root_str = tmp.root_str();
        let mut cases_out = Vec::new();
        for c in fx["input"]["cases"].as_array().unwrap() {
            let name = c["name"].as_str().unwrap();
            let case_dir = tmp.root.join(name);
            fs::create_dir_all(&case_dir).unwrap();
            if let Some(ops) = c.get("fileOps").and_then(|v| v.as_array()) {
                apply_file_ops(&case_dir, ops);
            }
            let scope = c["scope"].as_str().unwrap_or("scope");
            let platform = c["platform"].as_str().unwrap_or("fourmeme");
            let base_addresses: Vec<String> = c["addresses"]
                .as_array()
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_else(|| vec!["0xAAA".to_string()]);
            let base_columns = c.get("columnsTag").and_then(|v| v.as_str()).map(|s| s.to_string());
            let compaction = c
                .get("options")
                .and_then(|o| o.get("deltaCompactionRows"))
                .and_then(|v| v.as_u64())
                .map(|n| n as usize);
            let include_payload_text = c
                .get("includePayloadText")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let mut runs_out = Vec::new();
            for run in c["runs"].as_array().unwrap() {
                if let Some(ops) = run.get("fileOps").and_then(|v| v.as_array()) {
                    apply_file_ops(&case_dir, ops);
                }
                let logger = RecordingLogger::new();
                let cache = TickCache::new(&case_dir, Some("bt-m2".into()), compaction, &logger, &clock);
                let mut src = FlowScriptedSource::new(run["script"].clone());
                let mut run_scope = scope.to_string();
                let mut run_platform = platform.to_string();
                let mut run_addresses = base_addresses.clone();
                let mut run_columns = base_columns.clone();
                let mut force_refresh = false;
                let mut frozen = false;
                if let Some(a) = run.get("args").and_then(|v| v.as_object()) {
                    if let Some(s) = a.get("sourceExperimentId").and_then(|v| v.as_str()) {
                        run_scope = s.to_string();
                    }
                    if let Some(s) = a.get("platform").and_then(|v| v.as_str()) {
                        run_platform = s.to_string();
                    }
                    if let Some(arr) = a.get("addresses").and_then(|v| v.as_array()) {
                        run_addresses = arr
                            .iter()
                            .filter_map(|x| x.as_str().map(|s| s.to_string()))
                            .collect();
                    }
                    if let Some(ct) = a.get("columnsTag") {
                        run_columns = if ct.is_null() {
                            None
                        } else {
                            ct.as_str().map(|s| s.to_string())
                        };
                    }
                    force_refresh = a.get("forceRefresh").and_then(|v| v.as_bool()).unwrap_or(false);
                    frozen = a.get("frozen").and_then(|v| v.as_bool()).unwrap_or(false);
                }
                let args = GetOrFetchArgs {
                    source_experiment_id: &run_scope,
                    platform: &run_platform,
                    addresses: Some(&run_addresses),
                    columns_tag: run_columns.as_deref(),
                    force_refresh,
                    frozen,
                };
                let outcome = match cache.get_or_fetch(&args, &mut src) {
                    Ok(res) => json!({
                        "ok": true,
                        "result": {
                            "source": res.source.as_str(),
                            "rows": res.rows.iter().map(row_to_value).collect::<Vec<_>>(),
                        }
                    }),
                    Err(e) => json!({"ok": false, "error": throw_v("Error", &e.0)}),
                };
                if let Some(ops) = run.get("fileOpsAfter").and_then(|v| v.as_array()) {
                    apply_file_ops(&case_dir, ops);
                }
                let mut artifacts = snapshot_artifacts(&case_dir, include_payload_text, true);
                normalize_artifacts(&mut artifacts, false);
                let scope_dir_exists = case_dir.join(scope).exists();
                let mut run_val = json!({
                    "name": run["name"],
                    "outcome": outcome,
                    "calls": src.calls,
                    "logs": logs_json_any(&logger),
                    "artifacts": artifacts,
                    "scopeDirExists": scope_dir_exists,
                });
                normalize_paths(&mut run_val, &root_str);
                runs_out.push(run_val);
            }
            cases_out.push(json!({"name": name, "runs": runs_out}));
        }
        let mut exp = fx["expected"].clone();
        if let Some(cases) = exp.get_mut("cases").and_then(|v| v.as_array_mut()) {
            for ce in cases {
                if let Some(runs) = ce.get_mut("runs").and_then(|v| v.as_array_mut()) {
                    for r in runs {
                        if let Some(a) = r.get_mut("artifacts") {
                            normalize_artifacts(a, false);
                        }
                        normalize_paths(r, &root_str);
                    }
                }
            }
        }
        assert_matches(&json!({"cases": cases_out}), &exp, fid);
    }

    // helpers (meta_invalid)
    let fx = get_fixture(file, "bt.tick_cache.meta_invalid");
    let tmp = ParityTmp::new("helpers");
    let root_str = tmp.root_str();
    let mut results = Vec::new();
    for c in fx["input"]["cases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let kind = c["kind"].as_str().unwrap();
        let case_dir = tmp.root.join(name);
        fs::create_dir_all(&case_dir).unwrap();
        let logger = RecordingLogger::new();
        let cache = TickCache::new(&case_dir, Some("bt-m2".into()), None, &logger, &clock);
        let mut item = Map::new();
        item.insert("name".into(), json!(name));
        item.insert("kind".into(), json!(kind));
        match kind {
            "readMeta" => {
                let p = case_dir.join("x.meta.json");
                let text = if let Some(t) = c.get("metaText").and_then(|v| v.as_str()) {
                    t.to_string()
                } else {
                    decode_input(&c["meta"]).stringify()
                };
                fs::write(&p, text.as_bytes()).unwrap();
                let cols = c.get("columnsTag").and_then(|v| v.as_str());
                let parsed_cols = parsed_columns_tag(c.get("columnsTag"));
                let m = codec::read_meta_str(&text, parsed_cols.as_deref());
                let out = match m {
                    None => json!({"ok": true, "meta": null}),
                    Some(meta) => {
                        // Rebuild JS-mutated object: original keys + applied defaults.
                        let orig = js_json::parse_json(&text).ok().unwrap_or(JsonValue::Null);
                        let mut obj = match orig {
                            JsonValue::Object(entries) => entries,
                            _ => Vec::new(),
                        };
                        let absent_or_null = |entries: &Vec<(String, JsonValue)>, key: &str| -> bool {
                            entries
                                .iter()
                                .find(|(k, _)| k == key)
                                .map(|(_, v)| v.is_null())
                                .unwrap_or(true)
                        };
                        let need_bm = absent_or_null(&obj, "baseMaxId");
                        let need_br = absent_or_null(&obj, "baseRows");
                        let need_dr = absent_or_null(&obj, "deltaRows");
                        let max_id_val = obj.iter().find(|(k, _)| k == "maxId").map(|(_, v)| v.clone());
                        let rows_val = obj.iter().find(|(k, _)| k == "rows").map(|(_, v)| v.clone());
                        if need_bm {
                            if let Some(v) = max_id_val {
                                set_obj_key(&mut obj, "baseMaxId", v);
                            }
                        }
                        if need_br {
                            if let Some(v) = rows_val {
                                set_obj_key(&mut obj, "baseRows", v);
                            }
                        }
                        if need_dr {
                            set_obj_key(&mut obj, "deltaRows", JsonValue::Number(0.0));
                        }
                        let _ = (meta, cols);
                        json!({"ok": true, "meta": encode_json(&JsonValue::Object(obj))})
                    }
                };
                item.insert("out".into(), out);
            }
            "validateRowId" => {
                let mut outs = Vec::new();
                for row in c["rows"].as_array().unwrap() {
                    let val = decode_input(row);
                    match codec::validate_row_value(&val) {
                        Ok(id) => outs.push(json!({"ok": true, "id": num_v(id)})),
                        Err(e) => outs.push(json!({"ok": false, "error": throw_v("Error", &e.0)})),
                    }
                }
                item.insert("outs".into(), Value::Array(outs));
            }
            "metaJsonRoundtrip" => {
                let scope = c["scope"].as_str().unwrap();
                let filename = c["filename"].as_str().unwrap();
                let obj = decode_input(&c["obj"]);
                let p = cache.write_meta_json(scope, filename, &obj).unwrap();
                let back = cache.read_meta_json(scope, filename).unwrap();
                let mut art = snapshot_artifacts(&case_dir, true, true);
                let mut out = json!({
                    "returnedPath": p.to_string_lossy(),
                    "back": back.map(|b| encode_json(&b)),
                    "artifacts": art,
                });
                normalize_paths(&mut out, &root_str);
                item.insert("out".into(), out);
                let _ = &mut art;
            }
            "metaJsonMissing" => {
                let scope = c["scope"].as_str().unwrap();
                let filename = c["filename"].as_str().unwrap();
                let back = cache.read_meta_json(scope, filename).unwrap();
                item.insert("out".into(), json!({"back": back.map(|b| encode_json(&b))}));
            }
            "metaJsonCorrupt" => {
                let scope = c["scope"].as_str().unwrap();
                let filename = c["filename"].as_str().unwrap();
                let dir = case_dir.join(scope);
                fs::create_dir_all(&dir).unwrap();
                fs::write(dir.join(filename), c["text"].as_str().unwrap()).unwrap();
                let out = match cache.read_meta_json(scope, filename) {
                    Ok(v) => json!({"ok": true, "value": v.map(|b| encode_json(&b))}),
                    Err(e) => json!({"ok": false, "error": throw_v("Error", &e.0)}),
                };
                item.insert("out".into(), out);
            }
            "getOrFetchValidation" => {
                let mut outs = Vec::new();
                for v in c["cases"].as_array().unwrap() {
                    let label = v["label"].as_str().unwrap_or("");
                    let d_raw = v.get("d");
                    let arg = v.get("arg");
                    let out = if let Some(arg_name) = arg.and_then(|a| a.as_str()) {
                        let value = v.get("value");
                        let is_undef_or_null = |val: Option<&Value>| -> bool {
                            match val {
                                None => true,
                                Some(x) => x.is_null() || is_js_undefined(x),
                            }
                        };
                        let source = if arg_name == "sourceExperimentId" {
                            if is_undef_or_null(value) { None } else { value.and_then(|x| x.as_str()) }
                        } else {
                            Some("scope")
                        };
                        let platform = if arg_name == "platform" {
                            if is_undef_or_null(value) { None } else { value.and_then(|x| x.as_str()) }
                        } else {
                            Some("fourmeme")
                        };
                        // Fixture values for callback args are non-functions (undefined/null/"x").
                        let has_fetch = arg_name != "fetchRows";
                        let has_probe = arg_name != "probeMaxId";
                        let has_anchor = arg_name != "anchorExists";
                        TickCache::validate_get_or_fetch_raw(
                            true,
                            source,
                            platform,
                            has_fetch,
                            has_probe,
                            has_anchor,
                            false,
                            false,
                        )
                    } else {
                        // v.arg is undefined: either d is undefined/non-object string or d override object
                        let d_obj = match d_raw {
                            None => None,
                            Some(Value::Object(m)) if !is_js_undefined(&Value::Object(m.clone())) => Some(m),
                            _ => None,
                        };
                        match d_obj {
                            None => TickCache::validate_get_or_fetch_raw(false, None, None, true, true, true, false, false),
                            Some(m) => {
                                let source = m.get("sourceExperimentId").and_then(|x| x.as_str());
                                let platform = m.get("platform").and_then(|x| x.as_str());
                                let frozen = m.get("frozen").and_then(|x| x.as_bool()).unwrap_or(false);
                                let force = m.get("forceRefresh").and_then(|x| x.as_bool()).unwrap_or(false);
                                TickCache::validate_get_or_fetch_raw(
                                    true,
                                    source,
                                    platform,
                                    true,
                                    true,
                                    true,
                                    frozen,
                                    force,
                                )
                            }
                        }
                    };
                    match out {
                        Ok(()) => outs.push(json!({"label": label, "out": {"ok": true, "value": null}})),
                        Err(e) => outs.push(json!({"label": label, "out": {"ok": false, "error": throw_v("Error", &e.0)}})),
                    }
                }
                item.insert("outs".into(), Value::Array(outs));
            }
            "hasClear" => {
                if let Some(pf) = c.get("preexisting").and_then(|v| v.as_array()) {
                    apply_file_ops(&case_dir, pf);
                } else if let Some(ops) = c.get("fileOps").and_then(|v| v.as_array()) {
                    apply_file_ops(&case_dir, ops);
                }
                let mut steps = Vec::new();
                for s in c["steps"].as_array().unwrap() {
                    match s["op"].as_str().unwrap_or("") {
                        "has" => {
                            let scope = s["scope"].as_str().unwrap();
                            let platform = s["platform"].as_str().unwrap();
                            steps.push(json!({"op": "has", "result": cache.has(scope, platform)}));
                        }
                        "clear" => {
                            let scope = s["scope"].as_str().unwrap();
                            let platform = s.get("platform").and_then(|v| v.as_str());
                            cache.clear(scope, platform);
                            steps.push(json!({
                                "op": "clear",
                                "platform": s.get("platform").cloned().unwrap_or(Value::Null)
                            }));
                        }
                        "snapshot" => {
                            let mut art = snapshot_artifacts(&case_dir, false, false);
                            normalize_artifacts(&mut art, true);
                            steps.push(json!({"op": "snapshot", "artifacts": art}));
                        }
                        other => panic!("unknown hasClear step {}", other),
                    }
                }
                let mut fin = snapshot_artifacts(&case_dir, false, false);
                normalize_artifacts(&mut fin, true);
                let mut out = json!({"steps": steps, "final": fin});
                normalize_paths(&mut out, &root_str);
                item.insert("out".into(), out);
            }
            other => panic!("unknown helper kind {}", other),
        }
        let mut val = Value::Object(item);
        normalize_paths(&mut val, &root_str);
        results.push(val);
    }
    let mut exp = fx["expected"].clone();
    // normalize artifact expectations for hasClear snapshot/final
    if let Some(arr) = exp.get_mut("results").and_then(|v| v.as_array_mut()) {
        for r in arr {
            if let Some(out) = r.get_mut("out").and_then(|v| v.as_object_mut()) {
                if let Some(steps) = out.get_mut("steps").and_then(|v| v.as_array_mut()) {
                    for s in steps {
                        if let Some(a) = s.get_mut("artifacts") {
                            normalize_artifacts(a, false);
                        }
                    }
                }
                if let Some(f) = out.get_mut("final") {
                    normalize_artifacts(f, false);
                }
            }
            normalize_paths(r, &root_str);
        }
    }
    assert_matches(&json!({"results": results}), &exp, "bt.tick_cache.meta_invalid");

    // concurrent_dedup
    let fx = get_fixture(file, "bt.tick_cache.concurrent_dedup");
    let inp = &fx["input"];
    let tmp = ParityTmp::new("dedup");
    let root_str = tmp.root_str();
    let case_dir = tmp.root.join("dedup");
    fs::create_dir_all(&case_dir).unwrap();
    let logger = RecordingLogger::new();
    let cache = TickCache::new(&case_dir, Some("bt-m2".into()), None, &logger, &clock);
    let cache_ref = &cache;
    let rows1: Vec<_> = inp["call1"]["rowsText"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| row_from_db_text(t.as_str().unwrap()))
        .collect();
    let rows2: Vec<_> = inp["call2"]["rowsText"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| row_from_db_text(t.as_str().unwrap()))
        .collect();
    let rendered = std::cell::Cell::new(false);
    let gate = std::sync::Mutex::new(false);
    let gate_cv = std::sync::Condvar::new();
    let fetch1_calls = AtomicUsize::new(0);
    let fetch2_calls = AtomicUsize::new(0);
    let scope = inp["scope"].as_str().unwrap();
    let platform = inp["platform"].as_str().unwrap();
    let call1 = &inp["call1"];
    let call2 = &inp["call2"];
    let addrs1: Vec<String> = call1["addresses"].as_array().unwrap().iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect();
    let addrs2: Vec<String> = call2["addresses"].as_array().unwrap().iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect();
    let res_pair = {
        struct GateSource<'a> {
            rows: Vec<richer_backtest::tick_cache::codec::TickRow>,
            counter: &'a AtomicUsize,
            gate: &'a std::sync::Mutex<bool>,
            cv: &'a std::sync::Condvar,
            gate_wait: bool,
        }
        impl<'a> TickSource for GateSource<'a> {
            fn fetch_rows(&mut self, _a: f64) -> Result<Vec<richer_backtest::tick_cache::codec::TickRow>, TickCacheError> {
                self.counter.fetch_add(1, Ordering::SeqCst);
                if self.gate_wait {
                    let mut g = self.gate.lock().unwrap();
                    while !*g {
                        g = self.cv.wait(g).unwrap();
                    }
                }
                Ok(self.rows.clone())
            }
            fn probe_max_id(&mut self, _a: f64) -> Result<Option<f64>, TickCacheError> {
                Ok(Some(2.0))
            }
            fn anchor_exists(&mut self, _id: f64) -> Result<bool, TickCacheError> {
                Ok(true)
            }
        }
        std::thread::scope(|scope_t| {
            let mut src1 = GateSource { rows: rows1.clone(), counter: &fetch1_calls, gate: &gate, cv: &gate_cv, gate_wait: true };
            let mut src2 = GateSource { rows: rows2.clone(), counter: &fetch2_calls, gate: &gate, cv: &gate_cv, gate_wait: true };
            let scope1 = scope.to_string();
            let platform1 = platform.to_string();
            let ct1 = call1.get("columnsTag").and_then(|v| v.as_str()).map(|s| s.to_string());
            let addr1_task = addrs1.clone();
            let h1 = scope_t.spawn(move || {
                let a1 = GetOrFetchArgs {
                    source_experiment_id: &scope1,
                    platform: &platform1,
                    addresses: Some(&addr1_task),
                    columns_tag: ct1.as_deref(),
                    force_refresh: false,
                    frozen: false,
                };
                cache_ref.get_or_fetch(&a1, &mut src1)
            });
            // wait for owner fetch to block inside fetch_rows
            std::thread::sleep(std::time::Duration::from_millis(50));
            rendered.set(true);
            let scope2 = scope.to_string();
            let platform2 = platform.to_string();
            let ct2 = call2.get("columnsTag").and_then(|v| v.as_str()).map(|s| s.to_string());
            let addr2_task = addrs2.clone();
            let h2 = scope_t.spawn(move || {
                let a2 = GetOrFetchArgs {
                    source_experiment_id: &scope2,
                    platform: &platform2,
                    addresses: Some(&addr2_task),
                    columns_tag: ct2.as_deref(),
                    force_refresh: false,
                    frozen: false,
                };
                cache_ref.get_or_fetch(&a2, &mut src2)
            });
            std::thread::sleep(std::time::Duration::from_millis(50));
            let pending_before = cache.pending_len();
            {
                let mut g = gate.lock().unwrap();
                *g = true;
                gate_cv.notify_all();
            }
            let r1 = h1.join().unwrap();
            let r2 = h2.join().unwrap();
            let pending_after = cache.pending_len();
            (r1, r2, pending_before, pending_after)
        })
    };
    let (r1, r2, pending_before, pending_after) = res_pair;
    let r1 = r1.unwrap();
    let r2 = r2.unwrap();
    // TC-OQ-3: real pointer identity of shared Arc<FetchOutcome> and rows Vec.
    let same_result_ref = std::sync::Arc::ptr_eq(&r1, &r2);
    let same_rows_ref = std::ptr::eq(&r1.rows, &r2.rows);
    let mut actual = json!({
        "pendingBeforeRelease": num_v(pending_before as f64),
        "pendingAfter": num_v(pending_after as f64),
        "fetch1Calls": num_v(fetch1_calls.load(Ordering::SeqCst) as f64),
        "fetch2Calls": num_v(fetch2_calls.load(Ordering::SeqCst) as f64),
        "sameResultRef": same_result_ref,
        "sameRowsRef": same_rows_ref,
        "r1": {"source": r1.source.as_str(), "rows": r1.rows.iter().map(row_to_value).collect::<Vec<_>>()},
        "r2": {"source": r2.source.as_str(), "rows": r2.rows.iter().map(row_to_value).collect::<Vec<_>>()},
        "logs": logs_json_any(&logger),
    });
    normalize_paths(&mut actual, &root_str);
    let mut exp = fx["expected"].clone();
    normalize_paths(&mut exp, &root_str);
    assert_matches(&actual, &exp, "bt.tick_cache.concurrent_dedup");
    let _ = rendered;
}

fn set_obj_key(entries: &mut Vec<(String, JsonValue)>, key: &str, val: JsonValue) {
    if let Some(slot) = entries.iter_mut().find(|(k, _)| k == key) {
        slot.1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

fn parsed_columns_tag(v: Option<&Value>) -> Option<String> {
    match v {
        None => None,
        Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(x) if is_js_undefined(x) => None,
        Some(other) => Some(other.to_string()),
    }
}

// ── probe_shapes fixture ──

struct TqRule {
    kind: String,
    mode: String,
    error: Value,
    remaining: usize,
}

struct FixtureTickClient {
    rows: Vec<Value>,
    rules: Vec<TqRule>,
    calls: Vec<Value>,
    count_pad: f64,
    count_null: bool,
    inject: Option<Value>,
    injected: bool,
}

fn row_id_num(r: &Value) -> f64 {
    r.get("id").and_then(|v| v.as_f64()).unwrap_or(f64::NAN)
}

fn row_matches_filters(
    r: &Value,
    case: Option<&str>,
    tokens: Option<&[String]>,
    platform: Option<&str>,
    token_exact: Option<&str>,
    gt_id: Option<f64>,
    lte_id: Option<f64>,
    id_eq: Option<f64>,
) -> bool {
    if let Some(c) = case {
        if r.get("collection_id").and_then(|v| v.as_str()) != Some(c) {
            return false;
        }
    }
    if let Some(tokens) = tokens {
        let ta = r.get("token_address").and_then(|v| v.as_str()).unwrap_or("");
        if !tokens.iter().any(|t| t == ta) {
            return false;
        }
    }
    if let Some(tok) = token_exact {
        let ta = r.get("token_address").and_then(|v| v.as_str()).unwrap_or("");
        if ta != tok {
            return false;
        }
    }
    if let Some(p) = platform {
        if r.get("platform").and_then(|v| v.as_str()) != Some(p) {
            return false;
        }
    }
    if let Some(g) = gt_id {
        if !(row_id_num(r) > g) {
            return false;
        }
    }
    if let Some(l) = lte_id {
        if !(row_id_num(r) <= l) {
            return false;
        }
    }
    if let Some(id) = id_eq {
        if row_id_num(r) != id {
            return false;
        }
    }
    true
}

impl FixtureTickClient {
    fn new(c: &Value) -> Self {
        let rules = c
            .get("failRules")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .map(|r| TqRule {
                        kind: r.get("kind").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                        mode: r.get("mode").and_then(|v| v.as_str()).unwrap_or("error").to_string(),
                        error: r.get("error").cloned().unwrap_or(json!({"message": "boom"})),
                        remaining: r.get("times").and_then(|v| v.as_u64()).unwrap_or(1) as usize,
                    })
                    .collect()
            })
            .unwrap_or_default();
        Self {
            rows: c.get("rows").and_then(|v| v.as_array()).cloned().unwrap_or_default(),
            rules,
            calls: Vec::new(),
            count_pad: c.get("countPad").and_then(|v| v.as_f64()).unwrap_or(0.0),
            count_null: c.get("countNull").and_then(|v| v.as_bool()).unwrap_or(false),
            inject: c.get("injectRowOnFirstCount").cloned(),
            injected: false,
        }
    }
    fn table(&self, case: Option<&str>) -> &'static str {
        if case.is_some() {
            "case_ticks"
        } else {
            "wss_price_ticks"
        }
    }
    fn take_rule(&mut self, kind: &str, table: &str) -> Option<(String, Value)> {
        for r in self.rules.iter_mut() {
            if r.remaining == 0 {
                continue;
            }
            if !r.kind.is_empty() && r.kind != kind {
                continue;
            }
            r.remaining -= 1;
            return Some((r.mode.clone(), r.error.clone()));
        }
        let _ = table;
        None
    }
    fn record_error(&mut self, kind: &str, table: &str, ops: Value, mode: &str, error: &Value) {
        self.calls.push(json!({
            "table": table,
            "kind": kind,
            "ops": ops,
            "outcome": mode,
            "error": error,
        }));
    }
    fn run_common(
        &mut self,
        kind: &str,
        table: &str,
        ops: Value,
    ) -> Result<(), richer_backtest::tick_cache::codec::TickCacheError> {
        if let Some((mode, err)) = self.take_rule(kind, table) {
            self.record_error(kind, table, ops, &mode, &err);
            let msg = err
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("boom")
                .to_string();
            return Err(richer_backtest::tick_cache::codec::TickCacheError::new(msg));
        }
        Ok(())
    }
    fn select_ops(
        &self,
        case: Option<&str>,
        tokens: Option<&[String]>,
        platform: Option<&str>,
        gt_id: Option<f64>,
        lte_id: Option<f64>,
        limit: usize,
    ) -> Value {
        let mut ops: Vec<Value> = Vec::new();
        ops.push(json!(["select", "id", null]));
        if let Some(c) = case {
            ops.push(json!(["eq", "collection_id", c]));
        }
        if let Some(t) = tokens {
            ops.push(json!(["in", "token_address", t]));
        }
        if let Some(p) = platform {
            ops.push(json!(["eq", "platform", p]));
        }
        if let Some(g) = gt_id {
            ops.push(json!(["gt", "id", num_v(g)]));
        }
        if let Some(l) = lte_id {
            ops.push(json!(["lte", "id", num_v(l)]));
        }
        ops.push(json!(["limit", limit]));
        Value::Array(ops)
    }
}

impl richer_backtest::tick_source::TickQueryClient for FixtureTickClient {
    fn head_id(&mut self, case_collection_id: Option<&str>) -> Result<Option<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        let table = self.table(case_collection_id).to_string();
        let mut ops: Vec<Value> = vec![json!(["select", "id", null])];
        if let Some(c) = case_collection_id {
            ops.push(json!(["eq", "collection_id", c]));
        }
        ops.push(json!(["order", "id", {"ascending": false}]));
        ops.push(json!(["limit", 1]));
        let ops = Value::Array(ops);
        self.run_common("head", &table, ops.clone())?;
        let mut rows: Vec<Value> = self
            .rows
            .iter()
            .filter(|r| row_matches_filters(r, case_collection_id, None, None, None, None, None, None))
            .cloned()
            .collect();
        rows.sort_by(|a, b| row_id_num(b).partial_cmp(&row_id_num(a)).unwrap_or(std::cmp::Ordering::Equal));
        rows.truncate(1);
        self.calls.push(json!({
            "table": table, "kind": "head", "ops": ops, "outcome": "ok", "dataLength": rows.len()
        }));
        Ok(rows.first().map(|r| row_id_num(r)))
    }
    fn probe_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        platform: &str,
        query: &richer_backtest::tick_source::ProbeQuery,
    ) -> Result<Vec<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        let table = self.table(case_collection_id).to_string();
        let ops = self.select_ops(
            case_collection_id,
            Some(&query.tokens),
            Some(platform),
            query.gt_id,
            None,
            query.limit.unwrap_or(1),
        );
        self.run_common("probe", &table, ops.clone())?;
        let rows: Vec<Value> = self
            .rows
            .iter()
            .filter(|r| {
                row_matches_filters(
                    r,
                    case_collection_id,
                    Some(&query.tokens),
                    Some(platform),
                    None,
                    query.gt_id,
                    None,
                    None,
                )
            })
            .take(query.limit.unwrap_or(1))
            .cloned()
            .collect();
        self.calls.push(json!({
            "table": table, "kind": "probe", "ops": ops, "outcome": "ok", "dataLength": rows.len()
        }));
        Ok(rows.iter().map(row_id_num).collect())
    }
    fn anchor_exists(&mut self, case_collection_id: Option<&str>, id: f64) -> Result<bool, richer_backtest::tick_cache::codec::TickCacheError> {
        let table = self.table(case_collection_id).to_string();
        let mut ops: Vec<Value> = vec![json!(["select", "id", null])];
        if let Some(c) = case_collection_id {
            ops.push(json!(["eq", "collection_id", c]));
        }
        ops.push(json!(["eq", "id", num_v(id)]));
        ops.push(json!(["limit", 1]));
        let ops = Value::Array(ops);
        self.run_common("anchor", &table, ops.clone())?;
        let rows: Vec<Value> = self
            .rows
            .iter()
            .filter(|r| row_matches_filters(r, case_collection_id, None, None, None, None, None, Some(id)))
            .take(1)
            .cloned()
            .collect();
        self.calls.push(json!({
            "table": table, "kind": "anchor", "ops": ops, "outcome": "ok", "dataLength": rows.len()
        }));
        Ok(!rows.is_empty())
    }
    fn count_fetch_chunk(
        &mut self,
        case_collection_id: Option<&str>,
        query: &richer_backtest::tick_source::CountFetchQuery,
    ) -> Result<richer_backtest::tick_source::CountFetchPage, richer_backtest::tick_cache::codec::TickCacheError> {
        let table = self.table(case_collection_id).to_string();
        if let Some(inj) = self.inject.clone() {
            if !self.injected {
                self.injected = true;
                self.rows.push(inj);
            }
        }
        let mut ops: Vec<Value> = vec![json!([
            "select",
            richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS,
            {"count": "exact"}
        ])];
        if let Some(c) = case_collection_id {
            ops.push(json!(["eq", "collection_id", c]));
        }
        ops.push(json!(["in", "token_address", query.tokens]));
        ops.push(json!(["eq", "platform", query.platform]));
        ops.push(json!(["gt", "id", num_v(query.gt_id)]));
        ops.push(json!(["lte", "id", num_v(query.lte_id)]));
        ops.push(json!(["limit", query.limit]));
        let ops = Value::Array(ops);
        if let Some((mode, err)) = self.take_rule("count", &table) {
            if mode == "countNull" {
                self.calls.push(json!({
                    "table": table,
                    "kind": "count",
                    "ops": ops,
                    "outcome": "ok",
                    "count": Value::Null,
                    "dataLength": 0,
                }));
                return Ok(richer_backtest::tick_source::CountFetchPage {
                    count: None,
                    data: vec![],
                });
            }
            self.record_error("count", &table, ops, &mode, &err);
            let msg = err.get("message").and_then(|v| v.as_str()).unwrap_or("boom").to_string();
            return Err(richer_backtest::tick_cache::codec::TickCacheError::new(msg));
        }
        let filtered: Vec<Value> = self
            .rows
            .iter()
            .filter(|r| {
                row_matches_filters(
                    r,
                    case_collection_id,
                    Some(&query.tokens),
                    Some(&query.platform),
                    None,
                    Some(query.gt_id),
                    Some(query.lte_id),
                    None,
                )
            })
            .cloned()
            .collect();
        let count_f = filtered.len() as f64;
        let data: Vec<Value> = filtered.into_iter().take(query.limit).collect();
        let count_val = if self.count_null {
            None
        } else {
            Some(count_f + self.count_pad)
        };
        self.calls.push(json!({
            "table": table,
            "kind": "count",
            "ops": ops,
            "outcome": "ok",
            "dataLength": data.len(),
            "count": count_val.map(num_v).unwrap_or(Value::Null),
        }));
        let rows: Vec<richer_backtest::tick_cache::codec::TickRow> = data
            .iter()
            .map(|v| richer_backtest::tick_cache::codec::TickRow::from_value(&decode_input(v)))
            .collect();
        Ok(richer_backtest::tick_source::CountFetchPage {
            count: count_val,
            data: rows,
        })
    }
    fn keyset_page(
        &mut self,
        case_collection_id: Option<&str>,
        query: &richer_backtest::tick_source::KeysetQuery,
    ) -> Result<Vec<richer_backtest::tick_cache::codec::TickRow>, richer_backtest::tick_cache::codec::TickCacheError> {
        let table = self.table(case_collection_id).to_string();
        let mut ops: Vec<Value> = vec![json!([
            "select",
            richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS,
            null
        ])];
        if let Some(c) = case_collection_id {
            ops.push(json!(["eq", "collection_id", c]));
        }
        ops.push(json!(["eq", "token_address", query.token]));
        ops.push(json!(["eq", "platform", query.platform]));
        ops.push(json!(["gt", "id", num_v(query.gt_id)]));
        ops.push(json!(["lte", "id", num_v(query.lte_id)]));
        ops.push(json!(["order", "id", {"ascending": true}]));
        ops.push(json!(["limit", query.limit]));
        let ops = Value::Array(ops);
        self.run_common("keyset", &table, ops.clone())?;
        let mut filtered: Vec<Value> = self
            .rows
            .iter()
            .filter(|r| {
                row_matches_filters(
                    r,
                    case_collection_id,
                    Some(&[query.token.clone()]),
                    Some(&query.platform),
                    Some(&query.token),
                    Some(query.gt_id),
                    Some(query.lte_id),
                    None,
                )
            })
            .cloned()
            .collect();
        filtered.sort_by(|a, b| row_id_num(a).partial_cmp(&row_id_num(b)).unwrap_or(std::cmp::Ordering::Equal));
        filtered.truncate(query.limit);
        self.calls.push(json!({
            "table": table, "kind": "keyset", "ops": ops, "outcome": "ok", "dataLength": filtered.len()
        }));
        Ok(filtered
            .iter()
            .map(|v| richer_backtest::tick_cache::codec::TickRow::from_value(&decode_input(v)))
            .collect())
    }
}

#[test]
fn fixtures_tick_cache_probe_shapes() {
    use richer_backtest::tick_cache::state::TickSource;
    use richer_backtest::tick_source::{resolve_max_tick_rows, DbTickSource};
    let fx = get_fixture("tick-cache/tick_cache.json", "bt.tick_cache.probe_shapes");
    let mut results = Vec::new();
    for c in fx["input"]["cases"].as_array().unwrap() {
        let name = c["name"].as_str().unwrap();
        let method = c["method"].as_str().unwrap();
        let logger = RecordingLogger::new();
        let sleeper = richer_backtest::runtime::RecordingSleeper::new();
        let mut client = FixtureTickClient::new(c);
        let addresses: Vec<String> = c
            .get("addresses")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let platform = c.get("platform").and_then(|v| v.as_str()).unwrap_or("fourmeme").to_string();
        let case_id = c.get("caseCollectionId").and_then(|v| v.as_str()).map(|s| s.to_string());
        let prior = c.get("priorRowCount").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
        let max_rows = match c.get("maxTickRows").and_then(|v| v.as_f64()) {
            Some(x) => x,
            None => resolve_max_tick_rows(None),
        };
        let after_id = c.get("afterId").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let outcome: Value;
        let processed: usize;
        {
            let mut src = DbTickSource::new(
                &mut client,
                addresses,
                platform,
                case_id,
                prior,
                max_rows,
                &sleeper,
            );
            src.logger = Some(&logger);
            src.experiment_id = Some("bt-m2".into());
            match method {
                "fetchPlatformTicksRows" => {
                    match src.fetch_rows(after_id) {
                        Ok(rows) => {
                            let ids: Vec<f64> = rows.iter().map(|r| r.id_number).collect();
                            let ids_json = format!(
                                "[{}]",
                                ids.iter()
                                    .map(|x| richer_core::jsnum::number_to_string(*x))
                                    .collect::<Vec<_>>()
                                    .join(",")
                            );
                            let rows_val = if rows.len() <= 20 {
                                Value::Array(rows.iter().map(row_to_value).collect())
                            } else {
                                json!({"$jsUndefined": true})
                            };
                            outcome = json!({
                                "ok": true,
                                "result": {
                                    "rowCount": num_v(rows.len() as f64),
                                    "idsSha256": sha256_hex(ids_json.as_bytes()),
                                    "firstId": ids.first().map(|x| num_v(*x)).unwrap_or(Value::Null),
                                    "lastId": ids.last().map(|x| num_v(*x)).unwrap_or(Value::Null),
                                    "rows": rows_val,
                                }
                            });
                        }
                        Err(e) => outcome = json!({"ok": false, "error": throw_v("Error", &e.0)}),
                    }
                    processed = src.processed_data_points;
                }
                "probeIncrementalTickId" => {
                    match src.probe_max_id(after_id) {
                        Ok(v) => {
                            outcome = json!({"ok": true, "result": {"value": v.map(num_v).unwrap_or(Value::Null)}})
                        }
                        Err(e) => outcome = json!({"ok": false, "error": throw_v("Error", &e.0)}),
                    }
                    processed = src.processed_data_points;
                }
                "anchorRowExists" => {
                    let id = c.get("id").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    match src.anchor_exists(id) {
                        Ok(v) => outcome = json!({"ok": true, "result": {"value": v}}),
                        Err(e) => outcome = json!({"ok": false, "error": throw_v("Error", &e.0)}),
                    }
                    processed = src.processed_data_points;
                }
                "fetchHeadTickId" => {
                    match src.fetch_head_tick_id() {
                        Ok(v) => outcome = json!({"ok": true, "result": {"value": num_v(v)}}),
                        Err(e) => outcome = json!({"ok": false, "error": throw_v("Error", &e.0)}),
                    }
                    processed = src.processed_data_points;
                }
                other => panic!("unknown probe method {}", other),
            }
        }
        let delays: Vec<Value> = sleeper
            .recorded()
            .iter()
            .map(|d| num_v(*d as f64))
            .collect();
        results.push(json!({
            "name": name,
            "method": method,
            "outcome": outcome,
            "processedDataPoints": num_v(processed as f64),
            "logs": logs_json_any(&logger),
            "queries": client.calls,
            "timerDelays": delays,
        }));
    }
    let actual = json!({"results": results});
    let exp = fx["expected"].clone();
    assert_matches(&actual, &exp, "bt.tick_cache.probe_shapes");
}

// ── runner.task_result_parse parity ──

#[test]
fn fixtures_runner_task_result_parse() {
    use richer_backtest::task_result::{collect_task_result, TaskLogFile, TaskResultInput};
    let fx = get_fixture("runner/scope_planner.json", "bt.runner.task_result_parse");
    let cases = fx["input"]["cases"].as_array().unwrap();
    let tmp = ParityTmp::new("task-result");
    let root = tmp.root_str();
    let logs_dir = format!("{}/wt/logs", root);
    let _ = fs::create_dir_all(&logs_dir);
    let mut results = Vec::new();
    for c in cases {
        let task = &c["task"];
        let log_files: Vec<TaskLogFile> = c["logFiles"]
            .as_array()
            .map(|arr| {
                arr.iter()
                    .map(|lf| TaskLogFile {
                        name: lf["name"].as_str().unwrap().to_string(),
                        content: lf["content"].as_str().unwrap().to_string(),
                        mtime_ms: lf["mtimeMs"].as_f64().unwrap(),
                    })
                    .collect()
            })
            .unwrap_or_default();
        let code = c["code"].as_i64();
        let signal = c["signal"].as_str().map(|s| s.to_string());
        let input = TaskResultInput {
            task_id: task["id"].as_str().unwrap().to_string(),
            scope: task["scope"].as_str().unwrap().to_string(),
            frozen: c["frozen"].as_bool().unwrap_or(false),
            code,
            signal,
            timed_out: c["timedOut"].as_bool().unwrap_or(false),
            elapsed_ms: c["elapsedMs"].as_f64().unwrap_or(0.0),
            log_files,
            logs_dir: logs_dir.clone(),
            tag: c.get("tag").and_then(|v| v.as_str()).unwrap_or("tag").to_string(),
            out_path: None,
            timeout_s: 3600.0,
            expect_pack: "v185".to_string(),
            expect_pt: "PT333".to_string(),
            head: "abc1234".to_string(),
            now_ms: 1_798_101_460_316.0,
        };
        let out = collect_task_result(&input);
        let mut result_obj = Map::new();
        result_obj.insert("ok".into(), Value::Bool(out.ok));
        result_obj.insert("doneText".into(), Value::String(out.done_text));
        if let Some(lp) = out.log_path {
            result_obj.insert("logPath".into(), Value::String(lp));
        }
        if let Some(sl) = out.summary_line {
            result_obj.insert("summaryLine".into(), Value::String(sl));
        }
        let result_val = json!({"ok": true, "result": Value::Object(result_obj)});
        let notes: Vec<Value> = out.note_lines.into_iter().map(Value::String).collect();
        let mut entry = json!({
            "name": c["name"],
            "out": result_val,
            "noteLines": notes,
        });
        normalize_paths(&mut entry, &root);
        results.push(entry);
    }
    let actual = json!({"results": results});
    let mut expected = fx["expected"].clone();
    normalize_paths(&mut expected, &root);
    // QA B3 known fixture-oracle defect (to be re-recorded by integration-dev):
    // old harness passed `logs/<id>.out` while real runner uses
    // `logs/run-parallel-<TAG>-<id>.out`. Patch ONLY those two legacy note
    // fragments and count explicitly (no silent oracle rewrite); once the
    // fixture is re-recorded this count becomes 0.
    let mut legacy_outpath_patches = 0usize;
    if let Some(arr) = expected.get_mut("results").and_then(|v| v.as_array_mut()) {
        for r in arr.iter_mut() {
            if let Some(notes) = r.get_mut("noteLines").and_then(|v| v.as_array_mut()) {
                for n in notes.iter_mut() {
                    if let Some(text) = n.as_str() {
                        let patched = if text.contains("（out: __TMP__/wt/logs/exp6.out）") {
                            Some(text.replace(
                                "__TMP__/wt/logs/exp6.out",
                                "__TMP__/wt/logs/run-parallel-tag-exp6.out",
                            ))
                        } else if text.contains("（见 logs/exp5.out 尾部）") {
                            Some(text.replace(
                                "logs/exp5.out",
                                "logs/run-parallel-tag-exp5.out",
                            ))
                        } else {
                            None
                        };
                        if let Some(p) = patched {
                            legacy_outpath_patches += 1;
                            *n = Value::String(p);
                        }
                    }
                }
            }
        }
    }
    assert!(
        legacy_outpath_patches == 0 || legacy_outpath_patches == 2,
        "unexpected QA-B3 legacy oracle patch count {}",
        legacy_outpath_patches
    );
    if legacy_outpath_patches > 0 {
        eprintln!(
            "QA-B3: patched {} legacy task_result outPath notes in old fixture oracle (needs re-record)",
            legacy_outpath_patches
        );
    }
    assert_matches(&actual, &expected, "bt.runner.task_result_parse");
}

// ── hourly_stats.orchestration parity ──

struct FakeHourlyBackend {
    script: Value,
    calls: Vec<Value>,
    grad_err_counts: std::collections::HashMap<String, usize>,
}

fn t_value_date_ms(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Bool(b)) => if *b { 1.0 } else { 0.0 },
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => richer_backtest::time_iso::js_date_parse_ms(s),
        _ => f64::NAN,
    }
}

fn t_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

impl FakeHourlyBackend {
    fn new(script: &Value) -> Self {
        Self {
            script: script.clone(),
            calls: Vec::new(),
            grad_err_counts: std::collections::HashMap::new(),
        }
    }
}

impl richer_backtest::stats::hourly_service::HourlyBackend for FakeHourlyBackend {
    fn execute(
        &mut self,
        call: &richer_backtest::stats::hourly_service::HourlyCall,
        mode: richer_backtest::stats::hourly_service::QueryMode,
    ) -> richer_backtest::stats::hourly_service::HourlyQueryResult {
        use richer_backtest::stats::hourly_service::{
            call_to_json, HourlyQueryOp, HourlyQueryResult, QueryMode,
        };
        self.calls.push(call_to_json(call));
        let script = &self.script;
        if call.table == "experiments" {
            let row = script.get("experimentsRow").filter(|v| t_truthy(Some(v))).cloned();
            if mode == QueryMode::Single {
                if let Some(r) = row {
                    return HourlyQueryResult {
                        data: Some(vec![r]),
                        count: None,
                        error: None,
                    };
                }
                let msg = script
                    .get("experimentsError")
                    .and_then(|e| e.get("message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("行不存在")
                    .to_string();
                return HourlyQueryResult {
                    data: None,
                    count: None,
                    error: Some(msg),
                };
            }
            return HourlyQueryResult {
                data: Some(vec![]),
                count: None,
                error: None,
            };
        }
        if call.table == "experiment_tokens" {
            let mut offset = 0.0f64;
            for op in &call.ops {
                if let HourlyQueryOp::Range(a, _) = op {
                    offset = *a;
                }
            }
            let pages: Vec<Vec<Value>> = if let Some(p) = script.get("tokenPages").and_then(|v| v.as_array()) {
                p.iter()
                    .map(|pg| pg.as_array().cloned().unwrap_or_default())
                    .collect()
            } else if let Some(r) = script.get("tokenPagesRepeat").filter(|v| t_truthy(Some(v))) {
                let pages_n = r.get("pages").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let per_page = r.get("perPage").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let platform = r.get("platform").cloned().unwrap_or(Value::Null);
                let discovered_at = r.get("discovered_at").cloned().unwrap_or(Value::Null);
                let prefix = r
                    .get("token_addressPrefix")
                    .and_then(|v| v.as_str())
                    .unwrap_or("0xp");
                let mut page = Vec::with_capacity(per_page);
                for i in 0..per_page {
                    page.push(json!({
                        "token_address": format!("{}{}", prefix, i),
                        "platform": platform,
                        "discovered_at": discovered_at,
                    }));
                }
                vec![page; pages_n]
            } else {
                vec![vec![]]
            };
            let idx = if pages.is_empty() {
                0
            } else {
                let p = (offset / 1000.0).floor() as usize;
                p.min(pages.len() - 1)
            };
            let data = pages.get(idx).cloned().unwrap_or_default();
            return HourlyQueryResult {
                data: Some(data),
                count: None,
                error: None,
            };
        }
        if call.table == "wss_events" {
            let mut kind_ok = false;
            let mut platform = String::new();
            let mut s = f64::NAN;
            let mut e = f64::NAN;
            let mut limit = 1000.0f64;
            for op in &call.ops {
                match op {
                    HourlyQueryOp::Eq(c, v) if c == "kind" => kind_ok = v == "graduation",
                    HourlyQueryOp::Eq(c, v) if c == "platform" => platform = v.clone(),
                    HourlyQueryOp::Gte(c, v) if c == "block_time" => {
                        s = richer_backtest::time_iso::js_date_parse_ms(v)
                    }
                    HourlyQueryOp::Lt(c, v) if c == "block_time" => {
                        e = richer_backtest::time_iso::js_date_parse_ms(v)
                    }
                    HourlyQueryOp::Limit(n) => limit = *n,
                    _ => {}
                }
            }
            if !kind_ok {
                return HourlyQueryResult {
                    data: Some(vec![]),
                    count: Some(Some(0.0)),
                    error: None,
                };
            }
            let fail_cfg = script
                .get("gradFail")
                .and_then(|g| g.get(&platform))
                .filter(|v| t_truthy(Some(v)))
                .cloned();
            if let Some(cfg) = fail_cfg {
                let n = self.grad_err_counts.entry(platform.clone()).or_insert(0);
                *n += 1;
                let count = *n;
                let always = t_truthy(cfg.get("always"));
                let times = cfg.get("times").and_then(|v| v.as_f64()).unwrap_or(3.0);
                if always || count as f64 <= times {
                    if t_truthy(cfg.get("countNull")) {
                        return HourlyQueryResult {
                            data: Some(vec![]),
                            count: Some(None),
                            error: None,
                        };
                    }
                    if t_truthy(cfg.get("mismatch")) {
                        let mc = cfg.get("mismatchCount").and_then(|v| v.as_f64()).unwrap_or(5.0);
                        let iso_s = richer_backtest::time_iso::to_iso_string(s)
                            .unwrap_or_else(|_| "Invalid Date".to_string());
                        return HourlyQueryResult {
                            data: Some(vec![json!({"token_address": "0xa", "block_time": iso_s})]),
                            count: Some(Some(mc)),
                            error: None,
                        };
                    }
                    let msg = cfg
                        .get("error")
                        .and_then(|x| x.get("message"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("grad boom")
                        .to_string();
                    return HourlyQueryResult {
                        data: None,
                        count: None,
                        error: Some(msg),
                    };
                }
            }
            let source: Vec<Value> = if let Some(gb) = script.get("gradBulk").filter(|v| t_truthy(Some(v))) {
                let gb_count = gb.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
                let base = gb.get("startMs").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let gb_end = gb.get("endMs").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let prefix = gb.get("prefix").and_then(|v| v.as_str()).unwrap_or("0xbulk");
                let gb_platform = gb.get("platform").cloned().unwrap_or(Value::Null);
                let mut rows = Vec::with_capacity(gb_count as usize);
                for i in 0..gb_count {
                    let off = ((i as f64) * (gb_end - base) / (gb_count as f64)).floor();
                    let iso = richer_backtest::time_iso::to_iso_string(base + off)
                        .unwrap_or_else(|_| "Invalid Date".to_string());
                    rows.push(json!({
                        "platform": gb_platform,
                        "token_address": format!("{}{}", prefix, i),
                        "block_time": iso,
                    }));
                }
                rows
            } else {
                script
                    .get("gradRows")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default()
            };
            let filtered: Vec<Value> = source
                .into_iter()
                .filter(|r| {
                    let rp = r.get("platform").and_then(|v| v.as_str()).unwrap_or("");
                    if rp != platform {
                        return false;
                    }
                    let ms = t_value_date_ms(r.get("block_time"));
                    ms >= s && ms < e
                })
                .collect();
            let total = filtered.len() as f64;
            let data: Vec<Value> = filtered
                .into_iter()
                .take(limit as usize)
                .collect();
            return HourlyQueryResult {
                data: Some(data),
                count: Some(Some(total)),
                error: None,
            };
        }
        HourlyQueryResult {
            data: Some(vec![]),
            count: Some(Some(0.0)),
            error: None,
        }
    }
}

fn t_compact_calls(calls: &[Value]) -> Value {
    let mut by_table = Map::new();
    let mut first_by_table = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    let mut any_order = false;
    for c in calls {
        let table = c["table"].as_str().unwrap_or("").to_string();
        let cur = by_table.get(&table).and_then(|v| v.as_f64()).unwrap_or(0.0);
        by_table.insert(table.clone(), num_v(cur + 1.0));
        if !seen.contains(&table) {
            seen.push(table.clone());
            first_by_table.push(json!({"table": table, "ops": c["ops"]}));
        }
        if table == "wss_events" {
            if let Some(ops) = c["ops"].as_array() {
                if ops.iter().any(|o| o.as_array().and_then(|a| a.first()).and_then(|x| x.as_str()) == Some("order")) {
                    any_order = true;
                }
            }
        }
    }
    json!({
        "total": num_v(calls.len() as f64),
        "byTable": Value::Object(by_table),
        "firstByTable": first_by_table,
        "anyOrderOnWssEvents": any_order,
    })
}

#[test]
fn fixtures_hourly_stats_orchestration() {
    use richer_backtest::runtime::RecordingSleeper;
    use richer_backtest::stats::hourly_service::{HourlyCtx, HourlyStatsService};
    let fx = get_fixture("hourly/hourly_stats.json", "bt.hourly_stats.orchestration");
    let cases = fx["input"]["cases"].as_array().unwrap();
    let mut results = Vec::new();
    for c in cases {
        let script = c.get("script").cloned().unwrap_or_else(|| json!({}));
        let mut backend = FakeHourlyBackend::new(&script);
        let sleeper = RecordingSleeper::new();
        let ctx = HourlyCtx {
            now_ms: 1_798_101_460_316.0,
            sleeper: &sleeper,
        };
        let logger = RecordingLogger::new();
        let mut svc = HourlyStatsService::new(&logger);
        let exp_id = c.get("experimentId").and_then(|v| v.as_str()).unwrap_or("exp-1");
        let out: Value;
        let mut error_status: Option<u16> = None;
        if let Some(plan) = c.get("callsPlan").and_then(|v| v.as_array()) {
            let mut steps = Vec::new();
            for p in plan {
                let before = backend.calls.len();
                let opts = p.as_object().cloned().unwrap_or_default();
                let refresh = opts.get("refresh").and_then(|v| v.as_bool()).unwrap_or(false);
                match svc.get_hourly_stats(&mut backend, &ctx, exp_id, refresh) {
                    Ok(r) => {
                        let new_calls = backend.calls.len() - before;
                        let hours_len = r["hours"].as_array().map(|a| a.len()).unwrap_or(0);
                        steps.push(json!({
                            "opts": p,
                            "fresh": r["fresh"],
                            "cachedAt": r["cachedAt"],
                            "newCalls": num_v(new_calls as f64),
                            "resultSummary": {
                                "hoursLength": num_v(hours_len as f64),
                                "experiment": r["experiment"],
                                "warnings": r["warnings"],
                                "summary": r["summary"],
                                "heatThresholds": r["heatThresholds"],
                                "gradWeight": r["gradWeight"],
                            },
                        }));
                    }
                    Err(e) => {
                        error_status = e.status;
                        steps.push(json!({"opts": p, "error": throw_v("Error", &e.message)}));
                    }
                }
            }
            out = json!({"ok": true, "steps": steps});
        } else {
            let opts = c.get("opts").and_then(|v| v.as_object()).cloned().unwrap_or_default();
            let refresh = opts.get("refresh").and_then(|v| v.as_bool()).unwrap_or(false);
            match svc.get_hourly_stats(&mut backend, &ctx, exp_id, refresh) {
                Ok(r) => {
                    let include_full = c.get("includeFullHours").and_then(|v| v.as_bool()).unwrap_or(true);
                    if include_full {
                        out = json!({
                            "ok": true,
                            "fresh": r["fresh"],
                            "cachedAt": r["cachedAt"],
                            "result": r,
                        });
                    } else {
                        let hours = r["hours"].as_array().cloned().unwrap_or_default();
                        let first = hours.first().cloned().unwrap_or(Value::Null);
                        let last = hours.last().cloned().unwrap_or(Value::Null);
                        out = json!({
                            "ok": true,
                            "fresh": r["fresh"],
                            "result": {
                                "experiment": r["experiment"],
                                "warnings": r["warnings"],
                                "summary": r["summary"],
                                "heatThresholds": r["heatThresholds"],
                                "gradWeight": r["gradWeight"],
                                "hoursLength": num_v(hours.len() as f64),
                                "firstHour": first,
                                "lastHour": last,
                            },
                        });
                    }
                }
                Err(e) => {
                    error_status = e.status;
                    out = json!({"ok": false, "error": throw_v("Error", &e.message)});
                }
            }
        }
        let calls_out = if c.get("compactCalls").and_then(|v| v.as_bool()).unwrap_or(false) {
            t_compact_calls(&backend.calls)
        } else {
            Value::Array(backend.calls.clone())
        };
        let timers: Vec<Value> = sleeper.recorded().into_iter().map(|d| num_v(d as f64)).collect();
        let mut result_obj = json!({
            "name": c["name"],
            "out": out,
            "calls": calls_out,
            "timerDelays": timers,
        });
        // Forward-compatible with QA-B7 re-recorded fixtures: emit logs/status
        // only when the expected entry asks for them (old fixture stays valid).
        if let Some(er) = fx["expected"]["results"]
            .as_array()
            .and_then(|arr| arr.iter().find(|r| r["name"] == c["name"]))
        {
            if er.get("logs").is_some() {
                result_obj["logs"] = logs_json(&logger);
            }
            if er.get("status").is_some() {
                result_obj["status"] = error_status.map(|s| num_v(s as f64)).unwrap_or(Value::Null);
            }
        }
        results.push(result_obj);
    }
    let actual = json!({"results": results});
    assert_matches(&actual, &fx["expected"], "bt.hourly_stats.orchestration");
}

// ── tick_cache.sidecars parity ──

fn fixture_to_jsonvalue(v: &Value) -> JsonValue {
    decode_input(v)
}

struct SidecarRule {
    kind: String,
    platform: Option<String>,
    message: String,
    remaining: f64,
}

fn parse_sidecar_rules(script: Option<&Value>, default_kind: &str) -> Vec<SidecarRule> {
    let mut out = Vec::new();
    if let Some(rules) = script.and_then(|s| s.get("rules")).and_then(|r| r.as_array()) {
        for r in rules {
            let times = r.get("times").and_then(|v| v.as_f64()).unwrap_or(f64::INFINITY);
            out.push(SidecarRule {
                kind: r.get("kind").and_then(|v| v.as_str()).unwrap_or(default_kind).to_string(),
                platform: r.get("platform").and_then(|v| v.as_str()).map(|s| s.to_string()),
                message: r
                    .get("error")
                    .and_then(|e| e.get("message"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("boom")
                    .to_string(),
                remaining: times,
            });
        }
    }
    out
}

struct FakeTokenCreateSource {
    rows: Vec<JsonValue>,
    calls: Vec<Value>,
    rules: Vec<SidecarRule>,
    count_pad: f64,
    count_null: bool,
}

fn js_sidecar_cmp(row_val: Option<&JsonValue>, bound: &str) -> std::cmp::Ordering {
    match row_val {
        Some(JsonValue::String(s)) => s.as_str().cmp(bound),
        _ => std::cmp::Ordering::Less,
    }
}

impl FakeTokenCreateSource {
    fn new(phase: &Value, case: &Value) -> Self {
        let ds = phase.get("dataset").or_else(|| case.get("dataset")).cloned().unwrap_or_else(|| json!({}));
        let mut rows: Vec<JsonValue> = Vec::new();
        if let Some(tc) = ds.get("tokenCreate").and_then(|v| v.as_array()) {
            for r in tc {
                rows.push(fixture_to_jsonvalue(r));
            }
        } else if let Some(g) = ds.get("tokenCreateGenerator") {
            let count = g.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
            let start = g.get("startMs").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let end = g.get("endMs").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let prefix = g.get("prefix").and_then(|v| v.as_str()).unwrap_or("0xbulk");
            let start_id = g.get("startId").and_then(|v| v.as_u64()).unwrap_or(1);
            let platform = g.get("platform").cloned().unwrap_or(Value::Null);
            for i in 0..count {
                let t = start + (((i as f64) * (end - start)) / (count as f64)).floor();
                let iso = richer_backtest::time_iso::to_iso_string(t)
                    .unwrap_or_else(|_| "Invalid Date".to_string());
                let tok = format!("{}{:06}", prefix, i);
                rows.push(decode_input(&json!({
                    "id": start_id as f64 + i as f64,
                    "token_address": tok,
                    "platform": platform,
                    "block_time": iso,
                    "payload": {
                        "symbol": format!("S{}", i),
                        "name": format!("N{}", i),
                        "creator": format!("0xc{}", i),
                        "totalSupply": 1000000,
                        "txHash": format!("0xt{}", i),
                    },
                })));
            }
        }
        let script = phase.get("script");
        let count_pad = script.and_then(|s| s.get("countPad")).and_then(|v| v.as_f64()).unwrap_or(0.0);
        let count_null = script
            .and_then(|s| s.get("countNull"))
            .and_then(|v| v.as_bool())
            .unwrap_or(false);
        Self {
            rows,
            calls: Vec::new(),
            rules: parse_sidecar_rules(script, "tokenCreate"),
            count_pad,
            count_null,
        }
    }
}

impl richer_backtest::tick_cache::sidecar::TokenCreateSource for FakeTokenCreateSource {
    fn fetch_window(
        &mut self,
        platform: &str,
        start_ms: f64,
        end_ms: f64,
    ) -> Result<richer_backtest::tick_cache::sidecar::WindowPage, richer_backtest::tick_cache::codec::TickCacheError> {
        let iso_s = richer_backtest::time_iso::to_iso_string(start_ms).unwrap_or_else(|_| "Invalid Date".to_string());
        let iso_e = richer_backtest::time_iso::to_iso_string(end_ms).unwrap_or_else(|_| "Invalid Date".to_string());
        let ops = json!([
            ["select", "id, token_address, platform, payload, block_time", {"count": "exact"}],
            ["eq", "kind", "token_create"],
            ["eq", "platform", platform],
            ["gte", "block_time", iso_s],
            ["lte", "block_time", iso_e],
            ["limit", 1000],
        ]);
        for r in self.rules.iter_mut() {
            if r.kind != "tokenCreate" || r.remaining <= 0.0 {
                continue;
            }
            if let Some(rp) = &r.platform {
                if rp != platform {
                    continue;
                }
            }
            r.remaining -= 1.0;
            self.calls.push(json!({
                "table": "wss_events",
                "kind": "tokenCreate",
                "ops": ops,
                "outcome": "error",
                "error": {"message": r.message},
            }));
            return Err(richer_backtest::tick_cache::codec::TickCacheError(
                r.message.clone(),
            ));
        }
        let filtered: Vec<JsonValue> = self
            .rows
            .iter()
            .filter(|row| {
                let plat_ok = matches!(row.get("platform"), Some(JsonValue::String(p)) if p == platform);
                let bt = row.get("block_time");
                plat_ok
                    && js_sidecar_cmp(bt, &iso_s) != std::cmp::Ordering::Less
                    && js_sidecar_cmp(bt, &iso_e) != std::cmp::Ordering::Greater
            })
            .cloned()
            .collect();
        let filtered_count = filtered.len() as f64;
        let data: Vec<JsonValue> = filtered.into_iter().take(1000).collect();
        let data_len = data.len() as f64;
        let count_val: Value = if self.count_null {
            Value::Null
        } else {
            num_v(filtered_count + self.count_pad)
        };
        self.calls.push(json!({
            "table": "wss_events",
            "kind": "tokenCreate",
            "ops": ops,
            "outcome": "ok",
            "dataLength": num_v(data_len),
            "count": count_val,
        }));
        let count = if self.count_null {
            None
        } else {
            Some(filtered_count + self.count_pad)
        };
        let data_rows = data
            .into_iter()
            .map(|row| {
                let get = |k: &str| row.get(k).cloned().unwrap_or(JsonValue::Null);
                richer_backtest::tick_cache::sidecar::WindowEventRow {
                    token_address: get("token_address"),
                    platform: get("platform"),
                    payload: get("payload"),
                    block_time: get("block_time"),
                }
            })
            .collect();
        Ok(richer_backtest::tick_cache::sidecar::WindowPage {
            count,
            data: data_rows,
        })
    }
}

struct FakeGraduationSource {
    rows: Vec<JsonValue>,
    calls: Vec<Value>,
    rules: Vec<SidecarRule>,
    has_case_channel: bool,
}

impl FakeGraduationSource {
    fn new(phase: &Value, case: &Value, case_collection_id: Option<&str>) -> Self {
        let ds = phase.get("dataset").or_else(|| case.get("dataset")).cloned().unwrap_or_else(|| json!({}));
        let mut rows: Vec<JsonValue> = Vec::new();
        if let Some(gr) = ds.get("graduation").and_then(|v| v.as_array()) {
            for r in gr {
                let mut jv = fixture_to_jsonvalue(r);
                if let JsonValue::Object(entries) = &mut jv {
                    entries.insert(0, ("kind".to_string(), JsonValue::String("graduation".to_string())));
                    if let Some(cid) = case_collection_id {
                        entries.push(("collection_id".to_string(), JsonValue::String(cid.to_string())));
                    }
                }
                rows.push(jv);
            }
        }
        let script = phase.get("script");
        Self {
            rows,
            calls: Vec::new(),
            rules: parse_sidecar_rules(script, "graduation"),
            has_case_channel: case_collection_id.is_some(),
        }
    }
}

impl richer_backtest::tick_cache::sidecar::GraduationSource for FakeGraduationSource {
    fn fetch_batch(
        &mut self,
        case_collection_id: Option<&str>,
        batch: &[String],
    ) -> Result<Vec<richer_backtest::tick_cache::sidecar::GradRow>, richer_backtest::tick_cache::codec::TickCacheError> {
        let table = if case_collection_id.is_some() {
            "case_events"
        } else {
            "wss_events"
        };
        let mut ops: Vec<Value> = vec![json!(["select", "token_address, payload, block_time", null])];
        if let Some(cid) = case_collection_id {
            ops.push(json!(["eq", "collection_id", cid]));
        }
        ops.push(json!(["eq", "kind", "graduation"]));
        let batch_vals: Vec<Value> = batch.iter().map(|s| Value::String(s.clone())).collect();
        ops.push(json!(["in", "token_address", batch_vals]));
        let ops_val = Value::Array(ops);
        for r in self.rules.iter_mut() {
            if r.kind != "graduation" || r.remaining <= 0.0 {
                continue;
            }
            r.remaining -= 1.0;
            self.calls.push(json!({
                "table": table,
                "kind": "graduation",
                "ops": ops_val,
                "outcome": "error",
                "error": {"message": r.message},
            }));
            return Err(richer_backtest::tick_cache::codec::TickCacheError(
                r.message.clone(),
            ));
        }
        let _ = self.has_case_channel;
        let rows: Vec<JsonValue> = self
            .rows
            .iter()
            .filter(|row| {
                if let Some(cid) = case_collection_id {
                    match row.get("collection_id") {
                        Some(JsonValue::String(x)) if x == cid => {}
                        _ => return false,
                    }
                }
                let kind_ok = matches!(row.get("kind"), Some(JsonValue::String(k)) if k == "graduation");
                let addr_ok = match row.get("token_address") {
                    Some(JsonValue::String(a)) => batch.iter().any(|b| b == a),
                    _ => false,
                };
                kind_ok && addr_ok
            })
            .cloned()
            .collect();
        let data_len = rows.len() as f64;
        self.calls.push(json!({
            "table": table,
            "kind": "graduation",
            "ops": ops_val,
            "outcome": "ok",
            "dataLength": num_v(data_len),
        }));
        Ok(rows
            .into_iter()
            .map(|row| {
                let get = |k: &str| row.get(k).cloned().unwrap_or(JsonValue::Null);
                richer_backtest::tick_cache::sidecar::GradRow {
                    token_address: get("token_address"),
                    payload: get("payload"),
                    block_time: get("block_time"),
                }
            })
            .collect())
    }
}

fn json_set_path(obj: &mut JsonValue, path: &[String], val: JsonValue) {
    if path.is_empty() {
        return;
    }
    if let JsonValue::Object(entries) = obj {
        if path.len() == 1 {
            let last = &path[0];
            if let Some(slot) = entries.iter_mut().find(|(k, _)| k == last) {
                slot.1 = val;
            } else {
                entries.push((last.clone(), val));
            }
        } else {
            if !entries.iter().any(|(k, _)| k == &path[0]) {
                entries.push((path[0].clone(), JsonValue::Object(Vec::new())));
            }
            if let Some(pos) = entries.iter().position(|(k, _)| k == &path[0]) {
                json_set_path(&mut entries[pos].1, &path[1..], val);
            }
        }
    }
}

fn json_del_path(obj: &mut JsonValue, path: &[String]) {
    if path.is_empty() {
        return;
    }
    if let JsonValue::Object(entries) = obj {
        if path.len() == 1 {
            entries.retain(|(k, _)| k != &path[0]);
        } else if let Some(pos) = entries.iter().position(|(k, _)| k == &path[0]) {
            json_del_path(&mut entries[pos].1, &path[1..]);
        }
    }
}

fn sidecar_apply_spec(case_dir: &std::path::Path, scope_key: &str, filename: &str, spec: &Value) {
    if spec.is_null() {
        return;
    }
    let dir = case_dir.join(scope_key);
    let abs = dir.join(filename);
    if let Some(raw) = spec.get("rawText").and_then(|v| v.as_str()) {
        let _ = fs::create_dir_all(&dir);
        fs::write(&abs, raw.as_bytes()).unwrap();
        return;
    }
    let mut obj: Option<JsonValue> = if spec.get("baseFromExisting").and_then(|v| v.as_bool()).unwrap_or(false) {
        let txt = fs::read_to_string(&abs).unwrap_or_default();
        Some(js_json::parse_json(&txt).unwrap_or(JsonValue::Null))
    } else if let Some(base) = spec.get("base") {
        Some(fixture_to_jsonvalue(base))
    } else {
        None
    };
    if let Some(obj) = obj.as_mut() {
        for m in spec.get("mutate").and_then(|v| v.as_array()).map(|a| a.as_slice()).unwrap_or(&[]) {
            let path: Vec<String> = m["path"]
                .as_array()
                .map(|a| a.iter().map(|x| x.as_str().unwrap_or("").to_string()).collect())
                .unwrap_or_default();
            if path.is_empty() {
                continue;
            }
            match m["op"].as_str().unwrap_or("") {
                "set" => json_set_path(obj, &path, fixture_to_jsonvalue(&m["value"])),
                "del" => json_del_path(obj, &path),
                _ => {}
            }
        }
        let _ = fs::create_dir_all(&dir);
        fs::write(&abs, obj.stringify().as_bytes()).unwrap();
    }
}

fn sidecar_summary_entries(entries: &[(JsonValue, JsonValue)]) -> Value {
    let mut keys: Vec<String> = entries.iter().map(|(k, _)| k.js_to_string()).collect();
    let keys_sample = if entries.len() <= 5 {
        Value::Array(keys.iter().map(|k| Value::String(k.clone())).collect())
    } else {
        json!({"$jsUndefined": true})
    };
    keys.sort();
    let sha = sha256_hex(keys.join("\n").as_bytes());
    let first = if entries.len() <= 5 {
        entries
            .first()
            .map(|(k, v)| Value::Array(vec![encode_json(k), encode_json(v)]))
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let last = if entries.len() <= 5 {
        entries
            .last()
            .map(|(k, v)| Value::Array(vec![encode_json(k), encode_json(v)]))
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    json!({
        "size": num_v(entries.len() as f64),
        "firstEntry": first,
        "lastEntry": last,
        "keysSha256Sorted": sha,
        "keysSample": keys_sample,
    })
}

fn entries_out_json(entries: &[(JsonValue, JsonValue)]) -> Value {
    Value::Array(
        entries
            .iter()
            .map(|(k, v)| Value::Array(vec![encode_json(k), encode_json(v)]))
            .collect(),
    )
}

fn sidecar_logs(logger: &RecordingLogger) -> Value {
    logs_json(logger)
}

fn sorted_queries(calls: &[Value]) -> Value {
    let mut items: Vec<String> = calls.iter().map(|c| c.to_string()).collect();
    items.sort();
    Value::Array(
        items
            .into_iter()
            .map(|s| serde_json::from_str(&s).unwrap())
            .collect(),
    )
}

fn snapshot_summary_artifacts(case_dir: &std::path::Path) -> Value {
    let mut v = snapshot_artifacts(case_dir, false, false);
    if let Some(files) = v.get_mut("files").and_then(|f| f.as_array_mut()) {
        for f in files.iter_mut() {
            if let Some(obj) = f.as_object_mut() {
                obj.remove("sha256");
            }
        }
    }
    v
}

#[test]
fn fixtures_tick_cache_sidecars() {
    use richer_backtest::logging::{Logger, RecordingLogger};
    use richer_backtest::runtime::RecordingSleeper;
    use richer_backtest::tick_cache::codec;
    use richer_backtest::tick_cache::sidecar;
    use richer_backtest::tick_cache::state::TickCache;
    let fx = get_fixture("tick-cache/tick_cache.json", "bt.tick_cache.sidecars");
    let tmp = ParityTmp::new("sidecars");
    let root = tmp.root_str();
    let saved_at = "2026-12-24T08:37:40.316Z";
    let now_ms = 1_798_101_460_316.0;

    // ── tokenMeta ──
    let mut tm_cases_out = Vec::new();
    for c in fx["input"]["tokenMeta"]["cases"].as_array().unwrap() {
        let case_dir = tmp.root.join(format!("tm-{}", c["name"].as_str().unwrap()));
        fs::create_dir_all(&case_dir).unwrap();
        let clock = richer_core::FixedClock::from_i64(now_ms as i64);
        let mut phases_out = Vec::new();
        for phase in c["phases"].as_array().unwrap() {
            let scope_key = phase
                .get("scopeKey")
                .or_else(|| c.get("scopeKey"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let platforms: Vec<String> = phase
                .get("platforms")
                .or_else(|| c.get("platforms"))
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_else(|| vec!["fourmeme".to_string()]);
            let start_ms = phase.get("startMs").or_else(|| c.get("startMs")).and_then(|v| v.as_f64());
            let end_ms = phase.get("endMs").or_else(|| c.get("endMs")).and_then(|v| v.as_f64());
            let source_experiment_id = phase
                .get("sourceExperimentId")
                .or_else(|| c.get("sourceExperimentId"))
                .and_then(|v| if v.is_null() { None } else { v.as_str() });
            let case_collection_id = phase
                .get("caseCollectionId")
                .or_else(|| c.get("caseCollectionId"))
                .and_then(|v| if v.is_null() { None } else { v.as_str() });
            let frozen = phase.get("frozen").and_then(|v| v.as_bool()).unwrap_or(false);
            let summary_only = phase.get("summaryOnly").and_then(|v| v.as_bool()).unwrap_or(false);
            let pk = codec::platform_key(&platforms);
            let filename = codec::token_meta_filename(scope_key, &pk);
            if let Some(spec) = phase.get("preSidecarSpec") {
                sidecar_apply_spec(&case_dir, scope_key, &filename, spec);
            }
            let can_use = !scope_key.is_empty() && source_experiment_id.is_none() && case_collection_id.is_none();
            let logger = RecordingLogger::new();
            let sleeper = RecordingSleeper::new();
            let cache = TickCache::new(&case_dir, Some("bt-m2".into()), None, &logger, &clock);
            let mut source = FakeTokenCreateSource::new(phase, c);
            let mut outcome: Value;
            let mut entries_for_out: Vec<(JsonValue, JsonValue)> = Vec::new();
            if frozen && can_use {
                let read = cache.read_meta_json(scope_key, &filename);
                let res = match read {
                    Err(e) => Err(e),
                    Ok(loaded) => {
                        let r = sidecar::validate_token_meta_frozen(
                            loaded,
                            scope_key,
                            &platforms,
                            &pk,
                            start_ms,
                            end_ms,
                            &filename,
                            &logger,
                            Some("bt-m2"),
                        );
                        r.map(|fc| fc.map.raw_entries())
                    }
                };
                match res {
                    Ok(entries) => {
                        entries_for_out = entries;
                        outcome = json!({"ok": true});
                    }
                    Err(e) => {
                        outcome = json!({"ok": false, "error": throw_v("Error", &e.0)});
                    }
                }
            } else {
                let built = sidecar::build_token_meta_sidecar(
                    &platforms,
                    scope_key,
                    start_ms,
                    end_ms,
                    &mut source,
                    &sleeper,
                    &logger,
                    Some("bt-m2"),
                    saved_at,
                );
                match built {
                    Ok(sc) => {
                        if can_use {
                            if let Err(e) = cache.write_meta_json(scope_key, &filename, &sc.json) {
                                logger.log(
                                    richer_backtest::logging::LogLevel::Warn,
                                    Some("bt-m2"),
                                    "BacktestEngine",
                                    &format!(
                                        "窗口 token 元数据 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: {}",
                                        e.0
                                    ),
                                );
                            }
                        }
                        let map = sidecar::token_meta_map_from_entries(&sc.entries);
                        entries_for_out = map.raw_entries();
                        outcome = json!({"ok": true});
                    }
                    Err(e) => {
                        outcome = json!({"ok": false, "error": throw_v("Error", &e.0)});
                    }
                }
            }
            if summary_only {
                outcome["tokenMetaSummary"] = sidecar_summary_entries(&entries_for_out);
            } else {
                outcome["tokenMetaEntries"] = entries_out_json(&entries_for_out);
            }
            let queries = if summary_only {
                sorted_queries(&source.calls)
            } else {
                Value::Array(source.calls.clone())
            };
            let artifacts = if summary_only {
                snapshot_summary_artifacts(&case_dir)
            } else {
                snapshot_artifacts(&case_dir, false, true)
            };
            let timers: Vec<Value> = sleeper.recorded().into_iter().map(|d| num_v(d as f64)).collect();
            phases_out.push(json!({
                "name": phase["name"],
                "outcome": outcome,
                "logs": sidecar_logs(&logger),
                "queries": queries,
                "timerDelays": timers,
                "artifacts": artifacts,
            }));
        }
        tm_cases_out.push(json!({"name": c["name"], "phases": phases_out}));
    }

    // ── graduation ──
    let mut gr_cases_out = Vec::new();
    for c in fx["input"]["graduation"]["cases"].as_array().unwrap() {
        let case_dir = tmp.root.join(format!("gr-{}", c["name"].as_str().unwrap()));
        fs::create_dir_all(&case_dir).unwrap();
        let clock = richer_core::FixedClock::from_i64(now_ms as i64);
        let mut phases_out = Vec::new();
        for phase in c["phases"].as_array().unwrap() {
            let scope_opt: Option<&str> = match phase.get("scopeKey").or_else(|| c.get("scopeKey")) {
                Some(Value::String(s)) => Some(s.as_str()),
                _ => None,
            };
            let platforms: Vec<String> = phase
                .get("platforms")
                .or_else(|| c.get("platforms"))
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_else(|| vec!["fourmeme".to_string()]);
            let start_ms = phase.get("startMs").or_else(|| c.get("startMs")).and_then(|v| v.as_f64());
            let end_ms = phase.get("endMs").or_else(|| c.get("endMs")).and_then(|v| v.as_f64());
            let case_collection_id = phase
                .get("caseCollectionId")
                .or_else(|| c.get("caseCollectionId"))
                .and_then(|v| if v.is_null() { None } else { v.as_str() });
            let addresses: Vec<String> = phase
                .get("tokenMetaAddresses")
                .or_else(|| c.get("tokenMetaAddresses"))
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            let frozen = phase.get("frozen").and_then(|v| v.as_bool()).unwrap_or(false);
            let pk = codec::platform_key(&platforms);
            let digest = codec::addr_digest(&addresses);
            let grad_file = scope_opt.map(|sk| {
                codec::graduation_filename(sk, &pk, start_ms, end_ms, &digest)
            });
            if let (Some(spec), Some(sk), Some(gf)) = (phase.get("preSidecarSpec"), scope_opt, grad_file.as_deref()) {
                sidecar_apply_spec(&case_dir, sk, gf, spec);
            }
            let can_use = scope_opt.is_some();
            let logger = RecordingLogger::new();
            let sleeper = RecordingSleeper::new();
            let cache = TickCache::new(&case_dir, Some("bt-m2".into()), None, &logger, &clock);
            let mut source = FakeGraduationSource::new(phase, c, case_collection_id);
            let mut outcome: Value;
            let mut events_for_out: Vec<sidecar::GradEvent> = Vec::new();
            let get_client_calls: f64;
            if frozen && can_use {
                get_client_calls = 0.0;
                let sk = scope_opt.unwrap_or("");
                let gf = grad_file.clone().unwrap_or_default();
                let read = cache.read_meta_json(sk, &gf);
                let res = match read {
                    Err(e) => Err(e),
                    Ok(loaded) => sidecar::validate_graduation_frozen(
                        loaded,
                        sk,
                        &pk,
                        start_ms,
                        end_ms,
                        &digest,
                        addresses.len(),
                        &gf,
                        &logger,
                        Some("bt-m2"),
                    ),
                };
                match res {
                    Ok(events) => {
                        events_for_out = events;
                        outcome = json!({"ok": true});
                    }
                    Err(e) => {
                        outcome = json!({"ok": false, "error": throw_v("Error", &e.0)});
                    }
                }
            } else {
                get_client_calls = 1.0;
                let sk = scope_opt.unwrap_or("");
                let built = sidecar::build_graduation_sidecar(
                    sk,
                    &platforms,
                    start_ms,
                    end_ms,
                    &addresses,
                    case_collection_id,
                    &mut source,
                    &sleeper,
                    &logger,
                    Some("bt-m2"),
                    saved_at,
                );
                match built {
                    Ok(sc) => {
                        if can_use {
                            if let Some(gf) = grad_file.as_deref() {
                                if let Err(e) = cache.write_meta_json(sk, gf, &sc.json) {
                                    logger.log(
                                        richer_backtest::logging::LogLevel::Warn,
                                        Some("bt-m2"),
                                        "BacktestEngine",
                                        &format!(
                                            "graduation 事件 sidecar 写入失败（不影响本次装载；frozen 模式需预热成功）: {}",
                                            e.0
                                        ),
                                    );
                                }
                            }
                        }
                        events_for_out = sc.events;
                        outcome = json!({"ok": true});
                    }
                    Err(e) => {
                        outcome = json!({"ok": false, "error": throw_v("Error", &e.0)});
                    }
                }
            }
            let ev_json: Vec<Value> = events_for_out.iter().map(|e| encode_json(&e.to_json())).collect();
            outcome["graduationEvents"] = Value::Array(ev_json);
            let timers: Vec<Value> = sleeper.recorded().into_iter().map(|d| num_v(d as f64)).collect();
            phases_out.push(json!({
                "name": phase["name"],
                "outcome": outcome,
                "getClientCalls": num_v(get_client_calls),
                "logs": sidecar_logs(&logger),
                "queries": Value::Array(source.calls.clone()),
                "timerDelays": timers,
                "artifacts": snapshot_artifacts(&case_dir, false, true),
            }));
        }
        gr_cases_out.push(json!({"name": c["name"], "phases": phases_out}));
    }

    let mut actual = json!({
        "tokenMeta": {"cases": tm_cases_out},
        "graduation": {"cases": gr_cases_out},
    });
    normalize_paths(&mut actual, &root);
    let mut expected = fx["expected"].clone();
    normalize_paths(&mut expected, &root);
    assert_matches(&actual, &expected, "bt.tick_cache.sidecars");
}

// ── tick_cache.engine_load parity ──

struct FakeEngineClient {
    rows: Vec<Value>,
    calls: Vec<Value>,
}

impl FakeEngineClient {
    fn new(rows: &[Value]) -> Self {
        Self {
            rows: rows.to_vec(),
            calls: Vec::new(),
        }
    }

    fn match_rows(&self, ops: &[Value]) -> Vec<Value> {
        // ops are serde JSON arrays like ["in","token_address",[...]], ["gt","id",0], ...
        let mut rows = self.rows.clone();
        for op in ops {
            let arr = match op.as_array() {
                Some(a) if a.len() >= 3 => a,
                _ => continue,
            };
            let fn_name = arr[0].as_str().unwrap_or("");
            let col = arr[1].as_str().unwrap_or("");
            let val = &arr[2];
            match fn_name {
                "eq" => rows.retain(|r| r.get(col) == Some(val)),
                "in" => {
                    if let Some(list) = val.as_array() {
                        rows.retain(|r| {
                            r.get(col)
                                .map(|x| list.iter().any(|v| v == x))
                                .unwrap_or(false)
                        });
                    }
                }
                "gt" => rows.retain(|r| {
                    let Some(rv) = r.get(col).and_then(|x| x.as_f64()) else {
                        return false;
                    };
                    let Some(vv) = val.as_f64() else { return false };
                    rv > vv
                }),
                "gte" => rows.retain(|r| {
                    let Some(rv) = r.get(col).and_then(|x| x.as_f64()) else {
                        return false;
                    };
                    let Some(vv) = val.as_f64() else { return false };
                    rv >= vv
                }),
                "lt" => rows.retain(|r| {
                    let Some(rv) = r.get(col).and_then(|x| x.as_f64()) else {
                        return false;
                    };
                    let Some(vv) = val.as_f64() else { return false };
                    rv < vv
                }),
                "lte" => rows.retain(|r| {
                    let Some(rv) = r.get(col).and_then(|x| x.as_f64()) else {
                        return false;
                    };
                    let Some(vv) = val.as_f64() else { return false };
                    rv <= vv
                }),
                _ => {}
            }
        }
        for op in ops {
            if let Some(arr) = op.as_array() {
                if arr.len() >= 3 && arr[0].as_str() == Some("order") {
                    let col = arr[1].as_str().unwrap_or("");
                    let asc = arr[2].get("ascending").and_then(|v| v.as_bool()).unwrap_or(true);
                    rows.sort_by(|a, b| {
                        let av = a.get(col);
                        let bv = b.get(col);
                        let cmp = match (av.and_then(|x| x.as_f64()), bv.and_then(|x| x.as_f64())) {
                            (Some(x), Some(y)) => x.partial_cmp(&y).unwrap_or(std::cmp::Ordering::Equal),
                            _ => std::cmp::Ordering::Equal,
                        };
                        if asc { cmp } else { cmp.reverse() }
                    });
                }
            }
        }
        if let Some(limit) = ops.iter().find_map(|op| {
            let arr = op.as_array()?;
            if arr.first().and_then(|x| x.as_str()) == Some("limit") {
                arr.get(1).and_then(|x| x.as_u64())
            } else {
                None
            }
        }) {
            rows.truncate(limit as usize);
        }
        rows
    }

    fn record(&mut self, table: &str, ops: Value, data_len: usize, count: Option<Value>) {
        let mut rec = Map::new();
        rec.insert("table".into(), json!(table));
        rec.insert("kind".into(), json!("any"));
        rec.insert("ops".into(), ops);
        rec.insert("outcome".into(), json!("ok"));
        rec.insert("dataLength".into(), num_v(data_len as f64));
        if let Some(c) = count {
            rec.insert("count".into(), c);
        }
        self.calls.push(Value::Object(rec));
    }
}

impl richer_backtest::tick_source::TickQueryClient for FakeEngineClient {
    fn head_id(&mut self, _case: Option<&str>) -> Result<Option<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        let ops = json!([
            ["select", "id", null],
            ["order", "id", {"ascending": false}],
            ["limit", 1],
        ]);
        let rows = self.match_rows(ops.as_array().unwrap());
        let len = rows.len();
        let id = rows.first().and_then(|r| r.get("id")).and_then(|v| v.as_f64());
        self.record("wss_price_ticks", ops, len, None);
        Ok(id)
    }

    fn probe_chunk(
        &mut self,
        _case: Option<&str>,
        _platform: &str,
        query: &richer_backtest::tick_source::ProbeQuery,
    ) -> Result<Vec<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        let mut ops: Vec<Value> = vec![
            json!(["select", "id", null]),
            json!(["in", "token_address", query.tokens]),
            json!(["eq", "platform", query.platform]),
        ];
        if let Some(gt) = query.gt_id {
            ops.push(json!(["gt", "id", num_v(gt)]));
        }
        if let Some(l) = query.limit {
            ops.push(json!(["limit", num_v(l as f64)]));
        }
        let ops_val = Value::Array(ops);
        let rows = self.match_rows(ops_val.as_array().unwrap());
        let len = rows.len();
        let ids: Vec<f64> = rows
            .iter()
            .filter_map(|r| r.get("id").and_then(|v| v.as_f64()))
            .collect();
        self.record("wss_price_ticks", ops_val, len, None);
        Ok(ids)
    }

    fn anchor_exists(
        &mut self,
        _case: Option<&str>,
        id: f64,
    ) -> Result<bool, richer_backtest::tick_cache::codec::TickCacheError> {
        let ops = json!([
            ["select", "id", null],
            ["eq", "id", num_v(id)],
            ["limit", 1],
        ]);
        let rows = self.match_rows(ops.as_array().unwrap());
        let len = rows.len();
        self.record("wss_price_ticks", ops, len, None);
        Ok(len > 0)
    }

    fn count_fetch_chunk(
        &mut self,
        _case: Option<&str>,
        query: &richer_backtest::tick_source::CountFetchQuery,
    ) -> Result<richer_backtest::tick_source::CountFetchPage, richer_backtest::tick_cache::codec::TickCacheError> {
        let ops = json!([
            ["select", richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS, {"count": "exact"}],
            ["in", "token_address", query.tokens],
            ["eq", "platform", query.platform],
            ["gt", "id", num_v(query.gt_id)],
            ["lte", "id", num_v(query.lte_id)],
            ["limit", num_v(query.limit as f64)],
        ]);
        // count is over filtered rows BEFORE limit
        let all = self.match_rows_without_limit(ops.as_array().unwrap());
        let total = all.len() as f64;
        let rows: Vec<Value> = all.into_iter().take(query.limit).collect();
        let len = rows.len();
        self.record(
            "wss_price_ticks",
            ops,
            len,
            Some(if query.count_exact { num_v(total) } else { Value::Null }),
        );
        let data = rows.iter().map(|r| row_from_db_text(&r.to_string())).collect();
        Ok(richer_backtest::tick_source::CountFetchPage {
            count: Some(total),
            data,
        })
    }

    fn keyset_page(
        &mut self,
        _case: Option<&str>,
        query: &richer_backtest::tick_source::KeysetQuery,
    ) -> Result<Vec<richer_backtest::tick_cache::codec::TickRow>, richer_backtest::tick_cache::codec::TickCacheError> {
        let ops = json!([
            ["select", richer_backtest::tick_cache::codec::TICK_SELECT_COLUMNS, null],
            ["eq", "token_address", query.token],
            ["eq", "platform", query.platform],
            ["gt", "id", num_v(query.gt_id)],
            ["lte", "id", num_v(query.lte_id)],
            ["order", "id", {"ascending": query.order_id_asc}],
            ["limit", num_v(query.limit as f64)],
        ]);
        let rows = self.match_rows(ops.as_array().unwrap());
        let len = rows.len();
        self.record("wss_price_ticks", ops, len, None);
        Ok(rows.iter().map(|r| row_from_db_text(&r.to_string())).collect())
    }
}

impl FakeEngineClient {
    fn match_rows_without_limit(&self, ops: &[Value]) -> Vec<Value> {
        let without_limit: Vec<Value> = ops
            .iter()
            .filter(|op| op.as_array().and_then(|a| a.first()).and_then(|x| x.as_str()) != Some("limit"))
            .cloned()
            .collect();
        self.match_rows(&without_limit)
    }
}

#[test]
fn fixtures_tick_cache_engine_load() {
    use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig};
    use richer_backtest::logging::RecordingLogger;
    use richer_backtest::runtime::RecordingSleeper;
    let fx = get_fixture("tick-cache/tick_cache.json", "bt.tick_cache.engine_load");
    let tmp = ParityTmp::new("engine-load");
    let root = tmp.root_str();
    let now_ms = 1_798_101_460_316.0;
    let mut cases_out = Vec::new();
    for c in fx["input"]["cases"].as_array().unwrap() {
        let case_dir = tmp.root.join(format!("eng-{}", c["name"].as_str().unwrap()));
        fs::create_dir_all(&case_dir).unwrap();
        let rows: Vec<Value> = c["rows"].as_array().cloned().unwrap_or_default();
        let bt_cfg = c.get("backtestConfig").cloned().unwrap_or_else(|| json!({}));
        let platforms: Vec<String> = c["platforms"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_else(|| vec!["fourmeme".to_string()]);
        let addresses: Vec<String> = c["addresses"]
            .as_array()
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
            .unwrap_or_default();
        let token_filter: Option<Vec<String>> = c
            .get("tokenAddressFilter")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect());
        let phases = c["phases"].as_array().cloned().unwrap_or_default();
        let mut phases_out = Vec::new();
        for phase in &phases {
            let logger = RecordingLogger::new();
            let sleeper = RecordingSleeper::new();
            let mut client = FakeEngineClient::new(&rows);
            let cfg = EngineLoadConfig {
                platforms: platforms.clone(),
                addresses: addresses.clone(),
                source_experiment_id: c
                    .get("sourceExperimentId")
                    .and_then(|v| if v.is_null() { None } else { v.as_str() })
                    .map(|s| s.to_string()),
                tick_cache_scope_key: c
                    .get("tickCacheScopeKey")
                    .and_then(|v| if v.is_null() { None } else { v.as_str() })
                    .map(|s| s.to_string()),
                case_collection_id: c
                    .get("caseCollectionId")
                    .and_then(|v| if v.is_null() { None } else { v.as_str() })
                    .map(|s| s.to_string()),
                token_address_filter: token_filter.clone(),
                cache_enabled: bt_cfg.get("cacheEnabled").and_then(|v| v.as_bool()) != Some(false),
                force_refresh_cache: bt_cfg.get("forceRefreshCache").and_then(|v| v.as_bool()) == Some(true),
                frozen_tick_cache: phase.get("frozen").and_then(|v| v.as_bool()) == Some(true),
                config_frozen_tick_cache: bt_cfg.get("frozenTickCache").and_then(|v| v.as_bool()) == Some(true),
                env_frozen: phase.get("envFrozen").and_then(|v| v.as_bool()) == Some(true),
                strip_sender_address: bt_cfg.get("stripSenderAddress").and_then(|v| v.as_bool()) == Some(true),
                start_time_filter: c.get("startTimeFilter").and_then(|v| v.as_f64()),
                end_time_filter: c.get("endTimeFilter").and_then(|v| v.as_f64()),
                max_tick_rows: bt_cfg.get("maxTickRows").map(|v| decode_input(v)),
                experiment_id: Some("bt-m2".to_string()),
            };
            let outcome: Value;
            match load_wss_ticks(&mut client, &cfg, &case_dir, &logger, &sleeper, now_ms) {
                Ok(o) => {
                    outcome = json!({
                        "ok": true,
                        "ticks": o.ticks.iter().map(|t| t.to_json()).collect::<Vec<_>>(),
                        "processedDataPoints": num_v(o.processed_data_points as f64),
                    });
                }
                Err(e) => {
                    outcome = json!({
                        "ok": false,
                        "error": throw_v("Error", &e.0),
                        "processedDataPoints": num_v(0.0),
                    });
                }
            }
            let mut logs = logs_json(&logger);
            if let Some(obj) = logs.as_object_mut() {
                for key in ["info", "warn", "error"] {
                    if let Some(arr) = obj.get_mut(key).and_then(|v| v.as_array_mut()) {
                        arr.sort_by(|a, b| {
                            a.as_str().unwrap_or("").cmp(b.as_str().unwrap_or(""))
                        });
                    }
                }
            }
            let mut art_actual = snapshot_artifacts(&case_dir, false, false);
            normalize_artifacts(&mut art_actual, false);
            // meta.json only differs in gzipBytes (compressed bytes implementation
            // dependent); verify self-consistency of actual gzipBytes vs files.
            if let Some(files) = art_actual.get("files").and_then(|v| v.as_array()) {
                let mut gz_sizes: std::collections::HashMap<String, f64> = std::collections::HashMap::new();
                for f in files {
                    if let Some(p) = f.get("path").and_then(|v| v.as_str()) {
                        if p.ends_with(".jsonl.gz") {
                            if let Some(b) = f.get("bytes").and_then(|v| v.as_f64()) {
                                gz_sizes.insert(p.to_string(), b);
                            }
                        }
                    }
                }
                for (p, sz) in &gz_sizes {
                    let meta_p = p.replace(".jsonl.gz", ".meta.json");
                    let abs = case_dir.join(&meta_p);
                    if let Ok(txt) = fs::read_to_string(&abs) {
                        let j = js_json::parse_json(&txt).unwrap();
                        let gb = j.get("gzipBytes").and_then(|v| v.as_f64()).unwrap_or(-1.0);
                        assert!((gb - *sz).abs() < 0.5, "meta.gzipBytes {} != actual {} for {}", gb, sz, p);
                    }
                }
            }
            if let Some(files) = art_actual.get_mut("files").and_then(|v| v.as_array_mut()) {
                for f in files.iter_mut() {
                    let is_meta = f.get("path").and_then(|v| v.as_str()).map(|p| p.ends_with(".meta.json")).unwrap_or(false);
                    if is_meta {
                        if let Some(obj) = f.as_object_mut() {
                            obj.remove("bytes");
                            obj.remove("sha256");
                        }
                    }
                }
            }
            let queries = sorted_queries(&client.calls);
            let name = phase.get("name").cloned().unwrap_or_else(|| json!("phase"));
            phases_out.push(json!({
                "name": name,
                "outcome": outcome,
                "logs": logs,
                "queries": queries,
                "artifacts": art_actual,
            }));
        }
        cases_out.push(json!({"name": c["name"], "phases": phases_out}));
    }
    let mut actual = json!({"cases": cases_out});
    normalize_paths(&mut actual, &root);
    let mut expected = fx["expected"].clone();
    if let Some(cases) = expected.get_mut("cases").and_then(|v| v.as_array_mut()) {
        for case in cases.iter_mut() {
            if let Some(phases) = case.get_mut("phases").and_then(|v| v.as_array_mut()) {
                for phase in phases.iter_mut() {
                    if let Some(art) = phase.get_mut("artifacts") {
                        normalize_artifacts(art, false);
                        if let Some(files) = art.get_mut("files").and_then(|v| v.as_array_mut()) {
                            for f in files.iter_mut() {
                                let is_meta = f.get("path").and_then(|v| v.as_str()).map(|p| p.ends_with(".meta.json")).unwrap_or(false);
                                if is_meta {
                                    if let Some(obj) = f.as_object_mut() {
                                        obj.remove("bytes");
                                        obj.remove("sha256");
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    normalize_paths(&mut expected, &root);
    assert_matches(&actual, &expected, "bt.tick_cache.engine_load");
}

// ── write_buffer.disabled_paths parity ──

struct TestDirectDbSink {
    calls: Vec<Value>,
    errors: Vec<(String, Option<String>, Value, bool)>,
}

impl TestDirectDbSink {
    fn new(errors: Vec<(&str, Option<&str>, Value)>) -> Self {
        Self {
            calls: Vec::new(),
            errors: errors
                .into_iter()
                .map(|(t, op, e)| (t.to_string(), op.map(|s| s.to_string()), e, false))
                .collect(),
        }
    }
}

impl richer_backtest::write_disabled::EntityDbSink for TestDirectDbSink {
    fn insert_select(&mut self, table: &str, row: &Value) -> Result<Value, String> {
        self.calls.push(json!({"table": table, "inserts": [[row]]}));
        for e in self.errors.iter_mut() {
            if !e.3 && e.0 == table && e.1.is_none() {
                e.3 = true;
                let msg = e.2.get("message").and_then(|v| v.as_str()).unwrap_or("").to_string();
                return Err(msg);
            }
        }
        Ok(row.clone())
    }
}

struct TestDataServiceBackend {
    mode: String,
    logger: Vec<Value>,
}

impl richer_backtest::write_disabled::DataServiceBackend for TestDataServiceBackend {
    fn insert_token(&mut self, _row: &Value) -> Result<(), Value> {
        match self.mode.as_str() {
            "save-error" => Err(json!({"message": "save db error", "code": "XX000"})),
            "unique" => Err(json!({"message": "duplicate key", "code": "23505"})),
            _ => Ok(()),
        }
    }
    fn update_token_status(
        &mut self,
        _experiment_id: &str,
        _token_address: &str,
        _payload: &Value,
    ) -> Result<(), Value> {
        match self.mode.as_str() {
            "update-error" => Err(json!({"message": "update db error"})),
            _ => Ok(()),
        }
    }
    fn log(&mut self, level: &str, args: Vec<Value>) {
        let mut m = Map::new();
        m.insert("level".into(), json!(level));
        m.insert("args".into(), Value::Array(args));
        self.logger.push(Value::Object(m));
    }
}

struct TestPortfolioDbSink {
    calls: Vec<Value>,
    fail_msg: Option<String>,
}

impl richer_backtest::write_disabled::PortfolioDbSink for TestPortfolioDbSink {
    fn insert_snapshot(&mut self, row: &Value) -> Result<(), String> {
        self.calls.push(json!({"table": "portfolio_snapshots", "inserts": [[row]]}));
        match &self.fail_msg {
            Some(m) => Err(m.clone()),
            None => Ok(()),
        }
    }
}

struct TestSnapshotBuffer {
    calls: Vec<Value>,
}
impl richer_backtest::write_disabled::SnapshotBuffer for TestSnapshotBuffer {
    fn add_snapshot_insert(&mut self, row: &Value) {
        self.calls.push(row.clone());
    }
}

struct TestEngineLog {
    entries: Vec<Value>,
}
impl richer_backtest::write_disabled::EngineLogSink for TestEngineLog {
    fn log(&mut self, level: &str, message: &str, payload: &Value) {
        let mut m = Map::new();
        m.insert("level".into(), json!(level));
        m.insert("args".into(), json!([message, payload]));
        self.entries.push(Value::Object(m));
    }
}

#[test]
fn fixtures_write_buffer_disabled_paths() {
    use richer_backtest::write_disabled::*;
    let fx = get_fixture("write-buffer/write_buffer.json", "bt.write_buffer.disabled_paths");
    let now_ms = 1_798_101_460_316.0;
    let iso_now = "2026-12-24T08:37:40.316Z";

    // 1) engine signal updates
    let run_engine = |enabled: bool| -> Value {
        let mut calls: Vec<SignalUpdateCall> = Vec::new();
        buffer_signal_update(enabled, &mut calls, "s1", json!({"metadata": {"a": 1}}));
        update_signal_status(
            enabled,
            &mut calls,
            "s1",
            "executed",
            Some(&json!({"message": "ok"})),
        );
        update_signal_status(
            enabled,
            &mut calls,
            "s1",
            "failed",
            Some(&json!({"error": "bad", "reason": "r", "message": "m"})),
        );
        update_signal_metadata(
            enabled,
            &mut calls,
            "s1",
            Some(&json!({"gateLayer": {"pass": true}})),
            Some(&json!({"gmgn_security_raw_data": {"r": 1}, "gmgn_token_info_raw_data": null})),
        );
        let arr: Vec<Value> = calls
            .into_iter()
            .map(|c| json!({"signalId": c.signal_id, "updateData": c.update_data}))
            .collect();
        json!({"calls": arr})
    };
    let engine_disabled = run_engine(false);
    let engine_enabled = run_engine(true);

    // 2) TradeSignal / Trade save
    let sig_input = json!({
        "id": "signal-id-1", "experimentId": "exp", "tokenAddress": "0xtok", "tokenSymbol": "TOK",
        "chain": "bsc", "signalType": "BUY", "action": "buy", "confidence": 88, "reason": "test",
        "metadata": {"price": 1}, "createdAt": iso_now,
    });
    let trade_input = |id: &str, with_exec: bool| -> Value {
        let mut o = json!({
            "id": id, "experimentId": "exp", "signalId": "signal-id-1", "tokenAddress": "0xtok",
            "tokenSymbol": "TOK", "tradeDirection": "buy", "tradeStatus": "success", "success": true,
            "isVirtualTrade": true, "inputCurrency": "BNB", "outputCurrency": "TOK",
            "inputAmount": 0.1, "outputAmount": 1000.0, "unitPrice": 0.0001,
            "createdAt": iso_now, "metadata": {"round": 1},
        });
        if with_exec {
            o.as_object_mut().unwrap().insert("executedAt".into(), json!(iso_now));
        }
        o
    };
    let mut db_sink = TestDirectDbSink::new(vec![]);
    let sig_id = save_trade_signal(&mut db_sink, &sig_input, now_ms).unwrap();
    let trade_id = save_trade(&mut db_sink, &trade_input("trade-id-1", true), now_ms).unwrap();
    let trade_signal_save_ok = json!({
        "sigId": sig_id,
        "tradeId": trade_id,
        "dbCalls": db_sink.calls,
    });

    let mut db_err_sig = TestDirectDbSink::new(vec![(
        "strategy_signals",
        None,
        json!({"message": "insert boom"}),
    )]);
    let sig_err = save_trade_signal(&mut db_err_sig, &sig_input, now_ms).unwrap_err();
    let trade_signal_save_err = json!({"error": {"name": "Error", "message": sig_err}});

    let mut db_err_trade = TestDirectDbSink::new(vec![(
        "trades",
        None,
        json!({"message": "trade insert boom"}),
    )]);
    let trade_err = save_trade(&mut db_err_trade, &trade_input("trade-id-2", false), now_ms).unwrap_err();
    let trade_save_err = json!({
        "error": {"name": "Error", "message": trade_err},
        "dbCalls": db_err_trade.calls,
    });

    // 3) ExperimentDataService paths
    let mk_token = |full: bool| -> Value {
        if full {
            json!({
                "token": "0xtok", "symbol": "TOK", "chain": "bsc", "platform": "fourmeme",
                "created_at": now_ms / 1000.0, "status": "monitoring",
            })
        } else {
            json!({
                "token": "0xtok", "symbol": "TOK",
                "created_at": now_ms / 1000.0,
            })
        }
    };
    let mut b_unique = TestDataServiceBackend { mode: "unique".into(), logger: vec![] };
    let unique_res = save_token(&mut b_unique, "exp", &mk_token(false), now_ms, false);
    let data_service_unique = json!({"saveRes": unique_res, "logger": b_unique.logger});

    let run_data_svc = |mode: &str| -> Value {
        let mut b = TestDataServiceBackend { mode: mode.into(), logger: vec![] };
        let save_res = save_token(&mut b, "exp", &mk_token(true), now_ms, false);
        let upd_res = update_token_status(&mut b, "exp", "0xtok", "bought", now_ms);
        json!({"saveRes": save_res, "updRes": upd_res, "logger": b.logger})
    };
    let data_success = run_data_svc("ok");
    let data_save_error = run_data_svc("save-error");
    let data_update_error = run_data_svc("update-error");

    // 4) portfolio snapshot disabled/enabled
    let portfolio = SnapshotPortfolio {
        total_value: 100.0,
        cash_balance: 50.0,
        available_balance: 50.0,
        total_invested: 10.0,
        total_pnl: 5.0,
        positions_count: 1.0,
    };
    let mut db_ok = TestPortfolioDbSink { calls: vec![], fail_msg: None };
    let mut log_ok = TestEngineLog { entries: vec![] };
    create_portfolio_snapshot(
        false,
        None,
        &mut db_ok,
        &mut log_ok,
        "exp",
        2.0,
        Some(&portfolio),
        Some(123_456_789.0),
        now_ms,
    );
    let mut db_fail = TestPortfolioDbSink { calls: vec![], fail_msg: Some("snapshot boom".into()) };
    let mut log_fail = TestEngineLog { entries: vec![] };
    create_portfolio_snapshot(
        false,
        None,
        &mut db_fail,
        &mut log_fail,
        "exp",
        2.0,
        Some(&portfolio),
        Some(123_456_789.0),
        now_ms,
    );
    let snapshot_disabled = json!({
        "virtualTsIgnored": 123456789,
        "ok": {"dbCalls": db_ok.calls, "logger": log_ok.entries},
        "error": {"dbCalls": db_fail.calls, "logger": log_fail.entries},
    });

    let mut buf = TestSnapshotBuffer { calls: vec![] };
    let mut db_unused = TestPortfolioDbSink { calls: vec![], fail_msg: None };
    let mut log_unused = TestEngineLog { entries: vec![] };
    create_portfolio_snapshot(
        true,
        Some(&mut buf),
        &mut db_unused,
        &mut log_unused,
        "exp",
        2.0,
        Some(&portfolio),
        Some(123_456_789.0),
        now_ms,
    );
    let snapshot_enabled = json!({"bufferCalls": buf.calls, "logger": log_unused.entries});

    let actual = json!({
        "engineSignalUpdatesDisabled": engine_disabled,
        "engineSignalUpdatesEnabled": engine_enabled,
        "tradeSignalSaveOk": trade_signal_save_ok,
        "tradeSignalSaveErr": trade_signal_save_err,
        "tradeSaveErr": trade_save_err,
        "dataServiceUniqueConflict": data_service_unique,
        "dataServiceSuccess": data_success,
        "dataServiceSaveError": data_save_error,
        "dataServiceUpdateError": data_update_error,
        "portfolioSnapshotDisabled": snapshot_disabled,
        "portfolioSnapshotEnabled": snapshot_enabled,
    });
    assert_matches(&actual, &fx["expected"], "bt.write_buffer.disabled_paths");
}
