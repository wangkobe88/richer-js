#![allow(dead_code, unused_imports)]

use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_engine::r#abstract::live::adapters::{ManualTradeStore, StoreError};


use indexmap::{IndexMap, IndexSet};
use richer_core::buy_signal_throttle::BuySignalThrottle;
use richer_core::fa_shared_constants::BurstCooldownConfig;
use richer_core::fa_pure_monitors::BurstCooldownView;
use richer_core::timer::{FakeScheduler, FiredTimer, TimerHandle, TimerKind, TimerScheduler};
use richer_fa::market::MarketSnapshot;
use richer_fa::prefilter::AgeRange;
use richer_fa::types::{
    BuyState, EntryPremise, FactorMap, FactorsUpdatedEvent, FirstBlockExit, PostFillBuyStats,
    PostFillRtWaveStats, PostFillWashStats, SlamHit, TokenInfo,
};
use richer_strategy::strategy::value::JsVal;
use serde_json::{json, Map, Value};

use richer_engine::r#abstract::gate_orchestrator::GateServices;
use richer_engine::r#abstract::hard_exit::HardExitView;
pub use richer_engine::r#abstract::scans::{GraduationInfo, NewTokenInfo};
use richer_engine::r#abstract::lifecycle::{
    AbstractEngine, EngineFa, EngineMode, EnginePorts, EngineStatus, ExperimentInit,
    ExternalWatchInfo, FaTokenSnapshot, PointTypeRuntime, StatsProvider,
};
use richer_engine::r#abstract::premise::PremiseState;
use richer_engine::r#abstract::signals::{CardTrade, EngineSignal, TradeOutcome};
use richer_engine::traits::*;

// ───────────────────────────── shared clock / scheduler / ids / logger ─────────────────────────────

#[derive(Clone)]
pub struct SharedClock(pub Rc<Cell<f64>>);

impl SharedClock {
    pub fn new(ms: f64) -> Self {
        Self(Rc::new(Cell::new(ms)))
    }
    pub fn set(&self, ms: f64) {
        self.0.set(ms);
    }
    pub fn advance(&self, delta: f64) {
        self.0.set(self.0.get() + delta);
    }
    pub fn now(&self) -> f64 {
        self.0.get()
    }
}

impl Clock for SharedClock {
    fn now_ms(&self) -> f64 {
        self.0.get()
    }
}

#[derive(Clone)]
pub struct FakeSleeper {
    pub sleeps: Rc<RefCell<Vec<f64>>>,
    pub clock: Option<SharedClock>,
}

impl FakeSleeper {
    pub fn new(clock: Option<SharedClock>) -> Self {
        Self {
            sleeps: Rc::new(RefCell::new(Vec::new())),
            clock,
        }
    }
    pub fn sleeps(&self) -> Vec<f64> {
        self.sleeps.borrow().clone()
    }
    pub fn total_ms(&self) -> f64 {
        self.sleeps.borrow().iter().sum()
    }
}

impl Sleeper for FakeSleeper {
    fn sleep_ms(&mut self, ms: f64) {
        self.sleeps.borrow_mut().push(ms);
        if let Some(c) = &self.clock {
            c.advance(ms);
        }
    }
}

#[derive(Clone)]
pub struct SharedScheduler(pub Rc<RefCell<FakeScheduler>>);

impl SharedScheduler {
    pub fn new(start_ms: f64) -> Self {
        Self(Rc::new(RefCell::new(FakeScheduler::at(start_ms))))
    }
    pub fn advance_clock(&self, to_ms: f64) {
        self.0.borrow_mut().advance_clock(to_ms);
    }
    pub fn fire_next(&self) -> Option<FiredTimer> {
        self.0.borrow_mut().fire_next_due()
    }
    pub fn pending_count(&self) -> usize {
        self.0.borrow().pending().len()
    }
    pub fn cleared(&self) -> Vec<TimerHandle> {
        self.0.borrow().clear_calls().to_vec()
    }
}

impl TimerScheduler for SharedScheduler {
    fn set_timeout(&mut self, delay_ms: f64, token: String, kind: TimerKind) -> TimerHandle {
        self.0.borrow_mut().set_timeout(delay_ms, token, kind)
    }
    fn clear_timeout(&mut self, handle: TimerHandle) {
        self.0.borrow_mut().clear_timeout(handle);
    }
}

pub struct SharedTimer(pub SharedScheduler);

impl TimerScheduler for SharedTimer {
    fn set_timeout(&mut self, delay_ms: f64, token: String, kind: TimerKind) -> TimerHandle {
        self.0 .0.borrow_mut().set_timeout(delay_ms, token, kind)
    }
    fn clear_timeout(&mut self, handle: TimerHandle) {
        self.0 .0.borrow_mut().clear_timeout(handle);
    }
}

pub struct SeqIds {
    next: Rc<Cell<u64>>,
}

impl SeqIds {
    pub fn new() -> Self {
        Self {
            next: Rc::new(Cell::new(0)),
        }
    }
}

impl IdGenerator for SeqIds {
    fn uuid_v4(&self) -> String {
        let n = self.next.get() + 1;
        self.next.set(n);
        format!("sig-{n}")
    }
    fn portfolio_id(&self, next_n: u64, now_ms: f64) -> String {
        format!("portfolio_{next_n}_{}", now_ms as i64)
    }
    fn trade_id(&self, now_ms: f64) -> String {
        let n = self.next.get() + 1;
        self.next.set(n);
        format!("trade_{}_{}", now_ms as i64, n)
    }
    fn engine_id(&self, class: &str, _now_ms: f64) -> String {
        format!("{class}_id")
    }
}

#[derive(Clone)]
pub struct SharedLogger(pub Rc<RecordingLogger>);

impl SharedLogger {
    pub fn new() -> Self {
        Self(Rc::new(RecordingLogger::new()))
    }
    pub fn contains(&self, needle: &str) -> bool {
        self.0.contains_message(needle)
    }
    pub fn messages(&self) -> Vec<String> {
        self.0.messages()
    }
}

impl Logger for SharedLogger {
    fn log(&self, level: LogLevel, tag: &str, msg: &str) {
        self.0.log(level, tag, msg);
    }
}

// ───────────────────────────── fake FA ─────────────────────────────

#[derive(Default)]
pub struct FaState {
    pub factor_maps: HashMap<String, FactorMap>,
    pub snapshots: HashMap<String, FaTokenSnapshot>,
    pub premises: HashMap<String, EntryPremise>,
    pub fb_exits: HashMap<String, FirstBlockExit>,
    pub post_fill_buy: HashMap<String, PostFillBuyStats>,
    pub post_fill_wash: HashMap<String, PostFillWashStats>,
    pub post_fill_rt: HashMap<String, PostFillRtWaveStats>,
    pub slam_hits: HashMap<String, SlamHit>,
    pub buy_fire: Vec<(String, f64)>,
    pub cleared_fire: Vec<String>,
    pub buy_states: HashMap<String, BuyState>,
    pub cleared_buy_state: Vec<(String, String)>,
    pub bought_point_type: HashMap<String, Option<String>>,
    pub entry_activity: HashMap<String, f64>,
    pub entry_weak: HashMap<String, bool>,
    pub rebought: Vec<String>,
    pub last_exit_kind: HashMap<String, (String, Option<f64>)>,
    pub last_exit_wz: HashMap<String, bool>,
    pub burst_arm: Vec<(String, f64, Vec<String>)>,
    pub burst_views: HashMap<String, BurstCooldownView>,
    pub cleared_burst: Vec<String>,
    pub graduations: Vec<(Option<String>, Option<f64>, Option<String>)>,
    pub registered: Vec<(String, TokenInfo)>,
    pub pre_filter: Option<Vec<AgeRange>>,
    pub factor_keys: Vec<String>,
    pub fresh_profiles: Option<Vec<(String, f64)>>,
    pub market_feed_enabled: bool,
    pub market_snapshot: Option<MarketSnapshot>,
    pub events: Vec<FactorsUpdatedEvent>,
    pub cleared_cheat: Vec<String>,
    pub cleared_pre_buy: Vec<String>,
    pub pre_buy_factors: Vec<(String, Value)>,
    pub token_tax_factors: Vec<(String, Value)>,
    pub reverted_anchors: Vec<String>,
}

#[derive(Clone)]
pub struct SharedFa(pub Rc<RefCell<FaState>>);

impl SharedFa {
    pub fn new() -> Self {
        Self(Rc::new(RefCell::new(FaState {
            factor_keys: vec![
                "tokenAgeSec".into(),
                "currentPrice".into(),
                "currentPriceBnb".into(),
                "profitPercent".into(),
                "tradeCount".into(),
                "chg5Pct".into(),
                "chg10Pct".into(),
                "chg30Pct".into(),
                "entryPremiseFailed".into(),
                "idleSecSinceLastSubstantialTick".into(),
                "currentVsLaunchPct".into(),
                "riseLegAmplPct".into(),
                "lastExitKind".into(),
                "secSinceLastExit".into(),
                "marketCap".into(),
                "boughtByPointType".into(),
                "entryWeakZhuangShape".into(),
            ],
            ..FaState::default()
        })))
    }
    pub fn map(&self, token: &str, f: FactorMap) {
        self.0.borrow_mut().factor_maps.insert(token.to_string(), f);
    }
    pub fn factors(&self, token: &str, pairs: &[(&'static str, FactorValueLike)]) {
        let mut m = FactorMap::new();
        for (k, v) in pairs {
            match v {
                FactorValueLike::Num(n) => m.insert_number(k, *n),
                FactorValueLike::Str(s) => m.insert_string(k, (*s).to_string()),
                FactorValueLike::Bool(b) => m.insert_bool(k, *b),
                FactorValueLike::Null => m.insert_null(k),
            }
        }
        self.0.borrow_mut().factor_maps.insert(token.to_string(), m);
    }
    pub fn snapshot(&self, token: &str, snap: FaTokenSnapshot) {
        self.0.borrow_mut().snapshots.insert(token.to_string(), snap);
    }
    pub fn premise(&self, token: &str, p: EntryPremise) {
        self.0.borrow_mut().premises.insert(token.to_string(), p);
    }
    pub fn borrow(&self) -> std::cell::Ref<'_, FaState> {
        self.0.borrow()
    }
    pub fn borrow_mut(&self) -> std::cell::RefMut<'_, FaState> {
        self.0.borrow_mut()
    }
}

