//! Production `CloneGateway` for `clone-experiment`
//! (`scripts/clone-experiment.cjs`).
//!
//! Read-only base/pack/wallet/case lookups mirror the JS queries; the only
//! write is `experiments` `insert(row)` (single object body, no returning —
//! JS `const { error: ie } = await c.from('experiments').insert(row)`), so the
//! clone is row-only and never starts an engine. `--dry` returns before
//! `insert_experiment` is called (dry-run performs zero writes).

use richer_engine::r#abstract::live::adapters::prod::SelectSpec;
use richer_strategy::JsVal;

use super::{
    build_js_mutation_request, build_js_select_request, fetch_js_rows, jsval_to_json_value,
    validate_fetch_rows, JsFetchMode, JsMutationRequest, ProdStore,
};
use crate::clone_experiment::CloneGateway;

pub struct ProdCloneGateway {
    store: ProdStore,
}

impl ProdCloneGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }

    fn single_optional(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<Option<JsVal>, String> {
        let store = self.store.client()?;
        let req = build_js_select_request(store, table, spec, false, false, JsFetchMode::Single);
        match fetch_js_rows(store, &req, false) {
            Ok((rows, _)) => match validate_fetch_rows(rows, JsFetchMode::Single) {
                Ok(mut rows) => Ok(rows.pop()),
                Err(e) if e.is_pgrst116() => Ok(None),
                Err(e) => Err(e.message),
            },
            Err(e) if e.is_pgrst116() => Ok(None),
            Err(e) => Err(e.message),
        }
    }
}

fn is_uuid_any_case(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

impl CloneGateway for ProdCloneGateway {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("*")
            .eq("id", id)
            .limit(1);
        let store = self.store.client()?;
        let req = build_js_select_request(store, "experiments", &spec, false, false, JsFetchMode::Many);
        let (rows, _) = fetch_js_rows(store, &req, false).map_err(|e| e.message)?;
        Ok(rows.into_iter().next())
    }

    fn strategy_library_by_key(&mut self, key: &str) -> Result<Option<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("id,name,version,definition")
            .limit(1);
        spec = if is_uuid_any_case(key) {
            spec.eq("id", key)
        } else {
            spec.eq("name", key)
        };
        let store = self.store.client()?;
        let req = build_js_select_request(store, "strategy_library", &spec, false, false, JsFetchMode::Many);
        let (rows, _) = fetch_js_rows(store, &req, false).map_err(|e| e.message)?;
        Ok(rows.into_iter().next())
    }

    fn strategy_library_by_id(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("name,version,definition")
            .eq("id", id);
        self.single_optional("strategy_library", &spec)
    }

    fn executor_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("name,address,blockchain")
            .eq("id", id);
        self.single_optional("executors", &spec)
    }

    fn reuse_wallet_exp_config(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("config")
            .eq("id", id)
            .limit(1);
        let store = self.store.client()?;
        let req = build_js_select_request(store, "experiments", &spec, false, false, JsFetchMode::Many);
        let (rows, _) = fetch_js_rows(store, &req, false).map_err(|e| e.message)?;
        Ok(rows.into_iter().next().map(|row| richer_analysis::jsutil::prop(&row, "config")))
    }

    fn case_collection_name(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new().columns("name").eq("id", id);
        let store = self.store.client()?;
        let req = build_js_select_request(
            store,
            "case_collections",
            &spec,
            false,
            false,
            JsFetchMode::MaybeSingle,
        );
        let (rows, _) = fetch_js_rows(store, &req, false).map_err(|e| e.message)?;
        let rows = validate_fetch_rows(rows, JsFetchMode::MaybeSingle).map_err(|e| e.message)?;
        Ok(rows.into_iter().next())
    }

    fn insert_experiment(&mut self, row: &JsVal) -> Result<(), String> {
        let body = jsval_to_json_value(row, "experiments insert row")?;
        let store = self.store.client()?;
        let req = build_js_mutation_request(
            store,
            &JsMutationRequest {
                method: "POST",
                table: "experiments",
                filters: &[],
                body: Some(&body),
                on_conflict: None,
                columns_param: None,
                select: None,
                prefer: Vec::new(),
                accept: None,
            },
        );
        store.request_raw(&req).map_err(|e| e.message)?;
        Ok(())
    }
}
