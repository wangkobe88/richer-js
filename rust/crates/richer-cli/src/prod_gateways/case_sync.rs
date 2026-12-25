//! Production `CaseCollectionRepo` for `case-sync` (shared
//! `richer-analysis::case_collection` service). Mirrors
//! `CaseCollectionService.js` / `scripts/sync-case-collection.cjs` query and
//! write shapes through PostgREST:
//!
//! - select: GET with `select=<cols>`, ordered filters (`eq/gt/gte/lt/lte/in`),
//!   single `order=<col>.asc|desc`, `limit`; `count:'exact'` via
//!   `Prefer: count=exact` + `Content-Range` (missing header → `None`, JS
//!   `count` null); `head:true` → HEAD request.
//! - `.single()` → `Accept: application/vnd.pgrst.object+json`; `.maybeSingle()`
//!   GET → `Accept: application/json` (array then >1 → PGRST116).
//! - insert: POST (single object when `object_body`, else JSON array with
//!   supabase-js `columns="a","b"` param); `.select(cols).single()` adds
//!   `select=` + `Prefer: return=representation` + single Accept.
//! - upsert: POST `on_conflict=<cols>` + `Prefer: resolution=merge-duplicates`
//!   / `resolution=ignore-duplicates` (array body also gets `columns=`).
//! - update: PATCH with filters; optional `select=` + `return=representation`.
//! - delete: DELETE with filters (no body).
//!
//! `RepoError.code` preserves PostgREST `code` (service maps `23505` → 409).

use richer_analysis::case_collection::{
    CaseCollectionRepo, Filter, InsertSpec, QueryFilters, RepoError, SelectMode, SelectResult,
    SelectSpec, UpdateSpec, UpsertSpec,
};
use richer_core::jsnum;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec as EngineSelectSpec};
use richer_engine::r#abstract::live::adapters::StoreError;
use richer_strategy::JsVal;

use super::{
    build_js_mutation_request, build_js_select_request, fetch_js_rows, js_array_body_columns,
    jsval_to_json_value, jsvals_to_json_values, mutation_accept_for, validate_fetch_rows,
    JsFetchMode, JsMutationRequest, ProdStore,
};

pub struct ProdCaseCollectionRepo {
    store: ProdStore,
}

impl ProdCaseCollectionRepo {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

fn map_err(e: StoreError) -> RepoError {
    RepoError {
        message: e.message,
        code: e.code,
    }
}

fn string_err(msg: String) -> RepoError {
    RepoError::new(msg)
}

fn jsval_filter_string(v: &JsVal) -> String {
    match v {
        JsVal::Null => "null".to_string(),
        JsVal::Undefined => "null".to_string(),
        JsVal::String(s) => s.clone(),
        JsVal::Bool(b) => b.to_string(),
        JsVal::Number(n) => jsnum::number_to_string(*n),
        other => other.js_to_string(),
    }
}

fn convert_filters(filters: &QueryFilters) -> Vec<PgFilter> {
    let mut out = Vec::with_capacity(filters.ops.len());
    for op in &filters.ops {
        match op {
            Filter::Eq(col, v) => out.push(PgFilter::eq(col, jsval_filter_string(v))),
            Filter::Gt(col, v) => out.push(PgFilter::gt(col, jsval_filter_string(v))),
            Filter::Gte(col, v) => out.push(PgFilter::gte(col, jsval_filter_string(v))),
            Filter::Lt(col, v) => out.push(PgFilter::lt(col, jsval_filter_string(v))),
            Filter::Lte(col, v) => out.push(PgFilter::lte(col, jsval_filter_string(v))),
            Filter::In(col, vals) => {
                let mut unique: Vec<String> = Vec::new();
                for v in vals {
                    let s = jsval_filter_string(v);
                    if !unique.contains(&s) {
                        unique.push(s);
                    }
                }
                out.push(PgFilter::in_(col, unique));
            }
        }
    }
    out
}

fn js_mode(mode: SelectMode) -> JsFetchMode {
    match mode {
        SelectMode::Many => JsFetchMode::Many,
        SelectMode::Single => JsFetchMode::Single,
        SelectMode::MaybeSingle => JsFetchMode::MaybeSingle,
    }
}

fn build_engine_select(spec: &SelectSpec) -> Result<EngineSelectSpec, RepoError> {
    let mut out = EngineSelectSpec::new().columns(spec.columns.clone());
    out.filters = convert_filters(&spec.filters);
    if let Some((col, asc)) = &spec.order {
        out = out.order(col, *asc);
    }
    if let Some(limit) = spec.limit {
        if limit < 0 {
            return Err(RepoError::with_code(
                "2201W",
                "LIMIT must not be negative",
            ));
        }
        out = out.limit(limit as usize);
    }
    Ok(out)
}

fn object_or_array_body(rows: &[JsVal], object_body: bool) -> Result<serde_json::Value, RepoError> {
    if object_body {
        let row = rows
            .first()
            .ok_or_else(|| RepoError::new("写入行缺失（object body）"))?;
        jsval_to_json_value(row, "解析写入行").map_err(string_err)
    } else {
        jsvals_to_json_values(rows)
            .map(serde_json::Value::Array)
            .map_err(string_err)
    }
}

impl CaseCollectionRepo for ProdCaseCollectionRepo {
    fn select(&mut self, spec: &SelectSpec) -> Result<SelectResult, RepoError> {
        let engine_spec = build_engine_select(spec)?;
        let store = self.store.client().map_err(RepoError::new)?;
        if spec.head {
            let req = build_js_select_request(
                store,
                &spec.table,
                &engine_spec,
                spec.count_exact,
                true,
                JsFetchMode::Many,
            );
            let (rows, count) = fetch_js_rows(store, &req, true).map_err(map_err)?;
            return Ok(SelectResult {
                rows,
                count: if spec.count_exact { count } else { None },
            });
        }
        let mode = js_mode(spec.mode);
        let req = build_js_select_request(
            store,
            &spec.table,
            &engine_spec,
            spec.count_exact,
            false,
            mode,
        );
        let (rows, count) = fetch_js_rows(store, &req, false).map_err(map_err)?;
        let rows = validate_fetch_rows(rows, mode).map_err(map_err)?;
        Ok(SelectResult {
            rows,
            count: if spec.count_exact { count } else { None },
        })
    }

