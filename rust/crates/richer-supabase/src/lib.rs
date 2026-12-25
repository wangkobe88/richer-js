//! PostgREST / Supabase REST client building blocks.
//! M0: config parsing + request/headers/pagination pure logic with unit tests.
//! M1+: actual HTTP transport must mirror dbManager.js semantics
//! (service key, 72s timeout, retries, count/head, Range pagination, Prefer headers).

pub mod curl_transport;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use richer_core::error::{RicherError, RicherResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SupabaseConfig {
    pub url: String,
    pub service_key: String,
}

impl SupabaseConfig {
    /// Parse from an env map (e.g. loaded from config/.env). Service key has priority.
    pub fn from_map(map: &BTreeMap<String, String>) -> RicherResult<Self> {
        let url = map
            .get("SUPABASE_URL")
            .filter(|s| !s.is_empty())
            .ok_or_else(|| RicherError::Config("SUPABASE_URL 未设置".into()))?;
        let key = map
            .get("SUPABASE_SERVICE_KEY")
            .filter(|s| !s.is_empty())
            .or_else(|| map.get("SUPABASE_ANON_KEY").filter(|s| !s.is_empty()))
            .ok_or_else(|| RicherError::Config("SUPABASE_SERVICE_KEY/ANON_KEY 未设置".into()))?;
        Ok(Self {
            url: url.trim_end_matches('/').to_string(),
            service_key: key.clone(),
        })
    }

    /// Production DB path: require `SUPABASE_URL` + `SUPABASE_SERVICE_KEY`
    /// (reject anon-only configs). The anon key is silently filtered by RLS
    /// for `wss_price_ticks` / `wss_events` / `strategy_library` (CLAUDE.md
    /// red line 3), so collector/engine production wiring must fail loud
    /// instead of writing into a black hole (QA M5 N7; aligned with M3
    /// `ProdStore` and M6 service-key red line).
    pub fn from_map_require_service_key(map: &BTreeMap<String, String>) -> RicherResult<Self> {
        let url = map
            .get("SUPABASE_URL")
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .ok_or_else(|| RicherError::Config("SUPABASE_URL 未设置".into()))?;
        let key = map
            .get("SUPABASE_SERVICE_KEY")
            .filter(|s| !s.trim().is_empty())
            .ok_or_else(|| {
                RicherError::Config(
                    "SUPABASE_SERVICE_KEY 未设置（生产 DB 必须使用 service key；anon key 会被 RLS 静默过滤）"
                        .into(),
                )
            })?;
        Ok(Self {
            url: url.trim_end_matches('/').to_string(),
            service_key: key.clone(),
        })
    }

    /// Mirrors supabase-js `.from(table)` endpoint.
    pub fn table_url(&self, table: &str) -> String {
        format!("{}/rest/v1/{}", self.url, table)
    }

    /// Required request headers (service key bypasses RLS; see CLAUDE.md red line 3).
    pub fn headers(&self) -> Vec<(&'static str, String)> {
        vec![
            ("apikey", self.service_key.clone()),
            ("Authorization", format!("Bearer {}", self.service_key)),
            ("Content-Type", "application/json".into()),
        ]
    }
}

/// PostgREST Range pagination helper (1000 rows per page, matching JS scripts).
pub fn page_ranges(total: usize, page_size: usize) -> Vec<(usize, usize)> {
    if page_size == 0 || total == 0 {
        return Vec::new();
    }
    (0..total)
        .step_by(page_size)
        .map(|start| (start, (start + page_size - 1).min(total - 1)))
        .collect()
}

/// Build a PostgREST Range header value for inclusive [start, end].
pub fn range_header(start: usize, end: usize) -> String {
    format!("{start}-{end}")
}

/// Minimal query filter representation used by migration tests/contracts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub enum Filter {
    Eq(String, String),
    In(String, Vec<String>),
    Gt(String, String),
}

impl Filter {
    pub fn as_query_pair(&self) -> (String, String) {
        match self {
            Filter::Eq(col, val) => (col.clone(), format!("eq.{val}")),
            Filter::In(col, vals) => (col.clone(), format!("in.({})", vals.join(","))),
            Filter::Gt(col, val) => (col.clone(), format!("gt.{val}")),
        }
    }
}


// ── M4-T2S: PostgREST request primitives + injectable HttpTransport ─────