pub enum FactorValueLike {
    Num(f64),
    Str(&'static str),
    Bool(bool),
    Null,
}

pub struct FakeFa(pub SharedFa);

impl PremiseState for FakeFa {
    fn get_entry_premise(&self, token: &str) -> Option<EntryPremise> {
        self.0 .0.borrow().premises.get(token).cloned()
    }
    fn set_entry_premise(&mut self, token: &str, arg: richer_fa::types::PremiseArg) -> bool {
        let mut st = self.0 .0.borrow_mut();
        match arg {
            richer_fa::types::PremiseArg::Clear => {
                st.premises.remove(token);
                true
            }
            richer_fa::types::PremiseArg::Set(input) => {
                let confirm_type_id = match input.confirm_type_id {
                    Some(s) if !s.is_empty() => s,
                    _ => return false,
                };
                let since_ms = match input.since_ms {
                    Some(v) if v.is_finite() => v,
                    _ => return false,
                };
                let timeout_ms = match input.timeout_ms {
                    Some(v) if v.is_finite() && v > 0.0 => v,
                    _ => return false,
                };
                if input.confirm_condition_invalid {
                    return false;
                }
                let confirm_condition = match input.confirm_condition {
                    Some(s) if !s.trim().is_empty() => Some(s),
                    Some(_) => return false,
                    None => None,
                };
                st.premises.insert(
                    token.to_string(),
                    EntryPremise {
                        confirm_type_id,
                        since_ms,
                        timeout_ms,
                        confirm_gate: !matches!(input.confirm_gate, Some(false)),
                        confirm_condition,
                        failed: false,
                        confirmed: false,
                        confirmed_at_ms: None,
                        checking: false,
                    },
                );
                true
            }
        }
    }
    fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        let mut st = self.0 .0.borrow_mut();
        match st.premises.get_mut(token) {
            Some(p) if !p.confirmed && !p.checking => {
                p.checking = true;
                true
            }
            _ => false,
        }
    }
    fn release_entry_premise_checking(&mut self, token: &str) {
        if let Some(p) = self.0 .0.borrow_mut().premises.get_mut(token) {
            p.checking = false;
        }
    }
    fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<f64>) -> bool {
        let mut st = self.0 .0.borrow_mut();
        match st.premises.get_mut(token) {
            Some(p) if !p.confirmed => {
                p.confirmed = true;
                p.confirmed_at_ms = at_ms.filter(|v| v.is_finite());
                true
            }
            _ => false,
        }
    }
    fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        let mut st = self.0 .0.borrow_mut();
        match st.premises.get_mut(token) {
            Some(p) if !p.confirmed && !p.failed => {
                p.failed = true;
                true
            }
            _ => false,
        }
    }
    fn revert_entry_anchors(&mut self, token: &str) -> bool {
        self.0 .0.borrow_mut().reverted_anchors.push(token.to_string());
        !token.is_empty()
    }
}

impl HardExitView for FakeFa {
    fn first_block_buyer_exit(&self, token: &str) -> Option<FirstBlockExit> {
        self.0 .0.borrow().fb_exits.get(token).cloned()
    }
    fn clear_first_block_buyer_exit(&mut self, token: &str) {
        self.0 .0.borrow_mut().fb_exits.remove(token);
    }
    fn entry_premise(&self, token: &str) -> Option<EntryPremise> {
        self.0 .0.borrow().premises.get(token).cloned()
    }
    fn post_fill_buy_stats(&self, token: &str) -> Option<PostFillBuyStats> {
        self.0 .0.borrow().post_fill_buy.get(token).cloned()
    }
    fn post_fill_wash_stats(&self, token: &str) -> Option<PostFillWashStats> {
        self.0 .0.borrow().post_fill_wash.get(token).cloned()
    }
    fn post_fill_rt_wave_stats(&self, token: &str, _now_ms: Option<f64>) -> Option<PostFillRtWaveStats> {
        self.0 .0.borrow().post_fill_rt.get(token).cloned()
    }
    fn slam_no_cover_exit(&self, token: &str, _now_ms: f64) -> Option<SlamHit> {
        self.0 .0.borrow().slam_hits.get(token).cloned()
    }
}

impl EngineFa for FakeFa {
    fn build_factor_map(&mut self, token: &str, _now_ms: f64) -> Option<FactorMap> {
        self.0 .0.borrow().factor_maps.get(token).cloned()
    }
    fn register_token(&mut self, token: &str, info: &TokenInfo, _now_ms: f64) {
        self.0
            .0
            .borrow_mut()
            .registered
            .push((token.to_string(), info.clone()));
    }
    fn token_snapshot(&self, token: &str) -> Option<FaTokenSnapshot> {
        self.0 .0.borrow().snapshots.get(token).cloned()
    }
    fn mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64) {
        self.0
            .0
            .borrow_mut()
            .buy_fire
            .push((token.to_string(), fire_price_bnb));
    }
    fn clear_buy_fire(&mut self, token: &str) {
        self.0 .0.borrow_mut().cleared_fire.push(token.to_string());
    }
    fn set_buy_state(&mut self, token: &str, buy_state: &BuyState, _now_ms: f64) {
        self.0
            .0
            .borrow_mut()
            .buy_states
            .insert(token.to_string(), buy_state.clone());
    }
    fn clear_buy_state(&mut self, token: &str, position_key: &str) {
        self.0
            .0
            .borrow_mut()
            .cleared_buy_state
            .push((token.to_string(), position_key.to_string()));
    }
    fn mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>) {
        self.0
            .0
            .borrow_mut()
            .bought_point_type
            .insert(token.to_string(), point_type.map(|s| s.to_string()));
    }
    fn mark_entry_activity(&mut self, token: &str, as_of_ms: f64) {
        self.0
            .0
            .borrow_mut()
            .entry_activity
            .insert(token.to_string(), as_of_ms);
    }
    fn mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool) {
        self.0
            .0
            .borrow_mut()
            .entry_weak
            .insert(token.to_string(), is_weak);
    }
    fn mark_rebought(&mut self, token: &str) {
        self.0 .0.borrow_mut().rebought.push(token.to_string());
    }
    fn mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<f64>) {
        self.0
            .0
            .borrow_mut()
            .last_exit_kind
            .insert(token.to_string(), (kind.to_string(), at_ms));
    }
    fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool) {
        self.0 .0.borrow_mut().last_exit_wz.insert(token.to_string(), hit);
    }
    fn arm_burst_cooldown(&mut self, token: &str, t0_ms: f64, own_wallets: &[String]) -> bool {
        self.0 .0.borrow_mut().burst_arm.push((
            token.to_string(),
            t0_ms,
            own_wallets.to_vec(),
        ));
        true
    }
    fn burst_cooldown_view(
        &self,
        token: &str,
        _cfg: Option<&BurstCooldownConfig>,
    ) -> Option<BurstCooldownView> {
        self.0 .0.borrow().burst_views.get(token).cloned()
    }
    fn clear_burst_cooldown(&mut self, token: &str) {
        self.0 .0.borrow_mut().cleared_burst.push(token.to_string());
    }
    fn note_graduation(
        &mut self,
        token: Option<&str>,
        funds_bnb: Option<f64>,
        quote_token: Option<&str>,
    ) {
        self.0 .0.borrow_mut().graduations.push((
            token.map(|s| s.to_string()),
            funds_bnb,
            quote_token.map(|s| s.to_string()),
        ));
    }
    fn prune_stale_tokens(&mut self, _max_age_ms: f64, _held: &IndexSet<String>, _now_ms: f64) -> i64 {
        0
    }
    fn stats(&self) -> Option<Value> {
        Some(json!({"tokens": self.0 .0.borrow().registered.len()}))
    }
    fn set_burst_crew_ring_enabled(&mut self, _on: bool) {}
    fn compute_market_snapshot(&self, _now_ms: f64) -> Option<MarketSnapshot> {
        self.0 .0.borrow().market_snapshot.clone()
    }
    fn set_factor_pre_buy_factors(&mut self, token: &str, projection: &Value) -> bool {
        self.0
            .0
            .borrow_mut()
            .pre_buy_factors
            .push((token.to_string(), projection.clone()));
        true
    }
    fn set_token_tax_factors(&mut self, token: &str, snapshot: &Value) -> bool {
        self.0
            .0
            .borrow_mut()
            .token_tax_factors
            .push((token.to_string(), snapshot.clone()));
        true
    }
    fn get_token_tax_factors(&self, token: &str) -> Option<Value> {
        self.0
            .0
            .borrow()
            .token_tax_factors
            .iter()
            .rev()
            .find(|(t, _)| t == token)
            .map(|(_, v)| v.clone())
    }
    fn get_factor_keys(&mut self, _now_ms: f64) -> Vec<String> {
        self.0 .0.borrow().factor_keys.clone()
    }
    fn set_pre_filter(&mut self, ranges: Option<Vec<AgeRange>>) {
        self.0 .0.borrow_mut().pre_filter = ranges;
    }
    fn set_fresh_wallet_profiles(&mut self, winrates: Option<Vec<(String, f64)>>) {
        self.0 .0.borrow_mut().fresh_profiles = winrates;
    }
    fn set_market_feed_enabled(&mut self, on: bool) {
        self.0 .0.borrow_mut().market_feed_enabled = on;
    }
    fn clear_cheat_factors(&mut self, token: &str) -> bool {
        self.0 .0.borrow_mut().cleared_cheat.push(token.to_string());
        true
    }
    fn clear_factor_pre_buy_factors(&mut self, token: &str) -> bool {
        self.0
            .0
            .borrow_mut()
            .cleared_pre_buy
            .push(token.to_string());
        true
    }
    fn drain_events(&mut self) -> Vec<FactorsUpdatedEvent> {
        let mut st = self.0 .0.borrow_mut();
        let out: Vec<_> = st.events.clone();
        st.events.clear();
        out
    }
}

// ───────────────────────────── fake repos ─────────────────────────────

#[derive(Default)]
pub struct SigRepoState {
    pub rows: IndexMap<String, Value>,
    pub fail_insert_remaining: usize,
    pub fail_select_metadata: bool,
    pub fail_update_metadata: bool,
    pub fail_update_status: bool,
    pub insert_calls: Vec<Value>,
    pub metadata_updates: Vec<(String, Value)>,
    pub status_updates: Vec<(String, Value)>,
    pub select_metadata_calls: Vec<String>,
}

#[derive(Clone)]
pub struct FakeSignalRepo(pub Rc<RefCell<SigRepoState>>);

impl FakeSignalRepo {
    pub fn new() -> Self {
        Self(Rc::new(RefCell::new(SigRepoState::default())))
    }
}

