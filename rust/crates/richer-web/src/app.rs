//! Web application state, injection traits and the pure request pipeline:
//! CORS → json/urlencoded → cookie parse → optional token auth → `/static` →
//! request log → routes → 404 → error middleware (spec §3.1).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use crate::auth::{self, AuthDecision};
use crate::body::{self, DEFAULT_BODY_LIMIT_BYTES};
use crate::config::WebEnv;
use crate::cors;
use crate::crypto::{CryptoService, WebCrypto};
use crate::db::WebDb;
use crate::ids::{CounterIds, IdGenerator};
use crate::error::{error_json_bytes, not_found_response};
use crate::fs::{WebFs, WebRoots};
use crate::http::{Request, Response};
use crate::logger::Log;
use crate::pages;
use crate::send_range::{
    etag_for, if_match_failure, if_unmodified_since_failure, is_bytes_range, is_fresh,
    is_range_fresh, parse_ranges, RangeParse,
};
use crate::static_files::{self, StaticOutcome};
use crate::time_fmt::{http_date_from_ms, iso_now, TimeError, WebClock};
use crate::services::ave_client::{AveHttp, UnavailableAveHttp};
use crate::services::wallet_analysis::{ManualSpawner, NoopSleeper, Sleeper, TaskSpawner};
use crate::w1::{self, CoreRoute};
use crate::w4::sync::CaseCollectionRuntime;
use crate::w6::rosters::SharedRosterCache;
use crate::w7::api_status::{ApiStatusCache, HttpFetch, NoNetworkHttp};
use crate::w7::hourly_stats::HourlyStatsCache;

/// Injected dependencies for the W1 server core (`WebAppState` in spec §2.2).
#[derive(Clone)]
pub struct WebAppState {
    pub clock: Arc<dyn WebClock>,
    pub env: WebEnv,
    pub db: Arc<dyn WebDb>,
    pub fs: Arc<dyn WebFs>,
    pub logger: Arc<dyn Log>,
    pub roots: WebRoots,
    pub body_limit_bytes: usize,
    pub default_config: Value,
    pub crypto: Arc<dyn CryptoService>,
    pub ids: Arc<dyn IdGenerator>,
    /// Shared CaseCollectionService runtime: one-shot restart sweep state +
    /// in-process serial sync queue (`_bootAt` captured at construction).
    pub case_collections: Arc<CaseCollectionRuntime>,
    /// Process-wide W6 roster caches (famous mtime / smartmoney mtime /
    /// arb-bot 10min TTL).
    pub roster_cache: SharedRosterCache,
    /// Injectible HTTP fetch used by `/api/api-status` probes (default
    /// zero-network stub; the binary wires [`CurlHttpFetch`]).
    pub http_client: Arc<dyn HttpFetch>,
    /// Per-experiment 60s hourly-stats cache (JS module-level service cache).
    pub hourly_stats_cache: HourlyStatsCache,
    /// Process-wide 60s `/api/api-status` cache.
    pub api_status_cache: ApiStatusCache,
    /// W8: injectable AVE HTTP surface (fake in fixtures/tests; production
    /// binary wires the curl adapter).
    pub ave_http: Arc<dyn AveHttp>,
    /// W8: injectable rate-limit delay primitive (no-op default for tests).
    pub sleeper: Arc<dyn Sleeper>,
    /// W8: background task executor for wallet-profile generation (manual
    /// queue default so fixtures stay deterministic; binary wires threads).
    pub task_spawner: Arc<dyn TaskSpawner>,
    /// W8: in-memory `activeTasks` map shared by `WalletAnalysisDataService`.
    pub wallet_tasks: Arc<Mutex<HashMap<String, Value>>>,
}

