//! Production `CheatGateway` for `cheat-regression`.
//! Mirrors `scripts/cheat-detection/run.mjs`:
//! - `wss_price_ticks` select TICK_COLS eq token_address order block_number asc,
//!   log_index asc limit n (anchor window) / limit PULL_LIMIT+1 (full).
//! - `wss_events` select `platform,payload,block_time` eq kind token_create
//!   eq token_address order id asc limit 5.
//! - `trades` select `token_address,token_symbol,created_at` eq experiment_id
//!   eq trade_direction=buy eq success=true order created_at asc limit 1000.

use richer_engine::r#abstract::live::adapters::prod::SelectSpec;
use richer_strategy::JsVal;

use super::ProdStore;
use crate::cheat_regression::{CheatGateway, PULL_LIMIT};

/// `TICK_COLS` from `scripts/cheat-detection/run.mjs:55` (order preserved).
pub const CHEAT_TICK_COLS: &str = "block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token";

pub struct ProdCheatGateway {
    store: ProdStore,
}

impl ProdCheatGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }

    fn ticks_spec(token: &str, limit: usize) -> SelectSpec {
        SelectSpec::new()
            .columns(CHEAT_TICK_COLS)
            .eq("token_address", token)
            .order("block_number", true)
            .order("log_index", true)
            .limit(limit)
    }
}

impl CheatGateway for ProdCheatGateway {
    fn pull_ticks_to_anchor(&mut self, token: &str, n: usize) -> Result<Vec<JsVal>, String> {
        let spec = Self::ticks_spec(token, n);
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn pull_full(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let spec = Self::ticks_spec(token, PULL_LIMIT + 1);
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn load_token_meta_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("platform,payload,block_time")
            .eq("kind", "token_create")
            .eq("token_address", token)
            .order("id", true)
            .limit(5);
        self.store.select_rows("wss_events", &spec)
    }

    fn fetch_first_buys(&mut self, exp_id: &str) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("token_address,token_symbol,created_at")
            .eq("experiment_id", exp_id)
            .eq("trade_direction", "buy")
            .eq("success", "true")
            .order("created_at", true)
            .limit(1000);
        self.store.select_rows("trades", &spec)
    }
}
