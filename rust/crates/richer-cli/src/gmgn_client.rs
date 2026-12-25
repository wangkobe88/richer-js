//! GMGN Normal-Auth `GET /v1/user/wallet_stats` client (M3-T7, OQ-2 CLOSED).
//!
//! Mirrors the minimal surface of `src/core/gmgn-api/{base-api,portfolio-api}.js`
//! used by `scripts/build-gmgn-wallet-profiles.cjs` and
//! `scripts/gmgn-token-forensics.cjs`:
//! - URL: `<base>/v1/user/wallet_stats?chain=..&wallet_address=..&period=..&timestamp=..&client_id=..`
//!   (`timestamp = floor(Date.now()/1000)`, `client_id = uuid` generated once per call)
//! - Header: `X-APIKEY: <apiKey>` (Normal Auth only)
//! - Response: `{code:0|'0', data}` success; any other `code` → `GMGNAPIError`
//! - Rate-limit auto-retry (Normal Auth): only when `apiError ∈
//!   {RATE_LIMIT_EXCEEDED, RATE_LIMIT_BANNED}` and `x-ratelimit-reset` yields
//!   `wait = max(resetAtUnix*1000 - now, 0) + 1000 ≤ 5000` → sleep once and retry
//!   with the **same** URL/auth query (`maxAttempts = 2`); every other error is
//!   returned immediately.
//!
//! Zero real network in unit tests: the HTTP transport, clock, sleeper and UUID
//! generator are all injected. The production CLI binary uses
//! [`CurlGmgnTransport`] (safe `curl -K` 0600 config, secrets never in argv,
//! no redirect following); [`UnavailableGmgnTransport`] remains for
//! tests/hosts that inject an explicit no-network transport.

use std::process::{Command, Stdio};
use std::rc::Rc;

use richer_analysis::jsutil::prop;
use richer_core::jsnum;
use richer_core::Clock;
use richer_engine::r#abstract::live::adapters::prod::{
    curl_failure_message, parse_curl_stdout, write_curl_config_file, CurlConfigFile, HttpRequest,
};
use richer_strategy::JsVal;

use crate::tools_json::parse_ordered;

pub const DEFAULT_BASE_URL: &str = "https://openapi.gmgn.ai";
pub const WALLET_STATS_PATH: &str = "/v1/user/wallet_stats";
pub const APIKEY_HEADER: &str = "X-APIKEY";
pub const GMGN_API_BASE_URL_ENV: &str = "GMGN_API_BASE_URL";
pub const MISSING_API_KEY_MESSAGE: &str = "GMGN_API_KEY 缺失（config/.env）";
pub const DEFAULT_HTTP_TIMEOUT_MS: u64 = 72_000;
pub const RATE_LIMIT_RETRY_BUFFER_MS: f64 = 1000.0;
pub const DEFAULT_RATE_LIMIT_AUTO_RETRY_MAX_WAIT_MS: f64 = 5000.0;
pub const MAX_ATTEMPTS_NORMAL_AUTH: usize = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GmgnHttpRequest {
    pub method: String,
    pub path: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GmgnHttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: String,
}

/// Injected HTTP transport. Production adapters implement this on top of the
/// approved HTTP boundary; tests inject a deterministic fake.
pub trait GmgnHttpTransport {
    fn request(&mut self, req: &GmgnHttpRequest) -> Result<GmgnHttpResponse, String>;
}

/// Fail-loud placeholder transport retained for tests / explicit no-network
/// host injection (the production binary constructs [`CurlGmgnTransport`]).
pub struct UnavailableGmgnTransport;
impl GmgnHttpTransport for UnavailableGmgnTransport {
    fn request(&mut self, _req: &GmgnHttpRequest) -> Result<GmgnHttpResponse, String> {
        Err("gmgn_client: 真实 GMGN HTTP 传输未接线（需宿主注入 GmgnHttpTransport）".to_string())
    }
}

/// Resolve the GMGN API base URL (`GMGN_API_BASE_URL` process env override —
/// Rust CLI seam used by loopback E2E; default [`DEFAULT_BASE_URL`]). Mirrors
/// the JS constructor default `baseURL = 'https://openapi.gmgn.ai'`; trailing
/// slash stripping is done by [`GmgnClient::new`].
pub fn gmgn_base_url_for(env_value: Option<&str>) -> String {
    match env_value.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => v.to_string(),
        None => DEFAULT_BASE_URL.to_string(),
    }
}

