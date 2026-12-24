//! In-memory `CaseCollectionRepo` used by tests / CLI fixtures (zero DB,
//! zero network, zero system clock). Mirrors the supabase-js fake semantics
//! from `test/_test_case_collections_service.cjs` + W4 `FakeDb`.

use std::collections::{BTreeMap, HashMap};

use richer_core::jsnum;
use richer_strategy::JsVal;

use super::repo::{
    CaseCollectionRepo, Filter, InsertSpec, QueryFilters, RepoError, SelectMode, SelectResult,
    SelectSpec, UpdateSpec, UpsertSpec,
};
use super::string_cmp_js;
use crate::jsutil::{obj_set, prop};

pub enum ErrorSpec {
    Always(RepoError),
    Sequence(Vec<Option<RepoError>>),
}

/// Recorded repository call (for query-shape assertions in tests).
#[derive(Debug, Clone, PartialEq)]
pub enum RepoCall {
    Select(SelectSpec),
    Insert(InsertSpec),
    Upsert(UpsertSpec),
    Update(UpdateSpec),
    Delete(String, QueryFilters),
}

pub struct FakeCaseRepo {
    pub tables: BTreeMap<String, Vec<JsVal>>,
    pub errors: HashMap<String, ErrorSpec>,
    error_cursors: HashMap<String, usize>,
    pub calls: Vec<RepoCall>,
    pub max_rows: Option<usize>,
    /// Fixed response override per `"table:select"` (or other ops) — mirrors W4
    /// FakeDb `responses` (`rows` + optional `count`).
    pub responses: HashMap<String, SelectResult>,
    /// Test knobs: skip storing upserted rows / skip recording row payloads in
    /// calls (used by synthetic 200k guard fixture).
    pub store_upserts: bool,
    pub record_payloads: bool,
}

fn parse_fixture_error(val: &serde_json::Value) -> Result<Option<RepoError>, String> {
    if val.is_null() {
        return Ok(None);
    }
    match val {
        serde_json::Value::String(s) => Ok(Some(RepoError::new(s.clone()))),
        serde_json::Value::Object(obj) => {
            let message = obj
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let code = obj.get("code").and_then(|v| v.as_str()).map(str::to_string);
            Ok(Some(RepoError { message, code }))
        }
        other => Err(format!("fake errors 项非法: {other}")),
    }
}

impl FakeCaseRepo {
    pub fn new() -> Self {
        Self {
            tables: BTreeMap::new(),
            errors: HashMap::new(),
            error_cursors: HashMap::new(),
            calls: Vec::new(),
            max_rows: None,
            responses: HashMap::new(),
            store_upserts: true,
            record_payloads: true,
        }
    }

    /// Set a fixed select response (fixture `responses["table.select"]`).
    pub fn set_select_response(
        &mut self,
        key: &str,
        rows: Vec<JsVal>,
        count: Option<i64>,
    ) {
        self.responses.insert(
            key.to_string(),
            SelectResult { rows, count },
        );
    }

    pub fn with_max_rows(mut self, max_rows: Option<usize>) -> Self {
        self.max_rows = max_rows;
        self
    }

    /// Build from fixture JSON (`tables`: table → rows; `errors`:
    /// `"table:op"` → message string / `{message,code}` / array sequence).
    pub fn from_fixture(
        tables: Option<&serde_json::Value>,
        errors: Option<&serde_json::Value>,
        max_rows: Option<usize>,
    ) -> Result<Self, String> {
        let mut repo = Self::new().with_max_rows(max_rows);
        if let Some(serde_json::Value::Object(map)) = tables {
            for (table, rows_val) in map {
                let rows = match rows_val {
                    serde_json::Value::Array(items) => {
                        let mut out = Vec::with_capacity(items.len());
                        for item in items {
                            out.push(crate::jsutil::decode_fixture(item)?);
                        }
                        out
                    }
                    serde_json::Value::Null => Vec::new(),
                    other => return Err(format!("tables[{table}] 须为数组: {other}")),
                };
                repo.tables.insert(table.clone(), rows);
            }
        }
        if let Some(serde_json::Value::Object(map)) = errors {
            for (key, val) in map {
                match val {
                    serde_json::Value::Array(seq) => {
                        let mut specs = Vec::with_capacity(seq.len());
                        for item in seq {
                            specs.push(parse_fixture_error(item)?);
                        }
                        repo.errors.insert(key.clone(), ErrorSpec::Sequence(specs));
                    }
                    other => {
                        let err = parse_fixture_error(other)?
                            .ok_or_else(|| format!("errors[{key}] 须为对象/字符串/数组"))?;
                        repo.errors.insert(key.clone(), ErrorSpec::Always(err));
                    }
                }
            }
        }
        Ok(repo)
    }

