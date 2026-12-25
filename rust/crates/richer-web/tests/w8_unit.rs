//! W8 unit tests: wallet-analysis pure/service behavior + AVE client contract
//! + route validation / parallel wallet-query semantics (zero network / DB).

use std::sync::Arc;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::http::Request;
use richer_web::logger::MemoryLogger;
use richer_web::services::ave_client::base::build_curl_config;
use richer_web::services::ave_client::{
    combine_urls, serialize_params, AveClient, AveHttpRequest, FakeAveHttp,
};
use richer_web::services::wallet_analysis::{
    calculate_label, merged_algorithm_config, ManualSpawner, NoopSleeper, TaskSpawner,
    WalletAnalysisService,
};
use richer_web::time_fmt::WebClock;
use richer_strategy::strategy::value::JsVal;

const NOW_MS: i64 = 1_798_156_800_000;
const TOKEN: &str = "0x00000000000000000000000000000000000000aa";
const WALLET_A: &str = "0x1111111111111111111111111111111111111111";
const WALLET_B: &str = "0x2222222222222222222222222222222222222222";

fn jv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

fn env_with_ave(key: Option<&str>) -> WebEnv {
    let mut pairs: Vec<(String, Option<String>)> = vec![
        (
            "SUPABASE_URL".to_string(),
            Some("http://127.0.0.1:9".to_string()),
        ),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ];
    if let Some(k) = key {
        pairs.push(("AVE_API_KEY".to_string(), Some(k.to_string())));
    } else {
        pairs.push(("AVE_API_KEY".to_string(), None));
    }
    WebEnv::from_pairs(pairs)
}

fn build_state(
    state: Value,
    errors: Value,
    stubs: Vec<Value>,
    env: WebEnv,
    spawner: Arc<dyn TaskSpawner>,
) -> (WebAppState, Arc<FakeDb>, Arc<FakeAveHttp>) {
    let db = Arc::new(FakeDb::from_fixture(Some(&state), Some(&errors)).expect("fake db"));
    let fake_http = Arc::new(FakeAveHttp::new(stubs).expect("fake http"));
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let roots = WebRoots::default_repo_root();
    let default_config = env
        .load_default_config(&roots.repo_root)
        .unwrap_or(Value::Null);
    let st = WebAppState::new(
        clock,
        env,
        db.clone(),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        roots,
    )
    .with_default_config(default_config)
    .with_ave_http(fake_http.clone())
    .with_sleeper(Arc::new(NoopSleeper))
    .with_task_spawner(spawner);
    (st, db, fake_http)
}

fn post_json(target: &str, body: &Value) -> Request {
    let mut r = Request::new("POST", target);
    let bytes = serde_json::to_vec(body).expect("json");
    r.set_header("content-type", "application/json");
    r.declared_len = Some(bytes.len());
    r.body = bytes;
    r
}

fn get(target: &str) -> Request {
    Request::new("GET", target)
}

fn body_json(resp: &richer_web::Response) -> Value {
    serde_json::from_slice(&resp.body).expect("json body")
}

fn resp(kind: &str, status: u16, body: Value) -> Value {
    match kind {
        "response" => json!({
            "kind": "response",
            "status": status,
            "body_text": serde_json::to_string(&body).unwrap(),
        }),
        "transport" => json!({
            "kind": "transport_error",
            "code": body.get("code").cloned().unwrap_or(Value::Null),
            "message": body.get("message").cloned().unwrap_or(Value::Null),
        }),
        "timeout" => json!({"kind": "timeout"}),
        "config" => json!({
            "kind": "config_error",
            "message": body.get("message").cloned().unwrap_or(Value::Null),
        }),
        other => panic!("unknown stub kind {other}"),
    }
}

fn matched(path: &str, stub: Value) -> Value {
    let mut obj = stub.as_object().cloned().unwrap_or_default();
    obj.insert("match".to_string(), json!({"path": path}));
    Value::Object(obj)
}

