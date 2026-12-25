//! Production `BtcGateway` for `backtest-token-case`.
//!
//! Read paths mirror `scripts/backtest-token-case.cjs`:
//! - `experiments` select `id,experiment_name,config` / `experiment_name` /
//!   `status` eq id limit 1.
//! - `wss_events` select `block_time` eq kind token_create eq token_address
//!   order block_time asc limit 1.
//! - `strategy_library` select `id,name,version,definition,updated_at`
//!   eq id|name limit 1.
//! - report signals: select `created_at,metadata,reason,token_address` eq
//!   experiment_id eq signal_type=BUY [eq token_address] order created_at asc
//!   limit 500.
//! - report trades: select `token_address,trade_direction,input_currency,
//!   input_amount,output_currency,output_amount,success,sold_cards` eq
//!   experiment_id [eq token_address] limit 2000.
//!
//! Remaining gap (honest, not faked): `create_experiment` (`--commit` write)
//! needs `ExperimentFactory.createFromConfig` semantics (UUID generation,
//! `Experiment.validate`, `toDatabaseFormat`, upsert onConflict id + single
//! return, and JS save() error swallowing); it is not wired in this slice.
//! Create dry-run, `--run` status polling and `--report` use real PostgREST.

use richer_analysis::jsutil::prop;
use richer_engine::r#abstract::live::adapters::prod::SelectSpec;
use richer_strategy::JsVal;

use super::ProdStore;
use crate::backtest_token_case::BtcGateway;

pub struct ProdBtcGateway {
    store: ProdStore,
}

impl ProdBtcGateway {
    pub fn new(store: ProdStore) -> Self {
        Self { store }
    }
}

impl BtcGateway for ProdBtcGateway {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("id,experiment_name,config")
            .eq("id", id)
            .limit(1);
        let rows = self.store.select_rows("experiments", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn experiment_name(&mut self, id: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("experiment_name")
            .eq("id", id)
            .limit(1);
        let rows = self.store.select_rows("experiments", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn token_create_earliest(&mut self, token: &str) -> Result<Option<JsVal>, String> {
        let spec = SelectSpec::new()
            .columns("block_time")
            .eq("kind", "token_create")
            .eq("token_address", token)
            .order("block_time", true)
            .limit(1);
        let rows = self.store.select_rows("wss_events", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn strategy_library_get(&mut self, key: &str, by_id: bool) -> Result<Option<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("id,name,version,definition,updated_at")
            .limit(1);
        spec = if by_id {
            spec.eq("id", key)
        } else {
            spec.eq("name", key)
        };
        let rows = self.store.select_rows("strategy_library", &spec)?;
        Ok(rows.into_iter().next())
    }

    fn experiment_status(&mut self, id: &str) -> Result<JsVal, String> {
        let spec = SelectSpec::new()
            .columns("status")
            .eq("id", id)
            .limit(1);
        let rows = self.store.select_rows("experiments", &spec)?;
        Ok(match rows.first() {
            Some(row) => prop(row, "status"),
            None => JsVal::Undefined,
        })
    }

    fn create_experiment(&mut self, _cfg: &JsVal) -> Result<JsVal, String> {
        Err(
            "backtest-token-case: create --commit 写入未接线（需 ExperimentFactory.createFromConfig 语义；dry-run / --run 状态查询 / --report 已走真实 PostgREST）"
                .to_string(),
        )
    }

    fn report_signals(
        &mut self,
        exp_id: &str,
        token: Option<&str>,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("created_at,metadata,reason,token_address")
            .eq("experiment_id", exp_id)
            .eq("signal_type", "BUY")
            .order("created_at", true)
            .limit(500);
        if let Some(t) = token {
            spec = spec.eq("token_address", t);
        }
        self.store.select_rows("strategy_signals", &spec)
    }

    fn report_trades(
        &mut self,
        exp_id: &str,
        token: Option<&str>,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns(
                "token_address,trade_direction,input_currency,input_amount,output_currency,output_amount,success,sold_cards",
            )
            .eq("experiment_id", exp_id)
            .limit(2000);
        if let Some(t) = token {
            spec = spec.eq("token_address", t);
        }
        self.store.select_rows("trades", &spec)
    }
}