/// Resolve [`GMGN_API_BASE_URL_ENV`] from the process environment.
pub fn resolve_gmgn_base_url() -> String {
    let v = std::env::var(GMGN_API_BASE_URL_ENV).ok();
    gmgn_base_url_for(v.as_deref())
}

/// Validate a GMGN request and map it to the shared `HttpRequest` shape used by
/// the safe-curl boundary. Normal Auth GET only; the `X-APIKEY` header must be
/// present and non-empty (fail-loud before any config file / HTTP spawn).
pub fn gmgn_http_request(req: &GmgnHttpRequest) -> Result<HttpRequest, String> {
    if !req.method.eq_ignore_ascii_case("GET") {
        return Err("gmgn_client: 仅支持 Normal-Auth GET 请求".to_string());
    }
    let key_ok = req
        .headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case(APIKEY_HEADER) && !v.is_empty());
    if !key_ok {
        return Err(MISSING_API_KEY_MESSAGE.to_string());
    }
    Ok(HttpRequest {
        method: "GET".to_string(),
        url: req.url.clone(),
        headers: req.headers.clone(),
        body: None,
        timeout_ms: req.timeout_ms,
    })
}

/// Build the `curl` argv for a GMGN GET. Secret-bearing URL/headers live only
/// in the `0600` `-K` config file; argv carries no URL/header/key.
///
/// Sync note with `richer_supabase::curl_transport::build_curl_args`: same
/// flags (`-sS --noproxy * -m <secs> -K <path> -i -X <method>`), **deliberately
/// without `-L`**: `curl -L` forwards custom headers (including `X-APIKEY`)
/// across redirects even to another host, so GMGN redirects fail closed instead
/// of leaking the API key to a `Location` host.
pub fn build_gmgn_curl_args(timeout_ms: u64, config_path: &str) -> Vec<String> {
    let effective = if timeout_ms == 0 {
        DEFAULT_HTTP_TIMEOUT_MS
    } else {
        timeout_ms
    };
    let secs = (effective.saturating_add(999) / 1000).max(1);
    vec![
        "-sS".to_string(),
        "--noproxy".to_string(),
        "*".to_string(),
        "-m".to_string(),
        secs.to_string(),
        "-K".to_string(),
        config_path.to_string(),
        "-i".to_string(),
        "-X".to_string(),
        "GET".to_string(),
    ]
}

/// Build the `0600` `curl -K` config for a GMGN request (exact same writer as
/// the rest of the workspace safe-curl boundary: `create_new`, mode `0600`,
/// RAII [`CurlConfigFile`] Drop cleanup).
pub fn gmgn_curl_config_file(req: &GmgnHttpRequest) -> Result<CurlConfigFile, String> {
    let http_req = gmgn_http_request(req)?;
    write_curl_config_file(&http_req)
}

/// Production GMGN HTTP transport over the system `curl` binary (safe `-K`
/// mode, mirrors the workspace `richer_supabase::curl_transport` boundary).
///
/// - URL + `X-APIKEY` live only in a `0600` temp `-K` config removed by RAII.
/// - `--noproxy '*'`; timeout passed as `-m ceil(timeout_ms/1000)`.
/// - Redirects are not followed (`-L` omitted) so `X-APIKEY` cannot leak to a
///   redirect target.
/// - Failures map to fixed `curl_failure_message` diagnostics using only the
///   exit code (raw stderr can echo URL/path secrets and is never returned).
pub struct CurlGmgnTransport {
    curl_bin: String,
}

impl CurlGmgnTransport {
    pub fn new() -> Self {
        Self {
            curl_bin: "curl".to_string(),
        }
    }

    /// Test seam: run a recording/fake `curl` binary instead of the system one.
    pub fn with_curl_bin(bin: impl Into<String>) -> Self {
        Self {
            curl_bin: bin.into(),
        }
    }
}