    pub fn set_error(&mut self, key: &str, err: RepoError) {
        self.errors.insert(key.to_string(), ErrorSpec::Always(err));
    }

    pub fn set_error_seq(&mut self, key: &str, seq: Vec<Option<RepoError>>) {
        self.errors.insert(key.to_string(), ErrorSpec::Sequence(seq));
    }

    pub fn table(&self, name: &str) -> &[JsVal] {
        self.tables.get(name).map(|v| v.as_slice()).unwrap_or(&[])
    }

    pub fn table_mut(&mut self, name: &str) -> &mut Vec<JsVal> {
        self.tables.entry(name.to_string()).or_default()
    }

    fn check_error(&mut self, table: &str, op: &str) -> Result<(), RepoError> {
        let key = format!("{}:{}", table, op);
        match self.errors.get(&key) {
            Some(ErrorSpec::Always(err)) => Err(err.clone()),
            Some(ErrorSpec::Sequence(seq)) => {
                let idx = self.error_cursors.entry(key).or_insert(0);
                let i = *idx;
                *idx += 1;
                match seq.get(i) {
                    Some(Some(err)) => Err(err.clone()),
                    _ => Ok(()),
                }
            }
            None => Ok(()),
        }
    }
}

impl Default for FakeCaseRepo {
    fn default() -> Self {
        Self::new()
    }
}

fn resolve_column(row: &JsVal, col: &str) -> JsVal {
    if let Some((left, right)) = col.split_once("->>") {
        let mut cur = row.clone();
        for seg in left.split("->") {
            cur = prop(&cur, seg);
        }
        return prop(&cur, right);
    }
    if col.contains("->") {
        let mut cur = row.clone();
        for seg in col.split("->") {
            cur = prop(&cur, seg);
        }
        return cur;
    }
    prop(row, col)
}

fn project_columns(columns: &str) -> Vec<String> {
    columns
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn project_row(row: &JsVal, columns: &str) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    for col in project_columns(columns) {
        let val = resolve_column(row, &col);
        let out_col = if col.contains("->>") {
            col.rsplit("->>")
                .next()
                .and_then(|s| s.rsplit("->").next())
                .unwrap_or(&col)
                .to_string()
        } else {
            col.clone()
        };
        if col.contains("->") {
            if matches!(val, JsVal::Undefined) {
                continue;
            }
        }
        let val = if matches!(val, JsVal::Undefined) {
            JsVal::Null
        } else {
            val
        };
        entries.push((out_col, val));
    }
    JsVal::object_from(entries)
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn numeric_of(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        JsVal::String(s) => {
            let t = s.trim();
            if t.is_empty() {
                return None;
            }
            let n = jsnum::string_to_number(t);
            if n.is_finite() {
                Some(n)
            } else {
                None
            }
        }
        _ => None,
    }
}

