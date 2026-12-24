//! Hard exits: firstBlock / noBuy / slamNoCover / postFillWash / postFillRtWave /
//! engine stop-loss legs + sell-leg strategy constructors + exit-kind classifier
//! (abstract-engine-mechanisms.md §6.5, §6.6, §13.1).
//!
//! Shared with M2 (frozen path `richer-engine::abstract::hard_exit`). Reads FA state
//! through `HardExitView` (implemented by `FactorAggregator` in production, fake in
//! tests). Constants are single-source-of-truth mirrors of
//! `FourMemeFactorAggregator.js` static properties — never hardcode inline.

use crate::js_format::{js_or_zero_number, js_to_fixed};
use richer_analysis::jsutil::leg_condition_text;
use richer_analysis::sell_side::profit_lock_exit::is_profit_lock_exit_condition;
use richer_core::fa_shared_constants::{is_market_maker_buy_type, MARKET_MAKER_BUY_TYPES};
use richer_fa::types::{
    EntryPremise, FirstBlockExit, PostFillBuyStats, PostFillRtWaveStats, PostFillWashStats, SlamHit,
};
use richer_strategy::strategy::value::JsVal;

// ───────────────────────────── FA single-truth constants ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FirstBlockBuyerExitDowntrend {
    pub min_leg_sec: f64,
    pub min_depth_pct: f64,
    pub max_chg3_pct: f64,
}

pub const FIRST_BLOCK_BUYER_EXIT_DOWNTREND: FirstBlockBuyerExitDowntrend =
    FirstBlockBuyerExitDowntrend {
        min_leg_sec: 1.0,
        min_depth_pct: 5.0,
        max_chg3_pct: 0.0,
    };

pub const MM_NO_BUY_EXIT_MIN_WAIT_MS: f64 = 5000.0;
pub const MM_NO_BUY_EXIT_WINDOW_MS: f64 = 8000.0;
pub const MM_NO_BUY_EXIT_MAX_BUY_BNB: f64 = 0.02;

/// Reuse FA owner constant (single source in `richer-fa::position`).
pub const SLAM_NO_COVER_MAX_TOKEN_AGE_SEC: f64 = richer_fa::position::SLAM_MAX_TOKEN_AGE_SEC;

/// 10-entry slam exit type list (B6 exact; includes legacy `market_maker_low_pit`
/// and the 4 `mm_early_sellpoint_*` variants).
pub const SLAM_NO_COVER_TYPES: [&str; 10] = [
    "mm_early_confirm",
    "market_maker_regular_pit",
    "market_maker_rhythm_pit",
    "market_maker_low_pit",
    "mm_early_sellpoint_block",
    "mm_early_sellpoint_famous",
    "mm_early_sellpoint_peakcap",
    "mm_early_sellpoint_effective_buy",
    "mm_early_absorption_rebound",
    "mm_early_sellpoint",
];

// NOTE (owner coordination B7): the following mirrors of FA static constants
// (`FourMemeFactorAggregator.{FIRST_BLOCK_BUYER_EXIT_DOWNTREND,MM_NO_BUY_EXIT,
// SLAM_NO_COVER_TYPES,POST_FILL_WASH_EXIT,POST_FILL_RT_WAVE_EXIT}`) are not yet
// exported by `richer-fa`; they are kept in this single engine location and
// registered for M1/FA owner export (then replaced by direct references).
pub const POST_FILL_WASH_MIN_PAIRS: f64 = 3.0;
pub const POST_FILL_WASH_MAX_PROFIT_PCT: f64 = 5.0;
pub const POST_FILL_RT_WAVE_MIN_COUNT: f64 = 4.0;
pub const POST_FILL_RT_WAVE_MAX_PROFIT_PCT: f64 = 5.0;
/// Reuse FA owner constant (`richer-fa::roundtrip`).
pub const POST_FILL_RT_WAVE_WINDOW_MS: f64 = richer_fa::roundtrip::POST_FILL_RT_WAVE_WINDOW_MS;

pub const STALL_SIGNATURE_FACTOR: &str = "idleSecSinceLastSubstantialTick";

// ───────────────────────────── factor readers ─────────────────────────────

fn js_factor_number(factors: &JsVal, key: &str) -> Option<f64> {
    match factors.prop(key) {
        JsVal::Number(n) if n.is_finite() => Some(n),
        _ => None,
    }
}

