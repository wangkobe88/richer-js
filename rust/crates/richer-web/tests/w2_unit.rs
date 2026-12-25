//! W2 unit tests: pure JS semantics, DB fake query engine, entity quirks,
//! crypto, production request builder and independent oracle assertions for
//! B1–B4 / N7 / N12 / N15 / N17 / DIV-M6-001 / B6.

use std::sync::Arc;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::{DbConfig, KeySource, WebEnv};
use richer_web::crypto::{
    CryptoService, DeterministicRandom, OsRandom, RandomSource, WebCrypto, MISSING_KEY_ERROR,
};
use richer_web::db::{DbCall, FakeDb};
use richer_web::db_http::{
    build_curl_args, build_curl_config, build_request, check_curl_available,
    clean_select_columns, decode_response, timeout_message,
};
use richer_web::fs::{RealFs, WebRoots};
use richer_web::ids::CounterIds;
use richer_web::js;
use richer_web::jsjson;
use richer_web::logger::MemoryLogger;
use richer_web::repo::{self, Query};
use richer_web::time_fmt::WebClock;
use richer_web::w2::entities::{signal_to_json, trade_to_json, Experiment};
use richer_web::w2::experiment_data::is_signal_id;
use richer_web::w2::experiments::{create_from_config, load_experiment};
use richer_web::http::Request;

const FIXED_MS: i64 = 1_798_156_800_000;

struct Built {
    app: WebApp,
    db: Arc<FakeDb>,
}

