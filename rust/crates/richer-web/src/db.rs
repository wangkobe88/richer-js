//! DB injection surface + in-memory PostgREST-like fake used by fixtures and
//! unit tests. W1 routes never touch the DB; W2 routes reach it only through
//! this trait so parity tests record every call (`db_calls`).
//!
//! The production PostgREST adapter lives in `db_http.rs` and is wired only by
//! the binary (pure logic modules never touch the network).

use std::collections::BTreeMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{Map as JsonMap, Value};

use crate::config::KeySource;

#[derive(Debug, Clone, PartialEq)]
pub struct DbCall {
    pub table: String,
    /// `select | insert | update | upsert | delete | count_head`
    pub op: String,
    pub columns: Option<String>,
    /// Filters and order clauses in invocation order as `[op, column, value]`.
    /// Order entries use op `"order"` and value `"asc" | "desc"`.
    pub filters: Vec<(String, String, Value)>,
    /// `"exact"` when `.select(..., {count:'exact'})` was requested.
    pub count: Option<String>,
    pub range: Option<(i64, i64)>,
    pub limit: Option<i64>,
    /// `"single"` | `"maybeSingle"`
    pub single: Option<String>,
    pub body: Option<Value>,
    /// Upsert conflict target (`onConflict`) — internal FakeDb semantics only,
    /// not serialized into `db_calls` (baseline recorder does not log opts).
    pub on_conflict: Option<String>,
    /// Upsert `ignoreDuplicates` flag — internal FakeDb semantics only.
    pub ignore_duplicates: Option<bool>,
}

impl DbCall {
    pub fn new(table: impl Into<String>, op: impl Into<String>) -> Self {
        Self {
            table: table.into(),
            op: op.into(),
            columns: None,
            filters: Vec::new(),
            count: None,
            range: None,
            limit: None,
            single: None,
            body: None,
            on_conflict: None,
            ignore_duplicates: None,
        }
    }

    pub fn to_json(&self) -> Value {
        let mut obj = JsonMap::new();
        obj.insert("table".to_string(), Value::String(self.table.clone()));
        obj.insert("op".to_string(), Value::String(self.op.clone()));
        if let Some(cols) = &self.columns {
            obj.insert("columns".to_string(), Value::String(cols.clone()));
        }
        let filters: Vec<Value> = self
            .filters
            .iter()
            .map(|(op, col, val)| {
                Value::Array(vec![
                    Value::String(op.clone()),
                    Value::String(col.clone()),
                    val.clone(),
                ])
            })
            .collect();
        obj.insert("filters".to_string(), Value::Array(filters));
        if let Some(count) = &self.count {
            obj.insert("count".to_string(), Value::String(count.clone()));
        }
        if let Some((start, end)) = self.range {
            obj.insert(
                "range".to_string(),
                Value::Array(vec![Value::from(start), Value::from(end)]),
            );
        }
        if let Some(limit) = self.limit {
            obj.insert("limit".to_string(), Value::from(limit));
        }
        if let Some(single) = &self.single {
            obj.insert("single".to_string(), Value::String(single.clone()));
        }
        let body_value = match &self.body {
            Some(v) => v.clone(),
            None => Value::Null,
        };
        obj.insert("body".to_string(), body_value);
        Value::Object(obj)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DbError {
    pub message: String,
    pub code: Option<String>,
    pub details: Option<String>,
}

impl DbError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
            details: None,
        }
    }

    pub fn with_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
            details: None,
        }
    }

    pub fn pgrst116() -> Self {
        Self::with_code(
            "PGRST116",
            "JSON object requested, multiple (or no) rows returned",
        )
    }
}

#[derive(Debug, Clone, Default)]
pub struct DbResponse {
    pub rows: Vec<Value>,
    pub count: Option<i64>,
}

pub trait WebDb: Send + Sync {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError>;
    fn key_source(&self) -> Option<KeySource>;
}

/// In-memory PostgREST-like fake driven by fixture `fake_db.state` /
/// `fake_db.errors` (+ optional `fake_db.responses` row override).
enum FakeErrorSpec {
    Always(DbError),
    Sequence(Vec<Option<DbError>>),
}

struct SyntheticResponse {
    /// Per-call page sizes (last entry repeats if more calls occur).
    page_sizes: Vec<usize>,
    /// Row template cloned `page_size` times per call.
    row: Value,
    /// Optional `count` override (`null` = explicit null).
    count: Option<Option<i64>>,
    cursor: AtomicUsize,
}

struct FakeResponseSpec {
    rows: Vec<Value>,
    /// Optional `count` override (`null` = explicit null); used by W4 to
    /// exercise count-reconcile guards without huge synthetic row sets.
    count: Option<Option<i64>>,
    /// W6: synthetic paged responses for series guard-order fixtures.
    synthetic: Option<SyntheticResponse>,
}

