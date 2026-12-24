//! M1 FA shared constants leaves (zero DB / zero network / zero clock).
//!
//! Sources (semantic baseline `093732b3`):
//! - `src/trading-engine/pre-check/aggregator-routers.js`
//! - `src/market-analysis/market-maker-types.js`
//! - `src/market-analysis/act-stage.js`
//! - `src/market-analysis/cheat-grade.js` (`CHEAT_LEVEL_SCORES` only)
//! - `src/market-analysis/sell-point-type-router.js` (constants + `sellCapUsdNote`)
//! - `src/trading-engine/core/sell-gate-layer.js` (`SELL_PASS_GATE_IDS`)
//! - `src/market-analysis/entry-small-sell-bundle-exit.js`
//! - `src/trading-engine/core/burst-cooldown-exit.js` (constants)
//! - `src/market-analysis/holder-concentration-factor.js` (constants + judge;
//!   spec §10 notes the eventual `richer-fa` T4h owner re-exports this single
//!   source of truth rather than duplicating it)
//!
//! Specs:
//! - `docs/rust-migration/specs/richer-core/fa-shared-constants.md`
//! - `docs/rust-migration/specs/richer-core/fa-pure-monitors.md` §3 (constants)

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::jsnum;

// ───────────────────────── aggregator-routers.js ─────────────────────────

/// JS `AGGREGATOR_ROUTER_ADDRS` (Set, insertion order locked). All lowercase.
pub const AGGREGATOR_ROUTER_ADDRS: [&str; 9] = [
    "0x1de460f363af910f51726def188f9004276bf4bc",
    "0x9689992f5b5c09447f15906d8d11214944488341",
    "0x3508dca95a64c9378cb07ef6f40553a50905372a",
    "0xd36b6d646ac6e23672e9eedec558164c7f2d6deb",
    "0x9e698d361bb2375bd335dad156accbbad45bf364",
    "0x01a21c857a3219991fba2b1a2824b1b758966b54",
    "0x296b00198dc7ec3410e12da814d9267bb8df506a",
    "0x90497450f2a706f1951b5bdda52b4e5d16f34c06",
    "0x168303a96a767e2a6b2e00cb862eb95e416f72fa",
];

/// GMGN swap router (BSC) — first entry of `AGGREGATOR_ROUTER_ADDRS`.
pub const GMGN_ROUTER_ADDR: &str = "0x1de460f363af910f51726def188f9004276bf4bc";

/// Raw JS `Set.has` semantics: exact string match, no case folding.
pub fn has_aggregator_router_raw(addr: &str) -> bool {
    AGGREGATOR_ROUTER_ADDRS.contains(&addr)
}

/// Consumer contract: `String(x).toLowerCase()` then `Set.has`.
/// Addresses are ASCII; uses ASCII lowercasing.
pub fn is_aggregator_router_addr(raw: &str) -> bool {
    let lower = raw.to_ascii_lowercase();
    has_aggregator_router_raw(&lower)
}

/// Value adapter for fixture/consumer inputs (`String(x).toLowerCase()`).
/// Non-string values can never match a router address; returns false.
pub fn is_aggregator_router_addr_value(v: &Value) -> bool {
    match v {
        Value::String(s) => is_aggregator_router_addr(s),
        _ => false,
    }
}

/// `String(x).toLowerCase() === GMGN_ROUTER_ADDR`.
pub fn is_gmgn_router_addr(raw: &str) -> bool {
    raw.to_ascii_lowercase() == GMGN_ROUTER_ADDR
}

// ───────────────────────── market-maker-types.js ─────────────────────────

/// JS `MARKET_MAKER_BUY_TYPES` (Object.freeze; 13 items, order locked).
pub const MARKET_MAKER_BUY_TYPES: [&str; 13] = [
    "market_maker_rhythm_pit",
    "mm_early_organic_momentum",
    "high_momentum_cool_turnover",
    "market_maker_regular_pit",
    "mm_early_confirm",
    "mm_early_sellpoint_block",
    "market_maker_late_pit",
    "mm_early_sellpoint_famous",
    "mm_early_sellpoint_peakcap",
    "mm_early_sellpoint_effective_buy",
    "mm_early_absorption_rebound",
    "mm_early_sellpoint",
    "mm_early_organic_absorption",
];

/// Strict membership (`MARKET_MAKER_BUY_TYPE_SET.has`).
pub fn is_market_maker_buy_type(point_type_id: &str) -> bool {
    MARKET_MAKER_BUY_TYPES.contains(&point_type_id)
}

