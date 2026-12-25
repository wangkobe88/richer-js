//! Production gateways for `exp-types` / `exp-window` (`exp_tools`).
//! Mirrors `scripts/tmp-noconv-exptypes.cjs` and `scripts/tmp-mm-set-window.cjs`:
//! - exp-types: `experiments` select `id,experiment_name,config` eq id limit 1.
//! - exp-window: `experiments` select
//!   `id,experiment_name,status,trading_mode,config` eq id limit 1; counts via
//!   `strategy_signals` / `trades` select id `{count:'exact', head:true}`;
//!   update via PATCH `experiments` eq id
//!   `.select('id,experiment_name,experiment_description,config')`.

use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::exp_tools::{ExpTypesGateway, ExpWindowGateway};

pub struct ProdExpTypesGateway {
    store: ProdStore,
}

impl ProdExpTypesGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl ExpTypesGateway for ProdExpTypesGateway {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,experiment_name,config")
            .eq("id", id)
            .limit(1);
        let rows = self.store.select_rows("experiments", &spec)?;
        Ok(rows.into_iter().next())
    }
}

pub struct ProdExpWindowGateway {
    store: ProdStore,
}

impl ProdExpWindowGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl ExpWindowGateway for ProdExpWindowGateway {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,experiment_name,status,trading_mode,config")
            .eq("id", id)
            .limit(1);
        let rows = self.store.select_rows("experiments", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn count_signals(&mut self, id: &str) -> Result<f64, String> {
        self.store
            .count_head("strategy_signals", "id", &[PgFilter::eq("experiment_id", id)])
    }

    fn count_trades(&mut self, id: &str) -> Result<f64, String> {
        self.store
            .count_head("trades", "id", &[PgFilter::eq("experiment_id", id)])
    }

    fn update_experiment(&mut self, id: &str, patch: &JsVal) -> Result<Vec<JsVal>, String> {
        self.store.update_rows_returning(
            "experiments",
            &[PgFilter::eq("id", id)],
            patch,
            "id,experiment_name,experiment_description,config",
        )
    }
}
