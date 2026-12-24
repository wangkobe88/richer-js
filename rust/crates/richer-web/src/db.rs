//! DB injection surface. W1 routes never touch the DB; `FakeDb` records every
//! call so fixtures assert `db_calls: []` and the service-key red line lives in
//! `WebEnv::db_config` (`SUPABASE_SERVICE_KEY || SUPABASE_ANON_KEY`).
//! The production PostgREST adapter is a later M6 slice (W2+).

use std::collections::BTreeMap;
use std::sync::Mutex;

use serde_json::{Map as JsonMap, Value};

use crate::config::KeySource;

#[derive(Debug, Clone, PartialEq)]
pub struct DbCall {
    pub table: String,
    pub op: String,
    pub columns: Option<String>,
    /// Filters as `[op, column, value]` triples (spec §3.9 fake DB call log).
    pub filters: Vec<(String, String, Value)>,
    pub range: Option<(i64, i64)>,
    pub limit: Option<i64>,
    pub single: Option<String>,
    pub body: Option<Value>,
}

impl DbCall {
    pub fn new(table: impl Into<String>, op: impl Into<String>) -> Self {
        Self {
            table: table.into(),
            op: op.into(),
            columns: None,
            filters: Vec::new(),
            range: None,
            limit: None,
            single: None,
            body: None,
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

/// In-memory fake DB driven by fixture `fake_db.state` / `fake_db.errors`.
pub struct FakeDb {
    state: BTreeMap<String, Vec<Value>>,
    errors: BTreeMap<String, DbError>,
    calls: Mutex<Vec<DbCall>>,
    key_source: Option<KeySource>,
}

impl FakeDb {
    pub fn new() -> Self {
        Self {
            state: BTreeMap::new(),
            errors: BTreeMap::new(),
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
        let mut db = Self::new();
        if let Some(Value::Object(state_map)) = state {
            for (table, rows_val) in state_map {
                match rows_val {
                    Value::Array(rows) => {
                        db.state.insert(table.clone(), rows.clone());
                    }
                    Value::Null => {
                        db.state.insert(table.clone(), Vec::new());
                    }
                    other => {
                        return Err(format!(
                            "fake_db.state[{table}] 须为数组，实际: {other}"
                        ));
                    }
                }
            }
        }
        if let Some(Value::Object(err_map)) = errors {
            for (key, val) in err_map {
                let obj = match val {
                    Value::Object(m) => m,
                    _ => return Err(format!("fake_db.errors[{key}] 须为对象")),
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
                db.errors
                    .insert(key.clone(), DbError { message, code, details });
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
}

impl Default for FakeDb {
    fn default() -> Self {
        Self::new()
    }
}

impl WebDb for FakeDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        match self.calls.lock() {
            Ok(mut guard) => guard.push(call.clone()),
            Err(poisoned) => poisoned.into_inner().push(call.clone()),
        }
        let err_key = format!("{}.{}", call.table, call.op);
        if let Some(err) = self.errors.get(&err_key) {
            return Err(err.clone());
        }
        let rows = match self.state.get(&call.table) {
            Some(rows) => rows.clone(),
            None => Vec::new(),
        };
        Ok(DbResponse { rows, count: None })
    }

    fn key_source(&self) -> Option<KeySource> {
        self.key_source
    }
}

/// Production placeholder for W1: any DB access fails loud instead of hitting
/// the network; W2+ replaces this with the richer-supabase PostgREST adapter.
#[derive(Debug, Default)]
pub struct UnavailableDb;

impl WebDb for UnavailableDb {
    fn execute(&self, call: &DbCall) -> Result<DbResponse, DbError> {
        Err(DbError::new(format!(
            "DB adapter 尚未接入（richer-web W1，请求 {} {}）",
            call.op, call.table
        )))
    }

    fn key_source(&self) -> Option<KeySource> {
        None
    }
}
