mod support;

use std::collections::BTreeSet;
use std::path::PathBuf;

use serde_json::Value;

use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::validate::{
    validate_burst_cooldown_section, validate_experiment_point_types, validate_legs_value,
    validate_pack,
};
use richer_strategy::strategy::value::JsVal;

fn w3_dir() -> PathBuf {
    support::fixtures_dir_slice("w3")
}

fn load_json(name: &str) -> Value {
    let path = w3_dir().join(name);
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("parse fixture {}: {e}", path.display()))
}

fn load_http_spec(name: &str) -> support::SpecFile {
    let path = w3_dir().join(name);
    let spec = support::load_spec(&path);
    assert_eq!(spec.slice, "w3");
    spec
}

#[test]
fn w3_all_http_fixtures() {
    let dir = w3_dir();
    assert!(dir.is_dir(), "missing W3 fixtures dir {}", dir.display());
    let mut files: Vec<PathBuf> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("read fixtures dir {}: {e}", dir.display()))
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    files.sort();
    assert!(
        files.len() >= 3,
        "expected >= 3 W3 fixture files, got {}",
        files.len()
    );
    let mut total_pass = 0usize;
    let mut failures: Vec<String> = Vec::new();
    let mut http_files = 0usize;
    for file in &files {
        let text = std::fs::read_to_string(file)
            .unwrap_or_else(|e| panic!("read {}: {e}", file.display()));
        let raw: Value = serde_json::from_str(&text)
            .unwrap_or_else(|e| panic!("parse {}: {e}", file.display()));
        if raw.get("schema").and_then(Value::as_str) != Some("web-case/v1") {
            continue;
        }
        http_files += 1;
        let spec = support::load_spec(file);
        for case in &spec.cases {
            if case.clock.now_ms <= 0 {
                failures.push(format!("{}: clock missing", case.id));
            }
            if case.expect.db_calls.is_none() {
                failures.push(format!("{}: db_calls expectation missing", case.id));
            }
            if case.expect.body_sha256.is_none() || case.expect.body_length.is_none() {
                failures.push(format!("{}: strict body hash/length missing", case.id));
            }
        }
        let (passed, mut fails) = support::run_spec_file(file);
        total_pass += passed;
        failures.append(&mut fails);
    }
    assert_eq!(http_files, 2, "expected 2 W3 web-case/v1 files");
    assert!(
        failures.is_empty(),
        "W3 parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
    assert_eq!(total_pass, 118, "expected 118 W3 HTTP fixture cases");
}