impl SignalRepo for FakeSignalRepo {
    fn insert_signal(&self, row: &Value) -> RepoResult<Value> {
        let mut st = self.0.borrow_mut();
        st.insert_calls.push(row.clone());
        if st.fail_insert_remaining > 0 {
            st.fail_insert_remaining -= 1;
            return Err(RepoError::Db("insert boom".to_string()));
        }
        let id = row.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        st.rows.insert(id, row.clone());
        Ok(row.clone())
    }
    fn select_metadata(&self, signal_id: &str) -> RepoResult<Value> {
        let mut st = self.0.borrow_mut();
        st.select_metadata_calls.push(signal_id.to_string());
        if st.fail_select_metadata {
            return Err(RepoError::Db("select boom".to_string()));
        }
        match st.rows.get(signal_id) {
            Some(r) => Ok(r.get("metadata").cloned().unwrap_or(Value::Null)),
            None => Err(RepoError::NotFound),
        }
    }
    fn update_metadata(&self, signal_id: &str, metadata: &Value) -> RepoResult<()> {
        let mut st = self.0.borrow_mut();
        st.metadata_updates
            .push((signal_id.to_string(), metadata.clone()));
        if st.fail_update_metadata {
            return Err(RepoError::Db("update metadata boom".to_string()));
        }
        if let Some(row) = st.rows.get_mut(signal_id) {
            if let Some(obj) = row.as_object_mut() {
                obj.insert("metadata".to_string(), metadata.clone());
            }
        }
        Ok(())
    }
    fn update_status(&self, signal_id: &str, patch: &Value) -> RepoResult<()> {
        let mut st = self.0.borrow_mut();
        st.status_updates
            .push((signal_id.to_string(), patch.clone()));
        if st.fail_update_status {
            return Err(RepoError::Db("update status boom".to_string()));
        }
        if let Some(row) = st.rows.get_mut(signal_id) {
            if let Some(obj) = row.as_object_mut() {
                if let Some(pobj) = patch.as_object() {
                    for (k, v) in pobj {
                        obj.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        Ok(())
    }
    fn select_full(&self, signal_id: &str) -> RepoResult<Option<DbRow>> {
        Ok(self.0.borrow().rows.get(signal_id).cloned())
    }
}

#[derive(Default)]
pub struct TradeRepoState {
    pub rows: Vec<Value>,
    pub inserted: Vec<Value>,
    pub fail_insert: Option<String>,
    /// When set, insert_trade enforces `trades.signal_id → strategy_signals`
    /// FK semantics (non-null signal_id must exist in the shared signal repo).
    pub fk_signal_rows: Option<Rc<RefCell<SigRepoState>>>,
}

#[derive(Clone)]
pub struct FakeTradeRepo(pub Rc<RefCell<TradeRepoState>>);

impl FakeTradeRepo {
    pub fn new(rows: Vec<Value>) -> Self {
        Self(Rc::new(RefCell::new(TradeRepoState {
            rows,
            ..TradeRepoState::default()
        })))
    }
}

impl TradeRepo for FakeTradeRepo {
    fn get_trades(&self, _experiment_id: &str, _limit: usize) -> RepoResult<Vec<DbRow>> {
        Ok(self.0.borrow().rows.clone())
    }
    fn insert_trade(&self, row: &Value) -> RepoResult<String> {
        let mut st = self.0.borrow_mut();
        if let Some(e) = &st.fail_insert {
            return Err(RepoError::Db(e.clone()));
        }
        if let Some(sig) = st.fk_signal_rows.clone() {
            let sid = row.get("signal_id").and_then(|v| v.as_str()).unwrap_or("");
            if !sid.is_empty() && !sig.borrow().rows.contains_key(sid) {
                return Err(RepoError::Db(
                    "insert or update on table \"trades\" violates foreign key constraint \"trades_signal_id_fkey\"".to_string(),
                ));
            }
        }
        let id = row
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("trade-x")
            .to_string();
        st.inserted.push(row.clone());
        st.rows.push(row.clone());
        Ok(id)
    }
}

#[derive(Default)]
pub struct TokenRepoState {
    pub meta: Vec<Value>,
    pub status_writes: Vec<(String, String)>,
    pub saved: Vec<Value>,
    pub fail_status: bool,
    pub tax_by_token: HashMap<String, Value>,
}

#[derive(Clone)]
pub struct FakeTokenRepo(pub Rc<RefCell<TokenRepoState>>);

impl FakeTokenRepo {
    pub fn new() -> Self {
        Self(Rc::new(RefCell::new(TokenRepoState::default())))
    }
}

impl TokenRepo for FakeTokenRepo {
    fn save_token(&self, _experiment_id: &str, insert_data: &Value) -> RepoResult<bool> {
        self.0.borrow_mut().saved.push(insert_data.clone());
        Ok(true)
    }
    fn update_token_status(
        &self,
        _experiment_id: &str,
        token_address: &str,
        status: &str,
    ) -> RepoResult<()> {
        let mut st = self.0.borrow_mut();
        st.status_writes
            .push((token_address.to_string(), status.to_string()));
        if st.fail_status {
            return Err(RepoError::Db("token status boom".to_string()));
        }
        Ok(())
    }
    fn get_tokens_meta_for_restore(
        &self,
        _experiment_id: &str,
        _token_addresses: &[String],
    ) -> RepoResult<Vec<DbRow>> {
        Ok(self.0.borrow().meta.clone())
    }
    fn load_token_tax(&self, token_address: &str) -> RepoResult<Option<DbRow>> {
        Ok(self
            .0
            .borrow()
            .tax_by_token
            .get(&token_address.to_lowercase())
            .cloned())
    }
    fn load_token_tax_batch(&self, token_addresses: &[String]) -> RepoResult<Vec<DbRow>> {
        let st = self.0.borrow();
        Ok(token_addresses
            .iter()
            .filter_map(|a| st.tax_by_token.get(&a.to_lowercase()).cloned())
            .collect())
    }
}

#[derive(Default)]
pub struct ExpRepoState {
    pub row: Option<Value>,
    pub status_updates: Vec<(String, Value)>,
    pub stats_updates: Vec<Value>,
    pub fail_load: Option<String>,
}

#[derive(Clone)]
pub struct FakeExperimentRepo(pub Rc<RefCell<ExpRepoState>>);

impl FakeExperimentRepo {
    pub fn new() -> Self {
        Self(Rc::new(RefCell::new(ExpRepoState::default())))
    }
}

impl ExperimentRepo for FakeExperimentRepo {
    fn load(&self, _experiment_id: &str) -> RepoResult<DbRow> {
        let st = self.0.borrow();
        if let Some(e) = &st.fail_load {
            return Err(RepoError::Db(e.clone()));
        }
        st.row.clone().ok_or(RepoError::NotFound)
    }
    fn update_config(
        &self,
        _experiment_id: &str,
        _config: &Value,
        _updated_at: &str,
    ) -> RepoResult<()> {
        Ok(())
    }
    fn update_status(&self, experiment_id: &str, patch: &Value) -> RepoResult<()> {
        self.0
            .borrow_mut()
            .status_updates
            .push((experiment_id.to_string(), patch.clone()));
        Ok(())
    }
    fn update_stats(&self, _experiment_id: &str, stats: &Value) -> RepoResult<()> {
        self.0.borrow_mut().stats_updates.push(stats.clone());
        Ok(())
    }
}

#[derive(Clone)]
pub struct FakePackRepo(pub Rc<RefCell<Option<Value>>>);

impl StrategyPackRepo for FakePackRepo {
    fn find_by_id(&self, _id: &str) -> RepoResult<Option<DbRow>> {
        Ok(self.0.borrow().clone())
    }
}

#[derive(Clone)]
pub struct FakeSnapshotRepo(pub Rc<RefCell<Vec<Value>>>);
impl SnapshotRepo for FakeSnapshotRepo {
    fn insert_portfolio_snapshot(&self, row: &Value) -> RepoResult<()> {
        self.0.borrow_mut().push(row.clone());
        Ok(())
    }
}

#[derive(Clone)]
pub struct FakeMarketRegimeRepo(pub Rc<RefCell<Vec<Value>>>);
impl MarketRegimeRepo for FakeMarketRegimeRepo {
    fn upsert_market_regime(&self, row: &Value) -> RepoResult<()> {
        self.0.borrow_mut().push(row.clone());
        Ok(())
    }
}

#[derive(Clone)]
pub struct FakeObservationRepo(pub Rc<RefCell<Vec<Value>>>);
impl ObservationRepo for FakeObservationRepo {
    fn list_observe_signals(
        &self,
        _experiment_id: &str,
        _offset: usize,
        _limit: usize,
    ) -> RepoResult<Vec<DbRow>> {
        Ok(self.0.borrow().clone())
    }
}

#[derive(Clone)]
pub struct FakeWssEventRepo(pub Rc<RefCell<HashMap<String, Vec<Value>>>>);
impl WssEventRepo for FakeWssEventRepo {
    fn find_events(
        &self,
        token_address: &str,
        kinds: &[&str],
        _limit: usize,
    ) -> RepoResult<Vec<DbRow>> {
        let st = self.0.borrow();
        Ok(st
            .get(token_address)
            .map(|rows| {
                rows.iter()
                    .filter(|r| {
                        r.get("kind")
                            .and_then(|k| k.as_str())
                            .map(|k| kinds.contains(&k))
                            .unwrap_or(false)
                    })
                    .cloned()
                    .collect()
            })
            .unwrap_or_default())
    }
}

#[derive(Clone)]
pub struct FakeEventSink(pub Rc<RefCell<Vec<(Value, Value)>>>);
impl EventSink for FakeEventSink {
    fn create_event(&self, signal: &Value, experiment_info: &Value) -> Result<(), String> {
        self.0
            .borrow_mut()
            .push((signal.clone(), experiment_info.clone()));
        Ok(())
    }
}

#[derive(Clone)]
pub struct FakeAlertSink(pub Rc<RefCell<Vec<(String, String)>>>);
impl AlertSink for FakeAlertSink {
    fn send_message(&self, title: &str, message: &str) -> bool {
        self.0
            .borrow_mut()
            .push((title.to_string(), message.to_string()));
        true
    }
}

// ───────────────────────────── collector / resolver / writer / external / gate fakes ─────────────────────────────

#[derive(Clone)]
pub struct StopLog(pub Rc<RefCell<Vec<String>>>);

pub struct FakeCollector {
    pub label: String,
    pub stops: StopLog,
    pub bnb_usd: f64,
    pub last_msg: Rc<Cell<Option<f64>>>,
    pub start_time: Rc<Cell<Option<f64>>>,
    pub pulled: Rc<RefCell<HashMap<String, PulledTicks>>>,
    pub reconnect_calls: Rc<Cell<u32>>,
    pub fail_stop: bool,
    pub start_calls: Rc<Cell<u32>>,
}

impl Collector for FakeCollector {
    fn start(&mut self) -> Result<(), String> {
        self.start_calls.set(self.start_calls.get() + 1);
        self.stops
            .0
            .borrow_mut()
            .push(format!("start:{}", self.label));
        Ok(())
    }
    fn stop(&mut self) -> Result<(), String> {
        self.stops
            .0
            .borrow_mut()
            .push(format!("stop:collector:{}", self.label));
        if self.fail_stop {
            Err("collector stop boom".to_string())
        } else {
            Ok(())
        }
    }
    fn pull_token_ticks(&self, token_address: &str) -> Option<PulledTicks> {
        self.pulled.borrow().get(token_address).cloned()
    }
    fn get_bnb_usd(&self) -> f64 {
        self.bnb_usd
    }
    fn get_last_message_at(&self) -> Option<f64> {
        self.last_msg.get()
    }
    fn get_start_time(&self) -> Option<f64> {
        self.start_time.get()
    }
    fn get_stats(&self) -> Option<Value> {
        Some(json!({
            "startTime": self.start_time.get(),
            "lastMessageAt": self.last_msg.get()
        }))
    }
    fn force_reconnect(&mut self) -> Result<(), String> {
        self.reconnect_calls.set(self.reconnect_calls.get() + 1);
        Ok(())
    }
    fn platform_label(&self) -> &str {
        &self.label
    }
}

pub struct FakeEventWriter {
    pub log: StopLog,
    pub events: Rc<RefCell<Vec<(String, String, Value)>>>,
}
impl EventWriterHandle for FakeEventWriter {
    fn stats(&self) -> Option<Value> {
        Some(json!({"enqueued": self.events.borrow().len()}))
    }
    fn enqueue(&self, kind: &str, platform: &str, payload: &Value) {
        self.events
            .borrow_mut()
            .push((kind.to_string(), platform.to_string(), payload.clone()));
    }
    fn stop(&mut self) -> Result<(), String> {
        self.log.0.borrow_mut().push("stop:eventWriter".to_string());
        Ok(())
    }
}

pub struct FakeSenderResolver {
    pub log: StopLog,
}
impl SenderResolverHandle for FakeSenderResolver {
    fn stats(&self) -> Option<Value> {
        Some(json!({"pending": 0}))
    }
    fn wait_token_idle(&self, _token_address: &str, _deadline_ms: f64) -> bool {
        true
    }
    fn stop(&mut self) -> Result<(), String> {
        self.log
            .0
            .borrow_mut()
            .push("stop:senderResolver".to_string());
        Ok(())
    }
}

#[derive(Default)]
pub struct ExternalWatcherState {
    pub started: bool,
    pub start_calls: u32,
    pub fail_start: bool,
    pub watching: IndexSet<String>,
    pub watch_calls: Vec<(String, Option<String>, Option<String>, Option<String>)>,
    pub unwatch_calls: Vec<String>,
    pub fail_watch: bool,
    pub watch_error_code: Option<String>,
    pub watch_info: Option<WatchInfo>,
}

#[derive(Clone)]
pub struct FakeExternalWatcher(pub Rc<RefCell<ExternalWatcherState>>);

impl FakeExternalWatcher {
    pub fn new() -> Self {
        Self(Rc::new(RefCell::new(ExternalWatcherState::default())))
    }
}

/// Default fresh-wallet loader for tests (empty snapshot).
pub struct FakeFreshWalletLoader {
    pub result: Result<std::collections::BTreeMap<String, f64>, String>,
}

impl FreshWalletProfilesLoader for FakeFreshWalletLoader {
    fn load_fresh_wallet_winrates(
        &self,
    ) -> Result<std::collections::BTreeMap<String, f64>, String> {
        self.result.clone()
    }
}

impl ExternalMarketWatcher for FakeExternalWatcher {
    fn start(&mut self) -> Result<(), String> {
        let mut st = self.0.borrow_mut();
        st.start_calls += 1;
        if st.fail_start {
            return Err("start boom".to_string());
        }
        st.started = true;
        Ok(())
    }
    fn stop(&mut self) -> Result<(), String> {
        self.0.borrow_mut().started = false;
        Ok(())
    }
    fn is_watching(&self, token_address: &str) -> bool {
        self.0.borrow().watching.contains(token_address)
    }
    fn watch(
        &mut self,
        token: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> Result<WatchInfo, String> {
        let mut st = self.0.borrow_mut();
        st.watch_calls.push((
            token.to_string(),
            quote_token.map(|s| s.to_string()),
            dex_pool.map(|s| s.to_string()),
            platform.map(|s| s.to_string()),
        ));
        if st.fail_watch {
            return Err("watch boom".to_string());
        }
        st.watching.insert(token.to_string());
        Ok(st.watch_info.clone().unwrap_or(WatchInfo {
            pair: Some("0xpair".into()),
            quote: quote_token.map(|s| s.to_string()),
            platform: platform.map(|s| s.to_string()),
        }))
    }
    fn watch_with_error(
        &mut self,
        token: &str,
        quote_token: Option<&str>,
        dex_pool: Option<&str>,
        platform: Option<&str>,
    ) -> Result<WatchInfo, richer_engine::traits::WatchError> {
        let fail = self.0.borrow().fail_watch;
        if fail {
            let mut st = self.0.borrow_mut();
            st.watch_calls.push((
                token.to_string(),
                quote_token.map(|s| s.to_string()),
                dex_pool.map(|s| s.to_string()),
                platform.map(|s| s.to_string()),
            ));
            let code = st.watch_error_code.clone();
            return Err(richer_engine::traits::WatchError {
                code,
                message: "watch boom".to_string(),
            });
        }
        self.watch(token, quote_token, dex_pool, platform)
            .map_err(richer_engine::traits::WatchError::message)
    }
    fn unwatch(&mut self, token_address: &str) {
        let mut st = self.0.borrow_mut();
        st.watching.shift_remove(token_address);
        st.unwatch_calls.push(token_address.to_string());
    }
}

#[derive(Default)]
pub struct GateScript {
    pub calls: Vec<String>,
    pub prepare_ok: bool,
    pub fp_responses: VecDeque<JsVal>,
    pub af_response: Option<JsVal>,
    pub cheat_response: Option<JsVal>,
    pub tpa_response: Option<JsVal>,
    pub bp_response: Option<JsVal>,
    pub has_tpa: bool,
}

#[derive(Clone)]
pub struct FakeGateServices(pub Rc<RefCell<GateScript>>);

impl FakeGateServices {
    pub fn new() -> Self {
        let mut s = GateScript::default();
        s.prepare_ok = true;
        s.has_tpa = true;
        Self(Rc::new(RefCell::new(s)))
    }
    pub fn all_pass() -> Self {
        let mut s = GateScript::default();
        s.prepare_ok = true;
        s.has_tpa = true;
        s.fp_responses = VecDeque::from(vec![jsv(json!({
            "status": "assessed", "pass": true, "version": "FP183",
            "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
        }))]);
        s.af_response = Some(jsv(json!({"status":"assessed","act":"mid","sbw":"none"})));
        s.cheat_response = Some(jsv(json!({"status":"analyzed","grade":"healthy"})));
        s.tpa_response = Some(jsv(json!({"status":"assessed","pass":true})));
        s.bp_response = Some(jsv(json!({"status":"assessed","assessment":{"bucket":"neutral"}})));
        Self(Rc::new(RefCell::new(s)))
    }
    pub fn set_fp_responses(&self, list: Vec<Value>) {
        self.0.borrow_mut().fp_responses =
            list.into_iter().map(|v| jsv(v)).collect();
    }
}

impl GateServices for FakeGateServices {
    fn prepare_gate_layer(&mut self, _token: &str, _meta: &JsVal, _ctx: &JsVal, _opts: &JsVal) -> JsVal {
        let mut st = self.0.borrow_mut();
        st.calls.push("prepare".into());
        jsv(json!({"ok": st.prepare_ok, "pull": {"anchorTickCount": 12, "capped": false, "partial": false}}))
    }
    fn evaluate_factor_pre_buy(
        &mut self,
        _token: &str,
        _meta: &JsVal,
        _ctx: &JsVal,
        _opts: &JsVal,
    ) -> Result<JsVal, String> {
        let mut st = self.0.borrow_mut();
        st.calls.push("fp".into());
        if let Some(r) = st.fp_responses.pop_front() {
            Ok(r)
        } else {
            Ok(jsv(json!({
                "status": "assessed", "pass": true, "version": "FP183",
                "pvp": null, "arms": [], "trace": null, "gates": [], "observe": null
            })))
        }
    }
    fn evaluate_act_front(&mut self, _token: &str, _meta: &JsVal, _ctx: &JsVal, _opts: &JsVal) -> JsVal {
        let mut st = self.0.borrow_mut();
        st.calls.push("af".into());
        st.af_response
            .clone()
            .unwrap_or_else(|| jsv(json!({"status":"assessed","act":"mid","sbw":"none"})))
    }
    fn gate_buy_point(
        &mut self,
        _token: &str,
        _arg1: &JsVal,
        _arg2: &JsVal,
        _arg3: &JsVal,
    ) -> Result<JsVal, String> {
        let mut st = self.0.borrow_mut();
        st.calls.push("cheat".into());
        Ok(st
            .cheat_response
            .clone()
            .unwrap_or_else(|| jsv(json!({"status":"analyzed","grade":"healthy"}))))
    }
    fn tpa_evaluate(&mut self, _input: &JsVal) -> Result<JsVal, String> {
        let mut st = self.0.borrow_mut();
        st.calls.push("tpa".into());
        Ok(st
            .tpa_response
            .clone()
            .unwrap_or_else(|| jsv(json!({"status":"assessed","pass":true}))))
    }
    fn evaluate_factor_bp(
        &mut self,
        _prep: &JsVal,
        _ctx: &JsVal,
        _opts: &JsVal,
    ) -> Result<JsVal, String> {
        let mut st = self.0.borrow_mut();
        st.calls.push("bp".into());
        Ok(st
            .bp_response
            .clone()
            .unwrap_or_else(|| jsv(json!({"status":"assessed","assessment":{"bucket":"neutral"}}))))
    }
    fn has_tpa_service(&self) -> bool {
        self.0.borrow().has_tpa
    }
}

#[derive(Default)]
pub struct StatsProviderState {
    pub calls: Vec<String>,
    pub fail: Option<String>,
}

#[derive(Clone)]
pub struct FakeStatsProvider(pub Rc<RefCell<StatsProviderState>>);
impl StatsProvider for FakeStatsProvider {
    fn calculate_stats(&self, experiment_id: &str) -> Result<Value, String> {
        let mut st = self.0.borrow_mut();
        st.calls.push(experiment_id.to_string());
        if let Some(e) = &st.fail {
            return Err(e.clone());
        }
        Ok(json!({"totalTrades": 1}))
    }
}

// ───────────────────────────── live execution / manual fakes ─────────────────────────────

pub const FAKE_WALLET_ADDRESS: &str = "0x1111111111111111111111111111111111111111";
pub const FAKE_PRIVATE_KEY: &str = "0x2222222222222222222222222222222222222222222222222222222222222222";

#[derive(Clone, Debug, PartialEq)]
pub enum LiveCall {
    SetWallet { kind: String, private_key: String },
    ShareSigner { kind: String, source: String },
    GetNativeBalance { kind: String },
    Buy { kind: String, token: String, amount_wei: String, options: BuyTokenOptions },
    Sell { kind: String, token: String, amount_wei: String, options: SellTokenOptions },
}

#[derive(Default)]
pub struct LiveTraderDomain {
    pub set_wallet_calls: Vec<String>,
    pub share_from: Vec<String>,
    pub share_calls: u32,
    pub native_balances: VecDeque<Result<String, String>>,
    pub buy_results: VecDeque<Result<BuyTokenResult, String>>,
    pub sell_results: VecDeque<Result<SellTokenResult, String>>,
    pub buy_calls: Vec<(String, String, BuyTokenOptions)>,
    pub sell_calls: Vec<(String, String, SellTokenOptions)>,
    pub get_native_balance_calls: u32,
    pub rpc_url: Option<String>,
    pub wallet_pk: Option<String>,
    pub wallet_addr: Option<String>,
    pub fail_set_wallet: Option<String>,
    pub fail_share: Option<String>,
    pub prefetch_calls: u32,
    pub tx_wait_timeout_ms: Option<f64>,
}

pub struct LiveTraderHub {
    pub created: Vec<(String, Option<String>)>,
    pub domains: IndexMap<String, LiveTraderDomain>,
    pub primary_address: String,
    pub wallet_address_override: Option<String>,
    pub decrypt: HashMap<String, Result<String, String>>,
    pub decrypt_calls: Vec<String>,
    pub calls: Vec<LiveCall>,
    pub fail_create: Option<String>,
    pub trader_configs: Vec<(String, Value)>,
}

impl Default for LiveTraderHub {
    fn default() -> Self {
        Self {
            created: Vec::new(),
            domains: IndexMap::new(),
            primary_address: FAKE_WALLET_ADDRESS.to_string(),
            wallet_address_override: None,
            decrypt: HashMap::new(),
            decrypt_calls: Vec::new(),
            calls: Vec::new(),
            fail_create: None,
            trader_configs: Vec::new(),
        }
    }
}

impl LiveTraderHub {
    pub fn push_native_balance(&mut self, kind: &str, r: Result<&str, &str>) {
        let d = self.domains.entry(kind.to_string()).or_default();
        d.native_balances.push_back(match r {
            Ok(s) => Ok(s.to_string()),
            Err(e) => Err(e.to_string()),
        });
    }
    pub fn push_buy(&mut self, kind: &str, r: Result<BuyTokenResult, String>) {
        self.domains.entry(kind.to_string()).or_default().buy_results.push_back(r);
    }
    pub fn push_sell(&mut self, kind: &str, r: Result<SellTokenResult, String>) {
        self.domains.entry(kind.to_string()).or_default().sell_results.push_back(r);
    }
    pub fn buy_calls(&self, kind: &str) -> Vec<(String, String, BuyTokenOptions)> {
        self.domains.get(kind).map(|d| d.buy_calls.clone()).unwrap_or_default()
    }
    pub fn sell_calls(&self, kind: &str) -> Vec<(String, String, SellTokenOptions)> {
        self.domains.get(kind).map(|d| d.sell_calls.clone()).unwrap_or_default()
    }
    pub fn buy_success(actual_out: &str, tx: &str) -> BuyTokenResult {
        BuyTokenResult {
            success: true,
            tx_hash: Some(tx.to_string()),
            actual_amount_out: Some(actual_out.to_string()),
            gas_used: Some("21000".to_string()),
            gas_price: Some("1".to_string()),
            protocol: Some("FourMeme TokenManager2".to_string()),
            method: Some("buyTokenAMAP".to_string()),
            error: None,
            preflight_reject: false,
        }
    }
    pub fn sell_success(actual_received: &str, tx: &str) -> SellTokenResult {
        SellTokenResult {
            success: true,
            tx_hash: Some(tx.to_string()),
            actual_received: Some(actual_received.to_string()),
            gas_used: Some("21000".to_string()),
            gas_price: Some("1".to_string()),
            protocol: Some("FourMeme TokenManager2".to_string()),
            method: Some("sellToken".to_string()),
            error: None,
        }
    }
}

pub struct FakeLiveTrader {
    kind: String,
    hub: Arc<Mutex<LiveTraderHub>>,
}

impl FakeLiveTrader {
    pub fn new(kind: &str, hub: Arc<Mutex<LiveTraderHub>>) -> Self {
        Self {
            kind: kind.to_string(),
            hub,
        }
    }
}

impl Trader for FakeLiveTrader {
    fn set_wallet(&mut self, private_key: &str) -> Result<(), String> {
        let kind = self.kind.clone();
        let mut hub = self.hub.lock().unwrap();
        hub.calls.push(LiveCall::SetWallet {
            kind: kind.clone(),
            private_key: private_key.to_string(),
        });
        let addr = hub
            .wallet_address_override
            .clone()
            .unwrap_or_else(|| hub.primary_address.clone());
        let d = hub.domains.entry(kind).or_default();
        if let Some(e) = d.fail_set_wallet.clone() {
            return Err(e);
        }
        d.set_wallet_calls.push(private_key.to_string());
        d.wallet_pk = Some(private_key.to_string());
        d.wallet_addr = Some(addr);
        Ok(())
    }
    fn share_signer_from(&mut self, first: &dyn Trader) -> Result<(), String> {
        let kind = self.kind.clone();
        let source = first.wallet_address().unwrap_or_else(|| "none".to_string());
        let pk = first.wallet_private_key();
        let mut hub = self.hub.lock().unwrap();
        hub.calls.push(LiveCall::ShareSigner {
            kind: kind.clone(),
            source: source.clone(),
        });
        let d = hub.domains.entry(kind).or_default();
        d.share_calls += 1;
        d.share_from.push(source);
        if let Some(e) = d.fail_share.clone() {
            return Err(e);
        }
        if let Some(pk) = pk {
            d.wallet_pk = Some(pk);
        }
        Ok(())
    }
    fn wallet_address(&self) -> Option<String> {
        let hub = self.hub.lock().unwrap();
        hub.domains
            .get(&self.kind)
            .and_then(|d| d.wallet_addr.clone())
    }
    fn wallet_private_key(&self) -> Option<String> {
        let hub = self.hub.lock().unwrap();
        hub.domains
            .get(&self.kind)
            .and_then(|d| d.wallet_pk.clone())
    }
    fn network_rpc_url(&self) -> Option<String> {
        let hub = self.hub.lock().unwrap();
        hub.domains
            .get(&self.kind)
            .and_then(|d| d.rpc_url.clone())
    }
    fn prefetch_pending_nonce(&mut self) {
        let mut hub = self.hub.lock().unwrap();
        let d = hub.domains.entry(self.kind.clone()).or_default();
        d.prefetch_calls += 1;
    }
    fn set_tx_wait_timeout_ms(&mut self, ms: f64) {
        let mut hub = self.hub.lock().unwrap();
        let d = hub.domains.entry(self.kind.clone()).or_default();
        d.tx_wait_timeout_ms = Some(ms);
    }
    fn is_pcs_trader(&self) -> bool {
        self.kind == "pancakeswap-v2"
    }
    fn get_native_balance(&self) -> Result<String, String> {
        let kind = self.kind.clone();
        let mut hub = self.hub.lock().unwrap();
        hub.calls.push(LiveCall::GetNativeBalance {
            kind: kind.clone(),
        });
        let d = hub.domains.entry(kind).or_default();
        d.get_native_balance_calls += 1;
        match d.native_balances.pop_front() {
            Some(r) => r,
            None => Ok("1.0".to_string()),
        }
    }
    fn buy_token(
        &mut self,
        token_address: &str,
        amount_in_wei: &str,
        options: &BuyTokenOptions,
    ) -> Result<BuyTokenResult, String> {
        let kind = self.kind.clone();
        let mut hub = self.hub.lock().unwrap();
        hub.calls.push(LiveCall::Buy {
            kind: kind.clone(),
            token: token_address.to_string(),
            amount_wei: amount_in_wei.to_string(),
            options: options.clone(),
        });
        let d = hub.domains.entry(kind).or_default();
        d.buy_calls.push((
            token_address.to_string(),
            amount_in_wei.to_string(),
            options.clone(),
        ));
        match d.buy_results.pop_front() {
            Some(r) => r,
            None => Ok(LiveTraderHub::buy_success("100", "0xtx-buy")),
        }
    }
    fn sell_token(
        &mut self,
        token_address: &str,
        amount_out_wei: &str,
        options: &SellTokenOptions,
    ) -> Result<SellTokenResult, String> {
        let kind = self.kind.clone();
        let mut hub = self.hub.lock().unwrap();
        hub.calls.push(LiveCall::Sell {
            kind: kind.clone(),
            token: token_address.to_string(),
            amount_wei: amount_out_wei.to_string(),
            options: options.clone(),
        });
        let d = hub.domains.entry(kind).or_default();
        d.sell_calls.push((
            token_address.to_string(),
            amount_out_wei.to_string(),
            options.clone(),
        ));
        match d.sell_results.pop_front() {
            Some(r) => r,
            None => Ok(LiveTraderHub::sell_success("0.1", "0xtx-sell")),
        }
    }
}

pub struct FakeLiveTraderFactory {
    pub hub: Arc<Mutex<LiveTraderHub>>,
}

impl TraderFactory for FakeLiveTraderFactory {
    fn create_with_config(
        &self,
        kind: &str,
        rpc_url: Option<&str>,
        trader_config: &Value,
    ) -> Result<Box<dyn Trader>, String> {
        {
            let mut hub = self.hub.lock().unwrap();
            hub.trader_configs.push((kind.to_string(), trader_config.clone()));
        }
        self.create(kind, rpc_url)
    }
    fn create(&self, kind: &str, rpc_url: Option<&str>) -> Result<Box<dyn Trader>, String> {
        let mut hub = self.hub.lock().unwrap();
        hub.created.push((kind.to_string(), rpc_url.map(|s| s.to_string())));
        if let Some(e) = hub.fail_create.clone() {
            return Err(e);
        }
        let d = hub.domains.entry(kind.to_string()).or_default();
        d.rpc_url = rpc_url.map(|s| s.to_string());
        Ok(Box::new(FakeLiveTrader {
            kind: kind.to_string(),
            hub: self.hub.clone(),
        }))
    }
}

pub struct FakeWalletDecryptor {
    pub hub: Arc<Mutex<LiveTraderHub>>,
}

impl WalletDecryptor for FakeWalletDecryptor {
    fn decrypt(&self, ciphertext: &str) -> Result<String, String> {
        let mut hub = self.hub.lock().unwrap();
        hub.decrypt_calls.push(ciphertext.to_string());
        if let Some(r) = hub.decrypt.get(ciphertext) {
            return r.clone();
        }
        if let Some(rest) = ciphertext.strip_prefix("enc:") {
            return Ok(rest.to_string());
        }
        Err("数据解密失败".to_string())
    }
}

#[derive(Default)]
pub struct ExecutorRepoState {
    pub rows: HashMap<String, Value>,
    pub fail: HashMap<String, String>,
    pub load_calls: Vec<String>,
}

#[derive(Clone)]
pub struct FakeExecutorRepo(pub Rc<RefCell<ExecutorRepoState>>);

impl ExecutorRepo for FakeExecutorRepo {
    fn load(&self, executor_id: &str) -> RepoResult<DbRow> {
        let mut st = self.0.borrow_mut();
        st.load_calls.push(executor_id.to_string());
        if let Some(e) = st.fail.get(executor_id) {
            return Err(RepoError::Db(e.clone()));
        }
        match st.rows.get(executor_id) {
            Some(r) => Ok(r.clone()),
            None => Err(RepoError::NotFound),
        }
    }
}

#[derive(Clone, Default)]
pub struct FakeEnvHandle(pub Rc<RefCell<HashMap<String, String>>>);

impl EnvConfig for FakeEnvHandle {
    fn get_env(&self, key: &str) -> Option<String> {
        self.0.borrow().get(key).cloned()
    }
}

#[derive(Default)]
pub struct OracleState {
    pub bnb_usd: Option<f64>,
    pub refresh: Option<f64>,
}

impl OracleState {
    pub fn live_default() -> Self {
        Self {
            bnb_usd: Some(300.0),
            refresh: Some(300.0),
        }
    }
}

#[derive(Clone)]
pub struct FakePriceOracle(pub Rc<RefCell<OracleState>>);

impl PriceOracle for FakePriceOracle {
    fn bnb_usd(&self) -> Option<f64> {
        self.0.borrow().bnb_usd
    }
    fn refresh_bnb_usd_once(&self) -> Option<f64> {
        self.0.borrow().refresh
    }
}

pub struct ChainRpcState {
    pub erc20: HashMap<String, Result<Option<f64>, String>>,
    pub native: Result<String, String>,
    pub erc20_calls: Vec<(String, String)>,
    pub native_calls: Vec<String>,
}

impl Default for ChainRpcState {
    fn default() -> Self {
        Self {
            erc20: HashMap::new(),
            native: Ok("1.0".to_string()),
            erc20_calls: Vec::new(),
            native_calls: Vec::new(),
        }
    }
}

#[derive(Clone)]
pub struct FakeEngineChainRpc(pub Rc<RefCell<ChainRpcState>>);

impl FakeEngineChainRpc {
    pub fn new() -> Self {
        Self(Rc::new(RefCell::new(ChainRpcState::default())))
    }
    pub fn set_erc20(&self, token: &str, v: Result<Option<f64>, String>) {
        self.0.borrow_mut().erc20.insert(token.to_string(), v);
    }
    pub fn clear_erc20(&self) {
        self.0.borrow_mut().erc20.clear();
    }
}

impl richer_engine::traits::ChainRpc for FakeEngineChainRpc {
    fn erc20_balance_of(&self, token: &str, owner: &str) -> Result<Option<f64>, String> {
        let mut st = self.0.borrow_mut();
        st.erc20_calls.push((token.to_string(), owner.to_string()));
        match st.erc20.get(token) {
            Some(r) => r.clone(),
            None => Ok(None),
        }
    }
    fn native_balance(&self, owner: &str) -> Result<String, String> {
        let mut st = self.0.borrow_mut();
        st.native_calls.push(owner.to_string());
        st.native.clone()
    }
}

pub struct ManualStoreState {
    pub requests: Vec<Value>,
    pub locks: HashMap<String, Vec<String>>,
    pub fail_locks: HashMap<String, String>,
    pub fail_list: Option<String>,
    pub fail_claim: Option<String>,
    pub fail_finalize: Option<String>,
    pub fail_expire: Option<String>,
    pub claim_result_override: Option<bool>,
    pub claim_calls: Vec<String>,
    pub finalize_calls: Vec<(String, Value)>,
    pub expire_calls: Vec<(String, String, Value)>,
    pub tokens: HashMap<String, Vec<String>>,
    pub experiments: HashMap<String, Value>,
    pub lock_writes: Vec<(String, String, String, bool)>,
    pub list_calls: Vec<(String, Vec<String>, usize)>,
    pub next_id: u64,
}

impl Default for ManualStoreState {
    fn default() -> Self {
        Self {
            requests: Vec::new(),
            locks: HashMap::new(),
            fail_locks: HashMap::new(),
            fail_list: None,
            fail_claim: None,
            fail_finalize: None,
            fail_expire: None,
            claim_result_override: None,
            claim_calls: Vec::new(),
            finalize_calls: Vec::new(),
            expire_calls: Vec::new(),
            tokens: HashMap::new(),
            experiments: HashMap::new(),
            lock_writes: Vec::new(),
            list_calls: Vec::new(),
            next_id: 0,
        }
    }
}

#[derive(Clone)]
pub struct FakeManualStore(pub Arc<Mutex<ManualStoreState>>);

impl FakeManualStore {
    pub fn new() -> Self {
        Self(Arc::new(Mutex::new(ManualStoreState::default())))
    }
    pub fn push_request(&self, row: Value) {
        self.0.lock().unwrap().requests.push(row);
    }
    pub fn set_locks(&self, exp: &str, column: &str, list: &[&str]) {
        self.0.lock().unwrap().locks.insert(
            format!("{exp}|{column}"),
            list.iter().map(|s| s.to_string()).collect(),
        );
    }
    pub fn request(&self, id: &str) -> Option<Value> {
        self.0
            .lock()
            .unwrap()
            .requests
            .iter()
            .find(|r| r.get("id").and_then(|v| v.as_str()) == Some(id))
            .cloned()
    }
    pub fn all_requests(&self) -> Vec<Value> {
        self.0.lock().unwrap().requests.clone()
    }
}

impl ManualTradeStore for FakeManualStore {
    fn list_open_manual_requests(
        &self,
        experiment_id: &str,
        statuses: &[&str],
        limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        let mut st = self.0.lock().unwrap();
        st.list_calls.push((
            experiment_id.to_string(),
            statuses.iter().map(|s| s.to_string()).collect(),
            limit,
        ));
        if let Some(e) = &st.fail_list {
            return Err(StoreError::new(e.clone()));
        }
        let mut rows: Vec<Value> = st
            .requests
            .iter()
            .filter(|r| {
                r.get("experiment_id").and_then(|v| v.as_str()) == Some(experiment_id)
                    && r.get("status")
                        .and_then(|v| v.as_str())
                        .map(|s| statuses.contains(&s))
                        .unwrap_or(false)
            })
            .cloned()
            .collect();
        rows.sort_by(|a, b| {
            let ka = a.get("requested_at").and_then(|v| v.as_str()).unwrap_or("");
            let kb = b.get("requested_at").and_then(|v| v.as_str()).unwrap_or("");
            ka.cmp(kb)
        });
        rows.truncate(limit);
        Ok(rows)
    }
    fn claim_manual_request(&self, request_id: &str) -> Result<bool, StoreError> {
        let mut st = self.0.lock().unwrap();
        st.claim_calls.push(request_id.to_string());
        if let Some(e) = &st.fail_claim {
            return Err(StoreError::new(e.clone()));
        }
        if let Some(b) = st.claim_result_override {
            return Ok(b);
        }
        for r in st.requests.iter_mut() {
            if r.get("id").and_then(|v| v.as_str()) == Some(request_id)
                && r.get("status").and_then(|v| v.as_str()) == Some("pending")
            {
                if let Some(obj) = r.as_object_mut() {
                    obj.insert("status".into(), Value::String("executing".into()));
                }
                return Ok(true);
            }
        }
        Ok(false)
    }
    fn finalize_manual_request(&self, request_id: &str, patch: &Value) -> Result<(), StoreError> {
        let mut st = self.0.lock().unwrap();
        st.finalize_calls.push((request_id.to_string(), patch.clone()));
        if let Some(e) = &st.fail_finalize {
            return Err(StoreError::new(e.clone()));
        }
        if let Some(r) = st
            .requests
            .iter_mut()
            .find(|r| r.get("id").and_then(|v| v.as_str()) == Some(request_id))
        {
            if let (Some(rm), Some(pm)) = (r.as_object_mut(), patch.as_object()) {
                for (k, v) in pm {
                    rm.insert(k.clone(), v.clone());
                }
            }
        }
        Ok(())
    }
    fn expire_or_fail_crashed(
        &self,
        request_id: &str,
        from_status: &str,
        patch: &Value,
    ) -> Result<bool, StoreError> {
        let mut st = self.0.lock().unwrap();
        st.expire_calls.push((
            request_id.to_string(),
            from_status.to_string(),
            patch.clone(),
        ));
        if let Some(e) = &st.fail_expire {
            return Err(StoreError::new(e.clone()));
        }
        for r in st.requests.iter_mut() {
            if r.get("id").and_then(|v| v.as_str()) == Some(request_id)
                && r.get("status").and_then(|v| v.as_str()) == Some(from_status)
            {
                if let (Some(rm), Some(pm)) = (r.as_object_mut(), patch.as_object()) {
                    for (k, v) in pm {
                        rm.insert(k.clone(), v.clone());
                    }
                }
                return Ok(true);
            }
        }
        Ok(false)
    }
    fn insert_manual_request(&self, row: &Value) -> Result<Value, StoreError> {
        let mut st = self.0.lock().unwrap();
        st.next_id += 1;
        let mut r = row.clone();
        if let Some(obj) = r.as_object_mut() {
            if !obj.contains_key("id") {
                obj.insert("id".into(), Value::String(format!("req-{}", st.next_id)));
            }
        }
        st.requests.push(r.clone());
        Ok(r)
    }
    fn list_recent_manual_requests(
        &self,
        experiment_id: &str,
        limit: usize,
    ) -> Result<Vec<Value>, StoreError> {
        let st = self.0.lock().unwrap();
        let mut rows: Vec<Value> = st
            .requests
            .iter()
            .filter(|r| r.get("experiment_id").and_then(|v| v.as_str()) == Some(experiment_id))
            .cloned()
            .collect();
        rows.reverse();
        rows.truncate(limit);
        Ok(rows)
    }
    fn get_experiment(&self, id: &str) -> Result<Option<Value>, StoreError> {
        Ok(self.0.lock().unwrap().experiments.get(id).cloned())
    }
    fn count_experiment_tokens(
        &self,
        experiment_id: &str,
        token_address: &str,
    ) -> Result<i64, StoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .tokens
            .get(experiment_id)
            .map(|v| v.iter().filter(|t| t.as_str() == token_address).count() as i64)
            .unwrap_or(0))
    }
    fn list_manual_locks(
        &self,
        experiment_id: &str,
        column: &str,
    ) -> Result<Vec<String>, StoreError> {
        let key = format!("{experiment_id}|{column}");
        let st = self.0.lock().unwrap();
        if let Some(e) = st.fail_locks.get(&key) {
            return Err(StoreError::new(e.clone()));
        }
        Ok(st.locks.get(&key).cloned().unwrap_or_default())
    }
    fn update_manual_lock(
        &self,
        experiment_id: &str,
        token_address: &str,
        column: &str,
        locked: bool,
    ) -> Result<Option<Value>, StoreError> {
        let mut st = self.0.lock().unwrap();
        st.lock_writes.push((
            experiment_id.to_string(),
            token_address.to_string(),
            column.to_string(),
            locked,
        ));
        let key = format!("{experiment_id}|{column}");
        let entry = st.locks.entry(key).or_default();
        entry.retain(|t| t != token_address);
        if locked {
            entry.push(token_address.to_string());
        }
        let mut row = Map::new();
        row.insert("token_address".into(), Value::String(token_address.to_string()));
        row.insert(column.to_string(), Value::Bool(locked));
        Ok(Some(Value::Object(row)))
    }
}

// ───────────────────────────── helpers ─────────────────────────────

pub fn jsv(v: Value) -> JsVal {
    JsVal::from_json_value(&v)
}

pub fn unified_pack(buy_legs: Value, sell_legs: Value) -> Value {
    json!({
        "id": "pack-1",
        "name": "test-pack",
        "version": 1,
        "definition": {
            "buyLegs": buy_legs,
            "sellLegs": sell_legs,
            "modules": {
                "cheatCheck": "v2",
                "actFrontGate": "v2",
                "buyPointCheck": "v2",
                "factorCheck": "v1"
            }
        }
    })
}

pub fn pure_pack(buy_legs: Value, sell_legs: Value) -> Value {
    json!({
        "id": "pack-pure",
        "name": "pure-pack",
        "version": 1,
        "definition": {
            "buyLegs": buy_legs,
            "sellLegs": sell_legs
        }
    })
}

pub fn default_sell_leg() -> Value {
    json!({
        "condition": "profitPercent >= 20",
        "cards": 1,
        "bypassDebounce": true
    })
}

pub fn experiment_row(config: Value) -> Value {
    json!({
        "id": "exp-1",
        "experiment_name": "Test Exp",
        "status": "initializing",
        "config": config,
        "blockchain": "bsc",
        "initial_capital": 100,
        "created_at": "2026-01-01T00:00:00.000Z",
        "started_at": null,
        "stopped_at": null
    })
}

// ───────────────────────────── world ─────────────────────────────

pub struct World {
    pub engine: AbstractEngine,
    pub clock: SharedClock,
    pub scheduler: SharedScheduler,
    pub logger: SharedLogger,
    pub fa: SharedFa,
    pub signals: FakeSignalRepo,
    pub trades: FakeTradeRepo,
    pub tokens: FakeTokenRepo,
    pub exps: FakeExperimentRepo,
    pub packs: FakePackRepo,
    pub snapshots: Rc<RefCell<Vec<Value>>>,
    pub regimes: Rc<RefCell<Vec<Value>>>,
    pub observations: Rc<RefCell<Vec<Value>>>,
    pub wss_events: Rc<RefCell<HashMap<String, Vec<Value>>>>,
    pub events: Rc<RefCell<Vec<(Value, Value)>>>,
    pub alerts: Rc<RefCell<Vec<(String, String)>>>,
    pub stops: StopLog,
    pub event_writer_events: Rc<RefCell<Vec<(String, String, Value)>>>,
    pub gate: FakeGateServices,
    pub stats: FakeStatsProvider,
    pub collector_bnb: Rc<Cell<f64>>,
    pub collector_last_msg: Rc<Cell<Option<f64>>>,
    pub collector_start_time: Rc<Cell<Option<f64>>>,
    pub collector_pulled: Rc<RefCell<HashMap<String, PulledTicks>>>,
    pub collector_reconnect: Rc<Cell<u32>>,
    pub collector_starts: Rc<Cell<u32>>,
    pub external: FakeExternalWatcher,
    pub external_installed: bool,
    // live execution / manual fakes
    pub live: Arc<Mutex<LiveTraderHub>>,
    pub oracle: Rc<RefCell<OracleState>>,
    pub chain_rpc: FakeEngineChainRpc,
    pub manual: FakeManualStore,
    pub executors: FakeExecutorRepo,
    pub env_map: Rc<RefCell<HashMap<String, String>>>,
    pub inject_live_wallet: bool,
    pub sleeper: FakeSleeper,
}

pub struct WorldOpts {
    pub mode: EngineMode,
    pub start_ms: f64,
    pub with_gate: bool,
    pub with_external: bool,
    pub with_observation_repo: bool,
    pub with_collector: bool,
    pub with_writer: bool,
}

impl Default for WorldOpts {
    fn default() -> Self {
        Self {
            mode: EngineMode::Virtual,
            start_ms: 1_700_000_000_000.0,
            with_gate: true,
            with_external: false,
            with_observation_repo: false,
            with_collector: false,
            with_writer: false,
        }
    }
}

impl World {
    pub fn new(opts: WorldOpts) -> Self {
        let clock = SharedClock::new(opts.start_ms);
        let scheduler = SharedScheduler::new(opts.start_ms);
        let sleeper = FakeSleeper::new(Some(clock.clone()));
        let logger = SharedLogger::new();
        let fa = SharedFa::new();
        let signals = FakeSignalRepo::new();
        let trades = FakeTradeRepo::new(Vec::new());
        let tokens = FakeTokenRepo::new();
        let exps = FakeExperimentRepo::new();
        let packs = FakePackRepo(Rc::new(RefCell::new(None)));
        let snapshots = Rc::new(RefCell::new(Vec::new()));
        let regimes = Rc::new(RefCell::new(Vec::new()));
        let observations = Rc::new(RefCell::new(Vec::new()));
        let wss_events = Rc::new(RefCell::new(HashMap::new()));
        let events = Rc::new(RefCell::new(Vec::new()));
        let alerts = Rc::new(RefCell::new(Vec::new()));
        let stops = StopLog(Rc::new(RefCell::new(Vec::new())));
        let event_writer_events = Rc::new(RefCell::new(Vec::new()));
        let gate = FakeGateServices::all_pass();
        let stats = FakeStatsProvider(Rc::new(RefCell::new(StatsProviderState::default())));
        let collector_bnb = Rc::new(Cell::new(0.0));
        let collector_last_msg = Rc::new(Cell::new(None));
        let collector_start_time = Rc::new(Cell::new(None));
        let collector_pulled = Rc::new(RefCell::new(HashMap::new()));
        let collector_reconnect = Rc::new(Cell::new(0));
        let collector_starts = Rc::new(Cell::new(0));
        let external = FakeExternalWatcher::new();
        let live = Arc::new(Mutex::new(LiveTraderHub::default()));
        let oracle = Rc::new(RefCell::new(if opts.mode.is_live() {
            OracleState::live_default()
        } else {
            OracleState::default()
        }));
        let chain_rpc = FakeEngineChainRpc::new();
        let manual = FakeManualStore::new();
        let executors = FakeExecutorRepo(Rc::new(RefCell::new(ExecutorRepoState::default())));
        let env_map = Rc::new(RefCell::new(HashMap::new()));

        let mut ports = EnginePorts::new(
            Box::new(clock.clone()),
            Box::new(SeqIds::new()),
            Box::new(logger.clone()),
            Box::new(SharedTimer(scheduler.clone())),
            Box::new(sleeper.clone()),
            Box::new(FakeFa(fa.clone())),
        );
        ports.signal_repo = Some(Box::new(signals.clone()));
        ports.trade_repo = Some(Box::new(trades.clone()));
        ports.token_repo = Some(Box::new(tokens.clone()));
        ports.experiment_repo = Some(Box::new(exps.clone()));
        ports.strategy_pack_repo = Some(Box::new(packs.clone()));
        ports.snapshot_repo = Some(Box::new(FakeSnapshotRepo(snapshots.clone())));
        ports.market_regime_repo = Some(Box::new(FakeMarketRegimeRepo(regimes.clone())));
        ports.event_sink = Some(Box::new(FakeEventSink(events.clone())));
        ports.alert_sink = Some(Box::new(FakeAlertSink(alerts.clone())));
        ports.wss_event_repo = Some(Box::new(FakeWssEventRepo(wss_events.clone())));
        ports.stats_provider = Some(Box::new(stats.clone()));
        ports.fresh_wallet_loader = Some(Box::new(FakeFreshWalletLoader {
            result: Ok(std::collections::BTreeMap::new()),
        }));
        ports.live_trader_factory = Some(Box::new(FakeLiveTraderFactory { hub: live.clone() }));
        ports.wallet_decryptor = Some(Box::new(FakeWalletDecryptor { hub: live.clone() }));
        ports.env = Some(Box::new(FakeEnvHandle(env_map.clone())));
        ports.chain_rpc = Some(Box::new(chain_rpc.clone()));
        ports.manual_store = Some(Box::new(manual.clone()));
        ports.executor_repo = Some(Box::new(executors.clone()));
        if opts.mode.is_live() {
            ports.price_oracle = Some(Box::new(FakePriceOracle(oracle.clone())));
        }
        if opts.with_gate {
            ports.gate_services = Some(Box::new(gate.clone()));
        }
        if opts.with_observation_repo {
            ports.observation_repo = Some(Box::new(FakeObservationRepo(observations.clone())));
        }
        if opts.with_external {
            ports.external_watcher = Some(Box::new(external.clone()));
        }
        if opts.with_collector {
            ports.collectors.push(Box::new(FakeCollector {
                label: "fourmeme".into(),
                stops: stops.clone(),
                bnb_usd: 600.0,
                last_msg: collector_last_msg.clone(),
                start_time: collector_start_time.clone(),
                pulled: collector_pulled.clone(),
                reconnect_calls: collector_reconnect.clone(),
                fail_stop: false,
                start_calls: collector_starts.clone(),
            }));
            collector_bnb.set(600.0);
        }
        if opts.with_writer {
            ports.event_writer = Some(Box::new(FakeEventWriter {
                log: stops.clone(),
                events: event_writer_events.clone(),
            }));
            ports.sender_resolver = Some(Box::new(FakeSenderResolver {
                log: stops.clone(),
            }));
        }
        let engine = AbstractEngine::new(opts.mode, "fourmemeWs", ports);
        Self {
            engine,
            clock,
            scheduler,
            logger,
            fa,
            signals,
            trades,
            tokens,
            exps,
            packs,
            snapshots,
            regimes,
            observations,
            wss_events,
            events,
            alerts,
            stops,
            event_writer_events,
            gate,
            stats,
            collector_bnb,
            collector_last_msg,
            collector_start_time,
            collector_pulled,
            collector_reconnect,
            collector_starts,
            external,
            external_installed: opts.with_external,
            live,
            oracle,
            chain_rpc,
            manual,
            executors,
            env_map,
            inject_live_wallet: true,
            sleeper,
        }
    }

    pub fn virtual_default() -> Self {
        Self::new(WorldOpts::default())
    }

    pub fn init(&mut self, pack: Value, config: Value) -> Result<(), String> {
        let mut config = config;
        if let Some(obj) = config.as_object_mut() {
            if !obj.contains_key("strategyId") {
                if let Some(id) = pack.get("id").and_then(|v| v.as_str()) {
                    obj.insert("strategyId".into(), Value::String(id.to_string()));
                }
            }
        }
        *self.packs.0.borrow_mut() = Some(pack);
        let mut row = experiment_row(config);
        if self.engine.is_live() && self.inject_live_wallet {
            let has_wallet = row
                .get("config")
                .and_then(|c| c.get("wallet"))
                .map(|w| !w.is_null())
                .unwrap_or(false);
            if !has_wallet {
                if let Some(cfg) = row.get_mut("config").and_then(|c| c.as_object_mut()) {
                    cfg.insert(
                        "wallet".into(),
                        json!({
                            "address": FAKE_WALLET_ADDRESS,
                            "privateKey": format!("enc:{FAKE_PRIVATE_KEY}")
                        }),
                    );
                }
            }
        }
        self.exps.0.borrow_mut().row = Some(row);
        self.engine
            .initialize(ExperimentInit::Id("exp-1"))
            .map_err(|e| e.to_string())
    }

    pub fn init_simple(&mut self) -> Result<(), String> {
        let pack = pure_pack(
            json!([{"condition": "tokenAgeSec >= 3"}]),
            json!([default_sell_leg()]),
        );
        let config = json!({"tradeAmount": 0.1});
        self.init(pack, config)
    }

    pub fn seed_token(
        &mut self,
        addr: &str,
        symbol: &str,
        status: &str,
        buy_price: Option<f64>,
        buy_time: Option<f64>,
    ) {
        let mut td = Map::new();
        td.insert("token".into(), Value::String(addr.into()));
        td.insert("chain".into(), Value::String("bsc".into()));
        td.insert("symbol".into(), Value::String(symbol.into()));
        td.insert("platform".into(), Value::String("fourmeme".into()));
        td.insert("created_at".into(), Value::String("2026-01-01T00:00:00Z".into()));
        td.insert("status".into(), Value::String("monitoring".into()));
        self.engine
            .token_pool
            .add_token(&Value::Object(td), &*self.engine.ports.clock);
        self.engine.token_pool.mark_as_bought(
            addr,
            Some("bsc"),
            &richer_engine::token_pool::BuyDecision {
                buy_price,
                buy_time,
            },
            &*self.engine.ports.clock,
        );
        if let Some(tok) = self.engine.token_pool.get_token_mut(addr, Some("bsc")) {
            tok.status = status.to_string();
        }
    }

    /// Seed a held position in PM + token pool bought + FA snapshot.
    pub fn seed_holding(&mut self, addr: &str, symbol: &str, qty: f64, price: f64) {
        self.seed_token(addr, symbol, "bought", Some(price), Some(self.clock.now()));
        if let Some(pf) = self.engine.portfolio_manager.portfolios.get_mut(&self.engine.portfolio_id) {
            let dec = richer_core::decimal::Decimal::from_f64_with(
                richer_core::decimal::DECIMAL20,
                qty,
            );
            pf.cash_balance = pf.cash_balance.minus(
                &richer_core::decimal::Decimal::from_f64_with(
                    richer_core::decimal::DECIMAL20,
                    qty * price,
                ),
            );
            pf.positions.insert(
                addr.to_lowercase(),
                richer_engine::ledger::Position {
                    token_address: addr.to_lowercase(),
                    token_symbol: symbol.to_string(),
                    blockchain: "bsc".into(),
                    amount: dec.clone(),
                    average_price: richer_core::decimal::Decimal::from_f64_with(
                        richer_core::decimal::DECIMAL20,
                        price,
                    ),
                    current_price: richer_core::decimal::Decimal::from_f64_with(
                        richer_core::decimal::DECIMAL20,
                        price,
                    ),
                    value: richer_core::decimal::Decimal::from_f64_with(
                        richer_core::decimal::DECIMAL20,
                        qty * price,
                    ),
                    win_rate: 0.0,
                    trades: 1.0,
                    last_updated_ms: self.clock.now(),
                    total_cost: None,
                    total_buy_amount: Some(dec),
                    total_buy_value: None,
                    initial_amount: Some(richer_core::decimal::Decimal::from_i64_with(
                        richer_core::decimal::DECIMAL20,
                        0,
                    )),
                    initial_value: Some(richer_core::decimal::Decimal::from_i64_with(
                        richer_core::decimal::DECIMAL20,
                        0,
                    )),
                    pnl: Value::Null,
                },
            );
        }
        self.fa.snapshot(
            addr,
            FaTokenSnapshot {
                last_tick_at: Some(self.clock.now()),
                last_substantial_tick_at: Some(self.clock.now()),
                graduated: false,
                last_funds_bnb: 0.0,
                current_price_bnb: 0.001,
                platform: Some("fourmeme".into()),
                symbol: Some(symbol.into()),
                total_supply: 1e9,
                creator_address: Some("0xcreator".into()),
                quote_token: None,
                tick_count: 1,
            },
        );
    }

    pub fn live_push_buy_ok(&self, kind: &str, actual_out: &str, tx: &str) {
        self.live
            .lock()
            .unwrap()
            .push_buy(kind, Ok(LiveTraderHub::buy_success(actual_out, tx)));
    }
    pub fn live_push_buy_failure(&self, kind: &str, error: &str, preflight_reject: bool) {
        let mut r = LiveTraderHub::buy_success("0", "0x");
        r.success = false;
        r.error = Some(error.to_string());
        r.preflight_reject = preflight_reject;
        self.live.lock().unwrap().push_buy(kind, Ok(r));
    }
    pub fn live_push_buy_err(&self, kind: &str, error: &str) {
        self.live
            .lock()
            .unwrap()
            .push_buy(kind, Err(error.to_string()));
    }
    pub fn live_push_sell_ok(&self, kind: &str, actual_received: &str, tx: &str) {
        self.live.lock().unwrap().push_sell(
            kind,
            Ok(LiveTraderHub::sell_success(actual_received, tx)),
        );
    }
    pub fn live_push_sell_failure(&self, kind: &str, error: &str) {
        let mut r = LiveTraderHub::sell_success("0", "0x");
        r.success = false;
        r.error = Some(error.to_string());
        self.live.lock().unwrap().push_sell(kind, Ok(r));
    }
    pub fn live_push_sell_err(&self, kind: &str, error: &str) {
        self.live
            .lock()
            .unwrap()
            .push_sell(kind, Err(error.to_string()));
    }
    pub fn live_push_native_balance(&self, kind: &str, r: Result<&str, &str>) {
        self.live.lock().unwrap().push_native_balance(kind, r);
    }

    pub fn advance_and_fire(&mut self, delta_ms: f64) -> usize {
        self.clock.advance(delta_ms);
        self.scheduler.advance_clock(self.clock.now());
        let mut fired = 0usize;
        loop {
            let next = {
                let mut s = self.scheduler.0.borrow_mut();
                s.fire_next_due()
            };
            match next {
                Some(f) => {
                    self.engine.on_engine_timer(&f);
                    fired += 1;
                }
                None => break,
            }
        }
        fired
    }

    pub fn fire_next_timer(&mut self) -> Option<FiredTimer> {
        let next = {
            let mut s = self.scheduler.0.borrow_mut();
            s.fire_next_due()
        };
        if let Some(f) = &next {
            self.engine.on_engine_timer(f);
        }
        next
    }

    pub fn bought_signal(&mut self, addr: &str, factors: Value) -> TradeOutcome {
        let sig = EngineSignal::new_buy(
            "TKN",
            addr,
            "bsc",
            1.0,
            "leg",
            Some("buy_0_1"),
            Some("leg"),
            Some(json!(1)),
            json!({"trendFactors": factors}),
            self.clock.now(),
        );
        self.engine.process_signal(&sig, None).unwrap()
    }

    pub fn sell_signal(
        &mut self,
        addr: &str,
        symbol: &str,
        price: f64,
        pct: f64,
        card_trade: Option<CardTrade>,
        metadata: Map<String, Value>,
    ) -> TradeOutcome {
        let sig = EngineSignal::new_sell(
            symbol,
            addr,
            "bsc",
            price,
            "sell",
            Some("sell_0_0"),
            Some("sell"),
            Some(price),
            Some(0.0),
            Some(1.0),
            pct,
            card_trade,
            metadata,
            json!({"trendFactors": {}}),
            self.clock.now(),
        );
        self.engine.process_signal(&sig, None).unwrap()
    }
}

// Re-export types used across tests so test files can `use m5_orchestration_support::*`.
pub fn buy_signal_for(addr: &str, now_ms: f64, cards: Option<Value>, price: f64) -> EngineSignal {
    EngineSignal::new_buy(
        "TKN",
        addr,
        "bsc",
        price,
        "leg",
        Some("buy_0_1"),
        Some("leg"),
        cards,
        json!({"trendFactors": {}}),
        now_ms,
    )
}

pub fn status_is_running(e: &AbstractEngine) -> bool {
    e.status == EngineStatus::Running
}

pub fn dummy_burst_config() -> BurstCooldownConfig {
    BurstCooldownConfig {
        check1_sec: 15.0,
        check1_min_absorb_bnb: 0.1,
        check2_confirm_sec: 8.0,
        check2_sec: 30.0,
        check2_min_absorb_bnb: 0.05,
    }
}

pub fn dummy_point_types() -> PointTypeRuntime {
    PointTypeRuntime::default()
}

pub fn dummy_buy_signal() -> BuySignalThrottle {
    BuySignalThrottle::new(Some(3000.0), Some(5.0), Some(0.0))
}

pub fn dummy_external_watch_info() -> ExternalWatchInfo {
    ExternalWatchInfo {
        quote_token: None,
        dex_pool: None,
        platform: None,
    }
}
