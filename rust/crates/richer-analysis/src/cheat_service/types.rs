//! `CheatCheckService` types, config normalization, stats and injection seams.

use std::collections::{HashMap, HashSet};

use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::jsutil::{prop, js_to_fixed_expr};

pub const DEFAULT_TIMEOUT_MS: f64 = 30000.0;
pub const DEFAULT_SETTLE_DELAY_MS: f64 = 4000.0;
pub const DEFAULT_MIN_TICKS: f64 = 6.0;
pub const DEFAULT_FAIL_COOLDOWN_MS: f64 = 10000.0;
pub const DEFAULT_PULL_LIMIT: f64 = 3000.0;
pub const DEFAULT_HEAD_LIMIT: f64 = 300.0;
pub const DEFAULT_GATE_AWAIT_MS: f64 = 15000.0;
pub const DEFAULT_SETTLE_FLUSH_MS: f64 = 600.0;

pub const TICK_SELECT_COLUMNS: &str = "block_time,block_number,log_index,tx_hash,trade_type,bnb_amount,token_amount,price_bnb,price_outlier,trader_address,sender_address,quote_token";

pub const ACTIVITY_EXEMPT_DOMAIN: [&str; 4] = ["low", "mid", "high", "ultra"];
pub const DUMP_RATIO_MIN_SELLERS: f64 = 8.0;
pub const DUMP_LOW_ABSORPTION_RATIO: f64 = 0.3;
pub const BURST_BUNDLE_MIN_WALLETS: f64 = 7.0;
/// `BURST_CONTEXT_PRESEG_MIN_BNB` / `_MIN_TICKS` (factor-pre-buy-check single source).
pub const SELL_DRIVEN_PRESEG_MIN_BNB_PER_MIN: f64 = 0.5;
pub const SELL_DRIVEN_PRESEG_MIN_TICKS_PER_MIN: f64 = 6.0;
pub const SELL_DRIVEN_EXIT_SELL_BUY_RATIO: f64 = 3.0;

pub use richer_strategy::strategy::constants::{ACT_FRONT_FACTOR_VERSION, CHEAT_FACTOR_VERSION};
/// `factorModel(version)`: single owner is `factor_checks::responders` (JS `factor-responders.js`).
pub use crate::factor_checks::responders::factor_model;

/// `CHEAT_CHECK_DEFAULTS` as JS object.
pub fn cheat_check_defaults_jsval() -> JsVal {
    JsVal::object_pairs([
        ("timeoutMs", JsVal::Number(DEFAULT_TIMEOUT_MS)),
        ("settleDelayMs", JsVal::Number(DEFAULT_SETTLE_DELAY_MS)),
        ("minTicks", JsVal::Number(DEFAULT_MIN_TICKS)),
        ("failCooldownMs", JsVal::Number(DEFAULT_FAIL_COOLDOWN_MS)),
        ("pullLimit", JsVal::Number(DEFAULT_PULL_LIMIT)),
        ("headLimit", JsVal::Number(DEFAULT_HEAD_LIMIT)),
        ("gateAwaitMs", JsVal::Number(DEFAULT_GATE_AWAIT_MS)),
        ("settleFlushMs", JsVal::Number(DEFAULT_SETTLE_FLUSH_MS)),
    ])
}

fn num_or(v: &JsVal, dflt: f64, min: f64) -> f64 {
    match v {
        JsVal::Number(n) if n.is_finite() && *n >= min => *n,
        _ => dflt,
    }
}

