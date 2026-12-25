//! Production network adapters for the thin CLI/binary and collector runtime
//! (O-15 scoped adapter).
//!
//! HTTP/TLS is delegated to the system `curl` binary via the shared safe
//! `0600` `curl -K` transport in `richer_supabase::curl_transport` (secrets
//! never appear in argv; RAII cleanup; timeout/error mapping). The collector
//! core remains zero-network testable through injected traits.

use std::cell::Cell;
use std::collections::{BTreeMap, HashMap};
use std::time::Duration;

use richer_supabase::curl_transport::{RawHttpTransport, SafeCurlTransport};
use richer_supabase::{
    HttpRequest, HttpResponse, PostgrestClient, PostgrestError, SupabaseConfig,
};

use crate::config::{EnvConfig, BSC_DATASEED_RPC_URL};
use crate::quote_map::{QuoteMapEntry, QuoteMapStreamHandle, QuoteMapStreamMsg};
use crate::sinks::{DbClient, DbError, SelectQuery, Sleeper};
use crate::types::{js_number_of, js_string_of};

pub use richer_supabase::curl_transport::{
    build_curl_args, build_curl_config, check_curl_available, curl_config_quote,
    curl_failure_message, parse_curl_stdout, run_curl_raw, write_curl_config_file,
    CurlConfigFile, RawHttpResponse,
};

pub use crate::rpc::{
    build_get_logs_params, curl_json_rpc_transport, default_collector_rpc_url,
    http_provider_factory, CurlRpc, HttpJsonRpcTransport, HttpRpcProvider, JsonRpcTransport,
    RpcClient,
};

/// Backwards-compatible one-shot curl request over the safe `-K` transport.
pub fn curl_http(req: &HttpRequest) -> Result<HttpResponse, String> {
    let mut transport = SafeCurlTransport::new();
    richer_supabase::HttpTransport::request(&mut transport, req.clone())
}

pub struct CurlHttpTransport;

impl richer_supabase::HttpTransport for CurlHttpTransport {
    fn request(&mut self, req: HttpRequest) -> Result<HttpResponse, String> {
        curl_http(&req)
    }
}

fn value_to_filter_string(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Null => "null".to_string(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Number(n) => n
            .as_f64()
            .map(richer_core::jsnum::number_to_string)
            .unwrap_or_else(|| n.to_string()),
        other => other.to_string(),
    }
}

/// Production `DbClient` backed by `richer_supabase::PostgrestClient` and the
/// safe curl transport (service key in `0600` config file, never argv).
pub struct SupabaseDbClient {
    client: PostgrestClient,
}

impl SupabaseDbClient {
    pub fn from_env(env: &EnvConfig) -> Result<Self, String> {
        let mut map: BTreeMap<String, String> = BTreeMap::new();
        for (k, v) in &env.vars {
            map.insert(k.clone(), v.clone());
        }
        let cfg = SupabaseConfig::from_map_require_service_key(&map)
            .map_err(|e| format!("{}", e.message()))?;
        Ok(Self {
            client: PostgrestClient::new(cfg, Box::new(SafeCurlTransport::new())),
        })
    }
    pub fn with_transport(
        cfg: SupabaseConfig,
        transport: Box<dyn richer_supabase::HttpTransport>,
    ) -> Self {
        Self {
            client: PostgrestClient::new(cfg, transport),
        }
    }
    fn map_err(e: PostgrestError) -> DbError {
        DbError {
            code: e.code,
            message: e.message,
        }
    }
}

const QUOTE_STREAM_PAGE_SIZE: usize = 1000;
const QUOTE_STREAM_ENTRY_CHUNK: usize = 1024;
const QUOTE_STREAM_MAX_WORKERS: usize = 64;
const QUOTE_STREAM_CHANNEL_CAP: usize = 32;

#[derive(Clone)]
struct BestQuote {
    block_number: f64,
    log_index: f64,
    /// `None` == ZERO_ADDRESS (BNB quote); avoids storing 42-byte zero strings
    /// for the ~80% BNB-quote tokens while the worker accumulates final state.
    quote: Option<String>,
}

