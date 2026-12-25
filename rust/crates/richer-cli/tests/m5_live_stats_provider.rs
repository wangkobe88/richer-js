//! B-LIVE-2 regression: production `StatsProvider` wiring (zero DB/network).
//!
//! `ProdStatsProvider` mirrors JS `ExperimentStatsService` over the audited
//! PostgREST store using `richer-backtest`'s parity-locked stats math. Tests
//! use an in-memory `RawHttpTransport` (loopback fake) and a fixed clock.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use richer_cli::engine::{EngineKind, EnginePortsFactory, ProductionPortsFactory};
use richer_cli::engine_stats::ProdStatsProvider;
use richer_engine::r#abstract::lifecycle::{EngineMode, StatsProvider};
use richer_engine::r#abstract::live::adapters::prod::{
    HttpRequest, PostgrestStore, RawHttpResponse, RawHttpTransport, SupabaseConfig,
};
use richer_engine::traits::Clock;

struct FixedClock(f64);
impl Clock for FixedClock {
    fn now_ms(&self) -> f64 {
        self.0
    }
}

struct ScriptedTransport {
    responses: Arc<Mutex<VecDeque<RawHttpResponse>>>,
    requests: Arc<Mutex<Vec<HttpRequest>>>,
}

impl RawHttpTransport for ScriptedTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        self.requests.lock().unwrap().push(req.clone());
        self.responses
            .lock()
            .unwrap()
            .pop_front()
            .ok_or_else(|| "unexpected request".to_string())
    }
}

fn raw(status: u16, body: &str) -> RawHttpResponse {
    RawHttpResponse {
        status,
        headers: vec![],
        body: body.as_bytes().to_vec(),
    }
}

fn provider(
    responses: Vec<RawHttpResponse>,
    now_ms: f64,
) -> (ProdStatsProvider, Arc<Mutex<Vec<HttpRequest>>>) {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let transport = ScriptedTransport {
        responses: Arc::new(Mutex::new(VecDeque::from(responses))),
        requests: requests.clone(),
    };
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "https://stats.test".to_string(),
            service_key: "svc-test".to_string(),
        },
        Box::new(transport),
    );
    let clock: std::rc::Rc<dyn Clock> = std::rc::Rc::new(FixedClock(now_ms));
    (ProdStatsProvider::new(store, clock), requests)
}

fn assert_close(actual: &Value, expected: f64) {
    let n = actual.as_f64().expect("numeric stats field");
    assert!(
        (n - expected).abs() < 1e-9,
        "expected {expected}, got {n} (raw={actual})"
    );
}

const NOW_MS: f64 = 1_767_225_600_000.0; // 2026-01-01T00:00:00.000Z

#[test]
fn empty_trades_yields_zero_stats_with_js_shape_and_query() {
    let (p, reqs) = provider(vec![raw(200, "[]")], NOW_MS);
    let stats = p.calculate_stats("exp-empty").expect("stats ok");
    let obj = stats.as_object().expect("stats object");
    let mut keys: Vec<&str> = obj.keys().map(|s| s.as_str()).collect();
    keys.sort_unstable();
    assert_eq!(
        keys,
        vec![
            "bnbChange",
            "calculatedAt",
            "lossCount",
            "profitCount",
            "tokenCount",
            "totalReceived",
            "totalReturn",
            "totalSpent",
            "winRate"
        ]
    );
    assert_eq!(stats["tokenCount"], json!(0));
    assert_eq!(stats["profitCount"], json!(0));
    assert_eq!(stats["lossCount"], json!(0));
    assert_eq!(stats["winRate"], json!(0));
    assert_eq!(stats["totalReturn"], json!(0));
    assert_eq!(stats["bnbChange"], json!(0));
    assert_eq!(stats["totalSpent"], json!(0));
    assert_eq!(stats["totalReceived"], json!(0));
    assert_eq!(
        stats["calculatedAt"],
        json!("2026-01-01T00:00:00.000Z")
    );

    let reqs = reqs.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].method, "GET");
    assert!(reqs[0].url.starts_with("https://stats.test/rest/v1/trades?"));
    assert!(reqs[0].url.contains("experiment_id=eq.exp-empty"));
    assert!(reqs[0].url.contains("order=created_at.asc%2Cid.asc"));
    assert!(reqs[0].url.contains("offset=0"));
    assert!(reqs[0].url.contains("limit=1000"));
}