/// Strict membership for a JS value: only strings, no coercion.
pub fn is_market_maker_buy_type_value(v: &Value) -> bool {
    match v {
        Value::String(s) => is_market_maker_buy_type(s),
        _ => false,
    }
}

/// Exact `boughtByPointType == '<t>'` OR-joined expression.
pub fn market_maker_buy_type_condition() -> String {
    MARKET_MAKER_BUY_TYPES
        .iter()
        .map(|t| format!("boughtByPointType == '{t}'"))
        .collect::<Vec<_>>()
        .join(" OR ")
}

/// Exact `boughtByPointType != '<t>'` AND-joined expression.
pub fn not_market_maker_buy_type_condition() -> String {
    MARKET_MAKER_BUY_TYPES
        .iter()
        .map(|t| format!("boughtByPointType != '{t}'"))
        .collect::<Vec<_>>()
        .join(" AND ")
}

// ───────────────────────── act-stage.js ─────────────────────────

/// "火过" line: anchor-time ATH vs floor launch price >= 80%.
pub const ACT_STAGE_HOT_MIN_ATH_VS_PCT: f64 = 80.0;

/// JS: `typeof x === 'number' && Number.isFinite(x) && x < 80`.
pub fn is_cold_stage(x: Option<f64>) -> bool {
    match x {
        Some(v) => v.is_finite() && v < ACT_STAGE_HOT_MIN_ATH_VS_PCT,
        None => false,
    }
}

fn decode_js_number_value(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::Object(m) if m.len() == 1 => match m.get("$jsNumber").and_then(Value::as_str) {
            Some("NaN") => Some(f64::NAN),
            Some("Infinity") => Some(f64::INFINITY),
            Some("-Infinity") => Some(f64::NEG_INFINITY),
            Some("-0") => Some(-0.0),
            Some(other) => Some(jsnum::string_to_number(other)),
            None => None,
        },
        _ => None,
    }
}

/// Value adapter: only JS numbers accepted (no coercion from strings/bools).
pub fn is_cold_stage_value(v: &Value) -> bool {
    match decode_js_number_value(v) {
        Some(x) => is_cold_stage(Some(x)),
        None => false,
    }
}