pub struct FakeDb {
    state: Mutex<BTreeMap<String, Vec<Value>>>,
    errors: BTreeMap<String, FakeErrorSpec>,
    error_cursors: Mutex<BTreeMap<String, usize>>,
    responses: BTreeMap<String, FakeResponseSpec>,
    calls: Mutex<Vec<DbCall>>,
    key_source: Option<KeySource>,
}

impl FakeDb {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(BTreeMap::new()),
            errors: BTreeMap::new(),
            error_cursors: Mutex::new(BTreeMap::new()),
            responses: BTreeMap::new(),
            calls: Mutex::new(Vec::new()),
            key_source: None,
        }
    }

    pub fn with_key_source(mut self, source: KeySource) -> Self {
        self.key_source = Some(source);
        self
    }

    /// Build from fixture JSON objects (`state`: table -> rows;
    /// `errors`: "table.op" -> {message, code, details}).
    pub fn from_fixture(state: Option<&Value>, errors: Option<&Value>) -> Result<Self, String> {
        Self::from_fixture_full(state, errors, None)
    }

    pub fn from_fixture_full(
        state: Option<&Value>,
        errors: Option<&Value>,
        responses: Option<&Value>,
    ) -> Result<Self, String> {
        let mut db = Self::new();
        if let Some(Value::Object(state_map)) = state {
            let mut map = BTreeMap::new();
            for (table, rows_val) in state_map {
                match rows_val {
                    Value::Array(rows) => {
                        map.insert(table.clone(), rows.clone());
                    }
                    Value::Null => {
                        map.insert(table.clone(), Vec::new());
                    }
                    other => {
                        return Err(format!(
                            "fake_db.state[{table}] 须为数组，实际: {other}"
                        ));
                    }
                }
            }
            db.state = Mutex::new(map);
        }
        fn parse_db_error(key: &str, val: &Value) -> Result<Option<DbError>, String> {
            if val.is_null() {
                return Ok(None);
            }
            let obj = match val {
                Value::Object(m) => m,
                _ => return Err(format!("fake_db.errors[{key}] 须为对象或 null")),
            };
            let message = match obj.get("message").and_then(Value::as_str) {
                Some(s) => s.to_string(),
                None => String::new(),
            };
            let code = obj
                .get("code")
                .and_then(Value::as_str)
                .map(str::to_string);
            let details = obj
                .get("details")
                .and_then(Value::as_str)
                .map(str::to_string);
            Ok(Some(DbError {
                message,
                code,
                details,
            }))
        }
        if let Some(Value::Object(err_map)) = errors {
            for (key, val) in err_map {
                match val {
                    // Array = per-call sequence (`null` entry = no error for that call).
                    Value::Array(seq) => {
                        let mut specs = Vec::new();
                        for item in seq {
                            specs.push(parse_db_error(key, item)?);
                        }
                        db.errors.insert(key.clone(), FakeErrorSpec::Sequence(specs));
                    }
                    _ => {
                        let err = parse_db_error(key, val)?
                            .ok_or_else(|| format!("fake_db.errors[{key}] 须为对象"))?;
                        db.errors.insert(key.clone(), FakeErrorSpec::Always(err));
                    }
                }
            }
        }
        if let Some(Value::Object(resp_map)) = responses {
            for (key, val) in resp_map {
                match val {
                    Value::Array(rows) => {
                        db.responses.insert(
                            key.clone(),
                            FakeResponseSpec {
                                rows: rows.clone(),
                                count: None,
                                synthetic: None,
                            },
                        );
                    }
                    Value::Object(obj) => {
                        let rows = obj
                            .get("rows")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default();
                        let count = match obj.get("count") {
                            Some(Value::Null) => Some(None),
                            Some(Value::Number(n)) => match n.as_i64() {
                                Some(v) => Some(Some(v)),
                                None => {
                                    return Err(format!(
                                        "fake_db.responses[{key}].count 须为整数或 null"
                                    ))
                                }
                            },
                            Some(other) => {
                                return Err(format!(
                                    "fake_db.responses[{key}].count 须为整数或 null，实际: {other}"
                                ))
                            }
                            None => None,
                        };
                        let synthetic = match obj.get("synthetic") {
                            Some(Value::Object(syn)) => {
                                let mut page_sizes: Vec<usize> = Vec::new();
                                if let Some(Value::Array(items)) = syn.get("page_sizes") {
                                    for item in items {
                                        let n = item.as_u64().ok_or_else(|| {
                                            format!(
                                                "fake_db.responses[{key}].synthetic.page_sizes 须为非负整数"
                                            )
                                        })?;
                                        page_sizes.push(n as usize);
                                    }
                                } else if syn.get("page_sizes").is_some() {
                                    return Err(format!(
                                        "fake_db.responses[{key}].synthetic.page_sizes 须为数组"
                                    ));
                                }
                                let row = syn.get("row").cloned().unwrap_or(Value::Null);
                                let syn_count = match syn.get("count") {
                                    Some(Value::Null) => Some(None),
                                    Some(Value::Number(n)) => match n.as_i64() {
                                        Some(v) => Some(Some(v)),
                                        None => {
                                            return Err(format!(
                                                "fake_db.responses[{key}].synthetic.count 须为整数或 null"
                                            ))
                                        }
                                    },
                                    Some(other) => {
                                        return Err(format!(
                                            "fake_db.responses[{key}].synthetic.count 须为整数或 null，实际: {other}"
                                        ))
                                    }
                                    None => None,
                                };
                                Some(SyntheticResponse {
                                    page_sizes,
                                    row,
                                    count: syn_count,
                                    cursor: AtomicUsize::new(0),
                                })
                            }
                            None => None,
                            Some(other) => {
                                return Err(format!(
                                    "fake_db.responses[{key}].synthetic 须为对象，实际: {other}"
                                ))
                            }
                        };
                        db.responses.insert(
                            key.clone(),
                            FakeResponseSpec {
                                rows,
                                count,
                                synthetic,
                            },
                        );
                    }
                    other => {
                        return Err(format!(
                            "fake_db.responses[{key}] 须为数组或 {{rows}}，实际: {other}"
                        ));
                    }
                }
            }
        }
        Ok(db)
    }

    pub fn calls(&self) -> Vec<DbCall> {
        match self.calls.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }

    pub fn calls_json(&self) -> Vec<Value> {
        self.calls().iter().map(DbCall::to_json).collect()
    }

    pub fn state_snapshot(&self) -> BTreeMap<String, Vec<Value>> {
        match self.state.lock() {
            Ok(guard) => guard.clone(),
            Err(poisoned) => poisoned.into_inner().clone(),
        }
    }
}

