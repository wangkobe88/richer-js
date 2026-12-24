//! M3 cheat-analysis service core (v2 factor mode + active I/O pure core).
//!
//! Scope: `CheatCheckService` config/factor gate/AF prebuilt+chain/pull/
//! shadowAudit/normalizeMeta/loadCreateMeta/writeRow, exemption pure logic,
//! pure M5 engine hooks (`_actFrontGateEvaluate` / `_cheatGateFactorEvaluate` /
//! `_cheatBurstForBp`) and FA cheat projection helpers. Jev v1 state machine is
//! intentionally not migrated (Gate 0).

pub mod af_compat;
pub mod contract;
pub mod exemptions;
pub mod fa_projection;
pub mod pull;
pub mod types;

use richer_strategy::JsVal;

use crate::buy_point::gate_layer::cheat_gate_info;
use crate::cheat_grade::{grade_observation, levels_from_observation};
use crate::cheat_result_mapper::{
    build_observation, EXT_PHENOMENON_IDS, PHENOMENON_IDS,
};
use crate::engine_contract::JsThrowError;
use crate::jsutil::{is_num, js_lt, prop};
use crate::sell_side::stall_restart::evaluate_stall_restart_val;

pub use af_compat::act_front_route;
use af_compat::{
    judge_act_front_factor, judge_act_front_factor_full, ACT_JUDGE_VERSION,
};
pub use exemptions::{
    apply_activity_exempt, exempt_denied_reason, is_activity_exempt, is_cheat_burst_exempt,
    is_cheat_exempt_eligible, is_stall_burst_exempt,
};
pub use types::*;

fn is_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

fn nullish(v: &JsVal, fallback: JsVal) -> JsVal {
    match v {
        JsVal::Null | JsVal::Undefined => fallback,
        other => other.clone(),
    }
}

fn truthy_or_null(v: &JsVal) -> JsVal {
    if v.js_truthy() { v.clone() } else { JsVal::Null }
}

/// Build a JsVal `{hit, legs, fail}` from typed stall-restart evaluation.
pub fn stall_restart_jsval(derived: &JsVal) -> (bool, JsVal) {
    let (hit, legs, fail) = evaluate_stall_restart_val(derived);
    let legs_v = JsVal::object_from(legs);
    let fail_v = JsVal::array(fail.into_iter().map(JsVal::String).collect());
    (
        hit,
        JsVal::object_pairs([
            ("hit", JsVal::Bool(hit)),
            ("legs", legs_v),
            ("fail", fail_v),
        ]),
    )
}

/// Default CF1 factor cheat judge (`judgeCheatFactor()` with no snapshot/opts).
pub fn judge_cheat_factor_default() -> Result<JsVal, String> {
    let ph = JsVal::object_from(
        PHENOMENON_IDS
            .iter()
            .map(|id| ((*id).to_string(), JsVal::Null))
            .collect(),
    );
    let ext = JsVal::object_from(
        EXT_PHENOMENON_IDS
            .iter()
            .map(|id| ((*id).to_string(), JsVal::Null))
            .collect(),
    );
    let obs = JsVal::object_pairs([
        ("phenomena", ph),
        ("extLevels", ext),
        ("activityLevel", JsVal::Null),
        ("bundledDominance", JsVal::Null),
        ("anchors", JsVal::object()),
    ]);
    let empty_extras = JsVal::object();
    let graded = grade_observation(&obs, &empty_extras).map_err(|e| e.message)?;
    let lv = levels_from_observation(&obs, &empty_extras);
    Ok(JsVal::object_pairs([
        ("status", JsVal::str("analyzed")),
        ("grade", prop(&graded, "grade")),
        ("reasons", prop(&graded, "reasons")),
        ("levels", prop(&lv, "levels")),
        ("buckets", prop(&lv, "buckets")),
        ("anchors", prop(&lv, "anchors")),
        ("model", JsVal::str(factor_model(CHEAT_FACTOR_VERSION))),
    ]))
}

