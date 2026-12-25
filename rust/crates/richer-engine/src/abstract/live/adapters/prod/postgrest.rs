//! Production PostgREST (Supabase REST) client for the M5 engine repositories.
//!
//! Wire shapes mirror `@supabase/postgrest-js` (URLSearchParams query encoding,
//! schema profile headers, `Prefer` mutation directives, JSON filters, exact
//! count via HEAD `Content-Range`). Transport is injected (`RawHttpTransport`);
//! production uses `SafeCurlTransport` (0600 `curl -K` config), tests use a
//! deterministic fake or a local loopback HTTP server.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value};

use richer_supabase::SupabaseConfig;

use crate::r#abstract::live::adapters::prod::curl_http::{
    RawHttpResponse, RawHttpTransport,
};
use crate::r#abstract::live::adapters::StoreError;
use crate::traits::EnvConfig;

pub const DEFAULT_TIMEOUT_MS: u64 = 72_000;

/// `URLSearchParams` encoding (WHATWG form-urlencoded; matches supabase-js).
pub fn encode_q(s: &str) -> String {
    let mut out = String::new();
    for &b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'*' | b'-' | b'.' | b'_' => {
                out.push(b as char)
            }
            b' ' => out.push('+'),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

/// supabase-js `.select(columns)` whitespace cleanup outside double quotes.
pub fn clean_select_columns(columns: &str) -> String {
    let mut quoted = false;
    let mut out = String::with_capacity(columns.len());
    for ch in columns.chars() {
        if ch.is_whitespace() && !quoted {
            continue;
        }
        if ch == '"' {
            quoted = !quoted;
        }
        out.push(ch);
    }
    out
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PgFilter {
    Eq(String, String),
    Neq(String, String),
    Gt(String, String),
    Gte(String, String),
    Lt(String, String),
    Lte(String, String),
    In(String, Vec<String>),
    /// Raw PostgREST filter expression appended as `<col>=<expr>` (no prefix
    /// added; e.g. `PGRST` `and(...)` / `not.is.null` forms). Used by M3 CLI
    /// gateways for query shapes that the typed variants do not cover.
    Raw(String, String),
    /// supabase-js `.or('<expr>')` → `or=(<expr>)`.
    Or(String),
}

impl PgFilter {
    pub fn eq(col: &str, value: impl Into<String>) -> Self {
        PgFilter::Eq(col.to_string(), value.into())
    }
    pub fn neq(col: &str, value: impl Into<String>) -> Self {
        PgFilter::Neq(col.to_string(), value.into())
    }
    pub fn gt(col: &str, value: impl Into<String>) -> Self {
        PgFilter::Gt(col.to_string(), value.into())
    }
    pub fn gte(col: &str, value: impl Into<String>) -> Self {
        PgFilter::Gte(col.to_string(), value.into())
    }
    pub fn lt(col: &str, value: impl Into<String>) -> Self {
        PgFilter::Lt(col.to_string(), value.into())
    }
    pub fn lte(col: &str, value: impl Into<String>) -> Self {
        PgFilter::Lte(col.to_string(), value.into())
    }
    pub fn in_(col: &str, values: Vec<String>) -> Self {
        PgFilter::In(col.to_string(), values)
    }
    pub fn raw(col: &str, expr: impl Into<String>) -> Self {
        PgFilter::Raw(col.to_string(), expr.into())
    }
    pub fn or(expr: impl Into<String>) -> Self {
        PgFilter::Or(expr.into())
    }
    fn as_pair(&self) -> (String, String) {
        match self {
            PgFilter::Eq(c, v) => (c.clone(), format!("eq.{v}")),
            PgFilter::Neq(c, v) => (c.clone(), format!("neq.{v}")),
            PgFilter::Gt(c, v) => (c.clone(), format!("gt.{v}")),
            PgFilter::Gte(c, v) => (c.clone(), format!("gte.{v}")),
            PgFilter::Lt(c, v) => (c.clone(), format!("lt.{v}")),
            PgFilter::Lte(c, v) => (c.clone(), format!("lte.{v}")),
            PgFilter::In(c, vals) => {
                let items: Vec<String> = vals
                    .iter()
                    .map(|v| {
                        if v.contains(',') || v.contains('(') || v.contains(')') {
                            format!("\"{v}\"")
                        } else {
                            v.clone()
                        }
                    })
                    .collect();
                (c.clone(), format!("in.({})", items.join(",")))
            }
            PgFilter::Raw(c, expr) => (c.clone(), expr.clone()),
            PgFilter::Or(expr) => ("or".to_string(), format!("({expr})")),
        }
    }
}

fn filter_value_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n
            .as_f64()
            .map(richer_core::jsnum::number_to_string)
            .unwrap_or_else(|| n.to_string()),
        other => other.to_string(),
    }
}

