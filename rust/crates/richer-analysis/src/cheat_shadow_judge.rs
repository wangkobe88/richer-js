//! Port of `src/market-analysis/cheat-shadow-judge.js` (baseline 093732b3).
//! Pure observation-axis code levels for wash_pair / insider_supply_sell.

use richer_strategy::JsVal;

use crate::jsutil::prop;

pub const WASH_LEVEL_SELL_PCT_WEAK: f64 = 10.0;
pub const WASH_LEVEL_SELL_PCT_MODERATE: f64 = 25.0;
pub const WASH_LEVEL_SELL_PCT_STRONG: f64 = 50.0;
pub const WASH_LEVEL_MIN_COUNT_WEAK: f64 = 3.0;
pub const WASH_LEVEL_MIN_COUNT_MODERATE: f64 = 5.0;
pub const WASH_LEVEL_MAX_COUNT_NONE: f64 = 2.0;
pub const INSIDER_LEVEL_PCT_MODERATE: f64 = 10.0;
pub const INSIDER_LEVEL_PCT_STRONG: f64 = 25.0;
pub const INSIDER_SOLO_VOLUME_PCT_EXEMPT: f64 = 15.0;
pub const INSIDER_NETWORK_MIN_WALLETS: f64 = 2.0;
pub const LEVEL_BUCKETS: [&str; 4] = ["none", "weak", "moderate", "strong"];

fn fin(v: &JsVal) -> JsVal {
    match v {
        JsVal::Number(n) if n.is_finite() => JsVal::Number(*n),
        _ => JsVal::Null,
    }
}

fn opt_fin(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn fin_prop(d: &JsVal, key: &str) -> JsVal {
    let v = if d.js_truthy() { prop(d, key) } else { d.clone() };
    fin(&v)
}

fn level_obj(level: Option<f64>, bucket: Option<&str>, branch: &str, trace: JsVal) -> JsVal {
    JsVal::object_pairs([
        (
            "level",
            match level {
                Some(v) => JsVal::Number(v),
                None => JsVal::Null,
            },
        ),
        (
            "bucket",
            match bucket {
                Some(s) => JsVal::str(s),
                None => JsVal::Null,
            },
        ),
        ("branch", JsVal::str(branch)),
        ("trace", trace),
    ])
}

/// `judgeWashPairLevel(d)`.
pub fn judge_wash_pair_level(d: &JsVal) -> JsVal {
    let count_v = fin_prop(d, "washPairCount");
    let sell_pct_v = fin_prop(d, "washPairSellPct");
    let trace = JsVal::object_pairs([
        ("washPairCount", count_v.clone()),
        ("washPairSellPct", sell_pct_v.clone()),
        ("washPairBuyPct", fin_prop(d, "washPairBuyPct")),
    ]);
    let (count, sell_pct) = match (opt_fin(&count_v), opt_fin(&sell_pct_v)) {
        (Some(c), Some(s)) => (c, s),
        _ => {
            let zero_pair = d.js_truthy()
                && matches!(prop(d, "washPairCount"), JsVal::Number(n) if n == 0.0);
            if zero_pair {
                return level_obj(Some(0.0), Some("none"), "zero_pair", trace);
            }
            return level_obj(None, None, "unrated", trace);
        }
    };
    if count <= WASH_LEVEL_MAX_COUNT_NONE || sell_pct < WASH_LEVEL_SELL_PCT_WEAK {
        return level_obj(Some(0.0), Some("none"), "collision", trace);
    }
    if count >= WASH_LEVEL_MIN_COUNT_MODERATE && sell_pct >= WASH_LEVEL_SELL_PCT_STRONG {
        return level_obj(Some(3.0), Some("strong"), "dominant", trace);
    }
    if count >= WASH_LEVEL_MIN_COUNT_MODERATE && sell_pct >= WASH_LEVEL_SELL_PCT_MODERATE {
        return level_obj(Some(2.0), Some("moderate"), "evident", trace);
    }
    level_obj(Some(1.0), Some("weak"), "sporadic", trace)
}

/// `judgeInsiderLevel(d)`.
pub fn judge_insider_level(d: &JsVal) -> JsVal {
    let sell_pct_v = fin_prop(d, "insiderSellPct");
    let buy_pct_v = fin_prop(d, "insiderSellBuyPct");
    let wallets_v = fin_prop(d, "insiderSellWallets");
    let solo_wallets_v = fin_prop(d, "noBuySellWalletsExCreator");
    let solo_volume_v = fin_prop(d, "noBuySellVolumePctExCreator");
    let trace = JsVal::object_pairs([
        ("insiderSellPct", sell_pct_v.clone()),
        ("insiderSellBuyPct", buy_pct_v.clone()),
        ("insiderSellWallets", wallets_v.clone()),
        ("noBuySellWalletsExCreator", solo_wallets_v.clone()),
        ("noBuySellVolumePctExCreator", solo_volume_v.clone()),
    ]);
    let (sell_pct, buy_pct, wallets) = match (
        opt_fin(&sell_pct_v),
        opt_fin(&buy_pct_v),
        opt_fin(&wallets_v),
    ) {
        (Some(s), Some(b), Some(w)) => (s, b, w),
        _ => return level_obj(None, None, "unrated", trace),
    };
    if wallets == 0.0 {
        return level_obj(Some(0.0), Some("none"), "no_group", trace);
    }
    let solo_wallets = opt_fin(&solo_wallets_v);
    let solo_volume = opt_fin(&solo_volume_v);
    let solo_exempt = solo_wallets == Some(1.0)
        && matches!(solo_volume, Some(v) if v < INSIDER_SOLO_VOLUME_PCT_EXEMPT);
    if solo_exempt {
        return if sell_pct >= INSIDER_LEVEL_PCT_MODERATE {
            level_obj(Some(1.0), Some("weak"), "solo_exempt", trace)
        } else {
            level_obj(Some(0.0), Some("none"), "solo_exempt_none", trace)
        };
    }
    let network = wallets >= INSIDER_NETWORK_MIN_WALLETS;
    if sell_pct >= INSIDER_LEVEL_PCT_STRONG && buy_pct >= INSIDER_LEVEL_PCT_STRONG && network {
        return level_obj(Some(3.0), Some("strong"), "network_dominant", trace);
    }
    if sell_pct >= INSIDER_LEVEL_PCT_MODERATE {
        return level_obj(Some(2.0), Some("moderate"), "evident", trace);
    }
    level_obj(Some(1.0), Some("weak"), "sporadic", trace)
}

/// `judgeCodeLevels(derived)`.
pub fn judge_code_levels(derived: &JsVal) -> JsVal {
    JsVal::object_pairs([
        ("washPair", judge_wash_pair_level(derived)),
        ("insiderSupplySell", judge_insider_level(derived)),
    ])
}
