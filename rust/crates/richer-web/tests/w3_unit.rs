//! W3 unit tests: route ordering, registry shapes, service DB call shapes,
//! error-status quirks, undefined-vs-null, write payloads, version handling,
//! injection clock, and independent oracle anti-examples.

use std::sync::Arc;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::crypto::{DeterministicRandom, WebCrypto};
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::ids::CounterIds;
use richer_web::http::Request;
use richer_web::logger::MemoryLogger;
use richer_web::time_fmt::WebClock;
use richer_web::w3::{
    create, get_by_id, get_usage, list, module_versions_json, remove, sell_point_types_json,
    update, LITERAL_GET_ROUTES,
};
use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::validate::{validate_legs_value, validate_pack};
use richer_strategy::strategy::value::JsVal;

const FIXED_MS: i64 = 1_798_156_800_000;

struct Built {
    app: WebApp,
    db: Arc<FakeDb>,
}

fn build(
    state: Value,
    errors: Value,
    responses: Option<Value>,
    now_ms: i64,
) -> Built {
    let env = WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ]);
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(now_ms));
    let db = Arc::new(
        FakeDb::from_fixture_full(Some(&state), Some(&errors), responses.as_ref()).expect("fake"),
    );
    let logger = Arc::new(MemoryLogger::new());
    let roots = WebRoots::default_repo_root();
    let st = WebAppState::new(
        clock,
        env,
        db.clone(),
        Arc::new(RealFs),
        logger,
        roots,
    )
    .with_crypto(Arc::new(WebCrypto::new(
        None,
        Some(Arc::new(DeterministicRandom::new())),
    )))
    .with_ids(Arc::new(CounterIds::new()));
    Built {
        app: WebApp::new(st),
        db,
    }
}

fn req(method: &str, target: &str, body: Option<Value>) -> Request {
    let mut r = Request::new(method, target);
    if let Some(b) = body {
        let bytes = serde_json::to_vec(&b).expect("json");
        r.set_header("content-type", "application/json");
        r.declared_len = Some(bytes.len());
        r.body = bytes;
    }
    r
}

fn body_json(resp: &richer_web::Response) -> Value {
    serde_json::from_slice(&resp.body).expect("json body")
}

fn body_text(resp: &richer_web::Response) -> String {
    String::from_utf8(resp.body.clone()).expect("utf8 body")
}

fn valid_pack() -> Value {
    json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 0"}],
        "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}],
        "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2"}
    })
}

fn lib_row(id: &str) -> Value {
    json!({
        "id": id,
        "name": format!("Pack {id}"),
        "description": "desc",
        "definition": valid_pack(),
        "version": 1,
        "created_at": "2026-12-25T00:00:10.000Z",
        "updated_at": "2026-12-25T00:00:20.000Z"
    })
}

#[test]
fn literal_routes_dispatch_before_id_and_ignore_db() {
    assert_eq!(
        LITERAL_GET_ROUTES,
        ["module-versions", "point-types", "sell-point-types"]
    );
    let state = json!({
        "strategy_library": [
            lib_row("module-versions"),
            lib_row("point-types"),
            lib_row("sell-point-types")
        ]
    });
    let errors = json!({
        "strategy_library.select": {"message": "boom", "code": "XX000"}
    });
    let b = build(state, errors, None, FIXED_MS);
    for (path, check) in [
        ("/api/strategy-library/module-versions", "module"),
        ("/api/strategy-library/point-types", "points"),
        ("/api/strategy-library/sell-point-types", "sell"),
    ] {
        let r = b.app.handle(req("GET", path, None));
        assert_eq!(r.status, 200, "{path}");
        let j = body_json(&r);
        assert_eq!(j["success"], true, "{path}");
        match check {
            "module" => assert_eq!(j["data"]["pointType"], json!(["v1"])),
            "points" => assert_eq!(j["data"]["version"], "PT333"),
            "sell" => assert_eq!(j["data"]["version"], "SPT8"),
            _ => {}
        }
    }
    assert!(
        b.db.calls().is_empty(),
        "literal registry routes must not touch DB"
    );

    // Case-insensitive literals + trailing slash + HEAD.
    let r = b.app.handle(req("GET", "/api/strategy-library/MODULE-VERSIONS/", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["factorCheck"], json!(["v1"]));
    let r = b.app.handle(req("HEAD", "/api/strategy-library/point-types", None));
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
    assert!(r.header("content-length").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0) > 0);
    assert!(b.db.calls().is_empty());

    // The /usage segment without id length resolves to :id (`usage`).
    let b2 = build(
        json!({"strategy_library": [lib_row("usage")]}),
        json!({}),
        None,
        FIXED_MS,
    );
    let r = b2.app.handle(req("GET", "/api/strategy-library/usage", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["id"], "usage");
    let calls = b2.db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].filters[0], ("eq".to_string(), "id".to_string(), json!("usage")));
}

#[test]
fn registry_shapes_and_include_condition() {
    let b = build(json!({}), json!({}), None, FIXED_MS);
    // module-versions exact body bytes (key order).
    let r = b.app.handle(req("GET", "/api/strategy-library/module-versions", None));
    assert_eq!(
        body_text(&r),
        "{\"success\":true,\"data\":{\"factorCheck\":[\"v1\"],\"cheatCheck\":[\"v1\",\"v2\"],\"actFrontGate\":[\"v1\",\"v2\"],\"buyPointCheck\":[\"v1\",\"v2\"],\"pointType\":[\"v1\"]}}"
    );
    assert_eq!(module_versions_json(), body_json(&r)["data"]);

    // point-types default: 29 types, no condition keys.
    let r = b.app.handle(req("GET", "/api/strategy-library/point-types", None));
    let j = body_json(&r);
    assert_eq!(j["data"]["version"], "PT333");
    let types = j["data"]["types"].as_array().expect("types");
    assert_eq!(types.len(), 29);
    assert_eq!(types[0]["id"], "downtrend_recovery_reentry");
    assert_eq!(types[0]["active"], false);
    assert_eq!(types[28]["id"], "normal");
    assert_eq!(types[28]["active"], true);
    for t in types {
        assert_eq!(
            t.as_object().expect("obj").keys().collect::<Vec<_>>(),
            ["id", "label", "active"]
        );
        assert!(t["active"].is_boolean());
        assert!(t.get("condition").is_none());
    }
    assert!(body_text(&r).starts_with(
        "{\"success\":true,\"data\":{\"version\":\"PT333\",\"types\":[{\"id\":\"downtrend_recovery_reentry\",\"label\":"
    ));

    // include parsing: condition / x,condition / repeated array / other / empty.
    for qs in ["include=condition", "include=x,condition", "include=x&include=condition", "include=condition,"] {
        let r = b.app.handle(req("GET", &format!("/api/strategy-library/point-types?{qs}"), None));
        let j = body_json(&r);
        let types = j["data"]["types"].as_array().expect("types");
        assert_eq!(
            types[0].as_object().expect("obj").keys().collect::<Vec<_>>(),
            ["id", "label", "active", "condition"],
            "{qs}"
        );
        assert!(types[0]["condition"].is_string(), "{qs}");
        assert_eq!(types[28]["condition"], Value::Null, "{qs}");
    }
    for qs in ["include=foo", "include=", "include=Condition", "include=condition%20"] {
        let r = b.app.handle(req("GET", &format!("/api/strategy-library/point-types?{qs}"), None));
        let j = body_json(&r);
        let types = j["data"]["types"].as_array().expect("types");
        assert!(types[0].get("condition").is_none(), "{qs}");
    }

    // sell-point-types shape.
    let r = b.app.handle(req("GET", "/api/strategy-library/sell-point-types", None));
    let j = body_json(&r);
    let d = &j["data"];
    assert_eq!(d["version"], "SPT8");
    let types = d["types"].as_array().expect("types");
    assert_eq!(types.len(), 7);
    assert_eq!(
        types[0].as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["id", "label", "active", "policy", "note"]
    );
    assert_eq!(types[0]["id"], "market_maker_loss");
    assert_eq!(types[0]["active"], true);
    assert_eq!(
        types[0]["policy"],
        json!({"famousHold": "skip", "smartHold": "skip", "machineHold": "skip"})
    );
    assert_eq!(types[2]["policy"], json!({}));
    assert_eq!(types[5]["id"], "low_cap");
    assert_eq!(types[6]["id"], "normal");
    let gates = d["gates"].as_array().expect("gates");
    assert_eq!(gates.len(), 7);
    assert_eq!(gates[0]["id"], "weak_zhuang");
    assert_eq!(gates[0]["policyKey"], Value::Null);
    assert_eq!(gates[0]["kind"], "pass");
    assert_eq!(gates[1]["policyKey"], "famousHold");
    assert_eq!(gates[1]["kind"], "filter");
    assert_eq!(
        d["lines"],
        json!({"megaCapBnb":40,"ultraCapBnb":27,"highCapBnb":13.4,"midCapBnb":8.1,"lowCapBnb":6,"usdPerBnb":745})
    );
    assert_eq!(d["labels"]["exempt"].as_object().expect("e").len(), 9);
    assert_eq!(d["labels"]["offBy"]["policy_skip"], "本类型未激活该门");

    // include=condition attaches condition text; normal is null.
    let r = b.app.handle(req(
        "GET",
        "/api/strategy-library/sell-point-types?include=foo&include=condition",
        None,
    ));
    let j = body_json(&r);
    let types = j["data"]["types"].as_array().expect("types");
    assert_eq!(
        types[0].as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["id", "label", "active", "policy", "note", "condition"]
    );
    assert!(types[0]["condition"].as_str().expect("cond").contains("profitPercent <= -25"));
    assert_eq!(types[6]["condition"], Value::Null);
    assert_eq!(sell_point_types_json(false).expect("data")["version"], "SPT8");

    assert!(b.db.calls().is_empty());
}

