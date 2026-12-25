//! W7 unit tests: hourly pure edges, orchestration guards/cache/eviction,
//! api-status helpers/latency/timeout/cache, events/model-metrics route
//! mechanics and static discipline (zero DB/network/host paths).

mod support;

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::db::FakeDb;
use richer_web::fs::{MemoryFs, WebRoots};
use richer_web::http::Request;
use richer_web::logger::MemoryLogger;
use richer_web::time_fmt::WebClock;
use richer_web::w7::api_status::{
    apidance_balance_status, extract_key_from_text, format_locale_number_en_us, get_status,
    js_slice_utf16, parse_url_host, FetchError, FetchResponse, HttpFetch,
};
use richer_web::w7::hourly_stats::{
    bucket_graduations_by_hour, bucket_tokens_by_hour, build_hour_series, build_summary,
    compute_heat_label, expand_platforms, get_hourly_stats, merge_hour_buckets, HourlyStatsCache,
};
use support::{FakeHttpReply, FakeHttpSpec, FixtureHttp, SharedClock};

const NOW_MS: i64 = 1_798_156_800_000;

struct AtomicClock {
    ms: AtomicI64,
}

impl AtomicClock {
    fn new(ms: i64) -> Self {
        Self {
            ms: AtomicI64::new(ms),
        }
    }
    fn advance(&self, delta: i64) {
        self.ms.fetch_add(delta, Ordering::SeqCst);
    }
}

impl WebClock for AtomicClock {
    fn now_ms(&self) -> f64 {
        self.ms.load(Ordering::SeqCst) as f64
    }
}

fn env(pairs: &[(&str, &str)]) -> WebEnv {
    let mut all: Vec<(String, Option<String>)> = vec![
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ];
    for (k, v) in pairs {
        all.push(((*k).to_string(), Some((*v).to_string())));
    }
    WebEnv::from_pairs(all)
}

fn roots_fixture() -> WebRoots {
    WebRoots::from_repo_root("/fixture-w7")
}

fn state_with(
    db: Arc<FakeDb>,
    clock: Arc<dyn WebClock>,
    http: Option<Arc<dyn HttpFetch>>,
    env: WebEnv,
    fs: Arc<dyn richer_web::fs::WebFs>,
) -> WebAppState {
    let mut st = WebAppState::new(
        clock,
        env,
        db,
        fs,
        Arc::new(MemoryLogger::new()),
        roots_fixture(),
    );
    if let Some(h) = http {
        st = st.with_http_client(h);
    }
    st
}

fn fake_db(state: Value, errors: Value, responses: Value) -> Arc<FakeDb> {
    Arc::new(FakeDb::from_fixture_full(Some(&state), Some(&errors), Some(&responses)).expect("db"))
}

fn empty_memfs() -> Arc<dyn richer_web::fs::WebFs> {
    Arc::new(MemoryFs::new())
}

fn json_body(resp: &richer_web::Response) -> Value {
    serde_json::from_slice(&resp.body).expect("json")
}

// ─────────────────────────── hourly pure edges ───────────────────────────

