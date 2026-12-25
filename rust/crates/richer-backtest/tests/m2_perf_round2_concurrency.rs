//! M2 perf round 2 concurrency tests (zero DB/network): bounded parallel
//! chunk load (`TickQueryClient::parallel_clones`), parallel graduation batch
//! fetch, platform-level tick load concurrency, warm-cache parallel consistency,
//! error short-circuit/retry semantics, and ordering/completeness invariants.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use richer_backtest::data_sources::{load_graduation_events, GraduationLoadConfig, GraduationTrace};
use richer_backtest::determinism::{Clock, ClockError, ClockSite};
use richer_backtest::engine_load::{load_wss_ticks, EngineLoadConfig};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::RecordingLogger;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::tick_cache::codec::TickRow;
use richer_backtest::tick_cache::state::TickSource;
use richer_backtest::tick_cache::sidecar::{GradRow, GraduationSource};
use richer_backtest::tick_source::{
    CountFetchPage, CountFetchQuery, DbTickSource, KeysetQuery, ProbeQuery, TickQueryClient,
    LOAD_POOL_CONCURRENCY,
};

static TMP_SEQ: AtomicUsize = AtomicUsize::new(0);

fn tmp_dir(label: &str) -> PathBuf {
    let n = TMP_SEQ.fetch_add(1, Ordering::SeqCst);
    let dir = std::env::temp_dir().join(format!(
        "richer-m2-perf2-{}-{}-{}",
        label,
        std::process::id(),
        n
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    dir
}

struct FixedClock(i64);
impl Clock for FixedClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        Ok(self.0)
    }
}

fn token_name(i: usize) -> String {
    format!("0x{:03}", i)
}

fn tick_json(id: i64, token: &str, platform: &str) -> JsonValue {
    let text = format!(
        r#"{{"id":{},"token_address":"{}","trade_type":"buy","trader_address":"0xT","sender_address":"0xS","price_bnb":1,"price_usd":1,"bnb_amount":0.1,"token_amount":10,"block_number":{},"block_time":"2026-12-23T00:00:00.000Z","tx_hash":"0xtx{}","log_index":0,"price_outlier":false,"platform":"{}","quote_token":null}}"#,
        id, token, id, id, platform
    );
    js_json::parse_json(&text).unwrap()
}

#[derive(Debug, Clone)]
struct FakeRow {
    id: i64,
    token: String,
    platform: String,
}

#[derive(Default)]
struct FakeTickState {
    rows: Mutex<Vec<FakeRow>>,
    calls: Mutex<Vec<String>>,
    active: AtomicUsize,
    peak: AtomicUsize,
    fail_perm: Mutex<Vec<String>>,
    fail_once: Mutex<HashMap<String, usize>>,
    base_delay_ms: Mutex<u64>,
    slow_token: Mutex<Option<(String, u64)>>,
}

impl FakeTickState {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            rows: Mutex::new(Vec::new()),
            calls: Mutex::new(Vec::new()),
            active: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
            fail_perm: Mutex::new(Vec::new()),
            fail_once: Mutex::new(HashMap::new()),
            base_delay_ms: Mutex::new(0),
            slow_token: Mutex::new(None),
        })
    }
    fn add_row(&self, id: i64, token: &str, platform: &str) {
        self.rows.lock().unwrap().push(FakeRow {
            id,
            token: token.to_string(),
            platform: platform.to_string(),
        });
    }
    fn reset_peak(&self) {
        self.peak.store(0, Ordering::SeqCst);
    }
    fn calls_len(&self) -> usize {
        self.calls.lock().unwrap().len()
    }
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
    fn calls_since(&self, from: usize) -> Vec<String> {
        self.calls.lock().unwrap()[from..].to_vec()
    }
    fn enter(&self, key: &str, first_token: &str) -> Result<(), richer_backtest::tick_cache::codec::TickCacheError> {
        use richer_backtest::tick_cache::codec::TickCacheError;
        self.calls.lock().unwrap().push(key.to_string());
        let a = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        let mut p = self.peak.load(Ordering::SeqCst);
        while a > p {
            match self.peak.compare_exchange(p, a, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => break,
                Err(cur) => p = cur,
            }
        }
        let base = *self.base_delay_ms.lock().unwrap();
        let slow = self
            .slow_token
            .lock()
            .unwrap()
            .as_ref()
            .filter(|(t, _)| key.contains(t.as_str()))
            .map(|(_, d)| *d);
        let delay = slow.unwrap_or(base);
        if delay > 0 {
            std::thread::sleep(Duration::from_millis(delay));
        }
        self.active.fetch_sub(1, Ordering::SeqCst);
        if self.fail_perm.lock().unwrap().iter().any(|t| t == first_token) {
            return Err(TickCacheError(format!("boom:{}", first_token)));
        }
        let mut once = self.fail_once.lock().unwrap();
        if let Some(n) = once.get_mut(first_token) {
            if *n > 0 {
                *n -= 1;
                return Err(TickCacheError(format!("transient:{}", first_token)));
            }
        }
        Ok(())
    }
    fn rows_for(&self, platform: &str, tokens: &[String], gt: Option<f64>, lte: Option<f64>) -> Vec<FakeRow> {
        let want: Vec<&str> = tokens.iter().map(|s| s.as_str()).collect();
        self.rows
            .lock()
            .unwrap()
            .iter()
            .filter(|r| {
                r.platform == platform
                    && want.iter().any(|t| *t == r.token.as_str())
                    && gt.map(|g| r.id as f64 > g).unwrap_or(true)
                    && lte.map(|l| r.id as f64 <= l).unwrap_or(true)
            })
            .cloned()
            .collect()
    }
}

