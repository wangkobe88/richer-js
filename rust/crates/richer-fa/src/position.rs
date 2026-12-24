//! M1-T4f position / entry / exit state and hard-exit APIs (spec r3).

use std::collections::HashSet;

use indexmap::{IndexMap, IndexSet};
use richer_core::fa_pure_monitors::{self, BurstArm, BurstCrewRow};
use richer_core::fa_shared_constants::{
    BURST_CREW_RING_MAX, ENTRY_SMALL_SELL_BUNDLE, SELL_CAP_LINES,
};
use richer_core::jsnum;

use crate::roundtrip::rt_approx_eq;
use crate::state::TokenState;
use crate::types::{
    BcRingEntry, BurstArmState, BuyState, EntryPremise, FaError, FactorValue, FirstBlockExit,
    JsField, JsOptF64, OpenPosition, PendingBuyFire, PositionFactors, PositionState,
    PostFillBuyStats, PostFillRtWaveStats, PostFillWashStats, PremiseArg, SlamEvent, SlamHit,
    TimeMs,
};
use crate::util::{js_max2, js_max_zero, js_or_zero, js_truthy_f64, value_to_number};
use crate::FactorAggregator;

pub const SLAM_MAX_TOKEN_AGE_SEC: f64 = 30.0;
pub const SLAM_MAX_PRE_VOL_BNB: f64 = 20.0;
pub const SLAM_MIN_BLOCK_SELL_BNB: f64 = 0.8;
pub const SLAM_MIN_TOP_SELLER_BNB: f64 = 0.3;
pub const SLAM_MIN_DROP_PCT: f64 = 15.0;
pub const SLAM_OBSERVE_MS: f64 = 2000.0;
pub const SLAM_MAX_COVER_RATIO: f64 = 0.5;
pub const SLAM_MIN_DUST_BNB: f64 = 0.001;
pub const SLAM_RING_MAX_MS: f64 = 65000.0;
pub const SLAM_RING_MAX_LEN: usize = 5000;

pub const FIRST_BLOCK_BUYER_MIN_BNB: f64 = 0.1;
pub const FIRST_BLOCK_BUYER_EXIT_WINDOW_MS: f64 = 3000.0;

pub const POST_FILL_RT_WAVE_WINDOW_MS: f64 = 10000.0;

pub const BURST_CREW_LOOKBACK_MS: f64 = 60000.0;
pub const BURST_CREW_WIN_MS: f64 = 5000.0;
pub const BURST_CREW_END_GRACE_MS: f64 = 5000.0;

const ENTRY_SMALL_SELL_MIN_WALLETS: f64 = 10.0;

fn opt_number_value(x: Option<f64>) -> FactorValue {
    match x {
        Some(v) => FactorValue::Number(v),
        None => FactorValue::Null,
    }
}

/// JS `pos.buySignalAt` / `pos.buyTime` direct read.
fn jf_f64_factor(v: &JsField<f64>) -> FactorValue {
    match v {
        JsField::Value(x) => FactorValue::Number(*x),
        JsField::Null => FactorValue::Null,
        JsField::Missing | JsField::Undefined => FactorValue::Undefined,
    }
}

/// `_entrySmallSellBundleFactors(state, pos, now)` (reader owned by T4f).
pub fn entry_small_sell_bundle_factors(
    state: &TokenState,
    pos: &PositionState,
    now: TimeMs,
) -> (Option<f64>, i64) {
    let anchor = match pos.buy_signal_at.nullish_value() {
        Some(v) => Some(*v),
        None => pos.buy_time.nullish_value().copied(),
    };
    let anchor = match anchor {
        Some(a) if a.is_finite() => a,
        _ => return (None, 0),
    };
    if !now.is_finite() {
        return (None, 0);
    }
    let cset = match &state._entry_small_sell_bundle_candidate_blocks {
        Some(s) if !s.is_empty() => s,
        _ => return (None, 0),
    };
    let blocks = match &state._entry_small_sell_blocks {
        Some(b) => b,
        None => return (None, 0),
    };
    let lo = ENTRY_SMALL_SELL_BUNDLE.min_wallet_bnb;
    let hi = ENTRY_SMALL_SELL_BUNDLE.max_wallet_bnb + 1e-9;
    let mut latest_ts: Option<f64> = None;
    let mut max_w: i64 = 0;
    for bn in cset.iter() {
        let e = match blocks.get(bn) {
            Some(e) => e,
            None => continue,
        };
        if (e.qual_count as f64) < ENTRY_SMALL_SELL_MIN_WALLETS {
            continue;
        }
        if !e.ts.is_finite() || e.ts < anchor || e.ts > now {
            continue;
        }
        let mut q: i64 = 0;
        let mut no_prior: i64 = 0;
        for (w, v) in e.per_w.iter() {
            if *v < lo || *v > hi {
                continue;
            }
            q += 1;
            let fb = state
                ._wallet_first_buy_block
                .as_ref()
                .and_then(|m| m.get(w).copied());
            match fb {
                None => no_prior += 1,
                Some(f) if f > *bn => no_prior += 1,
                _ => {}
            }
        }
        if (q as f64) < ENTRY_SMALL_SELL_MIN_WALLETS {
            continue;
        }
        let prior_share = (q - no_prior) as f64 / q as f64;
        if prior_share > ENTRY_SMALL_SELL_BUNDLE.max_prior_buy_share + 1e-9 {
            continue;
        }
        if latest_ts.map_or(true, |t| e.ts > t) {
            latest_ts = Some(e.ts);
        }
        if q > max_w {
            max_w = q;
        }
    }
    let sec = latest_ts.map(|ts| {
        crate::util::round_fixed(js_max_zero((now - ts) / 1000.0), 2)
    });
    (sec, max_w)
}