#[test]
fn list_service_shapes_errors_and_usage_counts() {
    let state = json!({
        "strategy_library": [
            json!({"id": "b", "name": "B", "description": null, "definition": {"buyLegs": [1, 2], "sellLegs": [1]},
                   "version": 1, "created_at": "2026-12-25T00:02:00.000Z", "updated_at": null}),
            json!({"id": "a", "name": "A", "description": "d", "definition": null,
                   "version": 2, "created_at": "2026-12-25T00:01:00.000Z", "updated_at": "2026-12-25T00:00:20.000Z"})
        ],
        "experiments": [
            {"id": "e1", "config": {"strategyId": "a"}},
            {"id": "e2", "config": {"strategyId": "a"}},
            {"id": "e3", "config": {"strategyId": "b"}},
            {"id": "e4", "config": {"strategyId": ""}},
            {"id": "e5", "config": {"strategyId": 5}},
            {"id": "e6", "config": null},
            {"id": "e7"},
            {"id": "e8", "config": ["a"]},
            {"id": "e9", "config": "a"}
        ]
    });
    let b = build(state, json!({}), None, FIXED_MS);
    let r = b.app.handle(req("GET", "/api/strategy-library", None));
    assert_eq!(r.status, 200);
    let text = body_text(&r);
    assert!(text.starts_with("{\"success\":true,\"data\":[{\"id\":\"a\","));
    let j = body_json(&r);
    let items = j["data"].as_array().expect("items");
    assert_eq!(items.iter().map(|i| i["id"].as_str().unwrap()).collect::<Vec<_>>(), ["a", "b"]);
    assert_eq!(items[0]["buyLegCount"], 0);
    assert_eq!(items[0]["sellLegCount"], 0);
    assert_eq!(items[0]["usageCount"], 2);
    assert_eq!(items[1]["buyLegCount"], 2);
    assert_eq!(items[1]["sellLegCount"], 1);
    assert_eq!(items[1]["usageCount"], 1);
    assert_eq!(items[0]["description"], "d");
    assert_eq!(items[0]["definition"], Value::Null);
    assert_eq!(
        items[0].as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["id", "name", "description", "definition", "version", "created_at", "updated_at", "buyLegCount", "sellLegCount", "usageCount"]
    );
    let calls = b.db.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].table, "strategy_library");
    assert_eq!(calls[0].columns.as_deref(), Some("id, name, description, definition, version, created_at, updated_at"));
    assert_eq!(calls[0].filters[0], ("order".to_string(), "created_at".to_string(), json!("asc")));
    assert_eq!(calls[1].table, "experiments");
    assert_eq!(calls[1].columns.as_deref(), Some("id, config"));

    // List DB error and usage DB error.
    let b = build(json!({}), json!({"strategy_library.select": {"message": "boom", "code": "XX000"}}), None, FIXED_MS);
    let r = b.app.handle(req("GET", "/api/strategy-library", None));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "策略库列表查询失败: boom");
    assert_eq!(b.db.calls().len(), 1);
    let b = build(
        json!({"strategy_library": [lib_row("x")]}),
        json!({"experiments.select": {"message": "usage-boom"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req("GET", "/api/strategy-library", None));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "被引用统计查询失败: usage-boom");
    assert_eq!(b.db.calls().len(), 2);

    // get_by_id 404 fallback on missing row and DB error.
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req("GET", "/api/strategy-library/missing", None));
    assert_eq!(r.status, 404);
    assert_eq!(
        body_json(&r)["error"],
        "策略库条目查询失败: JSON object requested, multiple (or no) rows returned"
    );
    let b = build(
        json!({"strategy_library": [lib_row("x")]}),
        json!({"strategy_library.select": {"message": "get-boom", "code": "XX000"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req("GET", "/api/strategy-library/x", None));
    assert_eq!(r.status, 404);
    assert_eq!(body_json(&r)["error"], "策略库条目查询失败: get-boom");
}

#[test]
fn create_payload_validation_and_error_matrix() {
    let responses = json!({
        "strategy_library.insert": [{"id": "new-1", "name": "pack-new", "version": 1}]
    });
    let b = build(json!({}), json!({}), Some(responses), FIXED_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "  pack-new  ", "description": "desc", "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 201);
    let j = body_json(&r);
    assert_eq!(j, json!({"success": true, "data": {"id": "new-1", "name": "pack-new", "version": 1}}));
    assert_eq!(
        j["data"].as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["id", "name", "version"]
    );
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].table, "strategy_library");
    assert_eq!(calls[0].op, "insert");
    assert_eq!(calls[0].columns.as_deref(), Some("id, name, version"));
    assert_eq!(calls[0].single.as_deref(), Some("single"));
    let body = calls[0].body.as_ref().expect("body");
    assert_eq!(body["name"], "pack-new");
    assert_eq!(body["description"], "desc");
    assert_eq!(body["definition"], valid_pack());
    assert_eq!(
        body.as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["name", "description", "definition"]
    );

    // Description coercion (String(description || '')).
    for (desc, want) in [
        (json!(null), ""),
        (json!(""), ""),
        (json!(false), ""),
        (json!(0), ""),
        (json!(5), "5"),
        (json!("  d  "), "  d  "),
        (json!({}), "[object Object]"),
        (json!([]), ""),
        (json!([1, 2]), "1,2"),
    ] {
        let b = build(
            json!({}),
            json!({}),
            Some(json!({"strategy_library.insert": [{"id":"i","name":"n","version":1}]})),
            FIXED_MS,
        );
        let r = b.app.handle(req(
            "POST",
            "/api/strategy-library",
            Some(json!({"name": "n", "description": desc, "definition": valid_pack()})),
        ));
        assert_eq!(r.status, 201, "{desc}");
        assert_eq!(b.db.calls()[0].body.as_ref().expect("body")["description"], want, "{desc}");
    }
    // Omitted description === absent key.
    let b_omit = build(
        json!({}),
        json!({}),
        Some(json!({"strategy_library.insert": [{"id":"i","name":"n","version":1}]})),
        FIXED_MS,
    );
    let r = b_omit.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "n", "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 201);
    assert_eq!(b_omit.db.calls()[0].body.as_ref().expect("body")["description"], "");

    // Route argument guards: zero DB calls.
    for (body, expected) in [
        (json!({"definition": valid_pack()}), "name 必填"),
        (json!({"name": "", "definition": valid_pack()}), "name 必填"),
        (json!({"name": "   ", "definition": valid_pack()}), "name 必填"),
        (json!({"name": "\u{3000}\u{00a0}", "definition": valid_pack()}), "name 必填"),
        (json!({"name": 123, "definition": valid_pack()}), "name 必填"),
        (json!({"name": null, "definition": valid_pack()}), "name 必填"),
        (json!({"name": ["a"], "definition": valid_pack()}), "name 必填"),
        (json!([1, 2]), "name 必填"),
        (json!({}), "name 必填"),
        (json!({"name": "x"}), "definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）"),
        (json!({"name": "x", "definition": null}), "definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"),
        (json!({"name": "x", "definition": []}), "definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"),
        (json!({"name": "x", "definition": "pack"}), "definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"),
    ] {
        let b = build(json!({}), json!({}), None, FIXED_MS);
        let r = b.app.handle(req("POST", "/api/strategy-library", Some(body)));
        assert_eq!(r.status, 400, "{expected}");
        assert_eq!(body_json(&r)["error"], expected);
        assert!(b.db.calls().is_empty(), "zero DB for {expected}");
    }
    // No body at all.
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req("POST", "/api/strategy-library", None));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "name 必填");
    assert!(b.db.calls().is_empty());

    // validatePack failure → 400 joined errors, no insert.
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "bad", "definition": {"buyLegs": [], "sellLegs": []}})),
    ));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "buyLegs 必须是非空数组; sellLegs 必须是非空数组");
    assert!(b.db.calls().is_empty());

    // 23505 duplicate (raw untrimmed name in error), other DB error, PGRST116.
    let b = build(
        json!({}),
        json!({"strategy_library.insert": {"code": "23505", "message": "dup"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "  same  ", "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 409);
    assert_eq!(body_json(&r)["error"], "条目名已存在:   same  ");
    assert_eq!(b.db.calls()[0].body.as_ref().expect("body")["name"], "same");
    let b = build(
        json!({}),
        json!({"strategy_library.insert": {"code": "XX000", "message": "insert-boom"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "x", "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "策略库条目创建失败: insert-boom");
    let b = build(
        json!({}),
        json!({"strategy_library.insert": {"code": "PGRST116", "message": "JSON object requested, multiple (or no) rows returned"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "x", "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "策略库条目创建失败: JSON object requested, multiple (or no) rows returned"
    );
}

#[test]
fn update_flow_version_clock_and_errors() {
    // Success with injected non-default clock to lock `updated_at` source.
    let custom_ms = 1_700_000_000_123i64;
    let b = build(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({}),
        None,
        custom_ms,
    );
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "  New  ", "description": "nd", "definition": valid_pack(), "expectedVersion": 1})),
    ));
    assert_eq!(r.status, 200);
    let j = body_json(&r);
    assert_eq!(j, json!({"success": true, "data": {"id": "pack-1", "name": "New", "version": 2}}));
    assert_eq!(
        j["data"].as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["id", "name", "version"]
    );
    let calls = b.db.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].op, "select");
    assert_eq!(calls[0].single.as_deref(), Some("single"));
    assert_eq!(calls[1].op, "update");
    assert_eq!(calls[1].columns.as_deref(), Some("id, name, version"));
    assert_eq!(calls[1].single.as_deref(), Some("single"));
    let body = calls[1].body.as_ref().expect("body");
    assert_eq!(body["name"], "New");
    assert_eq!(body["description"], "nd");
    assert_eq!(body["version"].as_f64(), Some(2.0));
    assert_eq!(body["updated_at"], "2023-11-14T22:13:20.123Z");
    assert_eq!(
        body.as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["name", "description", "definition", "version", "updated_at"]
    );
    assert_eq!(calls[1].filters.len(), 2);
    assert_eq!(calls[1].filters[0], ("eq".to_string(), "id".to_string(), json!("pack-1")));
    assert_eq!(calls[1].filters[1].0, "eq");
    assert_eq!(calls[1].filters[1].1, "version");
    assert_eq!(calls[1].filters[1].2.as_f64(), Some(1.0));

    // Version mismatch → 500 PGRST116 (quirk, not 409).
    let b = build(json!({"strategy_library": [lib_row("pack-1")]}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "n", "definition": valid_pack(), "expectedVersion": 0})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "策略库条目更新失败: JSON object requested, multiple (or no) rows returned"
    );
    assert_eq!(b.db.calls().len(), 2);

    // Missing row → 500 (select first, no update) even with invalid/null definition.
    for def in [valid_pack(), json!({"buyLegs": [], "sellLegs": []}), Value::Null] {
        let b = build(json!({}), json!({}), None, FIXED_MS);
        let r = b.app.handle(req(
            "PUT",
            "/api/strategy-library/missing",
            Some(json!({"name": "n", "definition": def, "expectedVersion": 1})),
        ));
        assert_eq!(r.status, 500);
        assert_eq!(
            body_json(&r)["error"],
            "策略库条目查询失败: JSON object requested, multiple (or no) rows returned"
        );
        let calls = b.db.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].op, "select");
    }

    // Row exists + invalid pack → 400 after select only; null def too.
    let b = build(json!({"strategy_library": [lib_row("pack-1")]}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "n", "definition": {"buyLegs": [], "sellLegs": []}, "expectedVersion": 1})),
    ));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "buyLegs 必须是非空数组; sellLegs 必须是非空数组");
    assert_eq!(b.db.calls().len(), 1);
    assert_eq!(b.db.calls()[0].op, "select");

    // Route guards (name → expectedVersion → definition) with zero DB calls.
    for (body, expected) in [
        (json!({"expectedVersion": 1, "definition": valid_pack()}), "name 必填"),
        (json!({"name": "  ", "expectedVersion": 1, "definition": valid_pack()}), "name 必填"),
        (json!({"name": "n", "definition": valid_pack()}), "expectedVersion 必填（乐观并发）"),
        (json!({"name": "n", "expectedVersion": "1", "definition": valid_pack()}), "expectedVersion 必填（乐观并发）"),
        (json!({"name": "n", "expectedVersion": 1.5, "definition": valid_pack()}), "expectedVersion 必填（乐观并发）"),
        (json!({"name": "n", "expectedVersion": null, "definition": valid_pack()}), "expectedVersion 必填（乐观并发）"),
        (json!({"name": "n", "expectedVersion": true, "definition": valid_pack()}), "expectedVersion 必填（乐观并发）"),
        (json!({"name": "n", "expectedVersion": 1}), "definition 必填（策略包：buyLegs/sellLegs/burstCooldown/modules——断流卖出=T233 腿化卖腿）"),
    ] {
        let b = build(json!({"strategy_library": [lib_row("pack-1")]}), json!({}), None, FIXED_MS);
        let r = b.app.handle(req("PUT", "/api/strategy-library/pack-1", Some(body)));
        assert_eq!(r.status, 400, "{expected}");
        assert_eq!(body_json(&r)["error"], expected);
        assert!(b.db.calls().is_empty(), "zero DB for {expected}");
    }

    // Negative expectedVersion is an integer and is accepted (version 0).
    let state = json!({"strategy_library": [lib_row("pack-1").as_object().map(|m| {
        let mut m = m.clone();
        m.insert("version".to_string(), json!(-1));
        Value::Object(m)
    }).unwrap_or(Value::Null)]});
    let b = build(state, json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "neg", "definition": valid_pack(), "expectedVersion": -1})),
    ));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["version"], 0);

    // 23505 duplicate (raw name), other update error, getById DB error.
    let b = build(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({"strategy_library.update": {"code": "23505", "message": "dup"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "  dup  ", "definition": valid_pack(), "expectedVersion": 1})),
    ));
    assert_eq!(r.status, 409);
    assert_eq!(body_json(&r)["error"], "条目名已存在:   dup  ");
    let b = build(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({"strategy_library.update": {"code": "XX000", "message": "upd-boom"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "n", "definition": valid_pack(), "expectedVersion": 1})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "策略库条目更新失败: upd-boom");
    let b = build(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({"strategy_library.select": {"code": "XX000", "message": "get-boom"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "n", "definition": valid_pack(), "expectedVersion": 1})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "策略库条目查询失败: get-boom");
}

#[test]
fn delete_and_usage_flow() {
    let state = json!({
        "strategy_library": [lib_row("pack-1"), lib_row("pack-2")],
        "experiments": [
            {"id": "e1", "config": {"strategyId": "pack-1"}},
            {"id": "e2", "config": {"strategyId": "pack-1"}},
            {"id": "e3", "config": {"strategyId": "pack-2"}},
            {"id": "e4", "config": "pack-1"},
            {"id": "e5", "config": null}
        ]
    });
    let b = build(state, json!({}), None, FIXED_MS);
    let r = b.app.handle(req("DELETE", "/api/strategy-library/pack-1", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r), json!({"success": true, "data": {"usageCount": 2}}));
    let calls = b.db.calls();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].table, "experiments");
    assert_eq!(calls[0].op, "select");
    assert_eq!(calls[0].columns.as_deref(), Some("id, config"));
    assert_eq!(calls[1].table, "strategy_library");
    assert_eq!(calls[1].op, "delete");
    assert_eq!(
        calls[1].filters,
        vec![("eq".to_string(), "id".to_string(), json!("pack-1"))]
    );

    // Nonexistent delete → 200 usageCount 0, delete still issued.
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req("DELETE", "/api/strategy-library/nope", None));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["usageCount"], 0);
    assert_eq!(b.db.calls().len(), 2);
    assert_eq!(b.db.calls()[1].op, "delete");

    // Usage query error short-circuits before delete.
    let b = build(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({"experiments.select": {"message": "usage-boom"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req("DELETE", "/api/strategy-library/pack-1", None));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "被引用统计查询失败: usage-boom");
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1);
    assert!(calls.iter().all(|c| c.op != "delete"));

    // Delete error surfaces after usage select.
    let b = build(
        json!({"strategy_library": [lib_row("pack-1")]}),
        json!({"strategy_library.delete": {"message": "del-boom"}}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req("DELETE", "/api/strategy-library/pack-1", None));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "策略库条目删除失败: del-boom");
    assert_eq!(b.db.calls().len(), 2);

    // GET /:id/usage strict equality, ordering, missing id → null.
    let b = build(
        json!({"experiments": [
            {"id": "e1", "config": {"strategyId": "pack-a"}},
            {"id": "e2", "config": {"strategyId": "pack-a "}},
            {"id": "e3", "config": {"strategyId": "pack-a"}},
            {"config": {"strategyId": "pack-a"}},
            {"id": "e5", "config": "pack-a"},
            {"id": "e6", "config": {"strategyId": 1}},
        ]}),
        json!({}),
        None,
        FIXED_MS,
    );
    let r = b.app.handle(req("GET", "/api/strategy-library/pack-a/usage", None));
    assert_eq!(r.status, 200);
    let j = body_json(&r);
    assert_eq!(j, json!({"success": true, "data": {"experimentIds": ["e1", "e3", null], "usageCount": 3}}));
    assert_eq!(
        j["data"].as_object().expect("obj").keys().collect::<Vec<_>>(),
        ["experimentIds", "usageCount"]
    );
    // Trailing slash matches usage.
    let r = b.app.handle(req("GET", "/api/strategy-library/pack-a/usage/", None));
    assert_eq!(r.status, 200);
    // Usage error → 500.
    let b = build(json!({}), json!({"experiments.select": {"message": "usage-err"}}), None, FIXED_MS);
    let r = b.app.handle(req("GET", "/api/strategy-library/pack-a/usage", None));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "被引用明细查询失败: usage-err");
}