fn quote_stream_client(cfg: &SupabaseConfig) -> PostgrestClient {
    PostgrestClient::new(cfg.clone(), Box::new(SafeCurlTransport::new()))
}

fn quote_stream_worker(
    cfg: SupabaseConfig,
    tx: std::sync::mpsc::SyncSender<QuoteMapStreamMsg>,
    lo: f64,
    hi: Option<f64>,
) {
    let mut client = quote_stream_client(&cfg);
    let mut states: HashMap<String, BestQuote> = HashMap::new();
    let mut raw_rows: i64 = 0;
    let mut valid_rows: i64 = 0;
    let mut max_block: Option<f64> = None;
    let mut after = lo;
    loop {
        let gt_val = value_to_filter_string(&crate::types::f64_json(after));
        let page = match client
            .select("wss_events")
            .columns("id,payload")
            .eq("kind", "token_quote_set")
            .eq("platform", "flap")
            .gt("id", gt_val)
            .order("id", true)
            .limit(QUOTE_STREAM_PAGE_SIZE)
            .execute()
        {
            Ok(rows) => rows,
            Err(e) => {
                let _ = tx.send(QuoteMapStreamMsg::Error(e.message));
                return;
            }
        };
        if page.is_empty() {
            break;
        }
        let mut hit_hi = false;
        let mut page_last: Option<f64> = None;
        for row in &page {
            let id = js_number_of(row.get("id"));
            if !id.is_finite() {
                let _ = tx.send(QuoteMapStreamMsg::Error(
                    "QuoteSet 分页行缺少有效 id".to_string(),
                ));
                return;
            }
            if let Some(prev) = page_last {
                if id <= prev {
                    let _ = tx.send(QuoteMapStreamMsg::Error(
                        "QuoteSet keyset 分页未按 id 升序".to_string(),
                    ));
                    return;
                }
            }
            page_last = Some(id);
            if let Some(h) = hi {
                if id > h {
                    // Boundary page may include the next range's rows (no `<=`
                    // filter in the query builder); ignore them without counting.
                    hit_hi = true;
                    continue;
                }
            }
            raw_rows += 1;
            if let Some(entry) = crate::quote_map::parse_quote_set_row(row) {
                valid_rows += 1;
                max_block = Some(match max_block {
                    Some(m) if m >= entry.block_number => m,
                    _ => entry.block_number,
                });
                match states.get_mut(&entry.token) {
                    Some(best) => {
                        if entry.block_number > best.block_number
                            || (entry.block_number == best.block_number
                                && entry.log_index > best.log_index)
                        {
                            best.block_number = entry.block_number;
                            best.log_index = entry.log_index;
                            best.quote = if entry.quote == crate::config::ZERO_ADDRESS {
                                None
                            } else {
                                Some(entry.quote)
                            };
                        }
                    }
                    None => {
                        let quote = if entry.quote == crate::config::ZERO_ADDRESS {
                            None
                        } else {
                            Some(entry.quote)
                        };
                        states.insert(
                            entry.token,
                            BestQuote {
                                block_number: entry.block_number,
                                log_index: entry.log_index,
                                quote,
                            },
                        );
                    }
                }
            }
        }
        if hit_hi {
            break;
        }
        let last = match page_last {
            Some(x) => x,
            None => break,
        };
        if last <= after {
            let _ = tx.send(QuoteMapStreamMsg::Error(
                "QuoteSet keyset 分页停滞（id 未推进）".to_string(),
            ));
            return;
        }
        after = last;
        if let Some(h) = hi {
            if after >= h {
                break;
            }
        }
    }
    let mut chunk: Vec<QuoteMapEntry> = Vec::with_capacity(QUOTE_STREAM_ENTRY_CHUNK);
    for (token, best) in states.drain() {
        chunk.push(QuoteMapEntry {
            token,
            quote: best
                .quote
                .unwrap_or_else(|| crate::config::ZERO_ADDRESS.to_string()),
            block_number: best.block_number,
            log_index: best.log_index,
        });
        if chunk.len() >= QUOTE_STREAM_ENTRY_CHUNK {
            let out = std::mem::replace(&mut chunk, Vec::with_capacity(QUOTE_STREAM_ENTRY_CHUNK));
            if tx.send(QuoteMapStreamMsg::Entries(out)).is_err() {
                return;
            }
        }
    }
    if !chunk.is_empty() && tx.send(QuoteMapStreamMsg::Entries(chunk)).is_err() {
        return;
    }
    let _ = tx.send(QuoteMapStreamMsg::Summary {
        raw_rows,
        valid_rows,
        max_block,
    });
}