/// `_positionFactors(state, pos, now)` (30 keys, JS literal order).
pub fn position_factors(
    state: &TokenState,
    pos: &PositionState,
    now_ms: TimeMs,
) -> PositionFactors {
    let now = now_ms;
    let current_bnb = js_or_zero(state.current_price_bnb);

    let hold_anchor = match pos.buy_signal_at.nullish_value() {
        Some(v) => Some(*v),
        None => pos.buy_time.nullish_value().copied(),
    };
    let hold_duration = match hold_anchor {
        Some(h) if js_truthy_f64(h) => (now - h) / 1000.0,
        _ => 0.0,
    };
    let real_hold_duration = match pos.buy_time.nullish_value() {
        Some(t) if js_truthy_f64(*t) => (now - *t) / 1000.0,
        _ => 0.0,
    };
    let buy_px_bnb = pos.buy_price_bnb.cmp_num();
    let profit_percent = if buy_px_bnb > 0.0 && current_bnb > 0.0 {
        ((current_bnb - buy_px_bnb) / buy_px_bnb) * 100.0
    } else {
        0.0
    };
    let highest_bnb = pos.highest_price_since_buy_bnb.cmp_num();
    let drawdown = if highest_bnb > 0.0 && current_bnb > 0.0 {
        Some(((current_bnb - highest_bnb) / highest_bnb) * 100.0)
    } else {
        None
    };
    let highest_holders = pos.highest_holders_since_buy.cmp_num();
    let holder_drawdown = if highest_holders > 0.0 {
        Some(
            (((state.holder_count as f64) - highest_holders) / highest_holders) * 100.0,
        )
    } else {
        None
    };

    let since_famous_near_buys = js_max_zero(
        js_or_zero(state._famous_near_launch_buys as f64)
            - pos.entry_famous_near_launch_buys.or_zero(),
    );
    let since_famous_near_buy_bnb = js_max_zero(
        js_or_zero(state._famous_near_launch_buy_bnb)
            - pos.entry_famous_near_launch_buy_bnb.or_zero(),
    );
    let since_launch_buy_bnb = js_max_zero(
        js_or_zero(state._famous_launch_zone_buy_bnb)
            - pos.entry_famous_launch_zone_buy_bnb.or_zero(),
    );
    let since_launch_sell_bnb = js_max_zero(
        js_or_zero(state._famous_launch_zone_sell_bnb)
            - pos.entry_famous_launch_zone_sell_bnb.or_zero(),
    );
    let since_launch_net_bnb = since_launch_buy_bnb - since_launch_sell_bnb;
    let since_equal_bundle_wallets = js_or_zero(state._max_equal_bundle_wallets as f64);

    let (esb_sec, esb_wallets) = entry_small_sell_bundle_factors(state, pos, now);

    let buy_price = match pos.buy_price_usd.or_null() {
        Some(v) => FactorValue::Number(v),
        None => jf_f64_factor(&pos.buy_price_bnb),
    };
    let buy_price_bnb = jf_f64_factor(&pos.buy_price_bnb);
    let buy_time_value = jf_f64_factor(&pos.buy_time);
    let buy_signal_at = match pos.buy_signal_at.nullish_value() {
        Some(v) => FactorValue::Number(*v),
        None => match pos.buy_time.nullish_value() {
            Some(v) => FactorValue::Number(*v),
            None => FactorValue::Null,
        },
    };
    let buy_executed_at = opt_number_value(pos.buy_time.nullish_value().copied());
    let buy_executed_price = opt_number_value(
        pos.buy_executed_price_bnb.nullish_value().copied(),
    );

    let highest_price_since_last_buy =
        highest_bnb * js_or_zero(state.last_implied_bnb_usd);
    let highest_price_bnb_value = jf_f64_factor(&pos.highest_price_since_buy_bnb);

    let entry_market_cap = opt_number_value(pos.entry_market_cap_bnb.nullish_value().copied());
    let peak_mkt = if highest_bnb > 0.0 && state.total_supply > 0.0 {
        Some(highest_bnb * state.total_supply)
    } else {
        None
    };
    let highest_holder_count = jf_f64_factor(&pos.highest_holders_since_buy);
    let peak_profit = match &pos.peak_profit_pct {
        JsField::Value(v) => js_or_zero(*v),
        _ => 0.0,
    };
    let sec_since_peak = match &pos.highest_price_since_buy_at {
        JsField::Value(at) if js_truthy_f64(*at) => {
            Some(js_max_zero((now - *at) / 1000.0))
        }
        _ => None,
    };
    let mcap_rise_half_sec =
        if !pos.highest_price_since_buy_at.is_nullish() && pos.buy_time.truthy() {
            let at = pos.highest_price_since_buy_at.cmp_num();
            let bt = pos.buy_time.cmp_num();
            Some(js_max_zero((at - bt) / 2000.0))
        } else {
            None
        };
    let token_age_mcap40 = opt_number_value(pos.mcap40_token_age_sec.nullish_value().copied());

    let mut f = PositionFactors::new();
    f.insert_number("sinceEntryFamousNearLaunchBuys", since_famous_near_buys);
    f.insert_number(
        "sinceEntryFamousNearLaunchBuyBnb",
        since_famous_near_buy_bnb,
    );
    f.insert_number(
        "sinceEntryFamousLaunchZoneBuyBnb",
        since_launch_buy_bnb,
    );
    f.insert_number(
        "sinceEntryFamousLaunchZoneSellBnb",
        since_launch_sell_bnb,
    );
    f.insert_number(
        "sinceEntryFamousLaunchZoneNetBnb",
        since_launch_net_bnb,
    );
    f.insert_number("sinceEntryEqualBundleWallets", since_equal_bundle_wallets);
    f.insert("secSinceEntrySmallSellBundle", opt_number_value(esb_sec));
    f.insert_number("entrySmallSellBundleWallets", esb_wallets as f64);
    f.insert("buyPrice", buy_price);
    f.insert("buyPriceBnb", buy_price_bnb);
    f.insert("buyTime", buy_time_value);
    f.insert("buySignalAt", buy_signal_at);
    f.insert("buyExecutedAt", buy_executed_at);
    f.insert("buyExecutedPriceBnb", buy_executed_price);
    f.insert_number("holdDuration", hold_duration);
    f.insert_number("realHoldDuration", real_hold_duration);
    f.insert_number("profitPercent", profit_percent);
    f.insert_number("highestPriceSinceLastBuy", highest_price_since_last_buy);
    f.insert("highestPriceSinceLastBuyBnb", highest_price_bnb_value);
    f.insert(
        "drawdownFromHighestSinceLastBuy",
        opt_number_value(drawdown),
    );
    f.insert("entryMarketCap", entry_market_cap);
    f.insert("peakMarketCapSinceLastBuy", opt_number_value(peak_mkt));
    f.insert("highestHolderCountSinceLastBuy", highest_holder_count);
    f.insert(
        "holderDrawdownFromHighestSinceLastBuy",
        opt_number_value(holder_drawdown),
    );
    f.insert_number("peakProfitPct", peak_profit);
    f.insert("secSincePeak", opt_number_value(sec_since_peak));
    f.insert("mcapPeakBnb", opt_number_value(peak_mkt));
    f.insert("secSinceMcapPeak", opt_number_value(sec_since_peak));
    f.insert("mcapRiseHalfSec", opt_number_value(mcap_rise_half_sec));
    f.insert("tokenAgeAtMcap40Sec", token_age_mcap40);
    f
}