fn js_eq(row_val: &JsVal, filter_val: &JsVal) -> bool {
    if matches!(filter_val, JsVal::Null) {
        return is_nullish(row_val);
    }
    if is_nullish(row_val) {
        return false;
    }
    match (row_val, filter_val) {
        (JsVal::Number(a), JsVal::Number(b)) => a == b,
        (JsVal::String(a), JsVal::String(b)) => a == b,
        (JsVal::Bool(a), JsVal::Bool(b)) => a == b,
        (JsVal::Number(a), JsVal::String(s)) => {
            jsnum::number_to_string(*a) == *s || jsnum::string_to_number(s) == *a
        }
        (JsVal::String(s), JsVal::Number(b)) => {
            *s == jsnum::number_to_string(*b) || jsnum::string_to_number(s) == *b
        }
        (JsVal::Array(a), JsVal::Array(b)) => a == b,
        (JsVal::Object(a), JsVal::Object(b)) => a == b,
        _ => false,
    }
}

fn compare_values(row_val: &JsVal, filter_val: &JsVal) -> Option<std::cmp::Ordering> {
    if is_nullish(row_val) || is_nullish(filter_val) {
        return None;
    }
    if let (Some(a), Some(b)) = (numeric_of(row_val), numeric_of(filter_val)) {
        return a.partial_cmp(&b);
    }
    Some(string_cmp_js(
        &row_val.js_to_string(),
        &filter_val.js_to_string(),
    ))
}

fn passes_filters(row: &JsVal, filters: &QueryFilters) -> bool {
    for op in &filters.ops {
        match op {
            Filter::Eq(col, val) => {
                if !js_eq(&resolve_column(row, col), val) {
                    return false;
                }
            }
            Filter::In(col, vals) => {
                let rv = resolve_column(row, col);
                if !vals.iter().any(|v| js_eq(&rv, v)) {
                    return false;
                }
            }
            Filter::Gt(col, val) => {
                let rv = resolve_column(row, col);
                if compare_values(&rv, val) != Some(std::cmp::Ordering::Greater) {
                    return false;
                }
            }
            Filter::Gte(col, val) => {
                let rv = resolve_column(row, col);
                if !matches!(
                    compare_values(&rv, val),
                    Some(std::cmp::Ordering::Greater | std::cmp::Ordering::Equal)
                ) {
                    return false;
                }
            }
            Filter::Lt(col, val) => {
                let rv = resolve_column(row, col);
                if compare_values(&rv, val) != Some(std::cmp::Ordering::Less) {
                    return false;
                }
            }
            Filter::Lte(col, val) => {
                let rv = resolve_column(row, col);
                if !matches!(
                    compare_values(&rv, val),
                    Some(std::cmp::Ordering::Less | std::cmp::Ordering::Equal)
                ) {
                    return false;
                }
            }
        }
    }
    true
}

fn order_cmp(row_a: &JsVal, row_b: &JsVal, col: &str, ascending: bool) -> std::cmp::Ordering {
    use std::cmp::Ordering;
    let va = resolve_column(row_a, col);
    let vb = resolve_column(row_b, col);
    let na = if is_nullish(&va) { None } else { Some(&va) };
    let nb = if is_nullish(&vb) { None } else { Some(&vb) };
    let base = match (na, nb) {
        (None, None) => Ordering::Equal,
        (None, Some(_)) => Ordering::Greater,
        (Some(_), None) => Ordering::Less,
        (Some(x), Some(y)) => match compare_values(x, y) {
            Some(o) => o,
            None => string_cmp_js(&x.js_to_string(), &y.js_to_string()),
        },
    };
    if ascending {
        base
    } else {
        base.reverse()
    }
}

fn cascade_delete(tables: &mut BTreeMap<String, Vec<JsVal>>, table: &str, removed: &[JsVal]) {
    if table == "case_collection_tokens" {
        for row in removed {
            let cid = prop(row, "collection_id");
            let addr = prop(row, "token_address");
            for child in ["case_ticks", "case_events"] {
                if let Some(rows) = tables.get_mut(child) {
                    rows.retain(|r| {
                        !(js_eq(&prop(r, "collection_id"), &cid)
                            && js_eq(&prop(r, "token_address"), &addr))
                    });
                }
            }
        }
    } else if table == "case_collections" {
        let ids: Vec<JsVal> = removed.iter().map(|r| prop(r, "id")).collect();
        let mut removed_members: Vec<JsVal> = Vec::new();
        if let Some(members) = tables.get_mut("case_collection_tokens") {
            let mut kept = Vec::new();
            for row in members.drain(..) {
                let cid = prop(&row, "collection_id");
                if ids.iter().any(|id| js_eq(&cid, id)) {
                    removed_members.push(row);
                } else {
                    kept.push(row);
                }
            }
            *members = kept;
        }
        cascade_delete(tables, "case_collection_tokens", &removed_members);
    }
}

