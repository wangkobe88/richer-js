//! Wallet profile / scorer / observable constants (single source of truth).

use richer_strategy::JsVal;

pub use richer_core::wallet_profile::HIGH_FREQ_THRESHOLD;

// amount buckets (not exported by JS)
pub const DUST_BNB: f64 = 0.0004;
pub const TINY_BNB: f64 = 0.02;
pub const LARGE_BNB: f64 = 0.2;
pub const MEDIUM_BNB: f64 = 0.8;

// bad_action constants
pub const BAD_BUY_BNB: f64 = 0.1;
pub const BAD_SELL_BNB: f64 = 0.02;
pub const TIER2_SELL_LO_BNB: f64 = 0.6;
pub const TIER2_SELL_HI_BNB: f64 = 2.0;
pub const BAD_BUY_EARLY_MS: f64 = 60000.0;
pub const BAD_ACTION_RECENT_MS: f64 = 86400000.0;
pub const BAD_BUY_CATEGORIES: [&str; 4] = ["wash", "pump_dump", "low_quality", "low_activity"];
pub const BAD_SELL_CATEGORIES: [&str; 1] = ["wash"];
pub const BAD_ACTION_NEUTRAL_CATEGORIES: [&str; 1] = ["high_mcap_wash"];
pub const GOOD_BUY_CATEGORIES: [&str; 2] = ["high_mcap", "quality"];
pub const HOLD_PAIR_MIN_BNB: f64 = 0.4;
pub const AVG_AGG_GAP_MS: f64 = 5000.0;

// observable defaults
pub const LOW_LEVEL_DEFAULT_BUY_THRESHOLDS: [f64; 1] = [0.6];
pub const LOW_LEVEL_DEFAULT_SELL_THRESHOLDS: [f64; 1] = [1.0];
pub const TINY_LEVEL_DEFAULT_BUY_THRESHOLDS: [f64; 1] = [0.2];
pub const TINY_LEVEL_DEFAULT_SELL_THRESHOLDS: [f64; 1] = [0.2];
pub const GOOD_ACTION_DEFAULT_BUY_THRESHOLDS: [f64; 2] = [2.0, 4.0];

// zhuang-retail classifier thresholds
pub const ZR_EARLY_LARGE_BUY_RATIO_THR: f64 = 0.3;
pub const ZR_EARLY_LARGE_BUY_COUNT_THR: f64 = 10.0;
pub const ZR_SNIPER_TOKENCOUNT_THR: f64 = 300.0;

// scorer constants
pub const BAD_ACTION_REFRESH_TTL_MS: f64 = 60000.0;
pub const SCORER_VERSION: &str = "v1";

fn pair(x: f64, y: f64) -> JsVal {
    JsVal::array(vec![JsVal::Number(x), JsVal::Number(y)])
}