#[test]
fn method_guards_and_encoded_ids() {
    let b = build(
        json!({"strategy_library": [lib_row("a/b"), lib_row("a b"), lib_row("pack-1")]}),
        json!({}),
        None,
        FIXED_MS,
    );
    // Encoded captures decode like Express.
    for (path, id) in [
        ("/api/strategy-library/a%2Fb", "a/b"),
        ("/api/strategy-library/a%20b", "a b"),
    ] {
        let r = b.app.handle(req("GET", path, None));
        assert_eq!(r.status, 200, "{path}");
        assert_eq!(body_json(&r)["data"]["id"], id, "{path}");
    }
    let before = b.db.calls().len();
    for (method, path) in [
        ("PATCH", "/api/strategy-library"),
        ("POST", "/api/strategy-library/pack-1"),
        ("PUT", "/api/strategy-library"),
        ("POST", "/api/strategy-library/pack-1/usage"),
        ("GET", "/api/strategy-library/a/b/c"),
        ("GET", "/api/strategy-library/pack-1/extra"),
    ] {
        let r = b.app.handle(req(method, path, Some(json!({}))));
        assert_eq!(r.status, 404, "{method} {path}");
        assert_eq!(body_json(&r), json!({"success": false, "error": "Not found"}), "{method} {path}");
    }
    assert_eq!(b.db.calls().len(), before, "404 guards must not touch DB");
    // HEAD getById: empty body, Content-Length preserved.
    let r = b.app.handle(req("HEAD", "/api/strategy-library/pack-1", None));
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
    assert!(r.header("content-length").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0) > 0);
    // HEAD list executes queries.
    let r = b.app.handle(req("HEAD", "/api/strategy-library", None));
    assert_eq!(r.status, 200);
    assert!(r.body.is_empty());
}

