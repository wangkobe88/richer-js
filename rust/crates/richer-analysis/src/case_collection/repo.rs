//! `CaseCollectionRepo` trait + query spec types (PostgREST-shaped seam).
//!
//! The shared case-collection service issues typed query specs; the host
//! injects a transport (CLI fake / `richer-supabase` / W4 `WebDb` adapter).
//! Zero DB / network / clock in this module.

use richer_strategy::JsVal;

/// One repository-level error (mirrors a PostgREST `{ message, code }` error).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RepoError {
    pub message: String,
    pub code: Option<String>,
}

impl RepoError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: None,
        }
    }

    pub fn with_code(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            code: Some(code.into()),
        }
    }
}

/// One filter clause (invocation order preserved).
#[derive(Debug, Clone, PartialEq)]
pub enum Filter {
    Eq(String, JsVal),
    Gt(String, JsVal),
    Gte(String, JsVal),
    Lt(String, JsVal),
    Lte(String, JsVal),
    In(String, Vec<JsVal>),
}

/// Ordered filter list; builder methods mirror the supabase-js call order.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct QueryFilters {
    pub ops: Vec<Filter>,
}

impl QueryFilters {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn eq(mut self, col: &str, val: JsVal) -> Self {
        self.ops.push(Filter::Eq(col.to_string(), val));
        self
    }

    pub fn eq_str(self, col: &str, val: &str) -> Self {
        self.eq(col, JsVal::str(val))
    }

    pub fn gt(mut self, col: &str, val: JsVal) -> Self {
        self.ops.push(Filter::Gt(col.to_string(), val));
        self
    }

    pub fn gte(mut self, col: &str, val: JsVal) -> Self {
        self.ops.push(Filter::Gte(col.to_string(), val));
        self
    }

    pub fn lt(mut self, col: &str, val: JsVal) -> Self {
        self.ops.push(Filter::Lt(col.to_string(), val));
        self
    }

    pub fn lte(mut self, col: &str, val: JsVal) -> Self {
        self.ops.push(Filter::Lte(col.to_string(), val));
        self
    }

    pub fn in_list(mut self, col: &str, vals: Vec<JsVal>) -> Self {
        self.ops.push(Filter::In(col.to_string(), vals));
        self
    }

    pub fn in_strs(self, col: &str, vals: &[&str]) -> Self {
        let list = vals.iter().map(|s| JsVal::str(*s)).collect();
        self.in_list(col, list)
    }
}

/// `.single()` / `.maybeSingle()` / plain many-row select.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum SelectMode {
    #[default]
    Many,
    Single,
    MaybeSingle,
}

/// `from(table).select(columns, { count, head }).<filters>.order().limit()`.
#[derive(Debug, Clone, PartialEq)]
pub struct SelectSpec {
    pub table: String,
    pub columns: String,
    pub count_exact: bool,
    pub head: bool,
    pub filters: QueryFilters,
    pub order: Option<(String, bool)>,
    /// Emit the `order` clause before `filters` in host call logs (W4 JS
    /// `list()` builds `.order('id').gt('id', cursor)` in that order).
    pub order_before_filters: bool,
    pub limit: Option<i64>,
    pub mode: SelectMode,
}

impl SelectSpec {
    pub fn new(table: &str, columns: &str) -> Self {
        Self {
            table: table.to_string(),
            columns: columns.to_string(),
            count_exact: false,
            head: false,
            filters: QueryFilters::new(),
            order: None,
            order_before_filters: false,
            limit: None,
            mode: SelectMode::Many,
        }
    }

    pub fn filters(mut self, filters: QueryFilters) -> Self {
        self.filters = filters;
        self
    }

    pub fn count_exact(mut self) -> Self {
        self.count_exact = true;
        self
    }

    pub fn head(mut self) -> Self {
        self.head = true;
        self
    }

    pub fn order(mut self, col: &str, ascending: bool) -> Self {
        self.order = Some((col.to_string(), ascending));
        self
    }

    pub fn order_before_filters(mut self) -> Self {
        self.order_before_filters = true;
        self
    }

    pub fn limit(mut self, n: i64) -> Self {
        self.limit = Some(n);
        self
    }

    pub fn single(mut self) -> Self {
        self.mode = SelectMode::Single;
        self
    }

    pub fn maybe_single(mut self) -> Self {
        self.mode = SelectMode::MaybeSingle;
        self
    }
}

