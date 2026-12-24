//! `PortfolioTracker` — in-memory snapshots (`persistenceEnabled:false,
//! autoSnapshot:false`; no DB writes).

use indexmap::IndexMap;
use richer_core::decimal::Decimal;
use serde_json::{Map, Value};

use crate::traits::Clock;

#[derive(Debug, Clone, PartialEq)]
pub struct PortfolioSnapshot {
    pub portfolio_id: String,
    pub timestamp_ms: f64,
    pub total_value: Decimal,
    pub cash_balance: Decimal,
    pub positions: IndexMap<String, Decimal>,
    pub metadata: Value,
}

impl PortfolioSnapshot {
    pub fn to_json(&self) -> Value {
        let mut positions = Map::new();
        for (k, v) in &self.positions {
            positions.insert(k.clone(), Value::String(v.value_of()));
        }
        let mut m = Map::new();
        m.insert("portfolioId".to_string(), Value::String(self.portfolio_id.clone()));
        m.insert(
            "timestamp".to_string(),
            Value::from(self.timestamp_ms),
        );
        m.insert(
            "totalValue".to_string(),
            Value::String(self.total_value.value_of()),
        );
        m.insert(
            "cashBalance".to_string(),
            Value::String(self.cash_balance.value_of()),
        );
        m.insert("positions".to_string(), Value::Object(positions));
        m.insert("metadata".to_string(), self.metadata.clone());
        Value::Object(m)
    }
}

#[derive(Debug, Default)]
pub struct PortfolioTracker {
    snapshots: IndexMap<String, Vec<PortfolioSnapshot>>,
    events: Vec<(String, Value)>,
}

impl PortfolioTracker {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn create_snapshot(
        &mut self,
        portfolio_id: &str,
        positions: &IndexMap<String, (Decimal, Decimal)>,
        cash_balance: &Decimal,
        total_value: &Decimal,
        metadata: &Value,
        clock: &dyn Clock,
    ) -> PortfolioSnapshot {
        let now = clock.now_ms();
        let mut pos_values = IndexMap::new();
        for (addr, (amount, price)) in positions {
            pos_values.insert(addr.clone(), amount.times(price));
        }
        let snap = PortfolioSnapshot {
            portfolio_id: portfolio_id.to_string(),
            timestamp_ms: now,
            total_value: total_value.clone(),
            cash_balance: cash_balance.clone(),
            positions: pos_values,
            metadata: metadata.clone(),
        };
        self.snapshots
            .entry(portfolio_id.to_string())
            .or_default()
            .push(snap.clone());
        self.events.push((
            "snapshot_created".to_string(),
            serde_json::json!({
                "portfolioId": portfolio_id,
                "snapshot": snap.to_json(),
            }),
        ));
        snap
    }

    pub fn get_snapshots(&self, portfolio_id: &str) -> &[PortfolioSnapshot] {
        self.snapshots
            .get(portfolio_id)
            .map(|v| v.as_slice())
            .unwrap_or(&[])
    }

    pub fn events(&self) -> &[(String, Value)] {
        &self.events
    }
}