#[test]
fn service_functions_direct_injection_surface() {
    // Direct service calls exercise the same pure DB surface (no HTTP).
    let state = json!({
        "strategy_library": [lib_row("pack-1")],
        "experiments": [{"id": "e1", "config": {"strategyId": "pack-1"}}]
    });
    let responses = json!({"strategy_library.insert": [{"id": "n1", "name": "n", "version": 1}]});
    let b = build(state, json!({}), Some(responses), FIXED_MS);
    assert_eq!(list(&b.app.state()).expect("list").as_array().expect("arr").len(), 1);
    assert_eq!(get_by_id(&b.app.state(), "pack-1").expect("get")["id"], "pack-1");
    assert_eq!(get_usage(&b.app.state(), "pack-1").expect("usage")["usageCount"], 1);
    assert_eq!(
        create(&b.app.state(), " n ", Some(&json!("d")), &valid_pack()).expect("create")["id"],
        "n1"
    );
    assert_eq!(
        update(&b.app.state(), "pack-1", "n2", None, &valid_pack(), 1.0)
            .expect("update")["version"]
            .as_f64(),
        Some(2.0)
    );
    assert_eq!(
        remove(&b.app.state(), "pack-1").expect("remove")["usageCount"],
        1
    );
}

#[test]
fn independent_oracle_validation_anti_examples() {
    let ks = FactorKeySets::baseline();
    let pk = |v: Value| {
        let out = validate_pack(&JsVal::from_json_value(&v), &ks);
        (out.valid, out.errors)
    };
    let (valid, errors) = pk(Value::Null);
    assert!(!valid);
    assert_eq!(
        errors,
        vec!["definition 须为对象（策略包：buyLegs/sellLegs/burstCooldown/modules）"]
    );
    let (valid, errors) = pk(json!({"buyLegs": [], "sellLegs": []}));
    assert!(!valid);
    assert_eq!(errors, vec!["buyLegs 必须是非空数组", "sellLegs 必须是非空数组"]);

    let leg = |side: Value, legs: Value| {
        let out = validate_legs_value(
            &JsVal::from_json_value(&side),
            &JsVal::from_json_value(&legs),
            &ks,
        );
        (out.valid, out.errors)
    };
    let (valid, errors) = leg(json!(123), json!([{"condition": "tokenAgeSec >= 0"}]));
    assert!(!valid);
    assert_eq!(errors[0], "side 必须是 'buy' 或 'sell'，实际 123");
    let (valid, errors) = leg(
        json!("buy"),
        json!([{"condition": "tokenAgeSec >= 0", "pointType": "normal"}]),
    );
    assert!(!valid);
    assert!(errors[0].starts_with("腿[0] pointType 绑定非法 \"normal\"（T242"));
    let (valid, errors) = leg(
        json!("buy"),
        json!([{
            "condition": "tokenAgeSec >= 0",
            "signalGate": {"maxTriggers": 1},
            "narrativeTriggerCondition": "tokenAgeSec >= 0"
        }]),
    );
    assert!(!valid);
    assert_eq!(
        errors[0],
        "腿[0] signalGate 与 narrativeTriggerCondition 互斥（T117：纯盘面门链 vs 旧链路门字段，并存行为未定义）"
    );
    let (valid, errors) = leg(json!("buy"), json!([{"condition": "zzzNotAFactor >= 0"}]));
    assert!(!valid);
    assert_eq!(errors[0], "腿[0] condition 未知因子: zzzNotAFactor");
}


