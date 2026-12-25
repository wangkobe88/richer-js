//! Production `ExpCleanupGateway` for `exp-cleanup` and the legacy four-step
//! tools (`exp-cleanup-list/archive/delete/readback`).
//!
//! Mirrors `scripts/exp-cleanup.cjs` + `scripts/exp-cleanup-*.cjs` wire shapes:
//! - experiments page: select
//!   `id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId`
//!   order id asc offset/limit (JS `range(off, off+999)`).
//! - experiment by id: select cols eq id limit 1.
//! - experiments by ids: select cols `.in('id', ≤50)`.
//! - counts: HEAD select=id `Prefer: count=exact` (`Content-Range`).
//! - trades: select 7 cols eq experiment_id limit N.
//! - child select: select id eq experiment_id limit N (no ORDER BY).
//! - child delete: DELETE eq experiment_id `.in('id', chunk)` `.select('id')`
//!   (`Prefer: return=representation`).
//! - experiment delete: DELETE eq id `.select('id')`.
//! - readback page: select 5 cols order id asc range; `count:exact` on offset 0.
//!
//! **Safety**: the DELETE methods are only reached from the `--commit`
//! deletion path in `exp_cleanup.rs` / `exp_cleanup_legacy.rs`; the default
//! dry-run path performs GET/HEAD only (locked by loopback tests asserting
//! zero DELETE requests when `--commit` is absent / preconditions fail).

use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_engine::r#abstract::live::adapters::StoreError;
use richer_strategy::JsVal;

use super::{
    build_js_mutation_request, build_js_select_request, fetch_js_rows, validate_fetch_rows,
    JsFetchMode, JsMutationRequest, ProdStore,
};
use crate::exp_cleanup::{DbErr, ExpCleanupGateway};

pub const EXP_CLEANUP_EXPERIMENTS_COLS: &str = "id,experiment_name,experiment_description,status,trading_mode,created_at,config->pointTypes->active,config->>strategyId";
pub const EXP_CLEANUP_TRADES_COLS: &str = "id,trade_status,trade_direction,input_currency,input_amount,output_currency,output_amount";
pub const EXP_CLEANUP_READBACK_COLS: &str = "id,experiment_name,status,trading_mode,config";

pub struct ProdExpCleanupGateway {
    store: ProdStore,
}

impl ProdExpCleanupGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

fn map_store(e: StoreError) -> DbErr {
    DbErr::Response(e.message)
}

fn select_rows(
    store: &ProdStore,
    table: &str,
    spec: &SelectSpec,
) -> Result<Vec<JsVal>, DbErr> {
    let s = store.client().map_err(DbErr::Response)?;
    let req = build_js_select_request(s, table, spec, false, false, JsFetchMode::Many);
    let (rows, _) = fetch_js_rows(s, &req, false).map_err(map_store)?;
    Ok(rows)
}

fn count_head(
    store: &ProdStore,
    table: &str,
    filters: &[PgFilter],
) -> Result<u64, DbErr> {
    let mut spec = SelectSpec::new().columns("id");
    spec.filters = filters.to_vec();
    let s = store.client().map_err(DbErr::Response)?;
    let req = build_js_select_request(s, table, &spec, true, true, JsFetchMode::Many);
    let (_rows, count) = fetch_js_rows(s, &req, true).map_err(map_store)?;
    match count {
        Some(n) if n >= 0 => Ok(n as u64),
        _ => Err(DbErr::Response(
            "PostgREST count 响应缺少有效的 Content-Range 计数".to_string(),
        )),
    }
}

impl ExpCleanupGateway for ProdExpCleanupGateway {
    fn experiments_page(&mut self, offset: usize, limit: usize) -> Result<Vec<JsVal>, DbErr> {
        let spec = SelectSpec::new()
            .columns(EXP_CLEANUP_EXPERIMENTS_COLS)
            .order("id", true)
            .offset(offset)
            .limit(limit);
        select_rows(&self.store, "experiments", &spec)
    }