impl Default for CurlGmgnTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl GmgnHttpTransport for CurlGmgnTransport {
    fn request(&mut self, req: &GmgnHttpRequest) -> Result<GmgnHttpResponse, String> {
        let http_req = gmgn_http_request(req)?;
        let config = write_curl_config_file(&http_req)?;
        let config_path = config.path.to_string_lossy().to_string();
        let effective_timeout = if http_req.timeout_ms == 0 {
            DEFAULT_HTTP_TIMEOUT_MS
        } else {
            http_req.timeout_ms
        };
        let args = build_gmgn_curl_args(effective_timeout, &config_path);
        let mut cmd = Command::new(&self.curl_bin);
        cmd.args(&args);
        cmd.stdin(Stdio::null());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::piped());
        let child = cmd.spawn().map_err(|e| format!("curl spawn failed: {e}"))?;
        let out = child
            .wait_with_output()
            .map_err(|e| format!("curl wait failed: {e}"))?;
        drop(config);
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr);
            return Err(curl_failure_message(
                out.status.code(),
                effective_timeout,
                &stderr,
            ));
        }
        let (status, headers, body) = parse_curl_stdout(out.stdout)?;
        Ok(GmgnHttpResponse {
            status,
            headers,
            body: String::from_utf8_lossy(&body).to_string(),
        })
    }
}

pub trait Sleeper {
    fn sleep_ms(&mut self, ms: f64);
}

pub struct RealSleeper;
impl Sleeper for RealSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        if ms.is_finite() && ms > 0.0 {
            std::thread::sleep(std::time::Duration::from_millis(ms as u64));
        }
    }
}

pub trait UuidSource {
    fn new_uuid(&mut self) -> String;
}

/// Deterministic UUID source for tests.
pub struct FixedUuid {
    value: String,
}

impl FixedUuid {
    pub fn new(value: impl Into<String>) -> Self {
        Self { value: value.into() }
    }
}

impl UuidSource for FixedUuid {
    fn new_uuid(&mut self) -> String {
        self.value.clone()
    }
}

/// Minimal RFC-4122-shaped UUID generator (random-looking, no external crates).
pub struct SystemUuid {
    counter: u64,
}

impl Default for SystemUuid {
    fn default() -> Self {
        Self::new()
    }
}

impl SystemUuid {
    pub fn new() -> Self {
        Self { counter: 0 }
    }
}

fn splitmix64(state: &mut u64) -> u64 {
    *state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = *state;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

impl UuidSource for SystemUuid {
    fn new_uuid(&mut self) -> String {
        self.counter = self.counter.wrapping_add(1);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let mut state = nanos
            ^ ((std::process::id() as u64).rotate_left(17))
            ^ self.counter.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let a = splitmix64(&mut state);
        let b = splitmix64(&mut state);
        let variant = ((b >> 48) & 0x3fff) as u16 | 0x8000;
        format!(
            "{:08x}-{:04x}-4{:03x}-{:04x}-{:012x}",
            (a >> 32) as u32,
            ((a >> 16) & 0xffff) as u16,
            (a & 0x0fff) as u16,
            variant,
            b & 0xffff_ffff_ffff
        )
    }
}

/// `GMGNAPIError` fields (mirrors `src/core/gmgn-api/base-api.js`).
#[derive(Debug, Clone, PartialEq)]
pub struct GMGNAPIError {
    pub message: String,
    pub method: String,
    pub path: String,
    pub status: Option<f64>,
    pub api_code: JsVal,
    pub api_error: JsVal,
    pub api_message: JsVal,
    pub reset_at_unix: Option<f64>,
}

impl GMGNAPIError {
    /// `error.apiError === '<expected>'` string view.
    pub fn api_error_str(&self) -> Option<&str> {
        match &self.api_error {
            JsVal::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn is_rate_limit(&self) -> bool {
        matches!(
            self.api_error_str(),
            Some("RATE_LIMIT_EXCEEDED") | Some("RATE_LIMIT_BANNED")
        )
    }
}

/// Errors surfaced by [`GmgnClient`]. `Transport` models a raw axios error (no
/// `apiError`); `TypeError` models a JS-level throw inside `_parseResponse`.
#[derive(Debug, Clone, PartialEq)]
pub enum GmgnError {
    Api(GMGNAPIError),
    Transport(String),
    TypeError(String),
}

impl GmgnError {
    pub fn message(&self) -> String {
        match self {
            GmgnError::Api(e) => e.message.clone(),
            GmgnError::Transport(m) => m.clone(),
            GmgnError::TypeError(m) => m.clone(),
        }
    }

    /// Name used when JS `e?.message || e` falls back to `String(e)`.
    pub fn name(&self) -> &'static str {
        match self {
            GmgnError::Api(_) => "GMGNAPIError",
            GmgnError::Transport(_) | GmgnError::TypeError(_) => "Error",
        }
    }

    pub fn api_error(&self) -> Option<&str> {
        match self {
            GmgnError::Api(e) => e.api_error_str(),
            _ => None,
        }
    }

    pub fn is_rate_limit(&self) -> bool {
        match self {
            GmgnError::Api(e) => e.is_rate_limit(),
            _ => false,
        }
    }
}

impl std::fmt::Display for GmgnError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message())
    }
}

