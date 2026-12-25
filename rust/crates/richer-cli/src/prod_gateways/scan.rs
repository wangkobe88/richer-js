//! Production `ScanGateway` for `scan-unknown-factors`.
//!
//! JS (`scripts/scan-unknown-factor-conditions.cjs`) selects the full
//! `experiments` (`id, experiment_name, status, config`) and `strategy_library`
//! (`id, name, version, definition`) tables without pagination. Per
//! DIV-M3-TOOLS-002 Rust paginates by `id` (`order=id.asc`, offset/limit) to
//! avoid PostgREST max-rows=1000 truncation.

use richer_engine::r#abstract::live::adapters::prod::SelectSpec;
use richer_strategy::JsVal;

use super::ProdStore;
use crate::scan_unknown_factors::ScanGateway;

pub struct ProdScanGateway {
    store: ProdStore,
}

impl ProdScanGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl ScanGateway for ProdScanGateway {
    fn fetch_experiments_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,experiment_name,status,config")
            .order("id", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("experiments", &spec)
    }

    fn fetch_strategy_library_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,name,version,definition")
            .order("id", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("strategy_library", &spec)
    }
}
