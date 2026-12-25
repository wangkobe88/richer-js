//! Deterministic Clock / IdGenerator injection (backtest-engine.md §7.2 A).
//!
//! The backtest decision clock is the virtual tick clock; these traits only
//! cover wall-clock-derived output fields (ids, executed_at, savedAt, status
//! timestamps) so fixtures can script every value. Production adapters live at
//! the bottom of this file and delegate wall time to `richer_core::SystemClock`
//! (no direct wall-clock syscall in this crate). Scripted implementations return
//! an explicit error on exhaustion and never fall back to the system clock.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use crate::sha::sha1_hex_str;
use crate::time_iso;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum ClockSite {
    EngineIdBootstrap,
    StrategyResolvedAt,
    SidecarTokenMetaSavedAt,
    SidecarGraduationSavedAt,
    TradeExecutedAt,
    TradeCreatedAtFallback,
    SignalCreatedAtFallback,
    PortfolioId,
    PmInitNow,
    PmTradeTimestamp,
    PmInternalTradeSuffix,
    PmInternalRebalanceSuffix,
    PmRecordTradeFallback,
    PmPortfolioLastUpdated,
    PmPositionLastUpdated,
    PmInternalNow,
    TrackerSnapshotTime,
    TrackerSnapshotIdTime,
    SellFilterSignalCreatedAtFallback,
    TokenPoolCreatedAtFallback,
    TokenPoolBuyTimeFallback,
    TokenPoolPeakTimestamp,
    TokenPoolSoldAt,
    TokenPoolScanNow,
    TokenStatusUpdatedAt,
    ExperimentStatusUpdatedAt,
    ExperimentStatusStartedAt,
    ExperimentStatusStoppedAt,
    ExperimentConfigUpdatedAt,
    StatsCalculatedAt,
    StopSnapshotTime,
    SnapshotTimeDirect,
    SnapshotMetaTimestamp,
    RoundLedgerBuyTimeFallback,
    RoundLedgerSellTimeFallback,
    ForceSellLastTsFallback,
    RoundSummaryNow,
    ObservationOnly,
}