fn validate_single(mode: SelectMode, rows: &[JsVal]) -> Result<(), RepoError> {
    match mode {
        SelectMode::Many => Ok(()),
        SelectMode::Single => {
            if rows.len() != 1 {
                Err(RepoError::with_code(
                    "PGRST116",
                    "JSON object requested, multiple (or no) rows returned",
                ))
            } else {
                Ok(())
            }
        }
        SelectMode::MaybeSingle => {
            if rows.len() > 1 {
                Err(RepoError::with_code(
                    "PGRST116",
                    "JSON object requested, multiple (or no) rows returned",
                ))
            } else {
                Ok(())
            }
        }
    }
}

fn body_object(v: &JsVal) -> Vec<(String, JsVal)> {
    match v {
        JsVal::Object(entries) => entries.as_ref().clone(),
        _ => Vec::new(),
    }
}

impl CaseCollectionRepo for FakeCaseRepo {
    fn select(&mut self, spec: &SelectSpec) -> Result<SelectResult, RepoError> {
        self.calls.push(RepoCall::Select(spec.clone()));
        self.check_error(&spec.table, "select")?;
        if let Some(fixed) = self.responses.get(&format!("{}:select", spec.table)).cloned() {
            let projected: Vec<JsVal> = fixed
                .rows
                .iter()
                .map(|row| project_row(row, &spec.columns))
                .collect();
            let rows: Vec<JsVal> = if spec.head {
                Vec::new()
            } else {
                validate_single(spec.mode, &projected)?;
                match spec.mode {
                    SelectMode::Many => projected,
                    SelectMode::Single | SelectMode::MaybeSingle => {
                        projected.into_iter().take(1).collect()
                    }
                }
            };
            let count = if spec.head || spec.count_exact {
                fixed.count
            } else {
                None
            };
            return Ok(SelectResult { rows, count });
        }
        let source = self.tables.entry(spec.table.clone()).or_default().clone();
        let mut filtered: Vec<JsVal> = source
            .into_iter()
            .filter(|row| passes_filters(row, &spec.filters))
            .collect();
        let total = filtered.len() as i64;
        if let Some((col, asc)) = &spec.order {
            filtered.sort_by(|a, b| order_cmp(a, b, col, *asc));
        }
        if let Some(limit) = spec.limit {
            if limit < 0 {
                return Err(RepoError::with_code(
                    "2201W",
                    "LIMIT must not be negative",
                ));
            }
            let n = (limit as usize).min(filtered.len());
            filtered.truncate(n);
        }
        if let Some(max_rows) = self.max_rows {
            if filtered.len() > max_rows {
                filtered.truncate(max_rows);
            }
        }
        let rows: Vec<JsVal> = if spec.head {
            Vec::new()
        } else {
            let projected: Vec<JsVal> = filtered
                .iter()
                .map(|row| project_row(row, &spec.columns))
                .collect();
            validate_single(spec.mode, &projected)?;
            match spec.mode {
                SelectMode::Many => projected,
                SelectMode::Single | SelectMode::MaybeSingle => {
                    projected.into_iter().take(1).collect()
                }
            }
        };
        let count = if spec.head || spec.count_exact {
            Some(total)
        } else {
            None
        };
        Ok(SelectResult { rows, count })
    }

