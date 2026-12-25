//! Shared Case collection core (M3-T9 `richer-cli case-sync` + M6 W4 web).
//!
//! JS baseline: `src/web/services/CaseCollectionService.js` (commit `093732b3`)
//! + `scripts/sync-case-collection.cjs`. Pure validators, typed repository seam
//! and the serial sync/watermark/lease/sweep/list/syncStatus service; PostgREST
//! transport is injected through [`CaseCollectionRepo`].
//!
//! Strict baseline quirks reproduced deliberately (spec §2.9 B11):
//! * event step uses a plain `case_events` insert (no `UNIQUE(collection_id,
//!   source_event_id)` in DDL) → a crash between insert and watermark write
//!   re-inserts event rows on retry; read side does not dedupe.
//! * `syncStatus()` silently truncates at `LIST_TOKENS_LIMIT=10000`, while
//!   `list()` fail-louds when the member total exceeds it or paging is short.
//! * `_syncToken` lease conflict (fresh `syncing`) and missing member row return
//!   `Ok` silently (CLI prints `OK`, exit code 0).

pub mod fake;
pub mod repo;
pub mod service;

use richer_strategy::numeric::js_trim;
use richer_strategy::JsVal;

pub use repo::{
    CaseCollectionRepo, Filter, InsertSpec, QueryFilters, RepoError, SelectMode, SelectResult,
    SelectSpec, UnavailableCaseCollectionRepo, UpdateSpec, UpsertSpec,
};
pub use service::{CaseCollectionService, EnqueueResult, OwnedCaseCollectionService, SyncJob};

pub const SYNC_TICK_PAGE: i64 = 500;
pub const SYNC_EVENT_LIMIT: i64 = 1000;
pub const SYNC_MAX_ROWS_PER_RUN: f64 = 200000.0;
pub const SYNC_LEASE_MS: f64 = 600000.0;
pub const LIST_PAGE_ROWS: i64 = 1000;
pub const LIST_TOKENS_LIMIT: i64 = 10000;
pub const TAG_MAX_LEN: usize = 40;
pub const TAG_ADDR_BATCH: usize = 50;
pub const CASE_PLATFORMS: [&str; 3] = ["fourmeme", "flap", "gang"];

/// Restart sweep error text written to `sync_error`.
pub const SWEEP_ERROR_TEXT: &str = "web-server 重启中断（可重试）";

/// Service error: mirrors JS `Error` with optional HTTP `status`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CaseCollectionError {
    pub status: Option<u16>,
    pub message: String,
}

impl CaseCollectionError {
    pub fn plain(message: impl Into<String>) -> Self {
        Self {
            status: None,
            message: message.into(),
        }
    }

    pub fn with_status(status: u16, message: impl Into<String>) -> Self {
        Self {
            status: Some(status),
            message: message.into(),
        }
    }
}

impl std::fmt::Display for CaseCollectionError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for CaseCollectionError {}

/// Logger seam (`console.log` info → stdout, `console.warn` warn → stderr).
pub trait CaseCollectionLogger {
    fn info(&mut self, message: &str);
    fn warn(&mut self, message: &str);
}

pub struct NoopCaseCollectionLogger;

impl CaseCollectionLogger for NoopCaseCollectionLogger {
    fn info(&mut self, _message: &str) {}
    fn warn(&mut self, _message: &str) {}
}

#[derive(Debug, Default)]
pub struct CaptureCaseCollectionLogger {
    pub info: Vec<String>,
    pub warn: Vec<String>,
}

impl CaptureCaseCollectionLogger {
    pub fn new() -> Self {
        Self::default()
    }
}

impl CaseCollectionLogger for CaptureCaseCollectionLogger {
    fn info(&mut self, message: &str) {
        self.info.push(message.to_string());
    }
    fn warn(&mut self, message: &str) {
        self.warn.push(message.to_string());
    }
}

/// JS `String(value)` with `None` representing `undefined`.
pub fn raw_string(v: Option<&JsVal>) -> String {
    match v {
        None => "undefined".to_string(),
        Some(x) => x.js_to_string(),
    }
}

