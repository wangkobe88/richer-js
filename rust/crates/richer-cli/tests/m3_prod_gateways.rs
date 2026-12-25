//! M3 production PostgREST gateway E2E tests (loopback fake PostgREST HTTP).
//!
//! Zero real DB / external network: the real CLI production path (`ProdStore`
//! -> `PostgrestStore` -> safe `curl -K` transport) talks to a loopback fake
//! PostgREST server. Every implemented gateway gets at least one loopback E2E
//! asserting method/path/query shapes (derived from the JS scripts), service
//! key headers, response mapping, and errors; tool/CLI E2E exercises the
//! existing orchestration and exit codes.

mod support;

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use richer_analysis::jsutil::prop;
use richer_cli::backtest_token_case::{run_backtest_token_case, BtcEnv, BtcGateway};
use richer_cli::build_token_profiles::{
    run_with_opts as run_build_token_profiles, BuildEnv, TokenProfileGateway,
};
use richer_cli::buy_point::BuyPointSignalsGateway;
use richer_cli::buy_point_build_set::BuildSetGateway;
use richer_cli::cheat_regression::CheatGateway;
use richer_cli::exp_tools::{run_exp_types, run_exp_window, ExpTypesEnv, ExpWindowEnv};
use richer_cli::noconv_tokens::NoconvGateway;
use richer_cli::daily_tools::{
    run_build_machine_wallets_roster, MachineRosterEnv, MachineRosterGateway,
};
use richer_cli::gmgn_client::{
    GmgnClient, Sleeper as GmgnSleeper, SystemUuid, UnavailableGmgnTransport, DEFAULT_BASE_URL,
};
use richer_cli::gmgn_token_forensics::{
    run_gmgn_token_forensics, GmgnForensicsEnv, GmgnForensicsGateway,
};
use richer_cli::gmgn_wallet_profiles::{
    run_build_gmgn_wallet_profiles_with_args, GmgnProfilesEnv, GmgnProfilesGateway,
    ProfilesTicksQuery,
};
use richer_cli::golden_dog_miss::GoldenDogGateway;
use richer_cli::prod_gateways::gmgn::{
    ProdGmgnForensicsGateway, ProdGmgnProfilesGateway,
};
use richer_cli::prod_gateways::golden_dog::GOLDEN_DOG_TICK_COLS;
use richer_cli::prod_gateways::scan_copy::COPY_SCAN_COLS;
use richer_cli::prod_gateways::wallet_profiles::WALLET_TICK_COLS;
use richer_cli::prod_gateways::{
    ProdBtcGateway, ProdBuildSetGateway, ProdBuyPointGateway, ProdCheatGateway,
    ProdCopyScanGateway, ProdExpTypesGateway, ProdExpWindowGateway, ProdGoldenDogGateway,
    ProdMachineRosterGateway, ProdNoconvGateway, ProdScanGateway, ProdStore,
    ProdTokenProfileGateway, ProdWalletProfileGateway,
};
use richer_cli::scan_copy::CopyScanGateway;
use richer_cli::wallet_profiles::TickGateway;
use richer_cli::scan_unknown_factors::{
    run_with_env as run_scan, ScanEnv, ScanGateway,
};
use richer_core::{Clock, FixedClock};
use richer_engine::r#abstract::live::adapters::prod::{
    build_curl_args, write_curl_config_file, HttpRequest, PostgrestStore, SafeCurlTransport,
    SupabaseConfig,
};
use richer_strategy::JsVal;
use serde_json::{json, Value};
use support::{assert_service_auth, FakePostgrest, ServerResponse, TEST_SERVICE_KEY};

static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn tmp_dir(tag: &str) -> PathBuf {
    let seq = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let p = std::env::temp_dir().join(format!(
        "richer-m3-prod-{}-{}-{}",
        tag,
        std::process::id(),
        seq
    ));
    fs::create_dir_all(&p).expect("create temp dir");
    p
}

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn fixed_clock() -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(1_767_225_600_000.0))
}

fn json_body(req: &support::RecordedRequest) -> Value {
    serde_json::from_str(req.body.as_deref().unwrap_or("null")).expect("request body json")
}

// ───────────────────────────── env / service key guard ─────────────────────────────

#[test]
fn env_requires_url_and_service_key_only() {
    // Missing URL.
    let mut gw = ProdScanGateway::new(ProdStore::from_pairs(&[(
        "SUPABASE_SERVICE_KEY",
        TEST_SERVICE_KEY,
    )]));
    let err = gw.fetch_experiments_page(0, 10).unwrap_err();
    assert!(err.contains("SUPABASE_URL 未设置"), "err={}", err);
    assert!(!err.contains(TEST_SERVICE_KEY), "secret leaked: {}", err);

    // Missing service key (anon-only must still fail: RLS silent-empty red line).
    let mut gw = ProdScanGateway::new(ProdStore::from_pairs(&[
        ("SUPABASE_URL", "http://127.0.0.1:9"),
        ("SUPABASE_ANON_KEY", "anon-key-must-not-be-used"),
    ]));
    let err = gw.fetch_experiments_page(0, 10).unwrap_err();
    assert!(err.contains("SUPABASE_SERVICE_KEY 未设置"), "err={}", err);
    assert!(!err.contains("anon-key-must-not-be-used"), "{}", err);

    // Empty service key rejected too.
    let mut gw = ProdScanGateway::new(ProdStore::from_pairs(&[
        ("SUPABASE_URL", "http://127.0.0.1:9"),
        ("SUPABASE_SERVICE_KEY", "   "),
    ]));
    let err = gw.fetch_experiments_page(0, 10).unwrap_err();
    assert!(err.contains("SUPABASE_SERVICE_KEY 未设置"), "err={}", err);
}

// ───────────────────────────── scan-unknown-factors ─────────────────────────────

#[test]
fn scan_unknown_factors_loopback_pagination_clean_exit() {
    let mut exps: Vec<Value> = (0..1000)
        .map(|i| {
            json!({
                "id": format!("e-{:04}", i),
                "experiment_name": format!("E{}", i),
                "status": "stopped",
                "config": {}
            })
        })
        .collect();
    exps.push(json!({
        "id": "e-1000",
        "experiment_name": "E1000",
        "status": "stopped",
        "config": {}
    }));
    let packs = vec![json!({
        "id": "p1",
        "name": "pack",
        "version": 1,
        "definition": {"buyLegs": [], "sellLegs": []}
    })];
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            // Handler enforces the JS/DIV-M3-TOOLS-002 page shape: if filter/order
            // tampered -> 400 so the test fails loudly rather than silently passing.
            let off = req.query_get("offset").unwrap_or("");
            let limit = req.query_get("limit").unwrap_or("");
            let order = req.query_get("order").unwrap_or("");
            let select = req.query_get("select").unwrap_or("");
            if order != "id.asc"
                || !select.contains("experiment_name")
                || !select.contains("status")
                || off.is_empty()
                || limit.is_empty()
            {
                return ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#);
            }
            let off_n: usize = off.parse().unwrap_or(usize::MAX);
            let lim_n: usize = limit.parse().unwrap_or(0);
            if off_n >= exps.len() {
                return ServerResponse::rows(&[]);
            }
            let end = (off_n + lim_n).min(exps.len());
            ServerResponse::rows(&exps[off_n..end])
        }
        "/rest/v1/strategy_library" => ServerResponse::rows(&packs),
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut env = ScanEnv {
        gateway: Box::new(ProdScanGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_scan(&mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("experiments: 1001 行"), "{}", joined);
    assert!(joined.contains("strategy_library: 1 策略包"), "{}", joined);
    assert!(joined.contains("全部条件字段干净"), "{}", joined);
    assert!(env.stderr.is_empty(), "{:?}", env.stderr);

    let reqs = server.requests();
    assert_eq!(reqs.len(), 3, "reqs={:?}", reqs);
    let exp_reqs: Vec<&support::RecordedRequest> = reqs
        .iter()
        .filter(|r| r.path == "/rest/v1/experiments")
        .collect();
    assert_eq!(exp_reqs.len(), 2);
    assert_eq!(exp_reqs[0].method, "GET");
    assert_eq!(exp_reqs[0].query_get("offset"), Some("0"));
    assert_eq!(exp_reqs[0].query_get("limit"), Some("1000"));
    assert_eq!(exp_reqs[0].query_get("order"), Some("id.asc"));
    assert_eq!(
        exp_reqs[0].query_get("select"),
        Some("id,experiment_name,status,config")
    );
    assert_eq!(exp_reqs[0].header("accept-profile"), Some("public"));
    // Second page offset advances by PAGE_ROWS (pagination tamper counter-proof:
    // handler 400s if offset/limit/order/select are wrong, tool would exit 1).
    assert_eq!(exp_reqs[1].query_get("offset"), Some("1000"));
    assert_eq!(exp_reqs[1].query_get("limit"), Some("1000"));
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
        assert!(r.query.iter().all(|(k, v)| !k.contains(TEST_SERVICE_KEY) && !v.contains(TEST_SERVICE_KEY)));
    }
    let lib = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/strategy_library")
        .expect("strategy_library request");
    assert_eq!(
        lib.query_get("select"),
        Some("id,name,version,definition")
    );
    assert_eq!(lib.query_get("order"), Some("id.asc"));
    assert_eq!(lib.query_get("offset"), Some("0"));
    assert_eq!(lib.query_get("limit"), Some("1000"));
}