/// `judgeCheatFactor(snapshot = null, opts = {})` (CF1; ruleset diff only).
pub fn judge_cheat_factor(_snapshot: &JsVal, opts: &JsVal) -> Result<JsVal, String> {
    let ph = JsVal::object_from(
        PHENOMENON_IDS
            .iter()
            .map(|id| ((*id).to_string(), JsVal::Null))
            .collect(),
    );
    let ext = JsVal::object_from(
        EXT_PHENOMENON_IDS
            .iter()
            .map(|id| ((*id).to_string(), JsVal::Null))
            .collect(),
    );
    let obs = JsVal::object_pairs([
        ("phenomena", ph),
        ("extLevels", ext),
        ("activityLevel", JsVal::Null),
        ("bundledDominance", JsVal::Null),
        ("anchors", JsVal::object()),
    ]);
    let graded = grade_observation(&obs, &JsVal::object()).map_err(|e| e.message)?;
    let ruleset_raw = prop(opts, "ruleset");
    let ruleset_known = match &ruleset_raw {
        JsVal::String(s) => crate::cheat_grade::CHEAT_RULESET_IDS.contains(&s.as_str()),
        _ => false,
    };
    let ruleset = if ruleset_known {
        match &ruleset_raw {
            JsVal::String(s) => s.clone(),
            _ => "g23".to_string(),
        }
    } else {
        "g23".to_string()
    };
    let gate_graded = if ruleset == "g23" {
        graded.clone()
    } else {
        let mut ex = JsVal::object_pairs([("ruleset", JsVal::String(ruleset.clone()))]);
        let _ = &mut ex;
        grade_observation(&obs, &ex).map_err(|e| e.message)?
    };
    let lv = levels_from_observation(&obs, &JsVal::object());
    let mut entries: Vec<(String, JsVal)> = vec![
        ("status".to_string(), JsVal::str("analyzed")),
        ("grade".to_string(), prop(&gate_graded, "grade")),
        ("reasons".to_string(), prop(&gate_graded, "reasons")),
    ];
    let differs = !prop(&gate_graded, "grade").js_strict_eq(&prop(&graded, "grade"))
        || !prop(&gate_graded, "version").js_strict_eq(&prop(&graded, "version"));
    if differs {
        entries.push(("rawGrade".to_string(), prop(&graded, "grade")));
        entries.push(("ruleset".to_string(), JsVal::String(ruleset)));
    }
    entries.push(("levels".to_string(), prop(&lv, "levels")));
    entries.push(("buckets".to_string(), prop(&lv, "buckets")));
    entries.push(("anchors".to_string(), prop(&lv, "anchors")));
    entries.push((
        "model".to_string(),
        JsVal::str(factor_model(CHEAT_FACTOR_VERSION)),
    ));
    Ok(JsVal::object_from(entries))
}

pub struct PulledActFront {
    pub snapshot: JsVal,
    pub stage_cold: bool,
    pub stage_ath_vs_launch_pct: JsVal,
    pub stall_restart_hit: bool,
    pub stall_restart: JsVal,
}

pub enum ActFrontPullOutcome {
    Pulled(PulledActFront),
    Short(JsVal),
}

impl CheatCheckService {
    /// `gateBuyPoint(tokenAddress, tokenMeta = {}, context = {}, opts = {})`.
    /// Only the v2 factor path is implemented; Jev v1 state machine excluded.
    pub fn gate_buy_point(
        &mut self,
        token_address: &JsVal,
        _token_meta: &JsVal,
        _context: &JsVal,
        _opts: &JsVal,
    ) -> JsVal {
        if !self.enabled() {
            return JsVal::object_pairs([("status", JsVal::str("disabled"))]);
        }
        let token = token_address
            .js_truthy()
            .then(|| token_address.js_to_string().to_lowercase())
            .unwrap_or_default();
        if token.is_empty() {
            return JsVal::object_pairs([("status", JsVal::str("invalid_token"))]);
        }
        self.stats.gate_noted += 1;
        if self.factor_mode() {
            return self.factor_gate();
        }
        // Jev v1 not migrated (Gate 0): fail-open shape without grade.
        JsVal::object_pairs([
            ("status", JsVal::str("fail")),
            ("reason", JsVal::str("jev_v1_not_migrated")),
        ])
    }

