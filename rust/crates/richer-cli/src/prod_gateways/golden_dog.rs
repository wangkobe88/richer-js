//! Production `GoldenDogGateway` for `golden-dog-miss` (read-only).
//!
//! Mirrors `scripts/golden-dog-miss/run.mjs` queries (with DIV-M3-TOOLS-002:
//! `.in` batches ≤100 and paginated token_profiles / wss_events / signals /
//! ticks — the tool already chunks/paginates; this gateway is per page):
//! - `experiments` select `config,status,stopped_at,experiment_name` eq id limit 1.
//! - `experiment_tokens` select `token_address,token_symbol,platform,status,discovered_at`
//!   eq experiment_id range page (no order, matching JS paginate).
//! - `wss_events` window token_create select `token_address,block_time,platform`
//!   eq kind token_create gte/lte block_time range page.
//! - `token_profiles` select `token_address,category,peak_mcap_usd,
//!   max_change_percent,final_change_percent,classifier_version` `.in` batch.
//! - `wss_events` token_create batch select `token_address,platform,payload,block_time`
//!   eq kind token_create `.in` order block_time asc range page.
//! - `wss_events` graduation batch select `token_address,block_time,payload`
//!   eq kind graduation `.in` order block_time asc range page.
//! - `strategy_library` select `id,name,version,definition` limit 1 eq id (UUID)
//!   or eq name.
//! - `strategy_signals` select `token_address,metadata,reason,executed,created_at`
//!   eq experiment_id eq signal_type BUY order created_at asc range page.
//! - `wss_price_ticks` select TICK_COLS eq token_address range page (chain order
//!   sorting happens in memory in the tool; JS does not order in SQL).

use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::golden_dog_miss::GoldenDogGateway;

/// JS `TICK_COLS` (spaces removed by supabase-js `clean_select_columns`).
pub const GOLDEN_DOG_TICK_COLS: &str = "token_address,trade_type,trader_address,sender_address,price_bnb,bnb_amount,token_amount,block_number,block_time,tx_hash,log_index,price_outlier,platform";

fn is_uuid_any_case(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b.iter().enumerate().all(|(i, c)| match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        })
}

pub struct ProdGoldenDogGateway {
    store: ProdStore,
}

impl ProdGoldenDogGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl GoldenDogGateway for ProdGoldenDogGateway {
    fn experiment_row(&mut self, exp_id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("config,status,stopped_at,experiment_name")
            .eq("id", exp_id)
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
            .columns("token_address,token_symbol,platform,status,discovered_at")
            .eq("experiment_id", exp_id)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("experiment_tokens", &spec)
    }

    fn window_token_creates_page(
        &mut self,
        start: &str,
        end: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("token_address,block_time,platform")
            .eq("kind", "token_create")
            .filter(PgFilter::gte("block_time", start))
            .filter(PgFilter::lte("block_time", end))
            .offset(offset)
            .limit(limit);
        self.store.select_rows("wss_events", &spec)
    }

    fn token_profiles_batch(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String> {
        if tokens.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("token_address,category,peak_mcap_usd,max_change_percent,final_change_percent,classifier_version")
            .filter(PgFilter::in_("token_address", tokens.to_vec()));
        self.store.select_rows("token_profiles", &spec)
    }

    fn token_creates_batch(
        &mut self,
        tokens: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        if tokens.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("token_address,platform,payload,block_time")
            .eq("kind", "token_create")
            .filter(PgFilter::in_("token_address", tokens.to_vec()))
            .order("block_time", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("wss_events", &spec)
    }

    fn graduations_batch(
        &mut self,
        tokens: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        if tokens.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("token_address,block_time,payload")
            .eq("kind", "graduation")
            .filter(PgFilter::in_("token_address", tokens.to_vec()))
            .order("block_time", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("wss_events", &spec)
    }

    fn strategy_library_get(&mut self, key: &str) -> Result<Option<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("id,name,version,definition")
            .limit(1);
        spec = if is_uuid_any_case(key) {
            spec.eq("id", key)
        } else {
            spec.eq("name", key)
        };
        let rows = self.store.select_rows("strategy_library", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn signals_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("token_address,metadata,reason,executed,created_at")
            .eq("experiment_id", exp_id)
            .eq("signal_type", "BUY")
            .order("created_at", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("strategy_signals", &spec)
    }

    fn ticks_page(
        &mut self,
        token: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns(GOLDEN_DOG_TICK_COLS)
            .eq("token_address", token)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("wss_price_ticks", &spec)
    }
}