impl Default for FakeDb {
    fn default() -> Self {
        Self::new()
    }
}

fn json_value_matches_string(value: &Value, target: &str) -> bool {
    match value {
        Value::String(s) => s == target,
        Value::Bool(b) => {
            if *b {
                target == "true"
            } else {
                target == "false"
            }
        }
        Value::Number(n) => {
            let s = n
                .as_f64()
                .map(richer_core::jsnum::number_to_string)
                .unwrap_or_else(|| n.to_string());
            s == target
        }
        _ => false,
    }
}

fn js_eq(row_val: Option<&Value>, filter_val: &Value) -> bool {
    let rv = match row_val {
        Some(v) => v,
        None => return matches!(filter_val, Value::Null),
    };
    if matches!(filter_val, Value::Null) {
        return rv.is_null();
    }
    if let Value::String(s) = filter_val {
        return json_value_matches_string(rv, s);
    }
    match (rv, filter_val) {
        (Value::Bool(a), Value::Bool(b)) => a == b,
        (Value::Number(a), Value::Number(b)) => match (a.as_f64(), b.as_f64()) {
            (Some(x), Some(y)) => x == y,
            _ => a == b,
        },
        (Value::String(a), Value::String(b)) => a == b,
        (Value::Array(a), Value::Array(b)) => a == b,
        (Value::Object(a), Value::Object(b)) => Value::Object(a.clone()) == Value::Object(b.clone()),
        _ => {
            // Loose coercion: filter value string vs scalar row value above.
            false
        }
    }
}

fn is_pure_number_string(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    let bytes = t.as_bytes();
    let mut i = 0usize;
    if bytes[i] == b'+' || bytes[i] == b'-' {
        i += 1;
    }
    let mut digits = 0usize;
    let mut dots = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_digit() {
            digits += 1;
        } else if b == b'.' {
            dots += 1;
            if dots > 1 {
                return false;
            }
        } else {
            return false;
        }
        i += 1;
    }
    digits > 0
}

fn js_to_number_for_compare(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) if is_pure_number_string(s) => {
            let parsed = richer_core::jsnum::parse_float(s.trim());
            if parsed.is_nan() {
                None
            } else {
                Some(parsed)
            }
        }
        _ => None,
    }
}

/// Parse a stored order direction (`"asc" | "desc"` with optional
/// `.nullsfirst` / `.nullslast` suffix) into `(desc, nulls_first)`.
fn parse_order_dir(val: &Value) -> (bool, bool) {
    let text = match val {
        Value::String(s) => s.as_str(),
        _ => "asc",
    };
    let desc = text == "desc" || text.starts_with("desc.");
    // PostgreSQL default: ASC nulls last, DESC nulls first.
    let default_nulls_first = desc;
    let nulls_first = if text.ends_with(".nullsfirst") {
        true
    } else if text.ends_with(".nullslast") {
        false
    } else {
        default_nulls_first
    };
    (desc, nulls_first)
}

