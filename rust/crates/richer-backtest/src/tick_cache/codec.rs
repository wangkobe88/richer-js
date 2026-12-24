//! TickCache pure codec: constants, meta parse/validate/build, row id guards,
//! JS-compatible row sorting/serialization, SHA1 sidecar naming, sidecar schemas.

use std::cmp::Ordering;
use std::fmt;

use richer_core::jsnum;

use crate::js_json::{self, JsonValue};
use crate::sha::sha1_hex_str;
use crate::time_iso;

pub const CACHE_VERSION: f64 = 1.0;
pub const DEFAULT_REL_CACHE_DIR: &str = "data/tick-cache/backtest";
pub const DRAIN_THRESHOLD_BYTES: usize = 4 * 1024 * 1024;
pub const DELTA_COMPACTION_ROWS: usize = 300_000;
pub const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;
pub const FLAP_TOTAL_SUPPLY: f64 = 1e9;
pub const GANG_TOTAL_SUPPLY: f64 = 1e9;

pub const TICK_SELECT_COLUMNS: &str = "id, token_address, trade_type, trader_address, sender_address, price_bnb, price_usd, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform, quote_token";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TickCacheError(pub String);

impl TickCacheError {
    pub fn new(msg: impl Into<String>) -> Self {
        TickCacheError(msg.into())
    }
}

impl fmt::Display for TickCacheError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for TickCacheError {}

/// A cache row: exact JSON text + parsed JS id semantics.
#[derive(Debug, Clone, PartialEq)]
pub struct TickRow {
    pub raw: String,
    pub id_number: f64,
    pub id_text: String,
    /// Original JS value when constructed from a decoded object (`from_value`);
    /// preserves distinctions like -0 that the serialized `raw` text loses.
    pub body: Option<JsonValue>,
}

impl TickRow {
    /// Construct from an already-serialized JSON row. Validates JSON syntax and
    /// extracts `id` using JS `Number(row && row.id)` semantics.
    pub fn from_raw(raw: impl Into<String>) -> Result<TickRow, TickCacheError> {
        let raw = raw.into();
        let value = js_json::parse_json(&raw).map_err(TickCacheError::new)?;
        Ok(Self::from_parsed(raw, &value))
    }

    /// Construct from a JSON value, serializing with JS `JSON.stringify` rules.
    pub fn from_value(value: &JsonValue) -> TickRow {
        let raw = value.stringify();
        let mut row = Self::from_parsed(raw, value);
        row.body = Some(value.clone());
        row
    }

    fn from_parsed(raw: String, value: &JsonValue) -> TickRow {
        let (id_number, id_text) = extract_id(value);
        TickRow {
            raw,
            id_number,
            id_text,
            body: None,
        }
    }

    pub(crate) fn from_parsed_parts(raw: String, value: &JsonValue) -> TickRow {
        Self::from_parsed(raw, value)
    }

    /// String used in `_validateRowId` error messages: `JSON.stringify(row).slice(0,120)`.
    pub fn display_120(&self) -> String {
        crate::js_json::slice_utf16(&self.raw, 120)
    }
}

fn extract_id(row: &JsonValue) -> (f64, String) {
    match row {
        JsonValue::Object(_) => match row.get("id") {
            Some(v) => (v.js_to_number(), v.js_to_string()),
            None => (f64::NAN, "undefined".to_string()),
        },
        JsonValue::Null => (0.0, "null".to_string()),
        JsonValue::Bool(b) => (if *b { 1.0 } else { 0.0 }, if *b { "true" } else { "false" }.to_string()),
        JsonValue::Number(x) => (f64::NAN, jsnum::number_to_string(*x)),
        JsonValue::String(s) => (f64::NAN, s.clone()),
        JsonValue::Array(_) => (f64::NAN, row.js_to_string()),
        JsonValue::Raw(_) => (f64::NAN, "undefined".to_string()),
    }
}