/// `parseActivityExemptLevels(v)` — returns ordered deduped level names.
pub fn parse_activity_exempt_levels(v: &JsVal) -> Result<Vec<String>, JsThrowError> {
    match v {
        JsVal::Undefined | JsVal::Null => return Ok(vec!["high".to_string()]),
        JsVal::Array(items) => {
            let mut out: Vec<String> = Vec::new();
            for x in items.iter() {
                let valid = match x {
                    JsVal::String(s) => ACTIVITY_EXEMPT_DOMAIN.contains(&s.as_str()),
                    _ => false,
                };
                if !valid {
                    return Err(JsThrowError::error(format!(
                        "cheatCheck.gate.activityExemptLevels 非法档位 '{}'（合法域 low/mid/high/ultra；显式 []=关豁免）",
                        x.js_to_string()
                    )));
                }
                if !out.iter().any(|s| s == &x.js_to_string()) {
                    out.push(x.js_to_string());
                }
            }
            return Ok(out);
        }
        other => {
            let t = match other {
                JsVal::Bool(_) => "boolean",
                JsVal::Number(_) => "number",
                JsVal::String(_) => "string",
                JsVal::Object(_) | JsVal::Array(_) => "object",
                JsVal::Null => "object",
                JsVal::Undefined => "undefined",
            };
            return Err(JsThrowError::error(format!(
                "cheatCheck.gate.activityExemptLevels 须为数组（合法域 low/mid/high/ultra），got {}",
                t
            )));
        }
    }
}

#[derive(Debug, Clone)]
pub struct ServiceConfig {
    pub enabled: bool,
    pub timeout_ms: f64,
    pub settle_delay_ms: f64,
    pub min_ticks: f64,
    pub fail_cooldown_ms: f64,
    pub pull_limit: f64,
    pub head_limit: f64,
    pub gate_await_ms: f64,
    pub activity_exempt_levels: Vec<String>,
    pub gate_act_stage_cold: bool,
    pub always_recheck: bool,
    pub settle_flush_ms: f64,
    pub audit_shadow: bool,
    pub persist: bool,
    pub factor_mode: bool,
}

impl ServiceConfig {
    pub fn from_js(config: &JsVal, factor_mode: bool) -> Result<Self, JsThrowError> {
        let cfg = if config.js_truthy() {
            config.clone()
        } else {
            JsVal::object()
        };
        let enabled = matches!(prop(&cfg, "enabled"), JsVal::Bool(true));
        let gate_val = prop(&cfg, "gate");
        let gate_truthy = gate_val.js_truthy();
        let gate_prop = |k: &str| -> JsVal {
            if gate_truthy {
                prop(&gate_val, k)
            } else {
                gate_val.clone()
            }
        };
        let activity_exempt_levels =
            parse_activity_exempt_levels(&gate_prop("activityExemptLevels"))?;
        let mem_source = prop(&cfg, "memSource");
        let audit_shadow = if mem_source.js_truthy() {
            !matches!(prop(&mem_source, "auditShadow"), JsVal::Bool(false))
        } else {
            true
        };
        let persist = !matches!(prop(&cfg, "persist"), JsVal::Bool(false));
        Ok(ServiceConfig {
            enabled,
            timeout_ms: num_or(&prop(&cfg, "timeoutMs"), DEFAULT_TIMEOUT_MS, 1.0),
            settle_delay_ms: num_or(&prop(&cfg, "settleDelayMs"), DEFAULT_SETTLE_DELAY_MS, 0.0),
            min_ticks: num_or(&prop(&cfg, "minTicks"), DEFAULT_MIN_TICKS, 1.0),
            fail_cooldown_ms: num_or(
                &prop(&cfg, "failCooldownMs"),
                DEFAULT_FAIL_COOLDOWN_MS,
                0.0,
            ),
            pull_limit: num_or(&prop(&cfg, "pullLimit"), DEFAULT_PULL_LIMIT, 10.0),
            head_limit: num_or(&prop(&cfg, "headLimit"), DEFAULT_HEAD_LIMIT, 10.0),
            gate_await_ms: num_or(&gate_prop("awaitMs"), DEFAULT_GATE_AWAIT_MS, 1.0),
            activity_exempt_levels,
            gate_act_stage_cold: gate_truthy
                && matches!(prop(&gate_val, "actStageColdExempt"), JsVal::Bool(true)),
            always_recheck: gate_truthy && prop(&gate_val, "alwaysRecheck").js_truthy(),
            settle_flush_ms: num_or(&prop(&cfg, "settleFlushMs"), DEFAULT_SETTLE_FLUSH_MS, 0.0),
            audit_shadow,
            persist,
            factor_mode,
        })
    }
}

