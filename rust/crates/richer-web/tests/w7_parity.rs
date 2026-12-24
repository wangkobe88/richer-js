//! W7 fixture parity (events/purge, model-metrics, hourly-stats, api-status,
//! auth + hourly pure-function oracle). Zero DB / zero network / zero host
//! paths.

mod support;

use std::path::PathBuf;

use serde_json::{json, Value};

use richer_web::w7::hourly_stats::{
    bucket_graduations_by_hour, bucket_tokens_by_hour, build_hour_series, build_summary,
    compute_heat_label, expand_platforms, merge_hour_buckets, GradBuckets, GradCell,
    TokenBuckets,
};

fn w7_dir() -> PathBuf {
    support::fixtures_dir_slice("w7")
}

fn load_json(path: &PathBuf) -> Value {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {e}", path.display()))
}

const HTTP_FILES: &[(&str, usize)] = &[
    ("events.json", 29),
    ("model_metrics.json", 19),
    ("auth.json", 10),
    ("api_status_providers.json", 28),
    ("hourly_stats/http.json", 18),
];

#[test]
fn w7_http_fixtures_parity() {
    let dir = w7_dir();
    assert!(dir.is_dir(), "missing W7 fixtures dir {}", dir.display());
    let mut failures = Vec::new();
    let mut total = 0usize;
    for (name, expected_count) in HTTP_FILES {
        let path = dir.join(name);
        assert!(path.is_file(), "missing {}", path.display());
        let spec = support::load_spec(&path);
        assert_eq!(spec.slice, "w7");
        assert_eq!(
            spec.cases.len(),
            *expected_count,
            "unexpected case count in {name}"
        );
        total += spec.cases.len();
        for case in &spec.cases {
            if case.clock.now_ms <= 0 {
                failures.push(format!("{}: clock missing", case.id));
            }
            if case.expect.body_sha256.is_none() {
                failures.push(format!("{}: body_sha256 missing", case.id));
            }
            let marker_sha = case
                .expect
                .body_sha256
                .as_deref()
                .map(|s| s == "$errorPresent")
                .unwrap_or(false);
            if !marker_sha && case.expect.body_length.is_none() {
                failures.push(format!("{}: body_length missing", case.id));
            }
            if let Some(steps) = &case.steps {
                for (idx, step) in steps.iter().enumerate() {
                    if step.expect.body_sha256.is_none() && step.expect.json.is_none() {
                        failures.push(format!(
                            "{}[{}]: step expect missing hash/json",
                            case.id, idx
                        ));
                    }
                }
            }
            if let Err(err) = support::assert_case(case) {
                failures.push(err);
            }
        }
    }
    assert_eq!(total, 104, "expected 104 W7 HTTP fixture cases");
    assert!(
        failures.is_empty(),
        "W7 parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn w7_fixture_structure_and_anti_examples() {
    let dir = w7_dir();
    let load = |name: &str| load_json(&dir.join(name));
    let find = |doc: &Value, id: &str| -> Value {
        doc["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing case {id}"))
            .clone()
    };

    // events: narrative enrich disabled — stored summary/details pass through;
    // chain fixed from experiments except 'all'/null/unknown.
    let events = load("events.json");
    let def = find(&events, "w7-events-default-order-chain-fix");
    let data = def["expect"]["json"]["data"].as_array().unwrap();
    assert_eq!(data.len(), 6);
    assert_eq!(data[0]["id"], "ev5");
    assert_eq!(data[0]["chain"], "flap");
    assert_eq!(data[1]["chain"], "noexp");
    assert_eq!(data[2]["chain"], "keep");
    assert_eq!(data[3]["chain"], "nullchain");
    assert_eq!(data[4]["chain"], "bsc");
    assert_eq!(data[6 - 1]["details"], json!({"k": 6}));
    assert_eq!(def["expect"]["json"]["pagination"], json!({"total": 6, "limit": 50, "offset": 0}));
    let exp_call = &def["expect"]["db_calls"][1];
    assert_eq!(exp_call["filters"][0][2], json!(["exp-4", "exp-2", "exp-3", "exp-1"]));

    let filter = find(&events, "w7-events-filter-pagination");
    assert_eq!(filter["expect"]["json"]["pagination"], json!({"total": 2, "limit": 1, "offset": 1}));
    assert_eq!(filter["expect"]["json"]["data"].as_array().unwrap().len(), 1);
    assert_eq!(filter["expect"]["json"]["data"][0]["id"], "ev6");

    let neg = find(&events, "w7-events-negative-offset");
    assert_eq!(neg["expect"]["status"], 500);
    assert_eq!(neg["expect"]["json"]["error"], "Requested range not satisfiable");

    let purge_all = find(&events, "w7-events-purge-all");
    assert_eq!(purge_all["expect"]["json"], json!({"success": true, "deleted": 0}));
    assert_eq!(purge_all["expect"]["db_calls"][0]["op"], "delete");
    assert_eq!(purge_all["expect"]["db_calls"][0]["columns"], "id");
    assert_eq!(purge_all["expect"]["db_calls"][0]["filters"][0][1], "id");
    assert_eq!(
        purge_all["expect"]["db_calls"][0]["filters"][0][0],
        "neq"
    );
    let purge_keep = find(&events, "w7-events-purge-keep-24h");
    assert_eq!(
        purge_keep["expect"]["json"],
        json!({"success": true, "deleted": 0, "cutoff": "2026-12-24T00:00:00.000Z"})
    );
    assert_eq!(
        find(&events, "w7-events-purge-keep-zero")["expect"]["json"]["error"],
        "请提供有效的保留小时数"
    );
    assert_eq!(
        find(&events, "w7-events-purge-keep-bad-number")["expect"]["json"]["error"],
        "Invalid time value"
    );
    assert_eq!(
        find(&events, "w7-events-purge-no-body")["expect"]["status"],
        500
    );

    // model-metrics: iteration_no desc nulls last.
    let metrics = load("model_metrics.json");
    let order = find(&metrics, "w7-metrics-default-nulls-last");
    let ids: Vec<&str> = order["expect"]["json"]["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["m8", "m5", "m3", "m1", "mnull"]);
    assert_eq!(
        order["expect"]["db_calls"][0]["filters"],
        json!([["order", "iteration_no", "desc.nullslast"]])
    );
    let cap = find(&metrics, "w7-metrics-limit-cap-500");
    assert_eq!(cap["expect"]["json"]["pagination"]["limit"], 500);
    assert_eq!(cap["expect"]["db_calls"][0]["range"], json!([0, 499]));
    let neg_limit = find(&metrics, "w7-metrics-limit-negative");
    assert_eq!(neg_limit["expect"]["status"], 500);
    let nf = find(&metrics, "w7-metrics-get-not-found");
    assert_eq!(nf["expect"]["status"], 500);
    assert_eq!(
        nf["expect"]["json"]["error"],
        "JSON object requested, multiple (or no) rows returned"
    );

    // api-status: 4 providers fixed order, checkedAt static null, cache semantics.
    let api = load("api_status_providers.json");
    let default_env = find(&api, "w7-api-status-default-env");
    let providers = default_env["expect"]["json"]["providers"].as_array().unwrap();
    assert_eq!(providers.len(), 4);
    let ids: Vec<&str> = providers.iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec!["apidance", "ave", "gmgn", "ankr"]);
    assert_eq!(providers[0]["status"], "error");
    assert_eq!(
        providers[0]["error"],
        "未能从 new-apis.js 提取 apiKey（源码结构变更？）"
    );
    assert_eq!(providers[1]["status"], "unconfigured");
    assert_eq!(providers[2]["configured"], false);
    assert_eq!(providers[3]["configured"], false);
    assert_eq!(providers[2]["checkedAt"], Value::Null);
    assert_eq!(providers[3]["checkedAt"], Value::Null);
    assert_eq!(default_env["expect"]["http_calls"], json!([]));

    let all_ok = find(&api, "w7-api-status-all-ok");
    assert_eq!(all_ok["expect"]["json"]["providers"][0]["balanceText"], "92,651 次");
    assert_eq!(
        all_ok["expect"]["json"]["providers"][1]["detail"],
        "服务存活（api v4.7.9-shared）——无余额查询 API，用量请在控制台查看"
    );
    assert_eq!(
        all_ok["expect"]["json"]["providers"][3]["detail"],
        "已配置（bsc-ws-node.nariox.org）——WSS 订阅无余额查询 API，用量请在 ANKR 控制台查看"
    );
    assert_eq!(all_ok["expect"]["http_calls"].as_array().unwrap().len(), 2);
    assert_eq!(
        find(&api, "w7-api-status-apidance-boundary-5000")["expect"]["json"]["providers"][0]["status"],
        "low"
    );
    assert_eq!(
        find(&api, "w7-api-status-apidance-boundary-1000")["expect"]["json"]["providers"][0]["status"],
        "critical"
    );
    assert_eq!(
        find(&api, "w7-api-status-apidance-timeout")["expect"]["json"]["providers"][0]["error"],
        "查询超时（>8000ms）"
    );
    assert_eq!(
        find(&api, "w7-api-status-ave-status0")["expect"]["json"]["providers"][1]["error"],
        "health status=0"
    );
    let bad_json = find(&api, "w7-api-status-ave-bad-json");
    assert_eq!(bad_json["expect"]["body_sha256"], "$errorPresent");
    assert_eq!(
        bad_json["expect"]["json"]["providers"][1]["error"],
        "$errorPresent"
    );
    let bad_ankr = find(&api, "w7-api-status-ankr-invalid-url");
    assert_eq!(bad_ankr["expect"]["status"], 500);
    assert_eq!(bad_ankr["expect"]["http_calls"], json!([]));

    let cache = find(&api, "w7-api-status-cache-steps");
    let steps = cache["steps"].as_array().unwrap();
    assert_eq!(steps.len(), 4);
    assert_eq!(steps[0]["expect"]["json"]["fresh"], true);
    assert_eq!(steps[0]["expect"]["json"]["cachedAt"], Value::Null);
    assert_eq!(steps[1]["expect"]["json"]["fresh"], false);
    assert_eq!(steps[1]["expect"]["json"]["cachedAt"], steps[0]["clock"]["now_ms"].as_i64().map(|ms| Value::String(richer_web::time_fmt::iso_from_ms(ms as f64).unwrap())).unwrap());
    assert_eq!(steps[1]["expect"]["http_calls"], json!([]));
    assert_eq!(steps[2]["expect"]["json"]["fresh"], true);
    assert_eq!(steps[3]["expect"]["json"]["fresh"], false);
    assert_eq!(steps[3]["expect"]["http_calls"], json!([]));
    assert_eq!(cache["js_baseline"]["providerIds"].as_array().unwrap().len(), 9);

    // hourly http: query red lines, cache, clamp, dirty window.
    let hourly = load("hourly_stats/http.json");
    let ok = find(&hourly, "w7-hourly-ok-both");
    let hours = ok["expect"]["json"]["hours"].as_array().unwrap();
    assert_eq!(hours.len(), 12);
    assert_eq!(hours[4]["platforms"]["fourmeme"]["gradTotal"], 2);
    assert_eq!(hours[4]["platforms"]["fourmeme"]["gradDiscovered"], 1);
    assert_eq!(ok["expect"]["json"]["warnings"]["skippedTokenRows"], 1);
    assert_eq!(ok["expect"]["json"]["experiment"]["platforms"], json!(["fourmeme", "flap"]));
    for call in ok["expect"]["db_calls"].as_array().unwrap() {
        if call["table"] == "wss_events" {
            assert_eq!(call["count"], "exact");
            assert!(call["filters"]
                .as_array()
                .unwrap()
                .iter()
                .all(|f| f[0] != "order"), "wss_events must never ORDER BY");
            let plat_eqs = call["filters"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|f| f[0] == "eq" && f[1] == "platform")
                .count();
            assert_eq!(plat_eqs, 1, "single platform eq per wss_events query");
        }
    }
    let src = find(&hourly, "w7-hourly-source-experiment");
    assert_eq!(
        src["expect"]["json"]["experiment"]["tokenUniverseSource"],
        "source-experiment:SRC1"
    );
    assert_eq!(
        src["expect"]["db_calls"][1]["filters"][0][2],
        "SRC1"
    );
    let bw = find(&hourly, "w7-hourly-backtest-window");
    assert_eq!(bw["expect"]["json"]["hours"].as_array().unwrap().len(), 3);
    assert_eq!(
        bw["expect"]["json"]["experiment"]["windowSource"],
        "backtest-config"
    );
    let dirty = find(&hourly, "w7-hourly-dirty-window");
    assert_eq!(dirty["expect"]["json"]["hours"], json!([]));
    assert_eq!(
        dirty["expect"]["json"]["summary"]["platforms"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>(),
        vec!["total", "fourmeme", "flap"]
    );
    assert_eq!(dirty["expect"]["db_calls"].as_array().unwrap().len(), 1);
    let clamp = find(&hourly, "w7-hourly-clamp-45d");
    assert!(clamp["expect"].get("json").is_none());
    assert!(clamp["expect"]["body_length"].as_u64().unwrap() > 200000);
    assert_eq!(clamp["expect"]["db_calls_prefix"].as_array().unwrap().len(), 4);
    let split = find(&hourly, "w7-hourly-binary-split");
    assert_eq!(
        split["expect"]["json"]["hours"][0]["platforms"]["fourmeme"]["gradTotal"],
        1001
    );
    assert!(split["expect"]["db_calls"].as_array().unwrap().len() > 4);
    let trunc = find(&hourly, "w7-hourly-token-truncated");
    assert_eq!(trunc["expect"]["json"]["warnings"]["tokenRowsTruncated"], true);
    assert_eq!(trunc["expect"]["json"]["summary"]["total"]["newTokens"], 30000);
    let hcache = find(&hourly, "w7-hourly-cache");
    let hsteps = hcache["steps"].as_array().unwrap();
    assert_eq!(hsteps[0]["expect"]["json"]["fresh"], true);
    assert_eq!(hsteps[1]["expect"]["json"]["fresh"], false);
    assert_eq!(hsteps[1]["expect"]["db_calls"], json!([]));
    assert_eq!(hsteps[2]["expect"]["json"]["fresh"], true);
    assert_eq!(hsteps[3]["expect"]["json"]["fresh"], true);
    assert_eq!(
        hsteps[1]["expect"]["json"]["cachedAt"],
        hsteps[0]["expect"]["json"]["cachedAt"]
    );
    let missing = find(&hourly, "w7-hourly-meta-missing");
    assert_eq!(missing["expect"]["status"], 404);
    assert_eq!(
        missing["expect"]["json"]["error"],
        "实验不存在或查询失败: exp-w7-missing（JSON object requested, multiple (or no) rows returned）"
    );

    // auth: 401 envelope has no success key.
    let auth = load("auth.json");
    let deny = find(&auth, "w7-auth-events-deny");
    assert_eq!(deny["expect"]["status"], 401);
    assert_eq!(
        deny["expect"]["json"],
        json!({"error": "未授权访问，请在 URL 中添加 ?token=xxx"})
    );
    assert_eq!(
        find(&auth, "w7-auth-events-allow")["expect"]["status"],
        200
    );
}

// ─────────────────────────── hourly pure oracle ───────────────────────────

fn encode_token_buckets(b: &TokenBuckets) -> Value {
    let by_hour: Vec<Value> = b
        .by_hour
        .iter()
        .map(|(h, list)| {
            let plats: Vec<Value> = list
                .iter()
                .map(|(p, count)| json!([p, richer_web::js::js_num_value(*count)]))
                .collect();
            json!([richer_web::js::js_num_value(*h), plats])
        })
        .collect();
    json!({"byHour": by_hour, "skippedNull": b.skipped_null})
}

#[allow(dead_code)]
fn decode_token_buckets(v: &Value) -> TokenBuckets {
    let mut out = TokenBuckets::default();
    if let Some(arr) = v.get("byHour").and_then(Value::as_array) {
        for item in arr {
            let h = item
                .get(0)
                .and_then(Value::as_f64)
                .unwrap_or(f64::NAN);
            let list = item.get(1).and_then(Value::as_array);
            let mut platforms = Vec::new();
            if let Some(list) = list {
                for p in list {
                    let name = p
                        .get(0)
                        .map(richer_web::js::to_string_js)
                        .unwrap_or_default();
                    let count = p.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                    platforms.push((name, count));
                }
            }
            out.by_hour.push((h, platforms));
        }
    }
    out
}

fn encode_grad_buckets(b: &GradBuckets) -> Value {
    let by_hour: Vec<Value> = b
        .by_hour
        .iter()
        .map(|(h, list)| {
            let plats: Vec<Value> = list
                .iter()
                .map(|(p, c)| {
                    json!([
                        p,
                        {
                            "total": richer_web::js::js_num_value(c.total),
                            "discovered": richer_web::js::js_num_value(c.discovered)
                        }
                    ])
                })
                .collect();
            json!([richer_web::js::js_num_value(*h), plats])
        })
        .collect();
    json!({"byHour": by_hour, "unplaced": b.unplaced})
}

#[allow(dead_code)]
fn decode_grad_buckets(v: &Value) -> GradBuckets {
    let mut out = GradBuckets::default();
    if let Some(arr) = v.get("byHour").and_then(Value::as_array) {
        for item in arr {
            let h = item
                .get(0)
                .and_then(Value::as_f64)
                .unwrap_or(f64::NAN);
            let list = item.get(1).and_then(Value::as_array);
            let mut platforms = Vec::new();
            if let Some(list) = list {
                for p in list {
                    let name = p
                        .get(0)
                        .map(richer_web::js::to_string_js)
                        .unwrap_or_default();
                    let cell = p.get(1);
                    let total = cell.and_then(|c| c.get("total")).and_then(Value::as_f64).unwrap_or(0.0);
                    let discovered = cell
                        .and_then(|c| c.get("discovered"))
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    platforms.push((name, GradCell { total, discovered }));
                }
            }
            out.by_hour.push((h, platforms));
        }
    }
    out
}

fn decode_token_map(v: &Value) -> TokenBuckets {
    let mut out = TokenBuckets::default();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let h = item.get(0).and_then(Value::as_f64).unwrap_or(f64::NAN);
            let mut platforms = Vec::new();
            if let Some(list) = item.get(1).and_then(Value::as_array) {
                for p in list {
                    let name = p.get(0).map(richer_web::js::to_string_js).unwrap_or_default();
                    let count = p.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                    platforms.push((name, count));
                }
            }
            out.by_hour.push((h, platforms));
        }
    }
    out
}