#[test]
fn hourly_pure_edge_semantics() {
    assert_eq!(expand_platforms(Some(&json!("both"))), vec!["fourmeme", "flap"]);
    assert_eq!(expand_platforms(Some(&json!("gang"))), vec!["gang"]);
    assert_eq!(expand_platforms(Some(&json!("weird"))), vec!["fourmeme"]);
    assert_eq!(expand_platforms(None), vec!["fourmeme"]);
    assert_eq!(expand_platforms(Some(&json!(null))), vec!["fourmeme"]);
    assert_eq!(expand_platforms(Some(&json!(0))), vec!["fourmeme"]);

    assert_eq!(compute_heat_label(Some("fourmeme"), Some(150.0), Some(0.0)), Some("hot"));
    assert_eq!(compute_heat_label(Some("fourmeme"), Some(149.0), Some(0.0)), Some("active"));
    assert_eq!(compute_heat_label(Some("fourmeme"), Some(15.0), Some(0.0)), Some("calm"));
    assert_eq!(compute_heat_label(Some("fourmeme"), Some(14.0), Some(0.0)), Some("cold"));
    assert_eq!(compute_heat_label(Some("gang"), Some(0.0), Some(1.0)), Some("calm"));
    assert_eq!(compute_heat_label(Some("x"), Some(1.0), Some(1.0)), Some("cold"));
    assert_eq!(compute_heat_label(Some("gang"), Some(10.0), None), None);
    // `newTokens || 0`: null/NaN/0 all score 0; NaN gradTotal is not null
    // (`gradTotal == null` false) and coerces to 0.
    assert_eq!(compute_heat_label(Some("flap"), None, Some(4.0)), Some("active"));
    assert_eq!(compute_heat_label(Some("flap"), Some(f64::NAN), Some(0.0)), Some("cold"));
    assert_eq!(compute_heat_label(Some("flap"), Some(0.0), Some(f64::NAN)), Some("cold"));

    // Bucket order/insertion and null handling.
    let rows = vec![
        json!({"platform":"flap","discovered_at":"2026-11-18T02:20:00Z"}),
        json!({"discovered_at":"2026-11-18T01:10:00Z"}),
        json!({"platform":"","discovered_at":"2026-11-18T01:11:00Z"}),
        json!({"platform":"fourmeme","discovered_at":""}),
        json!({"platform":"fourmeme","discovered_at":"bad"}),
    ];
    let b = bucket_tokens_by_hour(&rows);
    assert_eq!(b.skipped_null, 2);
    assert_eq!(b.by_hour.len(), 2);
    // Map insertion order follows first-seen hour: 02:00 (flap) then 01:00.
    assert_eq!(b.by_hour[0].0, 1_794_967_200_000.0);
    assert_eq!(b.by_hour[0].1.len(), 1);
    assert_eq!(b.by_hour[0].1[0], ("flap".to_string(), 1.0));
    assert_eq!(b.by_hour[1].0, 1_794_963_600_000.0);
    assert_eq!(b.by_hour[1].1[0], ("fourmeme".to_string(), 2.0));

    // Graduation discovered set equality (incl. null) and unplaced.
    let grads = bucket_graduations_by_hour(
        &[
            json!({"platform":"fourmeme","token_address":null,"block_time":"2026-11-18T04:00:00Z"}),
            json!({"platform":"fourmeme","token_address":"A","block_time":"2026-11-18T04:10:00Z"}),
            json!({"platform":"fourmeme","token_address":"A","block_time":null}),
        ],
        &[Some(Value::Null), Some(json!("A"))],
    );
    assert_eq!(grads.unplaced, 1);
    let cell = grads.get(1_794_974_400_000.0, "fourmeme").expect("cell");
    assert_eq!(cell.total, 2.0);
    assert_eq!(cell.discovered, 2.0);

    // buildHourSeries window boundaries and failed-platform null propagation.
    let tokens = bucket_tokens_by_hour(&[
        json!({"platform":"fourmeme","discovered_at":"2026-11-18T01:10:00Z"}),
    ]);
    let no_grads = bucket_graduations_by_hour(&[], &[]);
    let series = build_hour_series(
        parse_ms("2026-11-18T00:30:00Z"),
        parse_ms("2026-11-18T03:00:00Z"),
        &tokens,
        &no_grads,
        &[],
        Some(&["fourmeme".to_string(), "flap".to_string()]),
    );
    assert_eq!(series.len(), 3);
    assert_eq!(series[0]["hourStart"], "2026-11-18T00:00:00.000Z");
    assert_eq!(series[2]["hourStart"], "2026-11-18T02:00:00.000Z");
    assert_eq!(series[1]["platforms"]["fourmeme"]["newTokens"], 1);
    assert_eq!(series[0]["platforms"]["flap"]["gradTotal"], 0);
    let failed_series = build_hour_series(
        parse_ms("2026-11-18T01:00:00Z"),
        parse_ms("2026-11-18T02:00:00Z"),
        &tokens,
        &no_grads,
        &["flap".to_string()],
        Some(&["fourmeme".to_string(), "flap".to_string()]),
    );
    assert_eq!(failed_series[0]["platforms"]["flap"]["gradTotal"], Value::Null);
    assert_eq!(failed_series[0]["total"]["gradTotal"], Value::Null);
    assert_eq!(failed_series[0]["heat"]["total"], Value::Null);
    assert_eq!(
        build_hour_series(
            parse_ms("2026-11-18T02:00:00Z"),
            parse_ms("2026-11-18T01:00:00Z"),
            &tokens,
            &no_grads,
            &[],
            None,
        )
        .len(),
        0
    );

    // mergeHourBuckets granularity quirks + null propagation.
    let mk = |h: &str, n: i64, g: Value| {
        json!({
            "hourStart": h,
            "platforms": {"fourmeme": {"newTokens": n, "gradTotal": g.clone(), "gradDiscovered": g}},
            "total": {"newTokens": n, "gradTotal": g.clone(), "gradDiscovered": g},
            "heat": {},
        })
    };
    let merged = merge_hour_buckets(
        &[
            mk("2026-11-18T10:00:00.000Z", 3, json!(0)),
            mk("2026-11-18T11:00:00.000Z", 4, json!(0)),
            mk("2026-11-18T12:00:00.000Z", 5, json!(0)),
        ],
        &json!(4),
    );
    assert_eq!(merged.len(), 2);
    assert_eq!(merged[0]["hourStart"], "2026-11-18T08:00:00.000Z");
    assert_eq!(merged[0]["total"]["newTokens"], 7);
    assert_eq!(merged[1]["hourStart"], "2026-11-18T12:00:00.000Z");
    let null_merge = merge_hour_buckets(
        &[
            mk("2026-11-18T10:00:00.000Z", 8, Value::Null),
            mk("2026-11-18T11:00:00.000Z", 8, json!(2)),
        ],
        &json!(4),
    );
    assert_eq!(null_merge[0]["total"]["gradTotal"], Value::Null);
    // Invalid/absent granularity falls back to 1h (gran 0/null/-2/'4').
    for gran in [json!(0), json!(null), json!(-2)] {
        let single = merge_hour_buckets(&[mk("2026-11-18T10:00:00.000Z", 3, json!(2))], &gran);
        assert_eq!(single[0]["hourStart"], "2026-11-18T10:00:00.000Z");
    }
    let four = merge_hour_buckets(&[mk("2026-11-18T10:00:00.000Z", 3, json!(2))], &json!("4"));
    assert_eq!(four[0]["hourStart"], "2026-11-18T08:00:00.000Z");

    // buildSummary peakHour tie keeps the first hour; null total → null peak.
    let hours = vec![
        mk("2026-11-18T00:00:00.000Z", 12, json!(2)),
        mk("2026-11-18T01:00:00.000Z", 10, json!(2)),
    ];
    let summary = build_summary(&hours, &["fourmeme".to_string()]);
    assert_eq!(summary["peakHour"]["hourStart"], "2026-11-18T00:00:00.000Z");
    assert_eq!(summary["peakHour"]["score"], 22);
    assert_eq!(summary["total"]["newTokens"], 22);
    assert_eq!(summary["platforms"]["total"], summary["total"]);
    let null_summary = build_summary(&[mk("2026-11-18T00:00:00.000Z", 10, Value::Null)], &["fourmeme".to_string()]);
    assert_eq!(null_summary["peakHour"], Value::Null);
    let empty_summary = build_summary(&[], &["fourmeme".to_string(), "flap".to_string()]);
    assert_eq!(empty_summary["total"]["newTokens"], 0);
    assert_eq!(empty_summary["heatCounts"]["total"], json!({"hot":0,"active":0,"calm":0,"cold":0}));
}