#[derive(Clone)]
struct FakeTickClient {
    state: Arc<FakeTickState>,
}

impl FakeTickClient {
    fn new(state: &Arc<FakeTickState>) -> Self {
        Self {
            state: state.clone(),
        }
    }
}

impl TickQueryClient for FakeTickClient {
    fn head_id(&mut self, _case: Option<&str>) -> Result<Option<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        self.state.calls.lock().unwrap().push("head".to_string());
        let rows = self.state.rows.lock().unwrap();
        Ok(rows.iter().map(|r| r.id as f64).fold(None, |acc: Option<f64>, id| {
            Some(match acc {
                Some(a) if a >= id => a,
                _ => id,
            })
        }))
    }
    fn probe_chunk(
        &mut self,
        _case: Option<&str>,
        platform: &str,
        query: &ProbeQuery,
    ) -> Result<Vec<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
        let first = query.tokens.first().cloned().unwrap_or_default();
        let key = format!("probe:{}:{}", platform, first);
        self.state.enter(&key, &first)?;
        let mut rows = self.state.rows_for(platform, &query.tokens, query.gt_id, None);
        rows.sort_by_key(|r| std::cmp::Reverse(r.id));
        if let Some(limit) = query.limit {
            rows.truncate(limit);
        }
        Ok(rows.into_iter().map(|r| r.id as f64).collect())
    }
    fn anchor_exists(
        &mut self,
        _case: Option<&str>,
        id: f64,
    ) -> Result<bool, richer_backtest::tick_cache::codec::TickCacheError> {
        self.state.calls.lock().unwrap().push(format!("anchor:{}", id));
        Ok(self.state.rows.lock().unwrap().iter().any(|r| r.id as f64 == id))
    }
    fn count_fetch_chunk(
        &mut self,
        _case: Option<&str>,
        query: &CountFetchQuery,
    ) -> Result<CountFetchPage, richer_backtest::tick_cache::codec::TickCacheError> {
        let first = query.tokens.first().cloned().unwrap_or_default();
        let key = format!("count:{}:{}", query.platform, first);
        self.state.enter(&key, &first)?;
        let mut rows = self
            .state
            .rows_for(&query.platform, &query.tokens, Some(query.gt_id), Some(query.lte_id));
        rows.sort_by_key(|r| r.id);
        let total = rows.len() as f64;
        rows.truncate(query.limit);
        let data = rows
            .into_iter()
            .map(|r| TickRow::from_value(&tick_json(r.id, &r.token, &r.platform)))
            .collect::<Vec<_>>();
        Ok(CountFetchPage {
            count: Some(total),
            data,
        })
    }
    fn keyset_page(
        &mut self,
        _case: Option<&str>,
        query: &KeysetQuery,
    ) -> Result<Vec<TickRow>, richer_backtest::tick_cache::codec::TickCacheError> {
        self.state.calls.lock().unwrap().push(format!("keyset:{}", query.token));
        let mut rows = self.state.rows_for(
            &query.platform,
            std::slice::from_ref(&query.token),
            Some(query.gt_id),
            Some(query.lte_id),
        );
        rows.sort_by_key(|r| r.id);
        rows.truncate(query.limit);
        Ok(rows
            .into_iter()
            .map(|r| TickRow::from_value(&tick_json(r.id, &r.token, &r.platform)))
            .collect())
    }
    fn parallel_clones(&self, n: usize) -> Option<Vec<Box<dyn TickQueryClient + Send>>> {
        Some(
            (0..n)
                .map(|_| Box::new(self.clone()) as Box<dyn TickQueryClient + Send>)
                .collect(),
        )
    }
}

