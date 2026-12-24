//! `ExperimentStatsService` web adapter.
//!
//! Owner of FIFO round replay / stats semantics is `richer-backtest::stats`
//! (spec §14.3: W2 must not re-implement FIFO). This module only supplies the
//! DB-backed `TradesSource` (JS baseline paging/query shape) and converts the
//! official `ExperimentStats` JSON into `serde_json::Value`.

use richer_backtest::js_json::JsonValue as BJsonValue;
use richer_backtest::stats::pnl_fifo::{
    calculate_experiment_stats_with_source, ExperimentStats, TradesSource,
};
use richer_backtest::stats::StatsError;
use richer_core::time::Clock;
use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::repo::{self, Query};
use crate::time_fmt::WebClock;
use crate::js;

struct StateClock<'a>(&'a dyn WebClock);

impl Clock for StateClock<'_> {
    fn now_ms(&self) -> f64 {
        self.0.now_ms()
    }
}

fn to_backtest_json(v: &Value) -> BJsonValue {
    match v {
        Value::Null => BJsonValue::Null,
        Value::Bool(b) => BJsonValue::Bool(*b),
        Value::Number(n) => BJsonValue::Number(n.as_f64().unwrap_or(f64::NAN)),
        Value::String(s) => BJsonValue::String(s.clone()),
        Value::Array(items) => BJsonValue::Array(items.iter().map(to_backtest_json).collect()),
        Value::Object(map) => BJsonValue::Object(
            map.iter()
                .map(|(k, val)| (k.clone(), to_backtest_json(val)))
                .collect(),
        ),
    }
}

fn from_backtest_json(v: &BJsonValue) -> Value {
    match v {
        BJsonValue::Null => Value::Null,
        BJsonValue::Bool(b) => Value::Bool(*b),
        BJsonValue::Number(x) => js::js_num_value(*x),
        BJsonValue::String(s) => Value::String(s.clone()),
        BJsonValue::Array(items) => Value::Array(items.iter().map(from_backtest_json).collect()),
        BJsonValue::Object(entries) => {
            let mut map = Map::new();
            for (k, val) in entries {
                map.insert(k.clone(), from_backtest_json(val));
            }
            Value::Object(map)
        }
        BJsonValue::Raw(raw) => serde_json::from_str(raw).unwrap_or(Value::Null),
    }
}

struct WebTradesSource<'a> {
    state: &'a WebAppState,
}

impl TradesSource for WebTradesSource<'_> {
    /// JS `ExperimentStatsService.getTrades` query shape: fixed 1000-row
    /// pages ordered by `created_at asc` only (no id tie; M2's default id tie
    /// is DIV-M2-002 and intentionally not applied to the web baseline).
    /// `42P01` / `PGRST116` → empty list; other DB errors → `查询交易数据失败: ...`.
    fn get_trades(&mut self, experiment_id: &str) -> Result<Vec<BJsonValue>, StatsError> {
        const PAGE_SIZE: i64 = 1000;
        let mut offset = 0i64;
        let mut all_data: Vec<BJsonValue> = Vec::new();
        loop {
            let q = Query::select("trades", "*")
                .eq_str("experiment_id", experiment_id)
                .range(offset, offset + PAGE_SIZE - 1)
                .order("created_at", true);
            match repo::rows(self.state.db.as_ref(), q) {
                Ok(rows) => {
                    if rows.is_empty() {
                        break;
                    }
                    let len = rows.len() as i64;
                    all_data.extend(rows.iter().map(to_backtest_json));
                    offset += PAGE_SIZE;
                    if len != PAGE_SIZE {
                        break;
                    }
                }
                Err(err) => {
                    let code = err.code.as_deref().unwrap_or("");
                    if code == "42P01" || code == "PGRST116" {
                        return Ok(Vec::new());
                    }
                    return Err(StatsError(format!("查询交易数据失败: {}", err.message)));
                }
            }
        }
        Ok(all_data)
    }
}

fn stats_to_value(stats: &ExperimentStats) -> Value {
    from_backtest_json(&stats.to_json())
}

pub fn calculate_experiment_stats(
    state: &WebAppState,
    experiment_id: &str,
) -> Result<Value, String> {
    let mut source = WebTradesSource { state };
    let clock = StateClock(state.clock.as_ref());
    match calculate_experiment_stats_with_source(&mut source, experiment_id, &clock) {
        Ok(stats) => Ok(stats_to_value(&stats)),
        Err(err) => Err(err.0),
    }
}