/// JS `DEFAULT_PARAMS` (key order = source L35-177).
pub fn default_params() -> JsVal {
    let tier2 = JsVal::object_pairs([
        ("ratioThreshold", JsVal::Number(0.05)),
        ("ratioFloor", JsVal::Number(0.02)),
        ("countThreshold", JsVal::Number(10.0)),
        (
            "ratioAnchors",
            JsVal::array(vec![
                pair(0.05, 0.92),
                pair(0.15, 0.75),
                pair(0.30, 0.55),
                pair(0.50, 0.40),
                pair(1.0, 0.30),
            ]),
        ),
        (
            "countAnchors",
            JsVal::array(vec![
                pair(10.0, 0.90),
                pair(20.0, 0.82),
                pair(50.0, 0.68),
                pair(100.0, 0.55),
            ]),
        ),
    ]);
    let tiny_level = JsVal::object_pairs([
        ("candThreshold", JsVal::Number(10.0)),
        ("effThreshold", JsVal::Number(0.8)),
        (
            "effAnchors",
            JsVal::array(vec![pair(0.8, 1.5), pair(0.9, 0.9), pair(1.0, 0.4)]),
        ),
    ]);
    let low_float = JsVal::object_pairs([
        ("walletHoldingPctThresh", JsVal::Number(12.0)),
        ("penaltyCeiling", JsVal::Number(2.0)),
    ]);
    JsVal::object_pairs([
        ("largeTradeBnb", JsVal::Number(1.0)),
        ("volFloor", JsVal::Number(0.4)),
        ("volCeil", JsVal::Number(80.0)),
        ("volMax", JsVal::Number(2.0)),
        ("avgFloor", JsVal::Number(0.04)),
        ("avgCeil", JsVal::Number(4.0)),
        ("avgMax", JsVal::Number(2.0)),
        ("badRatioHigh", JsVal::Number(0.8)),
        ("badRatioMid", JsVal::Number(0.5)),
        ("badRatioLow", JsVal::Number(0.2)),
        ("badRatioSevere", JsVal::Number(0.95)),
        ("badRatioMidPenalty", JsVal::Number(0.6)),
        ("maliciousFloorMid", JsVal::Number(2.4)),
        ("badRatioRampStart", JsVal::Number(0.45)),
        ("maliciousRampCeiling", JsVal::Number(3.2)),
        ("minEarlyBuyForPenalty", JsVal::Number(1.0)),
        ("minCrashSellForPenalty", JsVal::Number(1.0)),
        ("fallbackScore", JsVal::Number(3.2)),
        ("maliciousFloorHigh", JsVal::Number(0.8)),
        ("maliciousFloorSevere", JsVal::Number(0.4)),
        ("maliciousFloorPure", JsVal::Number(0.24)),
        ("holdFlatScore", JsVal::Number(0.25)),
        ("lowVolThreshold", JsVal::Number(4.0)),
        ("lowVolMidBnb", JsVal::Number(1.2)),
        ("lowVolFloorZero", JsVal::Number(1.6)),
        ("lowVolFloorMid", JsVal::Number(2.0)),
        ("lowVolCeilingHigh", JsVal::Number(2.4)),
        ("lowFloat", low_float),
        ("tier2", tier2),
        ("exemptTokenCountMin", JsVal::Number(400.0)),
        ("exemptTotalBnbMin", JsVal::Number(40.0)),
        ("exemptEffectiveTradeMin", JsVal::Number(50.0)),
        ("exemptBadRatioMax", JsVal::Number(0.03)),
        ("exemptEffBadRatioMax", JsVal::Number(0.8)),
        ("llCandThreshold", JsVal::Number(3.0)),
        ("llSevereThreshold", JsVal::Number(0.95)),
        ("llSevereFloor", JsVal::Number(0.4)),
        ("tinyLevel", tiny_level),
        ("lltlExtended", JsVal::Null),
    ])
}

pub fn default_low_level_config() -> JsVal {
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(true)),
        (
            "buyBnbThresholds",
            JsVal::array(LOW_LEVEL_DEFAULT_BUY_THRESHOLDS.iter().map(|x| JsVal::Number(*x)).collect()),
        ),
        (
            "sellBnbThresholds",
            JsVal::array(LOW_LEVEL_DEFAULT_SELL_THRESHOLDS.iter().map(|x| JsVal::Number(*x)).collect()),
        ),
    ])
}

pub fn default_tiny_level_config() -> JsVal {
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(true)),
        (
            "buyBnbThresholds",
            JsVal::array(TINY_LEVEL_DEFAULT_BUY_THRESHOLDS.iter().map(|x| JsVal::Number(*x)).collect()),
        ),
        (
            "sellBnbThresholds",
            JsVal::array(TINY_LEVEL_DEFAULT_SELL_THRESHOLDS.iter().map(|x| JsVal::Number(*x)).collect()),
        ),
    ])
}

pub fn default_good_action_config() -> JsVal {
    JsVal::object_pairs([
        ("enabled", JsVal::Bool(true)),
        (
            "buyBnbThresholds",
            JsVal::array(GOOD_ACTION_DEFAULT_BUY_THRESHOLDS.iter().map(|x| JsVal::Number(*x)).collect()),
        ),
    ])
}