/// No-position default positionFactors (JS `_buildFactorMap` default literal).
pub fn position_factors_default() -> PositionFactors {
    let mut f = PositionFactors::new();
    f.insert("sinceEntryFamousNearLaunchBuys", FactorValue::Null);
    f.insert("sinceEntryFamousNearLaunchBuyBnb", FactorValue::Null);
    f.insert("sinceEntryFamousLaunchZoneBuyBnb", FactorValue::Null);
    f.insert("sinceEntryFamousLaunchZoneSellBnb", FactorValue::Null);
    f.insert("sinceEntryFamousLaunchZoneNetBnb", FactorValue::Null);
    f.insert("sinceEntryEqualBundleWallets", FactorValue::Null);
    f.insert("secSinceEntrySmallSellBundle", FactorValue::Null);
    f.insert_number("entrySmallSellBundleWallets", 0.0);
    f.insert_number("buyPrice", 0.0);
    f.insert_number("buyPriceBnb", 0.0);
    f.insert("buyTime", FactorValue::Null);
    f.insert("buySignalAt", FactorValue::Null);
    f.insert("buyExecutedAt", FactorValue::Null);
    f.insert("buyExecutedPriceBnb", FactorValue::Null);
    f.insert_number("holdDuration", 0.0);
    f.insert_number("realHoldDuration", 0.0);
    f.insert_number("profitPercent", 0.0);
    f.insert("highestPriceSinceLastBuy", FactorValue::Null);
    f.insert_number("highestPriceSinceLastBuyBnb", 0.0);
    f.insert("drawdownFromHighestSinceLastBuy", FactorValue::Null);
    f.insert("peakMarketCapSinceLastBuy", FactorValue::Null);
    f.insert("entryMarketCap", FactorValue::Null);
    f.insert("highestHolderCountSinceLastBuy", FactorValue::Null);
    f.insert("holderDrawdownFromHighestSinceLastBuy", FactorValue::Null);
    f.insert("peakProfitPct", FactorValue::Null);
    f.insert("secSincePeak", FactorValue::Null);
    f.insert("mcapPeakBnb", FactorValue::Null);
    f.insert("secSinceMcapPeak", FactorValue::Null);
    f.insert("mcapRiseHalfSec", FactorValue::Null);
    f.insert("tokenAgeAtMcap40Sec", FactorValue::Null);
    f
}

/// `_buildFactorMap` head: advance `peakProfitPct` running max on all positions.
pub fn advance_peak_profit_pct(state: &mut TokenState) {
    let rel = state._rel_price_bnb;
    for pos in state._positions.values_mut() {
        let buy = pos.buy_price_bnb.cmp_num();
        if buy > 0.0 && rel > 0.0 {
            let p = ((rel - buy) / buy) * 100.0;
            let existing = pos.peak_profit_pct.cmp_num();
            if p > existing {
                pos.peak_profit_pct = JsField::Value(p);
            }
        }
    }
}

/// `_noteSlamEvent(state, ts, bn, li, isBuy, bnb, wallet, priceAcceptedBnb)`.
pub fn note_slam_event(
    state: &mut TokenState,
    ts: TimeMs,
    bn: Option<i64>,
    li: Option<i64>,
    is_buy: bool,
    bnb: f64,
    wallet: Option<&str>,
    price_accepted_bnb: Option<f64>,
) {
    if !ts.is_finite() {
        return;
    }
    let base = if !state.created_at_ms_null && state.created_at_ms.is_finite() {
        state.created_at_ms
    } else {
        state.first_tick_at.unwrap_or(f64::NAN)
    };
    if base.is_finite() && ts - base > SLAM_RING_MAX_MS {
        if state._slam_ring.as_ref().map_or(false, |r| !r.is_empty()) {
            state._slam_ring = None;
        }
        return;
    }
    let w = match wallet {
        Some(s) if !s.is_empty() => Some(s.to_lowercase()),
        _ => None,
    };
    let p = match price_accepted_bnb {
        Some(x) if x > 0.0 => Some(x),
        _ => None,
    };
    let bnb_clean = if bnb > 0.0 { bnb } else { 0.0 };
    let ring = state._slam_ring.get_or_insert_with(Vec::new);
    ring.push(SlamEvent {
        ts,
        bn,
        li,
        buy: is_buy,
        bnb: bnb_clean,
        w,
        p,
    });
    if ring.len() > SLAM_RING_MAX_LEN {
        let cut = ring.len() - SLAM_RING_MAX_LEN;
        ring.drain(0..cut);
    }
}

struct SlamBlock {
    ref_price: Option<f64>,
    sell_bnb: f64,
    sellers: IndexMap<String, f64>,
    vol_before: f64,
}

struct PendingSlam {
    ts: f64,
    sell_bnb: f64,
    top_seller_bnb: f64,
    drop_pct: f64,
    vol_before: f64,
    cum_buy: f64,
    slam_block: Option<i64>,
}

