//! Production `TickGateway` for `build-wallet-profiles` (W6 offline profiles).
//!
//! Mirrors `scripts/wallet-profiles/lib/data-fetcher.js` and
//! `scripts/build-wallet-profiles.cjs`:
//! - `wss_price_ticks` page: select SELECT_COLS, order id asc limit 1000,
//!   optional `.gt('id', afterId)` (full-table id keyset; no experiment_id /
//!   platform filter, matching GlobalTickCache).
//! - `wss_price_ticks` max id: select id, order id desc limit 1.
//! - `token_profiles` batch: select `token_address,category,profile`
//!   `.in('token_address', batch)` (batch ≤100).
//! - `wallet_offline_profiles` upsert onConflict `address`.

use richer_core::jsnum;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::wallet_profiles::TickGateway;

/// `SELECT_COLS` from `scripts/wallet-profiles/lib/data-fetcher.js` (order preserved).
pub const WALLET_TICK_COLS: &str = "id,token_address,trade_type,trader_address,sender_address,price_bnb,price_usd,bnb_amount,token_amount,block_number,block_time,received_at,tx_hash,price_outlier";
pub const WALLET_TICK_PAGE: usize = 1000;

pub struct ProdWalletProfileGateway {
    store: ProdStore,
}

impl ProdWalletProfileGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl TickGateway for ProdWalletProfileGateway {
    fn fetch_ticks_page_after(&mut self, after_id: Option<f64>) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns(WALLET_TICK_COLS)
            .order("id", true)
            .limit(WALLET_TICK_PAGE);
        if let Some(id) = after_id {
            spec = spec.filter(PgFilter::gt("id", jsnum::number_to_string(id)));
        }
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn fetch_max_tick_id(&mut self) -> Result<Option<f64>, String> {
        let spec = SelectSpec::new()
            .columns("id")
            .order("id", false)
            .limit(1);
        let rows = self.store.select_rows("wss_price_ticks", &spec)?;
        let id = rows
            .first()
            .map(|r| richer_analysis::jsutil::to_num(&richer_analysis::jsutil::prop(r, "id")));
        Ok(match id {
            Some(n) if n.is_finite() => Some(n),
            _ => None,
        })
    }

    fn query_token_profiles_batch(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        if batch.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("token_address,category,profile")
            .filter(PgFilter::in_("token_address", batch.to_vec()));
        self.store.select_rows("token_profiles", &spec)
    }

    fn upsert_wallet_profiles_batch(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.store
            .upsert_rows("wallet_offline_profiles", batch, Some("address"))
    }
}