fn parse_ms(s: &str) -> f64 {
    richer_web::js::date_parse_ms(s)
}

fn hourly_exp_row(id: &str, start: &str, stop: &str) -> Value {
    json!({
        "id": id,
        "experiment_name": "Hourly",
        "trading_mode": "virtual",
        "status": "completed",
        "started_at": start,
        "stopped_at": stop,
        "created_at": start,
        "config": {"platform": "fourmeme"},
    })
}

// ───────────────────────── hourly orchestration ─────────────────────────

#[test]
fn hourly_orchestration_clamp_dirty_binary_truncated_retry() {
    let clock: Arc<dyn WebClock> = Arc::new(support::SharedClock::new(NOW_MS as f64));
    let fs = empty_memfs();
    let env0 = env(&[]);

    // clamp > 45d → 45d window clamped, 1080 hours, 180 6h chunks.
    let db_clamp = fake_db(
        json!({"experiments": [hourly_exp_row("exp-clamp", "2026-01-01T00:00:00Z", "2026-04-01T00:00:00Z")]}),
        json!({}),
        json!({}),
    );
    let st = state_with(db_clamp.clone(), clock.clone(), None, env0.clone(), fs.clone());
    let data = get_hourly_stats(&st, "exp-clamp", true).expect("clamp");
    assert_eq!(data["hours"].as_array().unwrap().len(), 1080);
    assert_eq!(data["warnings"]["windowClamped"], true);
    assert_eq!(data["experiment"]["windowEndSource"], "clamped");
    assert_eq!(data["experiment"]["windowEnd"], "2026-02-15T00:00:00.000Z");
    let grad_chunks = db_clamp
        .calls_json()
        .iter()
        .filter(|c| c["table"] == "wss_events")
        .count();
    assert_eq!(grad_chunks, 180);

    // dirty window (end <= start): one experiments query, note expand platforms.
    let st_dirty = state_with(
        fake_db(
            json!({"experiments": [json!({
                "id": "exp-dirty", "experiment_name": "D", "trading_mode": "virtual", "status": "completed",
                "started_at": "2026-11-18T12:00:00Z", "stopped_at": "2026-11-18T12:00:00Z",
                "created_at": "2026-11-18T12:00:00Z", "config": {"platform": "both"}
            })]}),
            json!({}),
            json!({}),
        ),
        clock.clone(),
        None,
        env0.clone(),
        fs.clone(),
    );
    let dirty = get_hourly_stats(&st_dirty, "exp-dirty", true).expect("dirty");
    assert_eq!(dirty["hours"], json!([]));
    assert_eq!(dirty["warnings"]["windowClamped"], false);
    assert_eq!(dirty["experiment"]["windowSource"], "started_at");
    let platforms: Vec<&str> = dirty["summary"]["platforms"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(platforms, vec!["total", "fourmeme", "flap"]);

    // binary split > 1000 rows: 1001 rows in 1h → recurses, no ORDER BY.
    let base = parse_ms("2026-11-18T01:00:00Z");
    let mut rows: Vec<Value> = Vec::new();
    for i in 0..1001 {
        let ms = base + ((i as f64) * 900_000.0 / 1001.0).floor();
        rows.push(json!({
            "kind": "graduation",
            "platform": "fourmeme",
            "token_address": format!("0xbulk{i}"),
            "block_time": richer_web::time_fmt::iso_from_ms(ms).unwrap(),
        }));
    }
    let db_bin = fake_db(
        json!({
            "experiments": [hourly_exp_row("exp-bin", "2026-11-18T01:00:00Z", "2026-11-18T02:00:00Z")],
            "experiment_tokens": [],
            "wss_events": rows,
        }),
        json!({}),
        json!({}),
    );
    let st_bin = state_with(db_bin.clone(), clock.clone(), None, env0.clone(), fs.clone());
    let bin = get_hourly_stats(&st_bin, "exp-bin", true).expect("binary");
    assert_eq!(bin["hours"][0]["platforms"]["fourmeme"]["gradTotal"], 1001);
    let calls = db_bin.calls_json();
    let grad_calls: Vec<&Value> = calls
        .iter()
        .filter(|c| c["table"] == "wss_events")
        .collect();
    assert!(grad_calls.len() > 1);
    for c in &grad_calls {
        assert!(c["filters"].as_array().unwrap().iter().all(|f| f[0] != "order"));
    }

    // token 30 full pages → truncated, 30000 tokens.
    let db_trunc = fake_db(
        json!({
            "experiments": [hourly_exp_row("exp-trunc", "2026-11-18T00:00:00Z", "2026-11-18T03:00:00Z")],
        }),
        json!({}),
        json!({
            "experiment_tokens.select": {"synthetic": {
                "page_sizes": vec![1000; 30],
                "row": {"token_address":"0xp","platform":"fourmeme","discovered_at":"2026-11-18T01:10:00.000Z"}
            }}
        }),
    );
    let st_trunc = state_with(db_trunc.clone(), clock.clone(), None, env0.clone(), fs.clone());
    let trunc = get_hourly_stats(&st_trunc, "exp-trunc", true).expect("trunc");
    assert_eq!(trunc["warnings"]["tokenRowsTruncated"], true);
    assert_eq!(trunc["summary"]["total"]["newTokens"], 30000);
    let token_calls = db_trunc
        .calls_json()
        .iter()
        .filter(|c| c["table"] == "experiment_tokens")
        .count();
    assert_eq!(token_calls, 30);

    // retry success and retry exhaustion.
    let db_retry = fake_db(
        json!({
            "experiments": [hourly_exp_row("exp-retry", "2026-11-18T01:00:00Z", "2026-11-18T02:00:00Z")],
            "experiment_tokens": [],
            "wss_events": [{"kind":"graduation","platform":"fourmeme","token_address":"0xz","block_time":"2026-11-18T01:15:00.000Z"}],
        }),
        json!({"wss_events.select": [
            {"message":"transient 1"}, {"message":"transient 2"}, null,
        ]}),
        json!({}),
    );
    let st_retry = state_with(db_retry.clone(), clock.clone(), None, env0.clone(), fs.clone());
    let retry = get_hourly_stats(&st_retry, "exp-retry", true).expect("retry");
    assert_eq!(retry["hours"][0]["platforms"]["fourmeme"]["gradTotal"], 1);
    assert_eq!(retry["warnings"]["platformErrors"], json!({}));

    let db_fail = fake_db(
        json!({
            "experiments": [hourly_exp_row("exp-fail", "2026-11-18T01:00:00Z", "2026-11-18T02:00:00Z")],
            "experiment_tokens": [],
            "wss_events": [],
        }),
        json!({"wss_events.select": [
            {"message":"e1"}, {"message":"e2"}, {"message":"e3"},
        ]}),
        json!({}),
    );
    let st_fail = state_with(db_fail, clock, None, env0, fs);
    let fail = get_hourly_stats(&st_fail, "exp-fail", true).expect("fail");
    let err = fail["warnings"]["platformErrors"]["fourmeme"].as_str().unwrap();
    assert!(err.contains("连续 3 次") && err.contains("e3"), "{err}");
    assert_eq!(fail["hours"][0]["platforms"]["fourmeme"]["gradTotal"], Value::Null);
    assert_eq!(fail["hours"][0]["heat"]["total"], Value::Null);
}

#[test]
fn hourly_cache_ttl_and_eviction() {
    let mut exp_rows = Vec::new();
    for i in 0..33 {
        exp_rows.push(hourly_exp_row(
            &format!("exp-c{i:02}"),
            "2026-11-18T01:00:00Z",
            "2026-11-18T02:00:00Z",
        ));
    }
    let db = fake_db(
        json!({"experiments": exp_rows, "experiment_tokens": [], "wss_events": []}),
        json!({}),
        json!({}),
    );
    let clock = Arc::new(AtomicClock::new(NOW_MS));
    let clock_dyn: Arc<dyn WebClock> = clock.clone();
    let st = state_with(db.clone(), clock_dyn, None, env(&[]), empty_memfs());
    for i in 0..33 {
        let id = format!("exp-c{i:02}");
        let _ = get_hourly_stats(&st, &id, false).expect("build");
    }
    let before = db.calls_json().len();
    // exp-c01 survives (same `at` tie removes first inserted exp-c00).
    let hit = get_hourly_stats(&st, "exp-c01", false).expect("hit");
    assert_eq!(hit["fresh"], false);
    assert_eq!(db.calls_json().len(), before);
    // evicted oldest exp-c00 re-queries.
    let miss = get_hourly_stats(&st, "exp-c00", false).expect("miss");
    assert_eq!(miss["fresh"], true);
    assert!(db.calls_json().len() > before);
    // TTL boundary: exactly 60000ms old misses.
    let clock2 = Arc::new(AtomicClock::new(NOW_MS));
    let clock2_dyn: Arc<dyn WebClock> = clock2.clone();
    let db2 = fake_db(
        json!({
            "experiments": [hourly_exp_row("exp-ttl", "2026-11-18T01:00:00Z", "2026-11-18T02:00:00Z")],
            "experiment_tokens": [], "wss_events": []
        }),
        json!({}),
        json!({}),
    );
    let st2 = state_with(db2.clone(), clock2_dyn, None, env(&[]), empty_memfs());
    let first = get_hourly_stats(&st2, "exp-ttl", false).expect("first");
    assert_eq!(first["fresh"], true);
    assert_eq!(first["cachedAt"], richer_web::time_fmt::iso_from_ms(NOW_MS as f64).unwrap());
    clock2.advance(59_999);
    let hit2 = get_hourly_stats(&st2, "exp-ttl", false).expect("hit");
    assert_eq!(hit2["fresh"], false);
    clock2.advance(1);
    let miss2 = get_hourly_stats(&st2, "exp-ttl", false).expect("miss");
    assert_eq!(miss2["fresh"], true);
    let _ = HourlyStatsCache::new();
}

// ─────────────────────────── api-status units ───────────────────────────

struct LatencyHttp {
    clock: Arc<AtomicClock>,
    apidance_delay: i64,
    ave_delay: i64,
    timeout_which: &'static str,
    calls: Mutex<Vec<String>>,
}

impl HttpFetch for LatencyHttp {
    fn get(
        &self,
        url: &str,
        _headers: &[(String, String)],
        _timeout_ms: u64,
    ) -> Result<FetchResponse, FetchError> {
        match self.calls.lock() {
            Ok(mut g) => g.push(url.to_string()),
            Err(p) => p.into_inner().push(url.to_string()),
        }
        if self.timeout_which == "apidance" && url.contains("apidance") {
            return Err(FetchError::Timeout);
        }
        if self.timeout_which == "ave" && url.contains("ave-api") {
            return Err(FetchError::Timeout);
        }
        if url.contains("apidance") {
            self.clock.advance(self.apidance_delay);
            Ok(FetchResponse {
                status: 200,
                text: "10001".to_string(),
            })
        } else {
            self.clock.advance(self.ave_delay);
            Ok(FetchResponse {
                status: 200,
                text: "{\"status\":1,\"data\":{\"api_version\":\"v1\"}}".to_string(),
            })
        }
    }
}

#[test]
fn api_status_helpers() {
    assert_eq!(
        extract_key_from_text("x\n apiKey: 'abc_123' \n"),
        Some("abc_123".to_string())
    );
    assert_eq!(
        extract_key_from_text("apiKey:\n\t'k1' apiKey: 'k2'"),
        Some("k1".to_string())
    );
    assert_eq!(extract_key_from_text("apiKey: '' apiKey: 'k2'"), Some("k2".to_string()));
    assert_eq!(extract_key_from_text("apiKey: \"double\""), None);
    assert_eq!(extract_key_from_text("no key here"), None);
    assert_eq!(extract_key_from_text("apiKey: 'unterminated"), None);

    assert_eq!(format_locale_number_en_us(92651.0), "92,651");
    assert_eq!(format_locale_number_en_us(0.0), "0");
    assert_eq!(format_locale_number_en_us(-1.0), "-1");
    assert_eq!(format_locale_number_en_us(-0.0), "-0");
    assert_eq!(format_locale_number_en_us(1000.0), "1,000");
    assert_eq!(format_locale_number_en_us(1234567.0), "1,234,567");
    assert_eq!(
        format_locale_number_en_us(1e30),
        "1,000,000,000,000,000,000,000,000,000,000"
    );
    assert_eq!(
        format_locale_number_en_us(9007199254740992.0),
        "9,007,199,254,740,992"
    );

    assert_eq!(apidance_balance_status(1000.0), "critical");
    assert_eq!(apidance_balance_status(1001.0), "low");
    assert_eq!(apidance_balance_status(5000.0), "low");
    assert_eq!(apidance_balance_status(5001.0), "ok");
    assert_eq!(apidance_balance_status(-5.0), "critical");
    assert_eq!(apidance_balance_status(f64::NAN), "ok");

    assert_eq!(parse_url_host("wss://bsc-ws-node.nariox.org:443/ws"), Ok("bsc-ws-node.nariox.org".to_string()));
    assert_eq!(parse_url_host("https://example.com:8545/x"), Ok("example.com:8545".to_string()));
    assert_eq!(parse_url_host("HTTP://EXAMPLE.COM:80/"), Ok("example.com".to_string()));
    assert_eq!(parse_url_host("https://example.com:0443/"), Ok("example.com".to_string()));
    assert_eq!(parse_url_host("wss://example.com:443/x"), Ok("example.com".to_string()));
    assert!(parse_url_host("not a url").is_err());
    assert!(parse_url_host("").is_err());
    assert!(parse_url_host("http://").is_err());
    assert!(parse_url_host("http://x:abc/").is_err());
    assert!(parse_url_host("http://x:70000/").is_err());
    assert!(parse_url_host("1http://x/").is_err());

    assert_eq!(js_slice_utf16("abcdef", 3), "abc");
    assert_eq!(js_slice_utf16("abc", 10), "abc");
    assert_eq!(js_slice_utf16("😀😀", 1), "\u{FFFD}");
}

#[test]
fn api_status_latency_timeout_and_cache_ttl() {
    let clock = Arc::new(AtomicClock::new(NOW_MS));
    let clock_dyn: Arc<dyn WebClock> = clock.clone();
    let http = Arc::new(LatencyHttp {
        clock: clock.clone(),
        apidance_delay: 250,
        ave_delay: 50,
        timeout_which: "",
        calls: Mutex::new(Vec::new()),
    });
    let fs = Arc::new(MemoryFs::new().with_file(
        "/fixture-w7/src/utils/twitter-validation/new-apis.js",
        "apiKey: 'k'",
    ));
    let st = state_with(
        fake_db(json!({}), json!({}), json!({})),
        clock_dyn,
        Some(http.clone()),
        env(&[("AVE_API_KEY", "a")]),
        fs,
    );
    let data = get_status(&st, false).expect("status");
    let providers = data["providers"].as_array().unwrap();
    assert_eq!(providers.len(), 4);
    assert_eq!(providers[0]["id"], "apidance");
    assert_eq!(providers[0]["status"], "ok");
    assert_eq!(providers[0]["balanceValue"], 10001);
    assert_eq!(providers[0]["latencyMs"], 250);
    assert_eq!(providers[0]["checkedAt"], richer_web::time_fmt::iso_from_ms((NOW_MS + 250) as f64).unwrap());
    assert_eq!(providers[1]["latencyMs"], 50);
    assert_eq!(providers[1]["checkedAt"], richer_web::time_fmt::iso_from_ms((NOW_MS + 300) as f64).unwrap());
    let calls = http.calls.lock().unwrap().len();
    assert_eq!(calls, 2);
    // Cache hit inside 60s: zero fetch.
    clock.advance(59_999);
    let cached = get_status(&st, false).expect("cached");
    assert_eq!(cached["fresh"], false);
    assert_eq!(cached["cachedAt"], richer_web::time_fmt::iso_from_ms((NOW_MS + 300) as f64).unwrap());
    assert_eq!(http.calls.lock().unwrap().len(), 2);
    // refresh=true bypasses cache.
    let refreshed = get_status(&st, true).expect("refresh");
    assert_eq!(refreshed["fresh"], true);
    assert_eq!(refreshed["cachedAt"], Value::Null);
    assert_eq!(http.calls.lock().unwrap().len(), 4);
    // Cache expiry boundary at exactly 60s.
    clock.advance(60_000);
    let expired = get_status(&st, false).expect("expired");
    assert_eq!(expired["fresh"], true);
    assert_eq!(http.calls.lock().unwrap().len(), 6);

    // Timeout on each dynamic provider maps to the fixed message.
    for which in ["apidance", "ave"] {
        let c = Arc::new(AtomicClock::new(NOW_MS));
        let cd: Arc<dyn WebClock> = c.clone();
        let h = Arc::new(LatencyHttp {
            clock: c.clone(),
            apidance_delay: 0,
            ave_delay: 0,
            timeout_which: which,
            calls: Mutex::new(Vec::new()),
        });
        let fs2 = Arc::new(MemoryFs::new().with_file(
            "/fixture-w7/src/utils/twitter-validation/new-apis.js",
            "apiKey: 'k'",
        ));
        let st2 = state_with(
            fake_db(json!({}), json!({}), json!({})),
            cd,
            Some(h),
            env(&[("AVE_API_KEY", "a")]),
            fs2,
        );
        let d = get_status(&st2, true).expect("timeout status");
        let ps = d["providers"].as_array().unwrap();
        let idx = if which == "apidance" { 0 } else { 1 };
        assert_eq!(ps[idx]["status"], "error");
        assert_eq!(ps[idx]["error"], "查询超时（>8000ms）");
        let other = if idx == 0 { 1 } else { 0 };
        assert_eq!(ps[other]["status"], "ok");
    }

    // Invalid ANKR URL fails whole request after dynamic probes (no cache store).
    let c3 = Arc::new(AtomicClock::new(NOW_MS));
    let cd3: Arc<dyn WebClock> = c3.clone();
    let fs3 = Arc::new(MemoryFs::new());
    let st3 = state_with(
        fake_db(json!({}), json!({}), json!({})),
        cd3,
        None,
        env(&[("ANKR_WS_URL", "not a url")]),
        fs3,
    );
    let err = get_status(&st3, true).expect_err("invalid ankr");
    assert!(!err.is_empty());
    let err2 = get_status(&st3, true).expect_err("still error");
    assert!(!err2.is_empty());

    // FakeHttp fixture harness timeout/error replies compile & behave.
    let mut responses = BTreeMap::new();
    responses.insert(
        "https://prod.ave-api.com/health".to_string(),
        FakeHttpReply {
            status: None,
            text: None,
            timeout: Some(true),
            error: None,
        },
    );
    let fh = FixtureHttp::new(FakeHttpSpec { responses });
    let r = fh.get(
        "https://prod.ave-api.com/health",
        &[("X-API-KEY".to_string(), "a".to_string())],
        8000,
    );
    assert_eq!(r.expect_err("timeout"), FetchError::Timeout);
    assert_eq!(fh.calls_json().len(), 1);
    assert_eq!(fh.calls_json()[0]["headers"][0][0], "x-api-key");
    let _ = SharedClock::new(0.0);
}

// ───────────────────── events / model-metrics mechanics ─────────────────────

#[test]
fn events_and_model_metrics_route_mechanics() {
    let state = json!({
        "experiment_events": [
            {"id":"e1","experiment_id":"exp-1","action":"buy","chain":"legacy","created_at":"2026-12-24T23:00:01.000Z","summary":"S","details":{"a":1}},
            {"id":"e2","experiment_id":"exp-2","action":"buy","chain":"keep","created_at":"2026-12-24T23:00:02.000Z","summary":null,"details":null},
        ],
        "experiments": [{"id":"exp-1","blockchain":"flap"},{"id":"exp-2","blockchain":"all"}],
        "model_iteration_metrics": [
            {"id":"m1","iteration_no":1,"status":"ok"},
            {"id":"mnull","iteration_no":null,"status":"ok"},
            {"id":"m3","iteration_no":3,"status":"failed"},
        ],
    });
    let db = fake_db(state, json!({}), json!({}));
    let st = state_with(
        db.clone(),
        Arc::new(support::SharedClock::new(NOW_MS as f64)),
        None,
        env(&[]),
        empty_memfs(),
    );
    let app = WebApp::new(st);

    // events: stored summary/details untouched (DIV-M6-002).
    let resp = app.handle(Request::new("GET", "/api/events"));
    assert_eq!(resp.status, 200);
    let body = json_body(&resp);
    let events = body["data"].as_array().unwrap();
    assert_eq!(events[0]["id"], "e2");
    assert_eq!(events[0]["chain"], "keep");
    assert_eq!(events[1]["chain"], "flap");
    assert_eq!(events[1]["summary"], "S");
    assert_eq!(events[1]["details"], json!({"a": 1}));

    // purge body corners: string abc → 500 invalid time; "5" → 200 cutoff;
    // no body → 500 destructure; empty keepHours → 400.
    let del_req = |body: Option<&str>| {
        let mut r = Request::new("DELETE", "/api/events/purge");
        if let Some(b) = body {
            r.set_header("content-type", "application/json");
            r.body = b.as_bytes().to_vec();
            r.declared_len = Some(b.len());
        }
        r
    };
    let resp = app.handle(del_req(Some("{\"keepHours\":\"abc\"}")));
    assert_eq!(resp.status, 500);
    assert_eq!(json_body(&resp)["error"], "Invalid time value");
    let resp = app.handle(del_req(Some("{\"keepHours\":\"5\"}")));
    assert_eq!(resp.status, 200);
    assert_eq!(
        json_body(&resp)["cutoff"],
        richer_web::time_fmt::iso_from_ms((NOW_MS - 5 * 3_600_000) as f64).unwrap()
    );
    let resp = app.handle(del_req(None));
    assert_eq!(resp.status, 500);
    assert_eq!(
        json_body(&resp)["error"],
        "Cannot destructure property 'keepHours' of 'req.body' as it is undefined."
    );
    let resp = app.handle(del_req(Some("{}")));
    assert_eq!(resp.status, 400);
    assert_eq!(json_body(&resp)["error"], "请提供有效的保留小时数");

    // model-metrics: desc nulls last order clause.
    let resp = app.handle(Request::new("GET", "/api/model-metrics"));
    assert_eq!(resp.status, 200);
    let body = json_body(&resp);
    let ids: Vec<&str> = body["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, vec!["m3", "m1", "mnull"]);
    let calls = db.calls_json();
    let metric_call = calls
        .iter()
        .find(|c| c["table"] == "model_iteration_metrics" && c["op"] == "select")
        .expect("metric select");
    assert_eq!(
        metric_call["filters"][0],
        json!(["order", "iteration_no", "desc.nullslast"])
    );

    // Method/path misses → 404 owned by outer pipeline.
    for (method, target) in [
        ("GET", "/api/events/purge"),
        ("DELETE", "/api/events"),
        ("POST", "/api/events"),
        ("GET", "/api/model-metrics/extra/more"),
    ] {
        let resp = app.handle(Request::new(method, target));
        assert_eq!(resp.status, 404, "{method} {target}");
        assert_eq!(json_body(&resp), json!({"success": false, "error": "Not found"}));
    }
}

#[test]
fn model_metrics_order_wire_shape_keeps_nullslast() {
    use richer_web::config::{DbConfig, KeySource};
    use richer_web::db_http::build_request;
    use richer_web::repo::Query;
    let q = Query::select_count("model_iteration_metrics", "*")
        .order_nulls("iteration_no", false, Some(false))
        .range(0, 49);
    let cfg = DbConfig {
        url: "http://127.0.0.1:9".to_string(),
        key: "svc".to_string(),
        key_source: KeySource::ServiceKey,
    };
    let req = build_request(&cfg, &q.call);
    assert_eq!(req.method, "GET");
    assert!(
        req.url.contains("order=iteration_no.desc.nullslast"),
        "order wire shape: {}",
        req.url
    );
    assert!(req.url.contains("offset=0") && req.url.contains("limit=50"));
}

#[test]
fn w7_static_discipline_no_panic_or_system_time() {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/w7");
    let mut checked = 0;
    for entry in std::fs::read_dir(&dir).expect("read src/w7") {
        let path = entry.expect("entry").path();
        if path.extension().and_then(|e| e.to_str()) != Some("rs") {
            continue;
        }
        let text = std::fs::read_to_string(&path).expect("read source");
        checked += 1;
        for forbidden in [
            ".unwrap()",
            ".expect(",
            "panic!(",
            "todo!(",
            "unimplemented!(",
            "SystemTime",
            "std::time",
            "Date::now",
        ] {
            assert!(
                !text.contains(forbidden),
                "{} contains forbidden pattern {forbidden}",
                path.display()
            );
        }
    }
    assert!(checked >= 5, "expected W7 modules, checked {checked}");
}

#[test]
fn w7_no_network_http_error_never_echoes_url_or_headers() {
    let secret_url = "https://api.apidance.pro/key/SECRET_URL_KEY_W7_N2";
    let headers = vec![
        ("apikey".to_string(), "SECRET_HEADER_KEY_W7_N2".to_string()),
        ("Authorization".to_string(), "Bearer SECRET_BEARER_W7_N2".to_string()),
    ];
    let err = richer_web::w7::NoNetworkHttp
        .get(secret_url, &headers, 1000)
        .expect_err("NoNetworkHttp must fail closed");
    match err {
        FetchError::Message(msg) => {
            assert!(msg.contains("未接入"), "diagnostic expected: {msg}");
            for needle in [
                "SECRET_URL_KEY_W7_N2",
                "SECRET_HEADER_KEY_W7_N2",
                "SECRET_BEARER_W7_N2",
                "https://",
                "apidance",
                "apikey",
                "Authorization",
            ] {
                assert!(!msg.contains(needle), "leaked {needle}: {msg}");
            }
        }
        other => assert!(false, "expected Message, got {other:?}"),
    }
}

#[test]
fn w7_production_binary_still_wires_curl_http_fetch() {
    let src = include_str!("../src/bin/richer_web.rs");
    assert!(
        src.contains(".with_http_client(Arc::new(CurlHttpFetch))"),
        "production richer-web binary must wire CurlHttpFetch"
    );
}

#[cfg(unix)]
#[test]
fn w7_curl_fetch_failures_never_leak_and_config_is_0600_cleaned_up() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::os::unix::fs::PermissionsExt;
    use std::thread;
    use std::time::Duration;

    use richer_web::w7::api_status::{write_curl_config_file, CurlHttpFetch};
    use richer_web::w7::HttpFetch;

    // Config file: 0600 create_new-style file, contains URL/key, Drop cleans.
    let cfg = match write_curl_config_file(
        "https://api.apidance.pro/key/SECRET_URL_KEY_123",
        &[("apikey".to_string(), "SECRET_HDR_KEY_456".to_string())],
    ) {
        Ok(c) => c,
        Err(err) => {
            assert!(false, "write cfg failed: {err:?}");
            return;
        }
    };
    let cfg_path = cfg.path.clone();
    assert!(cfg_path.is_file());
    assert_eq!(
        std::fs::metadata(&cfg_path)
            .expect("metadata")
            .permissions()
            .mode()
            & 0o777,
        0o600
    );
    let cfg_text = std::fs::read_to_string(&cfg_path).expect("read cfg");
    assert!(cfg_text.contains("SECRET_URL_KEY_123"));
    assert!(cfg_text.contains("SECRET_HDR_KEY_456"));
    drop(cfg);
    assert!(!cfg_path.exists(), "Drop must remove temp config");

    let fetch = CurlHttpFetch;

    // Malformed URL containing secret path/key: fixed diagnostic, no echo.
    let headers = vec![
        ("apikey".to_string(), "SECRET_HDR_KEY_456".to_string()),
        ("X-API-KEY".to_string(), "SECRET_X_API_KEY_789".to_string()),
    ];
    let err = fetch
        .get(
            "http://[::1/SECRET_PATH_KEY_123?apikey=SECRET_QUERY_456",
            &headers,
            2000,
        )
        .expect_err("malformed URL must fail");
    match err {
        FetchError::Message(msg) => {
            assert!(msg.contains("curl"), "diagnostic expected: {msg}");
            for needle in [
                "SECRET_PATH_KEY_123",
                "SECRET_QUERY_456",
                "SECRET_HDR_KEY_456",
                "SECRET_X_API_KEY_789",
                "http://",
                "Authorization",
                "apikey",
            ] {
                assert!(!msg.contains(needle), "leaked {needle}: {msg}");
            }
        }
        other => assert!(false, "expected Message, got {other:?}"),
    }

    // Timeout: mapped to FetchError::Timeout (no URL in error).
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        if let Ok((_s, _)) = listener.accept() {
            thread::sleep(Duration::from_millis(1500));
        }
    });
    let err = fetch
        .get(
            &format!("http://{addr}/SECRET_TIMEOUT_PATH_123"),
            &headers,
            1000,
        )
        .expect_err("timeout must fail");
    assert_eq!(err, FetchError::Timeout);
    let _ = server.join();

    // Connection refused: fixed diagnostic, no URL/key leak.
    let l = TcpListener::bind("127.0.0.1:0").expect("bind");
    let port = l.local_addr().expect("addr").port();
    drop(l);
    let err = fetch
        .get(
            &format!("http://127.0.0.1:{port}/SECRET_REFUSED_PATH_123"),
            &headers,
            2000,
        )
        .expect_err("refused must fail");
    match err {
        FetchError::Message(msg) => {
            assert!(
                msg.contains("连接失败") || msg.contains("curl"),
                "err={msg}"
            );
            for needle in [
                "SECRET_REFUSED_PATH_123",
                "SECRET_HDR_KEY_456",
                "SECRET_X_API_KEY_789",
                "http://",
            ] {
                assert!(!msg.contains(needle), "leaked {needle}: {msg}");
            }
        }
        other => assert!(false, "expected Message, got {other:?}"),
    }

    // Normal response parsing via loopback.
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
    let addr = listener.local_addr().expect("addr");
    let server = thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 4096];
            let _ = stream.read(&mut buf);
            let resp = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 5\r\nConnection: close\r\n\r\nhello";
            let _ = stream.write_all(resp);
            let _ = stream.flush();
        }
    });
    let resp = fetch
        .get(&format!("http://{addr}/health"), &headers, 5000)
        .expect("normal request");
    assert_eq!(resp.status, 200);
    assert_eq!(resp.text, "hello");
    let _ = server.join();
}