#[derive(Debug, Clone, Default)]
pub struct ActFrontRouted {
    pub reject_low: u64,
    pub reject_ultra: u64,
    pub reject_wash: u64,
    pub burst_exempt: u64,
    pub restart_exempt: u64,
    pub high_skip: u64,
    pub mid_full: u64,
    pub fail_open: u64,
}

impl ActFrontRouted {
    pub fn bump(&mut self, path: &str) {
        match path {
            "reject_low" => self.reject_low += 1,
            "reject_ultra" => self.reject_ultra += 1,
            "reject_wash" => self.reject_wash += 1,
            "burst_exempt" => self.burst_exempt += 1,
            "restart_exempt" => self.restart_exempt += 1,
            "high_skip" => self.high_skip += 1,
            "mid_full" => self.mid_full += 1,
            "fail_open" => self.fail_open += 1,
            _ => {}
        }
    }
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("reject_low", JsVal::Number(self.reject_low as f64)),
            ("reject_ultra", JsVal::Number(self.reject_ultra as f64)),
            ("reject_wash", JsVal::Number(self.reject_wash as f64)),
            ("burst_exempt", JsVal::Number(self.burst_exempt as f64)),
            ("restart_exempt", JsVal::Number(self.restart_exempt as f64)),
            ("high_skip", JsVal::Number(self.high_skip as f64)),
            ("mid_full", JsVal::Number(self.mid_full as f64)),
            ("fail_open", JsVal::Number(self.fail_open as f64)),
        ])
    }
}

#[derive(Debug, Clone, Default)]
pub struct CheatStats {
    pub analyzed: u64,
    pub skipped_insufficient_ticks: u64,
    pub cooldown_skipped: u64,
    pub rows_written: u64,
    pub write_failed: u64,
    pub timeouts: u64,
    pub errors: u64,
    pub inflight_joined: u64,
    pub gate_noted: u64,
    pub gate_blocked_hits: u64,
    pub gate_timeouts: u64,
    pub gate_graded: u64,
    pub sticky_reused: u64,
    pub sticky_bootstrapped: u64,
    pub force_rechecks: u64,
    pub unblocked: u64,
    pub always_rechecks: u64,
    pub settle_idle_hits: u64,
    pub settle_idle_timeouts: u64,
    pub shadow_audits: u64,
    pub shadow_mismatches: u64,
    pub shadow_errors: u64,
    pub strongbacker_hits: u64,
    pub persist_skipped: u64,
    pub activity_exemptions: u64,
    pub stall_burst_exemptions: u64,
    pub exempt_denied: u64,
    pub dump_absorb_denied: u64,
    pub burst_sell_denied: u64,
    pub sell_driven_denied: u64,
    pub dump_ratio_denied: u64,
    pub burst_bundle_denied: u64,
    pub ultra_cheat_denied: u64,
    pub activity_cheat_denied: u64,
    pub market_resets: u64,
    pub reset_insufficient_rejects: u64,
    pub act_front_noted: u64,
    pub act_front_joined: u64,
    pub act_front_timeouts: u64,
    pub act_front_routed: ActFrontRouted,
    pub factor_judged: u64,
    pub act_front_factor_judged: u64,
    pub factor_errors: u64,
}