#[test]
fn trade_pages_are_fetched_and_fifo_stats_match_js_semantics() {
    // Page 1: 1000 full-page buys (forces page 2); page 2: one sell closing
    // the whole position. FIFO: spent 1000*0.001 = 1 BNB, received 0.002 BNB.
    let mut page1_rows = Vec::with_capacity(1000);
    for i in 0..1000 {
        page1_rows.push(json!({
            "id": format!("b{i:04}"),
            "token_address": "0xabc",
            "trade_direction": "buy",
            "status": "success",
            "input_amount": "0.001",
            "output_amount": "100",
            "unit_price": "0.00001",
            "created_at": "2026-01-01T00:00:00.000Z",
            "executed_at": "2026-01-01T00:00:00.000Z"
        }));
    }
    let page1 = Value::Array(page1_rows).to_string();
    let page2 = json!([{
        "id": "s0001",
        "token_address": "0xabc",
        "trade_direction": "sell",
        "status": "success",
        "input_amount": "100000",
        "output_amount": "0.002",
        "unit_price": "0.00000002",
        "created_at": "2026-01-01T00:00:01.000Z",
        "executed_at": "2026-01-01T00:00:01.000Z"
    }])
    .to_string();
    let (p, reqs) = provider(vec![raw(200, &page1), raw(200, &page2)], NOW_MS);
    let stats = p.calculate_stats("exp-fifo").expect("stats ok");
    assert_eq!(stats["tokenCount"], json!(1));
    assert_eq!(stats["profitCount"], json!(0));
    assert_eq!(stats["lossCount"], json!(1));
    assert_close(&stats["winRate"], 0.0);
    assert_close(&stats["totalSpent"], 1.0);
    assert_close(&stats["totalReceived"], 0.002);
    assert_close(&stats["bnbChange"], -0.998);
    assert_close(&stats["totalReturn"], -99.8);

    let reqs = reqs.lock().unwrap();
    assert_eq!(reqs.len(), 2, "full first page must trigger second page");
    assert!(reqs[0].url.contains("offset=0&limit=1000"));
    assert!(reqs[1].url.contains("offset=1000&limit=1000"));
}

#[test]
fn missing_table_and_pgrst116_codes_return_empty_stats_like_js_get_trades() {
    for code in ["42P01", "PGRST116"] {
        let body = json!({"code": code, "message": "missing"}).to_string();
        let (p, _reqs) = provider(vec![raw(404, &body)], NOW_MS);
        let stats = p
            .calculate_stats("exp-missing")
            .unwrap_or_else(|e| panic!("{code} should map to empty stats: {e}"));
        assert_eq!(stats["tokenCount"], json!(0));
        assert_eq!(stats["winRate"], json!(0));
    }
}

#[test]
fn other_query_errors_surface_js_message_and_are_not_silently_zeroed() {
    let body = json!({"code": "57014", "message": "statement timeout"}).to_string();
    let (p, _reqs) = provider(vec![raw(500, &body)], NOW_MS);
    let err = p
        .calculate_stats("exp-err")
        .expect_err("non-missing error must be visible");
    assert!(
        err.contains("查询交易数据失败: statement timeout"),
        "unexpected error text: {err}"
    );
}

#[test]
fn production_ports_factory_injects_stats_provider_that_computes_empty_stats() {
    let responses = Arc::new(Mutex::new(VecDeque::from(vec![raw(200, "[]")])));
    let requests = Arc::new(Mutex::new(Vec::new()));
    let store = PostgrestStore::new(
        SupabaseConfig {
            url: "http://127.0.0.1:1".to_string(),
            service_key: "svc-test".to_string(),
        },
        Box::new(ScriptedTransport {
            responses,
            requests: requests.clone(),
        }),
    );
    let env = richer_engine::r#abstract::live::adapters::prod::StdEnvConfig::from_pairs(&[(
        "SUPABASE_URL",
        "http://127.0.0.1:1",
    )]);
    let factory = ProductionPortsFactory {
        store,
        base_root: json!({"fourmemeWs": {"signalDebounceMs": 1500}}),
        env,
        dry_run: true,
        timer: richer_cli::engine::SharedRealTimer::new(),
    };
    let row = json!({
        "id": "exp-prod-stats",
        "config": {"platform": "fourmeme", "tradeAmount": 0.1, "strategyId": "pack-prod"}
    });
    let ports = factory
        .build(&row, EngineMode::Virtual, EngineKind::FourMeme)
        .expect("dry-run ports build");
    assert!(
        requests.lock().unwrap().is_empty(),
        "building ports must stay zero-I/O"
    );
    let stats = ports
        .stats_provider
        .as_ref()
        .expect("stats_provider must be injected (B-LIVE-2)")
        .calculate_stats("exp-prod-stats")
        .expect("stats ok");
    assert_eq!(stats["tokenCount"], json!(0));
    assert_eq!(stats["calculatedAt"].as_str().map(|s| s.len()), Some(24));
}