#[test]
fn wallet_analysis_labels_rules() {
    let cfg = merged_algorithm_config(None);
    let cases: Vec<(Value, &str, Value, &str)> = vec![
        (json!({}), "good_holder", json!(0), "无参与记录"),
        (json!({"no_user": 5}), "good_holder", json!(1), "无流水盘参与"),
        (
            json!({"fake_pump": 4, "no_user": 1}),
            "pump_group",
            json!(0.8),
            "纯流水盘占比80.0%",
        ),
        (
            json!({"fake_pump": 3, "no_user": 1}),
            "pump_group",
            json!(0.6),
            "混合型重度流水盘 (3次, 75.0%)",
        ),
        (
            json!({"fake_pump": 2, "no_user": 3}),
            "good_holder",
            json!(0.5),
            "混合型轻度流水盘 (2次, 40.0%)",
        ),
        (
            json!({"fake_pump": 1, "no_user": 9}),
            "good_holder",
            json!(0.9),
            "单次试探性参与",
        ),
    ];
    for (cats, label, conf, reason) in cases {
        let out = calculate_label(&jv(cats.clone()), &cfg).expect("label");
        assert_eq!(out["label"], json!(label), "cats={cats}");
        let got_conf = out["confidence"].as_f64().unwrap_or(f64::NAN);
        let want_conf = conf.as_f64().unwrap_or(f64::NAN);
        assert!(
            (got_conf - want_conf).abs() < 1e-12,
            "cats={cats} confidence {got_conf} != {want_conf}"
        );
        assert_eq!(out["reason"], json!(reason), "cats={cats}");
    }
    // String counts reproduce JS `+` concatenation quirk.
    let stringy = calculate_label(&jv(json!({"fake_pump": "2", "no_user": "3"})), &cfg).unwrap();
    assert_eq!(
        stringy["reason"],
        json!("混合型轻度流水盘 (2次, 0.0%)")
    );
    // Overrides: pure threshold, min count, singleAttemptThreshold strictness.
    let cfg_pure = merged_algorithm_config(Some(&jv(json!({"pureFakePumpThreshold": 0.5}))));
    let pure = calculate_label(&jv(json!({"fake_pump": 1, "no_user": 1})), &cfg_pure).unwrap();
    assert_eq!(pure["label"], json!("pump_group"));
    assert_eq!(pure["reason"], json!("纯流水盘占比50.0%"));
    // W8-N1: falsy overrides are present keys and must override defaults
    // (JS spread semantics; threshold comparisons use JS abstract relational).
    for falsy in [json!(0), json!(null), json!(false), json!("")] {
        let cfg = merged_algorithm_config(Some(&jv(json!({"pureFakePumpThreshold": falsy}))));
        let out = calculate_label(&jv(json!({"fake_pump": 1, "no_user": 1})), &cfg).unwrap();
        assert_eq!(out["label"], json!("pump_group"), "pure falsy {falsy}");
        assert_eq!(out["reason"], json!("纯流水盘占比50.0%"), "pure falsy {falsy}");
    }
    for falsy in [json!(0), json!(null)] {
        let cfg = merged_algorithm_config(Some(&jv(json!({"minFakePumpCount": falsy}))));
        let out = calculate_label(&jv(json!({"fake_pump": 1, "no_user": 1})), &cfg).unwrap();
        assert_eq!(out["label"], json!("pump_group"), "min falsy {falsy}");
        assert_eq!(
            out["reason"],
            json!("混合型重度流水盘 (1次, 50.0%)"),
            "min falsy {falsy}"
        );
    }
    for falsy in [json!(0), json!(null), json!(false), json!("")] {
        let cfg = merged_algorithm_config(Some(&jv(json!({
            "minFakePumpCount": 1,
            "mixedFakePumpThreshold": falsy
        }))));
        let out = calculate_label(&jv(json!({"fake_pump": 2, "no_user": 4})), &cfg).unwrap();
        assert_eq!(out["label"], json!("pump_group"), "mixed falsy {falsy}");
        assert_eq!(
            out["reason"],
            json!("混合型重度流水盘 (2次, 33.3%)"),
            "mixed falsy {falsy}"
        );
    }
    let cfg_min = merged_algorithm_config(Some(&jv(json!({"minFakePumpCount": 2, "mixedFakePumpThreshold": 0.3}))));
    let heavy = calculate_label(&jv(json!({"fake_pump": 2, "no_user": 3})), &cfg_min).unwrap();
    assert_eq!(heavy["label"], json!("pump_group"));
    assert!((heavy["confidence"].as_f64().unwrap() - 0.32).abs() < 1e-12);
    let cfg_single = merged_algorithm_config(Some(&jv(json!({"minFakePumpCount": 4, "singleAttemptThreshold": 2}))));
    let single = calculate_label(&jv(json!({"fake_pump": 2, "no_user": 3})), &cfg_single).unwrap();
    assert_eq!(single["reason"], json!("单次试探性参与"));
    // Null / missing categories → V8-style TypeError message.
    assert_eq!(
        calculate_label(&JsVal::Null, &cfg).unwrap_err(),
        "Cannot read properties of null (reading 'fake_pump')"
    );
    assert_eq!(
        calculate_label(&JsVal::Undefined, &cfg).unwrap_err(),
        "Cannot read properties of undefined (reading 'fake_pump')"
    );
}