    /// `_factorGate()`.
    pub fn factor_gate(&mut self) -> JsVal {
        let judged = match self.deps.factor_judge.as_mut() {
            Some(f) => f().map_err(|m| m),
            None => judge_cheat_factor_default(),
        };
        match judged {
            Ok(v) => {
                self.stats.factor_judged += 1;
                let grade = prop(&v, "grade");
                if is_str(&grade, "cheat")
                    || is_str(&grade, "unhealthy")
                    || is_str(&grade, "healthy")
                {
                    self.stats.gate_graded += 1;
                }
                v
            }
            Err(msg) => {
                self.stats.factor_errors += 1;
                self.log(
                    "warn",
                    &format!("因子代作弊门判定异常（fail-open 放行） | {}", msg),
                );
                JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::str("factor_error")),
                ])
            }
        }
    }

    /// `evaluateActFront(tokenAddress, tokenMeta = {}, context = {}, opts = {})`.
    pub fn evaluate_act_front(
        &mut self,
        token_address: &JsVal,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> JsVal {
        if !self.enabled() {
            return JsVal::object_pairs([("status", JsVal::str("disabled"))]);
        }
        let token = token_address
            .js_truthy()
            .then(|| token_address.js_to_string().to_lowercase())
            .unwrap_or_default();
        if token.is_empty() {
            return JsVal::object_pairs([("status", JsVal::str("invalid_token"))]);
        }
        self.stats.act_front_noted += 1;
        if self.factor_mode() {
            self.stats.act_front_factor_judged += 1;
            let prebuilt = prop(opts, "prebuilt");
            if prebuilt.js_truthy() && matches!(prop(&prebuilt, "ok"), JsVal::Bool(true)) {
                return self.act_front_factor_from_prebuilt(&prebuilt);
            }
            return self.act_front_factor_chain(&token, token_meta, context, opts);
        }
        JsVal::object_pairs([
            ("status", JsVal::str("fail")),
            ("reason", JsVal::str("jev_v1_not_migrated")),
        ])
    }

    /// `_actFrontFactorFromPrebuilt(prebuilt)`.
    pub fn act_front_factor_from_prebuilt(&mut self, prebuilt: &JsVal) -> JsVal {
        let outcome = (|| -> Result<JsVal, String> {
            let pull_v = prop(prebuilt, "pull");
            let anchor_count = prop(&pull_v, "anchorTickCount");
            if js_lt(&anchor_count, &JsVal::Number(self.cfg.min_ticks)) {
                self.stats.skipped_insufficient_ticks += 1;
                self.stats.act_front_routed.fail_open += 1;
                return Ok(JsVal::object_pairs([
                    ("status", JsVal::str("insufficient_ticks")),
                    ("anchorTickCount", anchor_count),
                ]));
            }
            let snapshot_v = prop(prebuilt, "snapshot");
            let derived = if snapshot_v.js_truthy() {
                truthy_or_null(&prop(&snapshot_v, "cheatDerived"))
            } else {
                JsVal::Null
            };
            if !derived.js_truthy() {
                self.stats.act_front_routed.fail_open += 1;
                return Ok(JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::str("no_cheat_derived")),
                ]));
            }
            let wrapper = JsVal::object_pairs([("derived", derived.clone())]);
            let j = match self.deps.act_front_judge_full.as_mut() {
                Some(f) => f(&wrapper).map_err(|m| m)?,
                None => judge_act_front_factor_full(&wrapper),
            };
            let ath_val = prop(&derived, "athVsLaunchPct");
            let ath_js_num = match &ath_val {
                JsVal::Number(n) => Some(*n),
                _ => None,
            };
            let stage_cold = self.cfg.gate_act_stage_cold
                && richer_core::fa_shared_constants::is_cold_stage(ath_js_num);
            let (sr_hit, sr_val) = stall_restart_jsval(&derived);
            let act = prop(&j, "act");
            let sbw = prop(&j, "sbw");
            let wash = prop(&j, "wash");
            let path = act_front_route(
                &act,
                &JsVal::Bool(is_str(&sbw, "burst")),
                &wash,
                &JsVal::Bool(stage_cold),
                &JsVal::Bool(is_str(&act, "low") && sr_hit),
            );
            self.stats.act_front_routed.bump(path);
            let mut entries: Vec<(String, JsVal)> = vec![
                ("status".to_string(), JsVal::str("assessed")),
                ("act".to_string(), act.clone()),
                ("sbw".to_string(), sbw),
                ("wash".to_string(), wash),
                ("path".to_string(), JsVal::str(path)),
                ("version".to_string(), JsVal::str(ACT_JUDGE_VERSION)),
                ("model".to_string(), prop(&j, "model")),
                ("arm".to_string(), nullish(&prop(&j, "arm"), JsVal::Null)),
                ("trace".to_string(), nullish(&prop(&j, "trace"), JsVal::Null)),
            ];
            if self.cfg.gate_act_stage_cold {
                entries.push(("stageCold".to_string(), JsVal::Bool(stage_cold)));
                entries.push((
                    "athVsLaunchPct".to_string(),
                    if ath_js_num.is_some() { ath_val } else { JsVal::Null },
                ));
            }
            if is_str(&act, "low") {
                entries.push(("stallRestart".to_string(), sr_val));
            }
            Ok(JsVal::object_from(entries))
        })();
        match outcome {
            Ok(v) => v,
            Err(msg) => {
                self.stats.errors += 1;
                self.log("warn", &format!("AF 因子链（统一门层）异常 | {}", msg));
                self.stats.act_front_routed.fail_open += 1;
                JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::String(msg)),
                ])
            }
        }
    }

    /// `_actFrontFactorChain(token, tokenMeta, context, opts)`.
    pub fn act_front_factor_chain(
        &mut self,
        token: &str,
        token_meta: &JsVal,
        _context: &JsVal,
        opts: &JsVal,
    ) -> JsVal {
        let outcome = (|| -> Result<JsVal, String> {
            let pulled = match self.act_front_pull(token, token_meta, opts) {
                Ok(ActFrontPullOutcome::Pulled(p)) => p,
                Ok(ActFrontPullOutcome::Short(v)) => return Ok(v),
                Err(e) => return Err(e.message),
            };
            let snapshot = pulled.snapshot.clone();
            let j = match self.deps.act_front_judge.as_mut() {
                Some(f) => f(&snapshot).map_err(|m| m)?,
                None => judge_act_front_factor(&snapshot),
            };
            let act = prop(&j, "act");
            let sbw = prop(&j, "sbw");
            let wash = prop(&j, "wash");
            let path = act_front_route(
                &act,
                &JsVal::Bool(is_str(&sbw, "burst")),
                &wash,
                &JsVal::Bool(pulled.stage_cold),
                &JsVal::Bool(is_str(&act, "low") && pulled.stall_restart_hit),
            );
            self.stats.act_front_routed.bump(path);
            let mut entries: Vec<(String, JsVal)> = vec![
                ("status".to_string(), JsVal::str("assessed")),
                ("act".to_string(), act.clone()),
                ("sbw".to_string(), sbw),
                ("wash".to_string(), wash),
                ("path".to_string(), JsVal::str(path)),
                ("version".to_string(), JsVal::str(ACT_JUDGE_VERSION)),
                ("model".to_string(), prop(&j, "model")),
            ];
            if self.cfg.gate_act_stage_cold {
                entries.push(("stageCold".to_string(), JsVal::Bool(pulled.stage_cold)));
                entries.push((
                    "athVsLaunchPct".to_string(),
                    pulled.stage_ath_vs_launch_pct.clone(),
                ));
            }
            if is_str(&act, "low") {
                entries.push(("stallRestart".to_string(), pulled.stall_restart.clone()));
            }
            Ok(JsVal::object_from(entries))
        })();
        match outcome {
            Ok(v) => v,
            Err(msg) => {
                self.stats.errors += 1;
                self.log("warn", &format!("AF 因子链异常 | {} {}", token, msg));
                self.stats.act_front_routed.fail_open += 1;
                JsVal::object_pairs([
                    ("status", JsVal::str("fail")),
                    ("reason", JsVal::String(msg)),
                ])
            }
        }
    }

    /// `_actFrontPull(token, tokenMeta, context, opts)`.
    pub fn act_front_pull(
        &mut self,
        token: &str,
        token_meta: &JsVal,
        opts: &JsVal,
    ) -> Result<ActFrontPullOutcome, JsThrowError> {
        // 1) settle (waitIdle race cap / fixed sleep)
        let settle_delay = self.cfg.settle_delay_ms;
        if self.deps.wait_idle.is_some() && settle_delay > 0.0 {
            let ready = match self.deps.wait_idle.as_mut() {
                Some(w) => w.wait_idle(token),
                None => true,
            };
            if !ready {
                self.sleep_ms(settle_delay);
            }
            if !self.pull_ticks_source_present() {
                let flush = self.cfg.settle_flush_ms;
                self.sleep_ms(flush);
            }
        } else if settle_delay > 0.0 {
            self.sleep_ms(settle_delay);
        }
        // 2) fail cooldown
        let fail_until = *self.fail_until.get(token).unwrap_or(&0.0);
        if self.now() < fail_until {
            self.stats.cooldown_skipped += 1;
            self.stats.act_front_routed.fail_open += 1;
            return Ok(ActFrontPullOutcome::Short(JsVal::object_pairs([
                ("status", JsVal::str("fail")),
                ("reason", JsVal::str("cooldown")),
            ])));
        }
        // 3) pull ticks + minTicks pre-gate
        let anchor_ms = match prop(opts, "anchorMs") {
            JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
            _ => None,
        };
        let pull = match self.pull_ticks(token, anchor_ms) {
            Ok(v) => v,
            Err(e) => return Err(e),
        };
        let anchor_count = prop(&pull, "anchorTickCount");
        if js_lt(&anchor_count, &JsVal::Number(self.cfg.min_ticks)) {
            self.stats.skipped_insufficient_ticks += 1;
            self.stats.act_front_routed.fail_open += 1;
            return Ok(ActFrontPullOutcome::Short(JsVal::object_pairs([
                ("status", JsVal::str("insufficient_ticks")),
                ("anchorTickCount", anchor_count),
            ])));
        }
        // 4) snapshot + stageCold / stallRestart
        let create_meta = self.load_create_meta(token);
        let meta = self.normalize_meta_op(token, token_meta, &pull, &create_meta)?;
        let snap_opts = JsVal::object_pairs([
            ("capped", prop(&pull, "capped")),
            ("anchorTickCount", anchor_count.clone()),
        ]);
        let rows = prop(&pull, "rows");
        let snapshot = crate::cheat_snapshot::try_build_snapshot_from_rows(&rows, &meta, &snap_opts)
            .map_err(|e| JsThrowError {
                name: e.name,
                message: e.message,
            })?;
        let derived = prop(&snapshot, "derived");
        let stage_ath_v = prop(&derived, "athVsLaunchPct");
        let stage_ath = match &stage_ath_v {
            JsVal::Number(n) => JsVal::Number(*n),
            _ => JsVal::Null,
        };
        let stage_ath_opt = match &stage_ath {
            JsVal::Number(n) => Some(*n),
            _ => None,
        };
        let stage_cold = self.cfg.gate_act_stage_cold
            && richer_core::fa_shared_constants::is_cold_stage(stage_ath_opt);
        let (sr_hit, sr_val) = stall_restart_jsval(&derived);
        Ok(ActFrontPullOutcome::Pulled(PulledActFront {
            snapshot,
            stage_cold,
            stage_ath_vs_launch_pct: stage_ath,
            stall_restart_hit: sr_hit,
            stall_restart: sr_val,
        }))
    }
}