#[test]
fn w7_apidance_balance_parse_int_radix_10() {
    struct ApidanceHttp;
    impl HttpFetch for ApidanceHttp {
        fn get(
            &self,
            url: &str,
            _headers: &[(String, String)],
            _timeout_ms: u64,
        ) -> Result<FetchResponse, FetchError> {
            if url.contains("apidance") {
                Ok(FetchResponse {
                    status: 200,
                    text: "0x10".to_string(),
                })
            } else {
                Ok(FetchResponse {
                    status: 200,
                    text: "{\"status\":1,\"data\":{\"api_version\":\"1\"}}".to_string(),
                })
            }
        }
    }
    let clock: Arc<dyn WebClock> = Arc::new(AtomicClock::new(NOW_MS));
    let st = state_with(
        fake_db(json!({}), json!({}), json!({})),
        clock,
        Some(Arc::new(ApidanceHttp)),
        env(&[("AVE_API_KEY", "a")]),
        Arc::new(MemoryFs::new().with_file(
            "/fixture-w7/src/utils/twitter-validation/new-apis.js",
            "apiKey: 'k'",
        )),
    );
    let data = get_status(&st, true).expect("status");
    let apidance = &data["providers"][0];
    assert_eq!(apidance["balanceValue"], json!(0));
    assert_eq!(apidance["status"], json!("critical"));
    assert_eq!(apidance["balanceText"], json!("0 次"));
}
