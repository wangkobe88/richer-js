//! M3 write-gateway loopback E2E tests (clone / strategy repo / btc create /
//! N2 / N6 / N8). Zero real DB / external network: real `ProdStore` ->
//! `PostgrestStore` -> safe `curl -K` transport against a loopback fake
//! PostgREST server.

mod support;

use std::fs;
use std::path::PathBuf;
use std::process::Command;
use std::rc::Rc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use richer_analysis::jsutil::prop;
use richer_analysis::strategy_library::StrategyLibraryRepo;
use richer_cli::backtest_token_case::BtcGateway;
use richer_cli::build_token_profiles::{
    run_with_opts as run_build_token_profiles, BuildEnv, TokenProfileGateway,
};
use richer_cli::clone_experiment::{run_clone_experiment, CloneEnv};
use richer_cli::exp_tools::{run_exp_window, ExpWindowEnv};
use richer_cli::prod_gateways::{
    ProdBtcGateway, ProdCloneGateway, ProdExpWindowGateway, ProdStrategyLibraryRepo, ProdStore,
};
use richer_cli::strategy_tools::{deploy_pack, StrategyToolEnv};
use richer_core::{Clock, FixedClock};
use richer_strategy::JsVal;
use serde_json::{json, Value};
use support::{assert_service_auth, FakePostgrest, RecordedRequest, ServerResponse, TEST_SERVICE_KEY};

static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn tmp_dir(tag: &str) -> PathBuf {
    let seq = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let p = std::env::temp_dir().join(format!(
        "richer-m3-write-{}-{}-{}",
        tag,
        std::process::id(),
        seq
    ));
    fs::create_dir_all(&p).expect("create temp dir");
    p
}

fn fixed_clock() -> Rc<dyn Clock> {
    Rc::new(FixedClock::new(1_767_225_600_000.0))
}

fn json_body(req: &RecordedRequest) -> Value {
    serde_json::from_str(req.body.as_deref().unwrap_or("null")).expect("request body json")
}

fn all_requests_auth(reqs: &[RecordedRequest]) {
    for r in reqs {
        assert_service_auth(r, TEST_SERVICE_KEY);
        assert!(!r.path.contains(TEST_SERVICE_KEY));
        assert!(r
            .query
            .iter()
            .all(|(k, v)| !k.contains(TEST_SERVICE_KEY) && !v.contains(TEST_SERVICE_KEY)));
        assert!(!r.body.as_deref().unwrap_or("").contains(TEST_SERVICE_KEY));
    }
}

// ───────────────────────────── clone-experiment ─────────────────────────────

fn clone_base_row() -> Value {
    json!({
        "id": "src",
        "experiment_name": "BaseExp",
        "experiment_description": "base desc",
        "status": "stopped",
        "trading_mode": "backtest",
        "strategy_type": "fourmeme_earlyreturn",
        "blockchain": "bsc",
        "kline_type": "1m",
        "config": {
            "platform": "fourmeme",
            "backtest": {
                "startTime": "2026-01-01T00:00:00.000Z",
                "endTime": "2026-01-02T00:00:00.000Z",
                "signalGateReal": true
            },
            "strategyId": "pack-uuid",
            "strategiesConfig": {
                "buyStrategies": [{"condition": "old"}],
                "sellStrategies": [{"condition": "old"}],
                "libraryRefs": [{"id": "old"}],
                "keepMe": true
            },
            "fourmemeWs": {
                "cheatCheck": {"enabled": true, "gate": {"awaitMs": 1000}},
                "buyPointCheck": {"enabled": true, "factorCheck": {"enabled": true}},
                "other": "keep"
            },
            "stallClose": {"enabled": true},
            "burstCooldown": {},
            "pointTypes": {"active": {"normal": true}}
        }
    })
}

fn clone_pack_row() -> Value {
    json!({
        "id": "pack-uuid",
        "name": "newpack",
        "version": 4,
        "definition": {
            "buyLegs": [{"priority": 1, "condition": "tokenAgeSec >= 15"}],
            "sellLegs": [{"priority": 0, "condition": "profitPercent > 100", "cards": 1}],
            "modules": {"pointType": "v1", "cheatCheck": "v2"}
        }
    })
}