#[test]
fn postgrest_wire_shapes_for_w3_queries() {
    use richer_web::config::{DbConfig, KeySource};
    use richer_web::db_http::build_request;
    use richer_web::repo::Query;

    let cfg = DbConfig {
        url: "http://127.0.0.1:9".to_string(),
        key: "svc-key".to_string(),
        key_source: KeySource::ServiceKey,
    };
    let q = Query::select(
        "strategy_library",
        "id, name, description, definition, version, created_at, updated_at",
    )
    .order("created_at", true);
    let r = build_request(&cfg, &q.call);
    assert_eq!(r.method, "GET");
    assert_eq!(
        r.url,
        "http://127.0.0.1:9/rest/v1/strategy_library?select=id%2Cname%2Cdescription%2Cdefinition%2Cversion%2Ccreated_at%2Cupdated_at&order=created_at.asc"
    );
    assert_eq!(r.body, None);
    assert!(r.headers.iter().any(|(k, v)| k == "apikey" && v == "svc-key"));
    assert!(r.headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer svc-key"));

    let q = Query::insert(
        "strategy_library",
        json!({"name": "n", "description": "d", "definition": valid_pack()}),
    )
    .select_after("id, name, version")
    .single();
    let r = build_request(&cfg, &q.call);
    assert_eq!(r.method, "POST");
    assert_eq!(
        r.url,
        "http://127.0.0.1:9/rest/v1/strategy_library?select=id%2Cname%2Cversion"
    );
    assert!(r.headers.iter().any(|(k, v)| k == "Accept" && v == "application/vnd.pgrst.object+json"));
    assert!(r.headers.iter().any(|(k, v)| k == "Prefer" && v == "return=representation"));
    assert_eq!(
        r.body.as_deref(),
        Some(r#"{"name":"n","description":"d","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"modules":{"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2"}}}"#)
    );

    let q = Query::update(
        "strategy_library",
        json!({"name": "n", "description": "d", "definition": valid_pack(), "version": 2, "updated_at": "2026-12-25T00:00:00.000Z"}),
    )
    .eq_str("id", "pack-1")
    .eq("version", json!(1))
    .select_after("id, name, version")
    .single();
    let r = build_request(&cfg, &q.call);
    assert_eq!(r.method, "PATCH");
    assert_eq!(
        r.url,
        "http://127.0.0.1:9/rest/v1/strategy_library?id=eq.pack-1&version=eq.1&select=id%2Cname%2Cversion"
    );
    assert!(r.headers.iter().any(|(k, v)| k == "Accept" && v == "application/vnd.pgrst.object+json"));
    assert!(r.headers.iter().any(|(k, v)| k == "Prefer" && v == "return=representation"));
    assert_eq!(
        r.body.as_deref(),
        Some(r#"{"name":"n","description":"d","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"modules":{"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2"}},"version":2,"updated_at":"2026-12-25T00:00:00.000Z"}"#)
    );

    // B1: integral f64 version and ECMAScript number formats in mutation body.
    let q = Query::update(
        "strategy_library",
        json!({
            "name": "n",
            "description": "d",
            "definition": {"buyLegs": [{"condition": "tokenAgeSec >= 0", "a": 1e-6, "b": 1e20, "c": 1e-7}]},
            "version": 2.0,
            "updated_at": "2026-12-25T00:00:00.000Z"
        }),
    )
    .eq_str("id", "pack-1")
    .eq("version", json!(1))
    .select_after("id, name, version")
    .single();
    let r = build_request(&cfg, &q.call);
    assert_eq!(
        r.body.as_deref(),
        Some(r#"{"name":"n","description":"d","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","a":0.000001,"b":100000000000000000000,"c":1e-7}]},"version":2,"updated_at":"2026-12-25T00:00:00.000Z"}"#)
    );
    assert!(!r.body.as_deref().unwrap_or("").contains("2.0"));

    // ±Infinity carried by the JS value model wires as null (JSON.stringify semantics).
    let inf_def = JsVal::object_pairs(vec![("x", JsVal::Number(f64::INFINITY))]);
    let inf_plain = richer_web::js::jsval_to_value(&inf_def).expect("plain");
    let q = Query::insert(
        "strategy_library",
        json!({"name": "n", "description": "d", "definition": inf_plain}),
    )
    .select_after("id, name, version")
    .single();
    let r = build_request(&cfg, &q.call);
    assert_eq!(
        r.body.as_deref(),
        Some(r#"{"name":"n","description":"d","definition":{"x":null}}"#)
    );

    let q = Query::delete("strategy_library").eq_str("id", "pack-1");
    let r = build_request(&cfg, &q.call);
    assert_eq!(r.method, "DELETE");
    assert_eq!(
        r.url,
        "http://127.0.0.1:9/rest/v1/strategy_library?id=eq.pack-1"
    );
    assert_eq!(r.body, None);
    assert!(!r.headers.iter().any(|(k, _)| k == "Prefer"));
}


#[test]
fn curl_loopback_put_mutation_body_uses_js_json_stringify() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;
    use std::thread;
    use std::time::Duration;

    use richer_web::config::{DbConfig, KeySource};
    use richer_web::db_http::PostgrestCurlDb;
    use richer_web::logger::MemoryLogger;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let captured: Arc<Mutex<Vec<Vec<u8>>>> = Arc::new(Mutex::new(Vec::new()));
    let cap = captured.clone();
    let server = thread::spawn(move || {
        for _ in 0..2 {
            let (mut stream, _) = listener.accept().expect("accept");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("timeout");
            let mut buf: Vec<u8> = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut header_end: Option<usize> = None;
            loop {
                let n = match stream.read(&mut tmp) {
                    Ok(0) => break,
                    Ok(n) => n,
                    Err(_) => break,
                };
                buf.extend_from_slice(&tmp[..n]);
                if header_end.is_none() {
                    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                        header_end = Some(pos + 4);
                    }
                }
                if let Some(he) = header_end {
                    let head = String::from_utf8_lossy(&buf[..he]).to_ascii_lowercase();
                    let cl = head
                        .lines()
                        .find_map(|l| {
                            l.strip_prefix("content-length:")
                                .and_then(|v| v.trim().parse::<usize>().ok())
                        })
                        .unwrap_or(0);
                    if buf.len() >= he + cl {
                        break;
                    }
                }
            }
            cap.lock().expect("lock").push(buf.clone());
            let text = String::from_utf8_lossy(&buf);
            let first = text.lines().next().unwrap_or("");
            let body = if first.starts_with("PATCH ") {
                r#"{"id":"pack-1","name":"New","version":2}"#
            } else {
                r#"{"id":"pack-1","name":"Pack One","description":"d","definition":{},"version":1,"created_at":"2026-12-25T00:00:10.000Z","updated_at":"2026-12-25T00:00:20.000Z"}"#
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });

    let db = Arc::new(PostgrestCurlDb::new(DbConfig {
        url: format!("http://{addr}"),
        key: "svc-key".to_string(),
        key_source: KeySource::ServiceKey,
    }));
    let env = WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some(format!("http://{addr}"))),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ]);
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
    let roots = WebRoots::default_repo_root();
    let st = WebAppState::new(
        clock,
        env,
        db,
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        roots,
    )
    .with_crypto(Arc::new(WebCrypto::new(
        None,
        Some(Arc::new(DeterministicRandom::new())),
    )))
    .with_ids(Arc::new(CounterIds::new()));
    let app = WebApp::new(st);
    let def = json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 0", "a": 1e-6, "b": 1e20, "c": 1e-7}],
        "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}]
    });
    let r = app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "New", "description": "d2", "definition": def, "expectedVersion": 1})),
    ));
    let got = body_json(&r);
    assert_eq!(r.status, 200, "body={got}");
    assert_eq!(got["data"], json!({"id": "pack-1", "name": "New", "version": 2}));
    server.join().expect("server join");
    let captures = captured.lock().expect("lock");
    assert_eq!(captures.len(), 2);
    let patch_raw = String::from_utf8_lossy(&captures[1]).to_string();
    let body_text = patch_raw
        .split("\r\n\r\n")
        .nth(1)
        .unwrap_or("");
    assert_eq!(
        body_text,
        r#"{"name":"New","description":"d2","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","a":0.000001,"b":100000000000000000000,"c":1e-7}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]},"version":2,"updated_at":"2026-12-25T00:00:00.000Z"}"#
    );
    assert!(!body_text.contains("2.0"), "raw={patch_raw}");
}