impl WebAppState {
    pub fn new(
        clock: Arc<dyn WebClock>,
        env: WebEnv,
        db: Arc<dyn WebDb>,
        fs: Arc<dyn WebFs>,
        logger: Arc<dyn Log>,
        roots: WebRoots,
    ) -> Self {
        let case_collections = Arc::new(CaseCollectionRuntime::new(
            clock.clone(),
            db.clone(),
            logger.clone(),
        ));
        Self {
            clock,
            env,
            db,
            fs,
            logger,
            roots,
            body_limit_bytes: DEFAULT_BODY_LIMIT_BYTES,
            default_config: Value::Null,
            crypto: Arc::new(WebCrypto::new(None, None)),
            ids: Arc::new(CounterIds::new()),
            case_collections,
            roster_cache: Arc::new(crate::w6::rosters::RosterCache::new()),
            http_client: Arc::new(NoNetworkHttp),
            hourly_stats_cache: HourlyStatsCache::new(),
            api_status_cache: ApiStatusCache::new(),
            ave_http: Arc::new(UnavailableAveHttp),
            sleeper: Arc::new(NoopSleeper),
            task_spawner: Arc::new(ManualSpawner::new()),
            wallet_tasks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    pub fn with_ave_http(mut self, ave_http: Arc<dyn AveHttp>) -> Self {
        self.ave_http = ave_http;
        self
    }

    pub fn with_sleeper(mut self, sleeper: Arc<dyn Sleeper>) -> Self {
        self.sleeper = sleeper;
        self
    }

    pub fn with_task_spawner(mut self, spawner: Arc<dyn TaskSpawner>) -> Self {
        self.task_spawner = spawner;
        self
    }

    pub fn with_body_limit(mut self, limit_bytes: usize) -> Self {
        self.body_limit_bytes = limit_bytes;
        self
    }

    pub fn with_default_config(mut self, config: Value) -> Self {
        self.default_config = config;
        self
    }

    pub fn with_crypto(mut self, crypto: Arc<dyn CryptoService>) -> Self {
        self.crypto = crypto;
        self
    }

    pub fn with_ids(mut self, ids: Arc<dyn IdGenerator>) -> Self {
        self.ids = ids;
        self
    }

    pub fn with_http_client(mut self, http_client: Arc<dyn HttpFetch>) -> Self {
        self.http_client = http_client;
        self
    }

    /// Override the CaseCollectionService `_bootAt` boundary (fixture/test
    /// injection; default is construction-time `iso_now(clock)`).
    pub fn with_case_boot_at(mut self, boot_at: String) -> Self {
        self.case_collections = Arc::new(CaseCollectionRuntime::new_with_boot_at(
            boot_at,
            self.clock.clone(),
            self.db.clone(),
            self.logger.clone(),
        ));
        self
    }

    pub fn repo_root(&self) -> &PathBuf {
        &self.roots.repo_root
    }
}

pub struct WebApp {
    state: WebAppState,
    allowed_origins: Vec<String>,
    api_token: Option<String>,
}

impl WebApp {
    pub fn new(state: WebAppState) -> Self {
        let allowed_origins = state.env.allowed_origins();
        let api_token = state.env.api_token().map(str::to_string);
        Self {
            state,
            allowed_origins,
            api_token,
        }
    }

    pub fn state(&self) -> &WebAppState {
        &self.state
    }

    pub fn body_limit_bytes(&self) -> usize {
        self.state.body_limit_bytes
    }

    pub fn allowed_origins(&self) -> &[String] {
        &self.allowed_origins
    }

    pub fn api_token(&self) -> Option<&str> {
        self.api_token.as_deref()
    }

    /// Pure request handling pipeline (no sockets; used by fixture parity tests
    /// and by the std TCP adapter).
    pub fn handle(&self, mut req: Request) -> Response {
        // 1. CORS preflight short-circuits everything (before body/auth/logger).
        if req.method_is("OPTIONS") {
            return cors::preflight(&req, &self.allowed_origins);
        }

        // 2-4. JSON / urlencoded body parsing (runs before auth, like Express).
        if let Err(err) = body::parse_request_body(&mut req, self.state.body_limit_bytes) {
            let resp = self.error_response(&err.message);
            return self.finish(&req, resp);
        }

        // 5. Optional API_TOKEN auth.
        let mut set_cookie: Option<String> = None;
        if let Some(token) = &self.api_token {
            match auth::check(&req, token, self.state.clock.as_ref()) {
                Ok(AuthDecision::Allow { set_cookie: cookie }) => {
                    set_cookie = cookie;
                }
                Ok(AuthDecision::Deny(resp)) => {
                    return self.finish(&req, resp);
                }
                Err(_) => {
                    let resp = self.error_response(TimeError.message());
                    return self.finish(&req, resp);
                }
            }
        }

        // 6. Static resources (hit bypasses request logging).
        match static_files::handle(&req, &self.state.roots, self.state.fs.as_ref()) {
            StaticOutcome::Handled(mut resp) => {
                self.attach_cookie(&mut resp, &set_cookie);
                return self.finish(&req, resp);
            }
            StaticOutcome::Error(message) => {
                let mut resp = self.error_response(&message);
                self.attach_cookie(&mut resp, &set_cookie);
                return self.finish(&req, resp);
            }
            StaticOutcome::HttpError { message, headers } => {
                let mut resp = self.error_response_with_headers(&message, &headers);
                self.attach_cookie(&mut resp, &set_cookie);
                return self.finish(&req, resp);
            }
            StaticOutcome::NotHandled => {}
        }

        // 7. Request log (`ISO METHOD path`).
        let iso = match iso_now(self.state.clock.as_ref()) {
            Ok(value) => value,
            Err(_) => {
                let resp = self.error_response(TimeError.message());
                return self.finish(&req, resp);
            }
        };
        self.state.logger.info(
            "WebServer",
            &format!("{} {} {}", iso, req.method.to_ascii_uppercase(), req.path()),
        );

        // 8. Routes → 404 fallback.
        let mut resp = self.dispatch(&req);
        if let Some(cookie) = &set_cookie {
            resp.add_header("Set-Cookie", cookie);
        }
        self.finish(&req, resp)
    }

    fn dispatch(&self, req: &Request) -> Response {
        if let Some(core) = w1::match_core(req) {
            return match core {
                CoreRoute::Root => w1::root_response(req),
                CoreRoute::Health => match w1::health_response(self.state.clock.as_ref()) {
                    Ok(resp) => resp,
                    Err(_) => self.error_response(TimeError.message()),
                },
                CoreRoute::ApiIndex => w1::api_index_response(),
                CoreRoute::SupabaseConfig => w1::supabase_config_response(&self.state.env),
            };
        }
        if let Some(resp) = crate::w2::dispatch(&self.state, req) {
            return resp;
        }
        if let Some(resp) = crate::w3::dispatch(&self.state, req) {
            return resp;
        }
        if let Some(resp) = crate::w4::dispatch(&self.state, req) {
            return resp;
        }
        if let Some(resp) = crate::w5::dispatch(&self.state, req) {
            return resp;
        }
        if let Some(resp) = crate::w6::dispatch(&self.state, req) {
            return resp;
        }
        if let Some(resp) = crate::w7::dispatch(&self.state, req) {
            return resp;
        }
        if let Some(resp) = crate::w8::dispatch(&self.state, req) {
            return resp;
        }
        match pages::match_page(req) {
            pages::PageMatch::Matched(page) => {
                return match self.serve_page(req, page) {
                    StaticOutcome::Handled(resp) => resp,
                    StaticOutcome::Error(message) => self.error_response(&message),
                    StaticOutcome::HttpError { message, headers } => {
                        self.error_response_with_headers(&message, &headers)
                    }
                    StaticOutcome::NotHandled => not_found_response(),
                };
            }
            pages::PageMatch::DecodeError(message) => return self.error_response(&message),
            pages::PageMatch::NoMatch => {}
        }
        not_found_response()
    }

    fn serve_page(&self, req: &Request, page: &pages::PageRoute) -> StaticOutcome {
        let path = self.state.roots.template_root.join(page.template);
        match self.state.fs.read(&path) {
            Ok(bytes) => {
                let mtime_ms = self.state.fs.modified_ms(&path);
                page_file_response(req, bytes, mtime_ms)
            }
            Err(crate::fs::FsError::NotFound) => StaticOutcome::Error(format!(
                "ENOENT: no such file or directory, stat '{}'",
                path.display()
            )),
            Err(crate::fs::FsError::Io(message)) => StaticOutcome::Error(message),
        }
    }

    fn error_response(&self, message: &str) -> Response {
        self.error_response_with_headers(message, &[])
    }

    fn error_response_with_headers(
        &self,
        message: &str,
        headers: &[(String, String)],
    ) -> Response {
        self.state
            .logger
            .error("WebServer", &format!("服务器错误: {message}"));
        let mut resp = Response::new(500, error_json_bytes(message));
        for (name, value) in headers {
            resp.set_header(name, value);
        }
        match resp.header("Content-Type").map(str::to_string) {
            None => resp.set_header("Content-Type", "application/json; charset=utf-8"),
            Some(ct) => {
                if !ct.to_ascii_lowercase().contains("charset=") {
                    resp.set_header("Content-Type", &format!("{ct}; charset=utf-8"));
                }
            }
        }
        resp
    }

    fn attach_cookie(&self, resp: &mut Response, cookie: &Option<String>) {
        if let Some(value) = cookie {
            resp.add_header("Set-Cookie", value);
        }
    }

    /// Finalize: Content-Length, CORS headers, HEAD body suppression.
    fn finish(&self, req: &Request, mut resp: Response) -> Response {
        if resp.status == 304 {
            // 304 responses in send/fresh carry no Content-Length.
        } else {
            let length = resp.body.len().to_string();
            resp.set_header("Content-Length", &length);
        }
        if req.method_is("HEAD") && !resp.body.is_empty() {
            resp.body.clear();
        }
        cors::apply_actual(req, &self.allowed_origins, &mut resp);
        resp
    }
}

/// `res.sendFile` page response (`send@1.2.1`): conditional GET / If-Match /
/// If-Unmodified-Since / ETag / Last-Modified / Range / HEAD / Range errors.
fn page_file_response(
    req: &Request,
    data: Vec<u8>,
    mtime_ms: Option<f64>,
) -> StaticOutcome {
    let length = data.len();
    let etag = mtime_ms.map(|m| etag_for(length, m));
    let mut headers: Vec<(String, String)> = Vec::new();
    headers.push((
        "Content-Type".to_string(),
        "text/html; charset=utf-8".to_string(),
    ));
    headers.push((
        "Cache-Control".to_string(),
        "public, max-age=0".to_string(),
    ));
    headers.push(("Accept-Ranges".to_string(), "bytes".to_string()));
    if let Some(e) = &etag {
        headers.push(("ETag".to_string(), e.clone()));
    }
    if let Some(m) = mtime_ms {
        if let Ok(last_modified) = http_date_from_ms(m) {
            headers.push(("Last-Modified".to_string(), last_modified));
        }
    }
    // send removes millisecond precision through Last-Modified's HTTP date.
    let last_modified_ms = mtime_ms.map(|m| (m / 1000.0).trunc() * 1000.0);

    if let Some(if_match) = req
        .header("if-match")
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if if_match_failure(if_match, etag.as_deref()) {
            return StaticOutcome::HttpError {
                message: "Precondition Failed".to_string(),
                headers,
            };
        }
    }
    if let Some(if_unmodified) = req.header("if-unmodified-since") {
        if if_unmodified_since_failure(if_unmodified, last_modified_ms) {
            return StaticOutcome::HttpError {
                message: "Precondition Failed".to_string(),
                headers,
            };
        }
    }
    if is_fresh(req, etag.as_deref(), last_modified_ms) {
        let mut resp = Response::new(304, Vec::new());
        for (name, value) in &headers {
            if name.eq_ignore_ascii_case("Content-Type") {
                continue;
            }
            resp.set_header(name, value);
        }
        return StaticOutcome::Handled(resp);
    }
    let action = match req.header("range") {
        Some(header) if is_bytes_range(header) => {
            if is_range_fresh(req, etag.as_deref(), last_modified_ms) {
                parse_ranges(header, length)
            } else {
                RangeParse::Full
            }
        }
        _ => RangeParse::Full,
    };
    match action {
        RangeParse::Full => {
            let mut resp = Response::new(200, data);
            for (name, value) in headers {
                resp.set_header(&name, &value);
            }
            StaticOutcome::Handled(resp)
        }
        RangeParse::Partial(start, end) => {
            let slice = match data.get(start..=end) {
                Some(s) => s.to_vec(),
                None => Vec::new(),
            };
            let mut resp = Response::new(206, slice);
            for (name, value) in &headers {
                resp.set_header(name, value);
            }
            resp.set_header(
                "Content-Range",
                &format!("bytes {start}-{end}/{length}"),
            );
            StaticOutcome::Handled(resp)
        }
        RangeParse::Unsatisfiable => {
            let mut err_headers = headers;
            err_headers.push((
                "Content-Range".to_string(),
                format!("bytes */{length}"),
            ));
            StaticOutcome::HttpError {
                message: "Range Not Satisfiable".to_string(),
                headers: err_headers,
            }
        }
    }
}