    fn insert(&mut self, spec: &InsertSpec) -> Result<SelectResult, RepoError> {
        let body = object_or_array_body(&spec.rows, spec.object_body)?;
        let columns_param = if spec.object_body {
            None
        } else {
            js_array_body_columns(&spec.rows)
        };
        let returning = spec.returning.as_deref();
        let mut prefer: Vec<String> = Vec::new();
        if returning.is_some() {
            prefer.push("return=representation".to_string());
        }
        let accept = if returning.is_some() {
            mutation_accept_for(js_mode(spec.mode))
        } else {
            None
        };
        let store = self.store.client().map_err(RepoError::new)?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "POST",
                table: &spec.table,
                filters: &[],
                body: Some(&body),
                on_conflict: None,
                columns_param: columns_param.as_deref(),
                select: returning,
                prefer,
                accept,
            },
        );
        match returning {
            Some(_) => {
                let (rows, _) = fetch_js_rows(store, &req, false).map_err(map_err)?;
                let rows =
                    validate_fetch_rows(rows, js_mode(spec.mode)).map_err(map_err)?;
                Ok(SelectResult { rows, count: None })
            }
            None => {
                store.request_raw(&req).map_err(map_err)?;
                Ok(SelectResult::default())
            }
        }
    }

    fn upsert(&mut self, spec: &UpsertSpec) -> Result<(), RepoError> {
        let body = object_or_array_body(&spec.rows, spec.object_body)?;
        let columns_param = if spec.object_body {
            None
        } else {
            js_array_body_columns(&spec.rows)
        };
        let on_conflict = if spec.on_conflict.is_empty() {
            "id"
        } else {
            spec.on_conflict.as_str()
        };
        let resolution = if spec.ignore_duplicates {
            "resolution=ignore-duplicates"
        } else {
            "resolution=merge-duplicates"
        };
        let store = self.store.client().map_err(RepoError::new)?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "POST",
                table: &spec.table,
                filters: &[],
                body: Some(&body),
                on_conflict: Some(on_conflict),
                columns_param: columns_param.as_deref(),
                select: None,
                prefer: vec![resolution.to_string()],
                accept: None,
            },
        );
        store.request_raw(&req).map_err(map_err)?;
        Ok(())
    }

    fn update(&mut self, spec: &UpdateSpec) -> Result<SelectResult, RepoError> {
        let body = jsval_to_json_value(&spec.values, "解析 update patch").map_err(string_err)?;
        let filters = convert_filters(&spec.filters);
        let returning = spec.returning.as_deref();
        let mut prefer: Vec<String> = Vec::new();
        if returning.is_some() {
            prefer.push("return=representation".to_string());
        }
        let accept = if returning.is_some() {
            mutation_accept_for(js_mode(spec.mode))
        } else {
            None
        };
        let store = self.store.client().map_err(RepoError::new)?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "PATCH",
                table: &spec.table,
                filters: &filters,
                body: Some(&body),
                on_conflict: None,
                columns_param: None,
                select: returning,
                prefer,
                accept,
            },
        );
        match returning {
            Some(_) => {
                let (rows, _) = fetch_js_rows(store, &req, false).map_err(map_err)?;
                let rows =
                    validate_fetch_rows(rows, js_mode(spec.mode)).map_err(map_err)?;
                Ok(SelectResult { rows, count: None })
            }
            None => {
                store.request_raw(&req).map_err(map_err)?;
                Ok(SelectResult::default())
            }
        }
    }

    fn delete(&mut self, table: &str, filters: &QueryFilters) -> Result<(), RepoError> {
        let converted = convert_filters(filters);
        let store = self.store.client().map_err(RepoError::new)?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "DELETE",
                table,
                filters: &converted,
                body: None,
                on_conflict: None,
                columns_param: None,
                select: None,
                prefer: Vec::new(),
                accept: None,
            },
        );
        store.request_raw(&req).map_err(map_err)?;
        Ok(())
    }
}