/// Convert JSON object entries into PostgREST filters (no-op for non-objects).
pub fn filters_from_json(filters: &Value) -> Vec<PgFilter> {
    let mut out = Vec::new();
    if let Some(map) = filters.as_object() {
        for (k, v) in map {
            out.push(PgFilter::Eq(k.clone(), filter_value_string(v)));
        }
    }
    out
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SelectSpec {
    pub columns: Option<String>,
    pub filters: Vec<PgFilter>,
    pub orders: Vec<(String, bool)>,
    pub limit: Option<usize>,
    pub offset: Option<usize>,
}

impl SelectSpec {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn columns(mut self, cols: impl Into<String>) -> Self {
        self.columns = Some(cols.into());
        self
    }
    pub fn filter(mut self, f: PgFilter) -> Self {
        self.filters.push(f);
        self
    }
    pub fn eq(mut self, col: &str, value: impl Into<String>) -> Self {
        self.filters.push(PgFilter::eq(col, value));
        self
    }
    pub fn order(mut self, col: &str, ascending: bool) -> Self {
        self.orders.push((col.to_string(), ascending));
        self
    }
    pub fn limit(mut self, n: usize) -> Self {
        self.limit = Some(n);
        self
    }
    pub fn offset(mut self, n: usize) -> Self {
        self.offset = Some(n);
        self
    }
}

/// Minimal PostgREST transport seams (pure builders for unit tests).
fn base_headers(cfg: &SupabaseConfig, method: &str) -> Vec<(String, String)> {
    let mut headers = vec![
        ("apikey".to_string(), cfg.service_key.clone()),
        (
            "Authorization".to_string(),
            format!("Bearer {}", cfg.service_key),
        ),
    ];
    if method == "GET" || method == "HEAD" {
        headers.push(("Accept-Profile".to_string(), "public".to_string()));
    } else {
        headers.push(("Content-Profile".to_string(), "public".to_string()));
        headers.push(("Content-Type".to_string(), "application/json".to_string()));
    }
    headers
}

pub fn build_select_request(
    cfg: &SupabaseConfig,
    table: &str,
    spec: &SelectSpec,
    timeout_ms: u64,
) -> richer_supabase::HttpRequest {
    let mut params: Vec<String> = Vec::new();
    let cols = clean_select_columns(spec.columns.as_deref().unwrap_or("*"));
    params.push(format!("select={}", encode_q(&cols)));
    for f in &spec.filters {
        let (k, v) = f.as_pair();
        params.push(format!("{}={}", encode_q(&k), encode_q(&v)));
    }
    if !spec.orders.is_empty() {
        let joined: Vec<String> = spec
            .orders
            .iter()
            .map(|(col, asc)| format!("{}.{}", col, if *asc { "asc" } else { "desc" }))
            .collect();
        params.push(format!("order={}", encode_q(&joined.join(","))));
    }
    if let Some(offset) = spec.offset {
        params.push(format!("offset={}", offset));
    }
    if let Some(limit) = spec.limit {
        params.push(format!("limit={}", limit));
    }
    let mut url = format!("{}/rest/v1/{}?{}", cfg.url.trim_end_matches('/'), table, params.join("&"));
    url = url.replace(" ", "%20");
    richer_supabase::HttpRequest {
        method: "GET".to_string(),
        url,
        headers: base_headers(cfg, "GET"),
        body: None,
        timeout_ms,
    }
}

pub fn build_count_head_request(
    cfg: &SupabaseConfig,
    table: &str,
    filters: &[PgFilter],
    timeout_ms: u64,
) -> richer_supabase::HttpRequest {
    let mut params: Vec<String> = vec!["select=*".to_string()];
    for f in filters {
        let (k, v) = f.as_pair();
        params.push(format!("{}={}", encode_q(&k), encode_q(&v)));
    }
    let url = format!(
        "{}/rest/v1/{}?{}",
        cfg.url.trim_end_matches('/'),
        table,
        params.join("&")
    );
    let mut headers = base_headers(cfg, "HEAD");
    headers.push(("Prefer".to_string(), "count=exact".to_string()));
    richer_supabase::HttpRequest {
        method: "HEAD".to_string(),
        url,
        headers,
        body: None,
        timeout_ms,
    }
}

#[allow(clippy::too_many_arguments)]
pub fn build_mutation_request(
    cfg: &SupabaseConfig,
    method: &str,
    table: &str,
    filters: &[PgFilter],
    body: Option<&Value>,
    prefer: &[String],
    on_conflict: Option<&str>,
    timeout_ms: u64,
) -> richer_supabase::HttpRequest {
    let mut params: Vec<String> = Vec::new();
    for f in filters {
        let (k, v) = f.as_pair();
        params.push(format!("{}={}", encode_q(&k), encode_q(&v)));
    }
    if let Some(oc) = on_conflict {
        if !oc.is_empty() {
            params.push(format!("on_conflict={}", encode_q(oc)));
        }
    }
    let mut url = format!("{}/rest/v1/{}", cfg.url.trim_end_matches('/'), table);
    if !params.is_empty() {
        url.push('?');
        url.push_str(&params.join("&"));
    }
    let mut headers = base_headers(cfg, method);
    if !prefer.is_empty() {
        headers.push(("Prefer".to_string(), prefer.join(",")));
    }
    richer_supabase::HttpRequest {
        method: method.to_string(),
        url,
        headers,
        body: body.map(|v| v.to_string()),
        timeout_ms,
    }
}

fn parse_error_body(status: u16, body: &[u8]) -> StoreError {
    let text = String::from_utf8_lossy(body).to_string();
    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(&text) {
        let message = obj
            .get("message")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("HTTP {status}"));
        let code = obj.get("code").and_then(|v| match v {
            Value::String(s) => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        });
        let details = obj
            .get("details")
            .and_then(Value::as_str)
            .map(str::to_string);
        let hint = obj.get("hint").and_then(Value::as_str).map(str::to_string);
        return StoreError {
            code,
            message,
            details,
            hint,
        };
    }
    StoreError::new(if text.is_empty() {
        format!("HTTP {status}")
    } else {
        text
    })
}

