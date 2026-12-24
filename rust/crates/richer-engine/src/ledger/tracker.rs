//! `PortfolioTracker` — in-memory snapshot tracker port of
//! `src/portfolio/trackers/PortfolioTracker.js` (memory storage adapter;
//! `persistenceEnabled:false` / `autoSnapshot:false` in PortfolioManager).

use std::cell::RefCell;

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL20};
use serde_json::{Map, Value};

use crate::entities::{js_truthy, prop};
use richer_core::js::js_number_parse;

fn js_to_number(v: &Value) -> f64 {
    js_number_parse(v)
}
use crate::ledger::calculator::{dec_field, PortfolioCalculator};
use crate::ledger::Position;
use crate::traits::{Clock, IdGenerator};

fn zero() -> Decimal {
    Decimal::zero(DECIMAL20)
}

fn dec_str(d: &Decimal) -> Value {
    Value::String(d.value_of())
}

fn abs_dec(d: &Decimal) -> Decimal {
    if d.is_negative() {
        zero().minus(d)
    } else {
        d.clone()
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct PortfolioSnapshot {
    pub id: String,
    pub portfolio_id: String,
    pub timestamp_ms: f64,
    pub total_value: Decimal,
    pub total_value_change: Decimal,
    pub total_value_change_percent: Decimal,
    pub positions: Vec<Position>,
    pub cash_balance: Decimal,
    pub blockchain: String,
    pub performance: Value,
    pub metadata: Value,
}

impl PortfolioSnapshot {
    pub fn to_json(&self) -> Value {
        let positions: Vec<Value> = self.positions.iter().map(|p| p.to_json()).collect();
        let mut m = Map::new();
        m.insert("id".into(), Value::String(self.id.clone()));
        m.insert("portfolioId".into(), Value::String(self.portfolio_id.clone()));
        m.insert("timestamp".into(), Value::from(self.timestamp_ms));
        m.insert("totalValue".into(), dec_str(&self.total_value));
        m.insert("totalValueChange".into(), dec_str(&self.total_value_change));
        m.insert(
            "totalValueChangePercent".into(),
            dec_str(&self.total_value_change_percent),
        );
        m.insert("positions".into(), Value::Array(positions));
        m.insert("cashBalance".into(), dec_str(&self.cash_balance));
        m.insert("blockchain".into(), Value::String(self.blockchain.clone()));
        m.insert("performance".into(), self.performance.clone());
        m.insert("metadata".into(), self.metadata.clone());
        Value::Object(m)
    }
}

#[derive(Debug)]
pub struct PortfolioTracker {
    pub auto_snapshot: bool,
    pub snapshot_interval: f64,
    pub max_snapshots: usize,
    pub enable_realtime_updates: bool,
    pub persistence_enabled: bool,
    pub storage_type: String,
    pub calculator: RefCell<PortfolioCalculator>,
    snapshots: IndexMap<String, Vec<PortfolioSnapshot>>,
    last_updates: IndexMap<String, f64>,
    events: Vec<(String, Value)>,
    next_snapshot_seq: u64,
}

impl Default for PortfolioTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl PortfolioTracker {
    pub fn new() -> Self {
        Self {
            auto_snapshot: false,
            snapshot_interval: 300000.0,
            max_snapshots: 1000,
            enable_realtime_updates: true,
            persistence_enabled: true,
            storage_type: "memory".to_string(),
            calculator: RefCell::new(PortfolioCalculator::new()),
            snapshots: IndexMap::new(),
            last_updates: IndexMap::new(),
            events: Vec::new(),
            next_snapshot_seq: 1,
        }
    }

    /// PortfolioManager constructs tracker with `{autoSnapshot:false,
    /// persistenceEnabled:false}` (memory only).
    pub fn for_portfolio_manager() -> Self {
        let mut t = Self::new();
        t.persistence_enabled = false;
        t
    }

    pub fn with_config(config: &Value) -> Self {
        let mut t = Self::new();
        if let Some(v) = prop(config, "autoSnapshot") {
            t.auto_snapshot = js_truthy(v);
        }
        if let Some(v) = prop(config, "snapshotInterval").filter(|v| js_truthy(v)) {
            t.snapshot_interval = js_to_number(v);
        }
        if let Some(v) = prop(config, "maxSnapshots").filter(|v| js_truthy(v)) {
            let n = js_to_number(v);
            if n >= 0.0 && n.is_finite() {
                t.max_snapshots = n as usize;
            }
        }
        if let Some(v) = prop(config, "enableRealtimeUpdates") {
            t.enable_realtime_updates = js_truthy(v);
        }
        if let Some(v) = prop(config, "persistenceEnabled") {
            t.persistence_enabled = js_truthy(v);
        }
        if let Some(v) = prop(config, "storageType").and_then(|v| v.as_str()) {
            t.storage_type = v.to_string();
        }
        t
    }

    pub fn events(&self) -> &[(String, Value)] {
        &self.events
    }

    pub fn last_updates(&self) -> &IndexMap<String, f64> {
        &self.last_updates
    }

    pub fn generate_snapshot_id(&mut self, ids: &dyn IdGenerator, now_ms: f64) -> String {
        let seq = self.next_snapshot_seq;
        self.next_snapshot_seq += 1;
        ids.snapshot_id(now_ms, seq)
    }

    /// `createSnapshot(portfolioId, positions, cashBalance, metadata)`.
    pub fn create_snapshot(
        &mut self,
        portfolio_id: &str,
        positions: &IndexMap<String, Position>,
        cash_balance: &Decimal,
        metadata: &Value,
        clock: &dyn Clock,
        ids: &dyn IdGenerator,
    ) -> PortfolioSnapshot {
        let now = clock.now_ms();
        // const timestamp = metadata.backtestTime || metadata.historicalTime || Date.now();
        let timestamp = prop(metadata, "backtestTime")
            .filter(|v| js_truthy(v))
            .map(js_to_number)
            .or_else(|| {
                prop(metadata, "historicalTime")
                    .filter(|v| js_truthy(v))
                    .map(js_to_number)
            })
            .unwrap_or(now);

        // updatedPositions + totalValue
        let mut updated_positions: IndexMap<String, Position> = IndexMap::new();
        {
            let calc = self.calculator.borrow();
            for (address, position) in positions {
                let cached = calc.get_price_from_cache(address, now);
                let current_price = match cached {
                    Some(p) => p,
                    None => position.current_price.clone(),
                };
                let updated = calc.calculate_position_value(position, &current_price, now);
                updated_positions.insert(address.clone(), updated);
            }
        }
        let total_value = {
            let calc = self.calculator.borrow();
            calc.calculate_total_portfolio_value(&updated_positions, cash_balance)
        };

        // previous snapshot delta
        let previous_snapshots = self.snapshots.get(portfolio_id).cloned().unwrap_or_default();
        let mut total_value_change = zero();
        let mut total_value_change_percent = zero();
        if let Some(last) = previous_snapshots.last() {
            total_value_change = total_value.minus(&last.total_value);
            total_value_change_percent = if last.total_value.gt(&zero()) {
                total_value_change
                    .div(&last.total_value)
                    .times(&Decimal::from_i64_with(DECIMAL20, 100))
            } else {
                zero()
            };
        }
        let performance = self.calculate_performance(&previous_snapshots);
        let snapshot_id = self.generate_snapshot_id(ids, now);
        let blockchain = match prop(metadata, "blockchain") {
            Some(v) if js_truthy(v) => crate::entities::js_to_string(v),
            _ => "bnb".to_string(),
        };
        let mut meta = Map::new();
        for key in ["walletAddress", "blockchain", "tradingMode", "strategy", "experimentId"] {
            if let Some(v) = prop(metadata, key) {
                meta.insert(key.to_string(), v.clone());
            }
        }
        let version = match prop(metadata, "version") {
            Some(v) if js_truthy(v) => v.clone(),
            _ => Value::String("1.0.0".to_string()),
        };
        meta.insert("version".into(), version);
        meta.insert("createdAt".into(), Value::from(timestamp));
        meta.insert("updatedAt".into(), Value::from(timestamp));

        let snapshot = PortfolioSnapshot {
            id: snapshot_id,
            portfolio_id: portfolio_id.to_string(),
            timestamp_ms: timestamp,
            total_value: total_value.clone(),
            total_value_change: total_value_change.clone(),
            total_value_change_percent: total_value_change_percent.clone(),
            positions: updated_positions.into_values().collect(),
            cash_balance: Decimal::from_decimal_with(DECIMAL20, cash_balance),
            blockchain,
            performance,
            metadata: Value::Object(meta),
        };

        let list = self
            .snapshots
            .entry(portfolio_id.to_string())
            .or_default();
        list.push(snapshot.clone());
        if list.len() > self.max_snapshots {
            list.remove(0);
        }
        self.last_updates.insert(portfolio_id.to_string(), timestamp);

        self.events.push((
            "snapshot_created".to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "snapshot": snapshot.to_json(),
                "totalValue": total_value.value_of(),
                "change": total_value_change_percent.value_of(),
            }),
        ));
        if abs_dec(&total_value_change_percent).gt(&Decimal::from_f64_with(DECIMAL20, 0.1)) {
            self.events.push((
                "value_changed".to_string(),
                serde_json::json!({
                    "portfolioId": portfolio_id,
                    "totalValue": total_value.value_of(),
                    "change": total_value_change_percent.value_of(),
                    "timestamp": timestamp,
                }),
            ));
        }
        snapshot
    }

    pub fn get_snapshots(
        &self,
        portfolio_id: &str,
        limit: Option<i64>,
        from: Option<f64>,
        to: Option<f64>,
    ) -> Vec<PortfolioSnapshot> {
        let mut filtered: Vec<PortfolioSnapshot> =
            self.snapshots.get(portfolio_id).cloned().unwrap_or_default();
        if let Some(f) = from {
            if f != 0.0 && !f.is_nan() {
                filtered.retain(|s| s.timestamp_ms >= f);
            }
        }
        if let Some(t) = to {
            if t != 0.0 && !t.is_nan() {
                filtered.retain(|s| s.timestamp_ms <= t);
            }
        }
        if let Some(l) = limit {
            if l > 0 {
                let n = l as usize;
                if filtered.len() > n {
                    filtered = filtered.split_off(filtered.len() - n);
                }
            }
        }
        filtered.sort_by(|a, b| {
            a.timestamp_ms
                .partial_cmp(&b.timestamp_ms)
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        filtered
    }

    pub fn get_latest_snapshot(&self, portfolio_id: &str) -> Option<PortfolioSnapshot> {
        self.get_snapshots(portfolio_id, Some(1), None, None)
            .into_iter()
            .next()
    }

    pub fn get_snapshots_in_range(
        &self,
        portfolio_id: &str,
        start_time: f64,
        end_time: f64,
    ) -> Vec<PortfolioSnapshot> {
        self.get_snapshots(portfolio_id, None, Some(start_time), Some(end_time))
    }

    pub fn delete_snapshot(&mut self, portfolio_id: &str, snapshot_id: &str) -> bool {
        let mut found = false;
        if let Some(list) = self.snapshots.get_mut(portfolio_id) {
            if let Some(idx) = list.iter().position(|s| s.id == snapshot_id) {
                list.remove(idx);
                found = true;
            }
        }
        if found {
            self.events.push((
                "snapshot_deleted".to_string(),
                serde_json::json!({
                    "portfolioId": portfolio_id,
                    "snapshotId": snapshot_id,
                }),
            ));
        }
        found
    }

    /// `cleanupSnapshots(portfolioId, retentionDays)` (cutoff = now - days*86400000).
    pub fn cleanup_snapshots(
        &mut self,
        portfolio_id: &str,
        retention_days: f64,
        now_ms: f64,
    ) -> usize {
        let cutoff = now_ms - retention_days * 24.0 * 60.0 * 60.0 * 1000.0;
        let to_delete: Vec<String> = self
            .snapshots
            .get(portfolio_id)
            .map(|list| {
                list.iter()
                    .filter(|s| s.timestamp_ms < cutoff)
                    .map(|s| s.id.clone())
                    .collect()
            })
            .unwrap_or_default();
        let mut deleted = 0usize;
        for id in to_delete {
            if self.delete_snapshot(portfolio_id, &id) {
                deleted += 1;
            }
        }
        deleted
    }

    /// `calculatePerformance(snapshots)` (tracker shape with percent fields).
    pub fn calculate_performance(&self, snapshots: &[PortfolioSnapshot]) -> Value {
        let mut m = Map::new();
        if snapshots.len() < 2 {
            for k in [
                "totalReturn",
                "totalReturnPercent",
                "dailyReturn",
                "dailyReturnPercent",
                "weeklyReturn",
                "weeklyReturnPercent",
                "monthlyReturn",
                "monthlyReturnPercent",
                "yearlyReturn",
                "yearlyReturnPercent",
                "maxDrawdown",
                "maxDrawdownPercent",
                "sharpeRatio",
                "volatility",
                "profitFactor",
            ] {
                m.insert(k.to_string(), dec_str(&zero()));
            }
            m.insert("winRate".into(), Value::from(0));
            return Value::Object(m);
        }
        let first = &snapshots[0];
        let current = &snapshots[snapshots.len() - 1];
        let total_return = current.total_value.minus(&first.total_value);
        let total_return_percent = if first.total_value.gt(&zero()) {
            total_return
                .div(&first.total_value)
                .times(&Decimal::from_i64_with(DECIMAL20, 100))
        } else {
            zero()
        };
        m.insert("totalReturn".into(), dec_str(&total_return));
        m.insert("totalReturnPercent".into(), dec_str(&total_return_percent));
        for k in [
            "dailyReturn",
            "dailyReturnPercent",
            "weeklyReturn",
            "weeklyReturnPercent",
            "monthlyReturn",
            "monthlyReturnPercent",
            "yearlyReturn",
            "yearlyReturnPercent",
            "maxDrawdown",
            "maxDrawdownPercent",
            "sharpeRatio",
            "volatility",
            "profitFactor",
        ] {
            m.insert(k.to_string(), dec_str(&zero()));
        }
        m.insert("winRate".into(), Value::from(0));
        Value::Object(m)
    }

    pub fn get_snapshot_stats(&self, portfolio_id: &str) -> Value {
        let list = self.snapshots.get(portfolio_id);
        let len = list.map(|l| l.len()).unwrap_or(0);
        let last_update = self.last_updates.get(portfolio_id).copied().unwrap_or(0.0);
        let last_snapshot = list
            .and_then(|l| l.last())
            .map(|s| s.timestamp_ms)
            .unwrap_or(0.0);
        let oldest = list
            .and_then(|l| l.first())
            .map(|s| s.timestamp_ms)
            .unwrap_or(0.0);
        let newest = last_snapshot;
        serde_json::json!({
            "totalSnapshots": len,
            "lastSnapshot": last_snapshot,
            "lastUpdate": last_update,
            "oldestSnapshot": oldest,
            "newestSnapshot": newest,
        })
    }

    pub fn destroy(&mut self) {
        self.snapshots.clear();
        self.last_updates.clear();
    }

    pub fn snapshot_count(&self, portfolio_id: &str) -> usize {
        self.snapshots.get(portfolio_id).map(|l| l.len()).unwrap_or(0)
    }

    pub fn all_snapshots(&self) -> &IndexMap<String, Vec<PortfolioSnapshot>> {
        &self.snapshots
    }
}

/// Parse a decimal field from a metrics JSON object (for PM internal use).
pub fn metric_dec(metrics: &Value, key: &str) -> Decimal {
    dec_field(metrics, key)
}
