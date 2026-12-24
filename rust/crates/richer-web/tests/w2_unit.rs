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
use richer_web::db_http::build_request;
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
    assert_eq!(out["trade_status"], json!("failed"));
    assert_eq!(out["status"], json!("failed"));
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
    let sig = signal_to_json(&sig_row, &ids, FIXED_MS as f64);
    assert_eq!(sig["action"], json!("buy"));
    assert_eq!(sig["chain"], json!("bsc"));
    assert_eq!(sig["executed"], json!(false));
    assert_eq!(sig["execution_reason"], json!(null));
    assert_eq!(sig["execution_status"], json!("failed"));
    assert_eq!(sig["executed_at"], json!("t"));
    assert!(sig.get("token_symbol").is_none());
    assert!(sig.get("reason").is_none());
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
    };
    let req = build_request(&cfg, &call);
    assert_eq!(req.method, "GET");
    assert!(req.url.starts_with("https://example.supabase.co/rest/v1/experiments?"));
    assert!(req.url.contains("select=*"));
    assert!(req.url.contains("status=eq.stopped"));
    assert!(req.url.contains("id=gt.0"));
    assert!(req.url.contains("id=in.%28a%2Cb%29") || req.url.contains("id=in.(a,b)"));
    assert!(req.url.contains("order=created_at.desc"));
    assert!(req.url.contains("order=id.asc"));
    assert!(req.url.contains("offset=0"));
    assert!(req.url.contains("limit=50"));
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

    let upd = Query::update("experiments", json!({"config": null})).eq_str("id", "e");
    let req = build_request(&cfg, &upd.call);
    assert_eq!(req.method, "PATCH");
    assert!(req.body.unwrap_or_default().contains("\"config\":null"));
    let del = Query::delete("experiments").eq_str("id", "e");
    let req = build_request(&cfg, &del.call);
    assert_eq!(req.method, "DELETE");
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
