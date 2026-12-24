//! Query builder over the `WebDb` trait mirroring the supabase-js call shapes
//! recorded in fixtures (`db_calls`): filter/order invocation order is
//! preserved verbatim.

use serde_json::Value;

use crate::db::{DbCall, DbError, DbResponse, WebDb};
use richer_strategy::strategy::value::runtime_nonfinite_number;

#[derive(Debug, Clone)]
pub struct Query {
    pub call: DbCall,
}

fn str_val(v: &str) -> Value {
    Value::String(v.to_string())
}

impl Query {
    pub fn select(table: &str, columns: &str) -> Self {
        let mut call = DbCall::new(table, "select");
        call.columns = Some(columns.to_string());
        Self { call }
    }

    pub fn select_count(table: &str, columns: &str) -> Self {
        let mut q = Self::select(table, columns);
        q.call.count = Some("exact".to_string());
        q
    }

    pub fn count_head(table: &str) -> Self {
        Self::count_head_columns(table, "*")
    }

    pub fn count_head_columns(table: &str, columns: &str) -> Self {
        let mut call = DbCall::new(table, "count_head");
        call.columns = Some(columns.to_string());
        call.count = Some("exact".to_string());
        Self { call }
    }

    pub fn insert(table: &str, body: Value) -> Self {
        let mut call = DbCall::new(table, "insert");
        call.body = Some(json_body(body));
        Self { call }
    }

    pub fn upsert(table: &str, body: Value) -> Self {
        let mut call = DbCall::new(table, "upsert");
        call.body = Some(json_body(body));
        Self { call }
    }