impl CheatStats {
    pub fn to_jsval(&self) -> JsVal {
        let n = |v: u64| JsVal::Number(v as f64);
        JsVal::object_pairs([
            ("analyzed", n(self.analyzed)),
            ("skippedInsufficientTicks", n(self.skipped_insufficient_ticks)),
            ("cooldownSkipped", n(self.cooldown_skipped)),
            ("rowsWritten", n(self.rows_written)),
            ("writeFailed", n(self.write_failed)),
            ("timeouts", n(self.timeouts)),
            ("errors", n(self.errors)),
            ("inflightJoined", n(self.inflight_joined)),
            ("gateNoted", n(self.gate_noted)),
            ("gateBlockedHits", n(self.gate_blocked_hits)),
            ("gateTimeouts", n(self.gate_timeouts)),
            ("gateGraded", n(self.gate_graded)),
            ("stickyReused", n(self.sticky_reused)),
            ("stickyBootstrapped", n(self.sticky_bootstrapped)),
            ("forceRechecks", n(self.force_rechecks)),
            ("unblocked", n(self.unblocked)),
            ("alwaysRechecks", n(self.always_rechecks)),
            ("settleIdleHits", n(self.settle_idle_hits)),
            ("settleIdleTimeouts", n(self.settle_idle_timeouts)),
            ("shadowAudits", n(self.shadow_audits)),
            ("shadowMismatches", n(self.shadow_mismatches)),
            ("shadowErrors", n(self.shadow_errors)),
            ("strongbackerHits", n(self.strongbacker_hits)),
            ("persistSkipped", n(self.persist_skipped)),
            ("activityExemptions", n(self.activity_exemptions)),
            ("stallBurstExemptions", n(self.stall_burst_exemptions)),
            ("exemptDenied", n(self.exempt_denied)),
            ("dumpAbsorbDenied", n(self.dump_absorb_denied)),
            ("burstSellDenied", n(self.burst_sell_denied)),
            ("sellDrivenDenied", n(self.sell_driven_denied)),
            ("dumpRatioDenied", n(self.dump_ratio_denied)),
            ("burstBundleDenied", n(self.burst_bundle_denied)),
            ("ultraCheatDenied", n(self.ultra_cheat_denied)),
            ("activityCheatDenied", n(self.activity_cheat_denied)),
            ("marketResets", n(self.market_resets)),
            ("resetInsufficientRejects", n(self.reset_insufficient_rejects)),
            ("actFrontNoted", n(self.act_front_noted)),
            ("actFrontJoined", n(self.act_front_joined)),
            ("actFrontTimeouts", n(self.act_front_timeouts)),
            ("actFrontRouted", self.act_front_routed.to_jsval()),
            ("factorJudged", n(self.factor_judged)),
            ("actFrontFactorJudged", n(self.act_front_factor_judged)),
            ("factorErrors", n(self.factor_errors)),
        ])
    }
}

/// Injection seams (all pure; M5 supplies real implementations).
pub trait SleepSink {
    fn sleep_ms(&mut self, ms: f64);
}

pub struct NoopSleep;
impl SleepSink for NoopSleep {
    fn sleep_ms(&mut self, _ms: f64) {}
}

pub trait PullTicksSource {
    /// Returns the mem-pull result JS value (rows/anchorTickCount/capped) or Null/falsy on miss.
    /// `Err(message)` models a rejected `pullTicks` promise (caught by the chain).
    fn pull_ticks(&mut self, token: &str, anchor_ms: Option<f64>) -> Result<JsVal, String>;
}

pub trait WaitIdleSource {
    /// `true` = idle ready; `false` = never resolves (races settleDelayMs).
    fn wait_idle(&mut self, token: &str) -> bool;
}

