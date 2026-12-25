//! M5 production adapter tests: zero real network / DB. Uses scripted fake
//! transports plus one local loopback HTTP server driving the real safe-curl
//! transport (`curl -K` 0600 config, secrets never in argv).

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use richer_engine::r#abstract::live::adapters::prod::{
    build_curl_args, build_curl_config, build_count_head_request, build_mutation_request,
    build_production_gate_services, build_production_gate_services_with_db,
    ProdGateServicesFactory, build_select_request,
    check_curl_available, clean_select_columns, AnalysisDbAdapter,
    curl_config_quote, encode_q, filters_from_json, parse_content_range_count, parse_curl_stdout,
    write_curl_config_file, CurlTelegramHttp, GateModuleFlags, HttpChainRpc, PgFilter,
    PostgrestStore, ProdTraderFactory, RawHttpResponse, RawHttpTransport, RpcPriceOracle,
    SafeCurlTransport, SelectSpec, StdEnvConfig, StdFileSystem, StdProcessProbe,
    Secp256k1WalletFactory, StdRosterLoader, SystemEngineClock, SystemIdGenerator, SystemLiveClock,
    WSS_TRANSPORT_UNAVAILABLE,
};
use richer_engine::r#abstract::live::adapters::prod::system::EngineLockManager;
use richer_engine::r#abstract::live::adapters::{
    ChainRpc as AdapterChainRpc, FeeData, LiveClock, ManualLiveClock, PendingNonce, PureAddressCodec,
    ReadyPendingNonce, RpcError, TxReceipt, TxRequest, TxResponse, Wallet, WalletFactory,
};
use richer_engine::r#abstract::live::adapters::{
    EventStore, ExecutorStore, ManualTradeStore, TokenDiscoveryStore,
};
use richer_engine::support::crypto::CryptoUtils;
use richer_engine::traits::{
    ChainRpc as EngineChainRpc, Clock, EnvConfig, ExecutorRepo, ExperimentRepo, FileSystem,
    FreshWalletProfilesLoader, IdGenerator, LockManager, MarketRegimeRepo, ObservationRepo,
    PriceOracle, ProcessProbe, RepoError, RosterLoader, SignalRepo, SnapshotRepo, StrategyPackRepo, TokenRepo,
    TpaPreloadRepo, TradeRepo, TraderFactory, WalletDecryptor, WssEventRepo,
};
use richer_engine::r#abstract::gate_orchestrator::{GateServices, GateServicesFactory};
use richer_engine::r#abstract::live::adapters::prod::ProdTraderAdapter;
use richer_engine::support::event::ExperimentEventService;
use richer_engine::traits::{BuyTokenOptions, SellTokenOptions, Trader};
use richer_engine::traders::base::BaseTrader;
use richer_engine::traders::pre_trade_check::AssertArg;
use richer_engine::traders::{AmountInput, ITrader, TradeOptions, TraderDeps, TraderResult};
use richer_engine::traders::uint::U256;
use richer_supabase::{HttpRequest, SupabaseConfig};

#[derive(Clone)]
struct SharedTransport {
    requests: Arc<Mutex<Vec<HttpRequest>>>,
    responses: Arc<Mutex<VecDeque<Result<RawHttpResponse, String>>>>,
}

impl SharedTransport {
    fn new(responses: Vec<Result<RawHttpResponse, String>>) -> Self {
        Self {
            requests: Arc::new(Mutex::new(Vec::new())),
            responses: Arc::new(Mutex::new(VecDeque::from(responses))),
        }
    }
    fn requests(&self) -> Vec<HttpRequest> {
        self.requests.lock().unwrap().clone()
    }
}

impl RawHttpTransport for SharedTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        self.requests.lock().unwrap().push(req.clone());
        match self.responses.lock().unwrap().pop_front() {
            Some(r) => r,
            None => Ok(resp_json(200, "[]")),
        }
    }
}

fn resp_json(status: u16, body: &str) -> RawHttpResponse {
    RawHttpResponse {
        status,
        headers: vec![("content-type".to_string(), "application/json".to_string())],
        body: body.as_bytes().to_vec(),
    }
}

fn resp_with_headers(status: u16, headers: &[(&str, &str)], body: &str) -> RawHttpResponse {
    RawHttpResponse {
        status,
        headers: headers
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect(),
        body: body.as_bytes().to_vec(),
    }
}

fn store_with(transport: &SharedTransport) -> PostgrestStore {
    let cfg = SupabaseConfig {
        url: "https://example.supabase.co".to_string(),
        service_key: "svc-secret-key".to_string(),
    };
    PostgrestStore::new(cfg, Box::new(transport.clone())).with_timeout(1234)
}

// ───────────────────────────── curl safety ─────────────────────────────

#[test]
fn curl_config_keeps_secrets_out_of_argv_and_quotes_safely() {
    let req = HttpRequest {
        method: "POST".to_string(),
        url: "https://db.example/rest/v1/experiments?id=eq.1".to_string(),
        headers: vec![
            ("apikey".to_string(), "super-secret-key".to_string()),
            ("Authorization".to_string(), "Bearer super-secret-key".to_string()),
            ("Content-Type".to_string(), "application/json".to_string()),
        ],
        body: Some("{\"a\":\"x\\\"y\"}".to_string()),
        timeout_ms: 5000,
    };
    let config = build_curl_config(&req).unwrap();
    assert!(config.contains("url = \"https://db.example/rest/v1/experiments?id=eq.1\""));
    assert!(config.contains("header = \"apikey: super-secret-key\""));
    assert!(config.contains("header = \"Authorization: Bearer super-secret-key\""));
    let args = build_curl_args(&req, 5000, "/tmp/x.conf");
    let joined = args.join(" ");
    assert!(!joined.contains("super-secret-key"));
    assert!(!joined.contains("db.example"));
    assert!(args.contains(&"-K".to_string()));
    assert!(args.contains(&"/tmp/x.conf".to_string()));
    assert!(args.contains(&"--data-binary".to_string()));
    assert!(args.contains(&"-i".to_string()));

    // Head requests use --head and no body plumbing.
    let mut head = req.clone();
    head.method = "HEAD".to_string();
    head.body = None;
    let hargs = build_curl_args(&head, 1000, "/tmp/y.conf");
    assert!(hargs.contains(&"--head".to_string()));
    assert!(!hargs.contains(&"-X".to_string()));
    assert!(!hargs.contains(&"--data-binary".to_string()));

    // Control characters rejected.
    assert!(curl_config_quote("bad\nvalue").is_err());
    assert!(curl_config_quote("quote\"slash\\").unwrap().starts_with('"'));
    assert!(!curl_config_quote("quote\"slash\\").unwrap().contains('\n'));
}

#[test]
fn curl_config_file_is_0600_and_removed_on_drop() {
    let req = HttpRequest {
        method: "GET".to_string(),
        url: "https://db.example/rest/v1/experiments".to_string(),
        headers: vec![("apikey".to_string(), "secret-value".to_string())],
        body: None,
        timeout_ms: 1000,
    };
    let handle = write_curl_config_file(&req).unwrap();
    let path = handle.path.clone();
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("secret-value"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "curl config must be 0600, got {mode:o}");
    }
    drop(handle);
    assert!(!path.exists(), "curl config temp file must be cleaned up");
}

#[test]
fn curl_stdout_parser_handles_redirect_blocks_and_headers() {
    let raw = b"HTTP/1.1 100 Continue\r\n\r\nHTTP/1.1 200 OK\r\nContent-Range: 0-0/42\r\nX-Test: a\r\n\r\n[{\"id\":1}]".to_vec();
    let (status, headers, body) = parse_curl_stdout(raw).unwrap();
    assert_eq!(status, 200);
    assert_eq!(body, b"[{\"id\":1}]");
    assert_eq!(parse_content_range_count(&headers), Some(42));
    let (s2, h2, b2) = parse_curl_stdout(b"HTTP/1.1 206 Partial Content\nContent-Range: */7\n\n[]".to_vec()).unwrap();
    assert_eq!(s2, 206);
    assert_eq!(b2, b"[]");
    assert_eq!(parse_content_range_count(&h2), Some(7));
}

#[test]
fn curl_loopback_roundtrip_with_safe_transport_and_store() {
    check_curl_available().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut buf = Vec::new();
        let mut tmp = [0u8; 2048];
        loop {
            let n = stream.read(&mut tmp).unwrap();
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                let head = String::from_utf8_lossy(&buf[..pos]).to_string();
                let content_len = head
                    .lines()
                    .find_map(|l| {
                        let (k, v) = l.split_once(':')?;
                        if k.eq_ignore_ascii_case("content-length") {
                            v.trim().parse::<usize>().ok()
                        } else {
                            None
                        }
                    })
                    .unwrap_or(0);
                if buf.len() >= pos + 4 + content_len {
                    break;
                }
            }
        }
        let request = String::from_utf8_lossy(&buf).to_string();
        let body = "{\"id\":\"exp-1\",\"status\":\"initializing\",\"trading_mode\":\"virtual\",\"config\":{}}";
        let response = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        let _ = stream.write_all(response.as_bytes());
        let _ = stream.flush();
        request
    });
    let cfg = SupabaseConfig {
        url: format!("http://{}", addr),
        service_key: "loopback-secret".to_string(),
    };
    let store = PostgrestStore::new(cfg, Box::new(SafeCurlTransport::new()));
    let row = ExperimentRepo::load(&store, "exp-1").unwrap();
    assert_eq!(row["id"], "exp-1");
    let req_text = server.join().unwrap();
    // curl -i headers + request are visible to the loopback server.
    assert!(req_text.contains("GET /rest/v1/experiments"), "{req_text}");
    assert!(req_text.contains("id=eq.exp-1"), "{req_text}");
    assert!(req_text.contains("apikey: loopback-secret"), "{req_text}");
    assert!(req_text.contains("Authorization: Bearer loopback-secret"), "{req_text}");
}

// ───────────────────────────── PostgREST builders / repos ─────────────────────────────