/// Controller: discover max id, split `(0, max_id]` into independent id ranges,
/// spawn one keyset worker per range, then drop its sender. Receiver sees
/// `Disconnected` once all workers finish.
fn run_quote_map_stream(
    cfg: SupabaseConfig,
    workers: usize,
    tx: std::sync::mpsc::SyncSender<QuoteMapStreamMsg>,
) {
    let max_id = {
        let mut client = quote_stream_client(&cfg);
        let res = match client
            .select("wss_events")
            .columns("id")
            .eq("kind", "token_quote_set")
            .eq("platform", "flap")
            .order("id", false)
            .limit(1)
            .execute()
        {
            Ok(rows) => rows,
            Err(e) => {
                let _ = tx.send(QuoteMapStreamMsg::Error(e.message));
                return;
            }
        };
        match res.first() {
            Some(row) => {
                let id = js_number_of(row.get("id"));
                if id.is_finite() && id > 0.0 {
                    id
                } else {
                    return;
                }
            }
            None => return,
        }
    };
    let max_i = max_id.trunc() as i64;
    if max_i <= 0 {
        return;
    }
    let w = workers.max(1) as i64;
    let mut prev = 0i64;
    for i in 0..workers.max(1) {
        let hi: Option<i64> = if i + 1 == workers.max(1) {
            None
        } else {
            Some(((max_i as f64) * ((i + 1) as f64) / (w as f64)).trunc() as i64)
        };
        if let Some(h) = hi {
            if h <= prev {
                continue;
            }
        }
        let c = cfg.clone();
        let t = tx.clone();
        let lo_f = prev as f64;
        let hi_f = hi.map(|h| h as f64);
        let spawned = std::thread::Builder::new()
            .name("quote-map-worker".to_string())
            .spawn(move || quote_stream_worker(c, t, lo_f, hi_f));
        if spawned.is_err() {
            let _ = tx.send(QuoteMapStreamMsg::Error(
                "QuoteSet 流式加载 worker 线程启动失败".to_string(),
            ));
            return;
        }
        prev = hi.unwrap_or(max_i);
    }
}

impl SupabaseDbClient {
    /// Production asynchronous QuoteSet map loader (M5 B1). Returns `None`
    /// only if the controller thread cannot be spawned; callers may then fall
    /// back to the legacy synchronous loader.
    pub fn spawn_quote_map_stream(&mut self, workers: usize) -> Option<QuoteMapStreamHandle> {
        let cfg = self.client.cfg.clone();
        let workers = workers.max(1).min(QUOTE_STREAM_MAX_WORKERS);
        let (tx, rx) = std::sync::mpsc::sync_channel::<QuoteMapStreamMsg>(
            QUOTE_STREAM_CHANNEL_CAP,
        );
        let fail_tx = tx.clone();
        match std::thread::Builder::new()
            .name("quote-map-stream".to_string())
            .spawn(move || run_quote_map_stream(cfg, workers, tx))
        {
            Ok(_handle) => {
                drop(fail_tx);
                Some(QuoteMapStreamHandle::new(rx))
            }
            Err(_) => {
                let _ = fail_tx.send(QuoteMapStreamMsg::Error(
                    "QuoteSet 流式加载控制线程启动失败".to_string(),
                ));
                Some(QuoteMapStreamHandle::new(rx))
            }
        }
    }
}