#[test]
fn w3_fixture_structure_and_semantics() {
    let endpoints = load_http_spec("strategy_library_endpoints.json");
    let registries = load_http_spec("registries.json");
    assert_eq!(endpoints.cases.len(), 90);
    assert_eq!(registries.cases.len(), 28);
    let mut ids = BTreeSet::new();
    for case in endpoints.cases.iter().chain(registries.cases.iter()) {
        assert!(ids.insert(case.id.clone()), "duplicate id {}", case.id);
        assert!(case.clock.now_ms > 0, "clock missing {}", case.id);
        assert!(case.expect.db_calls.is_some(), "db_calls missing {}", case.id);
        assert!(
            case.expect.body_sha256.is_some(),
            "body_sha256 missing {}",
            case.id
        );
        assert!(
            case.expect.body_length.is_some(),
            "body_length missing {}",
            case.id
        );
        assert!(case.js_baseline.is_none(), "{} unexpected js_baseline", case.id);
        assert!(case.divergence.is_none(), "{} unexpected divergence", case.id);
    }

    fn get<'a>(spec: &'a support::SpecFile, id: &str) -> &'a support::CaseSpec {
        spec.cases
            .iter()
            .find(|c| c.id == id)
            .unwrap_or_else(|| panic!("missing case {id}"))
    }
    let err = |c: &support::CaseSpec| -> String {
        c.expect
            .json
            .as_ref()
            .and_then(|j| j.get("error"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };

    // Literal routes before /:id: zero DB calls even with conflicting rows/errors.
    for id in [
        "w3-module-versions-precedence-db-row",
        "w3-module-versions-ignore-db-error",
        "w3-point-types-precedence-db-row",
        "w3-point-types-ignore-db-error",
        "w3-sell-point-types-precedence-db-row",
        "w3-sell-point-types-ignore-db-error",
    ] {
        let c = get(&registries, id);
        assert_eq!(c.expect.status, 200, "{id}");
        assert_eq!(c.expect.db_calls.as_ref().map(Vec::len), Some(0), "{id}");
    }
    // /usage segment resolves to :id when row exists.
    let c = get(&endpoints, "w3-get-usage-segment-as-id");
    assert_eq!(c.expect.status, 200);
    let j = c.expect.json.as_ref().expect("json");
    assert_eq!(j["data"]["id"], "usage");
    let calls = c.expect.db_calls.as_ref().expect("calls");
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["filters"][0], serde_json::json!(["eq", "id", "usage"]));

    // List ordering + counts + key set.
    let c = get(&endpoints, "w3-list-basic");
    let items = c.expect.json.as_ref().expect("json")["data"]
        .as_array()
        .expect("data");
    assert_eq!(items.iter().map(|i| i["id"].as_str().unwrap()).collect::<Vec<_>>(), ["pack-a", "pack-b", "pack-c"]);
    assert_eq!(items[0]["buyLegCount"], 1);
    assert_eq!(items[0]["sellLegCount"], 2);
    assert_eq!(items[0]["usageCount"], 2);
    assert_eq!(items[1]["buyLegCount"], 2);
    assert_eq!(items[1]["usageCount"], 1);
    assert_eq!(items[2]["definition"], Value::Null);
    assert_eq!(items[2]["buyLegCount"], 0);
    assert_eq!(items[2]["usageCount"], 1);
    let calls = c.expect.db_calls.as_ref().expect("calls");
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["columns"], "id, name, description, definition, version, created_at, updated_at");
    assert_eq!(calls[0]["filters"][0], serde_json::json!(["order", "created_at", "asc"]));
    assert_eq!(calls[1]["table"], "experiments");
    assert_eq!(calls[1]["columns"], "id, config");

    // GET :id 404 fallback on both PGRST116 and DB errors.
    let c = get(&endpoints, "w3-get-missing");
    assert_eq!(c.expect.status, 404);
    assert_eq!(
        err(c),
        "策略库条目查询失败: JSON object requested, multiple (or no) rows returned"
    );
    let c = get(&endpoints, "w3-get-db-error");
    assert_eq!(c.expect.status, 404);
    assert_eq!(err(c), "策略库条目查询失败: get-boom");

    // Create: validation before insert; route vs service definition errors.
    let c = get(&endpoints, "w3-create-dup-23505");
    assert_eq!(c.expect.status, 409);
    assert_eq!(err(c), "条目名已存在:   same  ");
    let c = get(&endpoints, "w3-create-def-null");
    assert_eq!(c.expect.status, 400);
    assert_eq!(
        err(c),
        "definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"
    );
    assert_eq!(c.expect.db_calls.as_ref().map(Vec::len), Some(0));
    let c = get(&endpoints, "w3-create-def-missing");
    assert_eq!(c.expect.status, 400);
    assert_eq!(
        err(c),
        "definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）"
    );
    let c = get(&endpoints, "w3-create-ok");
    assert_eq!(c.expect.status, 201);
    let j = c.expect.json.as_ref().expect("json");
    assert_eq!(
        j["data"].as_object().unwrap().keys().collect::<Vec<_>>(),
        ["id", "name", "version"]
    );
    let calls = c.expect.db_calls.as_ref().expect("calls");
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["op"], "insert");
    assert_eq!(calls[0]["columns"], "id, name, version");
    assert_eq!(calls[0]["single"], "single");
    assert_eq!(calls[0]["body"]["name"], "pack-new");
    assert_eq!(calls[0]["body"]["description"], "desc");
    assert_eq!(
        calls[0]["body"].as_object().unwrap().keys().collect::<Vec<_>>(),
        ["name", "description", "definition"]
    );
    let c = get(&endpoints, "w3-create-desc-object");
    assert_eq!(
        c.expect.db_calls.as_ref().expect("calls")[0]["body"]["description"],
        "[object Object]"
    );
    let c = get(&endpoints, "w3-create-name-unicode-trim");
    assert_eq!(
        c.expect.db_calls.as_ref().expect("calls")[0]["body"]["name"],
        "x"
    );

    // Update: select-first, version +1, updated_at clock, mismatch 500 quirk.
    let c = get(&endpoints, "w3-update-ok");
    let calls = c.expect.db_calls.as_ref().expect("calls");
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["op"], "select");
    assert_eq!(calls[1]["op"], "update");
    assert_eq!(calls[1]["body"]["version"], 2);
    assert_eq!(calls[1]["body"]["name"], "New Name");
    assert_eq!(calls[1]["body"]["updated_at"], "2026-12-25T00:00:00.000Z");
    assert_eq!(
        calls[1]["filters"],
        serde_json::json!([["eq", "id", "pack-1"], ["eq", "version", 1]])
    );
    let c = get(&endpoints, "w3-update-version-mismatch");
    assert_eq!(c.expect.status, 500);
    assert_eq!(
        err(c),
        "策略库条目更新失败: JSON object requested, multiple (or no) rows returned"
    );
    assert_eq!(c.expect.db_calls.as_ref().map(Vec::len), Some(2));
    let c = get(&endpoints, "w3-update-row-missing");
    assert_eq!(c.expect.status, 500);
    assert_eq!(
        err(c),
        "策略库条目查询失败: JSON object requested, multiple (or no) rows returned"
    );
    assert_eq!(c.expect.db_calls.as_ref().map(Vec::len), Some(1));
    let c = get(&endpoints, "w3-update-invalid-pack");
    assert_eq!(c.expect.status, 400);
    assert_eq!(err(c), "buyLegs 必须是非空数组; sellLegs 必须是非空数组");
    assert_eq!(c.expect.db_calls.as_ref().map(Vec::len), Some(1));
    let c = get(&endpoints, "w3-update-dup-23505");
    assert_eq!(c.expect.status, 409);
    assert_eq!(err(c), "条目名已存在:   dup  ");
    let c = get(&endpoints, "w3-update-version-41");
    assert_eq!(
        c.expect.db_calls.as_ref().expect("calls")[1]["body"]["version"],
        42
    );

    // Delete: usage select before delete, nonexistent 200, error short-circuits.
    let c = get(&endpoints, "w3-delete-basic");
    assert_eq!(c.expect.status, 200);
    assert_eq!(c.expect.json.as_ref().expect("json")["data"]["usageCount"], 2);
    let calls = c.expect.db_calls.as_ref().expect("calls");
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["table"], "experiments");
    assert_eq!(calls[0]["op"], "select");
    assert_eq!(calls[1]["table"], "strategy_library");
    assert_eq!(calls[1]["op"], "delete");
    let c = get(&endpoints, "w3-delete-nonexistent");
    assert_eq!(c.expect.status, 200);
    assert_eq!(c.expect.json.as_ref().expect("json")["data"]["usageCount"], 0);
    let c = get(&endpoints, "w3-delete-usage-error");
    assert_eq!(c.expect.status, 500);
    assert_eq!(err(c), "被引用统计查询失败: usage-boom");
    let calls = c.expect.db_calls.as_ref().expect("calls");
    assert_eq!(calls.len(), 1);
    assert!(calls.iter().all(|x| x["op"] != "delete"));

    // Usage strict equality + missing id serialized as null.
    let c = get(&endpoints, "w3-usage-basic");
    let j = c.expect.json.as_ref().expect("json");
    assert_eq!(j["data"]["experimentIds"], serde_json::json!(["e1", "e2", "e4"]));
    assert_eq!(j["data"]["usageCount"], 3);
    assert_eq!(
        j["data"].as_object().unwrap().keys().collect::<Vec<_>>(),
        ["experimentIds", "usageCount"]
    );
    let c = get(&endpoints, "w3-usage-missing-id-row");
    assert_eq!(
        c.expect.json.as_ref().expect("json")["data"]["experimentIds"],
        serde_json::json!([null])
    );

    // Registries.
    let c = get(&registries, "w3-module-versions");
    assert_eq!(
        c.expect.json.as_ref().expect("json"),
        &serde_json::json!({
            "success": true,
            "data": {
                "factorCheck": ["v1"],
                "cheatCheck": ["v1", "v2"],
                "actFrontGate": ["v1", "v2"],
                "buyPointCheck": ["v1", "v2"],
                "pointType": ["v1"]
            }
        })
    );
    let c = get(&registries, "w3-point-types");
    let d = &c.expect.json.as_ref().expect("json")["data"];
    assert_eq!(d["version"], "PT333");
    let types = d["types"].as_array().expect("types");
    assert_eq!(types.len(), 29);
    assert_eq!(types[28]["id"], "normal");
    assert!(types[0].get("condition").is_none());
    let c = get(&registries, "w3-point-types-include-condition");
    let d = &c.expect.json.as_ref().expect("json")["data"];
    assert_eq!(d["types"][28]["condition"], Value::Null);
    assert!(d["types"][0]["condition"].is_string());
    let c = get(&registries, "w3-sell-point-types");
    let d = &c.expect.json.as_ref().expect("json")["data"];
    assert_eq!(d["version"], "SPT8");
    assert_eq!(d["types"].as_array().expect("types").len(), 7);
    assert_eq!(d["gates"].as_array().expect("gates").len(), 7);
    assert_eq!(d["gates"][0], serde_json::json!({"id":"weak_zhuang","label":"弱庄币且未变热（检测通过）","policyKey":null,"kind":"pass"}));
    assert_eq!(d["lines"], serde_json::json!({"megaCapBnb":40,"ultraCapBnb":27,"highCapBnb":13.4,"midCapBnb":8.1,"lowCapBnb":6,"usdPerBnb":745}));
    assert_eq!(d["labels"]["exempt"].as_object().expect("exempt").len(), 9);
    assert_eq!(d["labels"]["offBy"].as_object().expect("offBy").len(), 4);
    let c = get(&registries, "w3-sell-point-types-include-condition");
    let d = &c.expect.json.as_ref().expect("json")["data"];
    assert_eq!(d["types"][6]["id"], "normal");
    assert_eq!(d["types"][6]["condition"], Value::Null);
    assert!(d["types"][0]["condition"].is_string());

    // Method/shape guards.
    for id in ["w3-patch-collection", "w3-post-id", "w3-put-collection", "w3-deep-unknown"] {
        let c = get(&endpoints, id);
        assert_eq!(c.expect.status, 404, "{id}");
        assert_eq!(err(c), "Not found", "{id}");
        assert_eq!(c.expect.db_calls.as_ref().map(Vec::len), Some(0), "{id}");
    }
    // HEAD keeps Content-Length with empty body.
    let c = get(&endpoints, "w3-head-get");
    assert_eq!(c.expect.status, 200);
    assert_eq!(c.expect.raw_body.as_deref(), Some(""));
    assert_eq!(c.expect.body_length, Some(0));
}