fn decode_grad_map(v: &Value) -> GradBuckets {
    let mut out = GradBuckets::default();
    if let Some(arr) = v.as_array() {
        for item in arr {
            let h = item.get(0).and_then(Value::as_f64).unwrap_or(f64::NAN);
            let mut platforms = Vec::new();
            if let Some(list) = item.get(1).and_then(Value::as_array) {
                for p in list {
                    let name = p.get(0).map(richer_web::js::to_string_js).unwrap_or_default();
                    let cell = p.get(1);
                    let total = cell
                        .and_then(|c| c.get("total"))
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    let discovered = cell
                        .and_then(|c| c.get("discovered"))
                        .and_then(Value::as_f64)
                        .unwrap_or(0.0);
                    platforms.push((name, GradCell { total, discovered }));
                }
            }
            out.by_hour.push((h, platforms));
        }
    }
    out
}

fn opt_f64(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => n.as_f64(),
        _ => None,
    }
}

#[test]
fn w7_hourly_pure_fixture_parity() {
    let doc = load_json(&w7_dir().join("hourly_stats").join("pure.json"));
    assert_eq!(doc["schema"], "w7-hourly-pure/v1");
    let cases = doc["cases"].as_array().expect("cases");
    assert_eq!(cases.len(), 67, "expected 67 pure oracle cases");
    let mut failures = Vec::new();
    for case in cases {
        let id = case["id"].as_str().unwrap_or("");
        let fname = case["fn"].as_str().unwrap_or("");
        let args = case["args"].as_array().cloned().unwrap_or_default();
        let expect = &case["expect"];
        let got: Result<Value, String> = match fname {
            "expandPlatforms" => {
                let raw = args.first();
                let out = expand_platforms(raw);
                Ok(json!(out))
            }
            "computeHeatLabel" => {
                let scope = args.first().and_then(Value::as_str);
                let new_tokens = opt_f64(args.get(1));
                let grad_total = opt_f64(args.get(2));
                let out = compute_heat_label(scope, new_tokens, grad_total);
                Ok(match out {
                    Some(s) => Value::String(s.to_string()),
                    None => Value::Null,
                })
            }
            "bucketTokensByHour" => {
                let rows = args.first().and_then(Value::as_array).cloned().unwrap_or_default();
                Ok(encode_token_buckets(&bucket_tokens_by_hour(&rows)))
            }
            "bucketGraduationsByHour" => {
                let rows = args.first().and_then(Value::as_array).cloned().unwrap_or_default();
                let discovered: Vec<Option<Value>> = args
                    .get(1)
                    .and_then(Value::as_array)
                    .map(|a| a.iter().cloned().map(Some).collect())
                    .unwrap_or_default();
                Ok(encode_grad_buckets(&bucket_graduations_by_hour(&rows, &discovered)))
            }
            "buildHourSeries" => {
                let start = args.first().and_then(Value::as_f64).unwrap_or(f64::NAN);
                let end = args.get(1).and_then(Value::as_f64).unwrap_or(f64::NAN);
                let tokens = args.get(2).map(decode_token_map).unwrap_or_default();
                let grads = args.get(3).map(decode_grad_map).unwrap_or_default();
                let failed: Vec<String> = args
                    .get(4)
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default();
                let platform_list: Option<Vec<String>> = args.get(5).and_then(Value::as_array).map(|a| {
                    a.iter().filter_map(Value::as_str).map(str::to_string).collect()
                });
                let out = build_hour_series(
                    start,
                    end,
                    &tokens,
                    &grads,
                    &failed,
                    platform_list.as_deref(),
                );
                Ok(Value::Array(out))
            }
            "mergeHourBuckets" => {
                let hours = args.first().and_then(Value::as_array).cloned().unwrap_or_default();
                let gran = args.get(1).cloned().unwrap_or(Value::Null);
                Ok(Value::Array(merge_hour_buckets(&hours, &gran)))
            }
            "buildSummary" => {
                let hours = args.first().and_then(Value::as_array).cloned().unwrap_or_default();
                let platforms: Vec<String> = args
                    .get(1)
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect())
                    .unwrap_or_default();
                Ok(build_summary(&hours, &platforms))
            }
            other => Err(format!("unknown pure fn {other}")),
        };
        match got {
            Ok(value) => {
                if !support::json_equal_ignore_object_order(&value, expect) {
                    failures.push(format!("[{}] got {value} expected {expect}", id));
                }
            }
            Err(err) => failures.push(format!("[{id}] {err}")),
        }
    }
    assert!(
        failures.is_empty(),
        "W7 pure parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}