pub const DEFAULT_TIMEOUT_MS: u64 = 72_000;

/// Transport-agnostic HTTP request shape (used by production adapters and pure
/// request-construction tests; no network dependency in this crate).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Option<String>,
    pub timeout_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub body: String,
}

pub trait HttpTransport {
    fn request(&mut self, req: HttpRequest) -> Result<HttpResponse, String>;
}

/// `DbError { code, message }` preserved verbatim from PostgREST/supabase-js.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PostgrestError {
    pub code: Option<String>,
    pub message: String,
}

impl PostgrestError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            code: None,
            message: message.into(),
        }
    }
    pub fn with_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: Some(code.into()),
            message: message.into(),
        }
    }
}

/// Recorded write/query audit entry (WriteRecorder test helper).
#[derive(Debug, Clone, PartialEq)]
pub struct WriteRecord {
    pub table: String,
    pub op: String,
    pub payload: serde_json::Value,
}

#[derive(Debug, Default, Clone, PartialEq)]
pub struct WriteRecorder {
    pub records: Vec<WriteRecord>,
}

impl WriteRecorder {
    pub fn new() -> Self {
        Self::default()
    }
    pub fn record(&mut self, table: &str, op: &str, payload: serde_json::Value) {
        self.records.push(WriteRecord {
            table: table.to_string(),
            op: op.to_string(),
            payload,
        });
    }
    pub fn for_table(&self, table: &str) -> Vec<&WriteRecord> {
        self.records.iter().filter(|r| r.table == table).collect()
    }
}

/// Minimal URL query-value escaping matching PostgREST encoding for filter
/// values (preserve `,()*.` used by in./eq. syntax; escape spaces/unicode).
fn encode_query_value(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z'
            | b'a'..=b'z'
            | b'0'..=b'9'
            | b'-'
            | b'_'
            | b'.'
            | b'~'
            | b','
            | b'('
            | b')'
            | b'*'
            | b'!'
            | b'\'' => out.push(b as char),
            b' ' => out.push_str("%20"),
            _ => out.push_str(&format!("%{:02X}", b)),
        }
    }
    out
}

fn parse_postgrest_error(status: u16, body: &str) -> PostgrestError {
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(body) {
        if let Some(obj) = v.as_object() {
            let code = obj.get("code").and_then(|c| match c {
                serde_json::Value::String(s) => Some(s.clone()),
                serde_json::Value::Number(n) => Some(n.to_string()),
                _ => None,
            });
            let message = obj
                .get("message")
                .and_then(|m| m.as_str())
                .map(|s| s.to_string())
                .or_else(|| obj.get("msg").and_then(|m| m.as_str()).map(|s| s.to_string()))
                .unwrap_or_else(|| body.to_string());
            return PostgrestError { code, message };
        }
    }
    PostgrestError {
        code: None,
        message: if body.is_empty() {
            format!("HTTP {}", status)
        } else {
            body.to_string()
        },
    }
}

fn parse_rows(body: &str) -> Result<Vec<serde_json::Value>, PostgrestError> {
    if body.trim().is_empty() {
        return Ok(Vec::new());
    }
    match serde_json::from_str::<serde_json::Value>(body) {
        Ok(serde_json::Value::Array(a)) => Ok(a),
        Ok(serde_json::Value::Object(o)) => Ok(vec![serde_json::Value::Object(o)]),
        Ok(serde_json::Value::Null) => Ok(Vec::new()),
        Ok(_) | Err(_) => Err(PostgrestError::new("invalid JSON response")),
    }
}

pub struct PostgrestClient {
    pub cfg: SupabaseConfig,
    pub transport: Box<dyn HttpTransport>,
    pub timeout_ms: u64,
    pub recorder: Option<WriteRecorder>,
}

impl PostgrestClient {
    pub fn new(mut cfg: SupabaseConfig, transport: Box<dyn HttpTransport>) -> Self {
        cfg.url = cfg.url.trim_end_matches('/').to_string();
        Self {
            cfg,
            transport,
            timeout_ms: DEFAULT_TIMEOUT_MS,
            recorder: None,
        }
    }
    pub fn with_timeout(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }
    pub fn with_recorder(mut self, rec: WriteRecorder) -> Self {
        self.recorder = Some(rec);
        self
    }
    fn base_headers(&self) -> Vec<(String, String)> {
        self.cfg
            .headers()
            .into_iter()
            .map(|(k, v)| (k.to_string(), v))
            .collect()
    }
    fn execute(&mut self, req: HttpRequest) -> Result<HttpResponse, PostgrestError> {
        match self.transport.request(req) {
            Ok(resp) => {
                if (200..300).contains(&resp.status) {
                    Ok(resp)
                } else {
                    Err(parse_postgrest_error(resp.status, &resp.body))
                }
            }
            Err(msg) => Err(PostgrestError::new(msg)),
        }
    }