/// JS `_validateRowId(row)`: Number(row && row.id) finite and <= MAX_SAFE_INTEGER.
pub fn validate_row_id(row: &TickRow) -> Result<f64, TickCacheError> {
    let id = row.id_number;
    if !id.is_finite() {
        return Err(TickCacheError(format!(
            "tick 行 id 非数值（row={}）",
            row.display_120()
        )));
    }
    if id > MAX_SAFE_INTEGER {
        return Err(TickCacheError(format!(
            "tick 行 id={} 超 Number.MAX_SAFE_INTEGER，JSON 往返丢精度，拒绝入缓存",
            row.id_text
        )));
    }
    Ok(id)
}

/// JS `_validateRowId(row)` for an arbitrary JS value (used by helper parity and
/// row construction). Uses `Number(row && row.id)` and JS `JSON.stringify(row)`.
pub fn validate_row_value(row: &JsonValue) -> Result<f64, TickCacheError> {
    let id = match row {
        JsonValue::Null => 0.0,
        JsonValue::Bool(b) => {
            if *b {
                // true && true.id -> true.id = undefined -> NaN
                f64::NAN
            } else {
                0.0
            }
        }
        JsonValue::Number(x) => {
            // number primitive: 0 falsy -> Number(0)=0; NaN falsy -> Number(NaN)=NaN;
            // other numbers truthy -> row.id undefined -> NaN.
            if *x == 0.0 {
                0.0
            } else {
                f64::NAN
            }
        }
        JsonValue::String(s) => {
            if s.is_empty() {
                0.0
            } else {
                f64::NAN
            }
        }
        JsonValue::Array(_) => f64::NAN,
        JsonValue::Object(_) => match row.get("id") {
            Some(v) => v.js_to_number(),
            None => f64::NAN,
        },
        JsonValue::Raw(raw) => return row_from_raw_validate(raw),
    };
    if !id.is_finite() {
        let disp = row.stringify();
        return Err(TickCacheError(format!(
            "tick 行 id 非数值（row={}）",
            crate::js_json::slice_utf16(&disp, 120)
        )));
    }
    if id > MAX_SAFE_INTEGER {
        let id_text = match row {
            JsonValue::Object(_) => row
                .get("id")
                .map(|v| v.js_to_string())
                .unwrap_or_else(|| "undefined".to_string()),
            _ => row.js_to_string(),
        };
        return Err(TickCacheError(format!(
            "tick 行 id={} 超 Number.MAX_SAFE_INTEGER，JSON 往返丢精度，拒绝入缓存",
            id_text
        )));
    }
    Ok(id)
}

fn row_from_raw_validate(raw: &str) -> Result<f64, TickCacheError> {
    let parsed = crate::js_json::parse_json(raw).map_err(TickCacheError::new)?;
    validate_row_value(&parsed)
}

/// Sort rows in place with JS `rows.sort((a,b)=>a.id-b.id)` semantics:
/// JS subtraction (ToNumber), NaN comparator treated as 0, stable sort.
pub fn sort_rows_by_id_js(rows: &mut [TickRow]) {
    rows.sort_by(|a, b| js_id_sub_cmp(a.id_number, b.id_number));
}

pub fn js_id_sub_cmp(a: f64, b: f64) -> Ordering {
    let d = a - b;
    if d.is_nan() || d == 0.0 {
        Ordering::Equal
    } else if d < 0.0 {
        Ordering::Less
    } else {
        Ordering::Greater
    }
}