impl DbClient for SupabaseDbClient {
    fn insert(&mut self, table: &str, rows: &[serde_json::Value]) -> Result<(), DbError> {
        self.client
            .insert(table, rows)
            .map(|_| ())
            .map_err(Self::map_err)
    }
    fn upsert(
        &mut self,
        table: &str,
        rows: &[serde_json::Value],
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Result<(), DbError> {
        self.client
            .upsert(table, rows, Some(on_conflict), ignore_duplicates)
            .map(|_| ())
            .map_err(Self::map_err)
    }
    fn select(&mut self, query: &SelectQuery) -> Result<Vec<serde_json::Value>, DbError> {
        let cols = if query.columns.is_empty() || query.columns.iter().any(|c| c == "*") {
            String::new()
        } else {
            query.columns.join(",")
        };
        let mut b = self.client.select(&query.table);
        if !cols.is_empty() {
            b = b.columns(&cols);
        }
        for f in &query.filters {
            b = match f {
                crate::sinks::DbFilter::Eq(c, v) => b.eq(c, value_to_filter_string(v)),
                crate::sinks::DbFilter::In(c, vals) => {
                    b.in_(c, vals.iter().map(value_to_filter_string).collect())
                }
                crate::sinks::DbFilter::Gt(c, v) => b.gt(c, value_to_filter_string(v)),
            };
        }
        if let Some((col, asc)) = &query.order {
            b = b.order(col, *asc);
        }
        if let Some(lim) = query.limit {
            b = b.limit(lim);
        }
        b.execute().map_err(Self::map_err)
    }

    fn start_quote_map_stream(&mut self, workers: usize) -> Option<QuoteMapStreamHandle> {
        self.spawn_quote_map_stream(workers)
    }
}

/// Real-time advancing clock paired with a blocking sleeper (sync CLI binary).
pub struct RealClock {
    start: std::time::Instant,
    offset: Cell<f64>,
}

impl RealClock {
    pub fn new() -> Self {
        Self {
            start: std::time::Instant::now(),
            offset: Cell::new(0.0),
        }
    }
    pub fn now_ms(&self) -> f64 {
        self.start.elapsed().as_secs_f64() * 1000.0 + self.offset.get()
    }
    pub fn advance(&self, ms: f64) {
        self.offset.set(self.offset.get() + ms);
    }
}

impl crate::sinks::Clock for RealClock {
    fn now_ms(&self) -> f64 {
        self.now_ms()
    }
}

pub struct BlockingSleeper {
    pub clock: std::rc::Rc<RealClock>,
}

impl Sleeper for BlockingSleeper {
    fn sleep_ms(&self, ms: f64) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(Duration::from_secs_f64(ms / 1000.0));
        }
    }
}

pub fn default_rpc_url(env: &EnvConfig) -> String {
    crate::config::resolve_ankr_http_from_env(env)
        .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string())
}

/// Load `dotenv@16.6.1`-compatible `.env` values into `env` using fill-missing
/// semantics (Node `dotenv.config()` default `override=false`): keys already
/// present in `env` (process env) win over `.env`, while later duplicate keys
/// within the file win over earlier ones (shared `richer_core::dotenv::parse`,
/// map-based so JS integer-key enumeration order is irrelevant; file bytes are
/// decoded lossily as UTF-8 like Node `fs.readFileSync(path, 'utf8')`).
pub fn load_dotenv_file(path: &std::path::Path, env: &mut EnvConfig) {
    let _ = richer_core::dotenv::load_file_fill_missing(path, &mut env.vars);
}

pub fn env_with_dotenv() -> EnvConfig {
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in std::env::vars() {
        map.insert(k, v);
    }
    let mut env = EnvConfig { vars: map };
    load_dotenv_file(std::path::Path::new("config/.env"), &mut env);
    env
}