#[test]
fn b2_infinity_body_semantics_through_http() {
    // description:1e400 / -1e400 -> String(Infinity) = "Infinity"/"-Infinity".
    for (raw, want) in [
        ("1e400", "Infinity"),
        ("-1e400", "-Infinity"),
    ] {
        let body = format!(
            r#"{{"name":"n","description":{},"definition":{{"buyLegs":[{{"condition":"tokenAgeSec >= 0"}}],"sellLegs":[{{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}}]}}}}"#,
            raw
        );
        let b = build(
            json!({}),
            json!({}),
            Some(json!({"strategy_library.insert": [{"id":"i","name":"n","version":1}]})),
            FIXED_MS,
        );
        let mut r = Request::new("POST", "/api/strategy-library");
        r.set_header("content-type", "application/json");
        r.declared_len = Some(body.len());
        r.body = body.into_bytes();
        let resp = b.app.handle(r);
        assert_eq!(resp.status, 201, "{raw}");
        let calls = b.db.calls();
        assert_eq!(calls.len(), 1);
        assert_eq!(
            calls[0].body.as_ref().expect("body")["description"],
            want,
            "{raw}"
        );
    }

    // definition extra field 1e400 accepted by validation but serialized null at DB boundary.
    let body = r#"{"name":"n","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0","foo":1e400}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}]}}"#;
    let b = build(
        json!({}),
        json!({}),
        Some(json!({"strategy_library.insert": [{"id":"i","name":"n","version":1}]})),
        FIXED_MS,
    );
    let mut r = Request::new("POST", "/api/strategy-library");
    r.set_header("content-type", "application/json");
    r.declared_len = Some(body.len());
    r.body = body.as_bytes().to_vec();
    let resp = b.app.handle(r);
    assert_eq!(resp.status, 201, "body={}", body_text(&resp));
    let calls = b.db.calls();
    assert_eq!(
        calls[0].body.as_ref().expect("body")["definition"]["buyLegs"][0]["foo"],
        Value::Null
    );

    // burstCooldown check1Sec:1e400 → int error + Infinity order error (not null order).
    let body = r#"{"name":"n","definition":{"buyLegs":[{"condition":"tokenAgeSec >= 0"}],"sellLegs":[{"condition":"profitPercent >= 100","cards":"all","bypassDebounce":true}],"burstCooldown":{"check1Sec":1e400}}}"#;
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let mut r = Request::new("POST", "/api/strategy-library");
    r.set_header("content-type", "application/json");
    r.declared_len = Some(body.len());
    r.body = body.as_bytes().to_vec();
    let resp = b.app.handle(r);
    assert_eq!(resp.status, 400);
    assert_eq!(
        body_json(&resp)["error"],
        "burstCooldown.check1Sec 须为整数 [1,600]（批1 检查点秒）; burstCooldown.check2Sec(30) 必须大于 check1Sec(Infinity)——批2 观察段为空则快线/兜底永不可达"
    );
    assert!(b.db.calls().is_empty());
}