/// `URLSearchParams` component encoding (`application/x-www-form-urlencoded`).
pub fn form_encode(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'*' | b'-' | b'.' | b'_' => {
                out.push(b as char);
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn parse_rate_limit_reset(raw: Option<&str>) -> Option<f64> {
    let raw = raw?;
    if raw.trim().is_empty() {
        return None;
    }
    let parsed = jsnum::parse_int(raw, Some(10.0));
    if parsed.is_finite() && parsed > 0.0 {
        Some(parsed)
    } else {
        None
    }
}

fn build_error_message(
    method: &str,
    path: &str,
    status: u16,
    json: &JsVal,
    reset_at_unix: Option<f64>,
    now_ms: f64,
) -> String {
    let mut parts = vec![format!("{} {} failed: HTTP {}", method, path, status)];
    let code = prop(json, "code");
    if !code.is_nullish() {
        parts.push(format!("code={}", code.js_to_string()));
    }
    let err = prop(json, "error");
    if err.js_truthy() {
        parts.push(format!("error={}", err.js_to_string()));
    }
    let msg = prop(json, "message");
    if msg.js_truthy() {
        parts.push(format!("message={}", msg.js_to_string()));
    }
    let mut message = parts.join(" ");
    if status == 429 {
        if let Some(reset) = reset_at_unix {
            let diff = reset * 1000.0 - now_ms;
            let secs = jsnum::ceil(diff / 1000.0);
            let rem = jsnum::max(&[
                jsnum::JsValue::Number(secs),
                jsnum::JsValue::Number(0.0),
            ])
            .unwrap_or(secs);
            message.push_str(&format!(
                ". Rate limit resets in ~{}s. Repeated requests can extend the ban.",
                jsnum::number_to_string(rem)
            ));
        }
    }
    message
}

fn non_json_error(method: &str, path: &str, status: u16) -> GmgnError {
    GmgnError::Api(GMGNAPIError {
        message: format!("{} {} failed: HTTP {} (non-JSON response)", method, path, status),
        method: method.to_string(),
        path: path.to_string(),
        status: Some(status as f64),
        api_code: JsVal::Null,
        api_error: JsVal::Null,
        api_message: JsVal::Null,
        reset_at_unix: None,
    })
}

fn normalize_error_field(v: JsVal) -> JsVal {
    if matches!(v, JsVal::Undefined) {
        JsVal::Null
    } else {
        v
    }
}

fn is_secret_word_char(c: char) -> bool {
    c.is_ascii_alphanumeric() || c == '_'
}

/// Redact the API key from error text before surfacing it in CLI output.
/// Long secrets (the realistic shape) are replaced everywhere; very short test
/// keys only match as standalone tokens so ordinary words (e.g. `bad key` with
/// key `k`) are unaffected — preserves JS error-message parity.
pub fn redact_secret_text(text: &str, secret: &str) -> String {
    if secret.is_empty() || !text.contains(secret) {
        return text.to_string();
    }
    if secret.chars().count() >= 4 {
        return text.replace(secret, "[REDACTED]");
    }
    let chars: Vec<char> = text.chars().collect();
    let sec: Vec<char> = secret.chars().collect();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    while i < chars.len() {
        if i + sec.len() <= chars.len() && chars[i..i + sec.len()] == sec[..] {
            let before_ok = i == 0 || !is_secret_word_char(chars[i - 1]);
            let after_idx = i + sec.len();
            let after_ok = after_idx >= chars.len() || !is_secret_word_char(chars[after_idx]);
            if before_ok && after_ok {
                out.push_str("[REDACTED]");
                i = after_idx;
                continue;
            }
        }
        out.push(chars[i]);
        i += 1;
    }
    out
}

fn redact_jsval(v: JsVal, secret: &str) -> JsVal {
    match v {
        JsVal::String(s) => JsVal::String(redact_secret_text(&s, secret)),
        other => other,
    }
}

fn redact_error(err: GmgnError, secret: &str) -> GmgnError {
    if secret.is_empty() {
        return err;
    }
    match err {
        GmgnError::Api(e) => GmgnError::Api(GMGNAPIError {
            message: redact_secret_text(&e.message, secret),
            method: e.method,
            path: e.path,
            status: e.status,
            api_code: redact_jsval(e.api_code, secret),
            api_error: redact_jsval(e.api_error, secret),
            api_message: redact_jsval(e.api_message, secret),
            reset_at_unix: e.reset_at_unix,
        }),
        GmgnError::Transport(m) => GmgnError::Transport(redact_secret_text(&m, secret)),
        GmgnError::TypeError(m) => GmgnError::TypeError(redact_secret_text(&m, secret)),
    }
}

fn parse_response(
    method: &str,
    path: &str,
    resp: &GmgnHttpResponse,
    now_ms: f64,
) -> Result<JsVal, GmgnError> {
    let json = match parse_ordered(&resp.body) {
        Ok(v) => v,
        Err(_) => return Err(non_json_error(method, path, resp.status)),
    };
    if matches!(json, JsVal::Null) {
        return Err(GmgnError::TypeError(
            "Cannot read properties of null (reading 'code')".to_string(),
        ));
    }
    let code = prop(&json, "code");
    let is_success = matches!(&code, JsVal::Number(n) if *n == 0.0)
        || matches!(&code, JsVal::String(s) if s == "0");
    if is_success {
        return Ok(prop(&json, "data"));
    }
    let reset_at_unix = parse_rate_limit_reset(header_value(&resp.headers, "x-ratelimit-reset"));
    let message = build_error_message(method, path, resp.status, &json, reset_at_unix, now_ms);
    Err(GmgnError::Api(GMGNAPIError {
        message,
        method: method.to_string(),
        path: path.to_string(),
        status: Some(resp.status as f64),
        api_code: normalize_error_field(prop(&json, "code")),
        api_error: normalize_error_field(prop(&json, "error")),
        api_message: normalize_error_field(prop(&json, "message")),
        reset_at_unix,
    }))
}

/// `_getRateLimitRetryDelayMs(error, attempt, maxAttempts, true)`.
pub fn rate_limit_retry_delay_ms(
    err: &GMGNAPIError,
    attempt: usize,
    max_attempts: usize,
    now_ms: f64,
) -> Option<f64> {
    if attempt >= max_attempts {
        return None;
    }
    if !err.is_rate_limit() {
        return None;
    }
    let reset = err.reset_at_unix?;
    let base = jsnum::max(&[
        jsnum::JsValue::Number(reset * 1000.0 - now_ms),
        jsnum::JsValue::Number(0.0),
    ])
    .unwrap_or(f64::NAN);
    let wait = base + RATE_LIMIT_RETRY_BUFFER_MS;
    if wait <= DEFAULT_RATE_LIMIT_AUTO_RETRY_MAX_WAIT_MS {
        Some(wait)
    } else {
        None
    }
}

/// Production-side provider trait consumed by the GMGN CLI tools.
pub trait WalletStatsProvider {
    fn get_wallet_stats(&mut self, chain: &str, wallet: &str, period: &str)
        -> Result<JsVal, GmgnError>;
}

/// Fail-loud placeholder provider for the binary.
pub struct UnavailableWalletStats;
impl WalletStatsProvider for UnavailableWalletStats {
    fn get_wallet_stats(
        &mut self,
        _chain: &str,
        _wallet: &str,
        _period: &str,
    ) -> Result<JsVal, GmgnError> {
        Err(GmgnError::Transport(
            "gmgn_client: 真实 GMGN HTTP 传输未接线（需宿主注入 GmgnHttpTransport）".to_string(),
        ))
    }
}

/// Recorded API invocation (fixture/oracle shape).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WalletStatsCall {
    pub chain: String,
    pub wallet: String,
    pub period: String,
}

/// Minimal Normal-Auth GMGN wallet_stats client with injected clock/sleeper/
/// uuid/HTTP transport.
pub struct GmgnClient {
    pub base_url: String,
    pub api_key: String,
    pub timeout_ms: u64,
    pub transport: Box<dyn GmgnHttpTransport>,
    pub clock: Rc<dyn Clock>,
    pub sleeper: Box<dyn Sleeper>,
    pub uuid: Box<dyn UuidSource>,
}

impl GmgnClient {
    pub fn new(
        base_url: impl Into<String>,
        api_key: impl Into<String>,
        timeout_ms: u64,
        transport: Box<dyn GmgnHttpTransport>,
        clock: Rc<dyn Clock>,
        sleeper: Box<dyn Sleeper>,
        uuid: Box<dyn UuidSource>,
    ) -> Self {
        let base = base_url.into();
        let base_url = match base.strip_suffix('/') {
            Some(s) => s.to_string(),
            None => base,
        };
        Self {
            base_url,
            api_key: api_key.into(),
            timeout_ms,
            transport,
            clock,
            sleeper,
            uuid,
        }
    }

    pub fn wallet_stats_url(
        &self,
        chain: &str,
        wallet: &str,
        period: &str,
        timestamp_sec: f64,
        client_id: &str,
    ) -> String {
        format!(
            "{}{}?chain={}&wallet_address={}&period={}&timestamp={}&client_id={}",
            self.base_url,
            WALLET_STATS_PATH,
            form_encode(chain),
            form_encode(wallet),
            form_encode(period),
            form_encode(&jsnum::number_to_string(timestamp_sec)),
            form_encode(client_id),
        )
    }

    /// `GMGNPortfolioAPI.getWalletStats(chain, walletAddress, period)`.
    pub fn get_wallet_stats(
        &mut self,
        chain: &str,
        wallet: &str,
        period: &str,
    ) -> Result<JsVal, GmgnError> {
        // `_buildAuthQuery()` runs once per call; retries reuse the same URL.
        let timestamp_sec = jsnum::floor(self.clock.now_ms() / 1000.0);
        let client_id = self.uuid.new_uuid();
        let url = self.wallet_stats_url(chain, wallet, period, timestamp_sec, &client_id);
        let req = GmgnHttpRequest {
            method: "GET".to_string(),
            path: WALLET_STATS_PATH.to_string(),
            url,
            headers: vec![(APIKEY_HEADER.to_string(), self.api_key.clone())],
            timeout_ms: self.timeout_ms,
        };
        let max_attempts = MAX_ATTEMPTS_NORMAL_AUTH;
        for attempt in 1..=max_attempts {
            let resp = match self.transport.request(&req) {
                Ok(r) => r,
                Err(msg) => {
                    return Err(redact_error(
                        GmgnError::Transport(msg),
                        &self.api_key,
                    ))
                }
            };
            match parse_response("GET", WALLET_STATS_PATH, &resp, self.clock.now_ms()) {
                Ok(data) => return Ok(data),
                Err(GmgnError::Api(err)) => {
                    if let Some(wait) =
                        rate_limit_retry_delay_ms(&err, attempt, max_attempts, self.clock.now_ms())
                    {
                        self.sleeper.sleep_ms(wait);
                        continue;
                    }
                    return Err(redact_error(GmgnError::Api(err), &self.api_key));
                }
                Err(other) => return Err(redact_error(other, &self.api_key)),
            }
        }
        Err(GmgnError::Transport("Unexpected retry loop exit".to_string()))
    }
}

impl WalletStatsProvider for GmgnClient {
    fn get_wallet_stats(
        &mut self,
        chain: &str,
        wallet: &str,
        period: &str,
    ) -> Result<JsVal, GmgnError> {
        GmgnClient::get_wallet_stats(self, chain, wallet, period)
    }
}

/// Shared `arg(name, def)` parser matching the two GMGN scripts:
/// returns `Some(true)` when the flag has no value (or next token starts with
/// `--`), `Some(string)` when it has a value, and `None` when the flag is absent.
pub fn js_arg_raw(args: &[String], name: &str) -> Option<JsVal> {
    let flag = format!("--{}", name);
    let i = args.iter().position(|a| a == &flag)?;
    match args.get(i + 1) {
        Some(v) if !v.is_empty() && !v.starts_with("--") => Some(JsVal::String(v.clone())),
        _ => Some(JsVal::Bool(true)),
    }
}

/// `String(arg(name, def))` preset (def string) / raw flag value.
pub fn js_arg_string(args: &[String], name: &str, default: &str) -> String {
    match js_arg_raw(args, name) {
        Some(v) => v.js_to_string(),
        None => default.to_string(),
    }
}