fn js_factor_string(factors: &JsVal, key: &str) -> Option<String> {
    match factors.prop(key) {
        JsVal::String(s) => Some(s),
        _ => None,
    }
}

// ───────────────────────────── FA view ─────────────────────────────

/// FA reads needed by hard exits (production impl wraps `richer_fa::FactorAggregator`,
/// tests use a scripted fake). `&mut self` because firstBlock stale-latch clearing
/// mutates FA state.
pub trait HardExitView {
    fn first_block_buyer_exit(&self, token: &str) -> Option<FirstBlockExit>;
    fn clear_first_block_buyer_exit(&mut self, token: &str);
    fn entry_premise(&self, token: &str) -> Option<EntryPremise>;
    fn post_fill_buy_stats(&self, token: &str) -> Option<PostFillBuyStats>;
    fn post_fill_wash_stats(&self, token: &str) -> Option<PostFillWashStats>;
    fn post_fill_rt_wave_stats(&self, token: &str, now_ms: Option<f64>) -> Option<PostFillRtWaveStats>;
    fn slam_no_cover_exit(&self, token: &str, now_ms: f64) -> Option<SlamHit>;
}

impl HardExitView for richer_fa::FactorAggregator {
    fn first_block_buyer_exit(&self, token: &str) -> Option<FirstBlockExit> {
        self.get_first_block_buyer_exit(token, None)
    }
    fn clear_first_block_buyer_exit(&mut self, token: &str) {
        self.clear_first_block_buyer_exit(token, None);
    }
    fn entry_premise(&self, token: &str) -> Option<EntryPremise> {
        self.get_entry_premise(token)
    }
    fn post_fill_buy_stats(&self, token: &str) -> Option<PostFillBuyStats> {
        self.get_post_fill_buy_stats(token, None)
    }
    fn post_fill_wash_stats(&self, token: &str) -> Option<PostFillWashStats> {
        self.get_post_fill_wash_stats(token, None)
    }
    fn post_fill_rt_wave_stats(&self, token: &str, now_ms: Option<f64>) -> Option<PostFillRtWaveStats> {
        let now = match now_ms {
            Some(x) => richer_fa::types::JsOptF64::Number(x),
            None => richer_fa::types::JsOptF64::Null,
        };
        self.get_post_fill_rt_wave_stats(token, None, now)
    }
    fn slam_no_cover_exit(&self, token: &str, now_ms: f64) -> Option<SlamHit> {
        self.get_slam_no_cover_exit(token, now_ms).ok().flatten()
    }
}

// ───────────────────────────── engine stop-loss legs (§6.6) ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StopLossKind {
    Price,
    Time,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StopLossHit {
    pub kind: StopLossKind,
    pub profit_percent: f64,
    pub hold_duration: Option<f64>,
}

/// `_stopLossHit(factors)`: price arm first (`profit <= priceStopPct` finite),
/// time arm (`hold > timeStopSec` strict > AND `profit <= 0` includes 0).
/// Missing/non-finite values never trigger.
pub fn stop_loss_hit(
    enabled: bool,
    price_stop_pct: Option<f64>,
    time_stop_sec: Option<f64>,
    factors: &JsVal,
) -> Option<StopLossHit> {
    if !enabled {
        return None;
    }
    let profit = js_factor_number(factors, "profitPercent");
    let hold = js_factor_number(factors, "realHoldDuration");
    if let (Some(pct), Some(profit)) = (price_stop_pct, profit) {
        if profit <= pct {
            return Some(StopLossHit {
                kind: StopLossKind::Price,
                profit_percent: profit,
                hold_duration: None,
            });
        }
    }
    if let (Some(sec), Some(hold), Some(profit)) = (time_stop_sec, hold, profit) {
        if hold > sec && profit <= 0.0 {
            return Some(StopLossHit {
                kind: StopLossKind::Time,
                profit_percent: profit,
                hold_duration: Some(hold),
            });
        }
    }
    None
}

// ───────────────────────────── hard exit hits (§6.5) ─────────────────────────────

