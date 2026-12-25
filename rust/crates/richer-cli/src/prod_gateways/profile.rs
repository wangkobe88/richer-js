//! Production `TokenProfileGateway` for `build-token-profiles`.
//! Query shapes mirror `scripts/build-token-profiles.cjs`:
//! - `experiments` select `id,config` eq id (`.single()`; Rust takes ≤1 row).
//! - `experiment_tokens` select `token_address, raw_api_data, created_at`
//!   eq experiment_id order created_at asc, token_address asc range page.
//! - `wss_price_ticks` select `id,block_time` order id desc limit 1.
//! - `wss_events` token_create window: select `token_address,platform,payload,block_time`
//!   eq kind token_create gte block_time lt block_time order block_time asc,
//!   token_address asc limit 1000 + optional `.or()` keyset cursor.
//! - `wss_price_ticks` ticks: select cols `.in(token_address, batch)` order
//!   block_time asc range page.
//! - `token_profiles` upsert onConflict `token_address`.

use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::build_token_profiles::TokenProfileGateway;

pub struct ProdTokenProfileGateway {
    store: ProdStore,
}

impl ProdTokenProfileGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl TokenProfileGateway for ProdTokenProfileGateway {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,config")
            .eq("id", id)
            .limit(1);
        let rows = self.store.select_rows("experiments", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn experiment_tokens_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("token_address,raw_api_data,created_at")
            .eq("experiment_id", exp_id)
            .order("created_at", true)
            .order("token_address", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("experiment_tokens", &spec)
    }

    fn latest_tick(&mut self) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,block_time")
            .order("id", false)
            .limit(1);
        let rows = self.store.select_rows("wss_price_ticks", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn token_create_page(
        &mut self,
        from_iso: &str,
        to_iso: &str,
        cursor: Option<&(String, String)>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("token_address,platform,payload,block_time")
            .eq("kind", "token_create")
            .filter(PgFilter::gte("block_time", from_iso))
            .filter(PgFilter::lt("block_time", to_iso))
            .order("block_time", true)
            .order("token_address", true)
            .limit(limit);
        if let Some((bt, addr)) = cursor {
            // `tokenCreateKeysetFilter`: block_time > cursor ∨ (block_time = cursor ∧ address > cursor).
            spec = spec.filter(PgFilter::or(format!(
                "block_time.gt.{bt},and(block_time.eq.{bt},token_address.gt.{addr})"
            )));
        }
        self.store.select_rows("wss_events", &spec)
    }

    fn ticks_page(
        &mut self,
        batch: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns(
                "token_address,trader_address,trade_type,block_time,block_number,log_index,bnb_amount,price_bnb,price_usd,price_outlier",
            )
            .filter(PgFilter::in_("token_address", batch.to_vec()))
            .order("block_time", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn upsert_token_profiles(&mut self, batch: &[JsVal]) -> Result<(), String> {
        self.store
            .upsert_rows("token_profiles", batch, Some("token_address"))
    }
}