/// `getSlamNoCoverExit(token, nowMs)` (nowMs unused; returns FaError::JsTypeError
/// for the null-bn first-processed-event shape, verbatim JS message).
pub fn get_slam_no_cover_exit_impl(
    state: &TokenState,
    _now_ms: TimeMs,
) -> Result<Option<SlamHit>, FaError> {
    let ring = match &state._slam_ring {
        Some(r) if r.len() >= 2 => r,
        _ => return Ok(None),
    };
    let mut evs = ring.clone();
    evs.sort_by(|a, b| {
        if let (Some(ab), Some(bb)) = (a.bn, b.bn) {
            if ab != bb {
                return ab.cmp(&bb);
            }
            if let (Some(al), Some(bl)) = (a.li, b.li) {
                if al != bl {
                    return al.cmp(&bl);
                }
            }
        }
        let diff = a.ts - b.ts;
        if diff < 0.0 {
            std::cmp::Ordering::Less
        } else if diff > 0.0 {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Equal
        }
    });

    let pos_key = match state._last_position_key.as_deref() {
        Some(k) if !k.is_empty() => k,
        _ => "default",
    };
    let entry_ms: Option<f64> = state._positions.get(pos_key).and_then(|p| {
        match p.buy_signal_at.nullish_value() {
            Some(v) => Some(*v),
            None => p.buy_time.nullish_value().copied(),
        }
    });
    let finite_entry = entry_ms.filter(|e| e.is_finite());

    let mut entered = false;
    let mut cur_bn: Option<i64> = None;
    let mut blk: Option<SlamBlock> = None;
    let mut last_rel: Option<f64> = None;
    let mut cum_vol = 0.0f64;
    let mut pending: Option<PendingSlam> = None;
    let mut hit: Option<SlamHit> = None;

    for t in evs.iter() {
        if !entered {
            if let Some(e) = finite_entry {
                if t.ts < e {
                    if let Some(p) = t.p {
                        if p > 0.0 {
                            last_rel = Some(p);
                        }
                    }
                    if t.bnb >= SLAM_MIN_DUST_BNB {
                        cum_vol += t.bnb;
                    }
                    continue;
                }
            }
            entered = true;
            cur_bn = None;
            blk = None;
        }
        if t.bn != cur_bn {
            cur_bn = t.bn;
            blk = Some(SlamBlock {
                ref_price: last_rel,
                sell_bnb: 0.0,
                sellers: IndexMap::new(),
                vol_before: cum_vol,
            });
        }
        if let Some(p) = t.p {
            if p > 0.0 {
                last_rel = Some(p);
            }
        }
        let dust = !(t.bnb >= SLAM_MIN_DUST_BNB);
        if !dust {
            cum_vol += t.bnb;
        }
        // JS accesses `blk.sellBnb` on a null `blk` (first processed event with
        // bn === null while curBn === null) -> TypeError.
        let block = match blk.as_mut() {
            Some(b) => b,
            None => {
                return Err(FaError::JsTypeError {
                    message: "Cannot read properties of null (reading 'sellBnb')"
                        .to_string(),
                })
            }
        };
        if !dust {
            if let Some(w) = t.w.as_deref() {
                if !w.is_empty() && !t.buy {
                    block.sell_bnb += t.bnb;
                    let prev = block.sellers.get(w).copied().unwrap_or(0.0);
                    block.sellers.insert(w.to_string(), prev + t.bnb);
                }
            }
        }
        let price = last_rel;
        if let Some(pend) = pending.as_mut() {
            if !dust && t.buy {
                pend.cum_buy += t.bnb;
            }
            if t.ts >= pend.ts + SLAM_OBSERVE_MS && price.map_or(false, |p| p > 0.0) {
                let cover = if pend.sell_bnb > 0.0 {
                    pend.cum_buy / pend.sell_bnb
                } else {
                    f64::INFINITY
                };
                if cover < SLAM_MAX_COVER_RATIO {
                    let p_price = match price {
                        Some(p) => p,
                        None => f64::NAN,
                    };
                    hit = Some(SlamHit {
                        hit_ms: t.ts,
                        hit_bn: t.bn,
                        hit_li: t.li,
                        price: p_price,
                        sell_bnb: pend.sell_bnb,
                        top_seller_bnb: pend.top_seller_bnb,
                        drop_pct: pend.drop_pct,
                        vol_before: pend.vol_before,
                        cum_buy_bnb: pend.cum_buy,
                        cover,
                        delay_ms: t.ts - pend.ts,
                        slam_block: pend.slam_block,
                    });
                    break;
                }
                pending = None;
            }
        }
        let can_detect = pending.is_none() && hit.is_none();
        if can_detect
            && block.sell_bnb >= SLAM_MIN_BLOCK_SELL_BNB
            && price.map_or(false, |p| p > 0.0)
            && block.ref_price.map_or(false, |r| r > 0.0)
        {
            let mut max_sel = 0.0f64;
            for v in block.sellers.values() {
                if *v > max_sel {
                    max_sel = *v;
                }
            }
            let p_price = match price {
                Some(p) => p,
                None => f64::NAN,
            };
            let ref_price = match block.ref_price {
                Some(r) => r,
                None => f64::NAN,
            };
            let drop = (p_price / ref_price - 1.0) * 100.0;
            if max_sel >= SLAM_MIN_TOP_SELLER_BNB
                && drop <= -SLAM_MIN_DROP_PCT
                && block.vol_before <= SLAM_MAX_PRE_VOL_BNB
            {
                pending = Some(PendingSlam {
                    ts: t.ts,
                    sell_bnb: block.sell_bnb,
                    top_seller_bnb: max_sel,
                    drop_pct: drop,
                    vol_before: block.vol_before,
                    cum_buy: 0.0,
                    slam_block: t.bn,
                });
            }
        }
    }

    let hit = match hit {
        Some(h) => h,
        None => return Ok(None),
    };
    let last = match evs.last() {
        Some(l) => l,
        None => return Ok(None),
    };
    if !(hit.hit_ms == last.ts && hit.hit_bn == last.bn && hit.hit_li == last.li) {
        return Ok(None);
    }
    Ok(Some(hit))
}

/// T4f helper used by T4e `_roundTripNoteTick`: post-fill rt wave grouping.
/// Mutates only `_pwRtWaveGroups` / `_pwRtWaveMax` on each position.
pub fn note_post_fill_rt_wave(
    state: &mut TokenState,
    tick: &crate::types::FaTick,
    _wallet_addr: &str,
    own_ord: f64,
    ord: f64,
    same: i64,
) {
    if !(same > 0) || state._positions.is_empty() {
        return;
    }
    if !(own_ord >= 1e7 && ord >= 1e7) {
        return;
    }
    let ev_ts = match tick.vt {
        Some(v) if v.is_finite() => v,
        _ => match tick.timestamp {
            Some(v) if v.is_finite() => v,
            _ => return,
        },
    };
    let wk = format!(
        "{}|{}",
        jsnum::number_to_string(jsnum::floor(own_ord / 1e7)),
        jsnum::number_to_string(jsnum::floor(ord / 1e7))
    );
    for pos in state._positions.values_mut() {
        let groups_truthy = matches!(pos._pw_rt_wave_groups, JsField::Value(_));
        if !groups_truthy {
            continue;
        }
        let buy_time = match pos.buy_time.nullish_value() {
            Some(v) => *v,
            None => continue,
        };
        let elapsed = ev_ts - buy_time;
        if !(elapsed >= 0.0 && elapsed <= POST_FILL_RT_WAVE_WINDOW_MS) {
            continue;
        }
        let prev_max = pos._pw_rt_wave_max.or_zero_i64();
        let wc = {
            let groups = match &mut pos._pw_rt_wave_groups {
                JsField::Value(g) => g,
                _ => continue,
            };
            let wc = groups.get(&wk).copied().unwrap_or(0) + 1;
            groups.insert(wk.clone(), wc);
            wc
        };
        if wc > prev_max {
            pos._pw_rt_wave_max = JsField::Value(wc);
        }
    }
}