/// Production collector RPC builder: PCS/quote math on the main RPC (dataseed
/// by default, or ANKR HTTP when configured) and `getTokenInfo` helper on
/// ANKR HTTP when available (mirrors JS `_helperProvider`). Default backfill
/// providers for both roles also use ANKR HTTP when available, else dataseed
/// (JS defaults: `tokenCreateBackfill.rpcUrl` unset -> ANKR -> main;
/// `quoteRate.backfillRpcUrl` default `'ankrFromEnv'` -> ANKR -> main).
pub fn collector_rpc_from_env(env: &EnvConfig) -> CurlRpc {
    let main_url = BSC_DATASEED_RPC_URL.to_string();
    let mut rpc = CurlRpc::new(&main_url);
    if let Some(ankr) = crate::config::resolve_ankr_http_from_env(env) {
        // JS: helper getTokenInfo + backfill getLogs replay use ANKR HTTP
        // (archive capable); PCS quote reads stay on the dataseed provider.
        rpc = rpc
            .with_helper_url(ankr.clone())
            .with_token_create_backfill_url(ankr.clone())
            .with_quote_backfill_url(ankr);
    }
    rpc
}

/// Resolve production collector RPC honoring experiment-level overrides
/// independently (JS dual providers):
/// - TokenCreate backfill: `tokenCreateBackfill.rpcUrl` -> ANKR HTTP -> dataseed
///   (`_resolveTokenCreateBackfillRpcUrl`)
/// - Flap TokenQuoteSet backfill: `quoteRate.backfillRpcUrl` (`'ankrFromEnv'`
///   -> ANKR HTTP -> dataseed; explicit URL; `null`/empty -> dataseed)
///   (`_resolveBackfillRpcUrl`)
pub fn collector_rpc_for_platform(
    env: &EnvConfig,
    platform: crate::config::Platform,
    full_config: &serde_json::Value,
) -> CurlRpc {
    let main_url = BSC_DATASEED_RPC_URL.to_string();
    let mut rpc = collector_rpc_from_env(env);
    let section = full_config
        .get(platform.section_key())
        .unwrap_or(&serde_json::Value::Null);
    // JS `_createCollectors`: per-platform section shallow-merged (base
    // `config/default.json` + experiment override), then
    // `lowerAddr(contracts.tokenManagerV2)` feeds `_tokenInfos(address)`.
    // Missing/blank config keeps the default TokenManager2 constant.
    if let Some(tm2) = section
        .get("contracts")
        .and_then(|c| c.get("tokenManagerV2"))
        .and_then(|v| v.as_str())
    {
        rpc = rpc.with_token_manager_v2(tm2);
    }
    if let Some(u) = section
        .get("tokenCreateBackfill")
        .and_then(|tcb| tcb.get("rpcUrl"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
    {
        rpc = rpc.with_token_create_backfill_url(u.to_string());
    }
    if platform == crate::config::Platform::Flap {
        match section
            .get("quoteRate")
            .and_then(|qr| qr.get("backfillRpcUrl"))
        {
            None => {}
            Some(serde_json::Value::String(s)) if s == "ankrFromEnv" => {
                let target = crate::config::resolve_ankr_http_from_env(env)
                    .unwrap_or_else(|| main_url.clone());
                rpc = rpc.with_quote_backfill_url(target);
            }
            Some(serde_json::Value::String(s)) if !s.is_empty() => {
                rpc = rpc.with_quote_backfill_url(s.clone());
            }
            Some(serde_json::Value::String(_)) | Some(serde_json::Value::Null) => {
                rpc = rpc.with_quote_backfill_url(main_url.clone());
            }
            Some(_) => {}
        }
    }
    rpc
}

// Keep helpers referenced (used by legacy tests / future diagnostics).
pub fn _js_conversions(v: &serde_json::Value) -> (f64, String) {
    (js_number_of(Some(v)), js_string_of(Some(v)))
}

#[allow(dead_code)]
fn _raw_transport_type_check(_t: &dyn RawHttpTransport) {}