#[test]
fn b4_to_primitive_errors_and_prototype_keys() {
    use richer_strategy::strategy::validate::{
        validate_burst_cooldown_section, validate_experiment_point_types,
    };

    // description own non-callable toString → 500 Cannot convert object to primitive value, zero DB.
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "n", "description": {"toString": 1}, "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "Cannot convert object to primitive value");
    assert!(b.db.calls().is_empty());

    // description {valueOf:1} falls back to inherited Object.prototype.toString.
    let b = build(
        json!({}),
        json!({}),
        Some(json!({"strategy_library.insert": [{"id":"i","name":"n","version":1}]})),
        FIXED_MS,
    );
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "n", "description": {"valueOf": 1}, "definition": valid_pack()})),
    ));
    assert_eq!(r.status, 201);
    assert_eq!(
        b.db.calls()[0].body.as_ref().expect("body")["description"],
        "[object Object]"
    );

    // Pack validation errors win before description coercion (400, zero DB).
    let b = build(json!({}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "POST",
        "/api/strategy-library",
        Some(json!({"name": "n", "description": {"toString": 1}, "definition": {"buyLegs": [], "sellLegs": []}})),
    ));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "buyLegs 必须是非空数组; sellLegs 必须是非空数组");
    assert!(b.db.calls().is_empty());

    // Update: getById select happens before description coercion; zero update issued.
    let b = build(json!({"strategy_library": [lib_row("pack-1")]}), json!({}), None, FIXED_MS);
    let r = b.app.handle(req(
        "PUT",
        "/api/strategy-library/pack-1",
        Some(json!({"name": "n", "description": {"toString": 1}, "definition": valid_pack(), "expectedVersion": 1})),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "Cannot convert object to primitive value");
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].op, "select");

    // Direct validators propagate TypeError (shared richer-strategy coercion).
    let ks = FactorKeySets::baseline();
    let jv = |v: Value| JsVal::from_json_value(&v);
    let out = validate_legs_value(
        &JsVal::str("buy"),
        &jv(json!([{"condition": "tokenAgeSec >= 0", "cheatCheckCondition": {"toString": 1}}])),
        &ks,
    );
    assert_eq!(out.thrown.as_deref(), Some("Cannot convert object to primitive value"));
    assert!(!out.valid);
    let out = validate_pack(
        &jv(json!({
            "buyLegs": [{"condition": "tokenAgeSec >= 0", "narrativeTriggerCondition": {"toString": 1}}],
            "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}]
        })),
        &ks,
    );
    assert_eq!(out.thrown.as_deref(), Some("Cannot convert object to primitive value"));
    let out = validate_burst_cooldown_section(&jv(json!({"check1Sec": {"toString": 1}})));
    assert_eq!(out.thrown.as_deref(), Some("Cannot convert object to primitive value"));
    let out = validate_legs_value(
        &JsVal::str("sell"),
        &jv(json!([{
            "condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true,
            "sellDebounce": {"toString": 1}
        }])),
        &ks,
    );
    assert_eq!(out.thrown.as_deref(), Some("lim is not iterable"));
    // Control: JSON.stringify interpolation does not call ToPrimitive.
    let out = validate_legs_value(
        &JsVal::str("buy"),
        &jv(json!([{"condition": "tokenAgeSec >= 0", "pointType": {"toString": 1}}])),
        &ks,
    );
    assert_eq!(out.thrown, None);
    assert!(!out.valid);
    assert!(out.errors[0].contains("pointType 绑定非法 {\"toString\":1}"));
    // validateExperimentPointTypes uses JSON.stringify only (no throw for object value).
    let out = validate_experiment_point_types(
        &jv(json!({"active": {"normal": true, "high_hold_retail": {"toString": 1}}})),
        Some(&jv(json!({"modules": {"pointType": "v1"}}))),
    );
    assert_eq!(out.thrown, None);
    assert!(!out.valid);
}

#[test]
fn b3_malformed_percent_path_params_500_zero_db_across_slices() {
    use richer_web::http::decode_path_param;
    // Valid decodeURIComponent encodings.
    assert_eq!(decode_path_param("a%2Fb").expect("decode"), "a/b");
    assert_eq!(decode_path_param("a%20b").expect("decode"), "a b");
    assert_eq!(decode_path_param("a+b").expect("decode"), "a+b");
    assert_eq!(decode_path_param("a%2Bb").expect("decode"), "a+b");
    assert_eq!(decode_path_param("%E4%B8%AD").expect("decode"), "中");
    assert_eq!(decode_path_param("%F0%9F%98%80").expect("decode"), "😀");
    assert_eq!(decode_path_param("%00").expect("decode"), "\u{0}");
    // Malformed escapes / invalid UTF-8 -> Express message with raw segment.
    for raw in ["%ZZ", "%E0%A4%A", "a%2", "%C0%AF", "%ED%A0%80", "%", "%G1", "%1G"] {
        assert_eq!(
            decode_path_param(raw).expect_err("malformed"),
            format!("Failed to decode param '{raw}'"),
            "{raw}"
        );
    }

    let state = json!({
        "strategy_library": [lib_row("pack-1")],
        "experiments": [{"id": "e1", "config": {}}],
        "case_collections": [{"id": "col-1", "name": "c"}]
    });
    let b = build(state, json!({}), None, FIXED_MS);
    let cases: &[(&str, &str)] = &[
        ("GET", "/api/strategy-library/%ZZ"),
        ("GET", "/api/strategy-library/%E0%A4%A"),
        ("GET", "/api/strategy-library/a%2"),
        ("GET", "/api/strategy-library/%C0%AF"),
        ("GET", "/api/strategy-library/%ED%A0%80"),
        ("GET", "/api/strategy-library/%ZZ/usage"),
        ("PUT", "/api/strategy-library/%ZZ"),
        ("DELETE", "/api/strategy-library/%ZZ"),
        ("GET", "/api/experiment/%ZZ"),
        ("GET", "/api/experiment/%ZZ/signals"),
        ("DELETE", "/api/experiment/%ZZ"),
        ("GET", "/api/case-collections/%ZZ"),
        ("GET", "/api/case-collections/tokens/%ZZ/tags"),
        ("GET", "/api/case-collections/tags/%ZZ"),
        ("GET", "/api/case-collections/tokens/a%2/tags"),
    ];
    for (method, path) in cases {
        let body = if *method == "PUT" {
            Some(json!({"name": "n", "definition": valid_pack(), "expectedVersion": 1}))
        } else {
            None
        };
        let r = b.app.handle(req(method, path, body));
        assert_eq!(r.status, 500, "{method} {path}");
        let j = body_json(&r);
        let raw_seg = if path.contains("%ZZ") {
            "%ZZ"
        } else if path.contains("%E0%A4%A") {
            "%E0%A4%A"
        } else if path.contains("%C0%AF") {
            "%C0%AF"
        } else if path.contains("%ED%A0%80") {
            "%ED%A0%80"
        } else {
            "a%2"
        };
        assert_eq!(
            j,
            json!({"success": false, "error": format!("Failed to decode param '{raw_seg}'")}),
            "{method} {path}"
        );
    }
    assert!(
        b.db.calls().is_empty(),
        "malformed path params must not reach DB; calls={:?}",
        b.db.calls()
    );

    // A malformed segment in a non-matching route shape stays 404 (no blanket decode).
    let r = b.app.handle(req("GET", "/api/strategy-library/point-types/%ZZ", None));
    assert_eq!(r.status, 404);
    assert_eq!(body_json(&r)["error"], "Not found");
    assert!(b.db.calls().is_empty());

    // Valid encoded params still reach DB in W3 and W2/W4 paths.
    let b2 = build(
        json!({
            "strategy_library": [lib_row("a b")],
            "experiments": [{"id": "a b", "status": "stopped", "config": {}, "created_at": "2026-12-25T00:00:00Z"}],
            "case_collections": [{"id": "a b", "name": "n", "description": "", "created_at": "2026-12-25T00:00:00Z", "updated_at": "2026-12-25T00:00:00Z"}]
        }),
        json!({}),
        None,
        FIXED_MS,
    );
    assert_eq!(b2.app.handle(req("GET", "/api/strategy-library/a%20b", None)).status, 200);
    assert_eq!(b2.app.handle(req("GET", "/api/experiment/a%20b", None)).status, 200);
    assert_eq!(b2.app.handle(req("GET", "/api/case-collections/a%20b", None)).status, 200);
}