/// Strict JS `===` on JSON values (number by value; NaN never equal; arrays/objects by reference).
pub fn js_strict_equal(a: &JsonValue, b: &JsonValue) -> bool {
    match (a, b) {
        (JsonValue::Null, JsonValue::Null) => true,
        (JsonValue::Bool(x), JsonValue::Bool(y)) => x == y,
        (JsonValue::Number(x), JsonValue::Number(y)) => x == y,
        (JsonValue::String(x), JsonValue::String(y)) => x == y,
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct TickCacheMeta {
    pub version: f64,
    pub max_id: f64,
    pub rows: f64,
    pub gzip_bytes: Option<f64>,
    pub saved_at: Option<String>,
    pub token_count: Option<f64>,
    pub columns_tag: Option<String>,
    pub base_max_id: f64,
    pub base_rows: f64,
    pub delta_rows: f64,
    pub delta_bytes: Option<f64>,
}

/// `_readMeta(metaPath, columnsTag)` on raw text. Any invalid shape -> None.
pub fn read_meta_str(text: &str, columns_tag: Option<&str>) -> Option<TickCacheMeta> {
    let m = js_json::parse_json(text).ok()?;
    let obj = m.as_object()?;
    let _ = obj;
    // JS `!m` / non-object handling: primitives fail subsequent checks.
    let version = m.get("version").and_then(|v| v.as_f64())?;
    if !(version == CACHE_VERSION && matches!(m.get("version"), Some(JsonValue::Number(_)))) {
        return None;
    }
    let max_id = match m.get("maxId") {
        Some(JsonValue::Number(x)) if x.is_finite() => *x,
        _ => return None,
    };
    let rows = match m.get("rows") {
        Some(JsonValue::Number(x)) if x.is_finite() => *x,
        _ => return None,
    };
    if let Some(tag) = columns_tag {
        let ok = matches!(m.get("columnsTag"), Some(JsonValue::String(s)) if s == tag);
        if !ok {
            return None;
        }
    }
    let get_field = |k: &str| -> Option<&JsonValue> { m.get(k) };
    let is_non_null = |k: &str| -> bool {
        match get_field(k) {
            None | Some(JsonValue::Null) => false,
            Some(_) => true,
        }
    };
    let has_delta_fields = is_non_null("baseMaxId")
        || is_non_null("baseRows")
        || is_non_null("deltaRows");
    let nonneg = |k: &str| -> Option<f64> {
        match get_field(k) {
            Some(JsonValue::Number(x)) if x.is_finite() && *x >= 0.0 => Some(*x),
            _ => None,
        }
    };
    let (base_max_id, base_rows, delta_rows) = if has_delta_fields {
        let bm = nonneg("baseMaxId")?;
        let br = nonneg("baseRows")?;
        let dr = nonneg("deltaRows")?;
        if br + dr != rows {
            return None;
        }
        (bm, br, dr)
    } else {
        (max_id, rows, 0.0)
    };
    let gzip_bytes = match get_field("gzipBytes") {
        Some(JsonValue::Number(x)) => Some(*x),
        _ => None,
    };
    let saved_at = match get_field("savedAt") {
        Some(JsonValue::String(s)) => Some(s.clone()),
        _ => None,
    };
    let token_count = match get_field("tokenCount") {
        Some(JsonValue::Number(x)) => Some(*x),
        _ => None,
    };
    let columns_tag_val = match get_field("columnsTag") {
        Some(JsonValue::String(s)) => Some(s.clone()),
        _ => None,
    };
    let delta_bytes = match get_field("deltaBytes") {
        Some(JsonValue::Number(x)) => Some(*x),
        _ => None,
    };
    Some(TickCacheMeta {
        version,
        max_id,
        rows,
        gzip_bytes,
        saved_at,
        token_count,
        columns_tag: columns_tag_val,
        base_max_id,
        base_rows,
        delta_rows,
        delta_bytes,
    })
}

pub fn meta_base_json(
    max_id: f64,
    rows: f64,
    gzip_bytes: f64,
    saved_at: &str,
    token_count: Option<usize>,
    columns_tag: Option<&str>,
) -> JsonValue {
    let token_count_val = match token_count {
        Some(n) => JsonValue::Number(n as f64),
        None => JsonValue::Null,
    };
    let columns_val = match columns_tag {
        Some(s) if !s.is_empty() => JsonValue::String(s.to_string()),
        _ => JsonValue::Null,
    };
    JsonValue::Object(vec![
        ("version".into(), JsonValue::Number(CACHE_VERSION)),
        ("maxId".into(), JsonValue::Number(max_id)),
        ("rows".into(), JsonValue::Number(rows)),
        ("gzipBytes".into(), JsonValue::Number(gzip_bytes)),
        ("savedAt".into(), JsonValue::String(saved_at.to_string())),
        ("tokenCount".into(), token_count_val),
        ("columnsTag".into(), columns_val),
        ("baseMaxId".into(), JsonValue::Number(max_id)),
        ("baseRows".into(), JsonValue::Number(rows)),
        ("deltaRows".into(), JsonValue::Number(0.0)),
    ])
}

#[allow(clippy::too_many_arguments)]
pub fn meta_delta_json(
    max_id: f64,
    rows: f64,
    gzip_bytes: f64,
    saved_at: &str,
    token_count: Option<usize>,
    columns_tag: Option<&str>,
    base_max_id: f64,
    base_rows: f64,
    delta_rows: f64,
    delta_bytes: f64,
) -> JsonValue {
    let token_count_val = match token_count {
        Some(n) => JsonValue::Number(n as f64),
        None => JsonValue::Null,
    };
    let columns_val = match columns_tag {
        Some(s) if !s.is_empty() => JsonValue::String(s.to_string()),
        _ => JsonValue::Null,
    };
    JsonValue::Object(vec![
        ("version".into(), JsonValue::Number(CACHE_VERSION)),
        ("maxId".into(), JsonValue::Number(max_id)),
        ("rows".into(), JsonValue::Number(rows)),
        ("gzipBytes".into(), JsonValue::Number(gzip_bytes)),
        ("savedAt".into(), JsonValue::String(saved_at.to_string())),
        ("tokenCount".into(), token_count_val),
        ("columnsTag".into(), columns_val),
        ("baseMaxId".into(), JsonValue::Number(base_max_id)),
        ("baseRows".into(), JsonValue::Number(base_rows)),
        ("deltaRows".into(), JsonValue::Number(delta_rows)),
        ("deltaBytes".into(), JsonValue::Number(delta_bytes)),
    ])
}

/// Serialize JSONL payload from raw rows (each line `JSON.stringify(row)` + `\n`).
/// JS `writeLine` only appends `\n` if the line does not already end with it.
pub fn build_jsonl_payload(rows: &[TickRow]) -> Vec<u8> {
    let mut out = Vec::new();
    for row in rows {
        out.extend_from_slice(row.raw.as_bytes());
        if !row.raw.ends_with('\n') {
            out.push(b'\n');
        }
    }
    out
}

// ── Sidecar naming / hashes ──

/// Engine cache directory scope for Case channel: `case-<lower>` (hyphen).
/// NOTE: planner grouping scope uses `case:<lower>` (colon) — not the directory name.
pub fn build_case_cache_scope_key(id: &str) -> String {
    format!("case-{}", id.to_lowercase())
}

/// Engine cache directory scope for window channel (identical to planner key).
pub fn build_window_cache_scope_key(start_ms: f64, end_ms: f64) -> Result<String, String> {
    crate::time_iso::window_scope_key(start_ms, end_ms)
}

pub fn platform_key(platforms: &[String]) -> String {
    let mut sorted: Vec<&str> = platforms.iter().map(|s| s.as_str()).collect();
    sorted.sort();
    sorted.join("+")
}

pub fn token_meta_filename(scope_key: &str, platform_key: &str) -> String {
    let input = format!("{}|{}", scope_key, platform_key);
    let h = sha1_hex_str(&input);
    format!("token-meta-{}.json", &h[..16])
}

pub fn addr_digest(addresses: &[String]) -> String {
    let mut sorted: Vec<&str> = addresses.iter().map(|s| s.as_str()).collect();
    sorted.sort();
    sha1_hex_str(&sorted.join(","))
}

/// JS template-string interpolation of a nullable number (`null` -> "null").
pub fn opt_num_template(v: Option<f64>) -> String {
    match v {
        Some(x) => jsnum::number_to_string(x),
        None => "null".to_string(),
    }
}

pub fn graduation_filename(
    scope_key: &str,
    platform_key: &str,
    start_ms: Option<f64>,
    end_ms: Option<f64>,
    addr_digest_hex: &str,
) -> String {
    let input = format!(
        "{}|{}|{}|{}|{}",
        scope_key,
        platform_key,
        opt_num_template(start_ms),
        opt_num_template(end_ms),
        addr_digest_hex
    );
    let h = sha1_hex_str(&input);
    format!("graduation-{}.json", &h[..16])
}

// ── Window token-meta nine-key mapping (B11 / M2-T1 contract) ──

/// JS `Number(x) || 0` for JSON values (truthy finite/nonzero -> number, else 0).
pub fn js_number_or_zero(v: Option<&JsonValue>) -> f64 {
    let n = v.map(|x| x.js_to_number()).unwrap_or(f64::NAN);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

fn js_or_default(v: Option<&JsonValue>, default: JsonValue) -> JsonValue {
    match v {
        Some(x) if x.truthy() => x.clone(),
        _ => default,
    }
}

/// `tokenMetaFromCreatePayload(row.platform, row.payload, row.block_time)`.
/// Returns the nine-key object with fixed key order.
pub fn token_meta_from_create_payload(
    row_platform: Option<&JsonValue>,
    payload: Option<&JsonValue>,
    block_time: Option<&JsonValue>,
) -> JsonValue {
    let plat: String = match row_platform {
        Some(JsonValue::String(s)) if !s.is_empty() => s.clone(),
        Some(v) if v.truthy() => v.js_to_string(),
        _ => "fourmeme".to_string(),
    };
    let empty = JsonValue::Object(Vec::new());
    let p = match payload {
        Some(v) if v.truthy() => v,
        _ => &empty,
    };
    let p_get = |k: &str| -> Option<&JsonValue> { p.get(k) };
    let mut total_supply = js_number_or_zero(p_get("totalSupply"));
    if plat == "flap" {
        total_supply = FLAP_TOTAL_SUPPLY;
    } else if plat == "gang" {
        total_supply = GANG_TOTAL_SUPPLY;
    }
    let symbol = js_or_default(p_get("symbol"), JsonValue::String(String::new()));
    let name = js_or_default(p_get("name"), JsonValue::String(String::new()));
    let created_at_sec = match block_time {
        Some(v) if v.truthy() => {
            let ms = time_iso::js_date_value_ms(Some(v));
            JsonValue::Number(ms / 1000.0)
        }
        _ => JsonValue::Null,
    };
    let creator = js_or_default(p_get("creator"), JsonValue::Null);
    let grad_n = p_get("gradAmtBnb")
        .map(|v| v.js_to_number())
        .unwrap_or(f64::NAN);
    let graduation_threshold = if grad_n > 0.0 {
        JsonValue::Number(grad_n)
    } else {
        JsonValue::Null
    };
    let create_tx = js_or_default(p_get("txHash"), JsonValue::Null);
    let launch_price = match p_get("launchPriceBnb") {
        Some(JsonValue::Number(x)) if *x > 0.0 => JsonValue::Number(*x),
        _ => JsonValue::Null,
    };
    JsonValue::Object(vec![
        ("symbol".into(), symbol),
        ("name".into(), name),
        ("platform".into(), JsonValue::String(plat)),
        ("createdAtSec".into(), created_at_sec),
        ("totalSupply".into(), JsonValue::Number(total_supply)),
        ("creator".into(), creator),
        ("graduationThresholdBnb".into(), graduation_threshold),
        ("createTxHash".into(), create_tx),
        ("launchPriceBnb".into(), launch_price),
    ])
}

/// `new Date(ms).toISOString()` formatted value from injected clock.
pub fn iso_from_clock(now_ms: f64) -> String {
    time_iso::now_iso_or_placeholder(now_ms)
}

