//! Production `experiments.stats` provider for the M5 engine (`B-LIVE-2`).
//!
//! JS `AbstractTradingEngine._calculateAndSaveStats()` constructs
//! `ExperimentStatsService` on demand, computes FIFO per-token PnL over the
//! experiment's `trades` rows and writes the 9-key stats object. The Rust
//! engine has the same seam via the injected `StatsProvider` port
//! (`AbstractEngine::calculate_and_save_stats`); production CLI wiring
//! previously left it `None`, so every stats interval tick (and the first
//! stop/exit timer) logged `[ERROR] 计算统计数据失败: 统计服务未注入`.
//!
//! This module supplies the production provider over the same audited
//! PostgREST store and the already-parity-locked `richer-backtest`
//! `ExperimentStatsService` port (`calculate_experiment_stats`:
//! `trades` paging `created_at ASC, id ASC`, 42P01/PGRST116 → empty, FIFO
//! `calculateTokenPnL` + `calculateStatsFromReturns`, 9-key JSON shape).
//!
//! The `trades` rows are parsed with `richer-backtest`'s JS-compatible JSON
//! parser (`JSON.parse` number semantics), mirroring supabase-js on the JS
//! side. Zero I/O occurs at construction; DB reads only when the engine's
//! stats interval fires.

use std::rc::Rc;

use serde_json::Value;

use richer_backtest::js_json::{parse_json as js_parse_json, JsonValue};
use richer_backtest::stats::pnl_fifo::{
    calculate_experiment_stats, TradesPage, TradesPageError, TradesRepository, TRADES_PAGE_SIZE,
};
use richer_engine::r#abstract::lifecycle::StatsProvider;
use richer_engine::r#abstract::live::adapters::prod::{PostgrestStore, SelectSpec};
use richer_engine::traits::Clock as EngineClock;

/// `richer_core::Clock` adapter over the engine clock (test/embedding seam).
struct CoreClockAdapter<'a>(&'a dyn EngineClock);

impl richer_core::Clock for CoreClockAdapter<'_> {
    fn now_ms(&self) -> f64 {
        self.0.now_ms()
    }
}

/// `TradesRepository` (`getTrades` query shape) over the production store.
struct StoreTradesRepository<'a> {
    store: &'a PostgrestStore,
}

impl TradesRepository for StoreTradesRepository<'_> {
    fn select_page(
        &mut self,
        experiment_id: &str,
        offset: usize,
        limit: usize,
        order_created_at_asc: bool,
        order_id_asc: bool,
    ) -> TradesPage {
        let mut spec = SelectSpec::new()
            .columns("*")
            .eq("experiment_id", experiment_id)
            .offset(offset)
            .limit(limit);
        if order_created_at_asc {
            spec = spec.order("created_at", true);
        }
        if order_id_asc {
            spec = spec.order("id", true);
        }
        match self.store.select_rows_raw("trades", &spec) {
            Ok(text) => {
                let trimmed = text.trim();
                if trimmed.is_empty() {
                    return TradesPage {
                        data: Vec::new(),
                        error: None,
                    };
                }
                match js_parse_json(trimmed) {
                    Ok(JsonValue::Array(items)) => TradesPage {
                        data: items,
                        error: None,
                    },
                    Ok(JsonValue::Null) => TradesPage {
                        data: Vec::new(),
                        error: None,
                    },
                    Ok(other) => TradesPage {
                        data: vec![other],
                        error: None,
                    },
                    Err(msg) => TradesPage {
                        data: Vec::new(),
                        error: Some(TradesPageError {
                            code: None,
                            message: msg,
                        }),
                    },
                }
            }
            Err(e) => TradesPage {
                data: Vec::new(),
                error: Some(TradesPageError {
                    code: e.code,
                    message: e.message,
                }),
            },
        }
    }
}

/// Production `StatsProvider`: mirrors JS `ExperimentStatsService` +
/// `experiments.update({ stats })` (the engine performs the write via its
/// `ExperimentRepo::update_stats`).
pub struct ProdStatsProvider {
    store: PostgrestStore,
    clock: Rc<dyn EngineClock>,
}

impl ProdStatsProvider {
    pub fn new(store: PostgrestStore, clock: Rc<dyn EngineClock>) -> Self {
        Self { store, clock }
    }

    /// Exposed for tests: page size used for the `trades` query.
    pub const PAGE_SIZE: usize = TRADES_PAGE_SIZE;
}

impl StatsProvider for ProdStatsProvider {
    fn calculate_stats(&self, experiment_id: &str) -> Result<Value, String> {
        let mut repo = StoreTradesRepository {
            store: &self.store,
        };
        let clock = CoreClockAdapter(&*self.clock);
        let stats = calculate_experiment_stats(&mut repo, experiment_id, &clock)
            .map_err(|e| e.0)?;
        // JS `JSON.stringify(stats)` then supabase-js JSON body: keep JS
        // number formatting semantics (0 vs 0.0, exponent form) for the
        // `experiments.stats` payload written by `ExperimentRepo::update_stats`.
        let json_text = stats.to_json().stringify();
        serde_json::from_str(&json_text).map_err(|e| format!("统计数据序列化失败: {e}"))
    }
}