#[test]
fn wallet_analysis_task_lifecycle_manual_spawner() {
    let spawner = Arc::new(ManualSpawner::new());
    let detail = resp(
        "response",
        200,
        json!({"data": {"token": {"launch_at": "1700000000", "main_pair": ""}, "pairs": []}}),
    );
    let swap = resp(
        "response",
        200,
        json!({"data": {"txs": [{"sender_address": "0xW1"}, {"sender_address": "0xW2"}]}}),
    );
    let state = json!({
        "experiments": [{"id": "exp-1", "experiment_name": "E", "created_at": "2026-12-20T00:00:00Z", "blockchain": "bsc", "status": "completed"}],
        "experiment_tokens": [{
            "experiment_id": "exp-1", "token_address": TOKEN, "token_symbol": "AAA",
            "blockchain": "bsc", "platform": "fourmeme",
            "human_judges": {"category": "fake_pump"}
        }]
    });
    let stubs = vec![
        matched("/v2/tokens/0x00000000000000000000000000000000000000aa-bsc", detail),
        matched("/v2/txs/swap/0x00000000000000000000000000000000000000aa_fo-bsc", swap),
    ];
    let (st, db, fake_http) = build_state(
        state,
        json!({}),
        stubs,
        env_with_ave(Some("k")),
        spawner.clone(),
    );
    let svc = WalletAnalysisService::from_state(&st);
    assert_eq!(svc.get_task_status("nope")["status"], json!("not_found"));

    svc.start_generate_profiles("task-1".to_string(), None);
    // JS async prefix: task registered with progress 2 before background runs.
    let running = svc.get_task_status("task-1");
    assert_eq!(running["status"], json!("running"));
    assert_eq!(running["progress"], json!(2));
    assert_eq!(running["message"], json!("清空旧数据..."));
    assert_eq!(spawner.pending(), 1);
    assert_eq!(db.calls_json().len(), 0, "background deferred to spawner");
    assert_eq!(fake_http.calls_json().len(), 0);

    spawner.run_all();
    assert_eq!(spawner.pending(), 0);
    let done = svc.get_task_status("task-1");
    assert_eq!(done["status"], json!("completed"));
    assert_eq!(done["progress"], json!(100));
    assert_eq!(done["message"], json!("完成！"));
    assert_eq!(done["stats"]["totalWallets"], json!(2));
    assert_eq!(done["stats"]["byDominantCategory"], json!({}));
    assert_eq!(done["stats"]["byLabel"], json!({}));
    assert_eq!(fake_http.calls_json().len(), 2);
    let calls = db.calls_json();
    assert_eq!(calls[0]["table"], json!("wallet_profiles"));
    assert_eq!(calls[0]["op"], json!("delete"));
    let upsert = calls
        .iter()
        .find(|c| c["op"] == json!("upsert"))
        .expect("upsert call");
    let rows = upsert["body"].as_array().expect("rows");
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["wallet_address"], json!("0xw1"));
    assert_eq!(rows[0]["blockchain"], json!("bsc"));
    assert_eq!(rows[0]["categories"], json!({"fake_pump": 1}));
    assert_eq!(rows[0]["dominant_category"], json!("fake_pump"));
    assert!(rows[0].get("tokens").is_none());

    // Empty annotated tokens → failed task + rethrown error.
    let (st2, _, _) = build_state(
        json!({"experiments": []}),
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc2 = WalletAnalysisService::from_state(&st2);
    let err = svc2
        .generate_profiles("task-fail", None)
        .expect_err("empty tokens error");
    assert_eq!(err, "没有找到已标注的代币");
    let failed = svc2.get_task_status("task-fail");
    assert_eq!(failed, json!({"status": "failed", "error": "没有找到已标注的代币"}));
}