impl ClockSite {
    /// All variants in declaration order (fixture script validation / scans).
    pub const ALL: &'static [ClockSite] = &[
        ClockSite::EngineIdBootstrap,
        ClockSite::StrategyResolvedAt,
        ClockSite::SidecarTokenMetaSavedAt,
        ClockSite::SidecarGraduationSavedAt,
        ClockSite::TradeExecutedAt,
        ClockSite::TradeCreatedAtFallback,
        ClockSite::SignalCreatedAtFallback,
        ClockSite::PortfolioId,
        ClockSite::PmInitNow,
        ClockSite::PmTradeTimestamp,
        ClockSite::PmInternalTradeSuffix,
        ClockSite::PmInternalRebalanceSuffix,
        ClockSite::PmRecordTradeFallback,
        ClockSite::PmPortfolioLastUpdated,
        ClockSite::PmPositionLastUpdated,
        ClockSite::PmInternalNow,
        ClockSite::TrackerSnapshotTime,
        ClockSite::TrackerSnapshotIdTime,
        ClockSite::SellFilterSignalCreatedAtFallback,
        ClockSite::TokenPoolCreatedAtFallback,
        ClockSite::TokenPoolBuyTimeFallback,
        ClockSite::TokenPoolPeakTimestamp,
        ClockSite::TokenPoolSoldAt,
        ClockSite::TokenPoolScanNow,
        ClockSite::TokenStatusUpdatedAt,
        ClockSite::ExperimentStatusUpdatedAt,
        ClockSite::ExperimentStatusStartedAt,
        ClockSite::ExperimentStatusStoppedAt,
        ClockSite::ExperimentConfigUpdatedAt,
        ClockSite::StatsCalculatedAt,
        ClockSite::StopSnapshotTime,
        ClockSite::SnapshotTimeDirect,
        ClockSite::SnapshotMetaTimestamp,
        ClockSite::RoundLedgerBuyTimeFallback,
        ClockSite::RoundLedgerSellTimeFallback,
        ClockSite::ForceSellLastTsFallback,
        ClockSite::RoundSummaryNow,
        ClockSite::ObservationOnly,
    ];

    pub fn name(self) -> &'static str {
        match self {
            ClockSite::EngineIdBootstrap => "EngineIdBootstrap",
            ClockSite::StrategyResolvedAt => "StrategyResolvedAt",
            ClockSite::SidecarTokenMetaSavedAt => "SidecarTokenMetaSavedAt",
            ClockSite::SidecarGraduationSavedAt => "SidecarGraduationSavedAt",
            ClockSite::TradeExecutedAt => "TradeExecutedAt",
            ClockSite::TradeCreatedAtFallback => "TradeCreatedAtFallback",
            ClockSite::SignalCreatedAtFallback => "SignalCreatedAtFallback",
            ClockSite::PortfolioId => "PortfolioId",
            ClockSite::PmInitNow => "PmInitNow",
            ClockSite::PmTradeTimestamp => "PmTradeTimestamp",
            ClockSite::PmInternalTradeSuffix => "PmInternalTradeSuffix",
            ClockSite::PmInternalRebalanceSuffix => "PmInternalRebalanceSuffix",
            ClockSite::PmRecordTradeFallback => "PmRecordTradeFallback",
            ClockSite::PmPortfolioLastUpdated => "PmPortfolioLastUpdated",
            ClockSite::PmPositionLastUpdated => "PmPositionLastUpdated",
            ClockSite::PmInternalNow => "PmInternalNow",
            ClockSite::TrackerSnapshotTime => "TrackerSnapshotTime",
            ClockSite::TrackerSnapshotIdTime => "TrackerSnapshotIdTime",
            ClockSite::SellFilterSignalCreatedAtFallback => "SellFilterSignalCreatedAtFallback",
            ClockSite::TokenPoolCreatedAtFallback => "TokenPoolCreatedAtFallback",
            ClockSite::TokenPoolBuyTimeFallback => "TokenPoolBuyTimeFallback",
            ClockSite::TokenPoolPeakTimestamp => "TokenPoolPeakTimestamp",
            ClockSite::TokenPoolSoldAt => "TokenPoolSoldAt",
            ClockSite::TokenPoolScanNow => "TokenPoolScanNow",
            ClockSite::TokenStatusUpdatedAt => "TokenStatusUpdatedAt",
            ClockSite::ExperimentStatusUpdatedAt => "ExperimentStatusUpdatedAt",
            ClockSite::ExperimentStatusStartedAt => "ExperimentStatusStartedAt",
            ClockSite::ExperimentStatusStoppedAt => "ExperimentStatusStoppedAt",
            ClockSite::ExperimentConfigUpdatedAt => "ExperimentConfigUpdatedAt",
            ClockSite::StatsCalculatedAt => "StatsCalculatedAt",
            ClockSite::StopSnapshotTime => "StopSnapshotTime",
            ClockSite::SnapshotTimeDirect => "SnapshotTimeDirect",
            ClockSite::SnapshotMetaTimestamp => "SnapshotMetaTimestamp",
            ClockSite::RoundLedgerBuyTimeFallback => "RoundLedgerBuyTimeFallback",
            ClockSite::RoundLedgerSellTimeFallback => "RoundLedgerSellTimeFallback",
            ClockSite::ForceSellLastTsFallback => "ForceSellLastTsFallback",
            ClockSite::RoundSummaryNow => "RoundSummaryNow",
            ClockSite::ObservationOnly => "ObservationOnly",
        }
    }

    pub fn from_name(name: &str) -> Option<ClockSite> {
        for site in Self::ALL {
            if site.name() == name {
                return Some(*site);
            }
        }
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum IdKind {
    Signal,
    Trade,
    InternalTrade,
    InternalRebalance,
    EngineFallback,
    PortfolioSeq,
    RandomSuffix,
    SnapshotSuffix,
}

impl IdKind {
    pub const ALL: &'static [IdKind] = &[
        IdKind::Signal,
        IdKind::Trade,
        IdKind::InternalTrade,
        IdKind::InternalRebalance,
        IdKind::EngineFallback,
        IdKind::PortfolioSeq,
        IdKind::RandomSuffix,
        IdKind::SnapshotSuffix,
    ];

    pub fn name(self) -> &'static str {
        match self {
            IdKind::Signal => "Signal",
            IdKind::Trade => "Trade",
            IdKind::InternalTrade => "InternalTrade",
            IdKind::InternalRebalance => "InternalRebalance",
            IdKind::EngineFallback => "EngineFallback",
            IdKind::PortfolioSeq => "PortfolioSeq",
            IdKind::RandomSuffix => "RandomSuffix",
            IdKind::SnapshotSuffix => "SnapshotSuffix",
        }
    }

    pub fn from_name(name: &str) -> Option<IdKind> {
        for kind in Self::ALL {
            if kind.name() == name {
                return Some(*kind);
            }
        }
        None
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClockError(pub String);

impl std::fmt::Display for ClockError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for ClockError {}

/// Wall-clock / id injection interface. Fallible so scripted implementations
/// fail loudly on exhaustion (never fall back to the system clock).
pub trait Clock: Send + Sync {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError>;
    fn now_iso(&self, site: ClockSite) -> Result<String, ClockError> {
        let ms = self.now_ms(site)?;
        time_iso::to_iso_string(ms as f64).map_err(ClockError)
    }
}

pub trait IdGenerator: Send + Sync {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError>;
    fn next_u64(&self, kind: IdKind) -> Result<u64, ClockError>;
}

#[derive(Default)]
struct ScriptedClockState {
    queues: HashMap<ClockSite, VecDeque<i64>>,
    observation_fallback: Option<i64>,
    exhausted: Vec<String>,
}

/// Deterministic per-site script. `ObservationOnly` may be backed by a wildcard
/// timestamp (spec §7.2 A: `ObservationOnly: "*"`).
pub struct ScriptedClock {
    state: Mutex<ScriptedClockState>,
}

impl ScriptedClock {
    pub fn new() -> Self {
        ScriptedClock {
            state: Mutex::new(ScriptedClockState::default()),
        }
    }

    pub fn with_site(self, site: ClockSite, values: Vec<i64>) -> Self {
        if let Ok(mut st) = self.state.lock() {
            st.queues.insert(site, values.into_iter().collect());
        }
        self
    }

    pub fn with_observation_wildcard(self, value: i64) -> Self {
        if let Ok(mut st) = self.state.lock() {
            st.observation_fallback = Some(value);
        }
        self
    }

    pub fn remaining(&self, site: ClockSite) -> usize {
        match self.state.lock() {
            Ok(st) => st.queues.get(&site).map(|q| q.len()).unwrap_or(0),
            Err(_) => 0,
        }
    }

    /// Calls that requested a site without a scripted value (exhausted queue or
    /// missing site). Tests assert this is empty to catch swallowed clock errors.
    pub fn exhausted_calls(&self) -> Vec<String> {
        match self.state.lock() {
            Ok(st) => st.exhausted.clone(),
            Err(_) => Vec::new(),
        }
    }

    pub fn total_remaining(&self) -> usize {
        match self.state.lock() {
            Ok(st) => st.queues.values().map(|q| q.len()).sum(),
            Err(_) => 0,
        }
    }

    /// Assert every scripted site queue is exhausted, except explicitly allowed
    /// observation-only sites.
    pub fn assert_consumed(&self, allow_unconsumed: &[ClockSite]) -> Result<(), ClockError> {
        let st = self.state.lock().map_err(|_| ClockError("scripted clock poisoned".into()))?;
        for (site, q) in st.queues.iter() {
            if q.is_empty() || allow_unconsumed.contains(site) {
                continue;
            }
            return Err(ClockError(format!(
                "scripted clock site {} has {} unconsumed value(s)",
                site.name(),
                q.len()
            )));
        }
        Ok(())
    }
}

impl Default for ScriptedClock {
    fn default() -> Self {
        Self::new()
    }
}

impl Clock for ScriptedClock {
    fn now_ms(&self, site: ClockSite) -> Result<i64, ClockError> {
        let mut st = self
            .state
            .lock()
            .map_err(|_| ClockError("scripted clock poisoned".into()))?;
        if let Some(q) = st.queues.get_mut(&site) {
            if let Some(v) = q.pop_front() {
                return Ok(v);
            }
            st.exhausted.push(format!("exhausted:{}", site.name()));
            return Err(ClockError(format!(
                "scripted clock exhausted for site {}",
                site.name()
            )));
        }
        if site == ClockSite::ObservationOnly {
            if let Some(v) = st.observation_fallback {
                return Ok(v);
            }
        }
        st.exhausted.push(format!("missing:{}", site.name()));
        Err(ClockError(format!(
            "scripted clock has no script for site {}",
            site.name()
        )))
    }
}

#[derive(Default)]
struct ScriptedIdState {
    ids: HashMap<IdKind, VecDeque<String>>,
    u64s: HashMap<IdKind, VecDeque<u64>>,
    exhausted: Vec<String>,
}

pub struct ScriptedIdGenerator {
    state: Mutex<ScriptedIdState>,
}

impl ScriptedIdGenerator {
    pub fn new() -> Self {
        ScriptedIdGenerator {
            state: Mutex::new(ScriptedIdState::default()),
        }
    }

    pub fn with_ids(self, kind: IdKind, values: Vec<String>) -> Self {
        if let Ok(mut st) = self.state.lock() {
            st.ids.insert(kind, values.into_iter().collect());
        }
        self
    }

    pub fn with_u64s(self, kind: IdKind, values: Vec<u64>) -> Self {
        if let Ok(mut st) = self.state.lock() {
            st.u64s.insert(kind, values.into_iter().collect());
        }
        self
    }

    pub fn remaining_ids(&self, kind: IdKind) -> usize {
        match self.state.lock() {
            Ok(st) => st.ids.get(&kind).map(|q| q.len()).unwrap_or(0),
            Err(_) => 0,
        }
    }

    /// Calls that requested an id/u64 without a scripted value (exhausted queue
    /// or missing kind). Tests assert this is empty so adapter error-swallowing
    /// (`EngineIdsAdapter` returns String) cannot hide a consumption mismatch.
    pub fn exhausted_calls(&self) -> Vec<String> {
        match self.state.lock() {
            Ok(st) => st.exhausted.clone(),
            Err(_) => Vec::new(),
        }
    }

    pub fn assert_consumed(&self) -> Result<(), ClockError> {
        let st = self
            .state
            .lock()
            .map_err(|_| ClockError("scripted id generator poisoned".into()))?;
        for (kind, q) in st.ids.iter() {
            if !q.is_empty() {
                return Err(ClockError(format!(
                    "scripted id generator kind {} has {} unconsumed id(s)",
                    kind.name(),
                    q.len()
                )));
            }
        }
        for (kind, q) in st.u64s.iter() {
            if !q.is_empty() {
                return Err(ClockError(format!(
                    "scripted id generator kind {} has {} unconsumed u64(s)",
                    kind.name(),
                    q.len()
                )));
            }
        }
        Ok(())
    }
}

impl Default for ScriptedIdGenerator {
    fn default() -> Self {
        Self::new()
    }
}

impl IdGenerator for ScriptedIdGenerator {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
        let mut st = self
            .state
            .lock()
            .map_err(|_| ClockError("scripted id generator poisoned".into()))?;
        match st.ids.get_mut(&kind).and_then(|q| q.pop_front()) {
            Some(v) => Ok(v),
            None => {
                st.exhausted
                    .push(format!("id-exhausted:{}", kind.name()));
                Err(ClockError(format!(
                    "scripted id generator exhausted for kind {}",
                    kind.name()
                )))
            }
        }
    }

    fn next_u64(&self, kind: IdKind) -> Result<u64, ClockError> {
        let mut st = self
            .state
            .lock()
            .map_err(|_| ClockError("scripted id generator poisoned".into()))?;
        match st.u64s.get_mut(&kind).and_then(|q| q.pop_front()) {
            Some(v) => Ok(v),
            None => {
                st.exhausted
                    .push(format!("u64-exhausted:{}", kind.name()));
                Err(ClockError(format!(
                    "scripted id generator u64 exhausted for kind {}",
                    kind.name()
                )))
            }
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// Production adapters (only place touching wall time; no direct wall-clock syscall)
// ─────────────────────────────────────────────────────────────────────────────

/// Production clock backed by `richer_core::SystemClock` (wall time).
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemSiteClock;

impl Clock for SystemSiteClock {
    fn now_ms(&self, _site: ClockSite) -> Result<i64, ClockError> {
        let now = richer_core::Clock::now_ms(&richer_core::SystemClock);
        Ok(now as i64)
    }
}

static SYSTEM_ID_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Production id generator: uuid-v4 formatted values derived from the injected
/// wall clock + process id + monotonic counter (no external RNG dependency).
#[derive(Debug, Default, Clone, Copy)]
pub struct SystemIdGenerator;

fn pseudo_uuid_v4(seed: &str) -> String {
    let full = sha1_hex_str(&format!("{}:{}:{}", seed, sha1_hex_str(seed), "uuid"));
    let s = full.as_str();
    let take = |a: usize, b: usize| -> String {
        if a <= b && b <= s.len() {
            s[a..b].to_string()
        } else {
            String::new()
        }
    };
    let p1 = take(0, 8);
    let p2 = take(8, 12);
    let p3_raw = take(12, 15);
    let p4_raw = take(16, 20);
    let p5 = take(20, 32);
    let variant = match p4_raw.chars().next().map(|c| c.to_ascii_lowercase()) {
        Some('8') | Some('9') | Some('a') | Some('b') => 'a',
        _ => 'b',
    };
    let p4 = format!("{}{}", variant, p4_raw.chars().skip(1).collect::<String>());
    format!("{}-{}-4{}-{}-{}", p1, p2, p3_raw, p4, p5)
}

impl IdGenerator for SystemIdGenerator {
    fn next_id(&self, kind: IdKind) -> Result<String, ClockError> {
        let seq = SYSTEM_ID_COUNTER.fetch_add(1, Ordering::SeqCst);
        let now = richer_core::Clock::now_ms(&richer_core::SystemClock) as i64;
        let seed = format!("{}:{}:{}:{}", kind.name(), now, std::process::id(), seq);
        match kind {
            IdKind::Signal | IdKind::Trade => Ok(pseudo_uuid_v4(&seed)),
            IdKind::EngineFallback => Ok(format!("backtest_{}", now)),
            IdKind::InternalTrade => Ok(format!(
                "trade_{}_{}",
                now,
                suffix9(&seed)
            )),
            IdKind::InternalRebalance => Ok(format!(
                "rebalance_{}_{}",
                now,
                suffix9(&seed)
            )),
            IdKind::RandomSuffix | IdKind::SnapshotSuffix => Ok(suffix9(&seed)),
            IdKind::PortfolioSeq => Ok(seq.to_string()),
        }
    }

    fn next_u64(&self, kind: IdKind) -> Result<u64, ClockError> {
        let seq = SYSTEM_ID_COUNTER.fetch_add(1, Ordering::SeqCst);
        let now = richer_core::Clock::now_ms(&richer_core::SystemClock) as i64;
        let digest = sha1_hex_str(&format!("{}:{}:{}:{}", kind.name(), now, std::process::id(), seq));
        let mut out: u64 = 0;
        for (i, b) in digest.as_bytes().iter().take(16).enumerate() {
            out = out.wrapping_add((*b as u64) << ((i % 8) * 8));
        }
        Ok(out)
    }
}

fn suffix9(seed: &str) -> String {
    let digest = sha1_hex_str(seed);
    let alphabet = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut out = String::with_capacity(9);
    for (i, b) in digest.as_bytes().iter().take(9).enumerate() {
        let idx = (*b as usize + i) % alphabet.len();
        out.push(alphabet[idx] as char);
    }
    out
}