/// `_firstBlockExitHit`: regular MM type only; downtrend confirmation
/// (`fallLegSec >= 1`, `fallLegDepthPct >= 5`, `chg3Pct < 0`); no downtrend →
/// clear stale latch and return None.
pub fn first_block_exit_hit(
    view: &mut dyn HardExitView,
    token: &str,
    factors: Option<&JsVal>,
    sell_hard_exits_enabled: bool,
) -> Option<FirstBlockExit> {
    if !sell_hard_exits_enabled {
        return None;
    }
    let f = factors?;
    if js_factor_string(f, "boughtByPointType").as_deref() != Some("market_maker_regular_pit") {
        return None;
    }
    let hit = view.first_block_buyer_exit(token)?;
    let dt = FIRST_BLOCK_BUYER_EXIT_DOWNTREND;
    let leg_sec = js_factor_number(f, "fallLegSec");
    let leg_depth = js_factor_number(f, "fallLegDepthPct");
    let chg3 = js_factor_number(f, "chg3Pct");
    let down_trend = match (leg_sec, leg_depth, chg3) {
        (Some(s), Some(d), Some(c)) => s >= dt.min_leg_sec && d >= dt.min_depth_pct && c < dt.max_chg3_pct,
        _ => false,
    };
    if !down_trend {
        view.clear_first_block_buyer_exit(token);
        return None;
    }
    Some(hit)
}

#[derive(Debug, Clone, PartialEq)]
pub struct NoBuyExitHit {
    pub elapsed_ms: f64,
    pub cum_buy_bnb: f64,
    pub anchor_ms: f64,
}

/// `_noBuyExitHit`: MM buy types; premise unconfirmed skipped; anchor finite;
/// elapsed in closed [5000, 8000]; `cumBuyBnb < 0.02` (strict).
pub fn no_buy_exit_hit(
    view: &dyn HardExitView,
    token: &str,
    factors: Option<&JsVal>,
    now_ms: f64,
    sell_hard_exits_enabled: bool,
) -> Option<NoBuyExitHit> {
    if !sell_hard_exits_enabled {
        return None;
    }
    let f = factors?;
    let ptype = js_factor_string(f, "boughtByPointType")?;
    if !is_market_maker_buy_type(&ptype) {
        return None;
    }
    if !now_ms.is_finite() {
        return None;
    }
    if let Some(premise) = view.entry_premise(token) {
        if !premise.confirmed {
            return None;
        }
    }
    let st = view.post_fill_buy_stats(token)?;
    if !st.anchor_ms.is_finite() {
        return None;
    }
    let elapsed_ms = now_ms - st.anchor_ms;
    if !(elapsed_ms >= MM_NO_BUY_EXIT_MIN_WAIT_MS && elapsed_ms <= MM_NO_BUY_EXIT_WINDOW_MS) {
        return None;
    }
    if !(st.cum_buy_bnb < MM_NO_BUY_EXIT_MAX_BUY_BNB) {
        return None;
    }
    Some(NoBuyExitHit {
        elapsed_ms,
        cum_buy_bnb: st.cum_buy_bnb,
        anchor_ms: st.anchor_ms,
    })
}

/// `_slamNoCoverExitHit`: 10-type list ∧ tokenAgeSec <= 30 → FA ring read.
pub fn slam_no_cover_exit_hit(
    view: &dyn HardExitView,
    token: &str,
    factors: Option<&JsVal>,
    now_ms: f64,
    sell_hard_exits_enabled: bool,
) -> Option<SlamHit> {
    if !sell_hard_exits_enabled {
        return None;
    }
    let f = factors?;
    let ptype = js_factor_string(f, "boughtByPointType")?;
    if !SLAM_NO_COVER_TYPES.iter().any(|t| *t == ptype) {
        return None;
    }
    let age = js_factor_number(f, "tokenAgeSec")?;
    if !(age <= SLAM_NO_COVER_MAX_TOKEN_AGE_SEC) {
        return None;
    }
    view.slam_no_cover_exit(token, now_ms)
}

#[derive(Debug, Clone, PartialEq)]
pub struct PostFillWashExitHit {
    pub pair_count_delta: f64,
    pub anchor_ms: Option<f64>,
}

fn price_profit_ok(factors: &JsVal) -> Option<f64> {
    let buy_px = js_factor_number(factors, "buyPriceBnb")?;
    let cur_px = js_factor_number(factors, "currentPriceBnb")?;
    if !(buy_px > 0.0 && cur_px > 0.0) {
        return None;
    }
    js_factor_number(factors, "profitPercent")
}