#[test]
fn wallet_analysis_sync_modes_direct() {
    let profiles = json!([
        {"wallet_address": WALLET_A, "blockchain": "bsc", "label": "pump_group", "label_reason": "r"},
        {"wallet_address": WALLET_B, "blockchain": "bsc", "label": "good_holder", "label_reason": "r"}
    ]);
    let wallets = json!([{"id": "w1", "address": WALLET_A, "chain": "bsc", "name": "n", "category": "old"}]);
    let (st, db, _) = build_state(
        json!({"wallet_profiles": profiles, "wallets": wallets}),
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc = WalletAnalysisService::from_state(&st);
    let out = svc.sync_to_wallets(&jv(json!("insert"))).unwrap();
    assert_eq!(out, json!({"updated": 0, "inserted": 1, "skipped": 1}));
    let snap = db.state_snapshot();
    let wallet_rows = snap.get("wallets").cloned().unwrap_or_default();
    assert_eq!(wallet_rows.len(), 2);
    assert_eq!(wallet_rows[1]["address"], json!(WALLET_B));
    assert_eq!(wallet_rows[1]["name"], json!("good_holder钱包"));
    // Insert error excludes from inserted count.
    let (st2, _, _) = build_state(
        json!({"wallet_profiles": [profiles[1].clone()], "wallets": []}),
        json!({"wallets.insert": {"message": "ins boom"}}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc2 = WalletAnalysisService::from_state(&st2);
    assert_eq!(
        svc2.sync_to_wallets(&jv(json!("insert"))).unwrap(),
        json!({"updated": 0, "inserted": 0, "skipped": 0})
    );
    // Update mode ignores row-match count (0 rows without error still counts).
    let (st3, _, _) = build_state(
        json!({"wallet_profiles": profiles, "wallets": []}),
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc3 = WalletAnalysisService::from_state(&st3);
    assert_eq!(
        svc3.sync_to_wallets(&jv(json!("update"))).unwrap(),
        json!({"updated": 2, "inserted": 0, "skipped": 0})
    );
    // Unknown mode falls through to upsert; errors are ignored and still counted.
    let (st4, _, _) = build_state(
        json!({"wallet_profiles": [profiles[0].clone()], "wallets": wallets}),
        json!({"wallets.update": {"message": "upd boom"}}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc4 = WalletAnalysisService::from_state(&st4);
    assert_eq!(
        svc4.sync_to_wallets(&jv(json!("whatever"))).unwrap(),
        json!({"updated": 1, "inserted": 0, "skipped": 0})
    );
    // First query error propagates.
    let (st5, _, _) = build_state(
        json!({}),
        json!({"wallet_profiles.select": {"message": "sync sel boom"}}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc5 = WalletAnalysisService::from_state(&st5);
    assert_eq!(
        svc5.sync_to_wallets(&jv(json!("upsert"))).unwrap_err(),
        "sync sel boom"
    );
}

#[test]
fn ave_routes_validation_matrix() {
    let (st, _db, fake_http) = build_state(
        json!({}),
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let app = WebApp::new(st);
    let checks: Vec<(&str, Value, u16, &str)> = vec![
        ("/api/ave-tx/swap", json!({}), 500, "pairId必须是非空字符串"),
        ("/api/ave-tx/liquidity", json!({}), 500, "pairId必须是非空字符串"),
        ("/api/ave-tx/address", json!({}), 500, "walletAddress必须是非空字符串"),
        ("/api/ave-token/search", json!({}), 400, "搜索关键词不能为空"),
        ("/api/ave-token/detail", json!({}), 400, "tokenId不能为空"),
        ("/api/ave-token/prices", json!({}), 400, "tokenIds必须是非空数组"),
        ("/api/ave-token/top-holders", json!({}), 400, "tokenId不能为空"),
        ("/api/ave-token/contract-risk", json!({}), 400, "tokenId不能为空"),
        ("/api/ave-kline/data", json!({}), 400, "tokenId不能为空"),
        ("/api/ave-kline/latest-price", json!({}), 400, "tokenId不能为空"),
        ("/api/ave-wallet/pnl", json!({}), 400, "walletAddress不能为空"),
        ("/api/ave-wallet/pnl", json!({"walletAddress": "w"}), 400, "chain不能为空"),
        ("/api/ave-wallet/pnl", json!({"walletAddress": "w", "chain": "bsc"}), 400, "tokenAddress不能为空"),
        ("/api/ave-wallet/info", json!({}), 400, "walletAddress不能为空"),
        ("/api/ave-wallet/info", json!({"walletAddress": "w"}), 400, "chain不能为空"),
        ("/api/ave-wallet/tokens", json!({}), 400, "walletAddress不能为空"),
        ("/api/ave-wallet/tokens", json!({"walletAddress": "w"}), 400, "chain不能为空"),
        ("/api/ave-wallet/smart-wallets", json!({}), 400, "chain不能为空"),
        ("/api/wallet/query", json!({}), 400, "钱包地址不能为空"),
        ("/api/wallet/query", json!({"walletAddress": "w"}), 400, "区块链不能为空"),
    ];
    for (path, body, status, msg) in checks {
        let r = app.handle(post_json(path, &body));
        assert_eq!(r.status, status, "{path} body={body}");
        assert_eq!(body_json(&r)["error"], json!(msg), "{path} body={body}");
    }
    // No body POST → V8 default-pattern / destructure errors.
    let r = app.handle(Request::new("POST", "/api/ave-token/detail"));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        json!("Cannot destructure property 'apiKey' of 'req.body' as it is undefined.")
    );
    let r = app.handle(Request::new("POST", "/api/wallet-analysis/sync-to-wallets"));
    assert_eq!(r.status, 500);
    assert_eq!(
        body_json(&r)["error"],
        json!("Cannot read properties of undefined (reading 'mode')")
    );
    // GET /api/platform/tokens requires tag then env key.
    let r = app.handle(get("/api/platform/tokens"));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], json!("tag 参数是必需的"));
    let r = app.handle(get("/api/platform/tokens?tag=x"));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], json!("AVE_API_KEY 未配置"));
    assert_eq!(fake_http.calls_json().len(), 0, "validation/ missing-key never sends");
    // Array body passes destructuring and hits client validation.
    let r = app.handle(post_json("/api/ave-token/detail", &json!([])));
    assert_eq!(r.status, 400);
    assert_eq!(body_json(&r)["error"], json!("tokenId不能为空"));
    // Method mismatch / unknown W8 paths fall through to 404.
    let r = app.handle(get("/api/ave-token/detail"));
    assert_eq!(r.status, 404);
    let r = app.handle(post_json("/api/wallet-analysis/profiles", &json!({})));
    assert_eq!(r.status, 404);
    let r = app.handle(get("/api/wallet-analysis/nope"));
    assert_eq!(r.status, 404);
    assert_eq!(
        body_json(&r),
        json!({"success": false, "error": "Not found"})
    );
}

#[test]
fn wallet_query_raw_shape_parallel_and_errors() {
    let info_body = json!({"data": {"total_balance": "10", "main_token_symbol": "BNB", "wallet_age": "3"}});
    let tokens_body = json!({"data": [{"token": "0xaa", "symbol": "AAA", "balance_usd": "5"}]});
    let stubs = vec![
        matched("/v2/address/walletinfo", resp("response", 200, info_body)),
        matched(
            "/v2/address/walletinfo/tokens",
            resp("response", 200, tokens_body),
        ),
    ];
    let (st, _, fake_http) = build_state(
        json!({}),
        json!({}),
        stubs,
        env_with_ave(Some("env-key")),
        Arc::new(ManualSpawner::new()),
    );
    let app = WebApp::new(st);
    let r = app.handle(post_json(
        "/api/wallet/query",
        &json!({"walletAddress": "0xW", "chain": "bsc"}),
    ));
    assert_eq!(r.status, 200);
    let json = body_json(&r);
    assert_eq!(json["success"], json!(true));
    assert_eq!(json["data"]["walletInfo"]["total_balance"], json!(10));
    assert_eq!(json["data"]["walletInfo"]["wallet_address"], json!("0xW"));
    assert_eq!(json["data"]["tokens"][0]["symbol"], json!("AAA"));
    assert_eq!(json["data"]["raw"]["walletInfo"], json["data"]["walletInfo"]);
    assert_eq!(json["data"]["raw"]["tokens"], json["data"]["tokens"]);
    let calls = fake_http.calls_json();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["path"], json!("/v2/address/walletinfo"));
    assert_eq!(calls[1]["path"], json!("/v2/address/walletinfo/tokens"));
    assert_eq!(
        calls[0]["query_string"],
        json!("wallet_address=0xW&chain=bsc")
    );
    assert_eq!(
        calls[1]["query_string"],
        json!(
            "wallet_address=0xW&chain=bsc&sort=balance_usd&sort_dir=desc&hide_sold=false&hide_small=false&pageSize=100&pageNO=1"
        )
    );
    assert_eq!(calls[0]["timeout_ms"], json!(30000));
    assert_eq!(calls[0]["headers_subset"]["x-api-key"], json!("env-key"));

    // Info error: both requests are still issued (Promise.all semantics).
    let stubs2 = vec![
        matched(
            "/v2/address/walletinfo",
            resp("response", 500, json!({"message": "info boom"})),
        ),
        matched(
            "/v2/address/walletinfo/tokens",
            resp("response", 200, json!({"data": []})),
        ),
    ];
    let (st2, _, fake2) = build_state(
        json!({}),
        json!({}),
        stubs2,
        env_with_ave(Some("k")),
        Arc::new(ManualSpawner::new()),
    );
    let app2 = WebApp::new(st2);
    let r2 = app2.handle(post_json(
        "/api/wallet/query",
        &json!({"walletAddress": "0xW", "chain": "bsc"}),
    ));
    assert_eq!(r2.status, 500);
    assert_eq!(
        body_json(&r2)["error"],
        json!("API请求失败: 500 - info boom")
    );
    assert_eq!(fake2.calls_json().len(), 2);

    // Tokens error returns tokens error.
    let stubs3 = vec![
        matched(
            "/v2/address/walletinfo",
            resp("response", 200, json!({"data": {}})),
        ),
        matched(
            "/v2/address/walletinfo/tokens",
            resp("response", 500, json!({"message": "tokens boom"})),
        ),
    ];
    let (st3, _, _) = build_state(
        json!({}),
        json!({}),
        stubs3,
        env_with_ave(Some("k")),
        Arc::new(ManualSpawner::new()),
    );
    let r3 = WebApp::new(st3).handle(post_json(
        "/api/wallet/query",
        &json!({"walletAddress": "0xW", "chain": "bsc"}),
    ));
    assert_eq!(r3.status, 500);
    assert_eq!(
        body_json(&r3)["error"],
        json!("API请求失败: 500 - tokens boom")
    );

    // Timeout on info; both requests issued and timeout wording matches.
    let stubs4 = vec![
        matched("/v2/address/walletinfo", resp("timeout", 0, json!({}))),
        matched(
            "/v2/address/walletinfo/tokens",
            resp("response", 200, json!({"data": []})),
        ),
    ];
    let (st4, _, fake4) = build_state(
        json!({}),
        json!({}),
        stubs4,
        env_with_ave(Some("k")),
        Arc::new(ManualSpawner::new()),
    );
    let r4 = WebApp::new(st4).handle(post_json(
        "/api/wallet/query",
        &json!({"walletAddress": "0xW", "chain": "bsc"}),
    ));
    assert_eq!(r4.status, 500);
    assert_eq!(
        body_json(&r4)["error"],
        json!("网络请求失败: ECONNABORTED - timeout of 30000ms exceeded")
    );
    assert_eq!(fake4.calls_json().len(), 2);

    // Missing env key still sends (no X-API-KEY / Accept headers), upstream 401.
    let stubs5 = vec![
        matched(
            "/v2/address/walletinfo",
            resp("response", 401, json!({"message": "Unauthorized"})),
        ),
        matched(
            "/v2/address/walletinfo/tokens",
            resp("response", 200, json!({"data": []})),
        ),
    ];
    let (st5, _, fake5) = build_state(
        json!({}),
        json!({}),
        stubs5,
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let r5 = WebApp::new(st5).handle(post_json(
        "/api/wallet/query",
        &json!({"walletAddress": "0xW", "chain": "bsc"}),
    ));
    assert_eq!(r5.status, 500);
    assert_eq!(
        body_json(&r5)["error"],
        json!("API请求失败: 401 - Unauthorized")
    );
    let calls5 = fake5.calls_json();
    assert_eq!(calls5.len(), 2);
    assert_eq!(calls5[0]["headers_subset"], json!({}));
}

#[test]
fn ave_client_http_contract_unit() {
    // Query serialization & URL combining.
    assert_eq!(
        serialize_params(&[
            ("tag".to_string(), JsVal::str("a b:c,d[e]f$g&h=i~j*k!l(m)n'o")),
            ("n".to_string(), JsVal::Null),
            ("arr".to_string(), JsVal::array(vec![JsVal::Number(1.0), JsVal::Number(2.0)])),
            (
                "obj".to_string(),
                JsVal::object_from(vec![("x".to_string(), JsVal::Number(1.0))]),
            ),
            ("f".to_string(), JsVal::Bool(false)),
            ("z".to_string(), JsVal::Number(0.0)),
            ("e".to_string(), JsVal::str("")),
        ]),
        "tag=a+b:c,d%5Be%5Df$g%26h%3Di~j*k!l(m)n'o&arr%5B%5D=1&arr%5B%5D=2&obj%5Bx%5D=1&f=false&z=0&e="
    );
    assert_eq!(
        combine_urls("https://prod.ave-api.com/", "/v2/x"),
        "https://prod.ave-api.com/v2/x"
    );
    assert_eq!(
        combine_urls("https://prod.ave-api.com/api/", "/v2/x"),
        "https://prod.ave-api.com/api/v2/x"
    );

    // Base error matrix through a tiny raw request.
    let fake = Arc::new(
        FakeAveHttp::new(vec![resp("response", 400, json!({"message": "bad"}))]).unwrap(),
    );
    let client = AveClient::new(fake.clone(), "https://prod.ave-api.com", 30000, Some("k".to_string()));
    let err = client
        .get_contract_risk(&jv(json!("x-bsc")))
        .expect_err("400");
    assert_eq!(err.name, "AveAPIError");
    assert_eq!(err.message, "API请求失败: 400 - bad");
    assert_eq!(err.code, Some(400));
    assert!(err.has_code);
    let calls = fake.calls_json();
    let req_json = &calls[0];
    assert_eq!(req_json["method"], json!("GET"));
    assert_eq!(req_json["url"], json!("https://prod.ave-api.com/v2/contracts/x-bsc"));
    assert_eq!(
        req_json["headers_subset"],
        json!({"accept": "*/*", "x-api-key": "k"})
    );

    // Transport / timeout / config / body error.
    for (stub, expected, code, has_code) in [
        (
            resp(
                "transport",
                0,
                json!({"code": "ECONNREFUSED", "message": "connect refused"}),
            ),
            "网络请求失败: ECONNREFUSED - connect refused",
            None,
            true,
        ),
        (
            resp("transport", 0, json!({"message": "socket hang up"})),
            "网络请求失败，请检查网络连接: socket hang up",
            None,
            true,
        ),
        (
            resp("timeout", 0, json!({})),
            "网络请求失败: ECONNABORTED - timeout of 30000ms exceeded",
            None,
            true,
        ),
        (resp("config", 0, json!({"message": "bad config"})), "请求配置错误: bad config", None, true),
        (resp("response", 200, json!({"error": "quota"})), "AVE API 错误: quota", Some(400), true),
        (resp("response", 200, json!({"error": ["a", "b"]})), "AVE API 错误: a,b", Some(400), true),
    ] {
        let fake = Arc::new(FakeAveHttp::new(vec![stub]).unwrap());
        let client = AveClient::new(fake, "https://prod.ave-api.com", 30000, Some("k".to_string()));
        let err = client.get_contract_risk(&jv(json!("x-bsc"))).unwrap_err();
        assert_eq!(err.message, expected);
        assert_eq!(err.code, code);
        assert_eq!(err.has_code, has_code);
    }

    // No api key → no X-API-KEY / Accept headers; POST has Content-Type.
    let fake = Arc::new(FakeAveHttp::new(vec![resp("response", 200, json!({"data": {}}))]).unwrap());
    let client = AveClient::new(fake.clone(), "https://prod.ave-api.com", 5000, None);
    let _ = client
        .get_token_prices(&jv(json!(["a-b"])), Some(&jv(json!(1000))), Some(&jv(json!(0))))
        .unwrap();
    let calls = fake.calls_json();
    let req_json = &calls[0];
    assert_eq!(
        req_json["headers_subset"],
        json!({"content-type": "application/json"})
    );
    assert_eq!(
        req_json["body_text"],
        json!("{\"token_ids\":[\"a-b\"],\"tvl_min\":1000,\"tx_24h_volume_min\":0}")
    );
    assert_eq!(req_json["timeout_ms"], json!(5000));

    // Validation errors never send.
    let fake = Arc::new(FakeAveHttp::new(vec![]).unwrap());
    let client = AveClient::new(fake.clone(), "https://prod.ave-api.com", 30000, None);
    assert_eq!(
        client
            .get_swap_transactions(&jv(json!("")), None, None, None, None)
            .unwrap_err()
            .message,
        "pairId必须是非空字符串"
    );
    assert_eq!(
        client
            .get_kline_data_by_token(&jv(json!("x")), Some(&jv(json!("5"))), None)
            .unwrap_err()
            .message,
        "interval必须是以下值之一: 1, 5, 15, 30, 60"
    );
    assert_eq!(fake.calls_json().len(), 0);

    // curl config builder quotes URL/headers (secrets stay in config file).
    let req = AveHttpRequest {
        method: "POST".to_string(),
        base_url: "https://prod.ave-api.com".to_string(),
        path: "/v2/x".to_string(),
        url: "https://prod.ave-api.com/v2/x".to_string(),
        query_string: String::new(),
        query_pairs: vec![],
        headers_subset: std::collections::BTreeMap::from([
            ("accept".to_string(), "*/*".to_string()),
            ("x-api-key".to_string(), "secret".to_string()),
        ]),
        body_text: None,
        timeout_ms: 30000,
    };
    let cfg = build_curl_config(&req);
    assert!(cfg.contains("url = \"https://prod.ave-api.com/v2/x\""));
    assert!(cfg.contains("header = \"x-api-key: secret\""));
}

#[test]
fn ave_early_traders_chain_unit() {
    let detail = resp(
        "response",
        200,
        json!({"data": {"token": {"launch_at": "1700000000", "main_pair": ""}, "pairs": []}}),
    );
    let swap = resp(
        "response",
        200,
        json!({"data": {"txs": [{"sender_address": "0xABC"}, {"wallet_address": "0xDEF"}]}}),
    );
    let stubs = vec![
        matched("/v2/tokens/0xaa-bsc", detail),
        matched("/v2/txs/swap/0xaa_fo-bsc", swap),
    ];
    let (st, db, fake) = build_state(
        json!({"experiment_tokens": [{"token_address": "0xaa", "chain": "bsc", "platform": "fourmeme"}]}),
        json!({}),
        stubs,
        env_with_ave(Some("k")),
        Arc::new(ManualSpawner::new()),
    );
    let svc = WalletAnalysisService::from_state(&st);
    assert_eq!(
        svc.get_early_traders("0xaa", "bsc"),
        vec!["0xabc".to_string(), "0xdef".to_string()]
    );
    let calls = fake.calls_json();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[1]["path"], json!("/v2/txs/swap/0xaa_fo-bsc"));
    assert_eq!(
        calls[1]["query_string"],
        json!("limit=300&from_time=1700000000&to_time=1700000180&sort=asc")
    );
    let db_calls = db.calls_json();
    assert_eq!(db_calls.len(), 1);
    assert_eq!(db_calls[0]["table"], json!("experiment_tokens"));
    assert_eq!(db_calls[0]["columns"], json!("platform"));
    assert_eq!(db_calls[0]["limit"], json!(1));
    assert_eq!(db_calls[0]["single"], json!("maybeSingle"));

    // Missing env key → empty result, zero HTTP calls.
    let (st2, _, fake2) = build_state(
        json!({}),
        json!({}),
        vec![resp("response", 200, json!({}))],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    assert!(WalletAnalysisService::from_state(&st2)
        .get_early_traders("0xaa", "bsc")
        .is_empty());
    assert_eq!(fake2.calls_json().len(), 0);

    // Any error discards prior pages (returns empty list).
    let page300: Vec<Value> = (0..300)
        .map(|i| {
            if i == 299 {
                json!({"sender_address": "0xP1", "tx_time": 1700000050})
            } else {
                json!({})
            }
        })
        .collect();
    let stubs3 = vec![
        matched(
            "/v2/tokens/0xaa-bsc",
            resp(
                "response",
                200,
                json!({"data": {"token": {"launch_at": "1700000000", "main_pair": "p_fo"}, "pairs": []}}),
            ),
        ),
        matched(
            "/v2/txs/swap/0xaa_fo-bsc",
            resp("response", 200, json!({"data": {"txs": page300}})),
        ),
        matched(
            "/v2/txs/swap/0xaa_fo-bsc",
            resp("response", 500, json!({"message": "swap boom"})),
        ),
    ];
    let (st3, _, fake3) = build_state(
        json!({}),
        json!({}),
        stubs3,
        env_with_ave(Some("k")),
        Arc::new(ManualSpawner::new()),
    );
    assert!(WalletAnalysisService::from_state(&st3)
        .get_early_traders("0xaa", "bsc")
        .is_empty());
    assert_eq!(fake3.calls_json().len(), 3);
}

#[test]
fn w8_profile_detail_and_stats_service_paths() {
    let state = json!({
        "wallet_profiles": [
            {"wallet_address": WALLET_A, "blockchain": "bsc", "label": "pump_group", "dominant_category": "fake_pump", "updated_at": "2026-12-20T01:00:00.000Z", "total_participations": 3},
            {"wallet_address": WALLET_B, "blockchain": "bsc", "label": "good_holder", "dominant_category": "fake_pump", "updated_at": "2026-12-20T02:00:00.000Z", "total_participations": 5}
        ]
    });
    let (st, _db, _) = build_state(
        state,
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc = WalletAnalysisService::from_state(&st);
    // getProfile: errors (including missing row) map to None → route 404.
    assert!(svc
        .get_profile(WALLET_A, &json!("eth"))
        .is_none());
    let found = svc
        .get_profile(WALLET_A, &json!("bsc"))
        .expect("profile");
    assert_eq!(found["total_participations"], json!(3));
    // getStats counts + lastUpdated (desc first); missing labels ignored.
    let stats = svc.get_stats().unwrap();
    assert_eq!(
        stats,
        json!({
            "totalProfiles": 2,
            "labelStats": {"pump_group": 1, "good_holder": 1},
            "categoryStats": {"fake_pump": 2},
            "lastUpdated": "2026-12-20T02:00:00.000Z"
        })
    );
    // getProfiles count error is swallowed (total 0) while data still returns.
    let (st2, _, _) = build_state(
        json!({"wallet_profiles": [{"wallet_address": WALLET_A, "blockchain": "bsc", "total_participations": 1}]}),
        json!({"wallet_profiles.count_head": {"message": "count boom"}}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc2 = WalletAnalysisService::from_state(&st2);
    let page = svc2
        .get_profiles(&richer_web::services::wallet_analysis::ProfileFilters::default())
        .unwrap();
    assert_eq!(page["total"], json!(0));
    assert_eq!(page["profiles"].as_array().unwrap().len(), 1);
}

#[test]
fn ave_config_base_url_and_fixed_timeouts() {
    let stubs = vec![
        matched(
            "/v2/tokens/platform",
            resp("response", 200, json!({"data": []})),
        ),
        matched("/v2/tokens", resp("response", 200, json!({"data": []}))),
        matched(
            "/v2/address/walletinfo",
            resp("response", 200, json!({"data": {}})),
        ),
        matched(
            "/v2/address/walletinfo/tokens",
            resp("response", 200, json!({"data": []})),
        ),
        matched(
            "/v2/tokens/0xcfg-bsc",
            resp("response", 200, json!({"data": {"token": {}}})),
        ),
    ];
    let (mut st, _, fake) = build_state(
        json!({}),
        json!({}),
        stubs,
        env_with_ave(Some("env-key")),
        Arc::new(ManualSpawner::new()),
    );
    st.default_config = json!({"ave": {"apiUrl": "https://cfg.ave.test", "timeout": 12345}});
    let app = WebApp::new(st);

    // GET platform/tokens uses config apiUrl + config timeout.
    let r = app.handle(get("/api/platform/tokens?tag=t"));
    assert_eq!(r.status, 200);
    // search fixes timeout to 30000 (baseURL still config).
    let r = app.handle(post_json("/api/ave-token/search", &json!({"keyword": "a"})));
    assert_eq!(r.status, 200);
    // wallet/query fixed timeout 30000, key from env, baseURL config.
    let r = app.handle(post_json(
        "/api/wallet/query",
        &json!({"walletAddress": "w", "chain": "bsc"}),
    ));
    assert_eq!(r.status, 200);
    // body baseURL overrides config; timeout still config.
    let r = app.handle(post_json(
        "/api/ave-token/detail",
        &json!({"tokenId": "0xcfg-bsc", "baseURL": "https://body.ave.test"}),
    ));
    assert_eq!(r.status, 200);
    let calls = fake.calls_json();
    assert_eq!(calls.len(), 5);
    assert_eq!(calls[0]["base_url"], json!("https://cfg.ave.test"));
    assert_eq!(calls[0]["timeout_ms"], json!(12345));
    assert_eq!(calls[1]["base_url"], json!("https://cfg.ave.test"));
    assert_eq!(calls[1]["timeout_ms"], json!(30000));
    assert_eq!(calls[2]["base_url"], json!("https://cfg.ave.test"));
    assert_eq!(calls[2]["timeout_ms"], json!(30000));
    assert_eq!(calls[3]["timeout_ms"], json!(30000));
    assert_eq!(calls[4]["base_url"], json!("https://body.ave.test"));
    assert_eq!(calls[4]["timeout_ms"], json!(12345));
    // GET platform/tokens missing env key still fails fast even with config URL.
    let (mut st2, _, _) = build_state(
        json!({}),
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    st2.default_config = json!({"ave": {"apiUrl": "https://cfg.ave.test", "timeout": 12345}});
    let r = WebApp::new(st2).handle(get("/api/platform/tokens?tag=t"));
    assert_eq!(r.status, 500);
    assert_eq!(body_json(&r)["error"], json!("AVE_API_KEY 未配置"));
}


#[test]
fn w8_annotated_tokens_keep_raw_experiment_id_types() {
    let state = json!({
        "experiments": [
            {"id": 42, "experiment_name": "N", "created_at": "2026-12-20T00:00:00.000Z"},
            {"experiment_name": "no-id", "created_at": "2026-12-19T00:00:00.000Z"}
        ],
        "experiment_tokens": [
            {"experiment_id": 42, "token_address": "0xN", "token_symbol": "N", "blockchain": "bsc",
             "human_judges": {"category": "x"}}
        ]
    });
    let (st, db, _http) = build_state(
        state,
        json!({}),
        vec![],
        env_with_ave(None),
        Arc::new(ManualSpawner::new()),
    );
    let svc = WalletAnalysisService::from_state(&st);
    let tokens = svc.get_annotated_tokens(None).expect("annotated tokens");
    assert_eq!(tokens.len(), 1);
    assert_eq!(tokens[0]["address"], json!("0xN"));
    assert_eq!(tokens[0]["experimentId"], json!(42));
    let tok_calls: Vec<_> = db
        .calls()
        .into_iter()
        .filter(|c| c.table == "experiment_tokens" && c.op == "select")
        .collect();
    assert_eq!(tok_calls.len(), 2);
    let filters: Vec<&Value> = tok_calls
        .iter()
        .map(|c| {
            c.filters
                .iter()
                .find(|(op, col, _)| op == "eq" && col == "experiment_id")
                .map(|(_, _, v)| v)
                .expect("experiment_id filter")
        })
        .collect();
    assert_eq!(filters, vec![&json!(42), &Value::Null]);
}
