//! Live-engine FA roster initialization (JS `FourMemeWssTradingEngine`
//! `_initializeDataSources` step 3.1): smart_bot/sniper DB rosters + the 9
//! static `config/rosters` files, loaded into the engine's shared FA.
//!
//! Failures are fail-open (warn) with the same messages/semantics as the
//! backtest initializer in `richer_backtest::prod::init_fa_rosters`; this
//! wrapper only adapts the engine logger/sleeper ports and borrows the shared
//! `FactorAggregator` instance used by the collector bridge.

use std::cell::RefCell;
use std::path::Path;
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use serde_json::Value;

use richer_backtest::js_json::from_serde_value;
use richer_backtest::logging::{LogLevel as BtLogLevel, Logger as BtLogger};
use richer_backtest::prod::{init_fa_rosters, FaRosterInit};
use richer_backtest::runtime::Sleeper as BtSleeper;
use richer_engine::r#abstract::live::adapters::prod::PostgrestStore;
use richer_engine::traits::{FaRosterLoader, LogLevel, Logger};
use richer_fa::FactorAggregator;

struct BufferedBtLogger {
    entries: Arc<Mutex<Vec<(BtLogLevel, String, String)>>>,
}

impl BtLogger for BufferedBtLogger {
    fn log(&self, level: BtLogLevel, _experiment_id: Option<&str>, tag: &str, msg: &str) {
        if let Ok(mut g) = self.entries.lock() {
            g.push((level, tag.to_string(), msg.to_string()));
        }
    }
}

struct ThreadBtSleeper;

impl BtSleeper for ThreadBtSleeper {
    fn sleep_ms(&self, ms: u64) {
        if ms > 0 {
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
    }
}

pub struct LiveFaRosterLoader {
    pub store: PostgrestStore,
    pub fa: Rc<RefCell<FactorAggregator>>,
    pub logger: Rc<dyn Logger>,
}

impl FaRosterLoader for LiveFaRosterLoader {
    fn load_rosters(&self, roster_dir: &str, ws_config: &Value, experiment_id: Option<&str>) {
        let ws_js = from_serde_value(ws_config);
        let entries: Arc<Mutex<Vec<(BtLogLevel, String, String)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let logger = BufferedBtLogger {
            entries: entries.clone(),
        };
        let sleeper = ThreadBtSleeper;
        let init = FaRosterInit {
            roster_dir: Path::new(roster_dir),
            store: &self.store,
            ws_config: &ws_js,
            logger: &logger,
            experiment_id,
            sleeper: &sleeper,
        };
        {
            let fa = self.fa.borrow();
            init_fa_rosters(&fa, &init);
        }
        let drained = match entries.lock() {
            Ok(mut g) => std::mem::take(&mut *g),
            Err(p) => std::mem::take(&mut *p.into_inner()),
        };
        for (level, tag, msg) in drained {
            let lvl = match level {
                BtLogLevel::Debug => LogLevel::Debug,
                BtLogLevel::Info => LogLevel::Info,
                BtLogLevel::Warn => LogLevel::Warn,
                BtLogLevel::Error => LogLevel::Error,
            };
            self.logger.log(lvl, &tag, &msg);
        }
    }
}