#[test]
fn fetch_rows_parallel_cap_order_completeness() {
    let state = FakeTickState::new();
    *state.base_delay_ms.lock().unwrap() = 15;
    *state.slow_token.lock().unwrap() = Some(("0x000".to_string(), 90));
    let tokens: Vec<String> = (0..600).map(token_name).collect();
    for (i, t) in tokens.iter().enumerate() {
        state.add_row(i as i64 * 10 + 1, t, "fourmeme");
    }
    let sleeper = RecordingSleeper::new();
    let mut client = FakeTickClient::new(&state);
    let mut src = DbTickSource::new(
        &mut client,
        tokens.clone(),
        "fourmeme",
        None,
        0,
        1_000_000.0,
        &sleeper,
    );
    src.prefetched_head = Some(100_000.0);
    let rows = src.fetch_rows_with_head(0.0, 100_000.0).unwrap();
    assert_eq!(rows.len(), 600);
    let got_tokens: Vec<String> = rows
        .iter()
        .map(|r| {
            r.body
                .as_ref()
                .and_then(|b| b.get("token_address"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string()
        })
        .collect();
    assert_eq!(got_tokens, tokens, "input-order merge (chunk order then row order)");
    assert_eq!(src.processed_data_points, 600);
    let peak = state.peak.load(Ordering::SeqCst);
    assert!(peak > 1, "chunks must run concurrently, peak={}", peak);
    assert!(
        peak <= LOAD_POOL_CONCURRENCY,
        "concurrency cap {} exceeded: peak={}",
        LOAD_POOL_CONCURRENCY,
        peak
    );
    let calls = state.calls();
    assert_eq!(calls.len(), 12, "12 chunks x 1 call: {:?}", calls);
    for c in &calls {
        assert!(c.starts_with("count:fourmeme:"), "unexpected call {}", c);
    }
    let mut firsts: Vec<String> = calls
        .iter()
        .map(|c| c.rsplit(':').next().unwrap_or("").to_string())
        .collect();
    firsts.sort();
    firsts.dedup();
    assert_eq!(firsts.len(), 12, "every chunk queried exactly once");
}

#[test]
fn fetch_rows_parallel_error_short_circuit_first_error_and_retry() {
    // Permanent failures on chunk 0 (0x000) and chunk 2 (0x100): first error in
    // input order wins; only the current round is dispatched (chunks 5+ skipped).
    let state = FakeTickState::new();
    state.fail_perm.lock().unwrap().extend(["0x000".to_string(), "0x100".to_string()]);
    let tokens: Vec<String> = (0..600).map(token_name).collect();
    for (i, t) in tokens.iter().enumerate() {
        state.add_row(i as i64 * 10 + 1, t, "fourmeme");
    }
    let sleeper = RecordingSleeper::new();
    let mut client = FakeTickClient::new(&state);
    let mut src = DbTickSource::new(
        &mut client,
        tokens.clone(),
        "fourmeme",
        None,
        0,
        1_000_000.0,
        &sleeper,
    );
    src.prefetched_head = Some(100_000.0);
    let err = src.fetch_rows_with_head(0.0, 100_000.0).unwrap_err();
    assert!(err.0.contains("读取 wss_price_ticks 失败（连续 3 次）"), "{}", err.0);
    assert!(err.0.contains("boom:0x000"), "first error in input order wins: {}", err.0);
    assert!(!err.0.contains("boom:0x100"), "later same-round error not selected: {}", err.0);
    // Successful chunks in the same round still increment processed points
    // (serial semantics: 50 rows each for chunks 1/3/4).
    assert_eq!(src.processed_data_points, 150);
    let calls = state.calls();
    let count = |tok: &str| {
        calls
            .iter()
            .filter(|c| *c == &format!("count:fourmeme:{}", tok))
            .count()
    };
    assert_eq!(count("0x000"), 3);
    assert_eq!(count("0x050"), 1);
    assert_eq!(count("0x100"), 3);
    assert_eq!(count("0x150"), 1);
    assert_eq!(count("0x200"), 1);
    assert_eq!(calls.iter().filter(|c| c.starts_with("count:")).count(), 9);
    assert!(!calls.iter().any(|c| c.contains("0x250")), "round 2 not dispatched");
    assert_eq!(
        sleeper.recorded(),
        vec![1000, 1000, 1000, 1000],
        "two retries per failing chunk"
    );

    // Fail-once on chunk 1: retries on the same worker and completes all rows.
    let state2 = FakeTickState::new();
    state2.fail_once.lock().unwrap().insert("0x050".to_string(), 1);
    for (i, t) in tokens.iter().enumerate() {
        state2.add_row(i as i64 * 10 + 1, t, "fourmeme");
    }
    let sleeper2 = RecordingSleeper::new();
    let mut client2 = FakeTickClient::new(&state2);
    let mut src2 = DbTickSource::new(
        &mut client2,
        tokens.clone(),
        "fourmeme",
        None,
        0,
        1_000_000.0,
        &sleeper2,
    );
    src2.prefetched_head = Some(100_000.0);
    let rows = src2.fetch_rows_with_head(0.0, 100_000.0).unwrap();
    assert_eq!(rows.len(), 600);
    assert_eq!(src2.processed_data_points, 600);
    let calls2 = state2.calls();
    assert_eq!(
        calls2
            .iter()
            .filter(|c| *c == "count:fourmeme:0x050")
            .count(),
        2
    );
    assert_eq!(calls2.iter().filter(|c| c.starts_with("count:")).count(), 13);
    assert_eq!(sleeper2.recorded(), vec![1000]);
}

#[test]
fn probe_max_id_parallel_cap_errors_retry() {
    let state = FakeTickState::new();
    *state.base_delay_ms.lock().unwrap() = 10;
    let tokens: Vec<String> = (0..300).map(token_name).collect();
    for (i, t) in tokens.iter().enumerate() {
        state.add_row(1000 + i as i64, t, "fourmeme");
    }
    let sleeper = RecordingSleeper::new();
    let mut client = FakeTickClient::new(&state);
    let mut src = DbTickSource::new(&mut client, tokens.clone(), "fourmeme", None, 0, 1_000_000.0, &sleeper);
    let observed = src.probe_max_id(0.0).unwrap();
    assert_eq!(observed, Some(1299.0));
    let peak = state.peak.load(Ordering::SeqCst);
    assert!(peak > 1 && peak <= LOAD_POOL_CONCURRENCY, "peak={}", peak);
    assert_eq!(state.calls().len(), 6);

    // Permanent error on chunk 0: 3 attempts; later chunks in the same round
    // still queried; round 2 (chunk 5) never dispatched.
    let state2 = FakeTickState::new();
    state2.fail_perm.lock().unwrap().push("0x000".to_string());
    for (i, t) in tokens.iter().enumerate() {
        state2.add_row(1000 + i as i64, t, "fourmeme");
    }
    let sleeper2 = RecordingSleeper::new();
    let mut client2 = FakeTickClient::new(&state2);
    let mut src2 = DbTickSource::new(&mut client2, tokens.clone(), "fourmeme", None, 0, 1_000_000.0, &sleeper2);
    let err = src2.probe_max_id(0.0).unwrap_err();
    assert!(err.0.contains("wss_price_ticks 增量探针失败（连续 3 次）"), "{}", err.0);
    assert!(err.0.contains("boom:0x000"), "{}", err.0);
    let calls2 = state2.calls();
    assert_eq!(calls2.iter().filter(|c| c.starts_with("probe:")).count(), 7); // 3 + 4
    assert!(!calls2.iter().any(|c| c.contains("0x250")), "round 2 not dispatched");
    assert_eq!(sleeper2.recorded(), vec![1000, 1000]);

    // Fail-once recovers on retry.
    let state3 = FakeTickState::new();
    state3.fail_once.lock().unwrap().insert("0x000".to_string(), 1);
    for (i, t) in tokens.iter().enumerate() {
        state3.add_row(1000 + i as i64, t, "fourmeme");
    }
    let sleeper3 = RecordingSleeper::new();
    let mut client3 = FakeTickClient::new(&state3);
    let mut src3 = DbTickSource::new(&mut client3, tokens, "fourmeme", None, 0, 1_000_000.0, &sleeper3);
    assert_eq!(src3.probe_max_id(0.0).unwrap(), Some(1299.0));
    assert_eq!(state3.calls().iter().filter(|c| c.starts_with("probe:")).count(), 7);
    assert_eq!(sleeper3.recorded(), vec![1000]);
}

// ── graduation parallel batch fetch ──

struct FakeGradState {
    active: AtomicUsize,
    peak: AtomicUsize,
    calls: Mutex<Vec<String>>,
    fail_perm: Mutex<Vec<String>>,
    fail_once: Mutex<HashMap<String, usize>>,
    delay_ms: u64,
}
impl FakeGradState {
    fn new(delay_ms: u64) -> Arc<Self> {
        Arc::new(Self {
            active: AtomicUsize::new(0),
            peak: AtomicUsize::new(0),
            calls: Mutex::new(Vec::new()),
            fail_perm: Mutex::new(Vec::new()),
            fail_once: Mutex::new(HashMap::new()),
            delay_ms,
        })
    }
    fn enter(&self, first: &str) -> Result<(), richer_backtest::tick_cache::codec::TickCacheError> {
        use richer_backtest::tick_cache::codec::TickCacheError;
        self.calls.lock().unwrap().push(first.to_string());
        let a = self.active.fetch_add(1, Ordering::SeqCst) + 1;
        let mut p = self.peak.load(Ordering::SeqCst);
        while a > p {
            match self.peak.compare_exchange(p, a, Ordering::SeqCst, Ordering::SeqCst) {
                Ok(_) => break,
                Err(cur) => p = cur,
            }
        }
        if self.delay_ms > 0 {
            std::thread::sleep(Duration::from_millis(self.delay_ms));
        }
        self.active.fetch_sub(1, Ordering::SeqCst);
        if self.fail_perm.lock().unwrap().iter().any(|t| t == first) {
            return Err(TickCacheError(format!("gradboom:{}", first)));
        }
        let mut once = self.fail_once.lock().unwrap();
        if let Some(n) = once.get_mut(first) {
            if *n > 0 {
                *n -= 1;
                return Err(TickCacheError(format!("gradtransient:{}", first)));
            }
        }
        Ok(())
    }
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

#[derive(Clone)]
struct FakeGradSource {
    state: Arc<FakeGradState>,
}
impl GraduationSource for FakeGradSource {
    fn fetch_batch(
        &mut self,
        _case: Option<&str>,
        batch: &[String],
    ) -> Result<Vec<GradRow>, richer_backtest::tick_cache::codec::TickCacheError> {
        let first = batch.first().cloned().unwrap_or_default();
        self.state.enter(&first)?;
        let rows = batch
            .iter()
            .map(|token| {
                let idx: i64 = token
                    .strip_prefix("0x")
                    .and_then(|s| s.parse::<i64>().ok())
                    .unwrap_or(0);
                let payload = js_json::parse_json(&format!(
                    r#"{{"blockTimeMs":{},"fundsBnb":1,"quoteToken":null}}"#,
                    1_700_000_000_000i64 + idx
                ))
                .unwrap();
                GradRow {
                    token_address: JsonValue::String(token.clone()),
                    payload,
                    block_time: JsonValue::String("2026-12-23T00:00:00.000Z".to_string()),
                }
            })
            .collect();
        Ok(rows)
    }
    fn parallel_clones(&self, n: usize) -> Option<Vec<Box<dyn GraduationSource + Send>>> {
        Some(
            (0..n)
                .map(|_| Box::new(self.clone()) as Box<dyn GraduationSource + Send>)
                .collect(),
        )
    }
}

fn grad_cfg<'a>(
    addresses: &'a [String],
    platforms: &'a [String],
    cache: &'a std::path::Path,
    clock: &'a FixedClock,
    logger: &'a RecordingLogger,
    sleeper: &'a RecordingSleeper,
) -> GraduationLoadConfig<'a> {
    GraduationLoadConfig {
        addresses,
        platforms,
        scope_key: None,
        tick_cache_available: false,
        frozen: false,
        start_ms: None,
        end_ms: None,
        case_collection_id: None,
        cache_dir: cache,
        experiment_id: Some("exp"),
        clock,
        logger,
        sleeper,
    }
}

#[test]
fn graduation_batches_parallel_order_cap_error_and_retry() {
    let cache = tmp_dir("grad");
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let clock = FixedClock(1_798_101_460_316);
    let platforms = vec!["fourmeme".to_string()];
    // 300 addresses => 6 batches of 50 (round1 = 5, round2 = 1).
    let addresses: Vec<String> = (0..300).map(token_name).collect();

    // Success: concurrency cap <= 5, input-order trace/events.
    let state = FakeGradState::new(15);
    let mut source = FakeGradSource { state: state.clone() };
    let mut trace = GraduationTrace::default();
    let cfg = grad_cfg(&addresses, &platforms, &cache, &clock, &logger, &sleeper);
    let events = load_graduation_events(&mut source, &cfg, &mut trace).unwrap();
    assert_eq!(events.len(), 300);
    assert_eq!(events[0].token, "0x000");
    assert_eq!(events[299].token, "0x299");
    assert_eq!(trace.batches.len(), 6);
    for (i, b) in trace.batches.iter().enumerate() {
        assert_eq!(b.batch_index, i);
        let start = i * 50;
        let end = (start + 50).min(addresses.len());
        assert_eq!(b.addresses, addresses[start..end].to_vec());
        assert_eq!(b.rows.len(), b.addresses.len());
    }
    let peak = state.peak.load(Ordering::SeqCst);
    assert!(peak > 1 && peak <= LOAD_POOL_CONCURRENCY, "peak={}", peak);
    assert_eq!(state.calls().len(), 6, "one call per batch");

    // Permanent failure on batch 0 (0x000) and batch 2 (0x100): only round 1
    // (batches 0..5) called; first error in input order wins; batch 5 skipped.
    let state2 = FakeGradState::new(0);
    state2.fail_perm.lock().unwrap().extend(["0x000".to_string(), "0x100".to_string()]);
    let mut source2 = FakeGradSource { state: state2.clone() };
    let sleeper2 = RecordingSleeper::new();
    let cfg2 = grad_cfg(&addresses, &platforms, &cache, &clock, &logger, &sleeper2);
    let err = load_graduation_events(&mut source2, &cfg2, &mut GraduationTrace::default()).unwrap_err();
    assert!(err.0.contains("读取 wss_events graduation 失败（连续 3 次）"), "{}", err.0);
    assert!(err.0.contains("gradboom:0x000"), "{}", err.0);
    assert!(!err.0.contains("gradboom:0x100"), "{}", err.0);
    let calls2 = state2.calls();
    assert_eq!(calls2.iter().filter(|c| c.as_str() == "0x000").count(), 3);
    assert_eq!(calls2.iter().filter(|c| c.as_str() == "0x100").count(), 3);
    assert_eq!(calls2.len(), 9, "3+1+3+1+1 in round 1, round 2 skipped: {:?}", calls2);
    assert!(!calls2.iter().any(|c| c == "0x250"), "batch 5 not dispatched");
    assert_eq!(sleeper2.recorded(), vec![1000, 1000, 1000, 1000]);

    // Fail-once on batch 1: retried on same worker; all 300 events present.
    let state3 = FakeGradState::new(0);
    state3.fail_once.lock().unwrap().insert("0x050".to_string(), 1);
    let mut source3 = FakeGradSource { state: state3.clone() };
    let sleeper3 = RecordingSleeper::new();
    let cfg3 = grad_cfg(&addresses, &platforms, &cache, &clock, &logger, &sleeper3);
    let events3 = load_graduation_events(&mut source3, &cfg3, &mut GraduationTrace::default()).unwrap();
    assert_eq!(events3.len(), 300);
    assert_eq!(state3.calls().iter().filter(|c| c.as_str() == "0x050").count(), 2);
    assert_eq!(state3.calls().len(), 7);
    assert_eq!(sleeper3.recorded(), vec![1000]);
    let _ = std::fs::remove_dir_all(&cache);
}

// ── platform-level tick load concurrency ──

fn load_cfg(platforms: &[&str], addresses: Vec<String>, cache_enabled: bool) -> EngineLoadConfig {
    EngineLoadConfig {
        platforms: platforms.iter().map(|s| s.to_string()).collect(),
        addresses,
        source_experiment_id: None,
        tick_cache_scope_key: None,
        case_collection_id: None,
        token_address_filter: None,
        cache_enabled,
        force_refresh_cache: false,
        frozen_tick_cache: false,
        config_frozen_tick_cache: false,
        env_frozen: false,
        strip_sender_address: false,
        start_time_filter: None,
        end_time_filter: None,
        max_tick_rows: None,
        experiment_id: Some("exp".to_string()),
    }
}

#[test]
fn load_wss_ticks_platforms_run_concurrently_and_merge_deterministically() {
    let cache = tmp_dir("load");
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let tokens: Vec<String> = (0..300).map(token_name).collect();
    let state = FakeTickState::new();
    *state.base_delay_ms.lock().unwrap() = 15;
    for (i, t) in tokens.iter().enumerate() {
        state.add_row(i as i64 + 1, t, "fourmeme");
        state.add_row(100_000 + i as i64 + 1, t, "flap");
    }
    let mut client = FakeTickClient::new(&state);
    let cfg = load_cfg(&["fourmeme", "flap"], tokens.clone(), false);
    let out = load_wss_ticks(&mut client, &cfg, &cache, &logger, &sleeper, 0.0).unwrap();
    assert_eq!(out.ticks.len(), 600);
    assert_eq!(out.processed_data_points, 600);
    assert_eq!(out.ticks[..300].iter().filter(|t| t.platform == "fourmeme").count(), 300);
    assert_eq!(out.ticks[300..].iter().filter(|t| t.platform == "flap").count(), 300);
    let peak = state.peak.load(Ordering::SeqCst);
    assert!(peak > LOAD_POOL_CONCURRENCY, "both platforms must load concurrently, peak={}", peak);
    assert!(peak <= LOAD_POOL_CONCURRENCY * 2, "cap 5 per platform, peak={}", peak);
    let calls = state.calls();
    let fm = calls.iter().filter(|c| c.starts_with("count:fourmeme:")).count();
    let fl = calls.iter().filter(|c| c.starts_with("count:flap:")).count();
    assert_eq!(fm, 6);
    assert_eq!(fl, 6);
    let head_calls = calls.iter().filter(|c| c.as_str() == "head").count();
    assert_eq!(head_calls, 2, "one head anchor per platform");

    // Error on one platform propagates after joining both tasks.
    let state2 = FakeTickState::new();
    for (i, t) in tokens.iter().enumerate() {
        state2.add_row(i as i64 + 1, t, "fourmeme");
        state2.add_row(100_000 + i as i64 + 1, t, "flap");
    }
    state2.fail_perm.lock().unwrap().push("0x100".to_string());
    let mut client2 = FakeTickClient::new(&state2);
    let err = load_wss_ticks(&mut client2, &cfg, &cache, &logger, &sleeper, 0.0).unwrap_err();
    assert!(err.0.contains("读取 wss_price_ticks 失败"), "{}", err.0);
    assert!(err.0.contains("boom:0x100"), "{}", err.0);
    let _ = std::fs::remove_dir_all(&cache);
}

// ── warm cache stale/fresh/frozen with parallel chunk fetch ──

#[test]
fn warm_cache_stale_fresh_frozen_parallel_consistency() {
    let cache = tmp_dir("warm");
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    let tokens: Vec<String> = (0..120).map(token_name).collect();
    let state = FakeTickState::new();
    *state.base_delay_ms.lock().unwrap() = 15;
    for (i, t) in tokens.iter().enumerate() {
        state.add_row(i as i64 + 1, t, "fourmeme");
    }
    let mut client = FakeTickClient::new(&state);
    let mut cfg = load_cfg(&["fourmeme"], tokens.clone(), true);
    cfg.source_experiment_id = Some("scope-warm".to_string());

    // Run 1: miss -> full fetch + cache write (parallel chunks: 3 chunks).
    state.reset_peak();
    let out1 = load_wss_ticks(&mut client, &cfg, &cache, &logger, &sleeper, 0.0).unwrap();
    assert_eq!(out1.ticks.len(), 120);
    assert_eq!(out1.processed_data_points, 120);
    let peak1 = state.peak.load(Ordering::SeqCst);
    assert!(peak1 > 1 && peak1 <= LOAD_POOL_CONCURRENCY, "peak={}", peak1);

    // Add 10 new rows (tokens 0..10) with higher ids.
    for i in 0..10 {
        state.add_row(121 + i as i64, &tokens[i], "fourmeme");
    }

    // Run 2: warm stale -> probe finds new id, delta fetched in parallel,
    // delta sidecar/meta atomically updated; old (120) + delta (10) = 130 rows.
    state.reset_peak();
    let before2 = state.calls_len();
    let out2 = load_wss_ticks(&mut client, &cfg, &cache, &logger, &sleeper, 0.0).unwrap();
    assert_eq!(out2.ticks.len(), 130);
    assert_eq!(out2.processed_data_points, 10, "stale pdp counts delta rows only");
    let peak2 = state.peak.load(Ordering::SeqCst);
    assert!(peak2 > 1 && peak2 <= LOAD_POOL_CONCURRENCY, "peak={}", peak2);
    let calls2 = state.calls_since(before2);
    assert!(calls2.iter().any(|c| c.starts_with("count:fourmeme:0x000")));
    assert_eq!(
        calls2.iter().filter(|c| c.starts_with("count:")).count(),
        3,
        "delta fetch chunks (3)"
    );

    // Run 3: fresh -> zero count fetch; cache rows read back = 130.
    state.reset_peak();
    let before3 = state.calls_len();
    let out3 = load_wss_ticks(&mut client, &cfg, &cache, &logger, &sleeper, 0.0).unwrap();
    assert_eq!(out3.ticks.len(), 130);
    assert_eq!(out3.processed_data_points, 130, "fresh pdp = kept rows");
    let calls3 = state.calls_since(before3);
    assert!(
        !calls3.iter().any(|c| c.starts_with("count:")),
        "fresh must not fetch rows: {:?}",
        calls3
    );
    assert_eq!(
        calls3.iter().filter(|c| c.starts_with("probe:")).count(),
        3,
        "fresh probes all chunks"
    );

    // Run 4: frozen -> zero DB calls, cache validates and returns 130 rows.
    let mut frozen_cfg = cfg.clone();
    frozen_cfg.frozen_tick_cache = true;
    let before4 = state.calls_len();
    let out4 = load_wss_ticks(&mut client, &frozen_cfg, &cache, &logger, &sleeper, 0.0).unwrap();
    assert_eq!(out4.ticks.len(), 130);
    assert_eq!(out4.processed_data_points, 130);
    assert_eq!(state.calls_len(), before4, "frozen does zero DB queries");
    let _ = std::fs::remove_dir_all(&cache);
}

// ── production parallel_clones gating (per-request transport only) ──

#[test]
fn prod_backtest_client_parallel_clones_only_for_per_request_store() {
    use richer_backtest::prod::PostgrestBacktestClient;
    use richer_engine::r#abstract::live::adapters::prod::{
        PostgrestStore, RawHttpTransport, SafeCurlTransport,
    };
    use richer_engine::r#abstract::live::adapters::prod::SupabaseConfig;
    let cfg = SupabaseConfig {
        url: "http://127.0.0.1:9".to_string(),
        service_key: "test-service-key".to_string(),
    };
    let shared = PostgrestStore::new(cfg.clone(), Box::new(SafeCurlTransport::new()));
    assert!(!shared.is_per_request_transport());
    let shared_client = PostgrestBacktestClient::new(shared);
    assert!(TickQueryClient::parallel_clones(&shared_client, 3).is_none());
    assert!(GraduationSource::parallel_clones(&shared_client, 3).is_none());

    let per = PostgrestStore::new_per_request_transport(
        cfg,
        Arc::new(|| Box::new(SafeCurlTransport::new()) as Box<dyn RawHttpTransport>),
    );
    assert!(per.is_per_request_transport());
    let client = PostgrestBacktestClient::new(per);
    let tick_clones = TickQueryClient::parallel_clones(&client, 3).unwrap();
    assert_eq!(tick_clones.len(), 3);
    let grad_clones = GraduationSource::parallel_clones(&client, 3).unwrap();
    assert_eq!(grad_clones.len(), 3);
}