/// Write point Step 9: `_nbCumBnb` accumulation (before T4e/T4b step 10/11).
pub fn nb_cum_bnb_tick(state: &mut TokenState, is_buy: bool, bnb_amount: f64, ts: TimeMs) {
    if !(is_buy && bnb_amount > 0.0 && !state._positions.is_empty()) {
        return;
    }
    let key = match state._last_position_key.as_deref() {
        Some(k) => k.to_string(),
        None => return,
    };
    let pos = match state._positions.get_mut(&key) {
        Some(p) => p,
        None => return,
    };
    if pos._nb_anchor_ms.is_nullish() {
        return;
    }
    let anchor = pos._nb_anchor_ms.cmp_num();
    let anchor_next_sec = jsnum::floor(anchor / 1000.0) * 1000.0 + 1000.0;
    if ts >= anchor_next_sec {
        let prev = pos._nb_cum_bnb.or_zero();
        pos._nb_cum_bnb = JsField::Value(prev + bnb_amount);
    }
}

/// Write point Step 32 (accepted price block): per-position peaks,
/// `mcap40TokenAgeSec`, `highestHoldersSinceBuy`, pending `peakAny`.
pub fn accepted_position_peaks(state: &mut TokenState, price_bnb: f64, ts: TimeMs) {
    let total_supply = state.total_supply;
    let holder_count = state.holder_count as f64;
    let created_at = state.created_at_ms;
    let cap = SELL_CAP_LINES.mega_cap_bnb;
    for pos in state._positions.values_mut() {
        if price_bnb > pos.highest_price_since_buy_bnb.cmp_num() {
            pos.highest_price_since_buy_bnb = JsField::Value(price_bnb);
            pos.highest_price_since_buy_at = JsField::Value(ts);
        }
        if pos.mcap40_token_age_sec.is_nullish()
            && total_supply > 0.0
            && pos.highest_price_since_buy_bnb.cmp_num() * total_supply >= cap
        {
            pos.mcap40_token_age_sec =
                JsField::Value(js_max_zero((ts - created_at) / 1000.0));
        }
        if holder_count > pos.highest_holders_since_buy.cmp_num() {
            pos.highest_holders_since_buy = JsField::Value(holder_count);
            pos.highest_holders_since_buy_at = JsField::Value(ts);
        }
    }
    if let Some(pend) = state._pending_buy_fire.as_mut() {
        if price_bnb > pend.peak_any_bnb {
            pend.peak_any_bnb = price_bnb;
            pend.peak_any_at = Some(ts);
        }
    }
}

/// Write point Step 34.7 (priceReliable): pending `peakRelBnb`.
pub fn pending_fire_peak_rel(state: &mut TokenState, price_bnb: f64) {
    if let Some(pend) = state._pending_buy_fire.as_mut() {
        if price_bnb > pend.peak_rel_bnb {
            pend.peak_rel_bnb = price_bnb;
        }
    }
}

/// Wallet slot 4: `_firstBlockBuyerBnb` accumulation (raw wallet case).
pub fn wallet_first_block_buyer_bnb(
    state: &mut TokenState,
    is_buy: bool,
    bnb_amount: f64,
    block_number: Option<i64>,
    wallet_addr: Option<&str>,
) {
    if !(is_buy && bnb_amount > 0.0) {
        return;
    }
    let w = match wallet_addr {
        Some(w) if !w.is_empty() => w,
        _ => return,
    };
    let (Some(bn), Some(fbn)) = (block_number, state.first_block_number) else {
        return;
    };
    if bn != fbn {
        return;
    }
    let prev = state
        ._first_block_buyer_bnb
        .get(w)
        .copied()
        .map(js_or_zero)
        .unwrap_or(0.0);
    state
        ._first_block_buyer_bnb
        .insert(w.to_string(), prev + bnb_amount);
}

/// Wallet slot 11: `_bcRing` push (only when `_bcRingEnabled === true`).
pub fn wallet_bc_ring_push(
    state: &mut TokenState,
    enabled: bool,
    ts: TimeMs,
    is_buy: bool,
    wallet_addr: Option<&str>,
    bnb_amount: f64,
) {
    if !enabled {
        return;
    }
    let slot = state
        ._bc_ring
        .get_or_insert_with(|| Some(Vec::new()));
    if slot.is_none() {
        *slot = Some(Vec::new());
    }
    let ring = match slot {
        Some(r) => r,
        None => return,
    };
    ring.push(BcRingEntry::runtime(
        ts,
        if is_buy { "buy" } else { "sell" },
        wallet_addr,
        bnb_amount,
    ));
    if ring.len() > BURST_CREW_RING_MAX {
        let cut = ring.len() - BURST_CREW_RING_MAX;
        ring.drain(0..cut);
    }
}

/// Wallet slot 13: `_fbExitAt` latch (strictly after T4e round-trip note).
pub fn wallet_fb_exit_check(
    state: &mut TokenState,
    wallet_addr: &str,
    is_buy: bool,
    ts: Option<TimeMs>,
) {
    if is_buy || state._positions.is_empty() {
        return;
    }
    let key = match state._last_position_key.as_deref() {
        Some(k) => k.to_string(),
        None => return,
    };
    let buy_tok = state
        ._rt_wallet_buy_tok
        .get(wallet_addr)
        .copied()
        .map(js_or_zero)
        .unwrap_or(0.0);
    let sell_tok = state
        ._rt_wallet_sell_tok
        .get(wallet_addr)
        .copied()
        .map(js_or_zero)
        .unwrap_or(0.0);
    if !(sell_tok > 0.0 && rt_approx_eq(buy_tok, sell_tok)) {
        return;
    }
    let pos = match state._positions.get_mut(&key) {
        Some(p) => p,
        None => return,
    };
    if !pos._fb_exit_at.is_nullish() {
        return;
    }
    let watch_has = match &pos._fb_exit_watch {
        JsField::Value(set) => set.contains(wallet_addr),
        _ => false,
    };
    if !watch_has {
        return;
    }
    let entry_at: Option<f64> = match (&pos.buy_signal_at, &pos.buy_time) {
        (JsField::Value(s), _) if s.is_finite() => Some(*s),
        (_, JsField::Value(b)) if b.is_finite() => Some(*b),
        _ => None,
    };
    let fb_ts = match ts {
        Some(v) => v,
        None => return,
    };
    if let Some(entry) = entry_at {
        if fb_ts >= entry && fb_ts - entry <= FIRST_BLOCK_BUYER_EXIT_WINDOW_MS {
            pos._fb_exit_at = JsField::Value(fb_ts);
            pos._fb_exit_wallet = JsField::Value(wallet_addr.to_string());
        }
    }
}