    fn insert(&mut self, spec: &InsertSpec) -> Result<SelectResult, RepoError> {
        let recorded = if self.record_payloads {
            spec.clone()
        } else {
            let mut s = spec.clone();
            s.rows.clear();
            s
        };
        self.calls.push(RepoCall::Insert(recorded));
        self.check_error(&spec.table, "insert")?;
        let inserted: Vec<JsVal> = spec.rows.iter().cloned().collect();
        self.tables
            .entry(spec.table.clone())
            .or_default()
            .extend(inserted.iter().cloned());
        let rows: Vec<JsVal> = match &spec.returning {
            Some(cols) => {
                let proj: Vec<JsVal> = inserted
                    .iter()
                    .map(|row| project_row(row, cols))
                    .collect();
                match spec.mode {
                    SelectMode::Many => proj,
                    SelectMode::Single | SelectMode::MaybeSingle => {
                        proj.into_iter().take(1).collect()
                    }
                }
            }
            None => Vec::new(),
        };
        Ok(SelectResult { rows, count: None })
    }

    fn upsert(&mut self, spec: &UpsertSpec) -> Result<(), RepoError> {
        let recorded = if self.record_payloads {
            spec.clone()
        } else {
            let mut s = spec.clone();
            s.rows.clear();
            s
        };
        self.calls.push(RepoCall::Upsert(recorded));
        self.check_error(&spec.table, "upsert")?;
        if !self.store_upserts {
            return Ok(());
        }
        let conflict_cols: Vec<String> = spec
            .on_conflict
            .split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        let mut table = self.tables.remove(&spec.table).unwrap_or_default();
        for row in &spec.rows {
            let dup_idx = if conflict_cols.is_empty() {
                None
            } else {
                table.iter().position(|existing| {
                    conflict_cols.iter().all(|col| {
                        let ev = resolve_column(existing, col);
                        let rv = resolve_column(row, col);
                        !is_nullish(&ev) && !is_nullish(&rv) && js_eq(&ev, &rv)
                    })
                })
            };
            if let Some(idx) = dup_idx {
                if !spec.ignore_duplicates {
                    let mut merged = table[idx].clone();
                    for (k, v) in body_object(row) {
                        obj_set(&mut merged, &k, v);
                    }
                    table[idx] = merged;
                }
            } else {
                table.push(row.clone());
            }
        }
        self.tables.insert(spec.table.clone(), table);
        Ok(())
    }

    fn update(&mut self, spec: &UpdateSpec) -> Result<SelectResult, RepoError> {
        self.calls.push(RepoCall::Update(spec.clone()));
        self.check_error(&spec.table, "update")?;
        let patch = body_object(&spec.values);
        let mut table = self.tables.remove(&spec.table).unwrap_or_default();
        let mut matched: Vec<JsVal> = Vec::new();
        for row in table.iter_mut() {
            if passes_filters(row, &spec.filters) {
                for (k, v) in &patch {
                    obj_set(row, k, v.clone());
                }
                matched.push(row.clone());
            }
        }
        self.tables.insert(spec.table.clone(), table);
        let rows: Vec<JsVal> = match &spec.returning {
            Some(cols) => {
                let proj: Vec<JsVal> = matched
                    .iter()
                    .map(|row| project_row(row, cols))
                    .collect();
                validate_single(spec.mode, &proj)?;
                match spec.mode {
                    SelectMode::Many => proj,
                    SelectMode::Single | SelectMode::MaybeSingle => {
                        proj.into_iter().take(1).collect()
                    }
                }
            }
            None => Vec::new(),
        };
        Ok(SelectResult { rows, count: None })
    }

    fn delete(&mut self, table: &str, filters: &QueryFilters) -> Result<(), RepoError> {
        self.calls
            .push(RepoCall::Delete(table.to_string(), filters.clone()));
        self.check_error(table, "delete")?;
        let mut rows = self.tables.remove(table).unwrap_or_default();
        let mut removed: Vec<JsVal> = Vec::new();
        let mut kept: Vec<JsVal> = Vec::new();
        for row in rows.drain(..) {
            if passes_filters(&row, filters) {
                removed.push(row);
            } else {
                kept.push(row);
            }
        }
        self.tables.insert(table.to_string(), kept);
        cascade_delete(&mut self.tables, table, &removed);
        Ok(())
    }
}