/// `_cheatBurstForBp(cheatInfo)`.
pub fn cheat_burst_for_bp(cheat_info: &JsVal) -> JsVal {
    if !cheat_info.js_truthy() {
        return JsVal::Null;
    }
    let levels = prop(cheat_info, "levels");
    if !levels.js_truthy() {
        return JsVal::Null;
    }
    if !matches!(prop(&levels, "stallBurstWave"), JsVal::Number(n) if n == 1.0) {
        return JsVal::Null;
    }
    let an = prop(cheat_info, "anchors");
    let an = if an.js_truthy() { an } else { JsVal::object() };
    let n = |k: &str| nullish(&prop(&an, k), JsVal::Null);
    JsVal::object_pairs([
        ("source", JsVal::str("cheat")),
        ("sbw", JsVal::Number(1.0)),
        ("maxGapSec", n("burstMaxGapSec")),
        ("waveBuyBnb", n("burstWaveBuyBnb")),
        ("waveWallets", n("burstWaveWallets")),
        ("exitVsLaunchPct", n("burstExitVsLaunchPct")),
        ("lastGapSec", n("burstLastGapSec")),
        ("exitWaveBuyBnb", n("burstExitWaveBuyBnb")),
        ("exitWaveWallets", n("burstExitWaveWallets")),
        ("secSinceWaveEnd", n("burstSecSinceWaveEnd")),
        ("waveWalletNetBnb", n("burstWaveWalletNetBnb")),
        ("waveSellBackPct", n("burstWaveSellBackPct")),
        ("waveWalletAvgBnb", n("burstWaveWalletAvgBnb")),
        ("waveWalletMedianBnb", n("burstWaveWalletMedianBnb")),
    ])
}

