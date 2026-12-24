//! Production network adapters for the thin CLI/binary (O-15 scoped adapter).
//!
//! Uses the system `curl` binary over stdin/stdout so the pure-logic crate keeps
//! zero HTTP/TLS cargo dependencies in this offline workspace. All logic that
//! matters for parity is implemented through the existing trait boundaries
//! (`ChainRpc`, `DbClient`, `HttpTransport`).

use std::cell::Cell;
use std::collections::BTreeMap;
use std::io::Write;
use std::process::{Command, Stdio};
use std::time::Duration;

use richer_supabase::{
    HttpRequest, HttpResponse, HttpTransport, PostgrestClient, PostgrestError, SupabaseConfig,
};

use crate::config::{EnvConfig, BSC_DATASEED_RPC_URL};
use crate::sinks::{
    ChainRpc, DbClient, DbError, HelperTokenInfo, RawLog, SelectQuery, Sleeper, Tm2TokenInfo,
    V3Slot0,
};
use crate::types::{js_number_of, js_number_to_hex, js_string_of, parse_int_hex, truthy};

pub fn curl_http(req: &HttpRequest) -> Result<HttpResponse, String> {
    let mut cmd = Command::new("curl");
    cmd.args(["-sS", "-m"]);
    let secs = ((req.timeout_ms as f64) / 1000.0).ceil().max(1.0) as u64;
    cmd.arg(secs.to_string());
    cmd.args(["-w", "\n%{http_code}", "-X", &req.method]);
    for (k, v) in &req.headers {
        cmd.args(["-H", &format!("{}: {}", k, v)]);
    }
    if req.body.is_some() {
        cmd.args(["--data-binary", "@-"]);
    }
    cmd.arg(&req.url);
    cmd.stdin(if req.body.is_some() {
        Stdio::piped()
    } else {
        Stdio::null()
    });
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("curl spawn failed: {}", e))?;
    if let Some(body) = &req.body {
        if let Some(mut stdin) = child.stdin.take() {
            stdin
                .write_all(body.as_bytes())
                .map_err(|e| format!("curl stdin write failed: {}", e))?;
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("curl wait failed: {}", e))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("curl exited {}", out.status.code().unwrap_or(-1))
        } else {
            stderr
        });
    }
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let (body, status_s) = match text.rsplit_once('\n') {
        Some((b, s)) => (b.to_string(), s.trim().to_string()),
        None => (text.clone(), "200".to_string()),
    };
    let status = status_s.parse::<u16>().unwrap_or(200);
    Ok(HttpResponse { status, body })
}

pub struct CurlHttpTransport;