#[test]
fn clone_loopback_dry_then_commit_insert_shape() {
    let base = clone_base_row();
    let pack = clone_pack_row();
    let base_for_h = base.clone();
    let pack_for_h = pack.clone();
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method == "GET"
                && req.query_get("select") == Some("*")
                && req.query_get("id") == Some("eq.src")
                && req.query_get("limit") == Some("1")
                && req.header("accept-profile") == Some("public")
            {
                return ServerResponse::rows(&[base_for_h.clone()]);
            }
            if req.method == "POST" && req.query_get("select").is_none() && req.query_get("on_conflict").is_none() {
                let body = json_body(req);
                if body.get("id").and_then(Value::as_str) != Some("new-exp-id")
                    || body.get("experiment_name").and_then(Value::as_str) != Some("clone-name")
                    || body.get("status").and_then(Value::as_str) != Some("stopped")
                    || body.get("trading_mode").and_then(Value::as_str) != Some("backtest")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered insert row"}"#);
                }
                return ServerResponse::json(201, "");
            }
            ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#)
        }
        "/rest/v1/strategy_library" => {
            if req.query_get("select") == Some("id,name,version,definition")
                && req.query_get("limit") == Some("1")
            {
                if req.query_get("name") == Some("eq.newpack") {
                    return ServerResponse::rows(&[pack_for_h.clone()]);
                }
                return ServerResponse::json(400, r#"{"message":"tampered pack name query"}"#);
            }
            if req.query_get("select") == Some("name,version,definition")
                && req.query_get("id") == Some("eq.pack-uuid")
                && req.header("accept") == Some("application/vnd.pgrst.object+json")
            {
                // `.single()` Accept object response.
                return ServerResponse::json(200, pack_for_h.to_string());
            }
            ServerResponse::json(400, r#"{"message":"tampered strategy_library query"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });

    let root = tmp_dir("clone");
    // dry-run: zero writes.
    let mut dry_env = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: Some("new-exp-id".to_string()),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args_dry: Vec<String> = [
        "--src", "src", "--name", "clone-name", "--pack", "newpack", "--dry",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code = run_clone_experiment(&args_dry, &mut dry_env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", dry_env.logs, dry_env.stderr);
    assert!(dry_env.logs.iter().any(|l| l == "[dry] 未写库"));
    assert!(!dry_env.logs.iter().any(|l| l.starts_with("NEW_ID=")));
    let reqs_dry = server.requests();
    assert_eq!(reqs_dry.len(), 3, "dry-run = base + pack name + referenced pack only");
    assert!(reqs_dry.iter().all(|r| r.method == "GET"));
    all_requests_auth(&reqs_dry);
    assert_eq!(reqs_dry[0].path, "/rest/v1/experiments");
    assert_eq!(reqs_dry[1].path, "/rest/v1/strategy_library");
    assert_eq!(reqs_dry[1].query_get("name"), Some("eq.newpack"));
    assert_eq!(reqs_dry[2].path, "/rest/v1/strategy_library");
    assert_eq!(reqs_dry[2].query_get("id"), Some("eq.pack-uuid"));

    // commit: insert new experiment row only (no engine start / no update).
    let mut env = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: Some("new-exp-id".to_string()),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args_commit: Vec<String> = [
        "--src", "src", "--name", "clone-name", "--pack", "newpack",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code = run_clone_experiment(&args_commit, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.logs.iter().any(|l| l == "NEW_ID=new-exp-id"), "{:?}", env.logs);
    let reqs = server.requests();
    assert_eq!(reqs.len(), 7, "dry (3 GET) + commit (3 GET + 1 POST)");
    let commit_reqs = &reqs[3..];
    assert_eq!(
        commit_reqs.iter().map(|r| r.method.as_str()).collect::<Vec<_>>(),
        vec!["GET", "GET", "GET", "POST"]
    );
    let post = commit_reqs.last().expect("insert request");
    assert_eq!(post.method, "POST");
    assert_eq!(post.path, "/rest/v1/experiments");
    assert_eq!(post.query_get("select"), None);
    assert_eq!(post.query_get("on_conflict"), None);
    assert_eq!(post.header("prefer"), None);
    assert_eq!(post.header("content-profile"), Some("public"));
    all_requests_auth(&reqs);
    let body = json_body(post);
    let obj = body.as_object().expect("insert body object");
    let keys: Vec<&str> = obj.keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        vec![
            "id",
            "experiment_name",
            "experiment_description",
            "trading_mode",
            "strategy_type",
            "blockchain",
            "kline_type",
            "status",
            "config"
        ]
    );
    assert_eq!(obj["id"], "new-exp-id");
    assert_eq!(obj["experiment_name"], "clone-name");
    let desc = obj["experiment_description"].as_str().expect("desc");
    assert!(desc.starts_with("克隆自 BaseExp（src）"), "{}", desc);
    assert!(desc.contains("策略包引用/归包键剥离"), "{}", desc);
    assert_eq!(obj["trading_mode"], "backtest");
    assert_eq!(obj["strategy_type"], "fourmeme_earlyreturn");
    assert_eq!(obj["blockchain"], "bsc");
    assert_eq!(obj["kline_type"], "1m");
    assert_eq!(obj["status"], "stopped");
    let cfg = &obj["config"];
    assert_eq!(cfg["strategyId"], "pack-uuid");
    assert_eq!(cfg["name"], "clone-name");
    assert_eq!(cfg["platform"], "fourmeme");
    // pack-owned keys stripped
    assert!(cfg.get("stallClose").is_none(), "cfg={}", cfg);
    assert!(cfg.get("burstCooldown").is_none(), "cfg={}", cfg);
    let ws = &cfg["fourmemeWs"];
    assert!(ws["cheatCheck"].get("enabled").is_none(), "ws={}", ws);
    assert!(ws["buyPointCheck"].get("enabled").is_none(), "ws={}", ws);
    assert!(ws["buyPointCheck"]
        .get("factorCheck")
        .and_then(|v| v.get("enabled"))
        .is_none());
    assert_eq!(ws["other"], "keep");
    // legacy strategies stripped
    let sc = &cfg["strategiesConfig"];
    assert!(sc.get("buyStrategies").is_none());
    assert!(sc.get("sellStrategies").is_none());
    assert!(sc.get("libraryRefs").is_none());
    assert_eq!(sc["keepMe"], true);
    // backtest window preserved
    assert_eq!(cfg["backtest"]["startTime"], "2026-01-01T00:00:00.000Z");
    assert_eq!(cfg["backtest"]["endTime"], "2026-01-02T00:00:00.000Z");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn clone_loopback_live_executor_and_reuse_wallet() {
    let pack = json!({
        "id": "pack-uuid",
        "name": "newpack",
        "version": 4,
        "definition": {
            "buyLegs": [{"priority": 1, "condition": "tokenAgeSec >= 15"}],
            "sellLegs": [{"priority": 0, "condition": "profitPercent > 100", "cards": 1}],
            "modules": {"pointType": "v1"}
        }
    });
    let server = FakePostgrest::start({
        let pack = pack.clone();
        move |req| match req.path.as_str() {
            "/rest/v1/experiments" => {
                if req.method == "GET"
                    && req.query_get("select") == Some("*")
                    && req.query_get("id") == Some("eq.src")
                {
                    return ServerResponse::rows(&[json!({
                        "id": "src",
                        "experiment_name": "VirtBase",
                        "trading_mode": "virtual",
                        "strategy_type": "fourmeme_earlyreturn",
                        "blockchain": "bsc",
                        "kline_type": "1m",
                        "config": {
                            "platform": "fourmeme",
                            "strategyId": "pack-uuid",
                            "fourmemeWs": {"cheatCheck": {"settleDelayMs": 1000}},
                            "pointTypes": {"active": {"normal": true}}
                        }
                    })]);
                }
                if req.method == "GET"
                    && req.query_get("select") == Some("config")
                    && req.query_get("id") == Some("eq.src2")
                    && req.query_get("limit") == Some("1")
                {
                    return ServerResponse::rows(&[json!({
                        "config": {"wallet": {"address": "0xdef", "privateKey": "0xSECRETKEY"}}
                    })]);
                }
                ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#)
            }
            "/rest/v1/executors" => {
                if req.method == "GET"
                    && req.query_get("select") == Some("name,address,blockchain")
                    && req.query_get("id") == Some("eq.exec1")
                    && req.header("accept") == Some("application/vnd.pgrst.object+json")
                {
                    return ServerResponse::json(
                        200,
                        json!({"name": "E1", "address": "0xabc", "blockchain": "bsc"}).to_string(),
                    );
                }
                if req.method == "GET" && req.query_get("id") == Some("eq.exec-bad") {
                    return ServerResponse::json(
                        200,
                        json!({"name": "E2", "address": "0xbad", "blockchain": "eth"}).to_string(),
                    );
                }
                ServerResponse::json(400, r#"{"message":"tampered executors query"}"#)
            }
            "/rest/v1/strategy_library" => {
                if req.query_get("select") == Some("name,version,definition")
                    && req.query_get("id") == Some("eq.pack-uuid")
                {
                    return ServerResponse::json(200, pack.to_string());
                }
                ServerResponse::json(400, r#"{"message":"tampered strategy_library query"}"#)
            }
            _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
        }
    });
    let root = tmp_dir("clone-live");
    fs::create_dir_all(root.join("config")).unwrap();
    fs::write(
        root.join("config").join("default.json"),
        r#"{"fourmemeWs":{"live":{"reserveNative":0.02,"slippageTolerance":25,"maxGasPrice":12}}}"#,
    )
    .unwrap();

    // Live conversion from virtual with --executor.
    let mut env = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = [
        "--src", "src", "--name", "live-clone", "--mode", "live", "--executor", "exec1", "--dry",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code = run_clone_experiment(&args, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("===CONFIG_JSON==="), "{}", joined);
    assert!(joined.contains("\"trading_mode\": \"live\""), "{}", joined);
    assert!(joined.contains("\"address\": \"0xabc\""), "{}", joined);
    assert!(joined.contains("\"executorId\": \"exec1\""), "{}", joined);
    assert!(joined.contains("\"reserveNative\": 0.02"), "{}", joined);
    assert!(joined.contains("\"slippageTolerance\": 25"), "{}", joined);
    assert!(joined.contains("\"maxGasPrice\": 12"), "{}", joined);
    assert!(joined.contains("\"perCardBNB\": 0.05"), "{}", joined);
    assert!(joined.contains("[dry] 未写库"), "{}", joined);
    // settleDelayMs stripped by live conversion (change log mentions the strip;
    // the emitted CONFIG_JSON must not contain the key).
    let cfg_json = joined
        .split("===CONFIG_JSON===")
        .nth(1)
        .expect("CONFIG_JSON section");
    assert!(!cfg_json.contains("settleDelayMs"), "{}", cfg_json);
    let reqs = server.requests();
    assert!(reqs.iter().all(|r| r.method == "GET"));
    assert!(!reqs.iter().any(|r| r.method == "POST"));
    all_requests_auth(&reqs);

    // --reuse-wallet: copies privateKey into config but never prints it.
    let mut env2 = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args2: Vec<String> = [
        "--src", "src", "--name", "live-clone2", "--mode", "live", "--reuse-wallet", "src2", "--dry",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code2 = run_clone_experiment(&args2, &mut env2);
    assert_eq!(code2, 0, "logs={:?} stderr={:?}", env2.logs, env2.stderr);
    let joined2 = env2.logs.join("\n");
    let stderr2 = env2.stderr.join("\n");
    assert!(joined2.contains("\"address\": \"0xdef\""), "{}", joined2);
    assert!(!joined2.contains("0xSECRETKEY"), "private key leaked: {}", joined2);
    assert!(!stderr2.contains("0xSECRETKEY"), "private key leaked: {}", stderr2);
    // dry output only carries address/executorId even when privateKey is copied
    assert!(joined2.contains("\"executorId\": null"), "{}", joined2);
    let reqs2 = server.requests();
    assert!(reqs2
        .iter()
        .any(|r| r.path == "/rest/v1/experiments"
            && r.query_get("select") == Some("config")
            && r.query_get("id") == Some("eq.src2")));

    // Non-BSC executor rejected before any write.
    let mut env_bad = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args_bad: Vec<String> = [
        "--src", "src", "--name", "bad", "--mode", "live", "--executor", "exec-bad",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code_bad = run_clone_experiment(&args_bad, &mut env_bad);
    assert_eq!(code_bad, 1);
    assert!(env_bad
        .stderr
        .join("\n")
        .contains("执行器区块链不符: eth（BSC-only）"));
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn clone_loopback_case_collection_maybe_single_and_missing_pack() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.query_get("select") == Some("*") {
                let (name, sid, pack) = match req.query_get("id") {
                    Some("eq.src") => ("CaseBase", "src", "pack-ok"),
                    Some("eq.src-missing") => ("MissingPackBase", "src-missing", "pack-missing"),
                    _ => return ServerResponse::json(400, r#"{"message":"tampered id"}"#),
                };
                return ServerResponse::rows(&[json!({
                    "id": sid,
                    "experiment_name": name,
                    "trading_mode": "backtest",
                    "strategy_type": "fourmeme_earlyreturn",
                    "blockchain": "bsc",
                    "kline_type": "1m",
                    "config": {
                        "platform": "fourmeme",
                        "strategyId": pack,
                        "backtest": {"caseCollectionId": "col-1"}
                    }
                })]);
            }
            ServerResponse::json(400, r#"{"message":"tampered experiments query"}"#)
        }
        "/rest/v1/case_collections" => {
            if req.query_get("select") == Some("name")
                && req.query_get("id") == Some("eq.col-1")
                && req.query_get("limit").is_none()
                && req.header("accept") == Some("application/json")
            {
                return ServerResponse::rows(&[json!({"name": "GoldenCol"})]);
            }
            ServerResponse::json(400, r#"{"message":"tampered case_collections query"}"#)
        }
        "/rest/v1/strategy_library" => {
            if req.query_get("select") == Some("name,version,definition")
                && req.query_get("id") == Some("eq.pack-ok")
            {
                return ServerResponse::json(
                    200,
                    json!({
                        "name": "pack-ok",
                        "version": 1,
                        "definition": {
                            "buyLegs": [{"priority": 1, "condition": "tokenAgeSec >= 15"}],
                            "sellLegs": [],
                            "modules": {"pointType": "v1"}
                        }
                    })
                    .to_string(),
                );
            }
            if req.query_get("select") == Some("name,version,definition")
                && req.query_get("id") == Some("eq.pack-missing")
            {
                return ServerResponse::json(
                    406,
                    r#"{"code":"PGRST116","message":"JSON object requested, multiple (or no) rows returned"}"#,
                );
            }
            ServerResponse::json(400, r#"{"message":"tampered strategy_library query"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let root = tmp_dir("clone-case");
    let mut env = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = ["--src", "src", "--name", "c", "--dry"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let code = run_clone_experiment(&args, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    let joined = env.logs.join("\n");
    assert!(joined.contains("Case 集合来源: GoldenCol"), "{}", joined);
    let reqs = server.requests();
    assert!(reqs.iter().any(|r| r.path == "/rest/v1/case_collections"
        && r.query_get("select") == Some("name")
        && r.query_get("id") == Some("eq.col-1")
        && r.query_get("limit").is_none()
        && r.header("accept") == Some("application/json")));
    assert!(reqs.iter().all(|r| r.method == "GET"));
    all_requests_auth(&reqs);

    // Missing referenced pack -> fail-fast with JS message.
    let mut env_missing = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args_missing: Vec<String> = ["--src", "src-missing", "--name", "c", "--dry"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    let code_missing = run_clone_experiment(&args_missing, &mut env_missing);
    assert_eq!(code_missing, 1);
    let stderr = env_missing.stderr.join("\n");
    assert!(
        stderr.contains("产物 config.strategyId 在 strategy_library 无对应策略包（可能已删）: pack-missing"),
        "{}",
        stderr
    );
    let reqs_missing = server.requests();
    assert!(reqs_missing.iter().all(|r| r.method == "GET"));
    all_requests_auth(&reqs_missing);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn clone_loopback_base_missing_and_pack_missing() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => ServerResponse::rows(&[]),
        "/rest/v1/strategy_library" => ServerResponse::rows(&[]),
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });
    let root = tmp_dir("clone-missing");
    let mut env = CloneEnv {
        root: root.clone(),
        gateway: Box::new(ProdCloneGateway::new(server.store())),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = ["--src", "nope", "--name", "x"]
        .iter()
        .map(|s| s.to_string())
        .collect();
    assert_eq!(run_clone_experiment(&args, &mut env), 1);
    assert!(env.stderr.join("\n").contains("基底实验不存在: nope"));
    assert_eq!(server.requests().len(), 1);
    assert_eq!(server.requests()[0].method, "GET");
    let _ = fs::remove_dir_all(&root);
}

// ───────────────────────────── strategy library repo ─────────────────────────────

fn minimal_pack_def() -> Value {
    json!({
        "buyLegs": [{"condition": "tokenAgeSec >= 15"}],
        "sellLegs": [{
            "condition": "profitPercent > 100",
            "cards": 1,
            "sellDebounce": {"debounceMs": 1000, "minTicks": 1, "maxWaitMs": 60000}
        }],
        "modules": {}
    })
}

fn jsv(v: &Value) -> JsVal {
    richer_cli::tools_json::parse_ordered(&v.to_string()).expect("parse jsval")
}

#[test]
fn strategy_repo_loopback_read_write_and_version_upsert() {
    let def = minimal_pack_def();
    let def_for_h = def.clone();
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/strategy_library" => match req.method.as_str() {
            "GET" => {
                if req.query_get("select")
                    == Some("id,name,description,definition,version,created_at,updated_at")
                    && req.query_get("id").is_none()
                    && req.query_get("order") == Some("created_at.asc")
                {
                    return ServerResponse::rows(&[
                        json!({
                            "id": "pack-1",
                            "name": "pack-one",
                            "description": "d1",
                            "definition": def_for_h,
                            "version": 3,
                            "created_at": "2026-01-01T00:00:00Z",
                            "updated_at": "2026-01-01T00:00:00Z"
                        }),
                        json!({
                            "id": "pack-2",
                            "name": "pack-two",
                            "description": "",
                            "definition": {"buyLegs": [], "sellLegs": []},
                            "version": 1,
                            "created_at": "2026-01-02T00:00:00Z",
                            "updated_at": "2026-01-02T00:00:00Z"
                        }),
                    ]);
                }
                if req.query_get("select") == Some("id,name,version,definition")
                    && req.query_get("limit") == Some("1")
                {
                    if req.query_get("name") == Some("eq.pack-one")
                        || req.query_get("id") == Some("eq.11111111-1111-1111-1111-111111111111")
                    {
                        return ServerResponse::rows(&[json!({
                            "id": "pack-1",
                            "name": "pack-one",
                            "version": 3,
                            "definition": def_for_h
                        })]);
                    }
                    return ServerResponse::rows(&[]);
                }
                if req.query_get("select")
                    == Some("id,name,description,definition,version,created_at,updated_at")
                    && req.header("accept") == Some("application/vnd.pgrst.object+json")
                {
                    if req.query_get("id") == Some("eq.pack-1") {
                        return ServerResponse::json(
                            200,
                            json!({
                                "id": "pack-1",
                                "name": "pack-one",
                                "description": "d1",
                                "definition": def_for_h,
                                "version": 3,
                                "created_at": "2026-01-01T00:00:00Z",
                                "updated_at": "2026-01-01T00:00:00Z"
                            })
                            .to_string(),
                        );
                    }
                    return ServerResponse::json(
                        406,
                        r#"{"code":"PGRST116","message":"JSON object requested, multiple (or no) rows returned"}"#,
                    );
                }
                ServerResponse::json(400, r#"{"message":"tampered library select"}"#)
            }
            "POST" => {
                let prefer = req.header("prefer").unwrap_or("");
                if req.query_get("select") != Some("id,name,version")
                    || req.query_get("on_conflict").is_some()
                    || prefer != "return=representation"
                    || req.header("accept") != Some("application/vnd.pgrst.object+json")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered library create"}"#);
                }
                let body = json_body(req);
                if body.get("name").and_then(Value::as_str) == Some("dup") {
                    return ServerResponse::json(
                        409,
                        r#"{"code":"23505","message":"duplicate key value violates unique constraint"}"#,
                    );
                }
                return ServerResponse::json(
                    201,
                    json!({
                        "id": "created-id",
                        "name": body.get("name").cloned().unwrap_or(json!("")),
                        "version": 1
                    })
                    .to_string(),
                );
            }
            "PATCH" => {
                let prefer = req.header("prefer").unwrap_or("");
                if req.query_get("id") != Some("eq.pack-1")
                    || req.query_get("version") != Some("eq.3")
                    || req.query_get("select") != Some("id,name,version")
                    || prefer != "return=representation"
                    || req.header("accept") != Some("application/vnd.pgrst.object+json")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered library update"}"#);
                }
                let body = json_body(req);
                if body.get("version").and_then(Value::as_i64) != Some(4)
                    || body.get("updated_at").and_then(Value::as_str)
                        != Some("2026-01-01T00:00:00.000Z")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered update body"}"#);
                }
                return ServerResponse::json(
                    200,
                    json!({"id": "pack-1", "name": body["name"], "version": 4}).to_string(),
                );
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/experiments" => {
            if req.method == "GET" && req.query_get("select") == Some("id,config") {
                return ServerResponse::rows(&[
                    json!({"id": "e1", "config": {"strategyId": "pack-1"}}),
                    json!({"id": "e2", "config": {"strategyId": "pack-1"}}),
                    json!({"id": "e3", "config": {"strategyId": 42}}),
                    json!({"id": "e4", "config": {}}),
                ]);
            }
            ServerResponse::json(400, r#"{"message":"tampered usage query"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"not found"}"#),
    });

    let mut repo = ProdStrategyLibraryRepo::with_clock(server.store(), fixed_clock());
    let list = repo.list().expect("list");
    assert_eq!(list.len(), 2);
    assert_eq!(prop(&list[0], "usageCount").js_to_string(), "2");
    assert_eq!(prop(&list[0], "buyLegCount").js_to_string(), "1");
    assert_eq!(prop(&list[0], "sellLegCount").js_to_string(), "1");
    assert_eq!(prop(&list[1], "usageCount").js_to_string(), "0");
    assert_eq!(prop(&list[1], "buyLegCount").js_to_string(), "0");

    let full = repo.get_by_id("pack-1").unwrap().expect("pack by id");
    assert_eq!(prop(&full, "version").js_to_string(), "3");
    assert!(repo.get_by_id("missing").unwrap().is_none());

    let by_name = repo.get_by_key("pack-one").unwrap().expect("by name");
    assert_eq!(prop(&by_name, "id").js_to_string(), "pack-1");
    let by_uuid = repo
        .get_by_key("11111111-1111-1111-1111-111111111111")
        .unwrap()
        .expect("by uuid");
    assert_eq!(prop(&by_uuid, "name").js_to_string(), "pack-one");
    assert!(repo.get_by_key("nope").unwrap().is_none());

    // create (name trimmed; description stringified).
    let payload = jsv(&json!({
        "name": "  new-pack  ",
        "description": "desc",
        "definition": def
    }));
    let created = repo.create(&payload).expect("create");
    assert_eq!(prop(&created, "id").js_to_string(), "created-id");
    assert_eq!(prop(&created, "version").js_to_string(), "1");

    // create unique violation mapped to JS service message.
    let dup_payload = jsv(&json!({"name": "dup", "description": "", "definition": def}));
    let err = repo.create(&dup_payload).unwrap_err();
    assert_eq!(err, "条目名已存在: dup");

    // validation runs before HTTP.
    let before_bad = server.requests().len();
    let bad_payload = jsv(&json!({
        "name": "bad",
        "description": "",
        "definition": {"buyLegs": [], "sellLegs": [], "modules": {}}
    }));
    let err_bad = repo.create(&bad_payload).unwrap_err();
    assert!(err_bad.contains("buyLegs 必须是非空数组"), "{}", err_bad);
    assert_eq!(server.requests().len(), before_bad, "validation error must not hit HTTP");

    // update: getById then PATCH expectedVersion+1.
    let update_payload = jsv(&json!({
        "name": " pack-one ",
        "description": "d2",
        "definition": def,
        "expectedVersion": 3
    }));
    let updated = repo.update("pack-1", &update_payload).expect("update");
    assert_eq!(prop(&updated, "version").js_to_string(), "4");
    let reqs = server.requests();
    let patch = reqs
        .iter()
        .rev()
        .find(|r| r.method == "PATCH")
        .expect("patch request");
    assert_eq!(patch.path, "/rest/v1/strategy_library");
    let body = json_body(patch);
    let keys: Vec<&str> = body.as_object().unwrap().keys().map(String::as_str).collect();
    assert_eq!(
        keys,
        vec!["name", "description", "definition", "version", "updated_at"]
    );
    assert_eq!(body["name"], "pack-one");
    assert_eq!(body["description"], "d2");
    assert_eq!(body["version"], 4);

    // update on missing row: getById PGRST116 -> error, zero PATCH.
    let patches_before = reqs.iter().filter(|r| r.method == "PATCH").count();
    let err_missing = repo.update("missing", &update_payload).unwrap_err();
    assert!(err_missing.starts_with("策略库条目查询失败: JSON object requested"), "{}", err_missing);
    let patches_after = server.requests().iter().filter(|r| r.method == "PATCH").count();
    assert_eq!(patches_before, patches_after);

    all_requests_auth(&server.requests());
}

#[test]
fn strategy_repo_loopback_error_mapping() {
    // list query error.
    let s1 = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/strategy_library" => {
            ServerResponse::json(500, r#"{"message":"boom-list"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let mut repo = ProdStrategyLibraryRepo::with_clock(s1.store(), fixed_clock());
    let err = repo.list().unwrap_err();
    assert_eq!(err, "策略库列表查询失败: boom-list");

    // usage query error.
    let s2 = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/strategy_library" => ServerResponse::rows(&[]),
        "/rest/v1/experiments" => ServerResponse::json(500, r#"{"message":"boom-usage"}"#),
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let mut repo2 = ProdStrategyLibraryRepo::with_clock(s2.store(), fixed_clock());
    let err2 = repo2.list().unwrap_err();
    assert_eq!(err2, "被引用统计查询失败: boom-usage");

    // create/update conflicting version (PATCH returns 406 PGRST116).
    let def = minimal_pack_def();
    let def_for_h = def.clone();
    let s3 = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/strategy_library" => match req.method.as_str() {
            "GET" => ServerResponse::json(
                200,
                json!({
                    "id": "pack-1",
                    "name": "pack-one",
                    "description": "d1",
                    "definition": def_for_h,
                    "version": 3,
                    "created_at": "2026-01-01T00:00:00Z",
                    "updated_at": "2026-01-01T00:00:00Z"
                })
                .to_string(),
            ),
            "PATCH" => ServerResponse::json(
                406,
                r#"{"code":"PGRST116","message":"JSON object requested, multiple (or no) rows returned"}"#,
            ),
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let mut repo3 = ProdStrategyLibraryRepo::with_clock(s3.store(), fixed_clock());
    let payload = jsv(&json!({
        "name": "pack-one", "description": "", "definition": def, "expectedVersion": 3
    }));
    let err3 = repo3.update("pack-1", &payload).unwrap_err();
    assert!(
        err3.starts_with("策略库条目更新失败: JSON object requested"),
        "{}",
        err3
    );
    let reqs3 = s3.requests();
    assert!(reqs3.iter().any(|r| r.method == "PATCH"));
}

#[test]
fn strategy_deploy_cli_library_loopback_commit() {
    let def = minimal_pack_def();
    let pack_file = tmp_dir("deploy-pack");
    let pack_path = pack_file.join("pack.json");
    fs::write(
        &pack_path,
        json!({
            "schemaVersion": 1,
            "name": "trading-standard-v1",
            "description": "deployed via cli",
            "version": 1,
            "definition": def
        })
        .to_string(),
    )
    .unwrap();
    // existing list (empty -> create path)
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/strategy_library" => match req.method.as_str() {
            "GET" => {
                if req.query_get("select")
                    == Some("id,name,description,definition,version,created_at,updated_at")
                {
                    return ServerResponse::rows(&[]);
                }
                ServerResponse::json(400, r#"{"message":"tampered list"}"#)
            }
            "POST" => {
                if req.query_get("select") != Some("id,name,version")
                    || req.header("prefer") != Some("return=representation")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered create"}"#);
                }
                let body = json_body(req);
                ServerResponse::json(
                    201,
                    json!({"id": "new-pack-id", "name": body["name"], "version": 1}).to_string(),
                )
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/experiments" => ServerResponse::rows(&[]),
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let mut env = StrategyToolEnv {
        root: pack_file.clone(),
        clock: fixed_clock(),
        repo: Box::new(ProdStrategyLibraryRepo::with_clock(server.store(), fixed_clock())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = [
        "deploy",
        "--pack-file",
        pack_path.to_str().unwrap(),
        "--commit",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code = deploy_pack(&args, &mut env);
    assert_eq!(code, 0, "logs={:?} stderr={:?}", env.logs, env.stderr);
    assert!(env.logs.iter().any(|l| l.contains("✅ 已创建: trading-standard-v1 v1（id=new-pack-id）")));
    let reqs = server.requests();
    assert!(reqs.iter().any(|r| r.method == "POST" && r.path == "/rest/v1/strategy_library"));
    all_requests_auth(&reqs);
    let _ = fs::remove_dir_all(&pack_file);
}

// ───────────────────────────── backtest-token-case create ─────────────────────────────

#[test]
fn btc_create_validation_error_and_single_object_response() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method != "POST"
                || req.query_get("on_conflict") != Some("id")
                || req.query_get("select") != Some("*")
                || req.header("prefer")
                    != Some("resolution=merge-duplicates, return=representation")
                || req.header("accept") != Some("application/vnd.pgrst.object+json")
            {
                return ServerResponse::json(400, r#"{"message":"tampered upsert"}"#);
            }
            let body = json_body(req);
            // Return the inserted row as a JSON object (PostgREST single shape).
            ServerResponse::json(200, body.to_string())
        }
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let mut gw = ProdBtcGateway::new(server.store());
    // validation failure (kline_type) happens before any HTTP request.
    let bad_cfg = jsv(&json!({
        "name": "bt-case",
        "description": "d",
        "kline_type": "2m",
        "backtest": {"startTime": "a", "endTime": "b", "signalGateReal": true},
        "strategyId": "pack-id"
    }));
    let err = gw.create_experiment(&bad_cfg).unwrap_err();
    assert_eq!(
        err,
        "实验数据验证失败: klineType must be one of: 1m, 5m, 15m, 30m, 1h, 4h, 1d"
    );
    assert!(server.requests().is_empty(), "validation error must not hit HTTP");

    // valid config -> one POST with toDatabaseFormat payload, returns {id}.
    let cfg = jsv(&json!({
        "name": "bt-case-0xaaaaaa-pack-v1门链",
        "description": "单 case 门链回测",
        "backtest": {"startTime": "2026-01-01T00:00:00.000Z", "endTime": "2026-01-01T00:30:00.000Z", "signalGateReal": true, "tokenAddresses": ["0xa"]},
        "strategyId": "pack-id",
        "fourmemeWs": {"buySignalMaxPerToken": 2}
    }));
    let container = gw.create_experiment(&cfg).expect("create");
    let id = prop(&container, "id").js_to_string();
    assert_eq!(id.len(), 36);
    let reqs = server.requests();
    assert_eq!(reqs.len(), 1);
    let post = &reqs[0];
    assert_eq!(post.method, "POST");
    let body = json_body(post);
    assert_eq!(body["experiment_name"], "bt-case-0xaaaaaa-pack-v1门链");
    assert_eq!(body["experiment_description"], "单 case 门链回测");
    assert_eq!(body["trading_mode"], "backtest");
    assert_eq!(body["status"], "initializing");
    assert_eq!(body["strategy_type"], "fourmeme_earlyreturn");
    assert_eq!(body["blockchain"], "bsc");
    assert_eq!(body["kline_type"], "1m");
    assert_eq!(body["id"], id);
    assert_eq!(body["config"]["strategyId"], "pack-id");
    assert_eq!(body["stats"], Value::Null);
    assert_service_auth(post, TEST_SERVICE_KEY);

    // DB upsert failure is swallowed like JS `save()` (container still returned).
    let fail_server = FakePostgrest::start(|_| {
        ServerResponse::json(500, r#"{"message":"db down"}"#)
    });
    let mut gw_fail = ProdBtcGateway::new(fail_server.store());
    let container_fail = gw_fail.create_experiment(&cfg).expect("save error swallowed");
    assert_eq!(prop(&container_fail, "id").js_to_string().len(), 36);
    assert_eq!(fail_server.requests().len(), 1);
}

#[test]
fn btc_create_missing_env_fails_loud_before_validation() {
    // JS ExperimentFactory.getInstance() constructs dbManager.getClient()
    // before createFromConfig -> missing/anon-only env fails loud (not swallowed).
    let mut gw_missing = ProdBtcGateway::new(ProdStore::from_pairs(&[]));
    let err = gw_missing.create_experiment(&JsVal::object()).unwrap_err();
    assert!(err.contains("数据库配置错误"), "{}", err);
    assert!(err.contains("SUPABASE_URL 未设置"), "{}", err);

    let mut gw_anon = ProdBtcGateway::new(ProdStore::from_pairs(&[
        ("SUPABASE_URL", "http://127.0.0.1:9"),
        ("SUPABASE_ANON_KEY", "anon-must-not-be-used"),
    ]));
    let err_anon = gw_anon.create_experiment(&JsVal::object()).unwrap_err();
    assert!(err_anon.contains("SUPABASE_SERVICE_KEY 未设置"), "{}", err_anon);
    assert!(!err_anon.contains("anon-must-not-be-used"));
}

#[test]
fn btc_cli_binary_create_commit_loopback() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => match req.method.as_str() {
            "GET" => {
                if req.query_get("select") == Some("id,experiment_name,config")
                    && req.query_get("id") == Some("eq.exp-src")
                    && req.query_get("limit") == Some("1")
                {
                    return ServerResponse::rows(&[json!({
                        "id": "exp-src",
                        "experiment_name": "Base",
                        "config": {
                            "strategyId": "11111111-1111-1111-1111-111111111111",
                            "backtest": {"signalGateReal": true, "sourceExperimentId": "src-1"},
                            "fourmemeWs": {"buySignalMaxPerToken": 1}
                        }
                    })]);
                }
                ServerResponse::json(400, r#"{"message":"tampered exp get"}"#)
            }
            "POST" => {
                if req.query_get("on_conflict") != Some("id")
                    || req.query_get("select") != Some("*")
                {
                    return ServerResponse::json(400, r#"{"message":"tampered exp insert"}"#);
                }
                let body = json_body(req);
                assert_eq!(body["trading_mode"], "backtest");
                assert_eq!(body["status"], "initializing");
                assert_eq!(body["config"]["backtest"]["tokenAddresses"], json!(["0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]));
                assert_eq!(body["config"]["backtest"]["signalGateReal"], true);
                assert_eq!(body["config"]["fourmemeWs"]["buySignalMaxPerToken"], 2);
                ServerResponse::json(200, body.to_string())
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/wss_events" => {
            if req.query_get("select") == Some("block_time")
                && req.query_get("kind") == Some("eq.token_create")
                && req.query_get("token_address")
                    == Some("eq.0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")
                && req.query_get("order") == Some("block_time.asc")
                && req.query_get("limit") == Some("1")
            {
                return ServerResponse::rows(&[json!({"block_time": "2026-01-01T00:00:00.000Z"})]);
            }
            ServerResponse::json(400, r#"{"message":"tampered events"}"#)
        }
        "/rest/v1/strategy_library" => {
            if req.query_get("select") == Some("id,name,version,definition,updated_at")
                && req.query_get("name") == Some("eq.trading-standard-v1")
                && req.query_get("limit") == Some("1")
            {
                return ServerResponse::rows(&[json!({
                    "id": "11111111-1111-1111-1111-111111111111",
                    "name": "trading-standard-v1",
                    "version": 7,
                    "definition": {
                        "buyLegs": [{"priority": 1, "condition": "tokenAgeSec >= 15"}, {"priority": 2, "condition": "tradeCount >= 1"}],
                        "sellLegs": [{"priority": 0, "condition": "profitPercent > 100"}],
                        "modules": {"cheatCheck": "v2", "buyPointCheck": "v2"}
                    },
                    "updated_at": "2026-01-01T00:00:00Z"
                })]);
            }
            ServerResponse::json(400, r#"{"message":"tampered lib"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let work = tmp_dir("btc-cli-create");
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args([
            "backtest-token-case",
            "--src",
            "exp-src",
            "--token",
            "0xAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
            "--commit",
        ])
        .current_dir(&work)
        .env("SUPABASE_URL", &server.addr)
        .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
        .env_remove("SUPABASE_ANON_KEY")
        .output()
        .expect("spawn richer-cli btc create");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    let line = stdout
        .lines()
        .find(|l| l.starts_with("NEW_EXP_ID="))
        .expect("NEW_EXP_ID line");
    let new_id = line.trim_start_matches("NEW_EXP_ID=");
    assert_eq!(new_id.len(), 36);
    assert!(stdout.contains(&format!("--run {}", new_id)), "{}", stdout);
    assert!(!stdout.contains(TEST_SERVICE_KEY) && !stderr.contains(TEST_SERVICE_KEY));
    let reqs = server.requests();
    assert!(reqs.iter().all(|r| r.method != "DELETE")); // never starts/deletes
    let post = reqs
        .iter()
        .find(|r| r.method == "POST" && r.path == "/rest/v1/experiments")
        .expect("insert request");
    let body = json_body(post);
    assert_eq!(body["id"], new_id);
    all_requests_auth(&reqs);
    let _ = fs::remove_dir_all(&work);
}

// ───────────────────────────── QA N items ─────────────────────────────

#[test]
fn n2_exp_window_missing_content_range_stays_fail_closed() {
    // N2: JS treats missing count as 0 and proceeds to PATCH; Rust intentionally
    // fails closed (ABORT 计数失败, exit 9, zero PATCH).
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => {
            if req.method == "GET" && req.query_get("select") == Some("id,experiment_name,status,trading_mode,config") {
                return ServerResponse::rows(&[json!({
                    "id": "exp-1",
                    "experiment_name": "Old",
                    "status": "stopped",
                    "trading_mode": "backtest",
                    "config": {
                        "backtest": {"signalGateReal": true, "initialBalance": 100, "startTime": "2026-01-01T00:00:00.000Z", "endTime": "2026-01-02T00:00:00.000Z"},
                        "strategyId": "pack-id"
                    }
                })]);
            }
            ServerResponse::json(400, r#"{"message":"tampered"}"#)
        }
        "/rest/v1/strategy_signals" | "/rest/v1/trades" => {
            if req.method == "HEAD" {
                // 200 without Content-Range header.
                return ServerResponse::json(200, "");
            }
            ServerResponse::json(400, r#"{"message":"tampered"}"#)
        }
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let mut env = ExpWindowEnv {
        gateway: Box::new(ProdExpWindowGateway::new(server.store())),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let args: Vec<String> = [
        "exp-1",
        "2026-01-01T00:00:00.000Z",
        "2026-01-02T00:00:00.000Z",
        "NewName",
    ]
    .iter()
    .map(|s| s.to_string())
    .collect();
    let code = run_exp_window(&args, &mut env);
    assert_eq!(code, 9, "stderr={:?}", env.stderr);
    assert!(env.stderr.join("\n").contains("ABORT 计数失败"), "{:?}", env.stderr);
    let reqs = server.requests();
    assert!(reqs.iter().all(|r| r.method == "GET" || r.method == "HEAD"));
    assert!(!reqs.iter().any(|r| r.method == "PATCH"));
    let head = reqs.iter().find(|r| r.method == "HEAD").expect("HEAD count");
    assert_eq!(head.query_get("select"), Some("id"));
    assert_eq!(head.header("prefer"), Some("count=exact"));
    assert_eq!(head.query_get("experiment_id"), Some("eq.exp-1"));
}

#[test]
fn n8_dotenv_path_follows_rj_root() {
    let server = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" => ServerResponse::rows(&[]),
        "/rest/v1/strategy_library" => ServerResponse::rows(&[]),
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let root = tmp_dir("n8-root");
    let work = tmp_dir("n8-cwd");
    fs::create_dir_all(root.join("config")).unwrap();
    fs::write(
        root.join("config").join(".env"),
        format!(
            "SUPABASE_URL={}\nSUPABASE_SERVICE_KEY={}\n",
            server.addr, TEST_SERVICE_KEY
        ),
    )
    .unwrap();
    let out = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["scan-unknown-factors"])
        .current_dir(&work)
        .env("RJ_ROOT", &root)
        .env_remove("SUPABASE_URL")
        .env_remove("SUPABASE_SERVICE_KEY")
        .env_remove("SUPABASE_ANON_KEY")
        .output()
        .expect("spawn richer-cli scan with RJ_ROOT dotenv");
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("全部条件字段干净"), "{}", stdout);
    assert!(!stdout.contains(TEST_SERVICE_KEY) && !stderr.contains(TEST_SERVICE_KEY));
    let reqs = server.requests();
    assert_eq!(reqs.len(), 2);
    all_requests_auth(&reqs);

    // Process env still wins over the RJ_ROOT dotenv file.
    let server2 = FakePostgrest::start(|req| match req.path.as_str() {
        "/rest/v1/experiments" | "/rest/v1/strategy_library" => ServerResponse::rows(&[]),
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let out2 = Command::new(env!("CARGO_BIN_EXE_richer-cli"))
        .args(["scan-unknown-factors"])
        .current_dir(&work)
        .env("RJ_ROOT", &root)
        .env("SUPABASE_URL", &server2.addr)
        .env("SUPABASE_SERVICE_KEY", "proc-env-key-wins")
        .env_remove("SUPABASE_ANON_KEY")
        .output()
        .expect("spawn richer-cli scan env wins");
    let stderr2 = String::from_utf8_lossy(&out2.stderr).to_string();
    assert_eq!(out2.status.code(), Some(0), "stderr={}", stderr2);
    let reqs2 = server2.requests();
    assert_eq!(reqs2.len(), 2);
    for r in &reqs2 {
        assert_service_auth(r, "proc-env-key-wins");
    }
    // Pure resolver unit checks.
    assert_eq!(
        richer_cli::prod_gateways::dotenv_path_for_rj_root(Some("/tmp/x")),
        PathBuf::from("/tmp/x/config/.env")
    );
    assert_eq!(
        richer_cli::prod_gateways::dotenv_path_for_rj_root(Some("   ")),
        PathBuf::from("config/.env")
    );
    assert_eq!(
        richer_cli::prod_gateways::dotenv_path_for_rj_root(None),
        PathBuf::from("config/.env")
    );
    let _ = fs::remove_dir_all(&root);
    let _ = fs::remove_dir_all(&work);
}

struct BtpBatchCapture {
    tokens: Vec<JsVal>,
    batches: Arc<Mutex<Vec<usize>>>,
    upserts: Arc<Mutex<Vec<usize>>>,
}

impl TokenProfileGateway for BtpBatchCapture {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Ok(Some(jsv(&json!({
            "id": "exp",
            "config": {"backtest": {"sourceExperimentId": "src"}}
        }))))
    }
    fn experiment_tokens_page(
        &mut self,
        _e: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        if offset >= self.tokens.len() {
            return Ok(Vec::new());
        }
        let end = (offset + limit).min(self.tokens.len());
        Ok(self.tokens[offset..end].to_vec())
    }
    fn latest_tick(&mut self) -> Result<Option<JsVal>, String> {
        Ok(None)
    }
    fn token_create_page(
        &mut self,
        _from: &str,
        _to: &str,
        _cursor: Option<&(String, String)>,
        _limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        Ok(Vec::new())
    }
    fn ticks_page(
        &mut self,
        batch: &[String],
        _offset: usize,
        _limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.batches
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(batch.len());
        Ok(Vec::new())
    }
    fn upsert_token_profiles(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.upserts
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push(batch.len());
        Ok(())
    }
}

#[test]
fn n6_btp_tick_and_upsert_batches_stay_at_or_below_100() {
    // QA N6 blind spot: tampering TICK_BATCH 100→101 must fail committed tests.
    let tokens: Vec<JsVal> = (0..150)
        .map(|i| {
            jsv(&json!({
                "token_address": format!("0x{:040x}", i + 1),
                "raw_api_data": {"totalSupply": 1_000_000_000i64},
                "created_at": "2026-01-01T00:00:00Z"
            }))
        })
        .collect();
    let batches = Arc::new(Mutex::new(Vec::new()));
    let upserts = Arc::new(Mutex::new(Vec::new()));
    let gw = BtpBatchCapture {
        tokens,
        batches: batches.clone(),
        upserts: upserts.clone(),
    };
    let mut env = BuildEnv {
        clock: fixed_clock(),
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_build_token_profiles(
        &["--experiment".into(), "exp".into()],
        Some(2000),
        &mut env,
    );
    assert_eq!(code, 0, "stderr={:?} logs={:?}", env.stderr, env.logs);
    let seen_batches = batches.lock().unwrap_or_else(|p| p.into_inner()).clone();
    assert_eq!(seen_batches, vec![100, 50], "ticks .in batches ≤100");
    let seen_upserts = upserts.lock().unwrap_or_else(|p| p.into_inner()).clone();
    assert_eq!(seen_upserts, vec![100, 50], "token_profiles upsert batches ≤100");
    assert!(seen_batches.iter().all(|n| *n <= 100));
    assert!(seen_upserts.iter().all(|n| *n <= 100));
}

#[test]
fn btc_create_never_launches_engine_or_writes_live() {
    // Guard: production create path only issues POST experiments (no DELETE/PATCH).
    let methods = Arc::new(Mutex::new(Vec::new()));
    let methods_h = methods.clone();
    let server = FakePostgrest::start(move |req| {
        methods_h
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .push((req.method.clone(), req.path.clone()));
        match req.path.as_str() {
            "/rest/v1/experiments" => {
                let body = json_body(req);
                ServerResponse::json(200, body.to_string())
            }
            _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
        }
    });
    let mut gw = ProdBtcGateway::new(server.store());
    let cfg = jsv(&json!({"name": "x", "description": "y", "backtest": {}}));
    gw.create_experiment(&cfg).unwrap();
    let seen = methods.lock().unwrap_or_else(|p| p.into_inner()).clone();
    assert_eq!(seen, vec![("POST".to_string(), "/rest/v1/experiments".to_string())]);
}

#[test]
fn cli_binary_write_tool_gateways_smoke_loopback() {
    let def = minimal_pack_def();
    let server = FakePostgrest::start(move |req| match req.path.as_str() {
        "/rest/v1/experiments" => match req.method.as_str() {
            "GET" => {
                if req.query_get("select") == Some("*") && req.query_get("id") == Some("eq.src") {
                    return ServerResponse::rows(&[json!({
                        "id": "src",
                        "experiment_name": "Base",
                        "trading_mode": "backtest",
                        "strategy_type": "fourmeme_earlyreturn",
                        "blockchain": "bsc",
                        "kline_type": "1m",
                        "config": {
                            "strategyId": "p1",
                            "backtest": {
                                "startTime": "2026-01-01T00:00:00.000Z",
                                "endTime": "2026-01-02T00:00:00.000Z"
                            }
                        }
                    })]);
                }
                if req
                    .query_get("select")
                    .map(|s| s.starts_with("id,experiment_name,experiment_description"))
                    .unwrap_or(false)
                {
                    return ServerResponse::rows(&[]);
                }
                if req.query_get("select") == Some("id,config") {
                    return ServerResponse::rows(&[]);
                }
                ServerResponse::json(400, r#"{"message":"tampered experiments GET"}"#)
            }
            "POST" => {
                let body = json_body(req);
                ServerResponse::rows(&[body])
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/strategy_library" => match req.method.as_str() {
            "GET" => {
                if req.query_get("select") == Some("name,version,definition") {
                    return ServerResponse::json(
                        200,
                        json!({"name": "p1", "version": 1, "definition": def}).to_string(),
                    );
                }
                if req
                    .query_get("select")
                    == Some("id,name,description,definition,version,created_at,updated_at")
                {
                    return ServerResponse::rows(&[]);
                }
                ServerResponse::json(400, r#"{"message":"tampered lib GET"}"#)
            }
            "POST" => {
                let body = json_body(req);
                ServerResponse::json(
                    201,
                    json!({"id": "new-pack-id", "name": body["name"], "version": 1}).to_string(),
                )
            }
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/case_collection_tokens" => match req.method.as_str() {
            "PATCH" => ServerResponse::json(200, "[]"),
            "GET" => ServerResponse::rows(&[]).with_header("Content-Range", "*/0"),
            _ => ServerResponse::json(405, r#"{"message":"method"}"#),
        },
        "/rest/v1/case_collections" => ServerResponse::rows(&[]),
        _ => ServerResponse::json(404, r#"{"message":"nf"}"#),
    });
    let work = tmp_dir("cli-write-smoke");
    let pack_path = work.join("pack.json");
    fs::write(
        &pack_path,
        json!({
            "schemaVersion": 1,
            "name": "trading-standard-v1",
            "description": "smoke",
            "version": 1,
            "definition": minimal_pack_def()
        })
        .to_string(),
    )
    .unwrap();
    let run = |args: Vec<String>, _rooted: bool| {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_richer-cli"));
        cmd.args(&args)
            .current_dir(&work)
            .env("RJ_ROOT", &work)
            .env("SUPABASE_URL", &server.addr)
            .env("SUPABASE_SERVICE_KEY", TEST_SERVICE_KEY)
            .env_remove("SUPABASE_ANON_KEY");
        cmd.output().expect("spawn richer-cli")
    };

    // clone-experiment binary dry-run (no POST writes).
    let before_clone = server.requests().len();
    let out = run(
        vec![
            "clone-experiment".into(),
            "--src".into(),
            "src".into(),
            "--name".into(),
            "c".into(),
            "--dry".into(),
        ],
        false,
    );
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("[dry] 未写库"), "{}", stdout);
    assert!(server.requests()[before_clone..].iter().all(|r| r.method == "GET"));

    // case-sync --list binary (real repo, sweep + empty list).
    let out = run(vec!["case-sync".into(), "--list".into()], false);
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("（无集合）"), "{}", stdout);

    // exp-cleanup binary dry-run (listing query, zero mutation).
    let arch = work.join("arch");
    let before_clean = server.requests().len();
    let out = run(
        vec![
            "exp-cleanup".into(),
            "--match".into(),
            "^x".into(),
            "--archive-dir".into(),
            arch.to_string_lossy().to_string(),
        ],
        true,
    );
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("候选 0 行——无事可做"), "{}", stdout);
    let clean_reqs = &server.requests()[before_clean..];
    assert!(clean_reqs.iter().all(|r| r.method == "GET" || r.method == "HEAD"));

    // exp-cleanup-list legacy binary (read-only wiring).
    let list_out = work.join("list.json");
    let out = run(
        vec![
            "exp-cleanup-list".into(),
            "--match".into(),
            "^x".into(),
            "--out".into(),
            list_out.to_string_lossy().to_string(),
        ],
        true,
    );
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(list_out.exists());

    // strategy deploy --commit binary (list -> create).
    let out = run(
        vec![
            "strategy".into(),
            "deploy".into(),
            "--pack-file".into(),
            pack_path.to_string_lossy().to_string(),
            "--commit".into(),
        ],
        true,
    );
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).to_string();
    assert_eq!(out.status.code(), Some(0), "stdout={} stderr={}", stdout, stderr);
    assert!(stdout.contains("✅ 已创建: trading-standard-v1 v1（id=new-pack-id）"), "{}", stdout);
    let reqs = server.requests();
    assert!(reqs.iter().any(|r| r.method == "POST" && r.path == "/rest/v1/strategy_library"));
    all_requests_auth(&reqs);
    let _ = fs::remove_dir_all(&work);
}