fn fallback_pos<'a>(
    state: &'a TokenState,
    position_key: Option<&str>,
) -> Option<&'a PositionState> {
    let key = position_key.unwrap_or("default");
    if let Some(p) = state._positions.get(key) {
        return Some(p);
    }
    match state._last_position_key.as_deref() {
        Some(k) if !k.is_empty() => state._positions.get(k),
        _ => None,
    }
}

fn fallback_pos_mut<'a>(
    state: &'a mut TokenState,
    position_key: Option<&str>,
) -> Option<&'a mut PositionState> {
    let key = position_key.unwrap_or("default").to_string();
    if state._positions.contains_key(&key) {
        return state._positions.get_mut(&key);
    }
    match state._last_position_key.as_deref() {
        Some(k) if !k.is_empty() => {
            let k = k.to_string();
            state._positions.get_mut(&k)
        }
        _ => None,
    }
}

impl FactorAggregator {
    pub fn set_buy_state(
        &mut self,
        token: &str,
        buy_state: &BuyState,
        position_key: &str,
        now_ms: TimeMs,
    ) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        let pend = state._pending_buy_fire.clone();
        let anchor_bnb = buy_state.buy_price_bnb.map(js_or_zero).unwrap_or(0.0);
        let prev_pos = state._positions.get(position_key);
        let prev_entry_mcap = prev_pos.and_then(|p| {
            if p.entry_market_cap_bnb.is_nullish() {
                None
            } else {
                match &p.entry_market_cap_bnb {
                    JsField::Value(v) => Some(*v),
                    _ => None,
                }
            }
        });
        let init_buy_time = match buy_state.buy_time {
            Some(v) if js_truthy_f64(v) => v,
            _ => now_ms,
        };
        let pend_peak_any = pend.as_ref().map_or(0.0, |p| p.peak_any_bnb);
        let init_high = crate::util::js_math_max_values(&[
            anchor_bnb,
            js_or_zero(state.current_price_bnb),
            pend_peak_any,
        ]);
        let init_mcap40 = if state.total_supply > 0.0
            && init_high * state.total_supply >= SELL_CAP_LINES.mega_cap_bnb
        {
            let peak_time = match pend.as_ref().and_then(|p| p.peak_any_at) {
                Some(t) if js_truthy_f64(t) => t,
                _ => init_buy_time,
            };
            JsField::Value(js_max_zero((peak_time - state.created_at_ms) / 1000.0))
        } else {
            JsField::Null
        };
        let buy_signal_at = match buy_state.buy_signal_at {
            Some(v) => JsField::Value(v),
            None => match buy_state.buy_time {
                Some(v) => JsField::Value(v),
                None => JsField::Null,
            },
        };
        let buy_price_usd = match buy_state.buy_price_usd {
            Some(v) if js_truthy_f64(v) => JsField::Value(v),
            _ => JsField::Null,
        };
        let buy_executed_price = match buy_state.buy_executed_price_bnb {
            Some(v) => JsField::Value(v),
            None => JsField::Null,
        };
        let entry_mcap = match prev_entry_mcap {
            Some(v) => JsField::Value(v),
            None => {
                if anchor_bnb > 0.0 && state.total_supply > 0.0 {
                    JsField::Value(anchor_bnb * state.total_supply)
                } else {
                    JsField::Null
                }
            }
        };
        let high_at = match pend.as_ref().and_then(|p| p.peak_any_at) {
            Some(t) if js_truthy_f64(t) => t,
            _ => match buy_state.buy_time {
                Some(t) if js_truthy_f64(t) => t,
                _ => now_ms,
            },
        };
        let holders_at = match buy_state.buy_time {
            Some(t) if js_truthy_f64(t) => t,
            _ => now_ms,
        };
        let peak_profit = match pend.as_ref() {
            Some(p) if p.peak_rel_bnb > 0.0 && anchor_bnb > 0.0 => {
                let hi = js_max2(anchor_bnb, p.peak_rel_bnb);
                js_max_zero((hi / anchor_bnb - 1.0) * 100.0)
            }
            _ => 0.0,
        };
        let mut watch = IndexSet::new();
        for (w, b) in state._first_block_buyer_bnb.iter() {
            if *b >= FIRST_BLOCK_BUYER_MIN_BNB {
                let net = state
                    ._wallet_net_tokens
                    .get(w)
                    .copied()
                    .map(js_or_zero)
                    .unwrap_or(0.0);
                if net > 0.0 {
                    watch.insert(w.clone());
                }
            }
        }
        let pos = PositionState {
            buy_price_bnb: JsField::Value(anchor_bnb),
            buy_price_usd,
            buy_time: JsField::Value(init_buy_time),
            buy_signal_at,
            buy_executed_price_bnb: buy_executed_price,
            entry_market_cap_bnb: entry_mcap,
            entry_famous_near_launch_buys: JsField::Value(js_or_zero(
                state._famous_near_launch_buys as f64,
            )),
            entry_famous_near_launch_buy_bnb: JsField::Value(js_or_zero(
                state._famous_near_launch_buy_bnb,
            )),
            entry_famous_launch_zone_buy_bnb: JsField::Value(js_or_zero(
                state._famous_launch_zone_buy_bnb,
            )),
            entry_famous_launch_zone_sell_bnb: JsField::Value(js_or_zero(
                state._famous_launch_zone_sell_bnb,
            )),
            entry_max_equal_bundle_wallets: JsField::Value(js_or_zero(
                state._max_equal_bundle_wallets as f64,
            )),
            highest_price_since_buy_bnb: JsField::Value(init_high),
            highest_price_since_buy_at: JsField::Value(high_at),
            mcap40_token_age_sec: init_mcap40,
            highest_holders_since_buy: JsField::Value(js_or_zero(
                state.holder_count as f64,
            )),
            highest_holders_since_buy_at: JsField::Value(holders_at),
            peak_profit_pct: JsField::Value(peak_profit),
            _fb_exit_watch: JsField::Value(watch),
            _fb_exit_at: JsField::Null,
            _fb_exit_wallet: JsField::Null,
            _nb_anchor_ms: JsField::Value(init_buy_time),
            _nb_cum_bnb: JsField::Value(0.0),
            _pw_pair_count_at_fill: JsField::Value(js_or_zero(
                state._sb_eq_bnb_pair_count as f64,
            )),
            _pw_rt_wave_groups: JsField::Value(IndexMap::new()),
            _pw_rt_wave_max: JsField::Value(0),
        };
        state._max_equal_bundle_wallets = 0;
        if state._bundle_counting_since.is_none() {
            state._bundle_counting_since = Some(if js_truthy_f64(init_buy_time) {
                init_buy_time
            } else {
                now_ms
            });
        }
        state._positions.insert(position_key.to_string(), pos);
        state._last_position_key = Some(position_key.to_string());
        state._pending_buy_fire = None;
    }

    pub fn clear_buy_state(&mut self, token: &str, position_key: &str) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        state._positions.shift_remove(position_key);
        if state._last_position_key.as_deref() == Some(position_key) {
            state._last_position_key = state._positions.keys().last().cloned();
        }
        if state._positions.is_empty() {
            state._bc_arm = Some(None);
            state._entry_premise = None;
        }
    }

    pub fn mark_buy_fire(&mut self, token: &str, fire_price_bnb: f64) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        let peak_any_bnb = js_max2(
            js_or_zero(fire_price_bnb),
            js_or_zero(state.current_price_bnb),
        );
        state._pending_buy_fire = Some(PendingBuyFire {
            peak_any_bnb,
            peak_any_at: None,
            peak_rel_bnb: 0.0,
        });
    }

    pub fn clear_buy_fire(&mut self, token: &str) {
        if let Some(state) = self.states.get_mut(token) {
            state._pending_buy_fire = None;
        }
    }

    pub fn mark_bought_by_point_type(&mut self, token: &str, point_type: Option<&str>) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        if state._bought_by_point_type.is_some() {
            return;
        }
        let pt = match point_type {
            Some(s) if !s.is_empty() => s,
            _ => return,
        };
        state._bought_by_point_type = Some(pt.to_string());
    }

    pub fn mark_entry_activity(&mut self, token: &str, as_of_ms: TimeMs) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        if state._entry_act_total_bnb30s.is_some() {
            return;
        }
        if !as_of_ms.is_finite() {
            return;
        }
        let lo = as_of_ms - 30000.0;
        let mut act30 = 0.0f64;
        for e in &state._activity_events {
            let ts = match e.get("ts") {
                Some(v) => value_to_number(v),
                None => f64::NAN,
            };
            if ts >= lo && ts <= as_of_ms {
                let bnb = match e.get("bnb") {
                    Some(v) => value_to_number(v),
                    None => f64::NAN,
                };
                act30 += bnb;
            }
        }
        if act30.is_finite() {
            state._entry_act_total_bnb30s = Some(act30);
        }
    }

    pub fn mark_entry_weak_zhuang(&mut self, token: &str, is_weak: bool) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        if state._entry_weak_zhuang_shape.is_some() {
            return;
        }
        state._entry_weak_zhuang_shape = Some(if is_weak { 1 } else { 0 });
    }

    pub fn set_entry_premise(&mut self, token: &str, premise: PremiseArg) -> bool {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return false,
        };
        match premise {
            PremiseArg::Clear => {
                state._entry_premise = None;
                true
            }
            PremiseArg::Set(input) => {
                let confirm_type_id = match &input.confirm_type_id {
                    Some(s) if !s.is_empty() => s.clone(),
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
                let confirm_condition = match &input.confirm_condition {
                    Some(s) => {
                        if s.trim().is_empty() {
                            return false;
                        }
                        Some(s.clone())
                    }
                    None => None,
                };
                let confirm_gate = !matches!(input.confirm_gate, Some(false));
                state._entry_premise = Some(EntryPremise {
                    confirm_type_id,
                    since_ms,
                    timeout_ms,
                    confirm_gate,
                    confirm_condition,
                    failed: false,
                    confirmed: false,
                    confirmed_at_ms: None,
                    checking: false,
                });
                true
            }
        }
    }

    pub fn mark_entry_premise_failed(&mut self, token: &str) -> bool {
        let p = match self
            .states
            .get_mut(token)
            .and_then(|s| s._entry_premise.as_mut())
        {
            Some(p) => p,
            None => return false,
        };
        if p.confirmed || p.failed {
            return false;
        }
        p.failed = true;
        true
    }

    pub fn get_entry_premise(&self, token: &str) -> Option<EntryPremise> {
        self.states
            .get(token)
            .and_then(|s| s._entry_premise.clone())
    }

    pub fn revert_entry_anchors(&mut self, token: &str) -> bool {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return false,
        };
        state._bundle_counting_since = None;
        state._entry_bundle_buy_clusters = 0;
        state._entry_bundle_pair_min_gap_sec = None;
        state._bundle_cluster_ts = None;
        state._bought_by_point_type = None;
        state._entry_act_total_bnb30s = None;
        state._entry_weak_zhuang_shape = None;
        true
    }

    pub fn mark_entry_premise_checking(&mut self, token: &str) -> bool {
        let p = match self
            .states
            .get_mut(token)
            .and_then(|s| s._entry_premise.as_mut())
        {
            Some(p) => p,
            None => return false,
        };
        if p.confirmed || p.checking {
            return false;
        }
        p.checking = true;
        true
    }

    pub fn release_entry_premise_checking(&mut self, token: &str) {
        if let Some(p) = self
            .states
            .get_mut(token)
            .and_then(|s| s._entry_premise.as_mut())
        {
            p.checking = false;
        }
    }

    pub fn confirm_entry_premise(&mut self, token: &str, at_ms: Option<TimeMs>) -> bool {
        let p = match self
            .states
            .get_mut(token)
            .and_then(|s| s._entry_premise.as_mut())
        {
            Some(p) => p,
            None => return false,
        };
        if p.confirmed {
            return false;
        }
        p.confirmed = true;
        p.confirmed_at_ms = match at_ms {
            Some(v) if v.is_finite() => Some(v),
            _ => None,
        };
        true
    }

    pub fn mark_last_exit_kind(&mut self, token: &str, kind: &str, at_ms: Option<TimeMs>) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        if !matches!(
            kind,
            "stall" | "downtrend" | "weak_zhuang" | "mm_exit" | "other"
        ) {
            return;
        }
        state._last_exit_kind = Some(kind.to_string());
        if let Some(at) = at_ms {
            if at.is_finite() {
                state._last_exit_at = Some(at);
            }
        }
    }

    pub fn mark_last_exit_weak_zhuang(&mut self, token: &str, hit: bool) {
        if let Some(state) = self.states.get_mut(token) {
            state._last_exit_weak_zhuang = Some(if hit { 1 } else { 0 });
        }
    }

    pub fn mark_rebought(&mut self, token: &str) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        if state._rebought.is_some() {
            return;
        }
        state._rebought = Some(1);
    }

    pub fn get_slam_no_cover_exit(
        &self,
        token: &str,
        now_ms: TimeMs,
    ) -> Result<Option<SlamHit>, FaError> {
        let state = match self.states.get(token) {
            Some(s) => s,
            None => return Ok(None),
        };
        get_slam_no_cover_exit_impl(state, now_ms)
    }

    pub fn get_first_block_buyer_exit(
        &self,
        token: &str,
        position_key: Option<&str>,
    ) -> Option<FirstBlockExit> {
        let state = self.states.get(token)?;
        let pos = fallback_pos(state, position_key)?;
        let at = match &pos._fb_exit_at {
            JsField::Value(v) => *v,
            _ => return None,
        };
        Some(FirstBlockExit {
            at_ms: at,
            wallet: pos._fb_exit_wallet.as_factor_value(),
        })
    }

    pub fn clear_first_block_buyer_exit(
        &mut self,
        token: &str,
        position_key: Option<&str>,
    ) {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return,
        };
        let pos = match fallback_pos_mut(state, position_key) {
            Some(p) => p,
            None => return,
        };
        pos._fb_exit_at = JsField::Null;
        pos._fb_exit_wallet = JsField::Null;
    }

    pub fn get_post_fill_buy_stats(
        &self,
        token: &str,
        position_key: Option<&str>,
    ) -> Option<PostFillBuyStats> {
        let state = self.states.get(token)?;
        let pos = fallback_pos(state, position_key)?;
        if pos._nb_anchor_ms.is_nullish() {
            return None;
        }
        let anchor = pos._nb_anchor_ms.cmp_num();
        let cum = pos._nb_cum_bnb.or_zero();
        Some(PostFillBuyStats {
            anchor_ms: anchor,
            cum_buy_bnb: cum,
        })
    }

    pub fn get_post_fill_wash_stats(
        &self,
        token: &str,
        position_key: Option<&str>,
    ) -> Option<PostFillWashStats> {
        let state = self.states.get(token)?;
        let pos = fallback_pos(state, position_key)?;
        if pos._pw_pair_count_at_fill.is_nullish() {
            return None;
        }
        let anchor_ms = pos.buy_time.nullish_value().copied();
        let cur = js_or_zero(state._sb_eq_bnb_pair_count as f64);
        let delta = js_max_zero(cur - pos._pw_pair_count_at_fill.cmp_num());
        Some(PostFillWashStats {
            anchor_ms,
            pair_count_delta: delta,
        })
    }

    pub fn get_post_fill_rt_wave_stats(
        &self,
        token: &str,
        position_key: Option<&str>,
        now_ms: JsOptF64,
    ) -> Option<PostFillRtWaveStats> {
        let state = self.states.get(token)?;
        let pos = fallback_pos(state, position_key)?;
        let buy_time = match pos.buy_time.nullish_value() {
            Some(v) => *v,
            None => return None,
        };
        let mut rt_wave_max = pos._pw_rt_wave_max.or_zero_i64();
        match now_ms {
            JsOptF64::Undefined => {}
            JsOptF64::Null => return None,
            JsOptF64::Number(x) => {
                if !x.is_finite() {
                    return None;
                }
                let elapsed = x - buy_time;
                if !(elapsed >= 0.0 && elapsed <= POST_FILL_RT_WAVE_WINDOW_MS) {
                    rt_wave_max = 0;
                }
            }
        }
        Some(PostFillRtWaveStats {
            anchor_ms: buy_time,
            rt_wave_max,
        })
    }

    pub fn get_holder_factors(
        &self,
        token: &str,
        position_key: &str,
        now_ms: TimeMs,
    ) -> Option<PositionFactors> {
        let state = self.states.get(token)?;
        let pos = state._positions.get(position_key)?;
        Some(position_factors(state, pos, now_ms))
    }

    pub fn get_open_positions(&self, token: &str, now_ms: TimeMs) -> Vec<OpenPosition> {
        let state = match self.states.get(token) {
            Some(s) => s,
            None => return Vec::new(),
        };
        state
            ._positions
            .iter()
            .map(|(k, pos)| OpenPosition {
                position_key: k.clone(),
                factors: position_factors(state, pos, now_ms),
            })
            .collect()
    }

    pub fn arm_burst_cooldown(
        &mut self,
        token: &str,
        t0_ms: TimeMs,
        own_wallets: &[String],
    ) -> bool {
        let state = match self.states.get_mut(token) {
            Some(s) => s,
            None => return false,
        };
        if !t0_ms.is_finite() {
            return false;
        }
        let mut own = IndexSet::new();
        for w in own_wallets {
            let lw = w.to_lowercase();
            if !lw.is_empty() {
                own.insert(lw);
            }
        }
        state._bc_arm = Some(Some(BurstArmState {
            t0_ms,
            own_wallets: own,
            own_wallets_as_set: true,
        }));
        true
    }

    pub fn get_burst_cooldown_view(
        &self,
        token: &str,
        cfg: Option<&richer_core::fa_shared_constants::BurstCooldownConfig>,
    ) -> Option<fa_pure_monitors::BurstCooldownView> {
        let state = self.states.get(token)?;
        let arm = state._bc_arm.as_ref()?.as_ref()?;
        let ring_owned: Vec<BurstCrewRow> = state
            ._bc_ring
            .as_ref()
            .and_then(|r| r.as_ref())
            .map(|ring| {
                ring.iter()
                    .map(|e| {
                        let ms = match &e.ms {
                            JsField::Value(v) => *v,
                            JsField::Null => 0.0,
                            _ => f64::NAN,
                        };
                        let side = match &e.side {
                            JsField::Value(s) => s.clone(),
                            _ => String::new(),
                        };
                        let w = match &e.w {
                            JsField::Value(s) => Some(s.clone()),
                            _ => None,
                        };
                        let bnb = match &e.bnb {
                            JsField::Value(v) => Some(*v),
                            JsField::Null => Some(0.0),
                            _ => None,
                        };
                        BurstCrewRow {
                            ms,
                            side,
                            w,
                            bnb,
                        }
                    })
                    .collect()
            })
            .unwrap_or_default();
        let own_hash: HashSet<String> = arm.own_wallets.iter().cloned().collect();
        let core_arm = BurstArm {
            t0_ms: arm.t0_ms,
            own_wallets: Some(own_hash),
        };
        let default_cfg = richer_core::fa_shared_constants::BURST_COOLDOWN_DEFAULTS;
        let cfg_ref = cfg.unwrap_or(&default_cfg);
        Some(fa_pure_monitors::build_burst_cooldown_view(
            Some(ring_owned.as_slice()),
            &core_arm,
            cfg_ref,
        ))
    }

    pub fn clear_burst_cooldown(&mut self, token: &str) {
        if let Some(state) = self.states.get_mut(token) {
            state._bc_arm = Some(None);
        }
    }
}