fn build(
    state: Value,
    errors: Value,
    responses: Option<Value>,
    env_pairs: &[(&str, &str)],
) -> Built {
    let env = WebEnv::from_pairs(
        env_pairs
            .iter()
            .map(|(k, v)| (k.to_string(), Some(v.to_string()))),
    );
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
    let db = Arc::new(
        FakeDb::from_fixture_full(Some(&state), Some(&errors), responses.as_ref()).expect("fake"),
    );
    let logger = Arc::new(MemoryLogger::new());
    let roots = WebRoots::default_repo_root();
    let default_config = env
        .load_default_config(&roots.repo_root)
        .unwrap_or(Value::Null);
    let crypto = Arc::new(WebCrypto::new(
        env.encryption_key().map(str::to_string),
        Some(Arc::new(DeterministicRandom::new())),
    ));
    let ids = Arc::new(CounterIds::new());
    let st = WebAppState::new(
        clock,
        env,
        db.clone(),
        Arc::new(RealFs),
        logger,
        roots,
    )
    .with_default_config(default_config)
    .with_crypto(crypto)
    .with_ids(ids);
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

#[test]
fn js_helpers_match_v8_semantics() {
    assert_eq!(js::js_parse_int(Some(&json!("12abc")), None), 12.0);
    assert!(js::js_parse_int(Some(&json!("abc")), None).is_nan());
    assert_eq!(js::js_parse_int(Some(&json!("0")), None), 0.0);
    assert_eq!(js::js_parse_float(Some(&json!(" 1.5e2x"))), 150.0);
    assert!(js::js_parse_float(Some(&Value::Null)).is_nan());
    assert_eq!(js::js_parse_float(Some(&json!("0.1"))), 0.1);
    assert_eq!(js::js_to_fixed(0.0, 1), "0.0");
    assert_eq!(js::js_to_fixed(33.335, 2), "33.34");
    assert!(!js::truthy(&json!(0)));
    assert!(!js::truthy(&json!("")));
    assert!(js::truthy(&json!([])));
    assert!(js::truthy(&json!({})));
    assert_eq!(js::to_string_opt(None), "undefined");
    assert_eq!(js::to_string_js(&json!(null)), "null");
    assert_eq!(js::to_string_js(&json!([1, null, "x"])), "1,,x");
    assert_eq!(js::js_length("😀a"), 3);
    assert_eq!(js::date_get_time(Some(&Value::Null)), 0.0);
    assert!(js::date_get_time(None).is_nan());
    assert_eq!(
        js::date_get_time(Some(&json!("2026-12-25T00:00:00.000Z"))),
        1_798_156_800_000.0
    );
    // JSON.stringify parity for numbers + escapes.
    let v = json!({"a": 1.0, "b": 1.5, "c": 1e21, "d": "x\n\"\\\u{08}", "e": null, "f": [true, false]});
    assert_eq!(
        jsjson::stringify(&v),
        "{\"a\":1,\"b\":1.5,\"c\":1e+21,\"d\":\"x\\n\\\"\\\\\\b\",\"e\":null,\"f\":[true,false]}"
    );
}

#[test]
fn signal_id_validator_five_segment_uuid() {
    assert!(is_signal_id(&json!("11111111-1111-4111-8111-111111111111")));
    assert!(is_signal_id(&json!("ABCDEF01-2345-6789-abcd-ef0123456789")));
    // A5 incident: six-segment UUID regex must reject 6 groups.
    assert!(!is_signal_id(&json!(
        "11111111-1111-4111-8111-1111-111111111111"
    )));
    assert!(!is_signal_id(&json!("not-a-uuid")));
    assert!(!is_signal_id(&json!(123)));
    assert!(!is_signal_id(&json!("11111111-1111-4111-8111-11111111111g")));
}

#[test]
fn experiment_entity_quirks() {
    // fromConfig TypeError branches.
    let cfg = json!({"blockchain": "bsc", "kline_type": "1m"});
    let err = Experiment::from_config(&cfg, None).expect_err("undefined tradingMode");
    assert_eq!(err, "Cannot read properties of undefined (reading 'charAt')");
    let err = Experiment::from_config(&cfg, Some(&Value::Null)).expect_err("null tradingMode");
    assert_eq!(err, "Cannot read properties of null (reading 'charAt')");
    let err = Experiment::from_config(&cfg, Some(&json!(5))).expect_err("number tradingMode");
    assert_eq!(err, "tradingMode.charAt is not a function");
    // Name fallback capitalization ("Virtual Trading Experiment").
    let exp = Experiment::from_config_at(
        &json!({"blockchain": "bsc", "kline_type": "1m"}),
        Some(&json!("virtual")),
        0.0,
        "id-1".to_string(),
    )
    .expect("valid config");
    let out = exp.to_json(0.0);
    assert_eq!(out["experimentName"], json!("Virtual Trading Experiment"));
    assert_eq!(
        out["experimentDescription"],
        json!("Fourmeme virtual trading experiment")
    );
    assert_eq!(out["status"], json!("initializing"));
    assert_eq!(out["isRunning"], json!(false));
    assert_eq!(out["isCompleted"], json!(false));
    assert!(out.get("stoppedAt").is_none());

    // Validate order for missing trading_mode with a name.
    let exp2 = Experiment::from_config_at(
        &json!({"name": "n", "blockchain": "bsc", "kline_type": "1m"}),
        None,
        FIXED_MS as f64,
        "id-2".to_string(),
    )
    .expect("from_config");
    assert_eq!(
        exp2.validate(),
        vec![
            "tradingMode is required".to_string(),
            "tradingMode must be one of: virtual, live, backtest".to_string()
        ]
    );
    // toJSON redaction: truthy privateKey removed + hasPrivateKey; falsy kept.
    let redacted = Experiment::from_db_row(
        &json!({"id": "e", "status": "stopped", "config": {"wallet": {"address": "0x1", "privateKey": "secret"}}, "created_at": "2026-12-25T00:00:00Z"}),
        FIXED_MS as f64,
    )
    .to_json(FIXED_MS as f64);
    assert_eq!(
        redacted["config"],
        json!({"wallet": {"address": "0x1", "hasPrivateKey": true}})
    );
    let falsy_pk = Experiment::from_db_row(
        &json!({"id": "e", "status": "stopped", "config": {"wallet": {"address": "0x1", "privateKey": ""}}, "created_at": "2026-12-25T00:00:00Z"}),
        FIXED_MS as f64,
    )
    .to_json(FIXED_MS as f64);
    assert_eq!(
        falsy_pk["config"],
        json!({"wallet": {"address": "0x1", "privateKey": ""}})
    );
    // DB started_at null/falsy falls back to now; created_at null -> epoch.
    let db_row = json!({"id": "e", "created_at": null, "started_at": null, "stopped_at": null, "config": null});
    let mapped = Experiment::from_db_row(&db_row, FIXED_MS as f64).to_json(FIXED_MS as f64);
    assert_eq!(mapped["startedAt"], json!("2026-12-25T00:00:00.000Z"));
    assert_eq!(mapped["createdAt"], json!("1970-01-01T00:00:00.000Z"));
    assert_eq!(mapped["stoppedAt"], json!(null));
    assert_eq!(mapped["config"], json!({}));
    // Missing experiment_description key omitted (undefined != null).
    assert!(mapped.get("experimentDescription").is_none());
}

#[test]
fn trade_signal_b3_and_aliases() {
    let ids = CounterIds::new();
    let row = json!({
        "id": "t1", "experiment_id": "e", "signal_id": "", "token_address": "0xa",
        "token_symbol": "A", "token_id": null, "chain": null, "trade_direction": "buy",
        "trade_status": null, "status": "failed", "input_currency": "BNB", "output_currency": "A",
        "input_amount": "1.2", "output_amount": "3", "unit_price": "0.4", "success": null,
        "is_virtual_trade": null, "error_message": "E", "tx_hash": "0xH", "gas_used": 5,
        "gas_price": "6", "metadata": null, "created_at": "2026-12-25T00:00:01Z", "executed_at": null
    });
    let out = trade_to_json(&row, &ids);
    let obj = out.as_object().expect("object");
    for k in ["error_message", "tx_hash", "gas_used", "gas_price"] {
        assert!(!obj.contains_key(k), "B3 key {k} must be absent");
    }
    assert_eq!(out["signal_id"], json!(null));
    assert_eq!(out["chain"], json!("bsc"));
    assert_eq!(out["trade_direction"], json!("buy"));
    assert_eq!(out["direction"], json!("buy"));
    // JS reads only row `trade_status`; null/falsy -> "pending", row.status ignored.
    assert_eq!(out["trade_status"], json!("pending"));
    assert_eq!(out["status"], json!("pending"));
    assert_eq!(out["success"], json!(false));
    assert_eq!(out["is_virtual_trade"], json!(null));
    assert_eq!(out["metadata"], json!({}));
    assert_eq!(out["executed_at"], json!(null));
    assert_eq!(out["created_at"], json!("2026-12-25T00:00:01.000Z"));

    // TradeSignal fallback action + metadata execution fields + missing keys omitted.
    let sig_row = json!({
        "id": "s1", "experiment_id": "e", "token_address": "0xa", "signal_type": "BUY",
        "metadata": {"execution_reason": "", "execution_status": "failed", "executed_at": "t"},
        "executed": null, "created_at": "2026-12-25T00:00:02Z"
    });
    let sig = signal_to_json(&sig_row, &ids);
    assert_eq!(sig["action"], json!("buy"));
    assert_eq!(sig["chain"], json!("bsc"));
    assert_eq!(sig["executed"], json!(false));
    assert_eq!(sig["execution_reason"], json!(null));
    assert_eq!(sig["execution_status"], json!("failed"));
    assert_eq!(sig["executed_at"], json!("t"));
    assert!(sig.get("token_symbol").is_none());
    assert!(sig.get("reason").is_none());

    // created_at: null -> epoch 0; missing -> Invalid Date -> JSON null (never Clock now).
    let sig_null = signal_to_json(&json!({"id": "s2", "created_at": null}), &ids);
    assert_eq!(sig_null["created_at"], json!("1970-01-01T00:00:00.000Z"));
    assert_eq!(sig_null["timestamp"], json!("1970-01-01T00:00:00.000Z"));
    let sig_missing = signal_to_json(&json!({"id": "s3"}), &ids);
    assert_eq!(sig_missing["created_at"], json!(null));
    assert_eq!(sig_missing["timestamp"], json!(null));
}

#[test]
fn crypto_node_compat_and_missing_key() {
    let crypto = WebCrypto::new(
        Some("test-key".to_string()),
        Some(Arc::new(DeterministicRandom::new())),
    );
    let ct = crypto.encrypt("0xsecret").expect("encrypt");
    assert!(!ct.contains("0xsecret"));
    assert_eq!(crypto.decrypt(&ct).expect("decrypt"), "0xsecret");
    // Deterministic across instances.
    let crypto2 = WebCrypto::new(
        Some("test-key".to_string()),
        Some(Arc::new(DeterministicRandom::new())),
    );
    assert_eq!(crypto2.encrypt("0xsecret").expect("encrypt2"), ct);
    // Empty stays empty.
    assert_eq!(crypto.encrypt("").expect("empty"), "");
    // Malformed / wrong-key ciphertext → external message always 数据解密失败.
    assert_eq!(crypto.decrypt("zz:zz:zz").expect_err("bad"), "数据解密失败");
    assert_eq!(crypto.decrypt("a:b:c:d").expect_err("bad2"), "数据解密失败");
    let other_key = WebCrypto::new(
        Some("other-key".to_string()),
        Some(Arc::new(DeterministicRandom::new())),
    );
    assert_eq!(other_key.decrypt(&ct).expect_err("wrong"), "数据解密失败");
    // Missing key fails fast with explicit message (OQ-16).
    let none = WebCrypto::new(None, Some(Arc::new(DeterministicRandom::new())));
    assert_eq!(none.encrypt("x").expect_err("no key"), MISSING_KEY_ERROR);
    assert_eq!(none.decrypt("x").expect_err("no key"), "数据解密失败");
    // OS random sanity (no panic, length).
    assert_eq!(OsRandom.random_bytes(16).expect("os").len(), 16);
}

#[test]
fn db_fake_query_engine_semantics() {
    let db = FakeDb::from_fixture_full(
        Some(&json!({
            "items": [
                {"id": "1", "name": "a", "flag": true, "n": 10, "meta": {"gate": {"status": "assessed", "hit": true}}, "ts": "2026-01-02"},
                {"id": "2", "name": "B", "flag": false, "n": 5, "meta": {"gate": {"status": "observed"}}, "ts": "2026-01-01"},
                {"id": "3", "name": "c", "flag": true, "n": "20", "ts": null}
            ]
        })),
        Some(&json!({})),
        None,
    )
    .expect("db");
    // bool eq + JSON path text eq
    let rows = repo::rows(
        &db,
        Query::select("items", "id").eq("flag", Value::Bool(true)),
    )
    .expect("flag");
    assert_eq!(rows.len(), 2);
    let rows = repo::rows(
        &db,
        Query::select("items", "id,name,meta->pointType")
            .eq_str("meta->gate->>status", "assessed"),
    )
    .expect("json path");
    assert_eq!(rows, vec![json!({"id": "1", "name": "a"})]);
    // in + order desc with null/missing handling
    let rows = repo::rows(
        &db,
        Query::select("items", "id").in_strs("name", &["a", "c"]).order("ts", false),
    )
    .expect("in/order");
    // DESC nulls first (null > non-null): id 3 (null) then id 1
    assert_eq!(rows, vec![json!({"id": "3"}), json!({"id": "1"})]);
    // ilike case-insensitive + or expression
    let rows = repo::rows(&db, Query::select("items", "id").ilike("name", "%b%")).expect("ilike");
    assert_eq!(rows, vec![json!({"id": "2"})]);
    let rows = repo::rows(
        &db,
        Query::select("items", "id").or_expr("id.eq.1,and(flag.eq.false,n.gte.5)"),
    )
    .expect("or");
    assert_eq!(rows, vec![json!({"id": "1"}), json!({"id": "2"})]);
    // not_is null, numeric compare with pure-number strings
    let rows = repo::rows(&db, Query::select("items", "id").not_is_null("ts")).expect("not null");
    assert_eq!(rows.len(), 2);
    let rows = repo::rows(&db, Query::select("items", "id").gt("n", json!(15))).expect("gt");
    assert_eq!(rows, vec![json!({"id": "3"})]);
    // count_head + range errors
    let c = repo::count_exact(&db, Query::count_head("items")).expect("count");
    assert_eq!(c, 3);
    let err = repo::exec(&db, Query::select("items", "*").limit(-1)).expect_err("limit");
    assert_eq!(err.code.as_deref(), Some("2201W"));
    let err = repo::exec(&db, Query::select("items", "*").range(-1, 1)).expect_err("range");
    assert_eq!(err.code.as_deref(), Some("PGRST103"));
    // single 0 rows → PGRST116
    let err = repo::exec(&db, Query::select("items", "*").eq_str("id", "nope").single())
        .expect_err("single");
    assert_eq!(err.code.as_deref(), Some("PGRST116"));
    // upsert merge + select single; update mutates; delete removes
    let row = repo::rows(
        &db,
        Query::upsert("items", json!({"id": "2", "extra": 9}))
            .select_after("*")
            .single(),
    )
    .expect("upsert");
    assert_eq!(row[0]["name"], json!("B"));
    assert_eq!(row[0]["extra"], json!(9));
    repo::exec(
        &db,
        Query::update("items", json!({"flag": false})).eq_str("id", "1"),
    )
    .expect("update");
    let after = repo::rows(&db, Query::select("items", "*").eq_str("id", "1")).expect("after");
    assert_eq!(after[0]["flag"], json!(false));
    repo::exec(&db, Query::delete("items").eq_str("id", "3")).expect("delete");
    assert_eq!(repo::count_exact(&db, Query::count_head("items")).expect("c2"), 2);
    // Missing explicit column projects as null; JSON path missing omitted.
    let proj = repo::rows(&db, Query::select("items", "id,missing,meta->nope").eq_str("id", "2"))
        .expect("proj");
    assert_eq!(proj, vec![json!({"id": "2", "missing": null})]);
}

#[test]
fn delete_guard_14_table_order_and_rejections() {
    let exp_id = "e-1";
    let built = build(
        json!({"experiments": [{"id": exp_id, "status": "stopped"}], "trades": [{"id": "t", "experiment_id": exp_id}], "cheat_detection": [{"id": "c", "source_experiment_id": exp_id}]}),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("DELETE", &format!("/api/experiment/{exp_id}"), None));
    assert_eq!(resp.status, 409);
    let body = body_json(&resp);
    assert_eq!(body["blockingTables"], json!(["trades", "cheat_detection"]));
    assert_eq!(
        body["error"],
        json!("实验存在归属数据（trades,cheat_detection），拒绝删除：绝不删有数据的实验（红线①），请只停进程并置 status=stopped 留行，是否删除须由用户裁定")
    );
    let calls = built.db.calls();
    let expected: [(&str, &str); 14] = [
        ("strategy_signals", "experiment_id"),
        ("trades", "experiment_id"),
        ("experiment_tokens", "experiment_id"),
        ("portfolio_snapshots", "experiment_id"),
        ("token_monitoring_pool", "experiment_id"),
        ("narrative_analysis_rounds", "experiment_id"),
        ("experiment_events", "experiment_id"),
        ("token_holders", "experiment_id"),
        ("early_participant_trades", "experiment_id"),
        ("experiment_time_series_data", "experiment_id"),
        ("token_position_analyses", "experiment_id"),
        ("manual_trade_requests", "experiment_id"),
        ("wss_price_ticks", "experiment_id"),
        ("cheat_detection", "source_experiment_id"),
    ];
    assert_eq!(calls.len(), 14, "all 14 probes run, no delete");
    for (i, (table, col)) in expected.iter().enumerate() {
        assert_eq!(calls[i].table, *table);
        assert_eq!(calls[i].op, "count_head");
        assert_eq!(calls[i].filters[0].1, *col);
    }
    assert!(calls.iter().all(|c| c.op != "delete"));

    // Running guard on empty data.
    let built = build(
        json!({"experiments": [{"id": "e-r", "status": "running"}]}),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("DELETE", "/api/experiment/e-r", None));
    assert_eq!(resp.status, 409);
    let body = body_json(&resp);
    assert_eq!(body["blockingTables"], json!([]));
    assert!(built.db.calls().iter().all(|c| c.op != "delete"));

    // Probe DB error → 500 zero delete.
    let built = build(
        json!({"experiments": [{"id": "e-2", "status": "stopped"}]}),
        json!({"trades.count_head": {"message": "probe-boom", "code": "XX000"}}),
        None,
        &[],
    );
    let resp = built.app.handle(req("DELETE", "/api/experiment/e-2", None));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], json!("probe-boom"));
    assert_eq!(built.db.calls().len(), 2);
    assert!(built.db.calls().iter().all(|c| c.op != "delete"));

    // Empty experiment deletes once.
    let built = build(
        json!({"experiments": [{"id": "e-e", "status": "stopped"}]}),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("DELETE", "/api/experiment/e-e", None));
    assert_eq!(resp.status, 200);
    let calls = built.db.calls();
    let deletes: Vec<_> = calls.iter().filter(|c| c.op == "delete").collect();
    assert_eq!(deletes.len(), 1);
    assert_eq!(deletes[0].table, "experiments");
}