fn order_cmp(
    a: Option<&Value>,
    b: Option<&Value>,
    desc: bool,
    nulls_first: bool,
) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    // NULL ordering: default PostgreSQL ASC nulls last / DESC nulls first,
    // unless explicit `.nullsfirst` / `.nullslast` was requested. Missing JSON
    // keys behave as NULL.
    let a = a.filter(|v| !v.is_null());
    let b = b.filter(|v| !v.is_null());
    match (a, b) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => {
            if nulls_first {
                Ordering::Less
            } else {
                Ordering::Greater
            }
        }
        (Some(_), None) => {
            if nulls_first {
                Ordering::Greater
            } else {
                Ordering::Less
            }
        }
        (Some(va), Some(vb)) => {
            let base = match (js_to_number_for_compare(va), js_to_number_for_compare(vb)) {
                (Some(x), Some(y)) => x.partial_cmp(&y).unwrap_or(Ordering::Equal),
                _ => {
                    let sa = crate::js::to_string_js(va);
                    let sb = crate::js::to_string_js(vb);
                    crate::js::string_cmp_js(&sa, &sb)
                }
            };
            if desc {
                base.reverse()
            } else {
                base
            }
        }
    }
}

fn compare_values(row_val: Option<&Value>, filter_val: &Value) -> Option<std::cmp::Ordering> {
    let rv = row_val?;
    if rv.is_null() || filter_val.is_null() {
        return None;
    }
    if let (Some(a), Some(b)) = (
        js_to_number_for_compare(rv),
        js_to_number_for_compare(filter_val),
    ) {
        return a.partial_cmp(&b);
    }
    let sa = crate::js::to_string_js(rv);
    let sb = crate::js::to_string_js(filter_val);
    Some(sa.cmp(&sb))
}

fn ilike_match(value: Option<&Value>, pattern: &str) -> bool {
    let text = match value {
        Some(v) => crate::js::to_string_js(v).to_lowercase(),
        None => return false,
    };
    let pat = pattern.to_lowercase();
    if !pat.contains('%') && !pat.contains('_') {
        return text == pat;
    }
    let parts: Vec<&str> = pat.split('%').collect();
    let mut pos = 0usize;
    for (i, part) in parts.iter().enumerate() {
        if part.is_empty() {
            continue;
        }
        if i == 0 && !pat.starts_with('%') {
            if !text[pos..].starts_with(part) {
                return false;
            }
            pos += part.len();
        } else if i == parts.len() - 1 && !pat.ends_with('%') {
            if !text.ends_with(part) {
                return false;
            }
        } else {
            match text[pos..].find(part) {
                Some(idx) => pos += idx + part.len(),
                None => return false,
            }
        }
    }
    true
}