/// Result row set + optional exact count (`count: 'exact'`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SelectResult {
    pub rows: Vec<JsVal>,
    pub count: Option<i64>,
}

/// `from(table).insert(rows)[.select(columns).single()]`.
#[derive(Debug, Clone, PartialEq)]
pub struct InsertSpec {
    pub table: String,
    pub rows: Vec<JsVal>,
    pub returning: Option<String>,
    pub mode: SelectMode,
    /// JS passed a single object (`insert(obj)`) rather than an array
    /// (`insert([obj])`); wire body shape only (fake stores rows identically).
    pub object_body: bool,
}

impl InsertSpec {
    pub fn new(table: &str, rows: Vec<JsVal>) -> Self {
        Self {
            table: table.to_string(),
            rows,
            returning: None,
            mode: SelectMode::Many,
            object_body: false,
        }
    }

    pub fn returning(mut self, columns: &str, mode: SelectMode) -> Self {
        self.returning = Some(columns.to_string());
        self.mode = mode;
        self
    }

    pub fn object_body(mut self) -> Self {
        self.object_body = true;
        self
    }
}

/// `from(table).upsert(rows, { onConflict, ignoreDuplicates })`.
#[derive(Debug, Clone, PartialEq)]
pub struct UpsertSpec {
    pub table: String,
    pub rows: Vec<JsVal>,
    pub on_conflict: String,
    pub ignore_duplicates: bool,
    /// JS passed a single object (`upsert(obj, ...)`) rather than an array.
    pub object_body: bool,
}

impl UpsertSpec {
    pub fn new(
        table: &str,
        rows: Vec<JsVal>,
        on_conflict: &str,
        ignore_duplicates: bool,
    ) -> Self {
        Self {
            table: table.to_string(),
            rows,
            on_conflict: on_conflict.to_string(),
            ignore_duplicates,
            object_body: false,
        }
    }

    pub fn object_body(mut self) -> Self {
        self.object_body = true;
        self
    }
}

/// `from(table).update(values).<filters>[.select(columns).single()]`.
#[derive(Debug, Clone, PartialEq)]
pub struct UpdateSpec {
    pub table: String,
    pub values: JsVal,
    pub filters: QueryFilters,
    pub returning: Option<String>,
    pub mode: SelectMode,
}

impl UpdateSpec {
    pub fn new(table: &str, values: JsVal, filters: QueryFilters) -> Self {
        Self {
            table: table.to_string(),
            values,
            filters,
            returning: None,
            mode: SelectMode::Many,
        }
    }

    pub fn returning(mut self, columns: &str, mode: SelectMode) -> Self {
        self.returning = Some(columns.to_string());
        self.mode = mode;
        self
    }
}

/// Injected DB transport for case collections + sync executor.
pub trait CaseCollectionRepo {
    fn select(&mut self, spec: &SelectSpec) -> Result<SelectResult, RepoError>;
    fn insert(&mut self, spec: &InsertSpec) -> Result<SelectResult, RepoError>;
    fn upsert(&mut self, spec: &UpsertSpec) -> Result<(), RepoError>;
    fn update(&mut self, spec: &UpdateSpec) -> Result<SelectResult, RepoError>;
    fn delete(&mut self, table: &str, filters: &QueryFilters) -> Result<(), RepoError>;
}

/// Fail-loud placeholder (no DB transport wired in a bare binary).
pub struct UnavailableCaseCollectionRepo;

impl CaseCollectionRepo for UnavailableCaseCollectionRepo {
    fn select(&mut self, _spec: &SelectSpec) -> Result<SelectResult, RepoError> {
        Err(RepoError::new(
            "case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）",
        ))
    }
    fn insert(&mut self, _spec: &InsertSpec) -> Result<SelectResult, RepoError> {
        Err(RepoError::new(
            "case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）",
        ))
    }
    fn upsert(&mut self, _spec: &UpsertSpec) -> Result<(), RepoError> {
        Err(RepoError::new(
            "case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）",
        ))
    }
    fn update(&mut self, _spec: &UpdateSpec) -> Result<SelectResult, RepoError> {
        Err(RepoError::new(
            "case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）",
        ))
    }
    fn delete(&mut self, _table: &str, _filters: &QueryFilters) -> Result<(), RepoError> {
        Err(RepoError::new(
            "case_collection: 真实 DB 网关未接线（需宿主注入 CaseCollectionRepo）",
        ))
    }
}