fn parse_rows(body: &[u8]) -> Result<Vec<Value>, StoreError> {
    if body.is_empty() {
        return Ok(Vec::new());
    }
    let text = String::from_utf8_lossy(body);
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Array(items)) => Ok(items),
        Ok(Value::Object(obj)) => Ok(vec![Value::Object(obj)]),
        Ok(Value::Null) => Ok(Vec::new()),
        Ok(_) | Err(_) => Err(StoreError::new("invalid JSON response from PostgREST")),
    }
}

/// Parse PostgREST exact count from `Content-Range` (`0-0/N` or `*/N`).
pub fn parse_content_range_count(headers: &[(String, String)]) -> Option<i64> {
    for (k, v) in headers {
        if k == "content-range" {
            if let Some((_, total)) = v.rsplit_once('/') {
                if let Ok(n) = total.trim().parse::<i64>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

/// Transport ownership mode.
///
/// `Shared` keeps the historical single-Mutex transport (deterministic mock
/// call ordering in tests + single-request production callers). `PerRequest`
/// builds a fresh stateless transport per HTTP call so a single store clone
/// can issue real concurrent requests (production `SafeCurlTransport` spawns
/// one curl process per call; the Mutex in `Shared` would otherwise serialize
/// every concurrent write-buffer / load-pool request).
#[derive(Clone)]
enum TransportSlot {
    Shared(Arc<Mutex<Box<dyn RawHttpTransport>>>),
    PerRequest(Arc<dyn Fn() -> Box<dyn RawHttpTransport> + Send + Sync>),
}

/// Production PostgREST store (service-key semantics). Thread-safe and cheap
/// to clone (shared HTTP transport) so the same store instance can back both
/// the CLI `ExperimentRepo` seam and every `EnginePorts` repository slot.
#[derive(Clone)]
pub struct PostgrestStore {
    pub cfg: SupabaseConfig,
    transport: TransportSlot,
    pub timeout_ms: u64,
}

impl PostgrestStore {
    pub fn new(cfg: SupabaseConfig, transport: Box<dyn RawHttpTransport>) -> Self {
        Self {
            cfg,
            transport: TransportSlot::Shared(Arc::new(Mutex::new(transport))),
            timeout_ms: DEFAULT_TIMEOUT_MS,
        }
    }

    /// Build a store where every request constructs its own transport. Used
    /// by the backtest production wiring so concurrent write-buffer phase-2
    /// table inserts / bounded signal-update workers and the tick-load pool
    /// actually issue concurrent HTTP requests (mirrors JS Promise.all /
    /// `_mapPool`), instead of serializing on the shared transport Mutex.
    pub fn new_per_request_transport(
        cfg: SupabaseConfig,
        factory: Arc<dyn Fn() -> Box<dyn RawHttpTransport> + Send + Sync>,
    ) -> Self {
        Self {
            cfg,
            transport: TransportSlot::PerRequest(factory),
            timeout_ms: DEFAULT_TIMEOUT_MS,
        }
    }

    fn cfg_from_env(env: &dyn EnvConfig) -> Result<SupabaseConfig, String> {
        let mut map: BTreeMap<String, String> = BTreeMap::new();
        for key in [
            "SUPABASE_URL",
            "SUPABASE_SERVICE_KEY",
            "SUPABASE_ANON_KEY",
        ] {
            if let Some(v) = env.get_env(key) {
                map.insert(key.to_string(), v);
            }
        }
        SupabaseConfig::from_map_require_service_key(&map)
            .map_err(|e| format!("{}", e.message()))
    }

    pub fn from_env(env: &dyn EnvConfig) -> Result<Self, String> {
        let cfg = Self::cfg_from_env(env)?;
        Ok(Self::new(
            cfg,
            Box::new(crate::r#abstract::live::adapters::prod::curl_http::SafeCurlTransport::new()),
        ))
    }

    /// `from_env` with per-request transports (true concurrent HTTP for the
    /// backtest loader / write buffer). The transport itself is stateless
    /// (`SafeCurlTransport` is `{timeout_ms}`, and every request carries its
    /// own `timeout_ms`), so one fresh box per call is semantically identical
    /// to the shared one while removing the serialization lock.
    pub fn from_env_concurrent(env: &dyn EnvConfig) -> Result<Self, String> {
        let cfg = Self::cfg_from_env(env)?;
        Ok(Self::new_per_request_transport(
            cfg,
            Arc::new(|| {
                Box::new(crate::r#abstract::live::adapters::prod::curl_http::SafeCurlTransport::new())
            }),
        ))
    }

    pub fn with_timeout(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }

    /// True when each request gets its own transport (concurrent HTTP is safe
    /// and not serialized by the shared transport Mutex). Backtest load/write
    /// pools only fan out on per-request stores; shared-transport stores keep
    /// deterministic serial fallback semantics.
    pub fn is_per_request_transport(&self) -> bool {
        matches!(self.transport, TransportSlot::PerRequest(_))
    }

    fn send(&self, req: &richer_supabase::HttpRequest) -> Result<RawHttpResponse, StoreError> {
        match &self.transport {
            TransportSlot::Shared(shared) => {
                let mut guard = match shared.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard.request(req).map_err(StoreError::new)
            }
            TransportSlot::PerRequest(factory) => {
                let mut transport = factory();
                transport.request(req).map_err(StoreError::new)
            }
        }
    }

    /// Execute independent request batch in input order, one result per
    /// request. `PerRequest` builds one transport for the whole batch (same
    /// as JS firing the requests on one keep-alive agent); `Shared` holds the
    /// transport mutex for the batch. Transport may reuse connections across
    /// items; failures stay isolated per item.
    fn send_batch(
        &self,
        reqs: &[richer_supabase::HttpRequest],
    ) -> Vec<Result<RawHttpResponse, StoreError>> {
        if reqs.is_empty() {
            return Vec::new();
        }
        match &self.transport {
            TransportSlot::Shared(shared) => {
                let mut guard = match shared.lock() {
                    Ok(g) => g,
                    Err(poisoned) => poisoned.into_inner(),
                };
                guard
                    .request_batch(reqs)
                    .into_iter()
                    .map(|r| r.map_err(StoreError::new))
                    .collect()
            }
            TransportSlot::PerRequest(factory) => {
                let mut transport = factory();
                transport
                    .request_batch(reqs)
                    .into_iter()
                    .map(|r| r.map_err(StoreError::new))
                    .collect()
            }
        }
    }

    pub fn select_rows(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<Vec<Value>, StoreError> {
        let req = build_select_request(&self.cfg, table, spec, self.timeout_ms);
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        parse_rows(&resp.body)
    }

    /// `select(columns, {count:'exact'})` combined row+count request (GET with
    /// `Prefer: count=exact`; total from `Content-Range`). Returns the raw body
    /// text so callers can normalize numbers with `richer-backtest` JS rules.
    pub fn select_rows_with_count_raw(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<(String, Option<i64>), StoreError> {
        let mut req = build_select_request(&self.cfg, table, spec, self.timeout_ms);
        req.headers
            .push(("Prefer".to_string(), "count=exact".to_string()));
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        let count = parse_content_range_count(&resp.headers);
        Ok((resp.body_string(), count))
    }

    /// Raw select body text (no count header). Used by backtest adapters that
    /// parse rows with JS JSON number formatting.
    pub fn select_rows_raw(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<String, StoreError> {
        let req = build_select_request(&self.cfg, table, spec, self.timeout_ms);
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        Ok(resp.body_string())
    }

    /// Batch insert (JSON array body; supabase-js `.insert(rows)`).
    pub fn insert_rows(
        &self,
        table: &str,
        rows: &[Value],
        ignore_duplicates: bool,
        on_conflict: Option<&str>,
    ) -> Result<(), StoreError> {
        let mut prefer: Vec<String> = Vec::new();
        if ignore_duplicates {
            prefer.push("resolution=ignore-duplicates".to_string());
        }
        prefer.push("return=minimal".to_string());
        let body = Value::Array(rows.to_vec());
        let req = build_mutation_request(
            &self.cfg,
            "POST",
            table,
            &[],
            Some(&body),
            &prefer,
            on_conflict,
            self.timeout_ms,
        );
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        Ok(())
    }

    /// Batch upsert (`resolution=merge-duplicates`, optional `on_conflict`).
    pub fn upsert_rows(
        &self,
        table: &str,
        rows: &[Value],
        on_conflict: Option<&str>,
    ) -> Result<(), StoreError> {
        let prefer = vec![
            "resolution=merge-duplicates".to_string(),
            "return=minimal".to_string(),
        ];
        let body = Value::Array(rows.to_vec());
        let req = build_mutation_request(
            &self.cfg,
            "POST",
            table,
            &[],
            Some(&body),
            &prefer,
            on_conflict,
            self.timeout_ms,
        );
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        Ok(())
    }

    pub fn select_single(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<Option<Value>, StoreError> {
        let mut s = spec.clone();
        if s.limit.is_none() {
            s.limit = Some(1);
        }
        let rows = self.select_rows(table, &s)?;
        if rows.len() > 1 {
            return Err(StoreError::with_code(
                "PGRST116",
                "JSON object requested, multiple (or no) rows returned",
            ));
        }
        Ok(rows.into_iter().next())
    }

    /// Execute a request built with the audited PostgREST request builders.
    /// Non-2xx responses map to `StoreError` preserving PostgREST `code` /
    /// `message` (same error mapping as the typed store methods).
    pub fn request_raw(
        &self,
        req: &richer_supabase::HttpRequest,
    ) -> Result<RawHttpResponse, StoreError> {
        let resp = self.send(req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        Ok(resp)
    }

    pub fn count_head(
        &self,
        table: &str,
        filters: &[PgFilter],
    ) -> Result<i64, StoreError> {
        self.count_head_columns(table, "*", filters)
    }

    /// `select(columns, { count: 'exact', head: true })`: HEAD with
    /// `Prefer: count=exact` (explicit columns, mirroring supabase-js).
    pub fn count_head_columns(
        &self,
        table: &str,
        columns: &str,
        filters: &[PgFilter],
    ) -> Result<i64, StoreError> {
        let mut params: Vec<String> = vec![format!(
            "select={}",
            encode_q(&clean_select_columns(columns))
        )];
        for f in filters {
            let (k, v) = f.as_pair();
            params.push(format!("{}={}", encode_q(&k), encode_q(&v)));
        }
        let url = format!(
            "{}/rest/v1/{}?{}",
            self.cfg.url.trim_end_matches('/'),
            table,
            params.join("&")
        );
        let mut headers = base_headers(&self.cfg, "HEAD");
        headers.push(("Prefer".to_string(), "count=exact".to_string()));
        let req = richer_supabase::HttpRequest {
            method: "HEAD".to_string(),
            url,
            headers,
            body: None,
            timeout_ms: self.timeout_ms,
        };
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        match parse_content_range_count(&resp.headers) {
            Some(n) if n >= 0 => Ok(n),
            _ => Err(StoreError::new(
                "PostgREST count_head 响应缺少有效的 Content-Range 计数",
            )),
        }
    }

    /// `insert(row)` with optional representation return. `ignore_duplicates`
    /// sets `resolution=ignore-duplicates` (upsert semantics on conflict).
    pub fn insert_row(
        &self,
        table: &str,
        row: &Value,
        returning: bool,
        ignore_duplicates: bool,
        on_conflict: Option<&str>,
    ) -> Result<Vec<Value>, StoreError> {
        let mut prefer: Vec<String> = Vec::new();
        if on_conflict.is_some() || ignore_duplicates {
            prefer.push(if ignore_duplicates {
                "resolution=ignore-duplicates".to_string()
            } else {
                "resolution=merge-duplicates".to_string()
            });
        }
        prefer.push(if returning {
            "return=representation".to_string()
        } else {
            "return=minimal".to_string()
        });
        let req = build_mutation_request(
            &self.cfg,
            "POST",
            table,
            &[],
            Some(row),
            &prefer,
            on_conflict,
            self.timeout_ms,
        );
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        if returning {
            parse_rows(&resp.body)
        } else {
            Ok(Vec::new())
        }
    }

    /// `upsert(row)` (`resolution=merge-duplicates`).
    pub fn upsert_row(
        &self,
        table: &str,
        row: &Value,
        on_conflict: Option<&str>,
        ignore_duplicates: bool,
        returning: bool,
    ) -> Result<Vec<Value>, StoreError> {
        let mut prefer: Vec<String> = vec![if ignore_duplicates {
            "resolution=ignore-duplicates".to_string()
        } else {
            "resolution=merge-duplicates".to_string()
        }];
        if returning {
            prefer.push("return=representation".to_string());
        }
        let req = build_mutation_request(
            &self.cfg,
            "POST",
            table,
            &[],
            Some(row),
            &prefer,
            on_conflict,
            self.timeout_ms,
        );
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        if returning {
            parse_rows(&resp.body)
        } else {
            Ok(Vec::new())
        }
    }

    pub fn update_rows(
        &self,
        table: &str,
        filters: &[PgFilter],
        patch: &Value,
        returning: bool,
    ) -> Result<Vec<Value>, StoreError> {
        let prefer: Vec<String> = vec![if returning {
            "return=representation".to_string()
        } else {
            "return=minimal".to_string()
        }];
        let req = build_mutation_request(
            &self.cfg,
            "PATCH",
            table,
            filters,
            Some(patch),
            &prefer,
            None,
            self.timeout_ms,
        );
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        if returning {
            parse_rows(&resp.body)
        } else {
            Ok(Vec::new())
        }
    }

    /// Batch version of [`update_rows`] with `returning=false`: each item is
    /// exactly one `PATCH` request with its own filters/patch, executed in
    /// input order on one transport batch (connection reuse possible).
    /// Returns one result per item in input order; HTTP/transport errors are
    /// mapped identically to `update_rows` and never abort sibling items.
    pub fn update_rows_batch(
        &self,
        table: &str,
        updates: &[(Vec<PgFilter>, Value)],
    ) -> Vec<Result<(), StoreError>> {
        if updates.is_empty() {
            return Vec::new();
        }
        let prefer: Vec<String> = vec!["return=minimal".to_string()];
        let reqs: Vec<richer_supabase::HttpRequest> = updates
            .iter()
            .map(|(filters, patch)| {
                build_mutation_request(
                    &self.cfg,
                    "PATCH",
                    table,
                    filters,
                    Some(patch),
                    &prefer,
                    None,
                    self.timeout_ms,
                )
            })
            .collect();
        self.send_batch(&reqs)
            .into_iter()
            .map(|r| {
                let resp = r?;
                if !(200..300).contains(&resp.status) {
                    return Err(parse_error_body(resp.status, &resp.body));
                }
                Ok(())
            })
            .collect()
    }

    pub fn delete_rows(&self, table: &str, filters: &[PgFilter]) -> Result<(), StoreError> {
        let req = build_mutation_request(
            &self.cfg,
            "DELETE",
            table,
            filters,
            None,
            &[],
            None,
            self.timeout_ms,
        );
        let resp = self.send(&req)?;
        if !(200..300).contains(&resp.status) {
            return Err(parse_error_body(resp.status, &resp.body));
        }
        Ok(())
    }

    pub fn update_single(
        &self,
        table: &str,
        filters: &[PgFilter],
        patch: &Value,
    ) -> Result<Value, StoreError> {
        let rows = self.update_rows(table, filters, patch, true)?;
        rows.into_iter().next().ok_or_else(|| {
            StoreError::with_code(
                "PGRST116",
                "JSON object requested, multiple (or no) rows returned",
            )
        })
    }

    pub fn insert_single(
        &self,
        table: &str,
        row: &Value,
    ) -> Result<Value, StoreError> {
        let rows = self.insert_row(table, row, true, false, None)?;
        rows.into_iter().next().ok_or_else(|| {
            StoreError::with_code(
                "PGRST116",
                "JSON object requested, multiple (or no) rows returned",
            )
        })
    }
}

/// Convert a PostgREST JSON row value into a mutable map helper for tests.
pub fn row_object(row: &Value) -> Map<String, Value> {
    row.as_object().cloned().unwrap_or_default()
}