#[test]
fn gang_platform_and_missing_strategy_fail_fast() {
    let built = build(json!({}), json!({}), None, &[]);
    let resp = built.app.handle(req(
        "POST",
        "/api/experiments",
        Some(json!({"platform": "gang", "trading_mode": "virtual", "strategy": {"strategyId": "11111111-1111-4111-8111-111111111111"}})),
    ));
    assert_eq!(resp.status, 400);
    assert_eq!(
        body_json(&resp)["error"],
        json!("platform=gang 已停用且不在 Gate 0 迁移范围（可选 fourmeme / flap / both）")
    );
    assert!(built.db.calls().is_empty(), "B6: zero DB calls for gang");

    let resp = built.app.handle(req(
        "POST",
        "/api/experiments",
        Some(json!({"platform": "solana", "trading_mode": "virtual"})),
    ));
    assert_eq!(resp.status, 400);
    assert_eq!(
        body_json(&resp)["error"],
        json!("不支持的 platform: solana（可选 fourmeme / flap / both）")
    );
    assert!(built.db.calls().is_empty());
}

#[test]
fn independent_oracle_b1_b2_b3_b4_n15_n17_and_swallow() {
    // B1 save failure → 200, constructed timestamps, stoppedAt key omitted.
    let built = build(
        json!({"strategy_library": [{"id": "11111111-1111-4111-8111-111111111111", "name": "p", "definition": {"buyLegs": [{"condition": "tokenAgeSec >= 0"}], "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}], "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2"}}}]}),
        json!({"experiments.upsert": {"message": "save-boom"}}),
        None,
        &[],
    );
    let resp = built.app.handle(req(
        "POST",
        "/api/experiments",
        Some(json!({"experiment_name": "e", "trading_mode": "virtual", "strategy": {"strategyId": "11111111-1111-4111-8111-111111111111"}})),
    ));
    assert_eq!(resp.status, 200);
    let body = body_json(&resp);
    assert_eq!(body["success"], json!(true));
    assert_eq!(body["data"]["id"], json!("00000000-0000-4000-8000-000000000001"));
    assert_eq!(body["data"]["startedAt"], json!("2026-12-25T00:00:00.000Z"));
    assert_eq!(body["data"]["createdAt"], json!("2026-12-25T00:00:00.000Z"));
    assert!(body["data"].get("stoppedAt").is_none());
    assert_eq!(body["data"]["stats"], json!(null));

    // B2 metadata DB error → 200 {success:true,data:[]}.
    let built = build(
        json!({"experiments": [{"id": "e", "config": {}}]}),
        json!({"experiment_tokens.select": {"message": "meta-boom"}}),
        None,
        &[],
    );
    let resp = built.app.handle(req(
        "POST",
        "/api/experiment/e/tokens/metadata",
        Some(json!({"addresses": ["0xa"]})),
    ));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true, "data": []}));

    // B3 trades four keys absent.
    let built = build(
        json!({"trades": [{"id": "t1", "experiment_id": "e", "token_address": "0xa", "token_symbol": "A", "trade_direction": "buy", "trade_status": "success", "success": true, "error_message": "E", "tx_hash": "H", "gas_used": 1, "gas_price": "2", "created_at": "2026-12-25T00:00:00Z"}]}),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("GET", "/api/experiment/e/trades", None));
    let body = body_json(&resp);
    let row = body["data"][0].as_object().expect("row");
    for k in ["error_message", "tx_hash", "gas_used", "gas_price"] {
        assert!(!row.contains_key(k));
    }
    assert_eq!(row["status"], json!("success"));
    assert_eq!(row["direction"], json!("buy"));
    assert_eq!(body["trades"], body["data"]);

    // B4 first uniqueParticipants retained.
    let built = build(
        json!({
            "experiments": [{"id": "e", "status": "stopped", "config": {}, "created_at": "2026-12-25T00:00:00Z"}],
            "wallets": [],
            "strategy_signals": [
                {"experiment_id": "e", "token_address": "0xT", "action": "buy", "metadata": {"preBuyCheckFactors": {"earlyTraderUniqueParticipants": 5, "earlyTraderBlacklistCount": 2}}},
                {"experiment_id": "e", "token_address": "0xT", "action": "buy", "metadata": {"preBuyCheckFactors": {"earlyTraderUniqueParticipants": 9, "earlyTraderBlacklistCount": 5}}}
            ]
        }),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("GET", "/api/experiment/e/early-trader-blacklist-stats", None));
    let body = body_json(&resp);
    assert_eq!(
        body["data"]["blacklistedTokenList"][0]["uniqueParticipants"],
        json!(5)
    );
    assert_eq!(
        body["data"]["blacklistedTokenList"][0]["blacklistedTraders"],
        json!(5)
    );

    // N15 PUT token status on 0 matching rows → 200 success.
    let built = build(json!({"experiment_tokens": []}), json!({}), None, &[]);
    let resp = built.app.handle(req(
        "PUT",
        "/api/experiment/e/tokens/0xnone",
        Some(json!({"status": "exited"})),
    ));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true}));
    assert_eq!(built.db.calls().len(), 1);

    // N17 tokens-with-signals sorting: null epoch last, missing NaN stable equal.
    let built = build(
        json!({
            "experiments": [{"id": "e", "status": "stopped", "config": {}, "created_at": "2026-12-25T00:00:00Z"}],
            "experiment_tokens": [
                {"experiment_id": "e", "token_address": "0xa", "discovered_at": "2026-01-01T00:00:00Z"},
                {"experiment_id": "e", "token_address": "0xb", "discovered_at": null},
                {"experiment_id": "e", "token_address": "0xc", "discovered_at": "2026-01-02T00:00:00Z"},
                {"experiment_id": "e", "token_address": "0xd"},
                {"experiment_id": "e", "token_address": "0xe", "discovered_at": "2026-01-02T00:00:00Z"}
            ],
            "strategy_signals": []
        }),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("GET", "/api/experiment/e/tokens-with-signals", None));
    let body = body_json(&resp);
    let order: Vec<&str> = body["data"]
        .as_array()
        .expect("data")
        .iter()
        .map(|r| r["token_address"].as_str().unwrap_or(""))
        .collect();
    // JS stable sort: 0xc/0xe (2026-01-02) → 0xa → 0xb (null=0 epoch) ; missing (NaN)
    // stays at its relative position (treated equal to everything).
    // DB order desc (nulls first) yields [b,d,c,e,a]; V8 TimSort comparator
    // treating NaN as equal keeps [b,d,c,e,a] (verified against real JS).
    assert_eq!(order, vec!["0xb", "0xd", "0xc", "0xe", "0xa"]);

    // Error swallowing: signals/trades DB errors → 200 empty.
    let built = build(
        json!({}),
        json!({"strategy_signals.select": {"message": "s"}, "trades.select": {"message": "t"}}),
        None,
        &[],
    );
    let s = body_json(&built.app.handle(req("GET", "/api/experiment/e/signals", None)));
    assert_eq!(s["success"], json!(true));
    assert_eq!(s["signals"], json!([]));
    let t = body_json(&built.app.handle(req("GET", "/api/experiment/e/trades", None)));
    assert_eq!(t["success"], json!(true));
    assert_eq!(t["data"], json!([]));
    // Portfolio non-42P01 → HTTP 200 success:false.
    let built = build(json!({}), json!({"portfolio_snapshots.select": {"message": "pf"}}), None, &[]);
    let resp = built.app.handle(req("GET", "/api/experiment/e/portfolio", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp)["success"], json!(false));
}

