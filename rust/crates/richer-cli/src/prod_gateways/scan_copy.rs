//! Production `CopyScanGateway` for `scan-copy-trade-clusters`.
//!
//! Mirrors `scripts/scan-copy-trade-clusters.cjs`:
//! `wss_price_ticks` select `id, token_address, trade_type, trader_address,
//! sender_address, bnb_amount, block_number, block_time` `.gt('id', lastId)`
//! order id asc limit PAGE; optional `.gte('block_time', sinceIso)` (shape
//! probe failure handled by the tool).

use richer_core::jsnum;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::scan_copy::CopyScanGateway;

pub const COPY_SCAN_COLS: &str =
    "id,token_address,trade_type,trader_address,sender_address,bnb_amount,block_number,block_time";

pub struct ProdCopyScanGateway {
    store: ProdStore,
}

impl ProdCopyScanGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl CopyScanGateway for ProdCopyScanGateway {
    fn fetch_ticks_page(
        &mut self,
        after_id: f64,
        since_iso: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns(COPY_SCAN_COLS)
            .filter(PgFilter::gt("id", jsnum::number_to_string(after_id)))
            .order("id", true)
            .limit(limit);
        if let Some(since) = since_iso {
            spec = spec.filter(PgFilter::gte("block_time", since));
        }
        self.store.select_rows("wss_price_ticks", &spec)
    }
}