    fn experiment_by_id(&mut self, id: &str, cols: &str) -> Result<Option<JsVal>, DbErr> {
        let spec = SelectSpec::new().columns(cols).eq("id", id).limit(1);
        let rows = select_rows(&self.store, "experiments", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn experiments_by_ids(
        &mut self,
        ids: &[String],
        cols: &str,
    ) -> Result<Vec<JsVal>, DbErr> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns(cols)
            .filter(PgFilter::in_("id", ids.to_vec()));
        select_rows(&self.store, "experiments", &spec)
    }

    fn experiments_count(&mut self) -> Result<u64, DbErr> {
        count_head(&self.store, "experiments", &[])
    }

    fn trades_for_experiment(
        &mut self,
        exp_id: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, DbErr> {
        let spec = SelectSpec::new()
            .columns(EXP_CLEANUP_TRADES_COLS)
            .eq("experiment_id", exp_id)
            .limit(limit);
        select_rows(&self.store, "trades", &spec)
    }

    fn count_eq_by_experiment(&mut self, table: &str, exp_id: &str) -> Result<u64, DbErr> {
        count_head(&self.store, table, &[PgFilter::eq("experiment_id", exp_id)])
    }

    fn count_in_by_experiment(
        &mut self,
        table: &str,
        exp_ids: &[String],
    ) -> Result<u64, DbErr> {
        if exp_ids.is_empty() {
            return Ok(0);
        }
        count_head(
            &self.store,
            table,
            &[PgFilter::in_("experiment_id", exp_ids.to_vec())],
        )
    }

    fn count_in_by_id(&mut self, table: &str, ids: &[String]) -> Result<u64, DbErr> {
        if ids.is_empty() {
            return Ok(0);
        }
        count_head(&self.store, table, &[PgFilter::in_("id", ids.to_vec())])
    }

    fn child_select_ids(
        &mut self,
        table: &str,
        exp_id: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, DbErr> {
        let spec = SelectSpec::new()
            .columns("id")
            .eq("experiment_id", exp_id)
            .limit(limit);
        select_rows(&self.store, table, &spec)
    }

    fn child_delete_ids(
        &mut self,
        table: &str,
        exp_id: &str,
        ids: &[String],
    ) -> Result<Vec<JsVal>, DbErr> {
        let filters = [
            PgFilter::eq("experiment_id", exp_id),
            PgFilter::in_("id", ids.to_vec()),
        ];
        delete_returning_ids(&self.store, table, &filters)
    }

    fn experiment_delete(&mut self, id: &str) -> Result<Vec<JsVal>, DbErr> {
        let filters = [PgFilter::eq("id", id)];
        delete_returning_ids(&self.store, "experiments", &filters)
    }

    fn readback_experiments_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<(Vec<JsVal>, Option<u64>), DbErr> {
        let spec = SelectSpec::new()
            .columns(EXP_CLEANUP_READBACK_COLS)
            .order("id", true)
            .offset(offset)
            .limit(limit);
        let count_exact = offset == 0;
        let s = self.store.client().map_err(DbErr::Response)?;
        let req = build_js_select_request(
            s,
            "experiments",
            &spec,
            count_exact,
            false,
            JsFetchMode::Many,
        );
        let (rows, count) = fetch_js_rows(s, &req, false).map_err(map_store)?;
        let total = if count_exact {
            // JS `Number(r.count || 0)` — missing Content-Range maps to 0.
            Some(count.unwrap_or(0).max(0) as u64)
        } else {
            None
        };
        Ok((rows, total))
    }
}

fn delete_returning_ids(
    store: &ProdStore,
    table: &str,
    filters: &[PgFilter],
) -> Result<Vec<JsVal>, DbErr> {
    let s = store.client().map_err(DbErr::Response)?;
    let req = build_js_mutation_request(
        s,
        &JsMutationRequest {
            method: "DELETE",
            table,
            filters,
            body: None,
            on_conflict: None,
            columns_param: None,
            select: Some("id"),
            prefer: vec!["return=representation".to_string()],
            accept: None,
        },
    );
    let (rows, _) = fetch_js_rows(s, &req, false).map_err(map_store)?;
    let rows = validate_fetch_rows(rows, JsFetchMode::Many).map_err(map_store)?;
    Ok(rows)
}
