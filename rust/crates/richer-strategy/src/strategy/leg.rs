//! Loaded `Strategy` object (28 fixed keys, spec §1.3) and fixture serialization.

use std::sync::Arc;

use serde::{Serialize, Serializer};

use crate::ast::Ast;

use super::normalize::{
    Cards, SellDebounceByType, SellDebounceParams, SellKind, SignalGate,
};
use super::value::{number_to_fixture_json, JsVal};

#[derive(Debug, Clone)]
pub struct Strategy {
    pub id: JsVal,
    pub name: JsVal,
    pub description: JsVal,
    pub action: JsVal,
    pub priority: JsVal,
    pub condition: Arc<Ast>,
    pub condition_text: String,
    pub enabled: JsVal,
    pub max_executions: JsVal,
    pub buy_phase: JsVal,
    pub pre_buy_check_condition: JsVal,
    pub repeat_buy_check_condition: JsVal,
    pub gmgn_check_condition: JsVal,
    pub cheat_check_condition: JsVal,
    pub signal_gate: Option<SignalGate>,
    pub narrative_call_condition: JsVal,
    pub narrative_prefetch_condition: JsVal,
    pub narrative_trigger_condition: JsVal,
    pub bypass_debounce: bool,
    pub sell_debounce: Option<SellDebounceParams>,
    pub sell_debounce_by_type: Option<SellDebounceByType>,
    pub lock_token_after_sell: bool,
    pub cumulative_loss_lock_pct: JsVal,
    pub cards: Cards,
    pub cooldown_sec: Option<f64>,
    pub stalled_scan_after_sec: Option<f64>,
    pub sell_kind: SellKind,
    pub pass_gate: Option<String>,
}

impl Strategy {
    pub fn is_buy(&self) -> bool {
        matches!(&self.action, JsVal::String(s) if s == "buy")
    }

    pub fn is_sell(&self) -> bool {
        matches!(&self.action, JsVal::String(s) if s == "sell")
    }

    pub fn is_enabled(&self) -> bool {
        self.enabled.js_truthy()
    }

    /// Exact JS-loaded strategy object (28 keys, fixed order; special numbers encoded).
    pub fn to_fixture_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        map.insert("id".into(), self.id.to_fixture_json());
        map.insert("name".into(), self.name.to_fixture_json());
        map.insert("description".into(), self.description.to_fixture_json());
        map.insert("action".into(), self.action.to_fixture_json());
        map.insert("priority".into(), self.priority.to_fixture_json());
        map.insert("condition".into(), self.condition.to_json_value());
        map.insert(
            "conditionText".into(),
            serde_json::Value::String(self.condition_text.clone()),
        );
        map.insert("enabled".into(), self.enabled.to_fixture_json());
        map.insert("maxExecutions".into(), self.max_executions.to_fixture_json());
        map.insert("buyPhase".into(), self.buy_phase.to_fixture_json());
        map.insert(
            "preBuyCheckCondition".into(),
            self.pre_buy_check_condition.to_fixture_json(),
        );
        map.insert(
            "repeatBuyCheckCondition".into(),
            self.repeat_buy_check_condition.to_fixture_json(),
        );
        map.insert(
            "gmgnCheckCondition".into(),
            self.gmgn_check_condition.to_fixture_json(),
        );
        map.insert(
            "cheatCheckCondition".into(),
            self.cheat_check_condition.to_fixture_json(),
        );
        map.insert(
            "signalGate".into(),
            match &self.signal_gate {
                Some(sg) => sg.to_fixture_json(),
                None => serde_json::Value::Null,
            },
        );
        map.insert(
            "narrativeCallCondition".into(),
            self.narrative_call_condition.to_fixture_json(),
        );
        map.insert(
            "narrativePrefetchCondition".into(),
            self.narrative_prefetch_condition.to_fixture_json(),
        );
        map.insert(
            "narrativeTriggerCondition".into(),
            self.narrative_trigger_condition.to_fixture_json(),
        );
        map.insert(
            "bypassDebounce".into(),
            serde_json::Value::Bool(self.bypass_debounce),
        );
        map.insert(
            "sellDebounce".into(),
            match &self.sell_debounce {
                Some(p) => p.to_fixture_json(),
                None => serde_json::Value::Null,
            },
        );
        map.insert(
            "sellDebounceByType".into(),
            match &self.sell_debounce_by_type {
                Some(bt) => bt.to_fixture_json(),
                None => serde_json::Value::Null,
            },
        );
        map.insert(
            "lockTokenAfterSell".into(),
            serde_json::Value::Bool(self.lock_token_after_sell),
        );
        map.insert(
            "cumulativeLossLockPct".into(),
            self.cumulative_loss_lock_pct.to_fixture_json(),
        );
        map.insert("cards".into(), self.cards.to_fixture_json());
        map.insert(
            "cooldownSec".into(),
            match self.cooldown_sec {
                Some(n) => number_to_fixture_json(n),
                None => serde_json::Value::Null,
            },
        );
        map.insert(
            "stalledScanAfterSec".into(),
            match self.stalled_scan_after_sec {
                Some(n) => number_to_fixture_json(n),
                None => serde_json::Value::Null,
            },
        );
        map.insert(
            "sellKind".into(),
            serde_json::Value::String(self.sell_kind.as_str().to_string()),
        );
        map.insert(
            "passGate".into(),
            match &self.pass_gate {
                Some(s) => serde_json::Value::String(s.clone()),
                None => serde_json::Value::Null,
            },
        );
        serde_json::Value::Object(map)
    }
}