/// `String(v || '')` with JS ToPrimitive TypeError propagation.
pub fn js_or_empty_string_checked(v: Option<&JsVal>) -> Result<String, CaseCollectionError> {
    match v {
        None => Ok(String::new()),
        Some(x) => {
            if x.js_truthy() {
                x.js_to_string_checked().map_err(CaseCollectionError::plain)
            } else {
                Ok(String::new())
            }
        }
    }
}

/// `String(v || '').trim()` with checked ToPrimitive propagation.
pub fn or_default_trimmed(v: Option<&JsVal>) -> Result<String, CaseCollectionError> {
    let raw = js_or_empty_string_checked(v)?;
    Ok(js_trim(&raw).to_string())
}

/// JS `String.prototype.slice(start, end)` over UTF-16 code units.
pub fn js_slice_utf16(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let len = units.len();
    let start = start.min(len);
    let end = end.min(len);
    if start >= end {
        return String::new();
    }
    String::from_utf16_lossy(&units[start..end])
}

/// JS `String(v).slice(0, n)`.
pub fn js_slice_prefix(s: &str, n: usize) -> String {
    js_slice_utf16(s, 0, n)
}

/// UTF-16 code-unit comparison (JS string `<` / deterministic `localeCompare`
/// tie order; DIV-M6-010).
pub fn string_cmp_js(a: &str, b: &str) -> std::cmp::Ordering {
    let mut ia = a.encode_utf16();
    let mut ib = b.encode_utf16();
    loop {
        match (ia.next(), ib.next()) {
            (None, None) => return std::cmp::Ordering::Equal,
            (None, Some(_)) => return std::cmp::Ordering::Less,
            (Some(_), None) => return std::cmp::Ordering::Greater,
            (Some(x), Some(y)) => {
                if x != y {
                    return x.cmp(&y);
                }
            }
        }
    }
}

/// JS `number` → JSON-boundary value (`JSON.stringify` numeric semantics:
/// non-finite → null, integral → int).
pub fn js_number_value(x: f64) -> JsVal {
    if !x.is_finite() {
        return JsVal::Null;
    }
    if x == 0.0 {
        return JsVal::Number(0.0);
    }
    JsVal::Number(x)
}

/// `Number(v) || 0` at the JS JSON boundary.
pub fn js_number_or_zero_value(v: &JsVal) -> JsVal {
    let n = v.js_to_number();
    if n.is_nan() || n == 0.0 {
        JsVal::Number(0.0)
    } else {
        js_number_value(n)
    }
}