struct NanClock;
impl WebClock for NanClock {
    fn now_ms(&self) -> f64 {
        f64::NAN
    }
}

#[test]
fn update_invalid_clock_uses_injected_clock_and_fails_before_write() {
    let env = WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ]);
    let clock: Arc<dyn WebClock> = Arc::new(NanClock);
    let db = Arc::new(
        FakeDb::from_fixture(
            Some(&json!({"strategy_library": [lib_row("pack-1")]})),
            Some(&json!({})),
        )
        .expect("fake"),
    );
    let roots = WebRoots::default_repo_root();
    let st = WebAppState::new(
        clock,
        env,
        db.clone(),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        roots,
    )
    .with_crypto(Arc::new(WebCrypto::new(
        None,
        Some(Arc::new(DeterministicRandom::new())),
    )))
    .with_ids(Arc::new(CounterIds::new()));
    let app = WebApp::new(st);
    // Request logging also uses the clock (fails first in the HTTP pipeline),
    // so exercise the service directly to lock update()'s clock ordering.
    let err = update(
        app.state(),
        "pack-1",
        "n",
        None,
        &valid_pack(),
        1.0,
    )
    .expect_err("invalid clock must fail");
    assert_eq!(err.status, None);
    assert_eq!(err.message, "Invalid time value");
    let calls = db.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].op, "select");
}

#[test]
fn b5_marker_shaped_user_objects_are_never_decoded_as_internal_marks() {
    let marker_inf = json!({"$jsNonFiniteNumber": "Infinity"});
    let marker_undef = json!({"$jsUndefined": true});

    // Plain JSON conversion (DB rows / pure inputs) never guesses markers.
    let jv_inf = JsVal::from_json_value(&marker_inf);
    assert_eq!(richer_web::js::jsval_to_value(&jv_inf), Some(marker_inf.clone()));
    let jv_undef = JsVal::from_json_value(&marker_undef);
    assert_eq!(
        richer_web::js::jsval_to_value(&jv_undef),
        Some(marker_undef.clone())
    );
    assert_eq!(richer_web::js::to_string_js(&marker_inf), "[object Object]");

    // DB body normalization and JSON serialization keep user objects verbatim.
    let body_val = json!({"a": marker_inf.clone(), "b": marker_undef.clone()});
    assert_eq!(richer_web::repo::json_body(body_val.clone()), body_val);
    let text = richer_web::jsjson::stringify(&body_val);
    let parsed: Value = serde_json::from_str(&text).expect("json");
    assert_eq!(parsed, body_val);

    // Body parser carries 1e400 as a true number, never as a sentinel object.
    let overflow = richer_web::body::parse_json_strict("{\"a\":1e400}").expect("parse");
    assert!(matches!(overflow.prop("a"), JsVal::Number(n) if n == f64::INFINITY));
    assert_eq!(
        richer_web::js::jsval_to_value(&overflow),
        Some(json!({"a": null}))
    );

    // Pure validatePack on marker-shaped user objects (ordinary JS semantics).
    let keys = FactorKeySets::baseline();
    let mk_def = |extra_buy: &str, tail: &str| {
        let text = format!(
            "{{\"buyLegs\":[{{\"condition\":\"tokenAgeSec >= 0\"{extra_buy}}}],\"sellLegs\":[{{\"condition\":\"profitPercent >= 100\",\"cards\":\"all\",\"bypassDebounce\":true}}]{tail}}}"
        );
        richer_web::body::parse_json_strict(&text).expect("pack body")
    };
    let burst = mk_def("", ",\"burstCooldown\":{\"$jsNonFiniteNumber\":\"Infinity\"}");
    let burst_out = validate_pack(&burst, &keys);
    assert!(burst_out.thrown.is_none());
    assert!(burst_out.valid, "errors={:?}", burst_out.errors);
    let mods = mk_def("", ",\"modules\":{\"$jsNonFiniteNumber\":\"Infinity\"}");
    let mods_out = validate_pack(&mods, &keys);
    assert!(mods_out.thrown.is_none());
    assert!(!mods_out.valid);
    assert!(
        mods_out.errors[0].starts_with(
            "modules.$jsNonFiniteNumber: 策略包 modules 携带未知模块名 \"$jsNonFiniteNumber\""
        ),
        "errors={:?}",
        mods_out.errors
    );
    let pt = mk_def(",\"pointType\":{\"$jsNonFiniteNumber\":\"Infinity\"}", "");
    let pt_out = validate_pack(&pt, &keys);
    assert!(pt_out
        .errors
        .iter()
        .any(|e| e.contains("pointType 绑定非法 {\"$jsNonFiniteNumber\":\"Infinity\"}")));
    let sd = richer_web::body::parse_json_strict(
        "{\"buyLegs\":[{\"condition\":\"tokenAgeSec >= 0\"}],\"sellLegs\":[{\"condition\":\"profitPercent >= 100\",\"cards\":\"all\",\"sellDebounce\":{\"$jsNonFiniteNumber\":\"Infinity\"}}]}",
    )
    .expect("sd body");
    let sd_out = validate_pack(&sd, &keys);
    assert_eq!(
        sd_out.errors[0],
        "腿[0] sellDebounce 未知键 \"$jsNonFiniteNumber\"（仅支持 minTicks/debounceMs/maxWaitMs/byType）（T109/T263 卖腿去抖）"
    );

    // HTTP create + GET response preserve marker objects end to end.
    let b = build(json!({}), json!({}), Some(json!({})), FIXED_MS);
    let raw = "{\"name\":\"b5\",\"description\":{\"$jsUndefined\":true},\"definition\":{\"buyLegs\":[{\"condition\":\"tokenAgeSec >= 0\",\"extra\":{\"$jsNonFiniteNumber\":\"Infinity\"},\"extraUndef\":{\"$jsUndefined\":true}}],\"sellLegs\":[{\"condition\":\"profitPercent >= 100\",\"cards\":\"all\",\"bypassDebounce\":true}],\"burstCooldown\":{\"$jsNonFiniteNumber\":\"Infinity\"}}}";
    let mut r = Request::new("POST", "/api/strategy-library");
    r.set_header("content-type", "application/json");
    r.declared_len = Some(raw.len());
    r.body = raw.as_bytes().to_vec();
    let resp = b.app.handle(r);
    assert_eq!(resp.status, 201);
    let calls = b.db.calls();
    let insert_body = &calls[0].body.as_ref().expect("insert body");
    assert_eq!(insert_body["description"], "[object Object]");
    assert_eq!(
        insert_body["definition"]["burstCooldown"],
        marker_inf.clone()
    );
    assert_eq!(
        insert_body["definition"]["buyLegs"][0]["extra"],
        marker_inf.clone()
    );
    assert_eq!(
        insert_body["definition"]["buyLegs"][0]["extraUndef"],
        marker_undef.clone()
    );

    let b2 = build(
        json!({"strategy_library": [{
            "id": "pack-1", "name": "P", "description": marker_inf.clone(),
            "definition": {"buyLegs": [{"condition": "tokenAgeSec >= 0", "extra": marker_undef.clone()}], "sellLegs": []},
            "version": 1, "created_at": "2026-12-25T00:00:00.000Z", "updated_at": null
        }]}),
        json!({}),
        None,
        FIXED_MS,
    );
    let r = b2.app.handle(req("GET", "/api/strategy-library/pack-1", None));
    assert_eq!(r.status, 200);
    let j: Value = serde_json::from_slice(&r.body).expect("json");
    assert_eq!(j["data"]["description"], marker_inf);
    assert_eq!(
        j["data"]["definition"]["buyLegs"][0]["extra"],
        marker_undef
    );
}