impl Serialize for Strategy {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_fixture_json().serialize(serializer)
    }
}

/// `getStatusSummary()` output key order: totalStrategies, enabledStrategies, strategies.
pub fn status_summary_to_json(strategies: &[Strategy]) -> JsVal {
    let total = strategies.len();
    let enabled = strategies.iter().filter(|s| s.is_enabled()).count();
    let items: Vec<JsVal> = strategies
        .iter()
        .map(|s| {
            JsVal::object_from(vec![
                ("id".into(), s.id.clone()),
                ("name".into(), s.name.clone()),
                ("action".into(), s.action.clone()),
                ("maxExecutions".into(), s.max_executions.clone()),
                ("priority".into(), s.priority.clone()),
                ("enabled".into(), s.enabled.clone()),
            ])
        })
        .collect();
    JsVal::object_from(vec![
        ("totalStrategies".into(), JsVal::Number(total as f64)),
        ("enabledStrategies".into(), JsVal::Number(enabled as f64)),
        ("strategies".into(), JsVal::array(items)),
    ])
}

/// `getStrategyStatus()` output (5 keys) or `None` (= JS null).
pub fn strategy_status_to_json(s: &Strategy) -> JsVal {
    JsVal::object_from(vec![
        ("id".into(), s.id.clone()),
        ("name".into(), s.name.clone()),
        ("action".into(), s.action.clone()),
        ("priority".into(), s.priority.clone()),
        ("enabled".into(), s.enabled.clone()),
    ])
}

/// Serialize a loaded strategy list for fixture comparison.
pub fn strategies_to_fixture_json(strategies: &[Strategy]) -> serde_json::Value {
    serde_json::Value::Array(strategies.iter().map(|s| s.to_fixture_json()).collect())
}

/// Marker for the emitted key count (test / audit helper).
pub const STRATEGY_KEY_COUNT: usize = 28;

/// `Strategy` keys in exact JS object literal order.
pub const STRATEGY_KEYS: &[&str] = &[
    "id",
    "name",
    "description",
    "action",
    "priority",
    "condition",
    "conditionText",
    "enabled",
    "maxExecutions",
    "buyPhase",
    "preBuyCheckCondition",
    "repeatBuyCheckCondition",
    "gmgnCheckCondition",
    "cheatCheckCondition",
    "signalGate",
    "narrativeCallCondition",
    "narrativePrefetchCondition",
    "narrativeTriggerCondition",
    "bypassDebounce",
    "sellDebounce",
    "sellDebounceByType",
    "lockTokenAfterSell",
    "cumulativeLossLockPct",
    "cards",
    "cooldownSec",
    "stalledScanAfterSec",
    "sellKind",
    "passGate",
];

// Unused import guard for SerializeMap to keep helper style consistent.
#[allow(dead_code)]
fn _serialize_map_guard() {}
