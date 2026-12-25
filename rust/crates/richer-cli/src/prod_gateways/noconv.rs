//! Production `NoconvGateway` for `tmp-noconv-tokens`.
//! Mirrors `scripts/tmp-noconv-tokens.cjs`:
//! - `trades` select `*` eq experiment_id order created_at asc, id asc
//!   limit 1000 range(off, off+999).
//! - `strategy_signals` select `token_address,token_symbol,created_at,metadata`
//!   eq experiment_id eq action=buy eq executed=true order created_at asc,
//!   id asc limit 1000 range(off, off+999).

use richer_engine::r#abstract::live::adapters::prod::SelectSpec;
use richer_strategy::JsVal;

use super::ProdStore;
use crate::noconv_tokens::NoconvGateway;

pub const NOCONV_PAGE: usize = 1000;

pub struct ProdNoconvGateway {
    store: ProdStore,
}

impl ProdNoconvGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl NoconvGateway for ProdNoconvGateway {
    fn trades_page(&mut self, exp_id: &str, off: usize) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("*")
            .eq("experiment_id", exp_id)
            .order("created_at", true)
            .order("id", true)
            .offset(off)
            .limit(NOCONV_PAGE);
        self.store.select_rows("trades", &spec)
    }

    fn signals_page(&mut self, exp_id: &str, off: usize) -> Result<Vec<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("token_address,token_symbol,created_at,metadata")
            .eq("experiment_id", exp_id)
            .eq("action", "buy")
            .eq("executed", "true")
            .order("created_at", true)
            .order("id", true)
            .offset(off)
            .limit(NOCONV_PAGE);
        self.store.select_rows("strategy_signals", &spec)
    }
}
