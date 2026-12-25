//! Production network adapters for the thin CLI/binary and collector runtime
//! (O-15 scoped adapter).
//!
//! HTTP/TLS is delegated to the system `curl` binary via the shared safe
//! `0600` `curl -K` transport in `richer_supabase::curl_transport` (secrets
//! never appear in argv; RAII cleanup; timeout/error mapping). The collector
//! core remains zero-network testable through injected traits.

use std::cell::Cell;
use std::collections::BTreeMap;
use std::time::Duration;

use richer_supabase::curl_transport::{RawHttpTransport, SafeCurlTransport};
use richer_supabase::{
    HttpRequest, HttpResponse, PostgrestClient, PostgrestError, SupabaseConfig,
};

use crate::config::{EnvConfig, BSC_DATASEED_RPC_URL};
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