/// `Number(v) || 0` as f64.
pub fn js_number_or_zero_f64(v: &JsVal) -> f64 {
    let n = v.js_to_number();
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

/// JS Map key identity (SameValueZero-ish; type-prefixed to avoid collisions).
pub fn map_key(v: &JsVal) -> String {
    match v {
        JsVal::Undefined => "u".to_string(),
        JsVal::Null => "n".to_string(),
        JsVal::Bool(true) => "b1".to_string(),
        JsVal::Bool(false) => "b0".to_string(),
        JsVal::Number(n) => {
            if n.is_nan() {
                "dNaN".to_string()
            } else if *n == 0.0 {
                "d0".to_string()
            } else {
                format!("d{}", richer_core::jsnum::number_to_string(*n))
            }
        }
        JsVal::String(s) => format!("s{}", s),
        JsVal::Array(_) | JsVal::Object(_) => format!("o{}", v.js_json_stringify()),
    }
}

/// `normalizeTokenAddress(addr)` — lowercase + shape check (0x + 40 hex).
pub fn normalize_token_address(addr: Option<&JsVal>) -> Result<String, CaseCollectionError> {
    let raw = js_or_empty_string_checked(addr)?;
    let v = js_trim(&raw).to_lowercase();
    let bytes = v.as_bytes();
    let valid = bytes.len() == 42
        && bytes[0] == b'0'
        && bytes[1] == b'x'
        && bytes[2..]
            .iter()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !valid {
        return Err(CaseCollectionError::with_status(
            400,
            format!(
                "tokenAddress 形状非法（须 0x + 40 位 hex）: {}",
                raw_string(addr)
            ),
        ));
    }
    Ok(v)
}

/// `validateCollectionInput({ name, description = '' })`.
pub fn validate_collection_input(
    name: Option<&JsVal>,
    description: Option<&JsVal>,
) -> Result<(String, String), CaseCollectionError> {
    let name_str = match name {
        Some(JsVal::String(s)) if !s.is_empty() => s.clone(),
        _ => {
            return Err(CaseCollectionError::with_status(
                400,
                "name 必填（非空字符串）",
            ))
        }
    };
    let trimmed = js_trim(&name_str);
    if trimmed.is_empty() {
        return Err(CaseCollectionError::with_status(
            400,
            "name 必填（非空字符串）",
        ));
    }
    if trimmed.encode_utf16().count() > 120 {
        return Err(CaseCollectionError::with_status(400, "name 过长（≤120 字符）"));
    }
    let desc = or_default_trimmed(description)?;
    Ok((trimmed.to_string(), desc))
}

/// `normalizeTag(tag)` — trim + length ≤40 + no control chars.
pub fn normalize_tag(tag: Option<&JsVal>) -> Result<String, CaseCollectionError> {
    let raw = match tag {
        Some(JsVal::String(s)) => s.clone(),
        _ => {
            return Err(CaseCollectionError::with_status(400, "tag 必填（字符串）"));
        }
    };
    let v = js_trim(&raw);
    if v.is_empty() {
        return Err(CaseCollectionError::with_status(
            400,
            "tag 必填（非空字符串）",
        ));
    }
    if v.encode_utf16().count() > TAG_MAX_LEN {
        return Err(CaseCollectionError::with_status(
            400,
            format!(
                "tag 过长（≤{} 字符）: {}…",
                TAG_MAX_LEN,
                js_slice_prefix(v, 20)
            ),
        ));
    }
    if v.chars().any(|c| {
        let code = c as u32;
        code <= 0x1f || code == 0x7f
    }) {
        return Err(CaseCollectionError::with_status(400, "tag 含控制字符（非法）"));
    }
    Ok(v.to_string())
}

/// `normalizeTags(tags)` — array or comma-separated string, order-preserving
/// dedupe; any invalid item rejects the whole input.
pub fn normalize_tags(tags: Option<&JsVal>) -> Result<Vec<String>, CaseCollectionError> {
    let raw_items: Vec<JsVal> = match tags {
        Some(JsVal::Array(items)) => items.iter().cloned().collect(),
        other => {
            let s = js_or_empty_string_checked(other)?;
            if js_trim(&s).is_empty() {
                Vec::new()
            } else {
                s.split(',')
                    .map(|part| JsVal::str(part.to_string()))
                    .collect()
            }
        }
    };
    let mut out: Vec<String> = Vec::new();
    for item in &raw_items {
        let v = normalize_tag(Some(item))?;
        if out.iter().any(|x| x == &v) {
            continue;
        }
        out.push(v);
    }
    Ok(out)
}

/// `buildTokenMetaSnapshot(createRow)` — frozen raw payload + provenance keys.
pub fn build_token_meta_snapshot(create_row: &JsVal) -> JsVal {
    let payload = {
        let p = create_row.prop("payload");
        if p.js_truthy() {
            p
        } else {
            JsVal::object()
        }
    };
    let block_time_iso = {
        let b = create_row.prop("block_time");
        if b.js_truthy() {
            b
        } else {
            JsVal::Null
        }
    };
    let id_prop = create_row.prop("id");
    let source_event_id = if id_prop.is_nullish() {
        JsVal::Null
    } else {
        js_number_value(id_prop.js_to_number())
    };
    let platform = {
        let p = create_row.prop("platform");
        if p.js_truthy() {
            p
        } else {
            JsVal::str("fourmeme")
        }
    };
    JsVal::object_pairs([
        ("payload", payload),
        ("blockTimeIso", block_time_iso),
        ("sourceEventId", source_event_id),
        ("platform", platform),
    ])
}

/// JS `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i`.
pub fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    b.iter().enumerate().all(|(i, c)| match i {
        8 | 13 | 18 | 23 => *c == b'-',
        _ => c.is_ascii_hexdigit(),
    })
}

/// JS `Math.max(...values)` with NaN propagation.
pub fn js_max_ignore_nan(values: &[f64]) -> f64 {
    let mut any_nan = false;
    let mut out = f64::NEG_INFINITY;
    for &v in values {
        if v.is_nan() {
            any_nan = true;
            break;
        }
        if v > out {
            out = v;
        }
    }
    if any_nan {
        f64::NAN
    } else {
        out
    }
}