#[test]
fn scan_unknown_factors_loopback_error_empty_and_non2xx() {
    // 500 error maps to PostgREST message and does not leak key.
    let server_err = FakePostgrest::start(|_| {
        ServerResponse::json(500, r#"{"code":"PGRST500","message":"boom"}"#)
    });
    let mut env = ScanEnv {
        gateway: Box::new(ProdScanGateway::new(server_err.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_scan(&mut env);
    assert_eq!(code, 1);
    let err_text = env.stderr.join("\n");
    assert!(err_text.contains("FATAL experiments 查询失败: boom"), "{}", err_text);
    assert!(!err_text.contains(TEST_SERVICE_KEY));
    assert_service_auth(&server_err.requests()[0], TEST_SERVICE_KEY);

    // Empty tables -> clean exit 0 with zero counts.
    let server_empty = FakePostgrest::start(|_| ServerResponse::rows(&[]));
    let mut env = ScanEnv {
        gateway: Box::new(ProdScanGateway::new(server_empty.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_scan(&mut env);
    assert_eq!(code, 0);
    let joined = env.logs.join("\n");
    assert!(joined.contains("experiments: 0 行"), "{}", joined);
    assert!(joined.contains("strategy_library: 0 策略包"), "{}", joined);
    assert!(joined.contains("全部条件字段干净"), "{}", joined);
}

// ───────────────────────────── build-token-profiles ─────────────────────────────

#[test]
fn build_token_profiles_loopback_gateway_shapes() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method != "GET"
                || req.query_get("select") != Some("id,config")
                || req.query_get("id") != Some("eq.e1")
                || req.query_get("limit") != Some("1")
            {
                return ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#);
            }
            ServerResponse::rows(&[json!({
                "id": "e1",
                "config": {"backtest": {"sourceExperimentId": "src1"}}
            })])
        }
        "/rest/v1/experiment_tokens" => {
            if req.query_get("select") != Some("token_address,raw_api_data,created_at")
                || req.query_get("experiment_id") != Some("eq.src1")
                || req.query_get("order") != Some("created_at.asc,token_address.asc")
                || req.query_get("offset") != Some("100")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered experiment_tokens query"}"#);
            }
            ServerResponse::rows(&[json!({
                "token_address": "0xaa",
                "raw_api_data": {"totalSupply": 1000},
                "created_at": "2026-01-01T00:00:00Z"
            })])
        }
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("order") == Some("id.desc")
                && req.query_get("limit") == Some("1")
                && req.query_get("select") == Some("id,block_time")
            {
                return ServerResponse::rows(&[json!({
                    "id": 42,
                    "block_time": "2026-01-01T00:00:00.000Z"
                })]);
            }
            if let Some(sel) = req.query_get("select") {
                if sel.contains("price_outlier") {
                    if req.query_get("token_address") != Some("in.(0xaa,0xbb)")
                        || req.query_get("order") != Some("block_time.asc")
                        || req.query_get("offset") != Some("1000")
                        || req.query_get("limit") != Some("1000")
                    {
                        return ServerResponse::json(400, r#"{"message":"tampered ticks query"}"#);
                    }
                    return ServerResponse::rows(&[json!({"token_address": "0xaa"})]);
                }
            }
            ServerResponse::json(400, r#"{"message":"unexpected ticks query"}"#)
        }
        "/rest/v1/wss_events" => {
            if req.query_get("select") != Some("token_address,platform,payload,block_time")
                || req.query_get("kind") != Some("eq.token_create")
            {
                return ServerResponse::json(400, r#"{"message":"tampered wss_events query"}"#);
            }
            let bts = req.query_all("block_time");
            if bts != vec![
                "gte.2026-01-01T00:00:00.000Z",
                "lt.2026-01-02T00:00:00.000Z",
            ] {
                return ServerResponse::json(400, r#"{"message":"tampered block_time filter"}"#);
            }
            if req.query_get("order") != Some("block_time.asc,token_address.asc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered order/limit"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa", "platform": "fourmeme"})])
        }
        "/rest/v1/token_profiles" => {
            if req.method != "POST"
                || req.query_get("on_conflict") != Some("token_address")
            {
                return ServerResponse::json(400, r#"{"message":"tampered upsert"}"#);
            }
            ServerResponse::json(201, "[]")
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });

    let mut gw = ProdTokenProfileGateway::new(server.store());

    let row = gw.experiment_row("e1").unwrap().expect("experiment row");
    assert_eq!(
        prop(&prop(&prop(&row, "config"), "backtest"), "sourceExperimentId").js_to_string(),
        "src1"
    );

    let tokens = gw.experiment_tokens_page("src1", 100, 1000).unwrap();
    assert_eq!(tokens.len(), 1);
    assert_eq!(prop(&tokens[0], "token_address").js_to_string(), "0xaa");
    assert_eq!(prop(&prop(&tokens[0], "raw_api_data"), "totalSupply").js_to_string(), "1000");

    let latest = gw.latest_tick().unwrap().expect("latest tick");
    assert_eq!(prop(&latest, "id").js_to_string(), "42");
    assert_eq!(
        prop(&latest, "block_time").js_to_string(),
        "2026-01-01T00:00:00.000Z"
    );

    let page = gw
        .token_create_page(
            "2026-01-01T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
            None,
            1000,
        )
        .unwrap();
    assert_eq!(page.len(), 1);
    let reqs_before = server.requests().len();
    assert_eq!(reqs_before, 4);
    let first_tc = &server.requests()[3];
    assert!(first_tc.query_get("or").is_none(), "no cursor -> no or param");
    assert_eq!(first_tc.query_get("select"), Some("token_address,platform,payload,block_time"));
    assert_eq!(first_tc.query_get("kind"), Some("eq.token_create"));

    // Keyset cursor: JS `.or('block_time.gt.<bt>,and(block_time.eq.<bt>,token_address.gt.<addr>)')`.
    let cursor = ("2026-01-01T12:00:00.000Z".to_string(), "0xaa".to_string());
    let _ = gw
        .token_create_page(
            "2026-01-01T00:00:00.000Z",
            "2026-01-02T00:00:00.000Z",
            Some(&cursor),
            1000,
        )
        .unwrap();
    let reqs = server.requests();
    let cursor_req = &reqs[4];
    assert_eq!(
        cursor_req.query_get("or"),
        Some("(block_time.gt.2026-01-01T12:00:00.000Z,and(block_time.eq.2026-01-01T12:00:00.000Z,token_address.gt.0xaa))")
    );

    let ticks = gw.ticks_page(&["0xaa".to_string(), "0xbb".to_string()], 1000, 1000).unwrap();
    assert_eq!(ticks.len(), 1);
    let ticks_req = &server.requests()[5];
    assert_eq!(
        ticks_req.query_get("select"),
        Some("token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier")
    );
    assert_eq!(ticks_req.query_get("token_address"), Some("in.(0xaa,0xbb)"));
    assert_eq!(ticks_req.query_get("order"), Some("block_time.asc"));
    assert_eq!(ticks_req.query_get("offset"), Some("1000"));
    assert_eq!(ticks_req.query_get("limit"), Some("1000"));

    let rows = vec![JsVal::object_pairs([
        ("token_address", JsVal::str("0xaa")),
        ("category", JsVal::str("normal")),
        ("profile", JsVal::object()),
    ])];
    gw.upsert_token_profiles(&rows).unwrap();
    let up = &server.requests()[6];
    assert_eq!(up.method, "POST");
    assert_eq!(up.path, "/rest/v1/token_profiles");
    assert_eq!(up.query_get("on_conflict"), Some("token_address"));
    let prefer = up.header("prefer").unwrap_or("");
    assert!(prefer.contains("resolution=merge-duplicates"), "prefer={}", prefer);
    assert_eq!(up.header("content-profile"), Some("public"));
    let body = json_body(up);
    assert_eq!(body, json!([{"token_address":"0xaa","category":"normal","profile":{}}]));
    assert!(!up.body.as_deref().unwrap_or("").contains(TEST_SERVICE_KEY));

    for r in server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
    }
}

#[test]
fn build_token_profiles_tool_e2e_loopback() {
    let upsert_seen: Arc<Mutex<Option<String>>> = Arc::new(Mutex::new(None));
    let upsert_slot = upsert_seen.clone();
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => ServerResponse::rows(&[json!({
            "id": "exp1",
            "config": {}
        })]),
        "/rest/v1/experiment_tokens" => {
            if req.query_get("experiment_id") != Some("eq.exp1") {
                return ServerResponse::json(400, r#"{"message":"bad source experiment"}"#);
            }
            ServerResponse::rows(&[json!({
                "token_address": "0xaa",
                "raw_api_data": {"totalSupply": 1000},
                "created_at": "2026-01-01T00:00:00Z"
            })])
        }
        "/rest/v1/wss_price_ticks" => ServerResponse::rows(&[
            json!({
                "token_address": "0xaa",
                "trader_address": "0x11",
                "trade_type": "buy",
                "block_time": "2026-01-01T00:00:01Z",
                "block_number": 10,
                "log_index": 0,
                "bnb_amount": 0.1,
                "price_bnb": 0.001,
                "price_usd": 0.6,
                "price_outlier": false
            }),
            json!({
                "token_address": "0xaa",
                "trader_address": "0x22",
                "trade_type": "sell",
                "block_time": "2026-01-01T00:00:02Z",
                "block_number": 11,
                "log_index": 0,
                "bnb_amount": 0.05,
                "price_bnb": 0.0009,
                "price_usd": 0.54,
                "price_outlier": false
            }),
        ]),
        "/rest/v1/token_profiles" => {
            if req.method != "POST" {
                return ServerResponse::json(405, r#"{"message":"expected POST"}"#);
            }
            if let Ok(mut slot) = upsert_slot.lock() {
                *slot = req.body.clone();
            }
            ServerResponse::json(201, "[]")
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut env = BuildEnv {
        clock: fixed_clock(),
        gateway: Box::new(ProdTokenProfileGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = vec!["--experiment".into(), "exp1".into()];
    let code = run_build_token_profiles(&args, None, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.stderr.is_empty(), "{:?}", env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("实验 exp1 → 代币源实验 exp1"), "{}", joined);
    assert!(joined.contains("--experiment token 1"), "{}", joined);
    assert!(joined.contains("token 全集 1"), "{}", joined);
    assert!(joined.contains("ticks 2 / 1 token"), "{}", joined);
    assert!(
        joined.contains("写入 token_profiles 1 行（source=offline, bsc-v3）"),
        "{}",
        joined
    );
    assert!(joined.contains("low_activity"), "{}", joined);

    let body_text = upsert_seen.lock().unwrap().clone().expect("upsert body");
    let body: Value = serde_json::from_str(&body_text).expect("upsert json");
    let arr = body.as_array().expect("upsert array");
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["token_address"], "0xaa");
    assert_eq!(arr[0]["category"], "low_activity");

    for r in server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
    }
}

// ───────────────────────────── noconv-tokens ─────────────────────────────

#[test]
fn noconv_loopback_gateway_shapes_and_errors() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/trades" => {
            if req.query_get("select") != Some("*")
                || req.query_get("experiment_id") != Some("eq.e1")
                || req.query_get("order") != Some("created_at.asc,id.asc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered trades query"}"#);
            }
            match req.query_get("offset") {
                Some("0") => ServerResponse::rows(&[json!({
                    "id": "t1",
                    "experiment_id": "e1",
                    "trade_direction": "buy",
                    "created_at": "2026-01-01T00:00:00Z"
                })]),
                Some("1000") => ServerResponse::rows(&[json!({"id": "t2"})]),
                _ => ServerResponse::rows(&[]),
            }
        }
        "/rest/v1/strategy_signals" => {
            if req.query_get("select") != Some("token_address,token_symbol,created_at,metadata")
                || req.query_get("experiment_id") != Some("eq.e1")
                || req.query_get("action") != Some("eq.buy")
                || req.query_get("executed") != Some("eq.true")
                || req.query_get("order") != Some("created_at.asc,id.asc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered signals query"}"#);
            }
            ServerResponse::rows(&[json!({
                "token_address": "0xaa",
                "token_symbol": "AAA",
                "created_at": "2026-01-01T00:00:00Z",
                "metadata": {"price": 0.01}
            })])
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdNoconvGateway::new(server.store());
    let trades0 = gw.trades_page("e1", 0).unwrap();
    assert_eq!(trades0.len(), 1);
    assert_eq!(prop(&trades0[0], "id").js_to_string(), "t1");
    let trades1 = gw.trades_page("e1", 1000).unwrap();
    assert_eq!(trades1.len(), 1);
    let trades2 = gw.trades_page("e1", 2000).unwrap();
    assert!(trades2.is_empty());
    let sigs = gw.signals_page("e1", 0).unwrap();
    assert_eq!(sigs.len(), 1);
    assert_eq!(prop(&sigs[0], "token_symbol").js_to_string(), "AAA");
    assert_eq!(
        prop(&prop(&sigs[0], "metadata"), "price").js_to_string(),
        "0.01"
    );
    let reqs = server.requests();
    let offsets: Vec<Option<&str>> = reqs
        .iter()
        .filter(|r| r.path == "/rest/v1/trades")
        .map(|r| r.query_get("offset"))
        .collect();
    assert_eq!(offsets, vec![Some("0"), Some("1000"), Some("2000")]);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }

    let bad = FakePostgrest::start(|_| {
        ServerResponse::json(400, r#"{"code":"PGRST100","message":"bad filter"}"#)
    });
    let mut gw = ProdNoconvGateway::new(bad.store());
    let err = gw.trades_page("e1", 0).unwrap_err();
    assert_eq!(err, "bad filter");
}

// ───────────────────────────── exp-types / exp-window ─────────────────────────────

#[test]
fn exp_types_loopback_e2e() {
    let server = FakePostgrest::start(|req| {
        if req.path != "/rest/v1/experiments"
            || req.query_get("select") != Some("id,experiment_name,config")
            || req.query_get("limit") != Some("1")
        {
            return ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#);
        }
        match req.query_get("id") {
            Some("eq.exp-2") => ServerResponse::rows(&[json!({
                "id": "exp-2",
                "experiment_name": "E2",
                "config": {"pointTypes": {"active": {"normal": true}}}
            })]),
            _ => ServerResponse::rows(&[]),
        }
    });
    // Compute expected override active ids the same way the tool does.
    let row_v = richer_cli::tools_json::parse_ordered(
        r#"{"id":"exp-2","experiment_name":"E2","config":{"pointTypes":{"active":{"normal":true}}}}"#,
    )
    .unwrap();
    let cfg_v = prop(&row_v, "config");
    let pt_v = prop(&cfg_v, "pointTypes");
    let ov = richer_strategy::strategy::point_type::resolve_point_type_override(&pt_v).unwrap();
    let eff = richer_strategy::strategy::point_type::effective_point_type_active(ov.as_ref());
    let mut got: Vec<String> = eff
        .entries()
        .iter()
        .filter(|(k, _)| {
            richer_strategy::strategy::point_type::active_lookup(&eff, k) == Some(true)
        })
        .map(|(k, _)| k.clone())
        .collect();
    got.sort();
    let mut env = ExpTypesEnv {
        gateway: Box::new(ProdExpTypesGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_exp_types(
        &["exp-2".to_string(), got.join(",")],
        &mut env,
    );
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.logs[0].starts_with("EXP_POINTTYPES id=exp-2 name=E2 source=override PT=PT"));
    assert!(env.logs[1].ends_with(" ✓"), "{:?}", env.logs);

    let mut env_miss = ExpTypesEnv {
        gateway: Box::new(ProdExpTypesGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_exp_types(&["missing".to_string(), "normal".to_string()], &mut env_miss);
    assert_eq!(code, 4);
    assert_eq!(env_miss.stderr, vec!["EXP_MISSING null".to_string()]);

    let reqs = server.requests();
    assert_eq!(reqs.len(), 2);
    assert_service_auth(&reqs[0], TEST_SERVICE_KEY);
    assert_eq!(reqs[0].query_get("id"), Some("eq.exp-2"));
}

fn exp_window_initial_row() -> Value {
    json!({
        "id": "exp-1",
        "experiment_name": "old",
        "experiment_description": "olddesc",
        "status": "stopped",
        "trading_mode": "backtest",
        "config": {
            "name": "old",
            "description": "olddesc",
            "strategyId": "pack-1",
            "pointTypes": {"active": {"normal": true}},
            "backtest": {
                "startTime": "a",
                "endTime": "b",
                "signalGateReal": true,
                "initialBalance": 100
            }
        }
    })
}

#[test]
fn exp_window_loopback_counts_and_update_e2e() {
    let counts: Arc<Mutex<(u16, u16)>> = Arc::new(Mutex::new((0, 0)));
    let counts_h = counts.clone();
    let patch_seen: Arc<Mutex<Option<Value>>> = Arc::new(Mutex::new(None));
    let patch_h = patch_seen.clone();
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method == "GET" {
                if req.query_get("select")
                    != Some("id,experiment_name,status,trading_mode,config")
                    || req.query_get("id") != Some("eq.exp-1")
                    || req.query_get("limit") != Some("1")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered experiment row"}"#);
                }
                return ServerResponse::rows(&[exp_window_initial_row()]);
            }
            if req.method == "PATCH" {
                if req.query_get("id") != Some("eq.exp-1")
                    || req.query_get("select")
                        != Some("id,experiment_name,experiment_description,config")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered patch query"}"#);
                }
                let prefer = req.header("prefer").unwrap_or("");
                if !prefer.contains("return=representation") {
                    return ServerResponse::json(400, r#"{"message":"missing return=representation"}"#);
                }
                let body = json_body(req);
                if let Ok(mut slot) = patch_h.lock() {
                    *slot = Some(body.clone());
                }
                let mut row = json!({"id": "exp-1"});
                if let Some(v) = body.get("experiment_name") {
                    row["experiment_name"] = v.clone();
                }
                if let Some(v) = body.get("experiment_description") {
                    row["experiment_description"] = v.clone();
                }
                if let Some(v) = body.get("config") {
                    row["config"] = v.clone();
                }
                return ServerResponse::rows(&[row]);
            }
            ServerResponse::json(405, r#"{"message":"method not allowed"}"#)
        }
        "/rest/v1/strategy_signals" => {
            if req.method != "HEAD"
                || req.query_get("select") != Some("id")
                || req.query_get("experiment_id") != Some("eq.exp-1")
                || req.header("prefer") != Some("count=exact")
            {
                return ServerResponse::json(400, r#"{"message":"tampered signals count"}"#);
            }
            let (sig, _) = *counts_h.lock().unwrap();
            ServerResponse::rows(&[]).with_header("Content-Range", &format!("*/{}", sig))
        }
        "/rest/v1/trades" => {
            if req.method != "HEAD"
                || req.query_get("select") != Some("id")
                || req.query_get("experiment_id") != Some("eq.exp-1")
                || req.header("prefer") != Some("count=exact")
            {
                return ServerResponse::json(400, r#"{"message":"tampered trades count"}"#);
            }
            let (_, trd) = *counts_h.lock().unwrap();
            ServerResponse::rows(&[]).with_header("Content-Range", &format!("*/{}", trd))
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });

    let mut env = ExpWindowEnv {
        gateway: Box::new(ProdExpWindowGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = vec![
        "exp-1".into(),
        "2026-12-05T03:19:14Z".into(),
        "2026-12-07T00:00:00Z".into(),
        "newName".into(),
        "newDesc".into(),
    ];
    let code = run_exp_window(&args, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let line = &env.logs[0];
    assert!(
        line.starts_with(
            "SET_WINDOW_OK exp-1｜newName｜2026-12-05T03:19:14Z ~ 2026-12-07T00:00:00Z｜"
        ),
        "line={}",
        line
    );
    assert!(line.ends_with("｜包=pack-1"), "line={}", line);
    let patch = patch_seen.lock().unwrap().clone().expect("patch body");
    assert_eq!(patch["experiment_name"], "newName");
    assert_eq!(patch["experiment_description"], "newDesc");
    assert_eq!(patch["config"]["name"], "newName");
    assert_eq!(patch["config"]["description"], "newDesc");
    assert_eq!(patch["config"]["backtest"]["startTime"], "2026-12-05T03:19:14Z");
    assert_eq!(patch["config"]["backtest"]["endTime"], "2026-12-07T00:00:00Z");
    let reqs = server.requests();
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
    }
    assert!(reqs.iter().filter(|r| r.method == "HEAD").count() == 2);
    assert!(reqs.iter().any(|r| r.method == "PATCH"));

    // Non-zero counts block the write: update must not be sent.
    *counts.lock().unwrap() = (1, 0);
    let before = server.requests().len();
    let mut env2 = ExpWindowEnv {
        gateway: Box::new(ProdExpWindowGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_exp_window(&args, &mut env2);
    assert_eq!(code, 9, "stderr={:?}", env2.stderr);
    assert!(env2.stderr[0].contains("名下已有数据（信号 1 / 成交 0）"), "{:?}", env2.stderr);
    let after_reqs = server.requests();
    assert_eq!(after_reqs.len(), before + 3); // GET row + 2 HEAD counts, no PATCH
    assert!(!after_reqs[before..].iter().any(|r| r.method == "PATCH"));
}

// ───────────────────────────── cheat-regression ─────────────────────────────

#[test]
fn cheat_regression_loopback_gateway_shapes() {
    let tick_cols = "block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token";
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select") != Some(tick_cols)
                || req.query_get("order") != Some("block_number.asc,log_index.asc")
            {
                return ServerResponse::json(400, r#"{"message":"tampered tick query"}"#);
            }
            let token = req.query_get("token_address").unwrap_or("");
            if token == "eq.0xtoken" && req.query_get("limit") == Some("10") {
                return ServerResponse::rows(&[json!({
                    "block_time": "2026-01-01T00:00:00Z",
                    "block_number": 1,
                    "log_index": 0,
                    "trade_type": "buy",
                    "bnb_amount": 0.1,
                    "price_bnb": 0.001,
                    "price_outlier": false,
                    "trader_address": "0x11",
                    "sender_address": "0x11"
                })]);
            }
            if token == "eq.0xtoken" && req.query_get("limit") == Some("3001") {
                return ServerResponse::rows(&[json!({"block_number": 2})]);
            }
            ServerResponse::rows(&[])
        }
        "/rest/v1/wss_events" => {
            if req.query_get("select") != Some("platform,payload,block_time")
                || req.query_get("kind") != Some("eq.token_create")
                || req.query_get("token_address") != Some("eq.0xtoken")
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("5")
            {
                return ServerResponse::json(400, r#"{"message":"tampered meta query"}"#);
            }
            ServerResponse::rows(&[json!({
                "platform": "fourmeme",
                "payload": {"symbol": "T"},
                "block_time": "2026-01-01T00:00:00Z"
            })])
        }
        "/rest/v1/trades" => {
            if req.query_get("select") != Some("token_address,token_symbol,created_at")
                || req.query_get("experiment_id") != Some("eq.exp1")
                || req.query_get("trade_direction") != Some("eq.buy")
                || req.query_get("success") != Some("eq.true")
                || req.query_get("order") != Some("created_at.asc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered first buys query"}"#);
            }
            ServerResponse::rows(&[json!({
                "token_address": "0xtoken",
                "token_symbol": "T",
                "created_at": "2026-01-01T00:00:00Z"
            })])
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdCheatGateway::new(server.store());
    let ticks = gw.pull_ticks_to_anchor("0xtoken", 10).unwrap();
    assert_eq!(ticks.len(), 1);
    assert_eq!(prop(&ticks[0], "block_number").js_to_string(), "1");
    assert_eq!(prop(&ticks[0], "trader_address").js_to_string(), "0x11");
    let full = gw.pull_full("0xtoken").unwrap();
    assert_eq!(full.len(), 1);
    let meta = gw.load_token_meta_rows("0xtoken").unwrap();
    assert_eq!(meta.len(), 1);
    assert_eq!(prop(&meta[0], "platform").js_to_string(), "fourmeme");
    let buys = gw.fetch_first_buys("exp1").unwrap();
    assert_eq!(buys.len(), 1);
    assert_eq!(prop(&buys[0], "token_symbol").js_to_string(), "T");
    // Empty results map to empty vectors.
    assert!(gw.pull_ticks_to_anchor("0xempty", 10).unwrap().is_empty());
    assert!(gw.pull_full("0xempty").unwrap().is_empty());

    let reqs = server.requests();
    assert_eq!(reqs.len(), 6);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }
    assert_eq!(reqs[0].query_get("limit"), Some("10"));
    assert_eq!(reqs[1].query_get("limit"), Some("3001"));
}

// ───────────────────────────── buy-point signals ─────────────────────────────

#[test]
fn buy_point_signals_loopback_e2e() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/strategy_signals" => {
            if req.method != "GET" {
                return ServerResponse::json(400, r#"{"message":"count must be GET count=exact"}"#);
            }
            if req.query_get("experiment_id") == Some("eq.e3") {
                if req.header("prefer").is_some()
                    || req.query_get("offset") != Some("1000")
                    || req.query_get("limit") != Some("1000")
                    || req.query_get("order") != Some("id.asc")
                    || req.query_get("signal_type") != Some("eq.BUY")
                    || req.query_get("select")
                        != Some("id,created_at,signal_type,token_address,metadata")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered page query"}"#);
                }
                return ServerResponse::rows(&[json!({
                    "id": "s2",
                    "created_at": "2026-01-01T00:00:00Z",
                    "signal_type": "BUY",
                    "token_address": "0xaa",
                    "metadata": {"price": 0.1}
                })]);
            }
            if req.query_get("select") != Some("id")
                || req.query_get("signal_type") != Some("eq.BUY")
                || req.query_get("limit") != Some("1")
                || req.header("prefer") != Some("count=exact")
            {
                return ServerResponse::json(400, r#"{"message":"tampered count query"}"#);
            }
            match req.query_get("experiment_id") {
                Some("eq.e1") => ServerResponse::rows(&[json!({"id": "s1"})])
                    .with_header("Content-Range", "0-0/7"),
                Some("eq.e2") => {
                    // Missing Content-Range -> JS `head.count || 0` -> 0.
                    ServerResponse::rows(&[json!({"id": "s1"})])
                }
                _ => ServerResponse::rows(&[]),
            }
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdBuyPointGateway::new(server.store());
    assert_eq!(gw.count_buy_signals("e1").unwrap(), 7.0);
    assert_eq!(gw.count_buy_signals("e2").unwrap(), 0.0);
    let rows = gw.buy_signals_page("e3", 1000, 1000).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(prop(&rows[0], "token_address").js_to_string(), "0xaa");
    assert_eq!(
        prop(&prop(&rows[0], "metadata"), "price").js_to_string(),
        "0.1"
    );
    let reqs = server.requests();
    assert_eq!(reqs.len(), 3);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
    }
}

// ───────────────────────────── buy-point build-set ─────────────────────────────

#[test]
fn buy_point_build_set_loopback_all_gateway_shapes() {
    let build_tick_cols = "id,block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token,token_address";
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.query_get("trading_mode") == Some("eq.live") {
                if req.query_get("order") != Some("created_at.desc")
                    || req.query_get("limit") != Some("3")
                    || req.query_get("select") != Some("id,experiment_name,created_at")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered live exps"}"#);
                }
                return ServerResponse::rows(&[json!({"id": "live1", "experiment_name": "L", "created_at": "2026-01-01"})]);
            }
            if req.query_get("id") == Some("in.(e1,e2)") {
                if req.query_get("select") != Some("id,experiment_name,created_at") {
                    return ServerResponse::json(400, r#"{"message":"tampered explicit exps"}"#);
                }
                return ServerResponse::rows(&[
                    json!({"id": "e1", "experiment_name": "E1", "created_at": "2026-01-01"}),
                    json!({"id": "e2", "experiment_name": "E2", "created_at": "2026-01-02"}),
                ]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected experiments query"}"#)
        }
        "/rest/v1/strategy_signals" => {
            if req.query_get("id") == Some("in.(s1,s2)") {
                if req.query_get("select") != Some("id,metadata") {
                    return ServerResponse::json(400, r#"{"message":"tampered meta by id"}"#);
                }
                return ServerResponse::rows(&[json!({"id": "s1", "metadata": {"tokenCreateTime": 1}}), json!({"id": "s2"})]);
            }
            if req.query_get("select")
                == Some("id,token_address,token_symbol,created_at,metadata")
            {
                if req.query_get("experiment_id") != Some("eq.e1")
                    || req.query_get("signal_type") != Some("eq.BUY")
                    || req.query_get("order") != Some("created_at.asc,id.asc")
                    || req.query_get("offset") != Some("1000")
                    || req.query_get("limit") != Some("1000")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered signals page"}"#);
                }
                return ServerResponse::rows(&[json!({"id": "s9", "token_address": "0xaa"})]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected signals query"}"#)
        }
        "/rest/v1/trades" => {
            if req.query_get("select")
                == Some("id,token_address,input_currency,input_amount,output_amount,executed_at,created_at,signal_id")
            {
                if req.query_get("experiment_id") != Some("eq.e1")
                    || req.query_get("trade_direction") != Some("eq.buy")
                    || req.query_get("success") != Some("eq.true")
                    || req.query_get("order") != Some("created_at.asc,id.asc")
                    || req.query_get("offset") != Some("0")
                    || req.query_get("limit") != Some("1000")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered trades page"}"#);
                }
                return ServerResponse::rows(&[json!({"id": "tr1", "token_address": "0xaa"})]);
            }
            if req.query_get("select")
                == Some("id,trade_direction,success,input_amount,output_amount,created_at,executed_at,signal_id")
            {
                if req.query_get("experiment_id") != Some("eq.e1")
                    || req.query_get("token_address") != Some("eq.0xaa")
                    || req.query_get("order") != Some("created_at.asc")
                    || req.query_get("limit") != Some("2001")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered trade join"}"#);
                }
                return ServerResponse::rows(&[json!({"id": "tr2", "success": true})]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected trades query"}"#)
        }
        "/rest/v1/cheat_detection" => {
            if req.query_get("select") != Some("token_address,analyzed_at,snapshot_digest")
                || req.query_get("is_valid") != Some("eq.true")
                || req.query_get("token_address") != Some("in.(0xaa,0xbb)")
                || req.query_get("order") != Some("analyzed_at.desc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered cheat rows"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa"})])
        }
        "/rest/v1/strategy_library" => {
            if req.query_get("select") != Some("id,name,version,definition") {
                return ServerResponse::json(400, r#"{"message":"DIV-M3-TOOLS-001 violated"}"#);
            }
            match req.query_get("name") {
                Some("eq.ladder") => ServerResponse::rows(&[json!({
                    "id": "lib1",
                    "name": "ladder",
                    "version": 3,
                    "definition": {"buyLegs": [{"condition": "x"}]}
                })]),
                Some("eq.dup") => ServerResponse::rows(&[
                    json!({"id": "d1", "name": "dup", "version": 1, "definition": {}}),
                    json!({"id": "d2", "name": "dup", "version": 2, "definition": {}}),
                ]),
                Some("eq.missing") => ServerResponse::rows(&[]),
                _ => ServerResponse::json(400, r#"{"message":"unexpected library query"}"#),
            }
        }
        "/rest/v1/wss_events" => {
            if req.query_get("select") != Some("platform,payload,block_time")
                || req.query_get("kind") != Some("eq.token_create")
                || req.query_get("token_address") != Some("eq.0xaa")
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("5")
            {
                return ServerResponse::json(400, r#"{"message":"tampered token create rows"}"#);
            }
            ServerResponse::rows(&[json!({"platform": "fourmeme", "payload": {"symbol": "AAA"}})])
        }
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select") != Some(build_tick_cols)
                || req.query_get("token_address") != Some("eq.0xaa")
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("4000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered build-set ticks"}"#);
            }
            let bts = req.query_all("block_time");
            if bts != vec!["gte.2026-01-01T00:00:00Z", "lte.2026-01-02T00:00:00Z"]
                || req.query_get("id") != Some("gt.123")
            {
                return ServerResponse::json(400, r#"{"message":"tampered tick window/anchor"}"#);
            }
            ServerResponse::rows(&[json!({"id": 124, "block_time": "2026-01-01T00:00:01Z"})])
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });

    let mut gw = ProdBuildSetGateway::new(server.store());
    // Empty inputs short-circuit without HTTP.
    assert!(gw.experiments_by_ids(&[]).unwrap().is_empty());
    assert!(gw.signal_meta_by_ids(&[]).unwrap().is_empty());
    assert!(gw.cheat_grade_rows(&[]).unwrap().is_empty());
    assert!(server.requests().is_empty());

    let exps = gw
        .experiments_by_ids(&["e1".into(), "e2".into()])
        .unwrap();
    assert_eq!(exps.len(), 2);
    let live = gw.latest_live_experiments(3).unwrap();
    assert_eq!(live.len(), 1);
    let sigs = gw.signals_page("e1", 1000, 1999).unwrap();
    assert_eq!(sigs.len(), 1);
    let trs = gw.trades_page("e1", 0, 999).unwrap();
    assert_eq!(trs.len(), 1);
    let metas = gw
        .signal_meta_by_ids(&[JsVal::str("s1"), JsVal::str("s2")])
        .unwrap();
    assert_eq!(metas.len(), 2);
    assert_eq!(
        prop(&prop(&metas[0], "metadata"), "tokenCreateTime").js_to_string(),
        "1"
    );
    let cheat = gw
        .cheat_grade_rows(&["0xaa".into(), "0xbb".into()])
        .unwrap();
    assert_eq!(cheat.len(), 1);
    let lib = gw.strategy_library_by_name("ladder").unwrap().expect("ladder");
    assert_eq!(prop(&lib, "version").js_to_string(), "3");
    let def = prop(&lib, "definition");
    let buy_legs = prop(&def, "buyLegs");
    assert!(
        matches!(&buy_legs, JsVal::Array(items) if items.len() == 1),
        "buyLegs={:?}",
        buy_legs
    );
    assert!(gw.strategy_library_by_name("missing").unwrap().is_none());
    let err = gw.strategy_library_by_name("dup").unwrap_err();
    assert!(err.contains("multiple (or no) rows"), "err={}", err);
    let tc = gw.token_create_rows("0xaa").unwrap();
    assert_eq!(tc.len(), 1);
    let ticks = gw
        .ticks_page("0xaa", "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", 123.0, 4000)
        .unwrap();
    assert_eq!(ticks.len(), 1);
    let join = gw.trade_join_rows("e1", "0xaa").unwrap();
    assert_eq!(join.len(), 1);
    assert_eq!(prop(&join[0], "id").js_to_string(), "tr2");

    for r in server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
    }
    // errors map to PostgREST message
    let bad = FakePostgrest::start(|_| {
        ServerResponse::json(403, r#"{"code":"42501","message":"permission denied"}"#)
    });
    let mut gw = ProdBuildSetGateway::new(bad.store());
    let err = gw.latest_live_experiments(3).unwrap_err();
    assert_eq!(err, "permission denied");
}

// ───────────────────────────── backtest-token-case ─────────────────────────────

#[test]
fn backtest_token_case_loopback_e2e() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method == "POST" {
                let prefer = req.header("prefer").unwrap_or("");
                if req.query_get("on_conflict") != Some("id")
                    || req.query_get("select") != Some("*")
                    || !prefer.contains("resolution=merge-duplicates")
                    || !prefer.contains("return=representation")
                    || req.header("accept") != Some("application/vnd.pgrst.object+json")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered experiments upsert"}"#);
                }
                let body = json_body(req);
                return ServerResponse::rows(&[body]);
            }
            if req.query_get("select") == Some("id,experiment_name,config") {
                if req.query_get("id") != Some("eq.base")
                    || req.query_get("limit") != Some("1")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered row query"}"#);
                }
                return ServerResponse::rows(&[json!({
                    "id": "base",
                    "experiment_name": "Base",
                    "config": {"backtest": {"signalGateReal": true}}
                })]);
            }
            if req.query_get("select") == Some("experiment_name") {
                return match req.query_get("id") {
                    Some("eq.rep1") => ServerResponse::rows(&[json!({"experiment_name": "Rep One"})]),
                    _ => ServerResponse::rows(&[]),
                };
            }
            if req.query_get("select") == Some("status") {
                if req.query_get("id") != Some("eq.rep1") {
                    return ServerResponse::rows(&[]);
                }
                return ServerResponse::rows(&[json!({"status": "completed"})]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected experiments query"}"#)
        }
        "/rest/v1/wss_events" => {
            if req.query_get("select") != Some("block_time")
                || req.query_get("kind") != Some("eq.token_create")
                || req.query_get("token_address") != Some("eq.0xTOKEN")
                || req.query_get("order") != Some("block_time.asc")
                || req.query_get("limit") != Some("1")
            {
                return ServerResponse::json(400, r#"{"message":"tampered token_create query"}"#);
            }
            ServerResponse::rows(&[json!({"block_time": "2026-01-01T00:00:00Z"})])
        }
        "/rest/v1/strategy_library" => {
            if req.query_get("select") != Some("id,name,version,definition,updated_at")
                || req.query_get("limit") != Some("1")
            {
                return ServerResponse::json(400, r#"{"message":"tampered library query"}"#);
            }
            if req.query_get("id") == Some("eq.pack-uuid")
                || req.query_get("name") == Some("eq.pack")
            {
                return ServerResponse::rows(&[json!({
                    "id": "pack-uuid",
                    "name": "pack",
                    "version": 2,
                    "definition": {"buyLegs": [], "sellLegs": []},
                    "updated_at": "2026-01-01T00:00:00Z"
                })]);
            }
            ServerResponse::rows(&[])
        }
        "/rest/v1/strategy_signals" => {
            if req.query_get("select") != Some("created_at,metadata,reason,token_address")
                || req.query_get("signal_type") != Some("eq.BUY")
                || req.query_get("order") != Some("created_at.asc")
                || req.query_get("limit") != Some("500")
            {
                return ServerResponse::json(400, r#"{"message":"tampered report signals"}"#);
            }
            if req.query_get("experiment_id") == Some("eq.rep1") {
                return ServerResponse::rows(&[]);
            }
            if req.query_get("experiment_id") == Some("eq.rep2")
                && req.query_get("token_address") == Some("eq.0xtoken")
            {
                return ServerResponse::rows(&[json!({
                    "created_at": "2026-01-01T00:00:00Z",
                    "metadata": {},
                    "reason": "r",
                    "token_address": "0xtoken"
                })]);
            }
            ServerResponse::rows(&[])
        }
        "/rest/v1/trades" => {
            if req.query_get("select")
                != Some("token_address,trade_direction,input_currency,input_amount,output_currency,output_amount,success,sold_cards")
                || req.query_get("limit") != Some("2000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered report trades"}"#);
            }
            if req.query_get("experiment_id") == Some("eq.rep2")
                && req.query_get("token_address") == Some("eq.0xtoken")
            {
                return ServerResponse::rows(&[json!({
                    "token_address": "0xtoken",
                    "trade_direction": "buy",
                    "input_currency": "BNB",
                    "input_amount": 0.1,
                    "output_currency": "TOKEN",
                    "output_amount": 10,
                    "success": true,
                    "sold_cards": 0
                })]);
            }
            ServerResponse::rows(&[])
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdBtcGateway::new(server.store());
    let row = gw.experiment_row("base").unwrap().expect("base row");
    assert_eq!(prop(&row, "experiment_name").js_to_string(), "Base");
    let nm = gw.experiment_name("rep1").unwrap().expect("name row");
    assert_eq!(prop(&nm, "experiment_name").js_to_string(), "Rep One");
    assert!(gw.experiment_name("missing").unwrap().is_none());
    let ev = gw.token_create_earliest("0xTOKEN").unwrap().expect("token create");
    assert_eq!(
        prop(&ev, "block_time").js_to_string(),
        "2026-01-01T00:00:00Z"
    );
    let lib_id = gw.strategy_library_get("pack-uuid", true).unwrap().expect("pack by id");
    assert_eq!(prop(&lib_id, "name").js_to_string(), "pack");
    let lib_name = gw.strategy_library_get("pack", false).unwrap().expect("pack by name");
    assert_eq!(prop(&lib_name, "version").js_to_string(), "2");
    assert!(gw.strategy_library_get("nope", false).unwrap().is_none());
    let st = gw.experiment_status("rep1").unwrap();
    assert_eq!(st.js_to_string(), "completed");
    let st_missing = gw.experiment_status("missing").unwrap();
    assert!(matches!(st_missing, JsVal::Undefined));

    // report reads with/without token filter.
    assert!(gw.report_signals("rep1", None).unwrap().is_empty());
    let sig_rows = gw.report_signals("rep2", Some("0xtoken")).unwrap();
    assert_eq!(sig_rows.len(), 1);
    assert_eq!(prop(&sig_rows[0], "token_address").js_to_string(), "0xtoken");
    assert!(gw.report_trades("rep1", None).unwrap().is_empty());
    let trade_rows = gw.report_trades("rep2", Some("0xtoken")).unwrap();
    assert_eq!(trade_rows.len(), 1);
    assert_eq!(prop(&trade_rows[0], "input_currency").js_to_string(), "BNB");

    // create_experiment writes one backtest experiment row via upsert onConflict id.
    let before = server.requests().len();
    let container = gw.create_experiment(&JsVal::object()).expect("create_experiment");
    let new_id = prop(&container, "id").js_to_string();
    assert_eq!(new_id.len(), 36, "uuid v4: {}", new_id);
    let reqs_now = server.requests();
    assert_eq!(reqs_now.len(), before + 1);
    let create_req = reqs_now.last().expect("create req");
    assert_eq!(create_req.method, "POST");
    assert_eq!(create_req.path, "/rest/v1/experiments");
    assert_eq!(create_req.query_get("on_conflict"), Some("id"));
    assert_eq!(create_req.query_get("select"), Some("*"));
    assert_eq!(
        create_req.header("prefer"),
        Some("resolution=merge-duplicates, return=representation")
    );
    assert_eq!(
        create_req.header("accept"),
        Some("application/vnd.pgrst.object+json")
    );
    let body = json_body(create_req);
    let obj = body.as_object().expect("object body");
    let keys: Vec<&str> = obj.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        vec![
            "id",
            "experiment_name",
            "experiment_description",
            "status",
            "config",
            "stats",
            "trading_mode",
            "strategy_type",
            "blockchain",
            "kline_type",
            "started_at",
            "stopped_at",
            "created_at",
            "updated_at"
        ]
    );
    assert_eq!(obj["id"].as_str(), Some(new_id.as_str()));
    assert_eq!(obj["experiment_name"], "Backtest Trading Experiment");
    assert_eq!(obj["experiment_description"], "Fourmeme backtest trading experiment");
    assert_eq!(obj["status"], "initializing");
    assert_eq!(obj["config"], json!({}));
    assert_eq!(obj["stats"], Value::Null);
    assert_eq!(obj["trading_mode"], "backtest");
    assert_eq!(obj["strategy_type"], "fourmeme_earlyreturn");
    assert_eq!(obj["blockchain"], "bsc");
    assert_eq!(obj["kline_type"], "1m");
    assert_eq!(obj["stopped_at"], Value::Null);
    assert!(obj["started_at"].as_str().unwrap().ends_with('Z'));
    assert!(obj["created_at"].as_str().unwrap().ends_with('Z'));
    assert!(obj["updated_at"].as_str().unwrap().ends_with('Z'));

    let reqs = server.requests();
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }
    let report_sig_req = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/strategy_signals" && r.query_get("experiment_id") == Some("eq.rep2"))
        .expect("rep2 signals req");
    assert_eq!(report_sig_req.query_get("token_address"), Some("eq.0xtoken"));
    let report_trade_req = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/trades" && r.query_get("experiment_id") == Some("eq.rep2"))
        .expect("rep2 trades req");
    assert_eq!(report_trade_req.query_get("token_address"), Some("eq.0xtoken"));

    // Tool-level report E2E via ProdBtcGateway (empty signals/trades).
    let work = tmp_dir("btc-report");
    let mut env = BtcEnv::with_gateway(
        work.clone(),
        fixed_clock(),
        Box::new(ProdBtcGateway::new(server.store())),
    );
    let args: Vec<String> = vec!["--report".into(), "rep1".into()];
    let code = run_backtest_token_case(&args, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("本次 Rep One（rep1）"), "{}", joined);
    assert!(joined.contains("（无 BUY 信号）"), "{}", joined);
    assert!(joined.contains("成交: 买 0 笔 0.0000 BNB / 卖 0 笔 0.0000 BNB → 净 +0.0000"), "{}", joined);
    let _ = fs::remove_dir_all(&work);
}

// ───────────────────────────── security / transport ─────────────────────────────

#[test]
fn safe_curl_config_0600_create_new_drop_and_no_argv_secret() {
    let req = HttpRequest {
        method: "GET".to_string(),
        url: "http://127.0.0.1:9/rest/v1/experiments?select=id".to_string(),
        headers: vec![
            ("apikey".to_string(), "super-secret-service-key".to_string()),
            (
                "Authorization".to_string(),
                "Bearer super-secret-service-key".to_string(),
            ),
        ],
        body: None,
        timeout_ms: 1000,
    };
    let cfg1 = write_curl_config_file(&req).expect("write curl config 1");
    let path1 = cfg1.path.clone();
    assert!(path1.exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(&path1)
            .expect("stat config file")
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(mode, 0o600, "curl config must be 0600");
    }
    let cfg_text = fs::read_to_string(&path1).expect("read config");
    assert!(cfg_text.contains("apikey: super-secret-service-key"));
    assert!(cfg_text.contains("Authorization: Bearer super-secret-service-key"));

    // create_new: distinct files on consecutive calls.
    let cfg2 = write_curl_config_file(&req).expect("write curl config 2");
    assert_ne!(cfg1.path, cfg2.path);

    // argv contains only `-K <path>`; secrets never appear in argv.
    let args = build_curl_args(&req, 1000, &path1.to_string_lossy());
    assert!(args.iter().any(|a| a == "-K"));
    assert!(args
        .iter()
        .any(|a| a == &path1.to_string_lossy().to_string()));
    for a in &args {
        assert!(
            !a.contains("super-secret-service-key"),
            "secret leaked into curl argv: {}",
            a
        );
    }
    // Drop removes the config file on every path.
    drop(cfg1);
    assert!(!path1.exists(), "config file not removed on drop");
    drop(cfg2);
}

#[test]
fn tamper_wrong_service_key_and_filter_are_rejected() {
    let server = FakePostgrest::start(|req| {
        if req.header("apikey") != Some(TEST_SERVICE_KEY) {
            return ServerResponse::json(401, r#"{"message":"Invalid API key"}"#);
        }
        if req.query_get("experiment_id") != Some("eq.exp1") {
            return ServerResponse::json(400, r#"{"message":"filter tampered"}"#);
        }
        ServerResponse::rows(&[json!({"id": "s1"})])
    });
    // Correct service key + filter succeeds.
    let mut ok_gw = ProdNoconvGateway::new(server.store());
    assert_eq!(ok_gw.trades_page("exp1", 0).unwrap().len(), 1);

    // Tampered key -> 401 mapped to Err (not silently empty/pass).
    let wrong = ProdStore::from_pairs(&[
        ("SUPABASE_URL", server.addr.as_str()),
        ("SUPABASE_SERVICE_KEY", "wrong-key"),
    ]);
    let mut bad_gw = ProdNoconvGateway::new(wrong);
    let err = bad_gw.trades_page("exp1", 0).unwrap_err();
    assert_eq!(err, "Invalid API key");

    // Tampered / mismatched filter -> server 400 -> Err (would fail if gateway
    // dropped or altered the experiment_id filter).
    let mut filtered_gw = ProdNoconvGateway::new(server.store());
    let err = filtered_gw.trades_page("other", 0).unwrap_err();
    assert_eq!(err, "filter tampered");

    // Missing service key: no request is spawned at all.
    let before = server.requests().len();
    let missing = ProdStore::from_pairs(&[("SUPABASE_URL", server.addr.as_str())]);
    let mut no_key_gw = ProdNoconvGateway::new(missing);
    let err = no_key_gw.trades_page("exp1", 0).unwrap_err();
    assert!(err.contains("SUPABASE_SERVICE_KEY 未设置"), "err={}", err);
    assert_eq!(server.requests().len(), before);
}

#[test]
fn curl_timeout_maps_to_error() {
    let server = FakePostgrest::start(|_| {
        std::thread::sleep(Duration::from_millis(1500));
        ServerResponse::rows(&[json!({"id": "late"})])
    });
    let cfg = SupabaseConfig {
        url: server.addr.clone(),
        service_key: "timeout-key".to_string(),
    };
    let store = PostgrestStore::new(cfg, Box::new(SafeCurlTransport::new())).with_timeout(200);
    let mut gw = ProdScanGateway::new(ProdStore::from_store(store));
    let t0 = Instant::now();
    let err = gw.fetch_experiments_page(0, 10).unwrap_err();
    assert!(
        err.contains("超时") || err.contains("curl"),
        "unexpected timeout error: {}",
        err
    );
    assert!(
        t0.elapsed() < Duration::from_secs(5),
        "timeout took too long: {:?}",
        t0.elapsed()
    );
}

// ───────────────────────────── JS query shape source lock ─────────────────────────────

#[test]
fn js_script_query_shapes_match_gateway_contracts() {
    let root = repo_root();
    let read = |rel: &str| fs::read_to_string(root.join(rel)).expect(rel);
    let btp = read("scripts/build-token-profiles.cjs");
    assert!(btp.contains(
        "block_time.gt.${cursor.bt},and(block_time.eq.${cursor.bt},token_address.gt.${cursor.addr})"
    ));
    assert!(btp.contains(
        "token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier"
    ));
    assert!(btp.contains("select('id,config').eq('id', expId)"));
    assert!(btp.contains("upsert(rows.slice(i, i + UPSERT_BATCH), { onConflict: 'token_address' })"));

    let cheat = read("scripts/cheat-detection/run.mjs");
    assert!(cheat.contains(
        "const TICK_COLS = 'block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token';"
    ));
    assert!(cheat.contains(".limit(PULL_LIMIT + 1)"));

    let build_set = read("scripts/buy-point/build-set.mjs");
    assert!(build_set.contains(
        "const TICK_COLS = 'id,block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token,token_address';"
    ));
    // DIV-M3-TOOLS-001: JS still queries the dropped `legs` column; Rust gateway
    // selects `definition` (v2 schema) — source lock documents the intentional gap.
    assert!(build_set.contains(".select('id,name,version,legs')"));

    let signals = read("scripts/buy-point/build-set-signals.cjs");
    assert!(signals.contains(".select('id', { count: 'exact' })"));
    assert!(signals.contains(".eq('signal_type', 'BUY')"));
    assert!(signals.contains(".limit(1);"));

    let noconv = read("scripts/tmp-noconv-tokens.cjs");
    assert!(noconv.contains("db.from('trades').select('*').eq('experiment_id', id)"));
    assert!(noconv.contains(".eq('action', 'buy').eq('executed', true)"));

    let scan = read("scripts/scan-unknown-factor-conditions.cjs");
    assert!(scan.contains(".select('id, experiment_name, status, config')"));
    assert!(scan.contains(".select('id, name, version, definition')"));

    let btc = read("scripts/backtest-token-case.cjs");
    assert!(btc.contains(".select('id,experiment_name,config').eq('id', SRC).limit(1)"));
    assert!(btc.contains(".limit(500)"));
    assert!(btc.contains(".limit(2000)"));

    let exp_types = read("scripts/tmp-noconv-exptypes.cjs");
    assert!(exp_types.contains(".select('id,experiment_name,config').eq('id', EXP).limit(1)"));
    let exp_window = read("scripts/tmp-mm-set-window.cjs");
    assert!(exp_window.contains("select('id,experiment_name,status,trading_mode,config')"));
    assert!(exp_window.contains("count: 'exact', head: true"));

    let golden = read("scripts/golden-dog-miss/run.mjs");
    assert!(golden.contains(
        "const TICK_COLS = 'token_address, trade_type, trader_address, sender_address, price_bnb, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform';"
    ));
    assert!(golden.contains(".select('config,status,stopped_at,experiment_name').eq('id', EXP).limit(1)"));
    assert!(golden.contains(".select('id,name,version,definition').limit(1)"));

    let scan_copy_js = read("scripts/scan-copy-trade-clusters.cjs");
    assert!(scan_copy_js.contains(
        "const COLS = 'id, token_address, trade_type, trader_address, sender_address, bnb_amount, block_number, block_time';"
    ));
    assert!(scan_copy_js.contains(".select(COLS).gt('id', lastId)"));

    let wallet_js = read("scripts/wallet-profiles/lib/data-fetcher.js");
    assert!(wallet_js.contains(
        "const SELECT_COLS = 'id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, received_at, tx_hash, price_outlier';"
    ));
    assert!(wallet_js.contains(".order('id', { ascending: false })"));
    let wallet_main = read("scripts/build-wallet-profiles.cjs");
    assert!(wallet_main.contains(".select('token_address,category,profile')"));
    assert!(wallet_main.contains(".upsert(batch, { onConflict: 'address' })"));

    let machine_js = read("scripts/build-machine-wallets-roster.cjs");
    assert!(machine_js.contains(".select('address,tags').order('address').limit(1000)"));
    assert!(machine_js.contains("q = q.gt('address', after)"));
}

// ───────────────────────────── golden-dog-miss ─────────────────────────────

#[test]
fn golden_dog_loopback_gateway_shapes() {
    let uuid = "12345678-1234-1234-1234-1234567890ab";
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.query_get("select") != Some("config,status,stopped_at,experiment_name")
                || req.query_get("id") != Some("eq.exp1")
                || req.query_get("limit") != Some("1")
            {
                return ServerResponse::json(400, r#"{"message":"tampered golden experiment"}"#);
            }
            ServerResponse::rows(&[json!({
                "config": {"strategyId": "pack1"},
                "status": "stopped",
                "stopped_at": null,
                "experiment_name": "G"
            })])
        }
        "/rest/v1/experiment_tokens" => {
            if req.query_get("select") != Some("token_address,token_symbol,platform,status,discovered_at")
                || req.query_get("experiment_id") != Some("eq.src1")
                || req.query_get("offset") != Some("1000")
                || req.query_get("limit") != Some("1000")
                || req.query_get("order").is_some()
            {
                return ServerResponse::json(400, r#"{"message":"tampered golden tokens"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa", "token_symbol": "A"})])
        }
        "/rest/v1/token_profiles" => {
            if req.query_get("select")
                != Some("token_address,category,peak_mcap_usd,max_change_percent,final_change_percent,classifier_version")
                || req.query_get("token_address") != Some("in.(0xaa,0xbb)")
            {
                return ServerResponse::json(400, r#"{"message":"tampered golden profiles"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa", "category": "normal"})])
        }
        "/rest/v1/wss_events" => {
            let kind = req.query_get("kind").unwrap_or("");
            let select = req.query_get("select").unwrap_or("");
            if kind == "eq.token_create" && select == "token_address,block_time,platform" {
                if req.query_all("block_time")
                    != vec!["gte.2026-01-01T00:00:00Z", "lte.2026-01-02T00:00:00Z"]
                    || req.query_get("offset") != Some("0")
                    || req.query_get("limit") != Some("1000")
                    || req.query_get("order").is_some()
                {
                    return ServerResponse::json(400, r#"{"message":"tampered golden window"}"#);
                }
                return ServerResponse::rows(&[json!({"token_address": "0xaa", "platform": "fourmeme"})]);
            }
            if kind == "eq.token_create"
                && select == "token_address,platform,payload,block_time"
            {
                if req.query_get("token_address") != Some("in.(0xaa,0xbb)")
                    || req.query_get("order") != Some("block_time.asc")
                    || req.query_get("offset") != Some("0")
                    || req.query_get("limit") != Some("1000")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered golden creates batch"}"#);
                }
                return ServerResponse::rows(&[json!({"token_address": "0xaa", "payload": {"symbol": "A"}})]);
            }
            if kind == "eq.graduation" && select == "token_address,block_time,payload" {
                if req.query_get("token_address") != Some("in.(0xaa,0xbb)")
                    || req.query_get("order") != Some("block_time.asc")
                    || req.query_get("offset") != Some("0")
                    || req.query_get("limit") != Some("1000")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered golden grads batch"}"#);
                }
                return ServerResponse::rows(&[json!({"token_address": "0xaa", "block_time": "2026-01-01T00:00:00Z"})]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected golden wss_events"}"#)
        }
        "/rest/v1/strategy_library" => {
            if req.query_get("select") != Some("id,name,version,definition")
                || req.query_get("limit") != Some("1")
            {
                return ServerResponse::json(400, r#"{"message":"tampered golden library"}"#);
            }
            if req.query_get("id") == Some(format!("eq.{}", uuid).as_str())
                || req.query_get("name") == Some("eq.pack")
            {
                return ServerResponse::rows(&[json!({
                    "id": uuid,
                    "name": "pack",
                    "version": 1,
                    "definition": {"buyLegs": [{"condition": "x"}]}
                })]);
            }
            ServerResponse::rows(&[])
        }
        "/rest/v1/strategy_signals" => {
            if req.query_get("select") != Some("token_address,metadata,reason,executed,created_at")
                || req.query_get("experiment_id") != Some("eq.exp1")
                || req.query_get("signal_type") != Some("eq.BUY")
                || req.query_get("order") != Some("created_at.asc")
                || req.query_get("offset") != Some("0")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered golden signals"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa", "created_at": "2026-01-01T00:00:00Z"})])
        }
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select") != Some(GOLDEN_DOG_TICK_COLS)
                || req.query_get("token_address") != Some("eq.0xaa")
                || req.query_get("offset") != Some("0")
                || req.query_get("limit") != Some("1000")
                || req.query_get("order").is_some()
            {
                return ServerResponse::json(400, r#"{"message":"tampered golden ticks"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa", "block_number": 1, "log_index": 0})])
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdGoldenDogGateway::new(server.store());
    let row = gw.experiment_row("exp1").unwrap().expect("golden exp row");
    assert_eq!(prop(&prop(&row, "config"), "strategyId").js_to_string(), "pack1");
    assert_eq!(gw.experiment_tokens_page("src1", 1000, 1000).unwrap().len(), 1);
    assert!(gw.token_profiles_batch(&[]).unwrap().is_empty());
    assert_eq!(
        gw.token_profiles_batch(&["0xaa".into(), "0xbb".into()])
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        gw.window_token_creates_page("2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", 0, 1000)
            .unwrap()
            .len(),
        1
    );
    assert!(gw.token_creates_batch(&[], 0, 1000).unwrap().is_empty());
    assert_eq!(
        gw.token_creates_batch(&["0xaa".into(), "0xbb".into()], 0, 1000)
            .unwrap()
            .len(),
        1
    );
    assert!(gw.graduations_batch(&[], 0, 1000).unwrap().is_empty());
    assert_eq!(
        gw.graduations_batch(&["0xaa".into(), "0xbb".into()], 0, 1000)
            .unwrap()
            .len(),
        1
    );
    let lib_uuid = gw.strategy_library_get(uuid).unwrap().expect("by uuid");
    assert_eq!(prop(&lib_uuid, "name").js_to_string(), "pack");
    let lib_name = gw.strategy_library_get("pack").unwrap().expect("by name");
    assert_eq!(prop(&lib_name, "id").js_to_string(), uuid);
    assert!(gw.strategy_library_get("missing").unwrap().is_none());
    assert_eq!(gw.signals_page("exp1", 0, 1000).unwrap().len(), 1);
    assert_eq!(gw.ticks_page("0xaa", 0, 1000).unwrap().len(), 1);

    let reqs = server.requests();
    assert_eq!(reqs.len(), 11, "reqs={:?}", reqs);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
    }
}

// ───────────────────────────── scan-copy-trade-clusters / wallet-profiles / machine roster ─────────────────────────────

#[test]
fn scan_copy_loopback_gateway_shapes() {
    let server = FakePostgrest::start(|req| {
        if req.path != "/rest/v1/wss_price_ticks"
            || req.query_get("select") != Some(COPY_SCAN_COLS)
            || req.query_get("order") != Some("id.asc")
            || req.query_get("limit") != Some("1000")
        {
            return ServerResponse::json(400, r#"{"message":"tampered scan-copy ticks"}"#);
        }
        match req.query_get("id") {
            Some("gt.0") => {
                if req.query_all("block_time")
                    != vec!["gte.2026-01-01T00:00:00.000Z"]
                {
                    return ServerResponse::json(400, r#"{"message":"probe must include block_time gte"}"#);
                }
                ServerResponse::rows(&[json!({"id": 1, "bnb_amount": 0.2})])
            }
            Some("gt.12345") => {
                if req.query_get("block_time").is_some() {
                    return ServerResponse::json(400, r#"{"message":"fallback must not filter block_time"}"#);
                }
                ServerResponse::rows(&[json!({"id": 12346, "bnb_amount": 0.3})])
            }
            Some("gt.99999") => ServerResponse::rows(&[]),
            _ => ServerResponse::json(400, r#"{"message":"unexpected after id"}"#),
        }
    });
    let mut gw = ProdCopyScanGateway::new(server.store());
    let probe = gw
        .fetch_ticks_page(0.0, Some("2026-01-01T00:00:00.000Z"), 1000)
        .unwrap();
    assert_eq!(probe.len(), 1);
    let next = gw.fetch_ticks_page(12345.0, None, 1000).unwrap();
    assert_eq!(prop(&next[0], "id").js_to_string(), "12346");
    assert!(gw.fetch_ticks_page(99999.0, None, 1000).unwrap().is_empty());
    let reqs = server.requests();
    assert_eq!(reqs.len(), 3);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }
}

#[test]
fn wallet_profiles_loopback_gateway_shapes() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select") == Some("id")
                && req.query_get("order") == Some("id.desc")
                && req.query_get("limit") == Some("1")
            {
                if req.query_get("gt").is_some() {
                    return ServerResponse::json(400, r#"{"message":"unexpected max tick filter"}"#);
                }
                return ServerResponse::rows(&[json!({"id": 123})]);
            }
            if req.query_get("select") != Some(WALLET_TICK_COLS)
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered wallet ticks"}"#);
            }
            if let Some(id) = req.query_get("id") {
                if id != "gt.42" {
                    return ServerResponse::json(400, r#"{"message":"tampered after id"}"#);
                }
            }
            ServerResponse::rows(&[json!({"id": 43, "token_address": "0xaa"})])
        }
        "/rest/v1/token_profiles" => {
            if req.query_get("select") != Some("token_address,category,profile")
                || req.query_get("token_address") != Some("in.(0xaa,0xbb)")
            {
                return ServerResponse::json(400, r#"{"message":"tampered token profiles"}"#);
            }
            ServerResponse::rows(&[json!({"token_address": "0xaa", "category": "normal", "profile": {}})])
        }
        "/rest/v1/wallet_offline_profiles" => {
            if req.method != "POST"
                || req.query_get("on_conflict") != Some("address")
                || !req.header("prefer").unwrap_or("").contains("resolution=merge-duplicates")
            {
                return ServerResponse::json(400, r#"{"message":"tampered wallet upsert"}"#);
            }
            ServerResponse::json(201, "[]")
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdWalletProfileGateway::new(server.store());
    let page0 = gw.fetch_ticks_page_after(None).unwrap();
    assert_eq!(page0.len(), 1);
    let page1 = gw.fetch_ticks_page_after(Some(42.0)).unwrap();
    assert_eq!(page1.len(), 1);
    let max_id = gw.fetch_max_tick_id().unwrap();
    assert_eq!(max_id, Some(123.0));
    assert!(gw.query_token_profiles_batch(&[]).unwrap().is_empty());
    let profs = gw
        .query_token_profiles_batch(&["0xaa".into(), "0xbb".into()])
        .unwrap();
    assert_eq!(profs.len(), 1);
    let rows = vec![JsVal::object_pairs([
        ("address", JsVal::str("0xaa")),
        ("profile", JsVal::object()),
    ])];
    gw.upsert_wallet_profiles_batch(&rows).unwrap();

    let reqs = server.requests();
    assert_eq!(reqs.len(), 5, "reqs={:?}", reqs);
    assert!(reqs[0].query_get("id").is_none());
    assert_eq!(reqs[1].query_get("id"), Some("gt.42"));
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }
    let empty_max = FakePostgrest::start(|_| ServerResponse::rows(&[]));
    let mut gw = ProdWalletProfileGateway::new(empty_max.store());
    assert!(gw.fetch_max_tick_id().unwrap().is_none());
}

#[test]
fn machine_roster_loopback_gateway_and_tool_e2e() {
    let server = FakePostgrest::start(|req| {
        if req.path != "/rest/v1/gmgn_wallet_profiles"
            || req.query_get("select") != Some("address,tags")
            || req.query_get("order") != Some("address.asc")
            || req.query_get("limit") != Some("1000")
        {
            return ServerResponse::json(400, r#"{"message":"tampered machine roster page"}"#);
        }
        match req.query_get("address") {
            None => ServerResponse::rows(&[
                json!({"address": "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "tags": ["arbitrager"]}),
                json!({"address": "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "tags": ["sandwich_bot"]}),
            ]),
            Some("gt.0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb") => {
                ServerResponse::rows(&[json!({"address": "0xcccccccccccccccccccccccccccccccccccccccc", "tags": ["retail"]})])
            }
            _ => ServerResponse::json(400, r#"{"message":"tampered address cursor"}"#),
        }
    });
    let mut gw = ProdMachineRosterGateway::new(server.store());
    let p0 = gw.profiles_page(None, 1000).unwrap();
    assert_eq!(p0.len(), 2);
    let p1 = gw
        .profiles_page(Some("0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"), 1000)
        .unwrap();
    assert_eq!(p1.len(), 1);

    // Tool-level E2E: one page (2 rows) -> writes roster with 2 machine wallets.
    let work = tmp_dir("machine-roster");
    fs::create_dir_all(work.join("config").join("rosters")).expect("roster dir");
    let mut env = MachineRosterEnv::with_gateway(
        work.clone(),
        fixed_clock(),
        Box::new(ProdMachineRosterGateway::new(server.store())),
    );
    let args: Vec<String> = vec!["--write".into(), "--date".into(), "2026-12-25".into()];
    let code = run_build_machine_wallets_roster(&args, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let roster_path = work
        .clone()
        .join("config")
        .join("rosters")
        .join("machine-wallets.json");
    let text = fs::read_to_string(&roster_path).expect("roster file written");
    let doc: Value = serde_json::from_str(&text).expect("roster json");
    let wallets: Vec<&str> = doc["wallets"]
        .as_array()
        .expect("wallets array")
        .iter()
        .map(|v| v.as_str().unwrap_or(""))
        .collect();
    assert_eq!(
        wallets,
        vec![
            "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        ]
    );
    for r in server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
    }
    let _ = fs::remove_dir_all(&work);
}

// ───────────────────────────── GMGN tools (DB half) ─────────────────────────────

struct FakeGmgnSleeper;
impl GmgnSleeper for FakeGmgnSleeper {
    fn sleep_ms(&mut self, _ms: f64) {}
}

fn gmgn_api_stub() -> GmgnClient {
    GmgnClient::new(
        DEFAULT_BASE_URL,
        "test-key".to_string(),
        15000,
        Box::new(UnavailableGmgnTransport),
        fixed_clock(),
        Box::new(FakeGmgnSleeper),
        Box::new(SystemUuid::new()),
    )
}

#[test]
fn gmgn_profiles_loopback_gateway_and_dry_run_tool_e2e() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select")
                != Some("id,token_address,sender_address,trader_address,bnb_amount")
                || req.query_get("trade_type") != Some("in.(buy,sell)")
                || req.query_get("bnb_amount") != Some("gte.0.01")
                || req.query_get("order") != Some("id.asc")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered gmgn ticks page"}"#);
            }
            let ids = req.query_all("id");
            if ids.is_empty() {
                if !req.query_get("block_time").unwrap_or("").starts_with("gt.") {
                    return ServerResponse::json(400, r#"{"message":"expected since block_time gt"}"#);
                }
                return ServerResponse::rows(&[
                    json!({"id": 1, "token_address": "0xaa", "sender_address": "0x1111111111111111111111111111111111111111", "trade_type": "buy", "bnb_amount": 0.5}),
                    json!({"id": 2, "token_address": "0xbb", "sender_address": "0x2222222222222222222222222222222222222222", "trade_type": "sell", "bnb_amount": 0.2}),
                ]);
            }
            if ids == vec!["gte.100", "gt.1"] {
                return ServerResponse::rows(&[json!({
                    "id": 2,
                    "token_address": "0xbb",
                    "trader_address": "0x2222222222222222222222222222222222222222",
                    "trade_type": "sell",
                    "bnb_amount": 0.2
                })]);
            }
            ServerResponse::rows(&[])
        }
        "/rest/v1/gmgn_wallet_profiles" => {
            if req.method == "POST" {
                if req.query_get("on_conflict") != Some("address")
                    || !req.header("prefer").unwrap_or("").contains("resolution=merge-duplicates")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered gmgn upsert"}"#);
                }
                return ServerResponse::json(201, "[]");
            }
            if req.query_get("select") == Some("buy_count") && req.query_get("limit") == Some("1") {
                return ServerResponse::rows(&[json!({"buy_count": 1})]);
            }
            if req.query_get("select") == Some("address,fetched_at,fetch_count")
                && req.query_get("address") == Some("in.(0xaa,0xbb)")
            {
                return ServerResponse::rows(&[json!({"address": "0xaa", "fetched_at": "2026-01-01T00:00:00Z", "fetch_count": 1})]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected gmgn profiles query"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdGmgnProfilesGateway::new(server.store());
    let probe = gw.probe_table().unwrap();
    assert_eq!(probe.len(), 1);
    let q1 = ProfilesTicksQuery {
        since_id: 0.0,
        since_iso: "2026-01-01T00:00:00.000Z".to_string(),
        after_id: None,
        min_bnb: 0.01,
        page_size: 1000,
    };
    let page = gw.ticks_page(&q1).unwrap();
    assert_eq!(page.len(), 2);
    let q2 = ProfilesTicksQuery {
        since_id: 100.0,
        since_iso: "2026-01-01T00:00:00.000Z".to_string(),
        after_id: Some(1.0),
        min_bnb: 0.01,
        page_size: 1000,
    };
    let page2 = gw.ticks_page(&q2).unwrap();
    assert_eq!(page2.len(), 1);
    let existing = gw.existing_profiles(&["0xaa".into(), "0xbb".into()]).unwrap();
    assert_eq!(existing.len(), 1);
    assert!(gw.existing_profiles(&[]).unwrap().is_empty());
    gw.upsert_profiles(&[JsVal::object_pairs([
        ("address", JsVal::str("0xaa")),
        ("fetch_count", JsVal::Number(1.0)),
    ])])
    .unwrap();
    let reqs = server.requests();
    // q2 carries both gte id=100 and gt id=1.
    let q2_req = &reqs[2];
    assert_eq!(q2_req.query_all("id"), vec!["gte.100", "gt.1"]);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }

    // Tool dry-run E2E (no --commit -> no probe/API calls; loopback DB only).
    let work = tmp_dir("gmgn-profiles-tool");
    let mut env = GmgnProfilesEnv {
        clock: fixed_clock(),
        sleeper: Box::new(FakeGmgnSleeper),
        gateway: Box::new(ProdGmgnProfilesGateway::new(server.store())),
        api: Box::new(gmgn_api_stub()),
        gmgn_api_key: Some("test-key".to_string()),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let args: Vec<String> = vec![
        "--days".into(),
        "14".into(),
        "--min-bnb".into(),
        "0.01".into(),
        "--limit".into(),
        "100".into(),
    ];
    let code = run_build_gmgn_wallet_profiles_with_args(&args, &mut env);
    assert_eq!(code, 0, "stdout={} stderr={}", env.stdout, env.stderr);
    assert!(env.stdout.contains("[dry-run] 到此为止"), "{}", env.stdout);
    assert!(env.api_calls.is_empty(), "dry-run must not call GMGN API");
    assert_eq!(env.sleeps, vec![200.0]);
    let _ = fs::remove_dir_all(&work);
}

#[test]
fn gmgn_forensics_loopback_gateway_and_tool_e2e() {
    let token = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/wss_events" => {
            if req.query_get("select") != Some("kind,block_time,payload,platform")
                || req.query_get("token_address") != Some(format!("eq.{}", token).as_str())
                || req.query_get("limit") != Some("10")
            {
                return ServerResponse::json(400, r#"{"message":"tampered forensics events"}"#);
            }
            ServerResponse::rows(&[json!({
                "kind": "token_create",
                "block_time": "2026-01-01T00:00:00.000Z",
                "payload": {"name": "TokenX", "symbol": "TX", "creator": "0x1111111111111111111111111111111111111111"},
                "platform": "fourmeme"
            })])
        }
        "/rest/v1/wss_price_ticks" => {
            if req.query_get("select")
                != Some("block_time,trade_type,sender_address,trader_address,bnb_amount,price_bnb")
                || req.query_get("token_address") != Some(format!("eq.{}", token).as_str())
                || req.query_get("order") != Some("block_time.asc")
                || req.query_get("offset") != Some("0")
                || req.query_get("limit") != Some("1000")
            {
                return ServerResponse::json(400, r#"{"message":"tampered forensics ticks"}"#);
            }
            ServerResponse::rows(&[
                json!({
                    "block_time": "2026-01-01T00:00:01.000Z",
                    "trade_type": "buy",
                    "sender_address": "0x1111111111111111111111111111111111111111",
                    "trader_address": "0x1111111111111111111111111111111111111111",
                    "bnb_amount": 0.5,
                    "price_bnb": 0.01
                }),
                json!({
                    "block_time": "2026-01-01T00:00:02.000Z",
                    "trade_type": "sell",
                    "sender_address": "0x2222222222222222222222222222222222222222",
                    "trader_address": "0x2222222222222222222222222222222222222222",
                    "bnb_amount": 0.2,
                    "price_bnb": 0.012
                }),
            ])
        }
        "/rest/v1/gmgn_wallet_profiles" => {
            if req.method == "POST" {
                if req.query_get("on_conflict") != Some("address") {
                    return ServerResponse::json(400, r#"{"message":"tampered forensics upsert"}"#);
                }
                return ServerResponse::json(201, "[]");
            }
            if req.query_get("select")
                == Some("address,tags,created_at_sec,token_num,realized_profit,winrate,last_active_sec")
            {
                if req.query_get("address")
                    != Some("in.(0x1111111111111111111111111111111111111111,0x2222222222222222222222222222222222222222)")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered profiles batch"}"#);
                }
                return ServerResponse::rows(&[json!({
                    "address": "0x1111111111111111111111111111111111111111",
                    "tags": ["smart"],
                    "created_at_sec": 1700000000,
                    "token_num": 3,
                    "realized_profit": 0.4,
                    "winrate": 0.66,
                    "last_active_sec": 1767225600
                })]);
            }
            ServerResponse::json(400, r#"{"message":"unexpected profiles query"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let mut gw = ProdGmgnForensicsGateway::new(server.store());
    assert_eq!(gw.events(token).unwrap().len(), 1);
    assert_eq!(gw.ticks_page(token, 0, 999).unwrap().len(), 2);
    let profs = gw
        .profiles_batch(&[
            "0x1111111111111111111111111111111111111111".to_string(),
            "0x2222222222222222222222222222222222222222".to_string(),
        ])
        .unwrap();
    assert_eq!(profs.len(), 1);
    assert!(gw.profiles_batch(&[]).unwrap().is_empty());
    gw.upsert_profile(&JsVal::object_pairs([
        ("address", JsVal::str("0x1111111111111111111111111111111111111111")),
        ("tags", JsVal::array(vec![JsVal::str("smart")])),
    ]))
    .unwrap();

    // Tool E2E without --fetch-miss -> DB only, zero API calls, exit 0.
    let mut env = GmgnForensicsEnv {
        clock: fixed_clock(),
        sleeper: Box::new(FakeGmgnSleeper),
        gateway: Box::new(ProdGmgnForensicsGateway::new(server.store())),
        api: Box::new(gmgn_api_stub()),
        stdout: String::new(),
        stderr: String::new(),
        sleeps: Vec::new(),
        api_calls: Vec::new(),
    };
    let args: Vec<String> = vec!["--token".into(), token.into()];
    let code = run_gmgn_token_forensics(&args, &mut env);
    assert_eq!(code, 0, "stdout={} stderr={}", env.stdout, env.stderr);
    assert!(env.stdout.contains("票：TokenX(TX) fourmeme 创建"), "{}", env.stdout);
    assert!(env.stdout.contains("== 盘面 == 2 笔"), "{}", env.stdout);
    assert!(env.stdout.contains("== 参与者 == 2 钱包"), "{}", env.stdout);
    assert!(env.api_calls.is_empty(), "no --fetch-miss must not call GMGN API");
    for r in server.requests() {
        assert_service_auth(&r, TEST_SERVICE_KEY);
    }
}

// ───────────────────────────── CLI binary loopback E2E ─────────────────────────────

#[test]
fn cli_binary_scan_unknown_factors_loopback_and_missing_env() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => ServerResponse::rows(&[json!({
            "id": "e1",
            "experiment_name": "E1",
            "status": "stopped",
            "config": {}
        })]),
        "/rest/v1/strategy_library" => ServerResponse::rows(&[json!({
            "id": "p1",
            "name": "pack",
            "version": 1,
            "definition": {"buyLegs": [], "sellLegs": []}
        })]),
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let work = tmp_dir("cli-scan");
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["scan-unknown-factors"])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env_remove("SUPABASE_ANON_KEY")
        .output()
        .expect("spawn richer-cli scan");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("experiments: 1 行"), "{}", stdout);
    assert!(stdout.contains("strategy_library: 1 策略包"), "{}", stdout);
    assert!(stdout.contains("全部条件字段干净"), "{}", stdout);
    assert!(!stdout.contains(TEST_SERVICE_KEY) && !stderr.contains(TEST_SERVICE_KEY));
    let reqs = server.requests();
    assert_eq!(reqs.len(), 2);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }

    // Missing env -> fail loud with clear message, zero HTTP request.
    let work_missing = tmp_dir("cli-scan-missing");
    let before = server.requests().len();
    let out_missing = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["scan-unknown-factors"])
        .current_dir(&work_missing)
        .env_remove("SUPABASE_URL")
        .env_remove("SUPABASE_SERVICE_KEY")
        .env_remove("SUPABASE_ANON_KEY")
        .output()
        .expect("spawn richer-cli scan missing env");
    let stderr_missing = String::from_utf8_lossy(&out_missing.stderr).to_string();
    assert_eq!(out_missing.status.code(), Some(1), "stderr={}", stderr_missing);
    assert!(stderr_missing.contains("数据库配置错误"), "{}", stderr_missing);
    assert!(stderr_missing.contains("SUPABASE_URL 未设置"), "{}", stderr_missing);
    assert_eq!(server.requests().len(), before);
    let _ = fs::remove_dir_all(&work);
    let _ = fs::remove_dir_all(&work_missing);
}

#[test]
fn cli_binary_exp_types_loopback_exit_codes() {
    let server = FakePostgrest::start(|req| {
        if req.path != "/rest/v1/experiments"
            || req.query_get("select") != Some("id,experiment_name,config")
            || req.query_get("limit") != Some("1")
        {
            return ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#);
        }
        match req.query_get("id") {
            Some("eq.exp-2") => ServerResponse::rows(&[json!({
                "id": "exp-2",
                "experiment_name": "E2",
                "config": {"pointTypes": {"active": {"normal": true}}}
            })]),
            _ => ServerResponse::rows(&[]),
        }
    });
    let row_v = richer_cli::tools_json::parse_ordered(
        r#"{"id":"exp-2","experiment_name":"E2","config":{"pointTypes":{"active":{"normal":true}}}}"#,
    )
    .unwrap();
    let cfg_v = prop(&row_v, "config");
    let pt_v = prop(&cfg_v, "pointTypes");
    let ov = richer_strategy::strategy::point_type::resolve_point_type_override(&pt_v).unwrap();
    let eff = richer_strategy::strategy::point_type::effective_point_type_active(ov.as_ref());
    let mut want: Vec<String> = eff
        .entries()
        .iter()
        .filter(|(k, _)| {
            richer_strategy::strategy::point_type::active_lookup(&eff, k) == Some(true)
        })
        .map(|(k, _)| k.clone())
        .collect();
    want.sort();
    let work = tmp_dir("cli-exptypes");
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["exp-types", "exp-2", &want.join(",")])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .output()
        .expect("spawn richer-cli exp-types");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(
        stdout.contains("EXP_POINTTYPES id=exp-2 name=E2 source=override PT=PT"),
        "{}",
        stdout
    );

    // Mismatch -> exit 8.
    let out_bad = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["exp-types", "exp-2", "normal,not_a_type"])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .output()
        .expect("spawn richer-cli exp-types mismatch");
    assert_eq!(out_bad.status.code(), Some(8));

    // Missing row -> exit 4.
    let out_missing = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["exp-types", "nope", "normal"])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .output()
        .expect("spawn richer-cli exp-types missing");
    assert_eq!(out_missing.status.code(), Some(4));
    assert!(String::from_utf8_lossy(&out_missing.stderr).contains("EXP_MISSING null"));
    let reqs = server.requests();
    assert!(reqs.len() >= 3);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }
    let _ = fs::remove_dir_all(&work);
}

#[test]
fn cli_binary_backtest_token_case_report_loopback() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => ServerResponse::rows(&[json!({
            "experiment_name": "Rep One"
        })]),
        "/rest/v1/strategy_signals" => ServerResponse::rows(&[]),
        "/rest/v1/trades" => ServerResponse::rows(&[]),
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let work = tmp_dir("cli-btc-report");
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["backtest-token-case", "--report", "rep1"])
        .current_dir(&work)
        .env("RJ_ROOT", &work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .output()
        .expect("spawn richer-cli btc report");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("本次 Rep One（rep1）"), "{}", stdout);
    assert!(stdout.contains("（无 BUY 信号）"), "{}", stdout);
    assert!(stdout.contains("成交: 买 0 笔 0.0000 BNB / 卖 0 笔 0.0000 BNB → 净 +0.0000"), "{}", stdout);
    let reqs = server.requests();
    assert_eq!(reqs.len(), 3, "reqs={:?}", reqs);
    for r in &reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
    }
    let sig_req = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/strategy_signals")
        .expect("signals req");
    assert_eq!(sig_req.query_get("experiment_id"), Some("eq.rep1"));
    assert_eq!(sig_req.query_get("signal_type"), Some("eq.BUY"));
    let trade_req = reqs
        .iter()
        .find(|r| r.path == "/rest/v1/trades")
        .expect("trades req");
    assert_eq!(trade_req.query_get("experiment_id"), Some("eq.rep1"));
    let _ = fs::remove_dir_all(&work);
}