#[test]
fn put_experiment_config_null_quirk_and_undefined_null() {
    let built = build(
        json!({"experiments": [{"id": "e", "status": "stopped", "config": {}, "created_at": "2026-12-25T00:00:00Z"}]}),
        json!({"experiments.update": {"message": "not-null", "code": "23502"}}),
        None,
        &[],
    );
    let resp = built.app.handle(req("PUT", "/api/experiment/e", Some(json!({"experiment_name": "n"}))));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], json!("not-null"));
    let upd = built
        .db
        .calls()
        .into_iter()
        .find(|c| c.op == "update")
        .expect("update call");
    assert_eq!(upd.body.as_ref().and_then(|b| b.get("config")), Some(&Value::Null));

    // Exists check error → 实验不存在 (500 not 404).
    let built = build(json!({}), json!({"experiments.select": {"message": "x"}}), None, &[]);
    let resp = built.app.handle(req("PUT", "/api/experiment/e", Some(json!({}))));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], json!("实验不存在"));
}

#[test]
fn pagination_limit_over_1000_emits_paged_queries() {
    let rows: Vec<Value> = (0..3)
        .map(|i| json!({"experiment_id": "e", "token_address": format!("0x{i}"), "status": "monitoring", "discovered_at": format!("2026-01-0{}T00:00:00Z", i + 1)}))
        .collect();
    let built = build(
        json!({"experiments": [{"id": "e", "config": {}}], "experiment_tokens": rows}),
        json!({}),
        None,
        &[],
    );
    let resp = built.app.handle(req("GET", "/api/experiment/e/tokens?limit=1500", None));
    assert_eq!(resp.status, 200);
    let body = body_json(&resp);
    assert_eq!(body["count"], json!(3));
    let token_calls: Vec<_> = built
        .db
        .calls()
        .into_iter()
        .filter(|c| c.table == "experiment_tokens")
        .collect();
    // limit=1500 → two offsets (0,1000); second page clamped to 500 rows.
    assert_eq!(token_calls.len(), 2);
    let ranges: Vec<_> = token_calls
        .iter()
        .filter_map(|c| c.range)
        .collect();
    assert_eq!(ranges, vec![(0, 999), (1000, 1499)]);
}