/// Query log entry shape is produced by implementations to mirror the Supabase
/// chain operations (`select/eq/lte/order/order/limit`).
pub trait CheatDb {
    fn pull_ticks_tail(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String>;
    fn pull_ticks_head(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String>;
    /// Rows from `wss_events` (`[{payload:{creator,txHash/tx_hash}}]`), or Err.
    fn load_create_event_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String>;
    fn insert_cheat_detection(&mut self, row: JsVal) -> Result<(), String>;
}

pub struct ServiceDeps {
    pub factor_mode: bool,
    pub now: Option<Box<dyn Fn() -> f64>>,
    pub factor_judge: Option<Box<dyn FnMut() -> Result<JsVal, String>>>,
    pub act_front_judge: Option<Box<dyn FnMut(&JsVal) -> Result<JsVal, String>>>,
    pub act_front_judge_full: Option<Box<dyn FnMut(&JsVal) -> Result<JsVal, String>>>,
    pub pull_ticks: Option<Box<dyn PullTicksSource>>,
    pub wait_idle: Option<Box<dyn WaitIdleSource>>,
    pub db: Option<Box<dyn CheatDb>>,
    pub sleep: Option<Box<dyn SleepSink>>,
    pub logger: Option<Box<dyn FnMut(&str, &str)>>,
    pub llm_version: Option<String>,
}

impl Default for ServiceDeps {
    fn default() -> Self {
        Self {
            factor_mode: false,
            now: None,
            factor_judge: None,
            act_front_judge: None,
            act_front_judge_full: None,
            pull_ticks: None,
            wait_idle: None,
            db: None,
            sleep: None,
            logger: None,
            llm_version: None,
        }
    }
}

pub struct CheatCheckService {
    pub cfg: ServiceConfig,
    pub deps: ServiceDeps,
    pub stats: CheatStats,
    pub fail_until: HashMap<String, f64>,
    pub create_meta_cache: Option<HashMap<String, JsVal>>,
    pub prompt_written: HashSet<String>,
    pub strongbacker_like: HashSet<String>,
    // Jev v1 state placeholders (not migrated; kept at size 0 in v2).
    pub last_grade: HashMap<String, JsVal>,
    pub bootstrapped: HashSet<String>,
    pub inflight: HashMap<String, JsVal>,
    pub act_front_inflight: HashMap<String, JsVal>,
    pub gate_blocked: HashSet<String>,
    pub gate_unhealthy_grades: HashMap<String, f64>,
}

impl CheatCheckService {
    pub fn new(config: &JsVal, deps: ServiceDeps) -> Result<Self, JsThrowError> {
        let factor_mode = deps.factor_mode;
        let cfg = ServiceConfig::from_js(config, factor_mode)?;
        Ok(Self {
            cfg,
            deps,
            stats: CheatStats::default(),
            fail_until: HashMap::new(),
            create_meta_cache: None,
            prompt_written: HashSet::new(),
            strongbacker_like: HashSet::new(),
            last_grade: HashMap::new(),
            bootstrapped: HashSet::new(),
            inflight: HashMap::new(),
            act_front_inflight: HashMap::new(),
            gate_blocked: HashSet::new(),
            gate_unhealthy_grades: HashMap::new(),
        })
    }

    pub fn enabled(&self) -> bool {
        self.cfg.enabled
    }
    pub fn factor_mode(&self) -> bool {
        self.cfg.factor_mode
    }
    pub fn always_recheck(&self) -> bool {
        self.cfg.always_recheck
    }
    pub fn version_js(&self) -> JsVal {
        if self.cfg.factor_mode {
            JsVal::str(CHEAT_FACTOR_VERSION)
        } else {
            match &self.deps.llm_version {
                Some(v) => JsVal::String(v.clone()),
                None => JsVal::Null,
            }
        }
    }
    pub fn version_key_str(&self) -> String {
        if self.cfg.factor_mode {
            CHEAT_FACTOR_VERSION.to_string()
        } else {
            match &self.deps.llm_version {
                Some(v) => v.clone(),
                None => "null".to_string(),
            }
        }
    }
    pub fn now(&self) -> f64 {
        match &self.deps.now {
            Some(f) => f(),
            None => 0.0,
        }
    }
    pub fn log(&mut self, level: &str, msg: &str) {
        if let Some(lg) = self.deps.logger.as_mut() {
            lg(level, &format!(" CheatCheck {}", msg));
        }
    }
    pub fn sleep_ms(&mut self, ms: f64) {
        match &mut self.deps.sleep {
            Some(s) => s.sleep_ms(ms),
            None => {
                // no sink: no wall-clock sleep in pure path
            }
        }
    }
    pub fn pull_ticks_source_present(&self) -> bool {
        self.deps.pull_ticks.is_some()
    }
    pub fn wait_idle_present(&self) -> bool {
        self.deps.wait_idle.is_some()
    }
    pub fn db_present(&self) -> bool {
        self.deps.db.is_some()
    }
    pub fn _debug_number_to_fixed(v: &JsVal, d: u32) -> Result<f64, JsThrowError> {
        js_to_fixed_expr(v, d, "x")
    }
}