    /// `insert(table, rows)`: POST with `Prefer: return=minimal`.
    pub fn insert(
        &mut self,
        table: &str,
        rows: &[serde_json::Value],
    ) -> Result<Vec<serde_json::Value>, PostgrestError> {
        let mut headers = self.base_headers();
        headers.push(("Prefer".to_string(), "return=minimal".to_string()));
        let body = serde_json::to_string(rows).unwrap_or_else(|_| "[]".to_string());
        let req = HttpRequest {
            method: "POST".to_string(),
            url: self.cfg.table_url(table),
            headers,
            body: Some(body),
            timeout_ms: self.timeout_ms,
        };
        if let Some(rec) = self.recorder.as_mut() {
            rec.record(table, "insert", serde_json::Value::Array(rows.to_vec()));
        }
        let resp = self.execute(req)?;
        parse_rows(&resp.body)
    }

    /// `upsert(table, rows, on_conflict, ignore_duplicates)`: POST with
    /// `Prefer: resolution=ignore-duplicates|merge-duplicates` + `on_conflict`.
    pub fn upsert(
        &mut self,
        table: &str,
        rows: &[serde_json::Value],
        on_conflict: Option<&str>,
        ignore_duplicates: bool,
    ) -> Result<Vec<serde_json::Value>, PostgrestError> {
        let mut headers = self.base_headers();
        let pref = if ignore_duplicates {
            "resolution=ignore-duplicates"
        } else {
            "resolution=merge-duplicates"
        };
        headers.push(("Prefer".to_string(), pref.to_string()));
        let body = serde_json::to_string(rows).unwrap_or_else(|_| "[]".to_string());
        let mut url = self.cfg.table_url(table);
        if let Some(oc) = on_conflict {
            if !oc.is_empty() {
                url.push_str("?on_conflict=");
                url.push_str(&encode_query_value(oc));
            }
        }
        let req = HttpRequest {
            method: "POST".to_string(),
            url,
            headers,
            body: Some(body),
            timeout_ms: self.timeout_ms,
        };
        if let Some(rec) = self.recorder.as_mut() {
            rec.record(
                table,
                "upsert",
                serde_json::json!({
                    "rows": rows,
                    "on_conflict": on_conflict,
                    "ignore_duplicates": ignore_duplicates,
                }),
            );
        }
        let resp = self.execute(req)?;
        parse_rows(&resp.body)
    }

    pub fn select(&mut self, table: &str) -> SelectBuilder<'_> {
        SelectBuilder {
            client: self,
            table: table.to_string(),
            columns: None,
            filters: Vec::new(),
            order: None,
            limit: None,
        }
    }
}

pub struct SelectBuilder<'a> {
    client: &'a mut PostgrestClient,
    table: String,
    columns: Option<String>,
    filters: Vec<Filter>,
    order: Option<(String, bool)>,
    limit: Option<usize>,
}