#[test]
fn db_http_request_builder_maps_postgrest_shapes() {
    let cfg = DbConfig {
        url: "https://example.supabase.co".to_string(),
        key: "svc".to_string(),
        key_source: KeySource::ServiceKey,
    };
    let call = DbCall {
        table: "experiments".to_string(),
        op: "select".to_string(),
        columns: Some("*".to_string()),
        filters: vec![
            ("eq".to_string(), "status".to_string(), json!("stopped")),
            ("gt".to_string(), "id".to_string(), json!(0)),
            ("order".to_string(), "created_at".to_string(), json!("desc")),
            ("order".to_string(), "id".to_string(), json!("asc")),
            ("in".to_string(), "id".to_string(), json!(["a", "b"])),
        ],
        count: Some("exact".to_string()),
        range: Some((0, 49)),
        limit: None,
        single: None,
        body: None,
        on_conflict: None,
        ignore_duplicates: None,
    };
    let req = build_request(&cfg, &call);
    assert_eq!(req.method, "GET");
    assert!(req.url.starts_with("https://example.supabase.co/rest/v1/experiments?"));
    assert!(req.url.contains("select=*"));
    assert!(req.url.contains("status=eq.stopped"));
    assert!(req.url.contains("id=gt.0"));
    assert!(req.url.contains("id=in.%28a%2Cb%29") || req.url.contains("id=in.(a,b)"));
    // B5: supabase-js merges multiple orders into one comma-separated param,
    // URLSearchParams-encoded (`%2C`), never repeated `order=` params.
    assert!(req.url.contains("order=created_at.desc%2Cid.asc"));
    assert!(!req.url.contains("&order=id.asc"));
    assert!(req.url.contains("offset=0"));
    assert!(req.url.contains("limit=50"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Accept-Profile" && v == "public"));
    assert!(!req.headers.iter().any(|(k, _)| k == "Accept"));
    let prefer = req
        .headers
        .iter()
        .find(|(k, _)| k == "Prefer")
        .map(|(_, v)| v.as_str())
        .unwrap_or("");
    assert!(prefer.contains("count=exact"));
    assert!(req.headers.iter().any(|(k, v)| k == "apikey" && v == "svc"));
    assert!(req.headers.iter().any(|(k, v)| k == "Authorization" && v == "Bearer svc"));

    let head = Query::count_head("wallets").eq_str("category", "good_holder");
    let req = build_request(&cfg, &head.call);
    assert_eq!(req.method, "HEAD");
    assert!(req.url.contains("select=*"));
    let prefer = req
        .headers
        .iter()
        .find(|(k, _)| k == "Prefer")
        .map(|(_, v)| v.as_str())
        .unwrap_or("");
    assert!(prefer.contains("count=exact"));

    let up = Query::upsert("experiments", json!({"id": "x", "a": 1}))
        .select_after("*")
        .single();
    let req = build_request(&cfg, &up.call);
    assert_eq!(req.method, "POST");
    assert!(req.url.contains("on_conflict=id"));
    let prefer = req
        .headers
        .iter()
        .find(|(k, _)| k == "Prefer")
        .map(|(_, v)| v.as_str())
        .unwrap_or("");
    assert!(prefer.contains("resolution=merge-duplicates"));
    assert!(prefer.contains("return=representation"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Accept" && v == "application/vnd.pgrst.object+json"));

    // upsert wire: on_conflict before select; Prefer joined with ", ".
    assert!(req.url.contains("on_conflict=id&select=*"));
    assert!(prefer.contains("resolution=merge-duplicates, return=representation"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Content-Profile" && v == "public"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Content-Type" && v == "application/json"));

    let upd = Query::update("experiments", json!({"config": null})).eq_str("id", "e");
    let req = build_request(&cfg, &upd.call);
    assert_eq!(req.method, "PATCH");
    assert!(req.body.unwrap_or_default().contains("\"config\":null"));
    // Mutation without `.select()` sends no Prefer at all (JS default minimal).
    assert!(!req.headers.iter().any(|(k, _)| k == "Prefer"));

    // B6: DELETE carries no body; JS still sends Content-Type application/json.
    let del = Query::delete("experiments").eq_str("id", "e");
    let req = build_request(&cfg, &del.call);
    assert_eq!(req.method, "DELETE");
    assert!(req.body.is_none());
    assert!(!req.headers.iter().any(|(k, _)| k == "Prefer"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Content-Profile" && v == "public"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Content-Type" && v == "application/json"));

    // URLSearchParams encoding: `~!()',>` etc are percent-encoded, space is `+`.
    let ors = Query::select("t", "*").or_expr("a.eq.!b,c").in_strs("x", &["a b", "c~d"]);
    let req = build_request(&cfg, &ors.call);
    assert!(req.url.contains("or=%28a.eq.%21b%2Cc%29"));
    assert!(req.url.contains("x=in.%28a+b%2Cc%7Ed%29"));

    // B6: service key/URL live in the 0600 `-K` config, never in curl argv.
    let sec_req = build_request(&cfg, &call);
    let conf = build_curl_config(&sec_req).expect("config");
    assert!(conf.contains("header = \"apikey: svc\""));
    assert!(conf.contains("url = \"https://example.supabase.co/rest/v1/experiments?"));
    let args = build_curl_args(&sec_req, 72_000, "/tmp/x.conf");
    assert!(!args.iter().any(|a| a.contains("svc")));
    assert!(!args.iter().any(|a| a.contains("example.supabase.co")));
    assert!(args.iter().any(|a| a == "-K"));
    assert!(args.iter().any(|a| a == "-L"));
    assert!(args.windows(2).any(|w| w[0] == "--noproxy" && w[1] == "*"));
    assert!(!args.iter().any(|a| a.contains("apikey")));
    assert!(check_curl_available().is_ok());
    assert_eq!(timeout_message(72_000), "请求超时（超过 72 秒）");
}

#[test]
fn db_http_select_columns_clean_matches_supabase_js() {
    let cfg = DbConfig {
        url: "https://example.supabase.co".to_string(),
        key: "svc".to_string(),
        key_source: KeySource::ServiceKey,
    };
    // B5-R: explicit columns with spaces are cleaned outside quotes before
    // URLSearchParams encoding (commas `%2C`, no `+` from column separators).
    let plain = "id, name, description, definition, version, created_at, updated_at";
    let req = build_request(
        &cfg,
        &Query::select("strategy_library", plain).eq_str("id", "x").call,
    );
    assert_eq!(
        clean_select_columns(plain),
        "id,name,description,definition,version,created_at,updated_at"
    );
    assert!(req.url.contains(
        "select=id%2Cname%2Cdescription%2Cdefinition%2Cversion%2Ccreated_at%2Cupdated_at"
    ), "url={}", req.url);
    assert!(!req.url.contains("select=id%2C+name"), "url={}", req.url);
    assert!(!req.url.contains("select=id,+name"), "url={}", req.url);

    // Aliases / nested calls / quoted identifiers: supabase-js strips all
    // whitespace outside `"..."` and keeps quoted spaces verbatim (then URL
    // encoding turns them into `+`).
    let complex = " id , name as n , \"full name\" , nested ( a , b ) , \"quoted \"\"inner space\"\" col\" ";
    let cleaned = clean_select_columns(complex);
    assert_eq!(
        cleaned,
        "id,nameasn,\"full name\",nested(a,b),\"quoted \"\"inner space\"\" col\""
    );
    let req = build_request(&cfg, &Query::select("t", complex).call);
    assert!(
        req.url.contains(
            "select=id%2Cnameasn%2C%22full+name%22%2Cnested%28a%2Cb%29%2C%22quoted+%22%22inner+space%22%22+col%22"
        ),
        "url={}",
        req.url
    );

    // JS `\s` includes U+FEFF and line terminators; U+0085 is not JS \s.
    assert_eq!(
        clean_select_columns(" id\t,\nname\r,\u{FEFF}alias\u{00A0}x "),
        "id,name,aliasx"
    );
    assert_eq!(
        clean_select_columns(" id\u{0085}x "),
        "id\u{0085}x"
    );

    // Mutation `.select()` (PostgrestTransformBuilder) uses the same cleanup.
    let upd = Query::update("t", json!({"a": 1}))
        .eq_str("id", "e")
        .select_after(" id , name as n , \"full name\" ");
    let req = build_request(&cfg, &upd.call);
    assert!(req.url.contains("select=id%2Cnameasn%2C%22full+name%22"), "url={}", req.url);
    assert!(!req.url.contains("select=+id"), "url={}", req.url);

    // `.in()`: Set-dedupe (first occurrence) + quote strings with `,()`.
    let inq = Query::select("t", "*").in_list(
        "id",
        vec![
            json!("a"),
            json!("a,(b)"),
            json!("a,(b)"),
            json!(5),
            json!("5"),
            json!(null),
            json!("null"),
        ],
    );
    let req = build_request(&cfg, &inq.call);
    assert!(
        req.url.contains("id=in.%28a%2C%22a%2C%28b%29%22%2C5%2C5%2Cnull%2Cnull%29"),
        "url={}",
        req.url
    );
}

#[test]
fn db_http_response_decode_fail_closed_count_and_body() {
    let cfg = DbConfig {
        url: "https://example.supabase.co".to_string(),
        key: "svc".to_string(),
        key_source: KeySource::ServiceKey,
    };
    let head = Query::count_head("trades").eq_str("experiment_id", "e");
    // Missing / malformed / wildcard Content-Range must fail loud (500), never 0.
    for headers in [
        vec![],
        vec![("content-type".to_string(), "application/json".to_string())],
        vec![("content-range".to_string(), "*/*".to_string())],
        vec![("content-range".to_string(), "garbage".to_string())],
    ] {
        let err = decode_response(&head.call, 200, &headers, b"").expect_err("must fail");
        assert!(err.message.contains("Content-Range"), "err={}", err.message);
    }
    let ok = decode_response(
        &head.call,
        200,
        &[("content-range".to_string(), "*/3".to_string())],
        b"",
    )
    .expect("count");
    assert_eq!(ok.count, Some(3));
    let empty = decode_response(
        &head.call,
        200,
        &[("content-range".to_string(), "*/0".to_string())],
        b"",
    )
    .expect("empty count");
    assert_eq!(empty.count, Some(0));
    // HTTP error body mapped with PostgREST code/message.
    let err = decode_response(
        &head.call,
        500,
        &[],
        br#"{"message":"boom","code":"XX000","details":"d"}"#,
    )
    .expect_err("500");
    assert_eq!(err.message, "boom");
    assert_eq!(err.code.as_deref(), Some("XX000"));
    // Normal select body + count header.
    let q = Query::select("experiments", "*");
    let res = decode_response(
        &q.call,
        200,
        &[("content-range".to_string(), "0-1/2".to_string())],
        br#"[{"id":"a"},{"id":"b"}]"#,
    )
    .expect("rows");
    assert_eq!(res.rows.len(), 2);
    assert_eq!(res.count, None);
    let select_count = Query::select_count("experiments", "*");
    let res = decode_response(
        &select_count.call,
        200,
        &[("content-range".to_string(), "0-1/2".to_string())],
        b"[]",
    )
    .expect("count");
    assert_eq!(res.count, Some(2));
    let _ = build_request(&cfg, &q.call);
}

#[test]
fn create_from_config_service_and_load_helpers() {
    let state = build_env_state();
    let ok_pack = json!({
        "id": "11111111-1111-4111-8111-111111111111", "name": "p",
        "definition": {"buyLegs": [{"condition": "tokenAgeSec >= 0"}], "sellLegs": [{"condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true}], "modules": {"cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2"}}
    });
    let built = build(json!({"strategy_library": [ok_pack]}), json!({}), None, &[]);
    let _ = &state;
    // createFromConfig direct: validate failure returns message without DB save
    let err = create_from_config(
        built.app.state(),
        &json!({"name": "n", "blockchain": "bsc", "kline_type": "1m"}),
        None,
    )
    .expect_err("validate");
    assert_eq!(
        err,
        "实验数据验证失败: tradingMode is required, tradingMode must be one of: virtual, live, backtest"
    );
    assert!(built.db.calls().is_empty());
    // load_experiment: PGRST116 → None, other error → Err
    let loaded = load_experiment(built.app.state(), "missing").expect("none");
    assert!(loaded.is_none());
    let err_load = build(json!({}), json!({"experiments.select": {"message": "boom"}}), None, &[])
        .app
        .state()
        .clone();
    assert!(load_experiment(&err_load, "x").is_err());
}

fn build_env_state() -> WebAppState {
    let env = WebEnv::from_pairs(Vec::<(String, Option<String>)>::new());
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(FIXED_MS));
    WebAppState::new(
        clock,
        env,
        Arc::new(FakeDb::new()),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        WebRoots::default_repo_root(),
    )
}

#[test]
fn db_http_curl_adapter_loopback_wire_and_count_fail_closed() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::Mutex;
    use std::thread;
    use std::time::Duration;

    use richer_web::db::WebDb;
    use richer_web::db_http::PostgrestCurlDb;

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let captured: Arc<Mutex<Vec<Vec<u8>>>> = Arc::new(Mutex::new(Vec::new()));
    let cap = captured.clone();
    let server = thread::spawn(move || {
        for _ in 0..4 {
            let (mut stream, _) = listener.accept().expect("accept");
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .expect("timeout");
            let mut buf: Vec<u8> = Vec::new();
            let mut tmp = [0u8; 4096];
            let mut header_end: Option<usize> = None;
            loop {
                let n = match stream.read(&mut tmp) {
                    Ok(n) => n,
                    Err(_) => break,
                };
                if n == 0 {
                    break;
                }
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
            let resp: &[u8] = if first.starts_with("HEAD ") {
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            } else if first.starts_with("GET ") {
                b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Range: 0-0/1\r\nConnection: close\r\n\r\n[{\"id\":\"e\"}]"
            } else if first.starts_with("PATCH ") {
                b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            } else if first.starts_with("DELETE ") {
                b"HTTP/1.1 204 No Content\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            } else {
                b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            };
            let _ = stream.write_all(resp);
            let _ = stream.flush();
        }
    });

    let db = PostgrestCurlDb::new(DbConfig {
        url: format!("http://{addr}"),
        key: "secret-svc".to_string(),
        key_source: KeySource::ServiceKey,
    });

    let select = Query::select_count(
        "experiments",
        " id , name as n , \"full name\" , nested ( a , b ) , \"quoted \"\"inner space\"\" col\" ",
    )
    .eq_str("status", "stopped")
    .order("created_at", false)
    .order("id", true)
    .range(0, 49);
    let res = db.execute(&select.call).expect("select via curl");
    assert_eq!(res.rows.len(), 1);
    assert_eq!(res.rows[0]["id"], json!("e"));
    assert_eq!(res.count, Some(1));

    let upd = Query::update("experiments", json!({"config": null})).eq_str("id", "e");
    db.execute(&upd.call).expect("patch via curl");

    let del = Query::delete("experiments").eq_str("id", "e");
    db.execute(&del.call).expect("delete via curl");

    let head = Query::count_head("trades").eq_str("experiment_id", "e");
    let err = db.execute(&head.call).expect_err("missing Content-Range must fail");
    assert!(err.message.contains("Content-Range"), "err={}", err.message);

    server.join().expect("server join");
    let captures = captured.lock().expect("lock");
    assert_eq!(captures.len(), 4);
    let get_raw = String::from_utf8_lossy(&captures[0]);
    let get_lower = get_raw.to_ascii_lowercase();
    // B5-R actual wire through curl: explicit select spaces cleaned outside
    // quotes, encoded as URLSearchParams (`%2C`/`%22`/`%28`); quoted inner
    // spaces remain (`+`).
    assert!(
        get_raw.starts_with(
            "GET /rest/v1/experiments?select=id%2Cnameasn%2C%22full+name%22%2Cnested%28a%2Cb%29%2C%22quoted+%22%22inner+space%22%22+col%22&status=eq.stopped&"
        ),
        "raw={get_raw}"
    );
    assert!(!get_raw.contains("select=+id"), "raw={get_raw}");
    // B5 actual wire through curl: single merged, URLSearchParams-encoded order.
    assert!(get_raw.contains("order=created_at.desc%2Cid.asc"), "raw={get_raw}");
    assert!(!get_raw.contains("&order=id.asc"));
    assert!(get_raw.contains("offset=0"));
    assert!(get_raw.contains("limit=50"));
    assert!(get_lower.contains("accept-profile: public"));
    assert!(get_lower.contains("apikey: secret-svc"));
    assert!(get_lower.contains("prefer: count=exact"));
    // B6: PATCH body arrived as JSON (stdin, not argv); no null delete body.
    let patch_raw = String::from_utf8_lossy(&captures[1]);
    assert!(patch_raw.starts_with("PATCH /rest/v1/experiments?id=eq.e"));
    assert!(patch_raw.contains("{\"config\":null}"));
    let patch_lower = patch_raw.to_ascii_lowercase();
    assert!(patch_lower.contains("content-profile: public"));
    assert!(patch_lower.contains("content-type: application/json"));
    let del_raw = String::from_utf8_lossy(&captures[2]);
    assert!(del_raw.starts_with("DELETE /rest/v1/experiments?id=eq.e"));
    assert!(!del_raw.contains("\nnull"));
    assert!(!del_raw.to_ascii_lowercase().contains("prefer:"));
    assert!(del_raw.to_ascii_lowercase().contains("content-type: application/json"));
    let head_raw = String::from_utf8_lossy(&captures[3]);
    assert!(head_raw.starts_with("HEAD /rest/v1/trades?"));
    assert!(head_raw.contains("select=*"));
    assert!(head_raw.contains("experiment_id=eq.e"));
}

#[test]
fn db_http_curl_failures_never_leak_secrets_and_map_diagnostics() {
    use std::net::TcpListener;
    use std::thread;
    use std::time::Duration;

    use richer_web::db::WebDb;
    use richer_web::db_http::{curl_failure_message, PostgrestCurlDb};

    // Simulated curl stderr containing URL / Authorization / body secrets.
    let simulated = "curl: (3) bad range specification in URL position 9:\nhttp://[::1/SECRET_CURL_KEY_0123456789\n        ^\nAuthorization: Bearer SECRET_AUTH_0123456789\n{\"secret\":\"SECRET_BODY_0123456789\"}";
    for code in [
        None,
        Some(2),
        Some(3),
        Some(5),
        Some(6),
        Some(7),
        Some(28),
        Some(35),
        Some(52),
        Some(60),
        Some(99),
    ] {
        let msg = curl_failure_message(code, 5000, simulated);
        assert!(!msg.is_empty());
        for needle in [
            "SECRET_CURL_KEY",
            "SECRET_AUTH",
            "SECRET_BODY",
            "http://",
            "Authorization",
        ] {
            assert!(!msg.contains(needle), "code={code:?} leaked {needle}: {msg}");
        }
    }
    assert_eq!(
        curl_failure_message(Some(28), 5000, simulated),
        "请求超时（超过 5 秒）"
    );
    assert!(curl_failure_message(Some(3), 5000, simulated).contains("URL 格式非法"));
    assert!(curl_failure_message(Some(6), 5000, simulated).contains("域名解析失败"));
    assert!(curl_failure_message(Some(7), 5000, simulated).contains("连接失败"));
    assert!(curl_failure_message(Some(60), 5000, simulated).contains("TLS"));

    // End-to-end malformed URL: real curl exit 3 echoes the URL in stderr;
    // the adapter must return a fixed diagnostic with no secrets/URL.
    let bad_db = PostgrestCurlDb::new(DbConfig {
        url: "http://[::1/SECRET_CURL_KEY_0123456789".to_string(),
        key: "SECRET_HEADER_KEY_abcdef".to_string(),
        key_source: KeySource::ServiceKey,
    });
    let call = Query::select("experiments", "*");
    let err = bad_db.execute(&call.call).expect_err("malformed URL must fail");
    for needle in [
        "SECRET_CURL_KEY",
        "SECRET_HEADER_KEY",
        "SECRET_AUTH",
        "http://",
        "Authorization",
    ] {
        assert!(!err.message.contains(needle), "leaked {needle}: {}", err.message);
    }
    assert!(err.message.contains("curl"), "diagnostic expected: {}", err.message);

    // Timeout (exit 28): fixed timeout message, no URL/path/key leak.
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        if let Ok((_s, _)) = listener.accept() {
            thread::sleep(Duration::from_millis(1500));
        }
    });
    let timeout_db = PostgrestCurlDb::new(DbConfig {
        url: format!("http://{addr}/SECRET_TIMEOUT_PATH_0123456789"),
        key: "SECRET_TIMEOUT_KEY".to_string(),
        key_source: KeySource::ServiceKey,
    })
    .with_timeout(1000);
    let err = timeout_db.execute(&call.call).expect_err("timeout must fail");
    assert!(err.message.contains("请求超时"), "err={}", err.message);
    for needle in [
        "SECRET_TIMEOUT_PATH",
        "SECRET_TIMEOUT_KEY",
        "http://",
        "Authorization",
    ] {
        assert!(!err.message.contains(needle), "leaked {needle}: {}", err.message);
    }
    let _ = server.join();

    // Connection refused (exit 7): fixed diagnostic, no URL/path/key leak.
    let l = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = l.local_addr().expect("addr").port();
    drop(l);
    let refused_db = PostgrestCurlDb::new(DbConfig {
        url: format!("http://127.0.0.1:{port}/SECRET_REFUSED_PATH_0123456789"),
        key: "SECRET_REFUSED_KEY".to_string(),
        key_source: KeySource::ServiceKey,
    })
    .with_timeout(2000);
    let err = refused_db.execute(&call.call).expect_err("refused must fail");
    assert!(
        err.message.contains("连接失败") || err.message.contains("curl"),
        "err={}",
        err.message
    );
    for needle in [
        "SECRET_REFUSED_PATH",
        "SECRET_REFUSED_KEY",
        "http://",
        "Authorization",
    ] {
        assert!(!err.message.contains(needle), "leaked {needle}: {}", err.message);
    }
}

#[test]
fn b2_tokens_partial_page_errors_for_signals_and_stats() {
    let rows: Vec<Value> = (0..1001)
        .map(|i| {
            json!({
                "experiment_id": "e",
                "token_address": format!("0xt{:04}", i),
                "status": "bought",
                "discovered_at": "2026-01-01T00:00:00Z"
            })
        })
        .collect();
    let exp = json!([{"id": "e", "status": "stopped", "config": {}, "created_at": "2026-12-25T00:00:00Z"}]);

    // getTokensWithSignals (limit 10000): page 2 error → page 1's 1000 rows survive.
    let built = build(
        json!({"experiments": exp, "experiment_tokens": rows, "strategy_signals": []}),
        json!({"experiment_tokens.select": [null, {"message": "page2-boom", "code": "XX000"}]}),
        None,
        &[],
    );
    let resp = built
        .app
        .handle(req("GET", "/api/experiment/e/tokens-with-signals", None));
    assert_eq!(resp.status, 200);
    let body = body_json(&resp);
    assert_eq!(body["count"], json!(1000));
    assert_eq!(body["data"].as_array().map(Vec::len), Some(1000));

    // getTokenStats (limit 10000): page 1 error → page 2's single row survives.
    let built = build(
        json!({"experiments": exp, "experiment_tokens": rows}),
        json!({"experiment_tokens.select": [{"message": "page1-boom", "code": "XX000"}, null]}),
        None,
        &[],
    );
    let resp = built
        .app
        .handle(req("GET", "/api/experiment/e/tokens/stats", None));
    assert_eq!(resp.status, 200);
    let body = body_json(&resp);
    assert_eq!(body["data"]["total"], json!(1));
    assert_eq!(body["data"]["tokens"].as_array().map(Vec::len), Some(1));
    assert_eq!(body["data"]["tokens"][0]["token_address"], json!("0xt1000"));
}

#[test]
fn b6_create_pack_validate_thrown_returns_js_500_with_single_select() {
    let state = json!({
        "strategy_library": [{
            "id": "11111111-1111-4111-8111-111111111111",
            "name": "pack-throw",
            "description": "t",
            "definition": {
                "buyLegs": [{ "condition": "tokenAgeSec >= 0", "cheatCheckCondition": { "toString": 1 } }],
                "sellLegs": [{ "condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true }]
            },
            "version": 1,
            "created_at": "2026-12-25T00:00:00.000Z",
            "updated_at": "2026-12-25T00:00:00.000Z"
        }]
    });
    let b = build(state, json!({}), None, &[]);
    let r = b.app.handle(req(
        "POST",
        "/api/experiments",
        Some(json!({
            "platform": "",
            "trading_mode": "virtual",
            "experiment_name": "n",
            "strategy": { "strategyId": "11111111-1111-4111-8111-111111111111" }
        })),
    ));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r),
        json!({"success": false, "error": "Cannot convert object to primitive value"})
    );
    let calls = b.db.calls();
    assert_eq!(calls.len(), 1, "B6: only strategy_library.select before 500");
    assert_eq!(calls[0].table, "strategy_library");
    assert_eq!(calls[0].op, "select");
}

fn w2_checked_pack_row() -> Value {
    json!({
        "id": "11111111-1111-4111-8111-111111111111",
        "name": "pack-ok",
        "description": "test pack",
        "version": 1,
        "definition": {
            "buyLegs": [{ "condition": "tokenAgeSec >= 0" }],
            "sellLegs": [{ "condition": "profitPercent >= 100", "cards": "all", "bypassDebounce": true }],
            "modules": { "cheatCheck": "v2", "actFrontGate": "v2", "buyPointCheck": "v2" }
        }
    })
}

fn w2_checked_state() -> Value {
    json!({ "strategy_library": [w2_checked_pack_row()] })
}

fn w2_checked_exec_state() -> Value {
    json!({
        "strategy_library": [w2_checked_pack_row()],
        "executors": [{
            "id": "ex-1",
            "name": "exec",
            "address": "0xabcdef0123456789abcdef0123456789abcdef01",
            "blockchain": "bsc",
            "reserve_native": 0.01
        }]
    })
}

fn req_raw(method: &str, target: &str, body: &str) -> Request {
    let mut r = Request::new(method, target);
    r.set_header("content-type", "application/json");
    r.declared_len = Some(body.len());
    r.body = body.as_bytes().to_vec();
    r
}

#[test]
fn w2_checked_to_primitive_create_route_500_and_zero_writes() {
    const MSG: &str = "Cannot convert object to primitive value";
    let sid = "11111111-1111-4111-8111-111111111111";
    // (id, body, state, expected_db_calls)
    let cases: Vec<(&str, Value, Value, usize)> = vec![
        (
            "platform-toString",
            json!({"platform": {"toString": 1}, "experiment_name": "n", "trading_mode": "virtual",
                   "strategy": {"strategyId": sid}}),
            w2_checked_state(),
            0,
        ),
        (
            "strategy-tradeAmount-toString",
            json!({"experiment_name": "n", "trading_mode": "virtual",
                   "strategy": {"strategyId": sid, "tradeAmount": {"toString": 1}}}),
            w2_checked_state(),
            0,
        ),
        (
            "initial_balance-toString",
            json!({"experiment_name": "n", "trading_mode": "virtual",
                   "initial_balance": {"toString": 1}, "strategy": {"strategyId": sid}}),
            w2_checked_state(),
            0,
        ),
        (
            "backtest-initial_balance-toString",
            json!({"experiment_name": "n", "trading_mode": "backtest",
                   "initial_balance": {"toString": 1},
                   "backtest": {"startTime": "2026-12-01T00:00:00Z", "endTime": "2026-12-02T00:00:00Z"},
                   "strategy": {"strategyId": sid}}),
            w2_checked_state(),
            0,
        ),
        (
            "trading_mode-toString-after-pack-select",
            json!({"experiment_name": "n", "trading_mode": {"toString": 1},
                   "strategy": {"strategyId": sid}}),
            w2_checked_state(),
            1,
        ),
        (
            "positionManagement-perCardBNB-toString",
            json!({"experiment_name": "n", "trading_mode": "virtual",
                   "strategy": {"strategyId": sid, "positionManagement": {"perCardBNB": {"toString": 1}}}}),
            w2_checked_state(),
            1,
        ),
        (
            "backtest-startTime-toString",
            json!({"experiment_name": "n", "trading_mode": "backtest",
                   "backtest": {"startTime": {"toString": 1}, "endTime": "2026-12-02T00:00:00Z"},
                   "strategy": {"strategyId": sid}}),
            w2_checked_state(),
            0,
        ),
        (
            "legacy-else-tradeAmount-toString",
            json!({"experiment_name": "n", "trading_mode": "foo",
                   "strategy": {"strategyId": sid, "tradeAmount": {"toString": 1}}}),
            w2_checked_state(),
            0,
        ),
        (
            "live-executorId-toString-after-select",
            json!({"experiment_name": "n", "trading_mode": "live",
                   "wallet": {"executorId": {"toString": 1}},
                   "strategy": {"strategyId": sid}}),
            w2_checked_exec_state(),
            1,
        ),
        (
            "live-reuseExperimentId-toString-after-select",
            json!({"experiment_name": "n", "trading_mode": "live",
                   "wallet": {"reuseExperimentId": {"toString": 1}},
                   "strategy": {"strategyId": sid}}),
            w2_checked_state(),
            1,
        ),
        (
            "live-reserveNative-toString-after-executor-select",
            json!({"experiment_name": "n", "trading_mode": "live",
                   "wallet": {"executorId": "ex-1"}, "reserveNative": {"toString": 1},
                   "strategy": {"strategyId": sid}}),
            w2_checked_exec_state(),
            1,
        ),
        (
            "live-maxPositionTokens-toString-after-executor-select",
            json!({"experiment_name": "n", "trading_mode": "live",
                   "wallet": {"executorId": "ex-1"}, "maxPositionTokens": {"toString": 1},
                   "strategy": {"strategyId": sid}}),
            w2_checked_exec_state(),
            1,
        ),
    ];
    for (id, body, state, want_calls) in cases {
        let b = build(state, json!({}), None, &[]);
        let r = b.app.handle(req("POST", "/api/experiments", Some(body)));
        assert_eq!(r.status, 500, "{id}");
        assert_eq!(body_json(&r)["error"], MSG, "{id}");
        let calls = b.db.calls();
        assert_eq!(calls.len(), want_calls, "{id}: calls={:?}", calls);
        assert!(
            !calls.iter().any(|c| c.table == "experiments" && (c.op == "upsert" || c.op == "insert")),
            "{id}: must not write experiments"
        );
    }
}

#[test]
fn w2_checked_to_primitive_edge_orders_and_controls() {
    let sid = "11111111-1111-4111-8111-111111111111";
    // platform {valueOf:1}: inherited toString -> "[object Object]" (400, not throw).
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "platform": {"valueOf": 1}, "experiment_name": "n", "trading_mode": "virtual",
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 400);
    assert_eq!(
        body_json(&r)["error"],
        "不支持的 platform: [object Object]（可选 fourmeme / flap / both）"
    );
    assert!(b.db.calls().is_empty());

    // executorId {valueOf:1}: query runs (1 select), then missing error template coerces.
    let b = build(w2_checked_exec_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "live",
        "wallet": {"executorId": {"valueOf": 1}},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "执行器不存在: [object Object]");
    assert_eq!(b.db.calls().len(), 1);

    // trading_mode {toString:1} with truthy description: no template coercion,
    // validation reports the error after the pack select.
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "experiment_description": "d",
        "trading_mode": {"toString": 1}, "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        "实验数据验证失败: tradingMode must be one of: virtual, live, backtest"
    );
    assert_eq!(b.db.calls().len(), 1);

    // trading_mode {toString:1} without name: charAt TypeError after pack select.
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_description": "d", "trading_mode": {"toString": 1},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "tradingMode.charAt is not a function");
    assert_eq!(b.db.calls().len(), 1);

    // Short-circuit controls: virtual/backtest initialBalance truthy skips
    // parseFloat(initial_balance) → 200.
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "virtual",
        "initial_balance": {"toString": 1}, "virtual": {"initialBalance": 5},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["config"]["virtual"]["initialBalance"], 5);

    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "backtest",
        "initial_balance": {"toString": 1},
        "backtest": {"initialBalance": 5, "startTime": "2026-12-01T00:00:00Z", "endTime": "2026-12-02T00:00:00Z"},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["config"]["backtest"]["initialBalance"], 5);

    // live mode does not parse tradeAmount (raw object kept in config).
    let b = build(w2_checked_exec_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "live",
        "wallet": {"executorId": "ex-1"},
        "strategy": {"strategyId": sid, "tradeAmount": {"toString": 1}}
    }))));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r)["data"]["config"]["tradeAmount"], json!({"toString": 1}));

    // wallet.address object: `.toLowerCase` TypeError after executor select.
    let b = build(w2_checked_exec_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "live",
        "wallet": {"executorId": "ex-1", "address": {"toString": 1}},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], "wallet.address.toLowerCase is not a function");
    assert_eq!(b.db.calls().len(), 1);

    // backtest.startTime {valueOf:1}: inherited toString -> invalid date → 400.
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "backtest",
        "backtest": {"startTime": {"valueOf": 1}, "endTime": "2026-12-02T00:00:00Z"},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 400);
    assert_eq!(
        body_json(&r)["error"],
        "回测实验缺少数据时间范围（backtest.startTime / backtest.endTime 二者必填）"
    );
    assert!(b.db.calls().is_empty());
}

