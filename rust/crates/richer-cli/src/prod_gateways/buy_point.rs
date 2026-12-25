//! Production gateways for `buy-point build-set-signals` (BP3) and
//! `buy-point build-set` (BP1).
//!
//! `build-set-signals` mirrors `scripts/buy-point/build-set-signals.cjs`:
//! - count: `strategy_signals` select `id` `{count:'exact'}` eq experiment_id
//!   eq signal_type=BUY limit 1 (GET + `Prefer: count=exact`).
//! - page: select `id,created_at,signal_type,token_address,metadata` eq
//!   experiment_id eq signal_type=BUY order id asc range page.
//!
//! `build-set` mirrors `scripts/buy-point/build-set.mjs` (with
//! DIV-M3-TOOLS-001: `strategy_library` reads `definition`, not the dropped
//! `legs` column; JS `.in` batches/pagination are driven by the tool):
//! - `experiments` by ids / latest live.
//! - `strategy_signals` / `trades` paged by (created_at asc, id asc).
//! - `signal_meta_by_ids` `.in(id, ids)`.
//! - `cheat_detection` is_valid=true `.in(token_address, batch)` order
//!   analyzed_at desc limit 1000.
//! - `strategy_library` select `id,name,version,definition` eq name maybeSingle.
//! - `wss_events` token_create eq token order id asc limit 5.
//! - `wss_price_ticks` window eq token gte/lte block_time gt id order id asc
//!   limit TICK_PAGE.
//! - `trades` per (exp, token) order created_at asc limit 2001.

use richer_core::jsnum;
use richer_engine::r#abstract::live::adapters::prod::{PgFilter, SelectSpec};
use richer_strategy::JsVal;

use super::ProdStore;
use crate::buy_point::BuyPointSignalsGateway;
use crate::buy_point_build_set::BuildSetGateway;

/// `TICK_COLS` from `scripts/buy-point/build-set.mjs:41` (order preserved).
pub const BUILD_SET_TICK_COLS: &str = "id,block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token,token_address";

fn range_limit(from: usize, to: usize) -> Result<usize, String> {
    if to < from {
        return Err(format!("分页区间非法：from={}, to={}", from, to));
    }
    Ok(to - from + 1)
}

pub struct ProdBuyPointGateway {
    store: ProdStore,
}

impl ProdBuyPointGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl BuyPointSignalsGateway for ProdBuyPointGateway {
    fn count_buy_signals(&mut self, exp_id: &str) -> Result<f64, String> {
        let spec = SelectSpec::new()
            .columns("id")
            .eq("experiment_id", exp_id)
            .eq("signal_type", "BUY")
            .limit(1);
        self.store.count_exact_get("strategy_signals", &spec)
    }

    fn buy_signals_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,created_at,signal_type,token_address,metadata")
            .eq("experiment_id", exp_id)
            .eq("signal_type", "BUY")
            .order("id", true)
            .offset(offset)
            .limit(limit);
        self.store.select_rows("strategy_signals", &spec)
    }
}

pub struct ProdBuildSetGateway {
    store: ProdStore,
}

impl ProdBuildSetGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl BuildSetGateway for ProdBuildSetGateway {
    fn experiments_by_ids(&mut self, ids: &[String]) -> Result<Vec<JsVal>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("id,experiment_name,created_at")
            .filter(PgFilter::in_("id", ids.to_vec()));
        self.store.select_rows("experiments", &spec)
    }

    fn latest_live_experiments(&mut self, limit: usize) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,experiment_name,created_at")
            .eq("trading_mode", "live")
            .order("created_at", false)
            .limit(limit);
        self.store.select_rows("experiments", &spec)
    }

    fn signals_page(
        &mut self,
        exp_id: &str,
        from: usize,
        to: usize,
    ) -> Result<Vec<JsVal>, String> {
        let limit = range_limit(from, to)?;
        let spec = SelectSpec::new()
            .columns("id,token_address,token_symbol,created_at,metadata")
            .eq("experiment_id", exp_id)
            .eq("signal_type", "BUY")
            .order("created_at", true)
            .order("id", true)
            .offset(from)
            .limit(limit);
        self.store.select_rows("strategy_signals", &spec)
    }

    fn trades_page(
        &mut self,
        exp_id: &str,
        from: usize,
        to: usize,
    ) -> Result<Vec<JsVal>, String> {
        let limit = range_limit(from, to)?;
        let spec = SelectSpec::new()
            .columns(
                "id,token_address,input_currency,input_amount,output_amount,executed_at,created_at,signal_id",
            )
            .eq("experiment_id", exp_id)
            .eq("trade_direction", "buy")
            .eq("success", "true")
            .order("created_at", true)
            .order("id", true)
            .offset(from)
            .limit(limit);
        self.store.select_rows("trades", &spec)
    }

    fn signal_meta_by_ids(&mut self, ids: &[JsVal]) -> Result<Vec<JsVal>, String> {
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let values: Vec<String> = ids.iter().map(|v| v.js_to_string()).collect();
        let spec = SelectSpec::new()
            .columns("id,metadata")
            .filter(PgFilter::in_("id", values));
        self.store.select_rows("strategy_signals", &spec)
    }

    fn cheat_grade_rows(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String> {
        if tokens.is_empty() {
            return Ok(Vec::new());
        }
        let spec = SelectSpec::new()
            .columns("token_address,analyzed_at,snapshot_digest")
            .eq("is_valid", "true")
            .filter(PgFilter::in_("token_address", tokens.to_vec()))
            .order("analyzed_at", false)
            .limit(1000);
        self.store.select_rows("cheat_detection", &spec)
    }

    fn strategy_library_by_name(&mut self, name: &str) -> Result<Option<JsVal>, String> {
        // DIV-M3-TOOLS-001: v2 schema dropped `legs`; read `definition` + maybeSingle.
        let spec = SelectSpec::new()
            .columns("id,name,version,definition")
            .eq("name", name);
        self.store.select_maybe_single("strategy_library", &spec)
    }

    fn token_create_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("platform,payload,block_time")
            .eq("kind", "token_create")
            .eq("token_address", token)
            .order("id", true)
            .limit(5);
        self.store.select_rows("wss_events", &spec)
    }

    fn ticks_page(
        &mut self,
        token: &str,
        start_iso: &str,
        end_iso: &str,
        anchor_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let anchor_text = jsnum::number_to_string(anchor_id);
        let spec = SelectSpec::new()
            .columns(BUILD_SET_TICK_COLS)
            .eq("token_address", token)
            .filter(PgFilter::gte("block_time", start_iso))
            .filter(PgFilter::lte("block_time", end_iso))
            .filter(PgFilter::gt("id", anchor_text))
            .order("id", true)
            .limit(limit);
        self.store.select_rows("wss_price_ticks", &spec)
    }

    fn trade_join_rows(&mut self, exp_id: &str, token: &str) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns(
                "id,trade_direction,success,input_amount,output_amount,created_at,executed_at,signal_id",
            )
            .eq("experiment_id", exp_id)
            .eq("token_address", token)
            .order("created_at", true)
            .limit(2001);
        self.store.select_rows("trades", &spec)
    }
}