#[test]
fn postgrest_request_builders_match_supabase_shapes() {
    let cfg = SupabaseConfig {
        url: "https://x.supabase.co/".to_string(),
        service_key: "svc".to_string(),
    };
    assert_eq!(encode_q("a b,*~!'()"), "a+b%2C*%7E%21%27%28%29");
    assert_eq!(clean_select_columns("a, b \"x y\""), "a,b\"x y\"");

    let spec = SelectSpec::new()
        .columns("id, name")
        .eq("experiment_id", "e 1")
        .filter(PgFilter::in_("kind", vec!["graduation".into(), "a,b".into()]))
        .order("created_at", true)
        .limit(10)
        .offset(20);
    let req = build_select_request(&cfg, "wss_events", &spec, 999);
    assert_eq!(req.method, "GET");
    assert_eq!(req.timeout_ms, 999);
    assert!(req.url.starts_with("https://x.supabase.co/rest/v1/wss_events?"));
    assert!(req.url.contains("select=id%2Cname"));
    assert!(req.url.contains("experiment_id=eq.e+1"));
    assert!(req.url.contains("kind=in.%28graduation%2C%22a%2Cb%22%29"));
    assert!(req.url.contains("order=created_at.asc"));
    assert!(req.url.contains("offset=20"));
    assert!(req.url.contains("limit=10"));
    assert!(req.headers
        .iter()
        .any(|(k, v)| k == "apikey" && v == "svc"));
    assert!(req.headers
        .iter()
        .any(|(k, v)| k == "Authorization" && v == "Bearer svc"));
    assert!(req.headers
        .iter()
        .any(|(k, v)| k == "Accept-Profile" && v == "public"));

    let head = build_count_head_request(&cfg, "strategy_signals", &filters_from_json(&json!({"a": 1})), 500);
    assert_eq!(head.method, "HEAD");
    assert!(head.headers.iter().any(|(k, v)| k == "Prefer" && v == "count=exact"));
    assert!(head.url.contains("a=eq.1"));

    let patch = json!({"status": "running"});
    let req = build_mutation_request(
        &cfg,
        "PATCH",
        "experiments",
        &[PgFilter::eq("id", "e1")],
        Some(&patch),
        &["return=minimal".to_string()],
        None,
        100,
    );
    assert_eq!(req.method, "PATCH");
    assert_eq!(req.body.as_deref(), Some("{\"status\":\"running\"}"));
    assert!(req.headers.iter().any(|(k, _)| k == "Content-Profile"));
    let req = build_mutation_request(
        &cfg,
        "POST",
        "wss_events",
        &[],
        Some(&json!({"k": 1})),
        &["resolution=ignore-duplicates".to_string(), "return=representation".to_string()],
        Some("tx_hash"),
        100,
    );
    assert!(req.url.ends_with("wss_events?on_conflict=tx_hash"));
    assert!(req
        .headers
        .iter()
        .any(|(k, v)| k == "Prefer" && v == "resolution=ignore-duplicates,return=representation"));
}