#[test]
fn w2_checked_case_collection_id_and_update_routes() {
    let sid = "11111111-1111-4111-8111-111111111111";
    // caseCollectionId {toString:1}: getDetail's error template `${id}` throws
    // after sweep + select → 400 "Case 集合不可用: Cannot convert..."; no experiment write.
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "backtest",
        "backtest": {"caseCollectionId": {"toString": 1}},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 400);
    assert_eq!(
        body_json(&r)["error"],
        "Case 集合不可用: Cannot convert object to primitive value"
    );
    let calls = b.db.calls();
    assert!(calls.iter().any(|c| c.table == "case_collections" && c.op == "select"));
    assert!(
        !calls.iter().any(|c| c.table == "experiments" && (c.op == "upsert" || c.op == "insert")),
        "must not write experiments"
    );

    // caseCollectionId {valueOf:1}: template succeeds "[object Object]" → 404 wrapped 400.
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req("POST", "/api/experiments", Some(json!({
        "experiment_name": "n", "trading_mode": "backtest",
        "backtest": {"caseCollectionId": {"valueOf": 1}},
        "strategy": {"strategyId": sid}
    }))));
    assert_eq!(r.status, 400);
    assert_eq!(
        body_json(&r)["error"],
        "Case 集合不可用: 集合不存在: [object Object]"
    );

    // caseCollectionId 1e400 raw: wire filter null, error template "Infinity".
    let raw = format!(
        "{{\"experiment_name\":\"n\",\"trading_mode\":\"backtest\",\"backtest\":{{\"caseCollectionId\":1e400}},\"strategy\":{{\"strategyId\":\"{}\"}}}}",
        sid
    );
    let b = build(w2_checked_state(), json!({}), None, &[]);
    let r = b.app.handle(req_raw("POST", "/api/experiments", &raw));
    assert_eq!(r.status, 400);
    assert_eq!(
        body_json(&r)["error"],
        "Case 集合不可用: 集合不存在: Infinity"
    );

    // PUT /api/experiment/:id: body objects pass through to the update body
    // without ToPrimitive coercion (JS updateConfig raw carry).
    let base_exp = json!({
        "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "experiment_name": "exp-a",
        "experiment_description": "desc-a", "status": "stopped",
        "config": {"name": "exp-a"}, "stats": null, "trading_mode": "virtual",
        "strategy_type": "fourmeme_earlyreturn", "blockchain": "bsc", "kline_type": "1m",
        "started_at": "2026-12-25T00:00:00.000Z", "stopped_at": "2026-12-25T00:05:00.000Z",
        "created_at": "2026-12-25T00:00:00.000Z", "updated_at": "2026-12-25T00:00:00.000Z"
    });
    let b = build(json!({"experiments": [base_exp.clone()]}), json!({}), None, &[]);
    let r = b.app.handle(req(
        "PUT",
        "/api/experiment/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        Some(json!({"experiment_name": {"toString": 1}, "experiment_description": {"$jsNonFiniteNumber": "Infinity"}})),
    ));
    assert_eq!(r.status, 200);
    let calls = b.db.calls();
    let upd = calls.iter().find(|c| c.op == "update").expect("update");
    assert_eq!(
        upd.body.as_ref().expect("body")["experiment_name"],
        json!({"toString": 1})
    );
    assert_eq!(
        upd.body.as_ref().expect("body")["experiment_description"],
        json!({"$jsNonFiniteNumber": "Infinity"})
    );

    // PUT /name: non-string rejected before any coercion (400, zero DB).
    let b = build(json!({"experiments": [base_exp.clone()]}), json!({}), None, &[]);
    let r = b.app.handle(req(
        "PUT",
        "/api/experiment/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/name",
        Some(json!({"experimentName": {"toString": 1}})),
    ));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], "无效的实验名字");
    assert!(b.db.calls().is_empty());

    // PUT /status: object status carried raw into update body (no coercion).
    let b = build(json!({"experiments": [base_exp]}), json!({}), None, &[]);
    let r = b.app.handle(req(
        "PUT",
        "/api/experiment/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/status",
        Some(json!({"status": {"toString": 1}})),
    ));
    assert_eq!(r.status, 200);
    assert_eq!(body_json(&r), json!({"success": true}));
    let calls = b.db.calls();
    let upd = calls.iter().find(|c| c.op == "update").expect("update");
    assert_eq!(upd.body.as_ref().expect("body")["status"], json!({"toString": 1}));
}