// ───────────────────────── cheat-grade.js: CHEAT_LEVEL_SCORES ─────────────────────────

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CheatLevelScores {
    pub grade: [(&'static str, i32); 3],
    pub level: [(&'static str, i32); 4],
    pub sbw: [(&'static str, i32); 2],
    pub activity: [(&'static str, i32); 4],
    pub dominance: [(&'static str, i32); 3],
}

pub const CHEAT_LEVEL_SCORES: CheatLevelScores = CheatLevelScores {
    grade: [("healthy", 0), ("unhealthy", 1), ("cheat", 2)],
    level: [("none", 0), ("weak", 1), ("moderate", 2), ("strong", 3)],
    sbw: [("none", 0), ("burst", 1)],
    activity: [("low", 0), ("mid", 1), ("high", 2), ("ultra", 3)],
    dominance: [("low", 0), ("mid", 1), ("high", 2)],
};

/// Exact lookup for `grade` (FA projection: unknown/null -> None).
pub fn cheat_grade_score(grade: &str) -> Option<i32> {
    CHEAT_LEVEL_SCORES
        .grade
        .iter()
        .find(|(k, _)| *k == grade)
        .map(|(_, v)| *v)
}

/// Value adapter: only exact string keys of the `grade` map have values.
pub fn cheat_grade_score_value(v: &Value) -> Option<i32> {
    match v {
        Value::String(s) => cheat_grade_score(s),
        _ => None,
    }
}

// ───────────────────────── sell-point-type-router.js constants ─────────────────────────

/// SPT version snapshot (router-belonging constant retained as integration anchor).
pub const SELL_POINT_TYPE_VERSION: &str = "SPT8";
pub const MEGA_CAP_FIRST_REACH_MAX_AGE_SEC: f64 = 180.0;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SellCapLines {
    #[serde(rename = "megaCapBnb")]
    pub mega_cap_bnb: f64,
    #[serde(rename = "ultraCapBnb")]
    pub ultra_cap_bnb: f64,
    #[serde(rename = "highCapBnb")]
    pub high_cap_bnb: f64,
    #[serde(rename = "midCapBnb")]
    pub mid_cap_bnb: f64,
    #[serde(rename = "lowCapBnb")]
    pub low_cap_bnb: f64,
}

pub const SELL_CAP_LINES: SellCapLines = SellCapLines {
    mega_cap_bnb: 40.0,
    ultra_cap_bnb: 27.0,
    high_cap_bnb: 13.4,
    mid_cap_bnb: 8.1,
    low_cap_bnb: 6.0,
};

pub const SELL_CAP_USD_PER_BNB: f64 = 745.0;

/// JS: `const k = Math.round(bnb * 745 / 100) / 10; return `$${k}K``.
pub fn sell_cap_usd_note(bnb: f64) -> String {
    let k = jsnum::round(bnb * SELL_CAP_USD_PER_BNB / 100.0) / 10.0;
    format!("${}K", jsnum::number_to_string(k))
}

pub const SELL_POLICY_VALUE_DOMAIN: [(&str, &[&str]); 6] = [
    ("famousHold", &["skip"]),
    ("smartHold", &["skip"]),
    ("machineHold", &["skip"]),
    ("recoveryHold", &["skip"]),
    ("stallQuietHold", &["skip"]),
    ("spikeExempt", &["skip"]),
];

pub const STALL_QUIET_HOLD_MODES: [&str; 2] = ["filter", "extend"];

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct StallQuietHoldDefaults {
    #[serde(rename = "lowActBnb30s")]
    pub low_act_bnb30s: f64,
    #[serde(rename = "maxDrawdownPct")]
    pub max_drawdown_pct: f64,
    #[serde(rename = "mode")]
    pub mode: &'static str,
    #[serde(rename = "extendIdleSec")]
    pub extend_idle_sec: f64,
}

pub const STALL_QUIET_HOLD_DEFAULTS: StallQuietHoldDefaults = StallQuietHoldDefaults {
    low_act_bnb30s: 0.49,
    max_drawdown_pct: 3.0,
    mode: "filter",
    extend_idle_sec: 120.0,
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct ActivityHoldDefaults {
    #[serde(rename = "minActBnb30s")]
    pub min_act_bnb30s: f64,
    #[serde(rename = "maxLossPct")]
    pub max_loss_pct: f64,
}

pub const ACTIVITY_HOLD_DEFAULTS: ActivityHoldDefaults = ActivityHoldDefaults {
    min_act_bnb30s: 0.49,
    max_loss_pct: 10.0,
};

// ───────────────────────── sell-gate-layer.js: SELL_PASS_GATE_IDS ─────────────────────────

/// Frozen single-element whitelist (source: `sell-gate-layer.js` L147).
pub const SELL_PASS_GATE_IDS: [&str; 1] = ["weak_zhuang"];

/// StrategyEngine passGate validation contract:
/// unknown -> `passGate 未知通过门 "<pass>"（可用：weak_zhuang）`.
pub fn validate_sell_pass_gate(pass_gate: &str) -> Result<&'static str, String> {
    for id in SELL_PASS_GATE_IDS {
        if id == pass_gate {
            return Ok(id);
        }
    }
    Err(format!(
        "passGate 未知通过门 \"{}\"（可用：{}）",
        pass_gate,
        SELL_PASS_GATE_IDS.join("/")
    ))
}

// ───────────────────────── entry-small-sell-bundle-exit.js ─────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct EntrySmallSellBundle {
    #[serde(rename = "SIGNATURE_FACTOR")]
    pub signature_factor: &'static str,
    #[serde(rename = "WALLETS_FACTOR")]
    pub wallets_factor: &'static str,
    #[serde(rename = "MIN_WALLETS")]
    pub min_wallets: f64,
    #[serde(rename = "MIN_WALLET_BNB")]
    pub min_wallet_bnb: f64,
    #[serde(rename = "MAX_WALLET_BNB")]
    pub max_wallet_bnb: f64,
    #[serde(rename = "MAX_PRIOR_BUY_SHARE")]
    pub max_prior_buy_share: f64,
    #[serde(rename = "WINDOW_SEC")]
    pub window_sec: f64,
    #[serde(rename = "DRAWDOWN_PCT")]
    pub drawdown_pct: f64,
}

pub const ENTRY_SMALL_SELL_BUNDLE: EntrySmallSellBundle = EntrySmallSellBundle {
    signature_factor: "secSinceEntrySmallSellBundle",
    wallets_factor: "entrySmallSellBundleWallets",
    min_wallets: 10.0,
    min_wallet_bnb: 0.015,
    max_wallet_bnb: 0.15,
    max_prior_buy_share: 0.2,
    window_sec: 30.0,
    drawdown_pct: -20.0,
};

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct EntrySmallSellBundleLoose05 {
    #[serde(rename = "MIN_WALLETS")]
    pub min_wallets: f64,
    #[serde(rename = "MAX_MEDIAN_BNB")]
    pub max_median_bnb: f64,
    #[serde(rename = "MIN_NO_PRIOR_BUY_SHARE")]
    pub min_no_prior_buy_share: f64,
}

pub const ENTRY_SMALL_SELL_BUNDLE_LOOSE05: EntrySmallSellBundleLoose05 =
    EntrySmallSellBundleLoose05 {
        min_wallets: 5.0,
        max_median_bnb: 0.055,
        min_no_prior_buy_share: 0.8,
    };

pub const ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION: &str =
    "secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20";

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct EntrySmallSellBundleExitLeg {
    pub id: &'static str,
    pub name: &'static str,
    pub action: &'static str,
    pub cards: &'static str,
    pub priority: i32,
    pub condition: &'static str,
    #[serde(rename = "bypassDebounce")]
    pub bypass_debounce: bool,
    #[serde(rename = "cooldownSec")]
    pub cooldown_sec: i32,
    #[serde(rename = "maxExecutions")]
    pub max_executions: Option<()>,
    pub description: &'static str,
}

pub const ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG: EntrySmallSellBundleExitLeg =
    EntrySmallSellBundleExitLeg {
        id: "entrySmallSellBundleExit",
        name: "买入后小额捆绑砸盘-回撤确认全清",
        action: "sell",
        cards: "all",
        priority: 0,
        condition: ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
        bypass_debounce: true,
        cooldown_sec: 10,
        max_executions: None,
        description: "【T443 买入后小额捆绑砸盘确认离场腿】买入后同一 block 内 ≥10 个卖方钱包各卖 0.015~0.15 BNB 且 ≥80% 卖方此前无本票买入记录（马甲/分发特征；FakeCZ 案 10 钱包含 9 个无前买马甲）→ 事件成立；事件完成后 30 秒内持仓期最高点回撤 ≥20%（secSinceEntrySmallSellBundle <= 30 AND drawdownFromHighestSinceLastBuy <= -20）→ 立即全清（cards:all、bypassDebounce、P0、冷却 10s）。sell-gate-layer 按签名豁免 famous/smart/machine/recovery 四个在场门（exempt=small_sell_bundle_exit）。",
    };

/// JSON view of the exit sell leg (keys/order/maxExecutions:null preserved).
pub fn entry_small_sell_bundle_exit_sell_leg() -> Value {
    serde_json::to_value(ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG)
        .expect("serialize ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG")
}

/// JS `typeof condText === 'string' && condText.includes(SIGNATURE_FACTOR)`.
pub fn is_entry_small_sell_bundle_exit_condition(cond_text: &str) -> bool {
    cond_text.contains(ENTRY_SMALL_SELL_BUNDLE.signature_factor)
}

/// Value adapter: non-string values are false.
pub fn is_entry_small_sell_bundle_exit_condition_value(v: &Value) -> bool {
    match v {
        Value::String(s) => is_entry_small_sell_bundle_exit_condition(s),
        _ => false,
    }
}

// ───────────────────────── burst-cooldown-exit.js constants ─────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BurstCooldownConfig {
    #[serde(rename = "check1Sec")]
    pub check1_sec: f64,
    #[serde(rename = "check1MinAbsorbBnb")]
    pub check1_min_absorb_bnb: f64,
    #[serde(rename = "check2ConfirmSec")]
    pub check2_confirm_sec: f64,
    #[serde(rename = "check2Sec")]
    pub check2_sec: f64,
    #[serde(rename = "check2MinAbsorbBnb")]
    pub check2_min_absorb_bnb: f64,
}

pub const BURST_COOLDOWN_DEFAULTS: BurstCooldownConfig = BurstCooldownConfig {
    check1_sec: 15.0,
    check1_min_absorb_bnb: 0.1,
    check2_confirm_sec: 8.0,
    check2_sec: 30.0,
    check2_min_absorb_bnb: 0.05,
};

pub const BURST_CREW_LOOKBACK_MS: f64 = 60000.0;
pub const BURST_CREW_WIN_MS: f64 = 5000.0;
pub const BURST_CREW_END_GRACE_MS: f64 = 5000.0;
pub const BURST_CREW_RING_MAX: usize = 2000;

// ───────────────────────── holder-concentration-factor.js ─────────────────────────

pub const HOLDER_STRONG_TOP1_PCT: f64 = 45.0;
pub const HOLDER_STRONG_TOP2_PCT: f64 = 55.0;
pub const HOLDER_STRONG_TOP3_PCT: f64 = 70.0;
pub const HOLDER_LAYER_MIN_WALLETS: f64 = 10.0;
pub const HOLDER_LAYER_MIN_MID_WALLETS: f64 = 6.0;
pub const HOLDER_SOLO_TOP1_PCT: f64 = 90.0;
pub const HOLDER_SOLO_MIN_BUYERS: f64 = 10.0;
pub const HOLDER_SOLO_MAX_HOLDERS: f64 = 2.0;
pub const HOLDER_CLUSTER_MIN_CIRC_PCT: f64 = 50.0;
pub const HOLDER_WEAK_TOP1_PCT: f64 = 15.0;
pub const HOLDER_WEAK_TOP2_PCT: f64 = 35.0;
pub const HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT: f64 = 10.0;
pub const LEVEL_BUCKETS: [&str; 4] = ["none", "weak", "moderate", "strong"];

/// JS module export order (fixture evidence list).
pub const HOLDER_CONCENTRATION_EXPORT_NAMES: [&str; 14] = [
    "judgeHolderConcentration",
    "HOLDER_STRONG_TOP1_PCT",
    "HOLDER_STRONG_TOP2_PCT",
    "HOLDER_STRONG_TOP3_PCT",
    "HOLDER_LAYER_MIN_WALLETS",
    "HOLDER_LAYER_MIN_MID_WALLETS",
    "HOLDER_SOLO_TOP1_PCT",
    "HOLDER_SOLO_MIN_BUYERS",
    "HOLDER_SOLO_MAX_HOLDERS",
    "HOLDER_CLUSTER_MIN_CIRC_PCT",
    "HOLDER_WEAK_TOP1_PCT",
    "HOLDER_WEAK_TOP2_PCT",
    "HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT",
    "LEVEL_BUCKETS",
];

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HolderConcentrationTrace {
    #[serde(rename = "posHolderCount")]
    pub pos_holder_count: Option<f64>,
    #[serde(rename = "top1HoldCircPct")]
    pub top1_hold_circ_pct: Option<f64>,
    #[serde(rename = "top1Top2HoldCircPct")]
    pub top1_top2_hold_circ_pct: Option<f64>,
    #[serde(rename = "top3HoldCircPct")]
    pub top3_hold_circ_pct: Option<f64>,
    #[serde(rename = "sameBlockHoldCircPct")]
    pub same_block_hold_circ_pct: Option<f64>,
    #[serde(rename = "equalBandHoldCircPct")]
    pub equal_band_hold_circ_pct: Option<f64>,
    #[serde(rename = "buyerWalletCount")]
    pub buyer_wallet_count: Option<f64>,
    #[serde(rename = "currentVsLaunchPct")]
    pub current_vs_launch_pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HolderConcentrationJudgment {
    pub level: Option<i32>,
    pub bucket: Option<&'static str>,
    pub branch: &'static str,
    pub trace: HolderConcentrationTrace,
}

fn is_js_falsy_value(v: &Value) -> bool {
    match v {
        Value::Null => true,
        Value::Bool(b) => !*b,
        Value::Number(n) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            x == 0.0 || x.is_nan()
        }
        Value::String(s) => s.is_empty(),
        Value::Array(_) => false,
        Value::Object(m) => {
            if m.len() == 1 {
                if let Some(s) = m.get("$jsNumber").and_then(Value::as_str) {
                    return match s {
                        "NaN" | "-0" => true,
                        other => {
                            let x = jsnum::string_to_number(other);
                            x == 0.0 || x.is_nan()
                        }
                    };
                }
                if let Some(Value::Bool(true)) = m.get("$jsUndefined") {
                    return true;
                }
            }
            false
        }
    }
}

/// JS `fin(v) = typeof v === 'number' && Number.isFinite(v) ? v : null`.
fn fin_number(v: Option<&Value>) -> Option<f64> {
    let v = v?;
    match v {
        Value::Number(n) => n.as_f64().filter(|x| x.is_finite()),
        Value::Object(m) if m.len() == 1 => match m.get("$jsNumber").and_then(Value::as_str) {
            Some("NaN") | Some("Infinity") | Some("-Infinity") => None,
            Some("-0") => Some(-0.0),
            Some(other) => {
                let x = jsnum::string_to_number(other);
                if x.is_finite() {
                    Some(x)
                } else {
                    None
                }
            }
            None => None,
        },
        _ => None,
    }
}

fn holder_fin_prop(a: Option<&Value>, key: &str) -> Option<f64> {
    let a = a?;
    if is_js_falsy_value(a) {
        return None;
    }
    match a {
        Value::Object(m) if !(m.len() == 1 && m.contains_key("$jsNumber")) => {
            fin_number(m.get(key))
        }
        _ => None,
    }
}

/// Mechanical translation of BP69 holder_concentration layering.
/// `a == null`/falsy falls back to `{}` exactly like JS `a || {}`.
pub fn judge_holder_concentration(
    a: Option<&Value>,
    vs_launch_pct: Option<&Value>,
) -> HolderConcentrationJudgment {
    let holders = holder_fin_prop(a, "posHolderCount");
    let top1 = holder_fin_prop(a, "top1HoldCircPct");
    let top2 = holder_fin_prop(a, "top1Top2HoldCircPct");
    let top3 = holder_fin_prop(a, "top3HoldCircPct");
    let sb_circ = holder_fin_prop(a, "sameBlockHoldCircPct");
    let eq_circ = holder_fin_prop(a, "equalBandHoldCircPct");
    let buyers = holder_fin_prop(a, "buyerWalletCount");
    let vs_launch = fin_number(vs_launch_pct);
    let trace = HolderConcentrationTrace {
        pos_holder_count: holders,
        top1_hold_circ_pct: top1,
        top1_top2_hold_circ_pct: top2,
        top3_hold_circ_pct: top3,
        same_block_hold_circ_pct: sb_circ,
        equal_band_hold_circ_pct: eq_circ,
        buyer_wallet_count: buyers,
        current_vs_launch_pct: vs_launch,
    };

    if holders.is_none() || (top1.is_none() && top2.is_none() && top3.is_none()) {
        return HolderConcentrationJudgment {
            level: None,
            bucket: None,
            branch: "unrated",
            trace,
        };
    }
    let holders = holders.expect("checked Some above");

    let over_line = top1.map_or(false, |v| v > HOLDER_STRONG_TOP1_PCT)
        || top2.map_or(false, |v| v > HOLDER_STRONG_TOP2_PCT)
        || top3.map_or(false, |v| v > HOLDER_STRONG_TOP3_PCT);
    let cluster_backing = sb_circ.map_or(false, |v| v >= HOLDER_CLUSTER_MIN_CIRC_PCT)
        || eq_circ.map_or(false, |v| v >= HOLDER_CLUSTER_MIN_CIRC_PCT);
    let solo_control = holders <= HOLDER_SOLO_MAX_HOLDERS
        && top1.map_or(false, |v| v > HOLDER_SOLO_TOP1_PCT)
        && buyers.map_or(false, |v| v >= HOLDER_SOLO_MIN_BUYERS);
    let weak_top = top1.map_or(false, |v| v >= HOLDER_WEAK_TOP1_PCT)
        || top2.map_or(false, |v| v >= HOLDER_WEAK_TOP2_PCT);

    let (mut level, mut branch): (i32, &'static str) = if holders >= HOLDER_LAYER_MIN_WALLETS {
        if over_line {
            (3, "monopoly_sat")
        } else if weak_top {
            (1, "weak_top")
        } else {
            (0, "scattered")
        }
    } else if holders >= HOLDER_LAYER_MIN_MID_WALLETS {
        if over_line && cluster_backing {
            (3, "monopoly_cluster")
        } else if over_line {
            (2, "monopoly_unsupported")
        } else if weak_top {
            (1, "weak_top")
        } else {
            (0, "scattered")
        }
    } else if solo_control {
        (3, "solo_control")
    } else if over_line {
        (2, "small_pool_over")
    } else if weak_top {
        (1, "weak_top")
    } else {
        (0, "scattered")
    };

    if level == 3
        && vs_launch.map_or(false, |v| v <= HOLDER_PRICE_EXEMPT_MAX_VS_LAUNCH_PCT)
    {
        level = 2;
        branch = "price_exempt";
    }

    use std::convert::TryFrom;
    let bucket = usize::try_from(level)
        .ok()
        .and_then(|i| LEVEL_BUCKETS.get(i).copied());
    HolderConcentrationJudgment {
        level: Some(level),
        bucket,
        branch,
        trace,
    }
}