impl<'a> SelectBuilder<'a> {
    pub fn columns(mut self, cols: &str) -> Self {
        self.columns = Some(cols.to_string());
        self
    }
    pub fn eq(mut self, col: &str, val: impl Into<String>) -> Self {
        self.filters.push(Filter::Eq(col.to_string(), val.into()));
        self
    }
    pub fn in_(mut self, col: &str, vals: Vec<String>) -> Self {
        self.filters.push(Filter::In(col.to_string(), vals));
        self
    }
    pub fn gt(mut self, col: &str, val: impl Into<String>) -> Self {
        self.filters.push(Filter::Gt(col.to_string(), val.into()));
        self
    }
    pub fn order(mut self, col: &str, ascending: bool) -> Self {
        self.order = Some((col.to_string(), ascending));
        self
    }
    pub fn limit(mut self, n: usize) -> Self {
        self.limit = Some(n);
        self
    }
    pub fn build_request(&self) -> HttpRequest {
        let mut params: Vec<String> = Vec::new();
        if let Some(cols) = &self.columns {
            params.push(format!("select={}", encode_query_value(cols)));
        } else {
            params.push("select=*".to_string());
        }
        for f in &self.filters {
            let (k, v) = f.as_query_pair();
            params.push(format!(
                "{}={}",
                encode_query_value(&k),
                encode_query_value(&v)
            ));
        }
        if let Some((col, asc)) = &self.order {
            params.push(format!(
                "order={}.{}",
                encode_query_value(col),
                if *asc { "asc" } else { "desc" }
            ));
        }
        if let Some(n) = self.limit {
            params.push(format!("limit={}", n));
        }
        let mut url = self.client.cfg.table_url(&self.table);
        if !params.is_empty() {
            url.push('?');
            url.push_str(&params.join("&"));
        }
        HttpRequest {
            method: "GET".to_string(),
            url,
            headers: self.client.base_headers(),
            body: None,
            timeout_ms: self.client.timeout_ms,
        }
    }
    pub fn execute(self) -> Result<Vec<serde_json::Value>, PostgrestError> {
        let req = self.build_request();
        let table = self.table.clone();
        let client = self.client;
        if let Some(rec) = client.recorder.as_mut() {
            rec.record(
                &table,
                "select",
                serde_json::json!({"url": req.url}),
            );
        }
        let resp = client.execute(req)?;
        parse_rows(&resp.body)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn map(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    #[test]
    fn config_prefers_service_key_and_trims_url() {
        let c = SupabaseConfig::from_map(&map(&[
            ("SUPABASE_URL", "https://example.supabase.co/"),
            ("SUPABASE_SERVICE_KEY", "svc"),
            ("SUPABASE_ANON_KEY", "anon"),
        ]))
        .unwrap();
        assert_eq!(c.url, "https://example.supabase.co");
        assert_eq!(c.service_key, "svc");
        assert_eq!(c.table_url("experiments"), "https://example.supabase.co/rest/v1/experiments");
        let h = c.headers();
        assert!(h.iter().any(|(k, v)| *k == "apikey" && v == "svc"));
        assert!(h.iter().any(|(k, v)| *k == "Authorization" && v == "Bearer svc"));
    }

    #[test]
    fn config_fallback_anon_and_missing() {
        let c = SupabaseConfig::from_map(&map(&[("SUPABASE_URL", "https://x"), ("SUPABASE_ANON_KEY", "a")])).unwrap();
        assert_eq!(c.service_key, "a");
        assert!(SupabaseConfig::from_map(&map(&[("SUPABASE_URL", "https://x")])).is_err());
    }

    #[test]
    fn pagination_ranges() {
        assert_eq!(page_ranges(0, 1000), Vec::<(usize, usize)>::new());
        assert_eq!(page_ranges(2500, 1000), vec![(0, 999), (1000, 1999), (2000, 2499)]);
        assert_eq!(range_header(1000, 1999), "1000-1999");
        assert_eq!(page_ranges(10, 0), Vec::<(usize, usize)>::new());
    }

    #[test]
    fn filters() {
        assert_eq!(Filter::Eq("id".into(), "x".into()).as_query_pair(), ("id".into(), "eq.x".into()));
        assert_eq!(
            Filter::In("experiment_id".into(), vec!["a".into(), "b".into()]).as_query_pair(),
            ("experiment_id".into(), "in.(a,b)".into())
        );
    }

    #[test]
    fn postgrest_recorder_records_ops() {
        use std::cell::RefCell;
        use std::rc::Rc;
        struct SharedTransport(Rc<RefCell<Vec<HttpRequest>>>);
        impl HttpTransport for SharedTransport {
            fn request(&mut self, req: HttpRequest) -> Result<HttpResponse, String> {
                self.0.borrow_mut().push(req);
                Ok(HttpResponse { status: 201, body: "[]".into() })
            }
        }
        let cfg = SupabaseConfig {
            url: "https://example.supabase.co".into(),
            service_key: "svc".into(),
        };
        let reqs = Rc::new(RefCell::new(Vec::new()));
        let mut client = PostgrestClient::new(
            cfg,
            Box::new(SharedTransport(reqs.clone())),
        )
        .with_recorder(WriteRecorder::new());
        client.insert("wss_events", &[serde_json::json!({"kind":"token_create"})]).unwrap();
        let rec = client.recorder.as_ref().unwrap();
        assert_eq!(rec.for_table("wss_events").len(), 1);
        assert_eq!(reqs.borrow().len(), 1);
    }

    #[test]
    fn postgrest_request_shapes_and_error_preservation() {
        let cfg = SupabaseConfig {
            url: "https://example.supabase.co/".into(),
            service_key: "anon".into(),
        };
        // Build with transport we can inspect via a shared handle.
        use std::cell::RefCell;
        use std::rc::Rc;
        struct SharedTransport(Rc<RefCell<Vec<HttpRequest>>>, Rc<RefCell<Vec<Result<HttpResponse, String>>>>);
        impl HttpTransport for SharedTransport {
            fn request(&mut self, req: HttpRequest) -> Result<HttpResponse, String> {
                self.0.borrow_mut().push(req);
                let mut r = self.1.borrow_mut();
                if r.is_empty() {
                    Ok(HttpResponse { status: 200, body: "[]".into() })
                } else {
                    r.remove(0)
                }
            }
        }
        let reqs = Rc::new(RefCell::new(Vec::new()));
        let resps = Rc::new(RefCell::new(Vec::new()));
        let mut client = PostgrestClient::new(
            cfg,
            Box::new(SharedTransport(reqs.clone(), resps.clone())),
        );
        // insert
        resps.borrow_mut().push(Ok(HttpResponse { status: 201, body: "[]".into() }));
        client.insert("wss_events", &[serde_json::json!({"a":1})]).unwrap();
        {
            let q = reqs.borrow();
            let r = q.last().unwrap();
            assert_eq!(r.method, "POST");
            assert_eq!(r.url, "https://example.supabase.co/rest/v1/wss_events");
            assert_eq!(r.timeout_ms, 72_000);
            assert!(r.headers.iter().any(|(k, v)| k == "apikey" && v == "anon"));
            assert!(r.headers.iter().any(|(k, v)| k == "Prefer" && v == "return=minimal"));
            assert_eq!(r.body.as_deref(), Some("[{\"a\":1}]"));
        }
        // upsert
        resps.borrow_mut().push(Ok(HttpResponse { status: 201, body: "[]".into() }));
        client.upsert(
            "wss_price_ticks",
            &[serde_json::json!({"tx_hash":"t","log_index":1})],
            Some("tx_hash,log_index"),
            true,
        ).unwrap();
        {
            let q = reqs.borrow();
            let r = q.last().unwrap();
            assert_eq!(r.url, "https://example.supabase.co/rest/v1/wss_price_ticks?on_conflict=tx_hash,log_index");
            assert!(r.headers.iter().any(|(k, v)| k == "Prefer" && v == "resolution=ignore-duplicates"));
        }
        // select chain
        resps.borrow_mut().push(Ok(HttpResponse {
            status: 200,
            body: "[{\"token_address\":\"0x1\"}]".into(),
        }));
        let rows = client
            .select("wss_events")
            .columns("token_address")
            .eq("kind", "token_create")
            .in_("token_address", vec!["a".into(), "b".into()])
            .gt("id", "5")
            .order("id", false)
            .limit(50)
            .execute()
            .unwrap();
        assert_eq!(rows.len(), 1);
        {
            let q = reqs.borrow();
            let r = q.last().unwrap();
            assert_eq!(r.method, "GET");
            assert!(r.url.contains("select=token_address"));
            assert!(r.url.contains("kind=eq.token_create"));
            assert!(r.url.contains("token_address=in.(a,b)"));
            assert!(r.url.contains("id=gt.5"));
            assert!(r.url.contains("order=id.desc"));
            assert!(r.url.contains("limit=50"));
        }
        // error code/message preserved verbatim
        resps.borrow_mut().push(Ok(HttpResponse {
            status: 409,
            body: "{\"code\":\"23505\",\"message\":\"duplicate key value violates unique constraint\"}".into(),
        }));
        let err = client.insert("wss_price_ticks", &[]).unwrap_err();
        assert_eq!(err.code.as_deref(), Some("23505"));
        assert_eq!(err.message, "duplicate key value violates unique constraint");
        // network error
        resps.borrow_mut().push(Err("connection reset".into()));
        let err = client.insert("wss_price_ticks", &[]).unwrap_err();
        assert_eq!(err.code, None);
        assert_eq!(err.message, "connection reset");
    }

}