fn split_top_level(expr: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut depth = 0i32;
    let mut current = String::new();
    for ch in expr.chars() {
        match ch {
            '(' => {
                depth += 1;
                current.push(ch);
            }
            ')' => {
                depth -= 1;
                current.push(ch);
            }
            c if c == sep && depth == 0 => {
                out.push(std::mem::take(&mut current));
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

fn eval_or_clause(row: &JsonMap<String, Value>, clause: &str) -> bool {
    let c = clause.trim();
    if let Some(inner) = c.strip_prefix("and(").and_then(|s| s.strip_suffix(')')) {
        return split_top_level(inner, ',')
            .iter()
            .all(|part| eval_or_clause(row, part));
    }
    if let Some(inner) = c.strip_prefix("or(").and_then(|s| s.strip_suffix(')')) {
        return split_top_level(inner, ',')
            .iter()
            .any(|part| eval_or_clause(row, part));
    }
    // leaf: col.op.value (op in eq/neq/gt/gte/lt/lte/is/not/is)
    let col_end = match c.find('.') {
        Some(idx) => idx,
        None => return false,
    };
    let col = &c[..col_end];
    let rest = &c[col_end + 1..];
    let (op, val_str) = match rest.find('.') {
        Some(idx) => (&rest[..idx], &rest[idx + 1..]),
        None => return false,
    };
    let rv = resolve_column(row, col);
    let rv_ref = rv.as_ref();
    match op {
        "eq" => js_eq(rv_ref, &Value::String(val_str.to_string())),
        "neq" => !js_eq(rv_ref, &Value::String(val_str.to_string())),
        "gt" => compare_values(rv_ref, &Value::String(val_str.to_string()))
            == Some(std::cmp::Ordering::Greater),
        "gte" => matches!(
            compare_values(rv_ref, &Value::String(val_str.to_string())),
            Some(std::cmp::Ordering::Greater) | Some(std::cmp::Ordering::Equal)
        ),
        "lt" => compare_values(rv_ref, &Value::String(val_str.to_string()))
            == Some(std::cmp::Ordering::Less),
        "lte" => matches!(
            compare_values(rv_ref, &Value::String(val_str.to_string())),
            Some(std::cmp::Ordering::Less) | Some(std::cmp::Ordering::Equal)
        ),
        "is" => {
            if val_str == "null" {
                rv_ref.map(Value::is_null).unwrap_or(true)
            } else {
                rv_ref.map(|v| !v.is_null()).unwrap_or(false)
            }
        }
        "ilike" => ilike_match(rv_ref, val_str),
        _ => false,
    }
}

/// Resolve a PostgREST column reference, including JSON paths such as
/// `metadata->pointType` (object extraction) and `metadata->tpaGate->>status`
/// (text extraction).
fn resolve_column(row: &JsonMap<String, Value>, column: &str) -> Option<Value> {
    if !column.contains("->") {
        return row.get(column).cloned();
    }
    // Parse `a->b->>c`: segments + per-transition text-extract flag.
    let mut segments: Vec<String> = Vec::new();
    let mut text_flags: Vec<bool> = Vec::new();
    let mut rest = column;
    while let Some(idx) = rest.find("->") {
        segments.push(rest[..idx].to_string());
        let after = &rest[idx + 2..];
        if let Some(stripped) = after.strip_prefix('>') {
            text_flags.push(true);
            rest = stripped;
        } else {
            text_flags.push(false);
            rest = after;
        }
    }
    segments.push(rest.to_string());
    let first = segments.first()?;
    let mut current = row.get(first)?.clone();
    for (i, key) in segments.iter().enumerate().skip(1) {
        current = match &current {
            Value::Object(map) => map.get(key)?.clone(),
            _ => return None,
        };
        if i - 1 < text_flags.len() && text_flags[i - 1] {
            current = Value::String(crate::js::to_string_js(&current));
        }
    }
    Some(current)
}

fn project_row(row: &JsonMap<String, Value>, columns: Option<&str>) -> Value {
    let cols = match columns {
        Some(c) if c.trim() != "*" && !c.trim().is_empty() => c,
        _ => return Value::Object(row.clone()),
    };
    let mut out = JsonMap::new();
    for raw_col in cols.split(',') {
        let col = raw_col.trim();
        if col.is_empty() {
            continue;
        }
        if col.contains("->") {
            // JSON path projection: flattened key = last path segment, omitted
            // when missing (PostgREST behaviour relied on by point-types).
            if let Some(v) = resolve_column(row, col) {
                let key = col
                    .rsplit("->>")
                    .next()
                    .and_then(|s| s.rsplit("->").next())
                    .unwrap_or(col)
                    .to_string();
                out.insert(key, v);
            }
        } else {
            let v = row.get(col).cloned().unwrap_or(Value::Null);
            out.insert(col.to_string(), v);
        }
    }
    Value::Object(out)
}

fn resolve_filters(call: &DbCall) -> Result<(Vec<std::cmp::Ordering>, bool), DbError> {
    // Returns (orders, any_ilike_unused). We keep this helper only to catch
    // unsupported filter ops early.
    let mut orders = Vec::new();
    for (op, col, val) in &call.filters {
        match op.as_str() {
            "eq" | "neq" | "in" | "gt" | "gte" | "lt" | "lte" | "ilike" | "is" | "not_is"
            | "or" => {}
            "order" => {
                let desc = matches!(val, Value::String(s) if s == "desc" || s.starts_with("desc."));
                orders.push((col.clone(), desc));
            }
            _ => {
                return Err(DbError::new(format!(
                    "unsupported filter op {op} on {col}"
                )));
            }
        }
    }
    let _ = &mut orders;
    Ok((Vec::new(), false))
}

fn passes_filters(row: &JsonMap<String, Value>, call: &DbCall) -> bool {
    for (op, col, val) in &call.filters {
        match op.as_str() {
            "order" => {}
            "eq" => {
                let rv = resolve_column(row, col);
                if !js_eq(rv.as_ref(), val) {
                    return false;
                }
            }
            "neq" => {
                let rv = resolve_column(row, col);
                if js_eq(rv.as_ref(), val) {
                    return false;
                }
            }
            "in" => {
                let list = match val.as_array() {
                    Some(items) => items,
                    None => return false,
                };
                let rv = resolve_column(row, col);
                if !list.iter().any(|item| js_eq(rv.as_ref(), item)) {
                    return false;
                }
            }
            "gt" | "gte" | "lt" | "lte" => {
                let rv = resolve_column(row, col);
                let ord = match compare_values(rv.as_ref(), val) {
                    Some(o) => o,
                    None => return false,
                };
                let ok = match op.as_str() {
                    "gt" => ord == std::cmp::Ordering::Greater,
                    "gte" => ord != std::cmp::Ordering::Less,
                    "lt" => ord == std::cmp::Ordering::Less,
                    "lte" => ord != std::cmp::Ordering::Greater,
                    _ => false,
                };
                if !ok {
                    return false;
                }
            }
            "ilike" => {
                let pattern = match val {
                    Value::String(s) => s.as_str(),
                    _ => return false,
                };
                let rv = resolve_column(row, col);
                if !ilike_match(rv.as_ref(), pattern) {
                    return false;
                }
            }
            "is" => {
                let rv = resolve_column(row, col);
                let is_null = rv.as_ref().map(Value::is_null).unwrap_or(true);
                let want_null = val.is_null();
                if is_null != want_null {
                    return false;
                }
            }
            "not_is" => {
                let rv = resolve_column(row, col);
                let is_null = rv.as_ref().map(Value::is_null).unwrap_or(true);
                let want_null = val.is_null();
                if want_null {
                    // not(col, 'is', null) => col IS NOT NULL
                    if is_null {
                        return false;
                    }
                } else if !is_null {
                    return false;
                }
            }
            "or" => {
                let expr = match val {
                    Value::String(s) => s.as_str(),
                    _ => return false,
                };
                if !split_top_level(expr, ',')
                    .iter()
                    .any(|part| eval_or_clause(row, part))
                {
                    return false;
                }
            }
            _ => return false,
        }
    }
    true
}

fn apply_order(rows: &mut [Value], call: &DbCall) {
    let orders: Vec<(String, bool, bool)> = call
        .filters
        .iter()
        .filter(|(op, _, _)| op == "order")
        .map(|(_, col, val)| {
            let (desc, nulls_first) = parse_order_dir(val);
            (col.clone(), desc, nulls_first)
        })
        .collect();
    if orders.is_empty() {
        return;
    }
    rows.sort_by(|a, b| {
        let ma = a.as_object();
        let mb = b.as_object();
        for (col, desc, nulls_first) in &orders {
            let va = ma.and_then(|m| resolve_column(m, col));
            let vb = mb.and_then(|m| resolve_column(m, col));
            let ord = order_cmp(va.as_ref(), vb.as_ref(), *desc, *nulls_first);
            if ord != std::cmp::Ordering::Equal {
                return ord;
            }
        }
        std::cmp::Ordering::Equal
    });
}

fn slice_range(rows: &[Value], call: &DbCall) -> Result<Vec<Value>, DbError> {
    if let Some((start, end)) = call.range {
        if start < 0 || end < start {
            return Err(DbError::with_code(
                "PGRST103",
                "Requested range not satisfiable",
            ));
        }
        let s = start as usize;
        let e = (end as usize).saturating_add(1);
        if s >= rows.len() {
            return Ok(Vec::new());
        }
        let end_idx = e.min(rows.len());
        return Ok(rows[s..end_idx].to_vec());
    }
    if let Some(limit) = call.limit {
        if limit < 0 {
            return Err(DbError::with_code("2201W", "LIMIT must not be negative"));
        }
        let n = (limit as usize).min(rows.len());
        return Ok(rows[..n].to_vec());
    }
    Ok(rows.to_vec())
}

fn unique_rows(values: &[Value]) -> Vec<Value> {
    let mut out = Vec::new();
    for v in values {
        if let Value::Object(map) = v {
            out.push(Value::Object(map.clone()));
        }
    }
    out
}

fn delete_child_rows_by_member_keys(
    tables: &mut BTreeMap<String, Vec<Value>>,
    collection_id: &Value,
    token_address: &Value,
) {
    for child in ["case_ticks", "case_events"] {
        if let Some(rows) = tables.get_mut(child) {
            rows.retain(|row| {
                let same_col = row
                    .get("collection_id")
                    .map(|v| js_eq(Some(v), collection_id))
                    .unwrap_or(false);
                let same_tok = row
                    .get("token_address")
                    .map(|v| js_eq(Some(v), token_address))
                    .unwrap_or(false);
                !(same_col && same_tok)
            });
        }
    }
}

/// Postgres FK `ON DELETE CASCADE` emulation for the four case tables.
fn cascade_case_deletes(
    tables: &mut BTreeMap<String, Vec<Value>>,
    deleted_table: &str,
    removed: &[Value],
) {
    if deleted_table == "case_collection_tokens" {
        for row in removed {
            if let (Some(cid), Some(addr)) =
                (row.get("collection_id"), row.get("token_address"))
            {
                delete_child_rows_by_member_keys(tables, cid, addr);
            }
        }
    } else if deleted_table == "case_collections" {
        let ids: Vec<Value> = removed
            .iter()
            .filter_map(|row| row.get("id").cloned())
            .collect();
        if ids.is_empty() {
            return;
        }
        let mut removed_members: Vec<Value> = Vec::new();
        if let Some(members) = tables.get_mut("case_collection_tokens") {
            let mut kept = Vec::new();
            for row in members.drain(..) {
                let hit = row
                    .get("collection_id")
                    .map(|cid| ids.iter().any(|id| js_eq(Some(cid), id)))
                    .unwrap_or(false);
                if hit {
                    removed_members.push(row);
                } else {
                    kept.push(row);
                }
            }
            *members = kept;
        }
        for row in &removed_members {
            if let (Some(cid), Some(addr)) =
                (row.get("collection_id"), row.get("token_address"))
            {
                delete_child_rows_by_member_keys(tables, cid, addr);
            }
        }
    }
}

impl WebDb for FakeDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        match self.calls.lock() {
            Ok(mut guard) => guard.push(call.clone()),
            Err(poisoned) => poisoned.into_inner().push(call.clone()),
        }
        let err_key = format!("{}.{}", call.table, call.op);
        match self.errors.get(&err_key) {
            Some(FakeErrorSpec::Always(err)) => return Err(err.clone()),
            Some(FakeErrorSpec::Sequence(seq)) => {
                let idx = match self.error_cursors.lock() {
                    Ok(mut guard) => {
                        let entry = guard.entry(err_key.clone()).or_insert(0);
                        let i = *entry;
                        *entry += 1;
                        i
                    }
                    Err(poisoned) => {
                        let mut guard = poisoned.into_inner();
                        let entry = guard.entry(err_key.clone()).or_insert(0);
                        let i = *entry;
                        *entry += 1;
                        i
                    }
                };
                if let Some(Some(err)) = seq.get(idx) {
                    return Err(err.clone());
                }
            }
            None => {}
        }
        if let Some(spec) = self.responses.get(&err_key) {
            if let Some(syn) = &spec.synthetic {
                let idx = syn.cursor.fetch_add(1, Ordering::SeqCst);
                let size = if syn.page_sizes.is_empty() {
                    0
                } else {
                    syn.page_sizes[idx.min(syn.page_sizes.len() - 1)]
                };
                let projected: Vec<Value> = (0..size)
                    .map(|_| match &syn.row {
                        Value::Object(map) => project_row(map, call.columns.as_deref()),
                        other => other.clone(),
                    })
                    .collect();
                validate_single(call, &projected)?;
                let count = if call.count.is_some() {
                    match syn.count {
                        Some(v) => v,
                        None => Some(projected.len() as i64),
                    }
                } else {
                    None
                };
                return Ok(DbResponse {
                    rows: projected,
                    count,
                });
            }
            let projected: Vec<Value> = spec
                .rows
                .iter()
                .map(|row| match row {
                    Value::Object(map) => project_row(map, call.columns.as_deref()),
                    other => other.clone(),
                })
                .collect();
            let override_count = spec.count;
            if call.op == "count_head" {
                let count = match override_count {
                    Some(v) => v,
                    None => Some(projected.len() as i64),
                };
                return Ok(DbResponse {
                    rows: Vec::new(),
                    count,
                });
            }
            validate_single(call, &projected)?;
            let count = if call.count.is_some() {
                match override_count {
                    Some(v) => v,
                    None => Some(projected.len() as i64),
                }
            } else {
                None
            };
            return Ok(DbResponse {
                rows: projected,
                count,
            });
        }
        // Validate filter support up front (keeps error semantics consistent
        // between fixture recording and Rust).
        let _ = resolve_filters(call)?;

        match call.op.as_str() {
            "select" | "count_head" => {
                let is_count_head = call.op == "count_head";
                // JS fake initializes missing tables on read (`|| (data[t] = [])`),
                // which is observable through state snapshots.
                let source = match self.state.lock() {
                    Ok(mut guard) => guard
                        .entry(call.table.clone())
                        .or_insert_with(Vec::new)
                        .clone(),
                    Err(poisoned) => poisoned
                        .into_inner()
                        .entry(call.table.clone())
                        .or_insert_with(Vec::new)
                        .clone(),
                };
                let mut filtered: Vec<Value> = source
                    .into_iter()
                    .filter(|row| match row.as_object() {
                        Some(map) => passes_filters(map, call),
                        None => false,
                    })
                    .collect();
                let total_count = filtered.len() as i64;
                apply_order(&mut filtered, call);
                let ranged = slice_range(&filtered, call)?;
                validate_single(call, &ranged)?;
                let projected: Vec<Value> = if is_count_head {
                    Vec::new()
                } else {
                    ranged
                        .iter()
                        .map(|row| match row {
                            Value::Object(map) => project_row(map, call.columns.as_deref()),
                            other => other.clone(),
                        })
                        .collect()
                };
                let count = if is_count_head || call.count.is_some() {
                    Some(total_count)
                } else {
                    None
                };
                Ok(DbResponse {
                    rows: projected,
                    count,
                })
            }
            "insert" => {
                let rows = body_rows(call.body.as_ref());
                let inserted = unique_rows(&rows);
                if let Ok(mut guard) = self.state.lock() {
                    guard
                        .entry(call.table.clone())
                        .or_insert_with(Vec::new)
                        .extend(inserted.iter().cloned());
                }
                let out = project_all(&inserted, call);
                validate_single(call, &out)?;
                Ok(DbResponse {
                    rows: out,
                    count: None,
                })
            }
            "upsert" => {
                let rows = body_rows(call.body.as_ref());
                let mut result_rows: Vec<Value> = Vec::new();
                if let Ok(mut guard) = self.state.lock() {
                    let table = guard.entry(call.table.clone()).or_insert_with(Vec::new);
                    let ignore_duplicates = call.ignore_duplicates == Some(true);
                    let conflict_cols: Vec<String> = match &call.on_conflict {
                        Some(spec) if !spec.trim().is_empty() => spec
                            .split(',')
                            .map(|c| c.trim().to_string())
                            .filter(|c| !c.is_empty())
                            .collect(),
                        _ => vec!["id".to_string()],
                    };
                    for body_row in rows.iter() {
                        if ignore_duplicates {
                            let duplicate = table.iter().any(|existing| {
                                conflict_cols.iter().all(|col| {
                                    let ev = existing.get(col);
                                    let bv = body_row.get(col);
                                    match (ev, bv) {
                                        (Some(a), Some(b)) => {
                                            !a.is_null() && !b.is_null() && js_eq(Some(a), b)
                                        }
                                        _ => false,
                                    }
                                })
                            });
                            if duplicate {
                                continue;
                            }
                            table.push(body_row.clone());
                            result_rows.push(body_row.clone());
                            continue;
                        }
                        // resolution=merge-duplicates: match on the same
                        // `on_conflict` target the wire sends to PostgREST
                        // (default `id`); update in place or insert.
                        let match_idx = table.iter().position(|existing| {
                            conflict_cols.iter().all(|col| {
                                match (existing.get(col), body_row.get(col)) {
                                    (Some(a), Some(b)) => {
                                        !a.is_null() && !b.is_null() && js_eq(Some(a), b)
                                    }
                                    _ => false,
                                }
                            })
                        });
                        let mut merged_row = body_row.clone();
                        if let Some(idx) = match_idx {
                            if let (Some(emap), Some(bmap)) =
                                (table[idx].as_object_mut(), body_row.as_object())
                            {
                                for (k, v) in bmap {
                                    emap.insert(k.clone(), v.clone());
                                }
                            }
                            merged_row = table[idx].clone();
                        } else {
                            table.push(body_row.clone());
                        }
                        result_rows.push(merged_row);
                    }
                }
                let out = project_all(&result_rows, call);
                validate_single(call, &out)?;
                Ok(DbResponse {
                    rows: out,
                    count: None,
                })
            }
            "update" => {
                let patch = match call.body.as_ref() {
                    Some(Value::Object(map)) => map.clone(),
                    _ => JsonMap::new(),
                };
                let mut matched: Vec<Value> = Vec::new();
                if let Ok(mut guard) = self.state.lock() {
                    let table = guard.entry(call.table.clone()).or_insert_with(Vec::new);
                    for row in table.iter_mut() {
                        let is_match = match row.as_object() {
                            Some(map) => passes_filters(map, call),
                            None => false,
                        };
                        if is_match {
                            if let Some(map) = row.as_object_mut() {
                                for (k, v) in &patch {
                                    map.insert(k.clone(), v.clone());
                                }
                            }
                            matched.push(row.clone());
                        }
                    }
                }
                let out = project_all(&matched, call);
                validate_single(call, &out)?;
                Ok(DbResponse {
                    rows: out,
                    count: None,
                })
            }
            "delete" => {
                let mut removed: Vec<Value> = Vec::new();
                if let Ok(mut guard) = self.state.lock() {
                    let table = guard.entry(call.table.clone()).or_insert_with(Vec::new);
                    let mut kept = Vec::new();
                    for row in table.drain(..) {
                        let is_match = match row.as_object() {
                            Some(map) => passes_filters(map, call),
                            None => false,
                        };
                        if is_match {
                            removed.push(row);
                        } else {
                            kept.push(row);
                        }
                    }
                    *table = kept;
                    cascade_case_deletes(&mut guard, &call.table, &removed);
                }
                let out = project_all(&removed, call);
                validate_single(call, &out)?;
                Ok(DbResponse {
                    rows: out,
                    count: None,
                })
            }
            other => Err(DbError::new(format!("unsupported db op: {other}"))),
        }
    }

    fn key_source(&self) -> Option<KeySource> {
        self.key_source
    }
}

fn body_rows(body: Option<&Value>) -> Vec<Value> {
    match body {
        Some(Value::Array(items)) => items.clone(),
        Some(Value::Object(_)) => vec![body.cloned().unwrap_or(Value::Null)],
        _ => Vec::new(),
    }
}

fn project_all(rows: &[Value], call: &DbCall) -> Vec<Value> {
    if call.columns.is_none() {
        return Vec::new();
    }
    rows.iter()
        .map(|row| match row {
            Value::Object(map) => project_row(map, call.columns.as_deref()),
            other => other.clone(),
        })
        .collect()
}

fn validate_single(call: &DbCall, rows: &[Value]) -> Result<(), DbError> {
    match call.single.as_deref() {
        Some("single") => {
            if rows.len() != 1 {
                return Err(DbError::pgrst116());
            }
        }
        Some("maybeSingle") => {
            if rows.len() > 1 {
                return Err(DbError::pgrst116());
            }
        }
        _ => {}
    }
    Ok(())
}

/// Production placeholder for W1: any DB access fails loud instead of hitting
/// the network; the binary wires `db_http::PostgrestCurlDb` for W2+.
#[derive(Debug, Default)]
pub struct UnavailableDb;

impl WebDb for UnavailableDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        Err(DbError::new(format!(
            "DB adapter 尚未接入（richer-web，请求 {} {}）",
            call.op, call.table
        )))
    }

    fn key_source(&self) -> Option<KeySource> {
        None
    }
}