impl HttpTransport for CurlHttpTransport {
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

/// Production `DbClient` backed by `richer_supabase::PostgrestClient`.
pub struct SupabaseDbClient {
    client: PostgrestClient,
}

impl SupabaseDbClient {
    pub fn from_env(env: &EnvConfig) -> Result<Self, String> {
        let mut map: BTreeMap<String, String> = BTreeMap::new();
        for (k, v) in &env.vars {
            map.insert(k.clone(), v.clone());
        }
        let cfg = SupabaseConfig::from_map(&map)
            .map_err(|e| format!("{}", e.message()))?;
        Ok(Self {
            client: PostgrestClient::new(cfg, Box::new(CurlHttpTransport)),
        })
    }
    pub fn with_transport(cfg: SupabaseConfig, transport: Box<dyn HttpTransport>) -> Self {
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

/// Minimal JSON-RPC client over curl (`eth_blockNumber` / `eth_getLogs` /
/// `eth_getBlockByNumber`) for the backfill CLI binary.
pub struct CurlRpc {
    url: String,
    id: u64,
}

impl CurlRpc {
    pub fn new(url: &str) -> Self {
        Self {
            url: url.to_string(),
            id: 0,
        }
    }
    fn rpc_call(&mut self, method: &str, params: serde_json::Value) -> Result<serde_json::Value, String> {
        self.id += 1;
        let body = serde_json::json!({
            "jsonrpc": "2.0",
            "id": self.id,
            "method": method,
            "params": params,
        });
        let req = HttpRequest {
            method: "POST".to_string(),
            url: self.url.clone(),
            headers: vec![(
                "Content-Type".to_string(),
                "application/json".to_string(),
            )],
            body: Some(body.to_string()),
            timeout_ms: 72_000,
        };
        let resp = curl_http(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(format!("RPC HTTP {}", resp.status));
        }
        let v: serde_json::Value =
            serde_json::from_str(&resp.body).map_err(|e| format!("RPC JSON invalid: {}", e))?;
        if let Some(err) = v.get("error") {
            if truthy(Some(err)) {
                let msg = err
                    .get("message")
                    .and_then(|m| m.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| err.to_string());
                return Err(msg);
            }
        }
        Ok(v.get("result").cloned().unwrap_or(serde_json::Value::Null))
    }
}

fn unused_rpc<T>(_: &str) -> Result<T, String> {
    Err("unused in backfill CLI RPC adapter".to_string())
}

impl ChainRpc for CurlRpc {
    fn helper_get_token_info(&mut self, _: &str, _: Option<u64>) -> Result<HelperTokenInfo, String> {
        unused_rpc("helper_get_token_info")
    }
    fn tm2_token_infos(&mut self, _: &str) -> Result<Tm2TokenInfo, String> {
        unused_rpc("tm2_token_infos")
    }
    fn factory_get_pair(&mut self, _: &str, _: &str) -> Result<Option<String>, String> {
        unused_rpc("factory_get_pair")
    }
    fn pair_reserves(&mut self, _: &str) -> Result<(String, String), String> {
        unused_rpc("pair_reserves")
    }
    fn pair_token0(&mut self, _: &str) -> Result<String, String> {
        unused_rpc("pair_token0")
    }
    fn v3_factory_get_pool(&mut self, _: &str, _: &str, _: u32) -> Result<Option<String>, String> {
        unused_rpc("v3_factory_get_pool")
    }
    fn v3_liquidity(&mut self, _: &str) -> Result<String, String> {
        unused_rpc("v3_liquidity")
    }
    fn v3_slot0_token0(&mut self, _: &str) -> Result<V3Slot0, String> {
        unused_rpc("v3_slot0_token0")
    }
    fn erc20_decimals(&mut self, _: &str) -> Result<f64, String> {
        unused_rpc("erc20_decimals")
    }
    fn router_get_amounts_out(&mut self, _: &str, _: &[String]) -> Result<Vec<String>, String> {
        unused_rpc("router_get_amounts_out")
    }
    fn get_block_number(&mut self) -> Result<u64, String> {
        let res = self.rpc_call("eth_blockNumber", serde_json::json!([]))?;
        let n = parse_int_hex(Some(&res));
        if !n.is_finite() || n < 0.0 {
            return Err("invalid blockNumber".to_string());
        }
        Ok(n as u64)
    }
    fn get_logs(
        &mut self,
        addresses: &[String],
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        let addr_v = if addresses.len() == 1 {
            serde_json::Value::String(addresses[0].clone())
        } else {
            serde_json::Value::Array(
                addresses
                    .iter()
                    .map(|a| serde_json::Value::String(a.clone()))
                    .collect(),
            )
        };
        let filter = serde_json::json!({
            "address": addr_v,
            "fromBlock": format!("0x{:x}", from_block),
            "toBlock": format!("0x{:x}", to_block),
            "topics": [topic0],
        });
        let res = self.rpc_call("eth_getLogs", serde_json::json!([filter]))?;
        match res {
            serde_json::Value::Array(a) => Ok(a.iter().map(RawLog::from_value).collect()),
            serde_json::Value::Null => Ok(Vec::new()),
            other => Err(format!("无效 getLogs 结果: {}", other)),
        }
    }
    fn get_logs_single(
        &mut self,
        address: &str,
        from_block: u64,
        to_block: u64,
        topic0: &str,
    ) -> Result<Vec<RawLog>, String> {
        self.get_logs(&[address.to_string()], from_block, to_block, topic0)
    }
    fn get_block_timestamp_sec(&mut self, block: u64) -> Result<Option<f64>, String> {
        let tag = js_number_to_hex(block as f64);
        let tag_s = format!("0x{}", tag);
        let res = self.rpc_call(
            "eth_getBlockByNumber",
            serde_json::json!([tag_s, false]),
        )?;
        if res.is_null() {
            return Ok(None);
        }
        let ts = res
            .get("timestamp")
            .ok_or_else(|| "block timestamp missing".to_string())?;
        Ok(Some(js_number_of(Some(ts))))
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
            // RealClock tracks wall time via Instant, so sleeping advances it.
            std::thread::sleep(Duration::from_secs_f64(ms / 1000.0));
        }
    }
}

pub fn default_rpc_url(env: &EnvConfig) -> String {
    crate::config::resolve_ankr_http_from_env(env)
        .unwrap_or_else(|| BSC_DATASEED_RPC_URL.to_string())
}

pub fn load_dotenv_file(path: &std::path::Path, env: &mut EnvConfig) {
    if let Ok(txt) = std::fs::read_to_string(path) {
        for line in txt.lines() {
            let t = line.trim();
            if t.is_empty() || t.starts_with('#') {
                continue;
            }
            if let Some((k, v)) = t.split_once('=') {
                let key = k.trim();
                let val = v.trim().trim_matches('"').trim_matches('\'');
                env.vars.insert(key.to_string(), val.to_string());
            }
        }
    }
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

// Keep js_string_of import referenced for future log decoding helpers.
fn _unused_string_helper(v: &serde_json::Value) -> String {
    js_string_of(Some(v))
}