/// `_postFillWashExitHit`: MM buy types; premise unconfirmed skipped;
/// pairCountDelta >= 3; buy/cur price finite > 0; profit finite and < 5%.
pub fn post_fill_wash_exit_hit(
    view: &dyn HardExitView,
    token: &str,
    factors: Option<&JsVal>,
    sell_hard_exits_enabled: bool,
) -> Option<PostFillWashExitHit> {
    if !sell_hard_exits_enabled {
        return None;
    }
    let f = factors?;
    let ptype = js_factor_string(f, "boughtByPointType")?;
    if !is_market_maker_buy_type(&ptype) {
        return None;
    }
    if let Some(premise) = view.entry_premise(token) {
        if !premise.confirmed {
            return None;
        }
    }
    let st = view.post_fill_wash_stats(token)?;
    if !(st.pair_count_delta >= POST_FILL_WASH_MIN_PAIRS) {
        return None;
    }
    let profit = price_profit_ok(f)?;
    if !(profit < POST_FILL_WASH_MAX_PROFIT_PCT) {
        return None;
    }
    Some(PostFillWashExitHit {
        pair_count_delta: st.pair_count_delta,
        anchor_ms: st.anchor_ms,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct PostFillRtWaveExitHit {
    pub rt_wave_max: f64,
    pub anchor_ms: f64,
}

/// `_postFillRtWaveExitHit`: MM buy types; premise unconfirmed skipped;
/// nowMs finite; rtWaveMax >= 4; prices finite > 0; profit finite < 5%.
pub fn post_fill_rt_wave_exit_hit(
    view: &dyn HardExitView,
    token: &str,
    factors: Option<&JsVal>,
    now_ms: f64,
    sell_hard_exits_enabled: bool,
) -> Option<PostFillRtWaveExitHit> {
    if !sell_hard_exits_enabled {
        return None;
    }
    let f = factors?;
    let ptype = js_factor_string(f, "boughtByPointType")?;
    if !is_market_maker_buy_type(&ptype) {
        return None;
    }
    if let Some(premise) = view.entry_premise(token) {
        if !premise.confirmed {
            return None;
        }
    }
    if !now_ms.is_finite() {
        return None;
    }
    let st = view.post_fill_rt_wave_stats(token, Some(now_ms))?;
    if !st.anchor_ms.is_finite() {
        return None;
    }
    if !((st.rt_wave_max as f64) >= POST_FILL_RT_WAVE_MIN_COUNT) {
        return None;
    }
    let profit = price_profit_ok(f)?;
    if !(profit < POST_FILL_RT_WAVE_MAX_PROFIT_PCT) {
        return None;
    }
    Some(PostFillRtWaveExitHit {
        rt_wave_max: st.rt_wave_max as f64,
        anchor_ms: st.anchor_ms,
    })
}

// ───────────────────────────── hard-exit strategy constructors ─────────────────────────────

/// `_emitSellSignal` equivalent-strategy shape (hard exits: no gate/debounce).
#[derive(Debug, Clone, PartialEq)]
pub struct HardExitStrategy {
    pub id: String,
    pub name: String,
    pub action: &'static str,
    pub sell_percentage: f64,
    pub cards: JsVal,
    pub bypass_debounce: bool,
    pub priority: f64,
    pub lock_token_after_sell: bool,
    pub max_executions: JsVal,
    pub cumulative_loss_lock_pct: JsVal,
    /// `emitMetadata` (externalTrailingExit only)
    pub emit_metadata: Option<JsVal>,
    /// Only on the strategy object (NOT emitted into signal metadata) — quirk parity.
    pub burst_cooldown_info: Option<JsVal>,
}

impl HardExitStrategy {
    fn base(id: &str, name: String) -> Self {
        Self {
            id: id.to_string(),
            name,
            action: "sell",
            sell_percentage: 1.0,
            cards: JsVal::String("all".to_string()),
            bypass_debounce: true,
            priority: 0.0,
            lock_token_after_sell: false,
            max_executions: JsVal::Null,
            cumulative_loss_lock_pct: JsVal::Null,
            emit_metadata: None,
            burst_cooldown_info: None,
        }
    }

    /// JS object shape (key order matches the JS literals).
    pub fn to_jsval(&self) -> JsVal {
        let mut entries = vec![
            ("id".to_string(), JsVal::String(self.id.clone())),
            ("name".to_string(), JsVal::String(self.name.clone())),
            ("action".to_string(), JsVal::String(self.action.to_string())),
            (
                "sellPercentage".to_string(),
                JsVal::Number(self.sell_percentage),
            ),
            ("cards".to_string(), self.cards.clone()),
            ("bypassDebounce".to_string(), JsVal::Bool(self.bypass_debounce)),
            ("priority".to_string(), JsVal::Number(self.priority)),
            (
                "lockTokenAfterSell".to_string(),
                JsVal::Bool(self.lock_token_after_sell),
            ),
            ("maxExecutions".to_string(), self.max_executions.clone()),
            (
                "cumulativeLossLockPct".to_string(),
                self.cumulative_loss_lock_pct.clone(),
            ),
        ];
        if let Some(meta) = &self.emit_metadata {
            entries.push(("emitMetadata".to_string(), meta.clone()));
        }
        if let Some(bc) = &self.burst_cooldown_info {
            entries.push(("burstCooldownInfo".to_string(), bc.clone()));
        }
        JsVal::object_from(entries)
    }
}

pub fn first_block_exit_strategy() -> HardExitStrategy {
    HardExitStrategy::base("firstBlockExit", "首块买入钱包清仓离场".to_string())
}

fn no_buy_desc(elapsed_ms: f64, cum_buy_bnb: f64) -> String {
    format!(
        "成交后 {}s 累计外部买 {}B",
        js_to_fixed(elapsed_ms / 1000.0, 1),
        // JS `Number(h.cumBuyBnb || 0).toFixed(3)` — NaN/0 falsy → 0.000
        js_to_fixed(js_or_zero_number(cum_buy_bnb), 3)
    )
}

pub fn no_buy_exit_strategy(hit: Option<&NoBuyExitHit>, stats_elapsed: Option<f64>, stats_cum: Option<f64>) -> HardExitStrategy {
    let desc = match hit {
        Some(h) if h.elapsed_ms.is_finite() => no_buy_desc(h.elapsed_ms, h.cum_buy_bnb),
        Some(_) => "成交后无新买盘".to_string(),
        None => match stats_elapsed {
            Some(elapsed) if elapsed.is_finite() => {
                no_buy_desc(elapsed, stats_cum.unwrap_or(0.0))
            }
            _ => "成交后无新买盘".to_string(),
        },
    };
    HardExitStrategy::base("noBuyExit", format!("做市币无新买盘离场({})", desc))
}

pub fn slam_no_cover_exit_strategy(hit: Option<&SlamHit>) -> HardExitStrategy {
    let desc = match hit {
        Some(h) if h.sell_bnb.is_finite() => format!(
            "砸{}B/跌{}%/承接{}%",
            js_to_fixed(h.sell_bnb, 2),
            js_to_fixed(h.drop_pct.abs(), 1),
            js_to_fixed(h.cover * 100.0, 0)
        ),
        _ => "单块砸盘无承接".to_string(),
    };
    HardExitStrategy::base("slamNoCoverExit", format!("早期做市单块砸盘无承接离场({})", desc))
}

pub fn post_fill_wash_exit_strategy(hit: Option<&PostFillWashExitHit>, stats_delta: Option<f64>) -> HardExitStrategy {
    let desc = match hit {
        Some(h) if h.pair_count_delta.is_finite() => {
            format!("成交后同额对倒 {} 对", js_number_display(h.pair_count_delta))
        }
        Some(_) => "成交后同额对倒".to_string(),
        None => match stats_delta {
            Some(d) if d.is_finite() => format!("成交后同额对倒 {} 对", js_number_display(d)),
            _ => "成交后同额对倒".to_string(),
        },
    };
    HardExitStrategy::base("postFillWashExit", format!("做市币对倒洗盘离场({})", desc))
}

pub fn post_fill_rt_wave_exit_strategy(hit: Option<&PostFillRtWaveExitHit>, stats_max: Option<f64>) -> HardExitStrategy {
    let desc = match hit {
        Some(h) if h.rt_wave_max.is_finite() => {
            format!("成交后同块原数对倒 {} 笔", js_number_display(h.rt_wave_max))
        }
        Some(_) => "成交后同块原数对倒".to_string(),
        None => match stats_max {
            Some(m) if m.is_finite() => {
                format!("成交后同块原数对倒 {} 笔", js_number_display(m))
            }
            _ => "成交后同块原数对倒".to_string(),
        },
    };
    HardExitStrategy::base("postFillRtWaveExit", format!("做市币早期原数对倒离场({})", desc))
}

fn js_number_display(n: f64) -> String {
    richer_core::js::js_number_to_string(n)
}

pub fn stop_loss_price_strategy(pct: f64) -> HardExitStrategy {
    HardExitStrategy::base(
        "stopLossPrice",
        format!("止损-价格跌破成本线({}%)", js_number_display(pct)),
    )
}

pub fn stop_loss_time_strategy(minutes: f64) -> HardExitStrategy {
    HardExitStrategy::base(
        "stopLossTime",
        format!("止损-持有超时仍亏损({}min)", js_number_display(minutes)),
    )
}

pub fn graduation_sell_strategy() -> HardExitStrategy {
    HardExitStrategy::base("graduationSell", "毕业事件全清".to_string())
}

pub fn cheat_exit_strategy(why: &str) -> HardExitStrategy {
    HardExitStrategy::base("cheatExit", format!("作弊盘门全清({})", why))
}

/// burst cooldown sell strategy (name suffix from verdict batch description).
/// `burstCooldownInfo` lives ONLY on the strategy object and is never emitted
/// into signal metadata (quirk parity OQ-M5-8).
pub fn burst_cooldown_strategy(batch_desc: &str, burst_cooldown_info: JsVal) -> HardExitStrategy {
    let mut s = HardExitStrategy::base(
        "burstCooldown",
        format!("burst承接冷盘({})", batch_desc),
    );
    s.burst_cooldown_info = Some(burst_cooldown_info);
    s
}

/// external trailing exit strategy (`externalTrailingExit`); `emitMetadata`
/// carries `{externalMarket:{...}}`.
pub fn external_trailing_exit_strategy(
    drawdown_pct: f64,
    external_market_meta: JsVal,
) -> HardExitStrategy {
    let mut s = HardExitStrategy::base(
        "externalTrailingExit",
        format!(
            "外盘回撤止盈全清（峰值下跌{}%）",
            js_number_display(drawdown_pct)
        ),
    );
    s.emit_metadata = Some(JsVal::object_from(vec![(
        "externalMarket".to_string(),
        external_market_meta,
    )]));
    s
}

// ───────────────────────────── exit-kind classifier (§6.6 N3) ─────────────────────────────

/// `classifyExitKind(leg)` 8-branch order (M3 stall-sell-leg semantics).
pub fn classify_exit_kind(leg: &JsVal) -> &'static str {
    let text = leg_condition_text(Some(leg)).unwrap_or_default();
    if text.contains(STALL_SIGNATURE_FACTOR) {
        return "stall";
    }
    let has_fall_leg = text.contains("fallLegSecAfterEntry") || text.contains("fallLegSec");
    if has_fall_leg
        && !text.contains("fallLegDepthPct")
        && MARKET_MAKER_BUY_TYPES
            .iter()
            .any(|t| text.contains(&format!("boughtByPointType == '{}'", t)))
    {
        return "mm_exit";
    }
    if has_fall_leg {
        return "downtrend";
    }
    let sell_kind = match leg.prop("sellKind") {
        JsVal::String(s) => Some(s),
        _ => None,
    };
    let pass_gate = match leg.prop("passGate") {
        JsVal::String(s) => Some(s),
        _ => None,
    };
    if text.contains("entryWeakZhuangShape")
        || (sell_kind.as_deref() == Some("detection") && pass_gate.as_deref() == Some("weak_zhuang"))
    {
        return "weak_zhuang";
    }
    if is_profit_lock_exit_condition(&text) {
        return "mm_exit";
    }
    if MARKET_MAKER_BUY_TYPES
        .iter()
        .any(|t| text.contains(&format!("boughtByPointType == '{}'", t)))
    {
        return "mm_exit";
    }
    if matches!(leg.prop("id"), JsVal::String(s) if s == "noBuyExit") {
        return "mm_exit";
    }
    "other"
}

/// `isPremiseFailLeg(leg)`: condition text contains `entryPremiseFailed` (M3 helper
/// `richer_strategy::...::is_premise_fail_leg` is authoritative; expose here for
/// engine glue).
pub fn is_premise_fail_leg(leg: &JsVal) -> bool {
    richer_strategy::strategy::is_premise_fail_leg(leg)
}

/// `isStallSellLeg(leg)` (analysis engine_contract re-export exposes JS semantics).
pub fn is_stall_sell_leg(leg: Option<&JsVal>) -> bool {
    richer_analysis::engine_contract::is_stall_sell_leg(leg)
}