// ───────────────────────── M5 engine hook contracts (pure) ─────────────────────────

pub trait EngineHookSink {
    fn update_signal_metadata(&mut self, signal_id: &JsVal, meta: JsVal) -> Result<(), String>;
    fn update_signal_status(
        &mut self,
        signal_id: &JsVal,
        status: &str,
        info: JsVal,
    ) -> Result<(), String>;
}

pub trait ActFrontGateService {
    fn enabled(&self) -> bool;
    fn factor_mode(&self) -> bool;
    fn evaluate_act_front(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String>;
}

impl ActFrontGateService for CheatCheckService {
    fn enabled(&self) -> bool {
        CheatCheckService::enabled(self)
    }
    fn factor_mode(&self) -> bool {
        CheatCheckService::factor_mode(self)
    }
    fn evaluate_act_front(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        Ok(CheatCheckService::evaluate_act_front(
            self,
            &JsVal::String(token_address.to_string()),
            token_meta,
            context,
            opts,
        ))
    }
}

pub trait CheatFactorGateService {
    fn gate_buy_point(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String>;
}

impl CheatFactorGateService for CheatCheckService {
    fn gate_buy_point(
        &mut self,
        token_address: &str,
        token_meta: &JsVal,
        context: &JsVal,
        opts: &JsVal,
    ) -> Result<JsVal, String> {
        Ok(CheatCheckService::gate_buy_point(
            self,
            &JsVal::String(token_address.to_string()),
            token_meta,
            context,
            opts,
        ))
    }
}

/// M5 contract: `AbstractTradingEngine._actFrontGateEvaluate`.
#[allow(clippy::too_many_arguments)]
pub fn act_front_gate_evaluate(
    token_address: &str,
    token: &JsVal,
    fa_state: &JsVal,
    signal_id: &JsVal,
    ctx: &JsVal,
    act_front_gate_enabled: &JsVal,
    mut service: Option<&mut dyn ActFrontGateService>,
    experiment_id: &str,
    cheat_gate_await_ms: f64,
    sink: &mut dyn EngineHookSink,
    logger: &mut dyn FnMut(&str, &str),
) -> JsVal {
    let svc_present = match &service {
        Some(s) => s.enabled(),
        None => false,
    };
    if !matches!(act_front_gate_enabled, JsVal::Bool(true)) || !svc_present {
        return JsVal::object_pairs([
            ("pass", JsVal::Bool(true)),
            ("skipCheat", JsVal::Bool(false)),
            ("info", JsVal::Null),
        ]);
    }
    let policy = prop(ctx, "pointTypePolicy");
    if policy.js_truthy() && is_str(&prop(&policy, "actFront"), "pass") {
        let info = JsVal::object_pairs([
            ("status", JsVal::str("policy_pass")),
            ("policy", JsVal::str("actFront:pass")),
        ]);
        if signal_id.js_truthy() {
            let meta = JsVal::object_pairs([("actFrontGate", info.clone())]);
            if sink.update_signal_metadata(signal_id, meta).is_err() {
                logger("warn", "更新信号元数据失败");
            }
        }
        return JsVal::object_pairs([
            ("pass", JsVal::Bool(true)),
            ("skipCheat", JsVal::Bool(false)),
            ("info", info),
        ]);
    }
    let factor_af = service.as_ref().map(|s| s.factor_mode()).unwrap_or(false);
    let token_sym = prop(token, "symbol");
    let token_platform = prop(token, "platform");
    let fa_platform = if fa_state.js_truthy() {
        prop(fa_state, "platform")
    } else {
        JsVal::Undefined
    };
    let platform = if token_platform.js_truthy() {
        token_platform
    } else if fa_platform.js_truthy() {
        fa_platform
    } else {
        JsVal::Null
    };
    let created_ms = {
        let c = prop(token, "createdAt");
        if c.js_truthy() {
            JsVal::Number(c.js_to_number() * 1000.0)
        } else {
            JsVal::Null
        }
    };
    let total_supply = if fa_state.js_truthy() {
        nullish(&prop(fa_state, "totalSupply"), JsVal::Null)
    } else {
        JsVal::Null
    };
    let meta = JsVal::object_pairs([
        ("address", prop(token, "token")),
        ("symbol", truthy_or_null(&token_sym)),
        ("name", truthy_or_null(&prop(token, "name"))),
        ("platform", platform),
        ("createdAtMs", created_ms),
        ("creatorAddress", truthy_or_null(&prop(token, "creatorAddress"))),
        ("totalSupply", total_supply),
    ]);
    let context = JsVal::object_pairs([
        ("experimentId", JsVal::String(experiment_id.to_string())),
        ("signalId", signal_id.clone()),
    ]);
    let anchor_v = prop(ctx, "anchorMs");
    let has_anchor = matches!(&anchor_v, JsVal::Number(n) if n.is_finite() && *n > 0.0);
    let mut opts_entries: Vec<(String, JsVal)> = Vec::new();
    if !factor_af {
        opts_entries.push(("awaitMs".to_string(), JsVal::Number(cheat_gate_await_ms)));
    }
    if has_anchor {
        opts_entries.push(("anchorMs".to_string(), anchor_v));
    }
    let opts = JsVal::object_from(opts_entries);
    let res = match service.as_mut() {
        Some(s) => s.evaluate_act_front(token_address, &meta, &context, &opts),
        None => Err("service missing".to_string()),
    };
    let res = match res {
        Ok(v) => v,
        Err(msg) => {
            logger(
                "warn",
                &format!(
                    "前置活跃度门异常（fail-open 放行进 cheat） | {} {}",
                    if token_sym.js_truthy() {
                        token_sym.js_to_string()
                    } else {
                        token_address.chars().take(10).collect()
                    },
                    msg
                ),
            );
            return JsVal::object_pairs([
                ("pass", JsVal::Bool(true)),
                ("skipCheat", JsVal::Bool(false)),
                (
                    "info",
                    JsVal::object_pairs([
                        ("status", JsVal::str("error")),
                        ("reason", JsVal::String(msg)),
                    ]),
                ),
            ]);
        }
    };
    if signal_id.js_truthy() && res.js_truthy() {
        let meta_m = JsVal::object_pairs([("actFrontGate", res.clone())]);
        if sink.update_signal_metadata(signal_id, meta_m).is_err() {
            logger("warn", "更新信号元数据失败");
        }
    }
    let status = prop(&res, "status");
    let path = prop(&res, "path");
    if res.js_truthy()
        && is_str(&status, "assessed")
        && path.js_truthy()
        && (is_str(&path, "reject_low")
            || is_str(&path, "reject_ultra")
            || is_str(&path, "reject_wash"))
    {
        let path_s = path.js_to_string();
        let reason = format!("act_front_{}", path_s.replacen("reject_", "", 1));
        let act_s = prop(&res, "act").js_to_string();
        let s = if status_string_truthy(&path) {
            // log line (best-effort)
            logger(
                "info",
                &format!(
                    "前置活跃度门拒买 | {} act={} sbw={} wash={} path={}",
                    if token_sym.js_truthy() {
                        token_sym.js_to_string()
                    } else {
                        token_address.chars().take(10).collect()
                    },
                    act_s,
                    prop(&res, "sbw").js_to_string(),
                    prop(&res, "wash").js_to_string(),
                    path_s
                ),
            );
            path
        } else {
            path
        };
        let _ = s;
        let info = JsVal::object_pairs([
            (
                "message",
                JsVal::String(format!(
                    "活跃度前置门拒买: {}（act={}）",
                    path_s, act_s
                )),
            ),
            ("reason", JsVal::String(reason.clone())),
        ]);
        let _ = sink.update_signal_status(signal_id, "failed", info);
        return JsVal::object_pairs([
            ("pass", JsVal::Bool(false)),
            (
                "reason",
                JsVal::String(format!("活跃度前置门拒买（{}）", reason)),
            ),
            ("info", res),
        ]);
    }
    let skip = res.js_truthy()
        && is_str(&status, "assessed")
        && (is_str(&path, "burst_exempt")
            || is_str(&path, "restart_exempt")
            || is_str(&path, "high_skip"));
    JsVal::object_pairs([
        ("pass", JsVal::Bool(true)),
        ("skipCheat", JsVal::Bool(skip)),
        ("info", res),
    ])
}

fn status_string_truthy(v: &JsVal) -> bool {
    v.js_truthy()
}

/// M5 contract: `AbstractTradingEngine._cheatGateFactorEvaluate`.
pub fn cheat_gate_factor_evaluate(
    token_address: &str,
    token: &JsVal,
    signal_id: &JsVal,
    service: &mut dyn CheatFactorGateService,
    experiment_id: &str,
    sink: &mut dyn EngineHookSink,
    logger: &mut dyn FnMut(&str, &str),
) -> JsVal {
    let token_meta = JsVal::object();
    let context = JsVal::object_pairs([
        ("experimentId", JsVal::String(experiment_id.to_string())),
        ("signalId", signal_id.clone()),
    ]);
    let opts = JsVal::object();
    let res = match service.gate_buy_point(token_address, &token_meta, &context, &opts) {
        Ok(v) => v,
        Err(e) => {
            logger(
                "warn",
                &format!(
                    "作弊门异常放行 | {} {}",
                    if prop(token, "symbol").js_truthy() {
                        prop(token, "symbol").js_to_string()
                    } else {
                        token_address.chars().take(10).collect()
                    },
                    e
                ),
            );
            return JsVal::object_pairs([
                ("pass", JsVal::Bool(true)),
                (
                    "info",
                    JsVal::object_pairs([
                        ("status", JsVal::str("error")),
                        ("reason", JsVal::String(e)),
                    ]),
                ),
            ]);
        }
    };
    let grade = prop(&res, "grade");
    if !res.js_truthy() || !grade.js_truthy() {
        let info = if res.js_truthy() {
            res
        } else {
            JsVal::object_pairs([("status", JsVal::str("unknown"))])
        };
        return JsVal::object_pairs([("pass", JsVal::Bool(true)), ("info", info)]);
    }
    if is_str(&grade, "cheat") || is_str(&grade, "unhealthy") {
        let grade_s = grade.js_to_string();
        let reasons = prop(&res, "reasons");
        let reason_codes: Vec<String> = match &reasons {
            JsVal::Array(items) => items
                .iter()
                .map(|r| match prop(r, "code") {
                    JsVal::Null | JsVal::Undefined => String::new(),
                    other => other.js_to_string(),
                })
                .collect(),
            _ => Vec::new(),
        };
        let codes = reason_codes.join(",");
        if signal_id.js_truthy() {
            let meta = JsVal::object_pairs([("cheatCheck", cheat_gate_info(&res))]);
            let _ = sink.update_signal_metadata(signal_id, meta);
            let info = JsVal::object_pairs([
                (
                    "message",
                    JsVal::String(format!("作弊门拒买: {} [{}]", grade_s, codes)),
                ),
                ("reason", JsVal::String(format!("cheat_gate_{}", grade_s))),
            ]);
            let _ = sink.update_signal_status(signal_id, "failed", info);
        }
        return JsVal::object_pairs([
            ("pass", JsVal::Bool(false)),
            (
                "reason",
                JsVal::String(format!("作弊门拒买（{} [{}]）", grade_s, codes)),
            ),
        ]);
    }
    JsVal::object_pairs([
        ("pass", JsVal::Bool(true)),
        ("info", cheat_gate_info(&res)),
    ])
}

/// Re-export pure result mapper for service consumers.
pub fn build_service_observation(answers: &JsVal, anchors: &JsVal) -> Result<JsVal, JsThrowError> {
    build_observation(answers, anchors)
}

pub fn _util_is_num(v: &JsVal) -> bool {
    is_num(v)
}