fn find_validate<'a>(doc: &'a Value, suffix: &str) -> &'a Value {
    doc["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| {
            c["id"]
                .as_str()
                .map(|id| id.ends_with(suffix))
                .unwrap_or(false)
        })
        .unwrap_or_else(|| panic!("missing validate case *{suffix}"))
}

fn check_validate_case(case: &Value, key_sets: &FactorKeySets) {
    let id = case["id"].as_str().expect("id");
    let target = case["target"].as_str().expect("target");
    let args = &case["args"];
    let expect = &case["expect"];
    let expect_errors: Vec<String> = expect["errors"]
        .as_array()
        .expect("expect.errors")
        .iter()
        .map(|v| v.as_str().expect("error str").to_string())
        .collect();
    let (valid, errors): (bool, Vec<String>) = match target {
        "validatePack" => {
            let def = JsVal::from_json_value(&args["definition"]);
            let out = validate_pack(&def, key_sets);
            (out.valid, out.errors)
        }
        "validateLegs" => {
            let side = JsVal::from_json_value(&args["side"]);
            let legs = JsVal::from_json_value(&args["legs"]);
            let out = validate_legs_value(&side, &legs, key_sets);
            (out.valid, out.errors)
        }
        "validateBurstCooldownSection" => {
            let bc = JsVal::from_json_value(&args["bc"]);
            let errs = validate_burst_cooldown_section(&bc);
            (errs.is_empty(), errs)
        }
        "validateExperimentPointTypes" => {
            let pt = JsVal::from_json_value(&args["pointTypes"]);
            let pack = args
                .get("packDefinition")
                .map(JsVal::from_json_value);
            let out = validate_experiment_point_types(&pt, pack.as_ref());
            (out.valid, out.errors)
        }
        other => panic!("{id}: unknown target {other}"),
    };
    let want_valid = expect["valid"].as_bool().expect("expect.valid");
    assert_eq!(valid, want_valid, "{id}: valid mismatch; errors={errors:?}");
    assert_eq!(errors, expect_errors, "{id}: errors mismatch");
}