#[test]
fn postgrest_error_mapping_preserves_codes() {
    let t = SharedTransport::new(vec![
        Ok(resp_json(409, r#"{"code":"23505","message":"duplicate key","details":"d","hint":"h"}"#)),
        Ok(resp_json(400, r#"{"code":"42703","message":"column does not exist"}"#)),
        Ok(resp_json(500, "plain failure")),
    ]);
    let store = store_with(&t);
    let e = store.insert_row("experiment_tokens", &json!({"x": 1}), false, false, None).unwrap_err();
    assert_eq!(e.code.as_deref(), Some("23505"));
    assert_eq!(e.message, "duplicate key");
    assert_eq!(e.details.as_deref(), Some("d"));
    assert_eq!(e.hint.as_deref(), Some("h"));
    assert!(e.is_23505());
    assert!(!e.is_pgrst116());
    let e2 = store.select_rows("t", &SelectSpec::new()).unwrap_err();
    assert_eq!(e2.code.as_deref(), Some("42703"));
    let e3 = store.select_rows("t", &SelectSpec::new()).unwrap_err();
    assert_eq!(e3.message, "plain failure");
    assert_eq!(e3.code, None);
}

#[test]
fn engine_repos_roundtrip_over_postgrest() {
    let t = SharedTransport::new(vec![
        // ExperimentRepo::load
        Ok(resp_json(200, r#"[{"id":"exp-1","status":"initializing","config":{"a":1}}]"#)),
        // load missing -> []
        Ok(resp_json(200, "[]")),
        // update_status (return minimal, empty body)
        Ok(RawHttpResponse { status: 204, headers: vec![], body: vec![] }),
        // StrategyPackRepo::find_by_id
        Ok(resp_json(200, r#"[{"id":"pack-1","name":"p","version":3,"definition":{"buyLegs":[]}}]"#)),
        // SignalRepo::insert_signal
        Ok(resp_json(201, r#"[{"id":"sig-1","metadata":{}}]"#)),
        // select_metadata
        Ok(resp_json(200, r#"[{"metadata":{"a":1}}]"#)),
        // update_metadata
        Ok(RawHttpResponse { status: 204, headers: vec![], body: vec![] }),
        // update_status signal
        Ok(RawHttpResponse { status: 204, headers: vec![], body: vec![] }),
        // select_full
        Ok(resp_json(200, r#"[{"id":"sig-1","execution_status":"executed"}]"#)),
    ]);
    let store = store_with(&t);
    let row = ExperimentRepo::load(&store, "exp-1").unwrap();
    assert_eq!(row["id"], "exp-1");
    assert_eq!(ExperimentRepo::load(&store, "missing"), Err(RepoError::NotFound));
    ExperimentRepo::update_status(&store, "exp-1", &json!({"status":"running"})).unwrap();
    let pack = store.find_by_id("pack-1").unwrap().unwrap();
    assert_eq!(pack["version"], 3);
    let sig = store.insert_signal(&json!({"id":"sig-1"})).unwrap();
    assert_eq!(sig["id"], "sig-1");
    assert_eq!(store.select_metadata("sig-1").unwrap(), json!({"a":1}));
    store.update_metadata("sig-1", &json!({"a":2})).unwrap();
    SignalRepo::update_status(&store, "sig-1", &json!({"execution_status":"executed"})).unwrap();
    assert_eq!(store.select_full("sig-1").unwrap().unwrap()["execution_status"], "executed");
    let reqs = t.requests();
    assert!(reqs[0].url.contains("/rest/v1/experiments?select=*&id=eq.exp-1&limit=1"));
    assert_eq!(reqs[2].method, "PATCH");
    assert!(reqs[2].url.contains("experiments?id=eq.exp-1"));
    assert_eq!(reqs[2].body.as_deref(), Some("{\"status\":\"running\"}"));
    assert!(reqs[3].url.contains("/rest/v1/strategy_library?"));
    assert_eq!(reqs[4].method, "POST");
}

#[test]
fn token_repo_save_token_tolerates_23505_and_reports_false_other_errors() {
    let t = SharedTransport::new(vec![
        Ok(RawHttpResponse { status: 201, headers: vec![], body: vec![] }),
        Ok(resp_json(409, r#"{"code":"23505","message":"dup"}"#)),
        Ok(resp_json(400, r#"{"code":"22P02","message":"bad"}"#)),
        Err("connection reset".to_string()),
        // update_token_status
        Ok(RawHttpResponse { status: 204, headers: vec![], body: vec![] }),
        // get_tokens_meta_for_restore page
        Ok(resp_json(200, r#"[{"token_address":"0x1","platform":"flap"}]"#)),
    ]);
    let store = store_with(&t);
    assert_eq!(store.save_token("e", &json!({"a":1})).unwrap(), true);
    assert_eq!(store.save_token("e", &json!({"a":1})).unwrap(), true);
    assert_eq!(store.save_token("e", &json!({"a":1})).unwrap(), false);
    assert_eq!(store.save_token("e", &json!({"a":1})).unwrap(), false);
    store.update_token_status("e", "0x1", "bought").unwrap();
    let rows = store.get_tokens_meta_for_restore("e", &["0x1".to_string()]).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["platform"], "flap");
    let reqs = t.requests();
    assert_eq!(reqs[3].method, "POST");
    assert_eq!(reqs[4].method, "PATCH");
    assert!(reqs[4].url.contains("experiment_id=eq.e&token_address=eq.0x1"));
    assert_eq!(reqs[4].body.as_deref(), Some("{\"status\":\"bought\"}"));
    assert!(reqs[5].url.contains("select=token_address%2Ctoken_symbol%2Ccreated_at"));
}

#[test]
fn trade_executor_manual_wss_snapshot_regime_observation_repos() {
    let t = SharedTransport::new(vec![
        // insert_trade
        Ok(resp_json(201, r#"[{"id":"tr-1"}]"#)),
        // get_trades page (less than page_size => stop)
        Ok(resp_json(200, r#"[{"id":"tr-1"},{"id":"tr-2"}]"#)),
        // ExecutorRepo::load
        Ok(resp_json(200, r#"[{"name":"ex","address":"0xabc","auth_token":"enc","blockchain":"bsc","reserve_native":0.01}]"#)),
        // ExecutorStore::get_executor (contains auth_token -> must be filtered out)
        Ok(resp_json(200, r#"[{"id":"e1","name":"ex","address":"0xabc","auth_token":"enc","blockchain":"bsc","reserve_native":0.01}]"#)),
        // ExecutorStore::get_executor missing
        Ok(resp_json(200, "[]")),
        // ExecutorStore::update_executor (empty -> PGRST116)
        Ok(resp_json(200, "[]")),
        // ExecutorStore::delete_executor
        Ok(RawHttpResponse { status: 204, headers: vec![], body: vec![] }),
        // ManualTradeStore::claim success
        Ok(resp_json(200, r#"[{"id":"req-1","status":"executing"}]"#)),
        // ManualTradeStore::claim CAS miss -> []
        Ok(resp_json(200, "[]")),
        // count_experiment_tokens HEAD
        Ok(resp_with_headers(200, &[("content-range", "0-0/3")], "")),
        // list_manual_locks
        Ok(resp_json(200, r#"[{"token_address":"0x1"},{"token_address":"0x2"}]"#)),
        // update_manual_lock
        Ok(resp_json(200, r#"[{"token_address":"0x1","manual_sell_locked":true}]"#)),
        // WssEventRepo
        Ok(resp_json(200, r#"[{"kind":"graduation","payload":{"dexPool":"0xp"}}]"#)),
        // SnapshotRepo
        Ok(RawHttpResponse { status: 201, headers: vec![], body: vec![] }),
        // MarketRegimeRepo upsert
        Ok(RawHttpResponse { status: 201, headers: vec![], body: vec![] }),
        // ObservationRepo
        Ok(resp_json(200, r#"[{"token_address":"0x1","created_at":"2026-01-01T00:00:00Z"}]"#)),
        // EventStore insert
        Ok(RawHttpResponse { status: 201, headers: vec![], body: vec![] }),
        // EventStore count head
        Ok(resp_with_headers(200, &[("content-range", "0-0/9")], "")),
        // TokenDiscoveryStore
        Ok(resp_json(200, r#"[{"discovered_at":"t","raw_api_data":{"launch_price":"0.1"}}]"#)),
    ]);
    let store = store_with(&t);
    let id = store.insert_trade(&json!({"experiment_id":"e"})).unwrap();
    assert_eq!(id, "tr-1");
    let trades = store.get_trades("e", 10).unwrap();
    assert_eq!(trades.len(), 2);
    let ex = ExecutorRepo::load(&store, "e1").unwrap();
    assert_eq!(ex["auth_token"], "enc");
    let safe = store.get_executor("e1").unwrap().unwrap();
    assert!(safe.get("auth_token").is_none());
    let miss = store.get_executor("nope").unwrap_err();
    assert_eq!(miss.code.as_deref(), Some("PGRST116"));
    let upd = store.update_executor("nope", &json!({"name":"x"})).unwrap_err();
    assert_eq!(upd.code.as_deref(), Some("PGRST116"));
    store.delete_executor("e1").unwrap();
    assert!(store.claim_manual_request("req-1").unwrap());
    assert!(!store.claim_manual_request("req-1").unwrap());
    assert_eq!(store.count_experiment_tokens("e", "0x1").unwrap(), 3);
    let locks = store.list_manual_locks("e", "manual_sell_locked").unwrap();
    assert_eq!(locks, vec!["0x1".to_string(), "0x2".to_string()]);
    assert!(store.list_manual_locks("e", "bad_column").is_err());
    let upd_lock = store
        .update_manual_lock("e", "0x1", "manual_sell_locked", true)
        .unwrap()
        .unwrap();
    assert_eq!(upd_lock["manual_sell_locked"], true);
    assert!(store.update_manual_lock("e", "0x1", "bad", true).is_err());
    let ev = store
        .find_events("0x1", &["graduation", "token_quote_set"], 10)
        .unwrap();
    assert_eq!(ev[0]["kind"], "graduation");
    store.insert_portfolio_snapshot(&json!({"experiment_id":"e"})).unwrap();
    store.upsert_market_regime(&json!({"ts":"t"})).unwrap();
    let obs = store.list_observe_signals("e", 1000, 1000).unwrap();
    assert_eq!(obs.len(), 1);
    store.insert_experiment_event(&json!({"a":1})).unwrap();
    assert_eq!(store.count_buy_signals("0x1", "e", "2026-01-01T00:00:00Z").unwrap(), Some(9));
    let td = store.get_token_discovery("0x1", "e").unwrap().unwrap();
    assert_eq!(td["raw_api_data"]["launch_price"], "0.1");

    let reqs = t.requests();
    // claim CAS carries both id and status filters + return=representation
    let claim = &reqs[7];
    assert_eq!(claim.method, "PATCH");
    assert!(claim.url.contains("manual_trade_requests?id=eq.req-1&status=eq.pending"));
    assert!(claim.headers.iter().any(|(k, v)| k == "Prefer" && v == "return=representation"));
    // count uses HEAD with count=exact
    assert_eq!(reqs[9].method, "HEAD");
    assert!(reqs[9].headers.iter().any(|(k, v)| k == "Prefer" && v == "count=exact"));
    // market regime upsert uses resolution=merge-duplicates
    assert_eq!(reqs[14].method, "POST");
    assert!(reqs[14].headers.iter().any(|(k, v)| k == "Prefer" && v == "resolution=merge-duplicates"));
    // observation query ordering/offset/limit
    assert!(reqs[15].url.contains("signal_type=eq.OBSERVE"));
    assert!(reqs[15].url.contains("order=created_at.asc"));
    assert!(reqs[15].url.contains("offset=1000"));
    assert!(reqs[15].url.contains("limit=1000"));
    // count_buy_signals filters action=buy + lte created_at
    assert!(reqs[17].url.contains("action=eq.buy"));
    assert!(reqs[17].url.contains("created_at=lte.2026-01-01T00%3A00%3A00Z"));
}

#[test]
fn fresh_wallet_profiles_paginate_by_address_and_tpa_preload_reads() {
    let t = SharedTransport::new(vec![
        // page 1 full 1000 rows
        Ok(resp_json(
            200,
            &serde_json::to_string(
                &(0..1000)
                    .map(|i| json!({"address": format!("0x{i:040x}"), "winrate": 0.5}))
                    .collect::<Vec<_>>(),
            )
            .unwrap(),
        )),
        // page 2 short
        Ok(resp_json(200, r#"[{"address":"0xff","winrate":"1"}]"#)),
        // TpaPreload head
        Ok(resp_json(200, r#"[{"id":10}]"#)),
        // ticks page with block_time around since
        Ok(resp_json(
            200,
            r#"[{"id":9,"block_time":"2026-01-01T00:00:05.000Z"},{"id":8,"block_time":"2025-12-31T23:59:00.000Z"}]"#,
        )),
        // token profiles page
        Ok(resp_json(200, r#"[{"token_address":"0xAbC","category":"normal"}]"#)),
    ]);
    let store = store_with(&t);
    let map = store.load_fresh_wallet_winrates().unwrap();
    assert_eq!(map.len(), 1001);
    assert_eq!(map.get("0xff"), Some(&1.0));
    let reqs = t.requests();
    assert!(reqs[0].url.contains("order=address.asc"));
    assert!(reqs[0].url.contains("limit=1000"));
    assert!(reqs[1].url.contains("address=gt."));

    let since = richer_engine::traits::iso_from_ms(1_767_225_600_000.0); // 2026-01-01? computed below
    let _ = since;
    let since_ms = richer_engine::entities::parse_date_ms(&json!("2026-01-01T00:00:00.000Z")).unwrap();
    let ticks = store.load_recent_wallet_ticks(since_ms).unwrap();
    assert_eq!(ticks.len(), 1);
    assert_eq!(ticks[0]["id"], 9);
    let profiles = store.load_token_profiles().unwrap();
    assert_eq!(profiles.len(), 1);
    assert!(profiles.contains_key("0xabc"));
}

// ───────────────────────────── chain RPC / oracle ─────────────────────────────

fn rpc_ok(id: u64, result: Value) -> Result<RawHttpResponse, String> {
    Ok(resp_json(
        200,
        &json!({"jsonrpc": "2.0", "id": id, "result": result}).to_string(),
    ))
}

fn rpc_err(id: u64, error: Value) -> Result<RawHttpResponse, String> {
    Ok(resp_json(
        200,
        &json!({"jsonrpc": "2.0", "id": id, "error": error}).to_string(),
    ))
}

#[test]
fn http_chain_rpc_encodes_requests_and_parses_responses() {
    let t = SharedTransport::new(vec![
        rpc_ok(1, json!("0x38")),                       // eth_chainId
        rpc_ok(2, json!("0xde0b6b3a7640000")),          // eth_getBalance (1 BNB)
        rpc_ok(3, json!("0x6000")),                     // eth_getCode
        rpc_ok(4, json!("0x0000000000000000000000000000000000000000000000000de0b6b3a7640000")), // eth_call
        rpc_ok(5, json!("0x3b9aca00")),                 // eth_gasPrice (1 gwei)
        rpc_ok(6, json!("0x5208")),                     // eth_estimateGas
        rpc_ok(7, json!("0x5")),                        // eth_getTransactionCount
        rpc_ok(8, json!("0xabc...hash")),               // eth_sendRawTransaction
        rpc_ok(9, Value::Null),                         // get_transaction -> None
        rpc_ok(10, json!({"hash":"0x1"})),              // get_transaction -> Some
        rpc_ok(11, Value::Null),                        // receipt miss
        rpc_ok(12, json!({
            "transactionHash":"0xabc...hash",
            "blockNumber":"0x10",
            "gasUsed":"0x5208",
            "effectiveGasPrice":"0x3b9aca00",
            "status":"0x1",
            "logs":[{"address":"0xtok","topics":["0xt0"],"data":"0x0102"}]
        })),
        rpc_ok(13, json!("0x20")),                      // blockNumber
        rpc_ok(14, json!("0x64")),                      // wait receipt (second poll? actually receipt next)
    ]);
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let rpc = HttpChainRpc::new("https://rpc.example", t.clone(), clock.clone());
    assert_eq!(rpc.get_chain_id().unwrap(), U256::from_u64(56));
    assert_eq!(rpc.get_balance("0xabc").unwrap().to_dec_string(), "1000000000000000000");
    assert_eq!(rpc.get_code("0xabc").unwrap(), "0x6000");
    let call = rpc.call("0xrouter", &[0x12, 0x34], None).unwrap();
    assert_eq!(call.len(), 32);
    let fee = rpc.get_fee_data().unwrap();
    assert_eq!(fee.gas_price.unwrap().to_dec_string(), "1000000000");
    let est = rpc
        .estimate_gas(&TxRequest {
            from: Some("0xabc".into()),
            to: Some("0xdef".into()),
            data: vec![0xaa],
            value: U256::from_u64(5),
            gas_limit: None,
            gas_price: None,
        })
        .unwrap();
    assert_eq!(est.to_dec_string(), "21000");
    assert_eq!(rpc.get_transaction_count("0xabc", "pending").unwrap(), 5);
    let sent = rpc.broadcast_raw_transaction(&[1, 2, 3]).unwrap();
    assert_eq!(sent.hash, "0xabc...hash");
    assert!(rpc.get_transaction("0xhash").unwrap().is_none());
    assert_eq!(rpc.get_transaction("0xhash").unwrap().unwrap().hash, "0x1");
    assert!(rpc.get_transaction_receipt("0xabc...hash").unwrap().is_none());
    let receipt = rpc.get_transaction_receipt("0xabc...hash").unwrap().unwrap();
    assert_eq!(receipt.block_number, 16);
    assert_eq!(receipt.status, Some(1));
    assert_eq!(receipt.gas_used.to_dec_string(), "21000");
    assert_eq!(receipt.logs[0].address, "0xtok");
    assert_eq!(receipt.logs[0].data, vec![1, 2]);
    assert_eq!(rpc.get_block_number().unwrap(), 32);

    // Wait polling: first call returns result 0x64 (a valid receipt-like value
    // would be object; here we verify timeout path separately below).
    let reqs = t.requests();
    assert_eq!(reqs[0].url, "https://rpc.example");
    let method_of = |i: usize| -> String {
        let body: Value = serde_json::from_str(reqs[i].body.as_deref().unwrap()).unwrap();
        body["method"].as_str().unwrap().to_string()
    };
    let body_of = |i: usize| -> Value {
        serde_json::from_str(reqs[i].body.as_deref().unwrap()).unwrap()
    };
    assert_eq!(method_of(0), "eth_chainId");
    assert_eq!(method_of(1), "eth_getBalance");
    let body = body_of(1);
    assert_eq!(body["params"][0], "0xabc");
    assert_eq!(body["params"][1], "latest");
    assert_eq!(method_of(3), "eth_call");
    let body = body_of(3);
    assert_eq!(body["params"][0]["data"], "0x1234");
    assert_eq!(body["params"][1], "latest");
    assert_eq!(method_of(5), "eth_estimateGas");
    assert_eq!(body_of(5)["params"][0]["value"], "0x5");
    assert_eq!(method_of(7), "eth_sendRawTransaction");
    assert_eq!(body_of(7)["params"][0], "0x010203");
}

#[test]
fn http_chain_rpc_error_shapes_and_wait_timeout() {
    let t = SharedTransport::new(vec![
        rpc_err(1, json!({
            "message": "execution reverted",
            "code": "CALL_EXCEPTION",
            "data": "0x6a855977",
            "revert": {"data": "0xdead"},
            "transaction": {"serialized": "0xsigned"},
            "info": {"payload": {"params": ["0xfrominfo"]}, "error": {"data": "0xinfo"}}
        })),
        // wait_for_transaction: two null receipt polls, then timeout
        rpc_ok(2, Value::Null),
        rpc_ok(3, Value::Null),
        // success after polling
        rpc_ok(4, Value::Null),
        rpc_ok(5, json!({"transactionHash":"0xh","blockNumber":"0x1","gasUsed":"0x1","status":"0x1","logs":[]})),
    ]);
    let clock = Arc::new(ManualLiveClock::new(1000.0));
    let rpc = HttpChainRpc::new("https://rpc.example", t.clone(), clock.clone());
    let err = rpc.get_chain_id().unwrap_err();
    assert_eq!(err.code.as_deref(), Some("CALL_EXCEPTION"));
    assert!(err.is_native_to_quote_swap_not_supported());
    assert_eq!(err.info_payload_params0.as_deref(), Some("0xfrominfo"));
    assert_eq!(err.info_error_data.as_deref(), Some("0xinfo"));
    assert_eq!(err.revert_data.as_deref(), Some("0xdead"));
    assert_eq!(err.transaction_serialized.as_deref(), Some("0xsigned"));
    assert_eq!(err.raw_tx_candidate().as_deref(), Some("0xfrominfo"));

    let timeout_err = rpc.wait_for_transaction("0xhh", 1, 1000.0).unwrap_err();
    assert!(timeout_err.is_timeout_err());
    assert_eq!(timeout_err.code.as_deref(), Some("TIMEOUT"));
    assert_eq!(clock.sleeps(), vec![500.0, 500.0]);
    let receipt = rpc.wait_for_transaction("0xhh", 1, 5000.0).unwrap();
    assert_eq!(receipt.hash, "0xh");
    assert_eq!(receipt.status, Some(1));
}

fn encode_amounts_out(amounts: &[U256]) -> Vec<u8> {
    // ABI: offset(32), len(32), then u256 words.
    let mut out = Vec::new();
    out.extend_from_slice(&U256::from_u64(32).to_be_bytes_32());
    out.extend_from_slice(&U256::from_u64(amounts.len() as u64).to_be_bytes_32());
    for a in amounts {
        out.extend_from_slice(&a.to_be_bytes_32());
    }
    out
}

fn hex_of(bytes: &[u8]) -> String {
    let mut s = String::from("0x");
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

struct StubRpc {
    call_result: Vec<u8>,
    calls: Mutex<Vec<(String, Vec<u8>)>>,
}

impl AdapterChainRpc for StubRpc {
    fn get_chain_id(&self) -> Result<U256, RpcError> {
        Ok(U256::from_u64(56))
    }
    fn get_balance(&self, _addr: &str) -> Result<U256, RpcError> {
        Ok(U256::ZERO)
    }
    fn get_code(&self, _addr: &str) -> Result<String, RpcError> {
        Ok("0x6000".to_string())
    }
    fn call(&self, to: &str, data: &[u8], _tag: Option<&str>) -> Result<Vec<u8>, RpcError> {
        self.calls.lock().unwrap().push((to.to_string(), data.to_vec()));
        Ok(self.call_result.clone())
    }
    fn get_fee_data(&self) -> Result<FeeData, RpcError> {
        Ok(FeeData::default())
    }
    fn estimate_gas(&self, _tx: &TxRequest) -> Result<U256, RpcError> {
        Ok(U256::from_u64(21000))
    }
    fn get_transaction_count(&self, _addr: &str, _tag: &str) -> Result<u64, RpcError> {
        Ok(0)
    }
    fn broadcast_raw_transaction(&self, _raw: &[u8]) -> Result<TxResponse, RpcError> {
        Ok(TxResponse { hash: "0x0".to_string() })
    }
    fn get_transaction(&self, _hash: &str) -> Result<Option<TxResponse>, RpcError> {
        Ok(None)
    }
    fn get_transaction_receipt(&self, _hash: &str) -> Result<Option<TxReceipt>, RpcError> {
        Ok(None)
    }
    fn wait_for_transaction(
        &self,
        _hash: &str,
        _confirmations: u64,
        _timeout_ms: f64,
    ) -> Result<TxReceipt, RpcError> {
        Err(RpcError::timeout("timeout"))
    }
    fn get_block_number(&self) -> Result<u64, RpcError> {
        Ok(1)
    }
}

#[test]
fn rpc_price_oracle_calls_pcs_wbnb_usdt_and_caches() {
    let amounts = vec![U256::from_u64(1_000_000_000_000_000_000), U256::from_dec_str("600000000000000000000").unwrap()];
    let stub = Arc::new(StubRpc {
        call_result: encode_amounts_out(&amounts),
        calls: Mutex::new(Vec::new()),
    });
    let oracle = RpcPriceOracle::new(stub.clone());
    assert_eq!(oracle.bnb_usd(), None);
    assert_eq!(oracle.refresh_bnb_usd_once(), Some(600.0));
    assert_eq!(oracle.bnb_usd(), Some(600.0));
    let calls = stub.calls.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0].0, "0x10ED43C718714eb63d5aA57B78B54704E256024E");
    // selector getAmountsOut(address[],) = 0xd06ca61f
    assert_eq!(&calls[0].1[..4], &[0xd0, 0x6c, 0xa6, 0x1f]);
}

#[test]
fn http_chain_rpc_implements_engine_erc20_balance_and_native_balance() {
    let price = U256::from_u64(1_000_000_000_000_000_000);
    let bal_bytes = price.to_be_bytes_32();
    let t = SharedTransport::new(vec![
        rpc_ok(1, json!(hex_of(&bal_bytes))), // erc20 balanceOf -> 1.0
        rpc_ok(2, json!("0xde0b6b3a7640000")), // native -> 1.0
    ]);
    let rpc = HttpChainRpc::new("https://rpc.example", t, Arc::new(ManualLiveClock::new(0.0)));
    assert_eq!(
        EngineChainRpc::erc20_balance_of(
            &rpc,
            "0x1111111111111111111111111111111111111111",
            "0x2222222222222222222222222222222222222222"
        )
        .unwrap(),
        Some(1.0)
    );
    assert_eq!(
        EngineChainRpc::native_balance(&rpc, "0x2222222222222222222222222222222222222222").unwrap(),
        "1.0"
    );
}

// ───────────────────────────── trader factory / wallet ─────────────────────────────

struct FakeWallet {
    addr: String,
}

impl Wallet for FakeWallet {
    fn address(&self) -> String {
        self.addr.clone()
    }
    fn private_key(&self) -> Option<String> {
        None
    }
    fn get_nonce(&self, _tag: &str) -> Result<u64, String> {
        Ok(7)
    }
    fn begin_pending_nonce(&self) -> Arc<dyn PendingNonce> {
        Arc::new(ReadyPendingNonce(Ok(7)))
    }
    fn sign_legacy_tx(&self, _tx: &richer_engine::r#abstract::live::adapters::LegacyTx) -> Result<Vec<u8>, String> {
        Ok(vec![1, 2, 3])
    }
}

struct FakeWalletFactory {
    addr: String,
}

impl WalletFactory for FakeWalletFactory {
    fn create(&self, _pk: &str, _provider: Arc<dyn AdapterChainRpc>) -> Result<Arc<dyn Wallet>, String> {
        Ok(Arc::new(FakeWallet { addr: self.addr.clone() }))
    }
}

#[test]
fn prod_trader_factory_builds_real_traders_with_shared_signer() {
    let stub = Arc::new(StubRpc {
        call_result: Vec::new(),
        calls: Mutex::new(Vec::new()),
    });
    let clock = Arc::new(ManualLiveClock::new(0.0));
    let logger = Arc::new(richer_engine::r#abstract::live::adapters::RecordingLiveLogger::new());
    let latency = Arc::new(richer_engine::r#abstract::live::adapters::RecordingLatencySink::new());
    let wf = Arc::new(FakeWalletFactory {
        addr: "0x1111111111111111111111111111111111111111".to_string(),
    });
    let factory = ProdTraderFactory::new(stub.clone(), clock, logger, latency, wf);
    let pk = format!("0x{}", "1".repeat(64));
    let mut fm = factory
        .create_with_config("fourmeme", Some("https://rpc.example"), &json!({"trading": {"maxGasPrice": 10}}))
        .unwrap();
    fm.set_wallet(&pk).unwrap();
    assert_eq!(
        fm.wallet_address().as_deref(),
        Some("0x1111111111111111111111111111111111111111")
    );
    assert_eq!(fm.wallet_private_key().as_deref(), Some(pk.as_str()));
    assert_eq!(fm.network_rpc_url().as_deref(), Some("https://rpc.example"));
    assert!(!fm.is_pcs_trader());
    let mut flap = factory.create("flap", Some("https://rpc.example")).unwrap();
    flap.set_wallet(&pk).unwrap();
    flap.share_signer_from(fm.as_ref()).unwrap();
    assert_eq!(
        flap.wallet_address().as_deref(),
        Some("0x1111111111111111111111111111111111111111")
    );
    let mut pcs = factory.create("pancakeswap-v2", Some("https://rpc.example")).unwrap();
    pcs.set_wallet(&pk).unwrap();
    pcs.share_signer_from(fm.as_ref()).unwrap();
    assert!(pcs.is_pcs_trader());
    // Unknown kind fails with the factory's exact error shape.
    let err = match factory.create("gang", None) {
        Err(e) => e,
        Ok(_) => panic!("expected unsupported trader error"),
    };
    assert!(err.contains("不支持的交易器类型: gang"), "{err}");
}

#[test]
fn secp256k1_wallet_factory_derives_ethers_address_and_fails_loud_on_bad_key() {
    let stub: Arc<dyn AdapterChainRpc> = Arc::new(StubRpc {
        call_result: Vec::new(),
        calls: Mutex::new(Vec::new()),
    });
    let factory = Secp256k1WalletFactory::new();
    let pk = format!("0x{}", "0".repeat(63)) + "1";
    let wallet = factory
        .create(&pk, stub.clone())
        .unwrap_or_else(|e| panic!("valid key rejected: {e}"));
    assert_eq!(wallet.address(), "0x7E5F4552091A69125d5DfCb7b8C2659029395Bdf");
    assert_eq!(wallet.private_key().as_deref(), Some(pk.as_str()));

    let err = match factory.create("0x11", stub.clone()) {
        Err(e) => e,
        Ok(_) => panic!("expected invalid key failure"),
    };
    assert!(err.contains("Invalid private key length"), "{err}");
    let err2 = match factory.create(&format!("0x{}", "0".repeat(64)), stub.clone()) {
        Err(e) => e,
        Ok(_) => panic!("expected zero key failure"),
    };
    assert!(err2.contains("Expected valid bigint: 0 < bigint < curve.n"), "{err2}");
    let err3 = match factory.create(&format!("0x{}", "f".repeat(64)), stub) {
        Err(e) => e,
        Ok(_) => panic!("expected out-of-range key failure"),
    };
    assert!(err3.contains("Expected valid bigint: 0 < bigint < curve.n"), "{err3}");
}

// ───────────────────────────── gate / system / support ─────────────────────────────

#[test]
fn production_gate_services_construct_from_config_and_pack_flags() {
    let flags = GateModuleFlags::from_pack_modules(Some(&json!({
        "cheatCheck": "v2",
        "actFrontGate": "v2",
        "buyPointCheck": "v1",
        "factorCheck": "v2"
    })));
    assert!(flags.cheat_check && flags.cheat_factor_mode);
    assert!(flags.act_front_gate);
    assert!(flags.buy_point_check && !flags.buy_point_factor_mode);
    assert!(flags.factor_check);
    let flags_empty = GateModuleFlags::from_pack_modules(None);
    assert_eq!(flags_empty, GateModuleFlags::default());

    let ws = json!({
        "cheatCheck": {"enabled": false, "gate": {"awaitMs": 15000}},
        "buyPointCheck": {"enabled": false, "factorCheck": {"tailDipOrganicExempt": true}}
    });
    let mut svc = build_production_gate_services(&ws, &flags_empty, &json!({})).unwrap();
    assert!(svc.has_tpa_service());
    // Construction with a TPA config override still succeeds.
    let svc2 = build_production_gate_services(&ws, &flags, &json!({"tpaGate": {"profileLookbackDays": 7}}));
    assert!(svc2.is_ok());
    let _ = svc.prepare_gate_layer("0x1", &richer_strategy::JsVal::Null, &richer_strategy::JsVal::Null, &richer_strategy::JsVal::Null);
}

#[test]
fn system_clock_ids_env_fs_roster_probe_and_lock_adapters() {
    let clock = SystemEngineClock;
    assert!(clock.now_ms() > 0.0);
    assert!(clock.now_iso().ends_with('Z'));
    let live = SystemLiveClock;
    assert!(live.now_ms() > 0.0);
    let ids = SystemIdGenerator::new();
    let a = ids.uuid_v4();
    let b = ids.uuid_v4();
    assert_eq!(a.len(), 36);
    assert_ne!(a, b);
    assert!(ids.portfolio_id(1, 1000.0).starts_with("portfolio_1_"));
    assert!(ids.trade_id(1000.0).starts_with("trade_1000_"));
    assert!(ids.engine_id("cls", 1000.0).starts_with("cls_1000_"));

    let env = StdEnvConfig::from_pairs(&[("A", "1"), ("B", "x=y")]);
    assert_eq!(env.get_env("A").as_deref(), Some("1"));
    assert_eq!(env.get_env("MISSING"), None);

    let base = std::env::temp_dir().join(format!("rm-m5-prod-sys-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&base);
    std::fs::create_dir_all(&base).unwrap();
    let lock_path = base.join("roster.json");
    let roster = StdRosterLoader::new(base.to_string_lossy().to_string());
    std::fs::write(&lock_path, r#"{"wallets":[]}"#).unwrap();
    assert_eq!(roster.load_json("roster.json").unwrap()["wallets"], json!([]));
    assert!(roster.load_json("missing.json").is_err());

    let mut fs = StdFileSystem;
    let f = base.join("f.txt");
    fs.write_exclusive(&f.to_string_lossy(), "hello").unwrap();
    assert_eq!(fs.read_to_string(&f.to_string_lossy()).unwrap(), "hello");
    assert!(matches!(
        fs.write_exclusive(&f.to_string_lossy(), "again"),
        Err(richer_engine::traits::FsWriteError::AlreadyExists)
    ));
    assert_eq!(fs.read_to_string_optional(&f.to_string_lossy()).unwrap().as_deref(), Some("hello"));
    assert_eq!(fs.read_to_string_optional(&base.join("none").to_string_lossy()).unwrap(), None);
    fs.remove_file(&f.to_string_lossy()).unwrap();
    assert!(matches!(
        fs.remove_file(&f.to_string_lossy()),
        Err(richer_engine::traits::FsWriteError::NotFound)
    ));

    let probe = StdProcessProbe;
    assert!(probe.is_pid_alive(std::process::id() as i64));
    assert!(!probe.is_pid_alive(-5));
    assert!(!probe.is_pid_alive(0));

    let lock = EngineLockManager {
        clock: Arc::new(SystemEngineClock),
        tmpdir: base.to_string_lossy().to_string(),
        argv: vec!["richer".into(), "engine".into(), "-e".into(), "exp-lock".into()],
        pid: std::process::id() as i64,
    };
    assert!(lock.acquire("exp-lock").unwrap());
    let lock_file = base.join("richer-js-exp-exp-lock.lock");
    assert!(lock_file.exists());
    let payload: Value = serde_json::from_str(&std::fs::read_to_string(&lock_file).unwrap()).unwrap();
    assert_eq!(payload["pid"], std::process::id() as i64);
    lock.release("exp-lock").unwrap();
    assert!(!lock_file.exists());
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn support_crypto_decryptor_and_alert_event_sinks() {
    struct FixedRandom;
    impl richer_engine::support::crypto::RandomSource for FixedRandom {
        fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String> {
            Ok((0..len).map(|i| i as u8).collect())
        }
    }
    let env = StdEnvConfig::from_pairs(&[("ENCRYPTION_KEY", "test-encryption-key-1234567890abcdef")]);
    let crypto = CryptoUtils::from_env(&env, Some(Arc::new(FixedRandom)));
    let enc = crypto.encrypt("secret").unwrap();
    assert_eq!(WalletDecryptor::decrypt(&crypto, &enc).unwrap(), "secret");
    let no_key = CryptoUtils::from_env(&StdEnvConfig::from_pairs(&[]), None);
    assert_eq!(
        WalletDecryptor::decrypt(&no_key, "deadbeef:deadbeef:deadbeef").unwrap_err(),
        "数据解密失败"
    );

    let sink = richer_engine::r#abstract::live::adapters::prod::ProdAlertSink {
        logger: Arc::new(richer_engine::r#abstract::live::adapters::NoopLiveLogger),
        experiment_id: "exp-1".to_string(),
        notifier: None,
    };
    use richer_engine::traits::AlertSink;
    assert!(sink.send_message("t", "m"));

    // ProdEventSink: nil experimentInfo does not error (service swallows/logs).
    let event_logger: Arc<dyn richer_engine::support::event::EventLogger> =
        Arc::new(richer_engine::r#abstract::live::adapters::prod::StdThreeArgLogger);
    let svc = ExperimentEventService::new(None, &env, event_logger);
    let event_sink = richer_engine::r#abstract::live::adapters::prod::ProdEventSink {
        service: Arc::new(svc),
    };
    use richer_engine::traits::EventSink;
    assert!(event_sink.create_event(&json!({}), &Value::Null).is_ok());
}

#[test]
fn telegram_http_safe_curl_config_uses_post_and_hides_token_from_argv() {
    let t = SharedTransport::new(vec![Ok(resp_json(200, r#"{"ok":true,"result":{}}"#))]);
    let http = CurlTelegramHttp::with_transport(Box::new(t.clone()));
    let resp = richer_engine::r#abstract::live::adapters::TelegramHttp::post_json(
        &http,
        "https://api.telegram.org/botSECRET/sendMessage",
        &json!({"chat_id": 1, "text": "hi"}),
    )
    .unwrap();
    assert_eq!(resp.status, 200);
    assert!(resp.ok());
    let reqs = t.requests();
    assert_eq!(reqs[0].method, "POST");
    assert_eq!(reqs[0].url, "https://api.telegram.org/botSECRET/sendMessage");
    assert_eq!(reqs[0].body.as_deref(), Some(r#"{"chat_id":1,"text":"hi"}"#));
    let config = build_curl_config(&reqs[0]).unwrap();
    assert!(config.contains("botSECRET"));
    let args = build_curl_args(&reqs[0], 15000, "/tmp/tg.conf");
    assert!(!args.join(" ").contains("SECRET"));
}

#[test]
fn unavailable_external_market_factory_returns_explicit_error() {
    let mut f = richer_engine::r#abstract::live::adapters::prod::UnavailableExternalMarketFactory;
    let err = match richer_engine::traits::ExternalMarketFactory::create(&mut f, "exp", &json!({})) {
        Err(e) => e,
        Ok(_) => panic!("expected watcher unavailable error"),
    };
    assert_eq!(err, WSS_TRANSPORT_UNAVAILABLE);
}

struct RecordingTrader {
    base: BaseTrader,
    buy_seen: Arc<Mutex<Option<(String, String, TradeOptions)>>>,
    sell_seen: Arc<Mutex<Option<(String, String, TradeOptions)>>>,
}

impl ITrader for RecordingTrader {
    fn base(&self) -> &BaseTrader {
        &self.base
    }
    fn base_mut(&mut self) -> &mut BaseTrader {
        &mut self.base
    }
    fn kind(&self) -> &'static str {
        "recording"
    }
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        self.base.set_wallet(private_key)
    }
    fn check_liquidity(&mut self, _token: &str, _amount: &AmountInput, _flag: bool) -> Value {
        Value::Null
    }
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        *self.buy_seen.lock().unwrap() = Some((
            token_address.to_string(),
            amount_in.js_display(),
            options.clone(),
        ));
        Ok(TraderResult {
            success: true,
            transaction_hash: Some("0xbuy".to_string()),
            actual_amount_out: Some("123.5".to_string()),
            gas_used: Some("21000".to_string()),
            gas_price: Some("1000000000".to_string()),
            protocol: Some("FakeProto".to_string()),
            method: Some("fakeBuy".to_string()),
            preflight_reject: false,
            ..Default::default()
        })
    }
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out: &AmountInput,
        options: &TradeOptions,
    ) -> Result<TraderResult, String> {
        *self.sell_seen.lock().unwrap() = Some((
            token_address.to_string(),
            amount_out.js_display(),
            options.clone(),
        ));
        Ok(TraderResult {
            success: true,
            tx_hash: Some("0xsell".to_string()),
            actual_received: Some("0.42".to_string()),
            gas_used: Some("22000".to_string()),
            gas_price: Some("1000000000".to_string()),
            protocol: Some("FakeProto".to_string()),
            method: Some("fakeSell".to_string()),
            ..Default::default()
        })
    }
    fn get_token_price(&mut self, _token: &str) -> String {
        "0".to_string()
    }
}

#[test]
fn prod_trader_adapter_maps_engine_options_and_results() {
    let stub = Arc::new(StubRpc {
        call_result: Vec::new(),
        calls: Mutex::new(Vec::new()),
    });
    let deps = TraderDeps::new(
        stub,
        Arc::new(ManualLiveClock::new(0.0)),
        Arc::new(richer_engine::r#abstract::live::adapters::RecordingLiveLogger::new()),
        Arc::new(richer_engine::r#abstract::live::adapters::RecordingLatencySink::new()),
        Arc::new(PureAddressCodec),
        Arc::new(FakeWalletFactory {
            addr: "0x1111111111111111111111111111111111111111".to_string(),
        }),
    );
    let base = BaseTrader::new(
        &json!({"network": {"rpcUrl": "https://rpc.example"}, "trading": {"maxGasPrice": 10}}),
        deps,
        "RecordingTrader",
        None,
    );
    let buy_seen = Arc::new(Mutex::new(None));
    let sell_seen = Arc::new(Mutex::new(None));
    let rec = RecordingTrader {
        base,
        buy_seen: buy_seen.clone(),
        sell_seen: sell_seen.clone(),
    };
    let mut adapter = ProdTraderAdapter { inner: Box::new(rec) };
    let pk = format!("0x{}", "1".repeat(64));
    adapter.set_wallet(&pk).unwrap();
    let buy = adapter
        .buy_token(
            "0xtoken",
            "1000000000000000000",
            &BuyTokenOptions {
                slippage_tolerance: 20.0,
                max_gas_price: 10.0,
                min_out_ratio: 0.5,
                expected_token_out: Some(3.25),
            },
        )
        .unwrap();
    assert!(buy.success);
    assert_eq!(buy.tx_hash.as_deref(), Some("0xbuy"));
    assert_eq!(buy.actual_amount_out.as_deref(), Some("123.5"));
    assert_eq!(buy.gas_used.as_deref(), Some("21000"));
    assert_eq!(buy.gas_price.as_deref(), Some("1000000000"));
    assert_eq!(buy.protocol.as_deref(), Some("FakeProto"));
    assert_eq!(buy.method.as_deref(), Some("fakeBuy"));
    assert!(!buy.preflight_reject);
    {
        let seen = buy_seen.lock().unwrap();
        let (tok, amt, opts) = seen.as_ref().unwrap();
        assert_eq!(tok, "0xtoken");
        assert_eq!(amt, "1000000000000000000");
        assert_eq!(opts.slippage_tolerance, Some(20.0));
        assert_eq!(opts.max_gas_price, Some(10.0));
        assert_eq!(opts.min_out_ratio, Some(0.5));
        assert_eq!(opts.expected_token_out, AssertArg::Number(3.25));
        assert_eq!(opts.expected_native_out, AssertArg::Missing);
    }

    let sell = adapter
        .sell_token(
            "0xtoken",
            "42",
            &SellTokenOptions::Platform {
                slippage_tolerance: 15.0,
                max_gas_price: 8.0,
                min_out_ratio: 0.6,
                expected_native_out: Some(0.7),
            },
        )
        .unwrap();
    assert!(sell.success);
    assert_eq!(sell.tx_hash.as_deref(), Some("0xsell"));
    assert_eq!(sell.actual_received.as_deref(), Some("0.42"));
    {
        let seen = sell_seen.lock().unwrap();
        let (_, amt, opts) = seen.as_ref().unwrap();
        assert_eq!(amt, "42");
        assert_eq!(opts.slippage_tolerance, Some(15.0));
        assert_eq!(opts.expected_native_out, AssertArg::Number(0.7));
    }

    let pcs = adapter
        .sell_token(
            "0xtoken",
            "43",
            &SellTokenOptions::Pcs {
                slippage: 0.1,
                quote_address: Some("0xq".to_string()),
                quote_token: Some("0xq2".to_string()),
            },
        )
        .unwrap();
    assert!(pcs.success);
    {
        let seen = sell_seen.lock().unwrap();
        let (_, _, opts) = seen.as_ref().unwrap();
        assert_eq!(opts.slippage, Some(0.1));
        assert_eq!(opts.quote_address.as_deref(), Some("0xq"));
        assert_eq!(opts.quote_token.as_deref(), Some("0xq2"));
        assert_eq!(opts.slippage_tolerance, None);
    }
}


// ───────────────────────────── QA fixes: B2 / N2 / N3 ─────────────────────────────

#[test]
fn dotenv_file_never_overrides_process_env_b2() {
    let path = std::env::temp_dir().join(format!(
        "rm-m5-prod-dotenv-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::write(
        &path,
        "RICHER_ENGINE_TEST_MODE=0\nSUPABASE_URL=http://file\nSUPABASE_SERVICE_KEY=file-key\nANKR_HTTP_RPC_URL=http://file-rpc\nONLY_IN_FILE=from_file\nONLY_IN_FILE=second_wins\nPROC_DUP=file_first\nPROC_DUP=file_second\n",
    )
    .unwrap();
    let env = StdEnvConfig::from_pairs(&[
        ("RICHER_ENGINE_TEST_MODE", "1"),
        ("SUPABASE_URL", "http://proc"),
        ("SUPABASE_SERVICE_KEY", "proc-key"),
        ("ANKR_HTTP_RPC_URL", "http://proc-rpc"),
        ("PROC_DUP", "proc_wins"),
    ])
    .with_dotenv_file(&path.to_string_lossy());
    let _ = std::fs::remove_file(&path);
    assert_eq!(env.get_env("RICHER_ENGINE_TEST_MODE").as_deref(), Some("1"));
    assert_eq!(env.get_env("SUPABASE_URL").as_deref(), Some("http://proc"));
    assert_eq!(env.get_env("SUPABASE_SERVICE_KEY").as_deref(), Some("proc-key"));
    assert_eq!(env.get_env("ANKR_HTTP_RPC_URL").as_deref(), Some("http://proc-rpc"));
    // Missing keys are filled from the dotenv file; within-file duplicate uses
    // the LAST value (Node dotenv 16.6.1 parse semantics verified locally).
    assert_eq!(env.get_env("ONLY_IN_FILE").as_deref(), Some("second_wins"));
    // Process env still wins over a duplicate-only-in-file key.
    assert_eq!(env.get_env("PROC_DUP").as_deref(), Some("proc_wins"));
}

#[test]
fn dotenv_file_matches_node_dotenv_16_6_1_b1_b2() {
    let path = std::env::temp_dir().join(format!(
        "rm-m5-prod-dotenv-parity-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    std::fs::write(
        &path,
        concat!(
            "\u{FEFF}BOM_FIRST=bom_value\r\n",
            "ENCRYPTION_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAA#\n",
            "INLINE_COMMENT=abc # trailing comment\n",
            "HASH_NO_SPACE=abc#def\n",
            "COMMENT_ONLY_EMPTY= #comment\n",
            "HASH_LEADING=#comment\n",
            "QUOTED_TRAILING=\"hello\" # tail\n",
            "export EXPORT_KEY=from_export\n",
            "COLON_SEP: colon_value\n",
            "UNCLOSED=\"unclosed\n",
            "MULTI=\"line1\n",
            "line2\"\n",
            "DUP=first\n",
            "DUP=second\n",
            "PROC_WIN=file\n",
            "ESCAPED=\"a\\nb\\rc\"\n",
            "SINGLE='a\\nb'\n",
        ),
    )
    .unwrap();
    let env = StdEnvConfig::from_pairs(&[("PROC_WIN", "proc")])
        .with_dotenv_file(&path.to_string_lossy());
    let _ = std::fs::remove_file(&path);

    // B1: unquoted `#` truncates (synthetic 26-char key + trailing `#`).
    let key = env.get_env("ENCRYPTION_KEY").expect("ENCRYPTION_KEY present");
    assert_eq!(key.len(), 26);
    assert!(!key.ends_with('#'));
    assert_eq!(key, "AAAAAAAAAAAAAAAAAAAAAAAAAA");

    // B2: Node dotenv@16.6.1 edge semantics.
    assert_eq!(env.get_env("BOM_FIRST").as_deref(), Some("bom_value"));
    assert_eq!(env.get_env("INLINE_COMMENT").as_deref(), Some("abc"));
    assert_eq!(env.get_env("HASH_NO_SPACE").as_deref(), Some("abc"));
    assert_eq!(env.get_env("COMMENT_ONLY_EMPTY").as_deref(), Some(""));
    assert_eq!(env.get_env("HASH_LEADING").as_deref(), Some(""));
    assert_eq!(env.get_env("QUOTED_TRAILING").as_deref(), Some("hello"));
    assert_eq!(env.get_env("EXPORT_KEY").as_deref(), Some("from_export"));
    assert_eq!(env.get_env("export EXPORT_KEY"), None);
    assert_eq!(env.get_env("COLON_SEP").as_deref(), Some("colon_value"));
    assert_eq!(env.get_env("UNCLOSED").as_deref(), Some("\"unclosed"));
    assert_eq!(env.get_env("MULTI").as_deref(), Some("line1\nline2"));
    assert_eq!(env.get_env("DUP").as_deref(), Some("second"));
    assert_eq!(env.get_env("PROC_WIN").as_deref(), Some("proc"));
    assert_eq!(env.get_env("ESCAPED").as_deref(), Some("a\nb\rc"));
    assert_eq!(env.get_env("SINGLE").as_deref(), Some("a\\nb"));
}

#[test]
fn dotenv_file_non_utf8_bytes_decode_lossily_like_node_n_d() {
    // QA N-d: Node `fs.readFileSync(path, 'utf8')` replaces invalid bytes with
    // U+FFFD and still parses the file; the engine loader must do the same
    // instead of ignoring the whole file on a UTF-8 error.
    let path = std::env::temp_dir().join(format!(
        "rm-m5-prod-dotenv-bytes-{}-{}.env",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let mut bytes: Vec<u8> = Vec::new();
    bytes.extend_from_slice(b"A=\"x");
    bytes.push(0xff);
    bytes.extend_from_slice(b"y\"\r\nKEEP=file\r\nPROC=file\r\n");
    std::fs::write(&path, &bytes).unwrap();
    let env = StdEnvConfig::from_pairs(&[("KEEP", "proc")])
        .with_dotenv_file(&path.to_string_lossy());
    let _ = std::fs::remove_file(&path);
    assert_eq!(env.get_env("A").as_deref(), Some("x\u{fffd}y"));
    assert_eq!(env.get_env("KEEP").as_deref(), Some("proc"));
    assert_eq!(env.get_env("PROC").as_deref(), Some("file"));
}

#[test]
fn prod_gate_services_factory_create_forwards_jsval_modules_n2() {
    use richer_strategy::JsVal;
    let ws = json!({
        "cheatCheck": {"enabled": false},
        "buyPointCheck": {"enabled": false, "factorCheck": {}}
    });
    let t = SharedTransport::new(vec![]);
    let factory = ProdGateServicesFactory {
        store: store_with(&t),
        dry_run: true,
    };
    let modules = JsVal::object_pairs([
        ("cheatCheck", JsVal::str("v2")),
        ("actFrontGate", JsVal::str("v2")),
        ("buyPointCheck", JsVal::str("v2")),
        ("factorCheck", JsVal::str("v2")),
        ("ignoredUndefined", JsVal::Undefined),
    ]);
    let mut svc = factory.create(&ws, Some(&modules), &json!({})).expect("create");
    // Enabled modules are observable: empty token reaches the enabled-path
    // invalid_token validation rather than the `disabled` short-circuit.
    let af = svc.evaluate_act_front("", &JsVal::Null, &JsVal::Null, &JsVal::Null);
    assert_eq!(af.prop("status").as_str(), Some("invalid_token"));
    let fp = svc
        .evaluate_factor_pre_buy("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
        .expect("factor pre buy");
    assert_eq!(fp.prop("status").as_str(), Some("error"));
    assert_eq!(fp.prop("reason").as_str(), Some("invalid_token"));
    assert!(t.requests().is_empty(), "dry-run create must not touch DB");

    // Missing modules => disabled (tamper: dropping modules in create() fails here).
    let mut svc_none = factory.create(&ws, None, &json!({})).expect("create none");
    assert_eq!(
        svc_none
            .evaluate_act_front("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
            .prop("status")
            .as_str(),
        Some("disabled")
    );
    let fp_none = svc_none
        .evaluate_factor_pre_buy("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
        .expect("factor pre buy none");
    assert_eq!(fp_none.prop("status").as_str(), Some("disabled"));
    assert_eq!(fp_none.prop("reason").as_str(), Some("factor_check_disabled"));

    // JsVal::Undefined property is omitted by the JsVal -> JSON bridge, so
    // factorCheck is absent while cheatCheck stays enabled.
    let modules_undef = JsVal::object_pairs([
        ("cheatCheck", JsVal::str("v2")),
        ("buyPointCheck", JsVal::str("v2")),
        ("factorCheck", JsVal::Undefined),
    ]);
    let mut svc_undef = factory
        .create(&ws, Some(&modules_undef), &json!({}))
        .expect("create undef");
    assert_eq!(
        svc_undef
            .evaluate_act_front("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
            .prop("status")
            .as_str(),
        Some("invalid_token")
    );
    let fp_undef = svc_undef
        .evaluate_factor_pre_buy("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
        .expect("factor pre buy undef");
    assert_eq!(fp_undef.prop("status").as_str(), Some("disabled"));
    assert_eq!(fp_undef.prop("reason").as_str(), Some("factor_check_disabled"));
    assert!(t.requests().is_empty());

    // Explicit `Null` module value is kept as JSON null by the bridge, and
    // gate flags treat null the same as absent (`modules?.[m] != null`).
    let modules_null = JsVal::object_pairs([
        ("cheatCheck", JsVal::str("v2")),
        ("factorCheck", JsVal::Null),
    ]);
    let mut svc_null = factory
        .create(&ws, Some(&modules_null), &json!({}))
        .expect("create null");
    assert_eq!(
        svc_null
            .evaluate_act_front("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
            .prop("status")
            .as_str(),
        Some("invalid_token")
    );
    let fp_null = svc_null
        .evaluate_factor_pre_buy("", &JsVal::Null, &JsVal::Null, &JsVal::Null)
        .expect("factor pre buy null");
    assert_eq!(fp_null.prop("status").as_str(), Some("disabled"));
    assert_eq!(fp_null.prop("reason").as_str(), Some("factor_check_disabled"));
    assert!(t.requests().is_empty());

    // QA N-c: `Undefined` vs `Null` are distinct in the JsVal -> JSON bridge:
    // object properties holding Undefined are omitted (JSON.stringify
    // semantics), while Null is preserved as JSON null. This direct contract
    // assertion catches a tamper that merely removes the Undefined skip (the
    // gate-flag assertions above cannot distinguish, because null ≡ absent
    // for `_packMod`).
    use richer_engine::r#abstract::lifecycle::jsval_to_json;
    let bridge = JsVal::object_pairs([
        ("undef", JsVal::Undefined),
        ("null", JsVal::Null),
        ("str", JsVal::str("v")),
        (
            "nested",
            JsVal::object_pairs([("u", JsVal::Undefined), ("n", JsVal::Null)]),
        ),
    ]);
    let bridged = jsval_to_json(&bridge);
    assert!(bridged.get("undef").is_none(), "Undefined property must be omitted");
    assert_eq!(bridged.get("null"), Some(&Value::Null));
    assert_eq!(bridged.get("str").and_then(|v| v.as_str()), Some("v"));
    assert!(bridged["nested"].get("u").is_none());
    assert_eq!(bridged["nested"].get("n"), Some(&Value::Null));
    // Array slots: JSON.stringify maps undefined elements to null.
    let arr = JsVal::array(vec![JsVal::Undefined, JsVal::Null, JsVal::str("x")]);
    assert_eq!(jsval_to_json(&arr), json!([null, null, "x"]));
    // Top-level undefined is normalized to JSON null by this DB-safe bridge.
    assert_eq!(jsval_to_json(&JsVal::Undefined), Value::Null);
    // Sanity: modules with an Undefined property lose that key before flags.
    assert!(jsval_to_json(&modules_undef).get("factorCheck").is_none());
    assert_eq!(jsval_to_json(&modules_null).get("factorCheck"), Some(&Value::Null));
}

#[test]
fn list_executors_filters_extra_columns_n3() {
    let t = SharedTransport::new(vec![Ok(resp_json(
        200,
        r#"[{"id":"e1","name":"ex","address":"0xabc","auth_token":"enc","blockchain":"bsc"}]"#,
    ))]);
    let store = store_with(&t);
    let rows = store.list_executors().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["id"], "e1");
    assert!(rows[0].get("auth_token").is_none());
    assert!(t.requests()[0]
        .url
        .contains("select=id%2Cname%2Caddress%2Cblockchain%2Creserve_native%2Ccreated_at%2Cupdated_at"));
}

#[test]
fn analysis_db_adapter_queries_and_writes_postgrest_shapes() {
    use richer_analysis::buy_point::service::DbClient;
    use richer_analysis::cheat_service::CheatDb;
    use richer_strategy::JsVal;
    let t = SharedTransport::new(vec![
        // arb bot page 1 / page 2
        Ok(resp_json(200, r#"[{"address":"0xAAA","tags":["arbitrager"]}]"#)),
        Ok(resp_json(200, "[]")),
        // participant profiles
        Ok(resp_json(
            200,
            r#"[{"address":"0xAAA","tags":["arbitrager"],"token_num":3}]"#,
        )),
        // ticks tail
        Ok(resp_json(
            200,
            r#"[{"block_number":2,"log_index":1,"token_address":"0xt"}]"#,
        )),
        // ticks head
        Ok(resp_json(
            200,
            r#"[{"block_number":1,"log_index":0,"token_address":"0xt"}]"#,
        )),
        // query_token_create_event
        Ok(resp_json(
            200,
            r#"[{"payload":{"creator":"0xc","txHash":"0xh"}}]"#,
        )),
        // query_token_create_event missing -> []
        Ok(resp_json(200, "[]")),
        // load_create_event_rows
        Ok(resp_json(200, r#"[{"payload":{"creator":"0xc"}}]"#)),
        // insert_buy_point_analysis
        Ok(RawHttpResponse { status: 201, headers: vec![], body: vec![] }),
        // insert_cheat_detection
        Ok(RawHttpResponse { status: 201, headers: vec![], body: vec![] }),
    ]);
    let store = store_with(&t);
    let mut adapter = AnalysisDbAdapter::new(store);

    let page1 = DbClient::query_arb_bot_page(&mut adapter, None, 1000).unwrap();
    assert_eq!(page1.len(), 1);
    assert!(page1[0].js_json_stringify().contains("0xAAA"));
    let page2 = DbClient::query_arb_bot_page(&mut adapter, Some("0xAAA"), 1000).unwrap();
    assert!(page2.is_empty());

    let batch = vec!["0xAAA".to_string()];
    let profiles = DbClient::query_participant_profiles(&mut adapter, &batch).unwrap();
    assert_eq!(profiles.len(), 1);

    let tail = DbClient::query_ticks_tail(
        &mut adapter,
        "0xt",
        Some("2026-01-01T00:00:00.000Z"),
        3000.0,
    )
    .unwrap();
    assert_eq!(tail.len(), 1);
    let head = DbClient::query_ticks_head(&mut adapter, "0xt", None, 300.0).unwrap();
    assert_eq!(head.len(), 1);

    let ev = DbClient::query_token_create_event(&mut adapter, "0xt")
        .unwrap()
        .unwrap();
    assert!(ev.js_json_stringify().contains("0xc"));
    assert!(DbClient::query_token_create_event(&mut adapter, "0xnone")
        .unwrap()
        .is_none());
    let rows = CheatDb::load_create_event_rows(&mut adapter, "0xt").unwrap();
    assert_eq!(rows.len(), 1);

    DbClient::insert_buy_point_analysis(
        &mut adapter,
        &JsVal::object_pairs([("token", JsVal::str("0xt")), ("verdict", JsVal::str("neutral"))]),
    )
    .unwrap();
    CheatDb::insert_cheat_detection(
        &mut adapter,
        JsVal::object_pairs([("token_address", JsVal::str("0xt")), ("verdict", JsVal::str("healthy"))]),
    )
    .unwrap();

    let reqs = t.requests();
    assert!(reqs[0]
        .url
        .contains("gmgn_wallet_profiles?select=address%2Ctags&order=address.asc&limit=1000"));
    assert!(reqs[1].url.contains("address=gt.0xAAA"));
    assert!(reqs[2].url.contains(
        "select=address%2Ctags%2Ccreated_at_sec%2Ctoken_num%2Crealized_profit%2Cwinrate"
    ));
    assert!(reqs[2].url.contains("address=in.%280xAAA%29"));
    assert!(reqs[3].url.contains("wss_price_ticks?select=block_time%2Cblock_number%2Clog_index"));
    assert!(reqs[3].url.contains("token_address=eq.0xt"));
    assert!(reqs[3].url.contains("block_time=lte.2026-01-01T00%3A00%3A00.000Z"));
    assert!(reqs[3].url.contains("order=block_number.desc%2Clog_index.desc"));
    assert!(reqs[3].url.contains("limit=3000"));
    assert!(reqs[4].url.contains("order=block_number.asc%2Clog_index.asc"));
    assert!(reqs[4].url.contains("limit=300"));
    assert!(reqs[5].url.contains("wss_events?select=payload&token_address=eq.0xt&kind=eq.token_create&limit=1"));
    assert!(reqs[6].url.contains("wss_events?select=payload&token_address=eq.0xnone&kind=eq.token_create&limit=1"));
    assert!(reqs[7].url.contains("wss_events?select=payload&token_address=eq.0xt&kind=eq.token_create&limit=1"));
    assert_eq!(reqs[8].method, "POST");
    assert!(reqs[8].url.ends_with("/rest/v1/buy_point_analyses"));
    assert!(reqs[8].body.as_deref().unwrap().contains("0xt"));
    assert_eq!(reqs[9].method, "POST");
    assert!(reqs[9].url.ends_with("/rest/v1/cheat_detection"));
}

#[test]
fn production_gate_services_wire_db_seam_n2() {
    let t = SharedTransport::new(vec![
        // buy_point.load_arb_bot_wallets page
        Ok(resp_json(
            200,
            r#"[{"address":"0xABCC","tags":["sandwich_bot"]}]"#,
        )),
        // cheat.load_create_meta -> wss_events token_create row
        Ok(resp_json(200, r#"[{"payload":{"creator":"0xcreator","txHash":"0xtx"}}]"#)),
    ]);
    let store = store_with(&t);
    let ws = json!({
        "cheatCheck": {"enabled": false},
        "buyPointCheck": {"enabled": false, "factorCheck": {}}
    });
    let flags = GateModuleFlags {
        cheat_check: true,
        act_front_gate: true,
        buy_point_check: true,
        factor_check: true,
        cheat_factor_mode: true,
        buy_point_factor_mode: true,
    };
    let mut services = build_production_gate_services_with_db(
        &ws,
        &flags,
        &json!({}),
        Some(AnalysisDbAdapter::new(store)),
    )
    .unwrap();
    let wallets = services.buy_point.load_arb_bot_wallets().unwrap();
    assert_eq!(wallets, vec!["0xabcc".to_string()]);
    let create_meta = services.cheat.load_create_meta("0xtoken");
    let meta_s = create_meta.js_json_stringify();
    assert!(meta_s.contains("0xcreator"), "{meta_s}");
    assert!(meta_s.contains("0xtx"), "{meta_s}");
    let reqs = t.requests();
    assert_eq!(reqs.len(), 2);
    assert!(reqs[0].url.contains("gmgn_wallet_profiles?select=address%2Ctags"));
    assert!(reqs[1].url.contains("wss_events?select=payload&token_address=eq.0xtoken&kind=eq.token_create"));
    // Default (no DB) construction still leaves arb_bot_wallets unset (no forced
    // empty injection) and remains constructible.
    assert!(build_production_gate_services(&ws, &flags, &json!({})).is_ok());
}


#[test]
fn prod_gate_services_factory_maps_pack_modules_flags_and_zero_build_io() {
    let ws = json!({
        "cheatCheck": {"enabled": false},
        "buyPointCheck": {"enabled": false, "factorCheck": {}}
    });
    let modules = json!({
        "cheatCheck": "v2",
        "actFrontGate": "v2",
        "buyPointCheck": "v2",
        "factorCheck": "v2"
    });

    // dry-run: real flags + zero I/O at construction (no-op DB seam).
    let t_dry = SharedTransport::new(vec![Ok(resp_json(
        200,
        r#"[{"address":"0xZZ","tags":["wash_trader"]}]"#,
    ))]);
    let factory_dry = ProdGateServicesFactory {
        store: store_with(&t_dry),
        dry_run: true,
    };
    let mut svc_dry = factory_dry
        .build_analysis(&ws, Some(&modules), &json!({}))
        .unwrap();
    assert!(svc_dry.cheat.enabled());
    assert!(svc_dry.cheat.factor_mode());
    assert!(svc_dry.buy_point.enabled());
    assert!(svc_dry.buy_point.factor_mode());
    assert!(
        t_dry.requests().is_empty(),
        "dry-run gate construction must not touch DB"
    );
    // dry-run seam is no-op: load fails open (no HTTP) rather than reading DB.
    let _ = svc_dry.buy_point.load_arb_bot_wallets();
    assert!(t_dry.requests().is_empty());

    // non-dry-run: real DB seam wired; ctor preload GET (JS parity) loads
    // arb_bot_wallets, subsequent call is cached.
    let t = SharedTransport::new(vec![Ok(resp_json(
        200,
        r#"[{"address":"0xZZ","tags":["wash_trader"]}]"#,
    ))]);
    let factory = ProdGateServicesFactory {
        store: store_with(&t),
        dry_run: false,
    };
    let mut svc = factory
        .build_analysis(&ws, Some(&modules), &json!({}))
        .unwrap();
    assert!(svc.cheat.enabled() && svc.cheat.factor_mode());
    assert!(svc.buy_point.enabled() && svc.buy_point.factor_mode());
    assert_eq!(t.requests().len(), 1, "ctor preload is JS parity (one page GET)");
    assert!(t.requests()[0]
        .url
        .contains("gmgn_wallet_profiles?select=address%2Ctags"));
    let wallets = svc.buy_point.load_arb_bot_wallets().unwrap();
    assert_eq!(wallets, vec!["0xzz".to_string()]);
    assert_eq!(t.requests().len(), 1, "roster cached on the service instance");

    // Missing modules => gates disabled / non-factor mode (pure pack parity).
    let t2 = SharedTransport::new(vec![]);
    let factory2 = ProdGateServicesFactory {
        store: store_with(&t2),
        dry_run: true,
    };
    let svc2 = factory2.build_analysis(&ws, None, &json!({})).unwrap();
    assert!(!svc2.cheat.enabled());
    assert!(!svc2.cheat.factor_mode());
    assert!(!svc2.buy_point.enabled());
    assert!(!svc2.buy_point.factor_mode());
    assert!(t2.requests().is_empty());
}