    /// Supabase `.upsert(rows, { onConflict, ignoreDuplicates })`. The options
    /// drive both `FakeDb` semantics and the production PostgREST wire
    /// (`db_http::build_request`: `on_conflict=`, `Prefer: resolution=...`),
    /// but are intentionally not emitted in `db_calls` (recorder baseline
    /// records only table/op/columns/filters/limit/body).
    pub fn upsert_conflict(
        table: &str,
        body: Value,
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Self {
        let mut q = Self::upsert(table, body);
        q.call.on_conflict = Some(on_conflict.to_string());
        q.call.ignore_duplicates = Some(ignore_duplicates);
        q
    }

    pub fn update(table: &str, body: Value) -> Self {
        let mut call = DbCall::new(table, "update");
        call.body = Some(json_body(body));
        Self { call }
    }

    pub fn delete(table: &str) -> Self {
        Self {
            call: DbCall::new(table, "delete"),
        }
    }

    pub fn eq(mut self, col: &str, val: Value) -> Self {
        self.call.filters.push(("eq".to_string(), col.to_string(), val));
        self
    }

    pub fn eq_str(self, col: &str, val: &str) -> Self {
        self.eq(col, str_val(val))
    }

    pub fn neq(mut self, col: &str, val: Value) -> Self {
        self.call.filters.push(("neq".to_string(), col.to_string(), val));
        self
    }

    pub fn in_list(mut self, col: &str, vals: Vec<Value>) -> Self {
        self.call
            .filters
            .push(("in".to_string(), col.to_string(), Value::Array(vals)));
        self
    }

    pub fn in_strs(self, col: &str, vals: &[&str]) -> Self {
        self.in_list(col, vals.iter().map(|v| str_val(v)).collect())
    }

    pub fn gt(mut self, col: &str, val: Value) -> Self {
        self.call.filters.push(("gt".to_string(), col.to_string(), val));
        self
    }

    pub fn gte(mut self, col: &str, val: Value) -> Self {
        self.call.filters.push(("gte".to_string(), col.to_string(), val));
        self
    }

    pub fn lt(mut self, col: &str, val: Value) -> Self {
        self.call.filters.push(("lt".to_string(), col.to_string(), val));
        self
    }

    pub fn lte(mut self, col: &str, val: Value) -> Self {
        self.call.filters.push(("lte".to_string(), col.to_string(), val));
        self
    }

    pub fn ilike(mut self, col: &str, pattern: &str) -> Self {
        self.call
            .filters
            .push(("ilike".to_string(), col.to_string(), str_val(pattern)));
        self
    }

    pub fn is_null(mut self, col: &str) -> Self {
        self.call
            .filters
            .push(("is".to_string(), col.to_string(), Value::Null));
        self
    }

    pub fn not_is_null(mut self, col: &str) -> Self {
        self.call
            .filters
            .push(("not_is".to_string(), col.to_string(), Value::Null));
        self
    }

    pub fn or_expr(mut self, expr: &str) -> Self {
        self.call.filters.push((
            "or".to_string(),
            String::new(),
            str_val(expr),
        ));
        self
    }

    pub fn order(mut self, col: &str, ascending: bool) -> Self {
        self.call.filters.push((
            "order".to_string(),
            col.to_string(),
            str_val(if ascending { "asc" } else { "desc" }),
        ));
        self
    }

    pub fn range(mut self, start: i64, end: i64) -> Self {
        self.call.range = Some((start, end));
        self
    }

    pub fn limit(mut self, n: i64) -> Self {
        self.call.limit = Some(n);
        self
    }

    pub fn single(mut self) -> Self {
        self.call.single = Some("single".to_string());
        self
    }

    pub fn maybe_single(mut self) -> Self {
        self.call.single = Some("maybeSingle".to_string());
        self
    }

    /// `.upsert(...).select().single()` etc.
    pub fn select_after(mut self, columns: &str) -> Self {
        self.call.columns = Some(columns.to_string());
        self
    }
}

/// JS `JSON.stringify` round-trip normalization for bodies (drops undefined
/// represented as explicit sentinel objects, converts non-finite via null).
pub fn json_body(mut value: Value) -> Value {
    normalize_runtime_nonfinite(&mut value);
    strip_undefined(&mut value);
    // Canonicalize through JS JSON.stringify -> JSON.parse like the real
    // postgrest-js wire + fake recorder (2.0 -> 2, 1e-6 -> 0.000001, ...).
    let text = crate::jsjson::stringify(&value);
    match serde_json::from_str::<Value>(&text) {
        Ok(v) => v,
        Err(_) => value,
    }
}

/// Runtime ±Infinity markers (from the body parser) serialize as `null` at
/// the DB/JSON.stringify boundary.
fn normalize_runtime_nonfinite(value: &mut Value) {
    if runtime_nonfinite_number(value).is_some() {
        *value = Value::Null;
        return;
    }
    match value {
        Value::Object(map) => {
            for v in map.values_mut() {
                normalize_runtime_nonfinite(v);
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                normalize_runtime_nonfinite(item);
            }
        }
        _ => {}
    }
}

fn strip_undefined(value: &mut Value) {
    match value {
        Value::Object(map) => {
            let keys: Vec<String> = map.keys().cloned().collect();
            for k in keys {
                let remove = match map.get(&k) {
                    Some(Value::Object(flag)) if is_undefined_marker(flag) => true,
                    _ => false,
                };
                if remove {
                    map.remove(&k);
                } else if let Some(v) = map.get_mut(&k) {
                    strip_undefined(v);
                }
            }
        }
        Value::Array(items) => {
            for item in items.iter_mut() {
                strip_undefined(item);
            }
        }
        _ => {}
    }
}

fn is_undefined_marker(map: &serde_json::Map<String, Value>) -> bool {
    map.len() == 1 && map.get("$jsUndefined") == Some(&Value::Bool(true))
}

/// Marker for a JS `undefined` value stored inside a JSON object/body.
pub fn undefined_marker() -> Value {
    let mut map = serde_json::Map::new();
    map.insert("$jsUndefined".to_string(), Value::Bool(true));
    Value::Object(map)
}

pub fn exec(db: &dyn WebDb, q: Query) -> Result<DbResponse, DbError> {
    db.execute(&q.call)
}

pub fn rows(db: &dyn WebDb, q: Query) -> Result<Vec<Value>, DbError> {
    Ok(exec(db, q)?.rows)
}

/// Single-row query mapping `PGRST116` to `Ok(None)` (ExperimentFactory.load /
/// getToken semantics: confirmed 0 rows = null; other errors propagate).
pub fn one_opt(db: &dyn WebDb, q: Query) -> Result<Option<Value>, DbError> {
    match exec(db, q) {
        Ok(resp) => Ok(resp.rows.into_iter().next()),
        Err(err) => {
            if err.code.as_deref() == Some("PGRST116") {
                Ok(None)
            } else {
                Err(err)
            }
        }
    }
}

/// `.single()` where any error must propagate (StrategyLibraryService.getById /
/// judge GET handling PGRST116 themselves via `exec`).
pub fn one_strict(db: &dyn WebDb, q: Query) -> Result<Value, DbError> {
    let mut resp = exec(db, q)?;
    Ok(resp.rows.remove(0))
}

pub fn count_exact(db: &dyn WebDb, q: Query) -> Result<i64, DbError> {
    let resp = exec(db, q)?;
    Ok(resp.count.unwrap_or(0))
}