#[test]
fn w3_validate_pack_fixtures() {
    let doc = load_json("validate_pack_cases.json");
    assert_eq!(doc["schema"], "w3-validate/v1");
    assert_eq!(doc["slice"], "w3");
    assert_eq!(doc["id"], "w3-validate-pack");
    let cases = doc["cases"].as_array().expect("cases");
    assert_eq!(cases.len(), 215, "validate fixture case count");
    let mut ids = BTreeSet::new();
    let mut counts = std::collections::BTreeMap::new();
    for case in cases {
        let id = case["id"].as_str().expect("id");
        assert!(ids.insert(id.to_string()), "duplicate validate id {id}");
        let target = case["target"].as_str().expect("target");
        *counts.entry(target.to_string()).or_insert(0usize) += 1;
    }
    assert!(counts["validatePack"] >= 25);
    assert!(counts["validateLegs"] >= 100);
    assert!(counts["validateBurstCooldownSection"] >= 40);
    assert!(counts["validateExperimentPointTypes"] >= 20);

    let key_sets = FactorKeySets::baseline();
    for case in cases {
        check_validate_case(case, &key_sets);
    }

    // Independent anti-example assertions (exact baseline strings).
    let c = find_validate(&doc, "-pack-null");
    assert_eq!(
        c["expect"]["errors"],
        serde_json::json!(["definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"])
    );
    let c = find_validate(&doc, "-pack-retired-stallClose");
    assert_eq!(
        c["expect"]["errors"][0],
        "definition 携带未知顶层键 stallClose（可用：buyLegs/sellLegs/burstCooldown/modules）"
    );
    assert_eq!(
        c["expect"]["errors"][1],
        "stallClose: 已退役（T233 腿化——断流卖出改为 stall 签名卖腿〔condition 含 idleSecSinceLastSubstantialTick〕，请将包升级为 stall 卖腿形态）"
    );
    let c = find_validate(&doc, "-pack-pointtype-disabled-binding");
    assert_eq!(
        c["expect"]["errors"][0],
        "买腿携带 pointType 绑定但 modules.pointType 未启用（T242：腿↔点位类型绑定依赖类型路由，无模块=绑定无消费点）"
    );
    let c = find_validate(&doc, "-legs-side-number");
    assert_eq!(
        c["expect"]["errors"][0],
        "side 必须是 'buy' 或 'sell'，实际 1"
    );
    let c = find_validate(&doc, "-legs-sell-percentage-zero");
    assert_eq!(
        c["expect"]["errors"][0],
        "腿[0] 携带已退役字段 sellPercentage（2026-10-24：卡牌 cards 是唯一卖出 sizing）"
    );
    let c = find_validate(&doc, "-legs-sell-debounce-missing");
    assert_eq!(
        c["expect"]["errors"][0],
        "腿[0] 卖腿未配置去抖（T263：卖腿去抖是卖出策略的一部分，无引擎级缺省）——二选一：bypassDebounce:true（立即卖）或 sellDebounce:{debounceMs,minTicks,maxWaitMs}（确认窗）（T109/T263 卖腿去抖）"
    );
    let c = find_validate(&doc, "-legs-pointtype-normal");
    assert_eq!(
        c["expect"]["errors"][0],
        "腿[0] pointType 绑定非法 \"normal\"（T242：须为注册表内非 normal 类型 id——downtrend_recovery_reentry/stall_recovery_reentry/famous_holder_cold_pit/strongbacker_solo_dance/suspected_weak_zhuang/smart_money_trend_climb/steady_trend_climb/market_maker_rhythm_pit/market_maker_low_pit/mm_early_organic_momentum/high_momentum_cool_turnover/mm_early_organic_absorption/market_maker_regular_pit/mm_early_sellpoint_block/mm_early_sellpoint_famous/mm_early_sellpoint_peakcap/mm_early_sellpoint_effective_buy/mm_early_absorption_rebound/mm_early_sellpoint/mm_early_confirm/late_pit_shakeout_reclaim/market_maker_late_pit/unfired_low_activity/quiet_hold_low_turnover/high_hold_retail/epr_absorption/early_pullback_hold_refined/early_sell_absorption_rebound）"
    );
    let c = find_validate(&doc, "-legs-signalgate-conflict-trigger");
    assert_eq!(
        c["expect"]["errors"][0],
        "腿[0] signalGate 与 narrativeTriggerCondition 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）"
    );
    let c = find_validate(&doc, "-legs-field-gmgnCheckCondition-unknown");
    assert_eq!(
        c["expect"]["errors"][0],
        "腿[0] gmgnCheckCondition 未知因子: zzzNotAFactor"
    );
    let c = find_validate(&doc, "-legs-field-preBuyCheckCondition-unknown");
    assert_eq!(
        c["expect"]["errors"][0],
        "腿[0] preBuyCheckCondition 未知因子: zzzNotAFactor"
    );
    let c = find_validate(&doc, "-legs-field-condition-syntax");
    assert!(
        c["expect"]["errors"][0]
            .as_str()
            .unwrap_or("")
            .starts_with("腿[0] condition 语法错误: ")
    );
    let c = find_validate(&doc, "-burst-order-default-c1");
    assert_eq!(
        c["expect"]["errors"][0],
        "burstCooldown.check2Sec(30) 必须大于 check1Sec(30)——批2 观察段为空则快线/兜底永不可达"
    );
    let c = find_validate(&doc, "-pt-null-types-missing-pack");
    assert_eq!(
        c["expect"]["errors"][0],
        "引用策略包未启用 modules.pointType——点位类型激活覆盖无消费点（请换启用 pointType 的包，或不提交 pointTypes）"
    );
}
