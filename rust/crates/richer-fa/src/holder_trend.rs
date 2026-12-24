//! holderTrend state machine (JS L5963–6076) + 14-key factor emission
//! (JS L11699–11764). Faithfully replicates the >64 event ring-cut quirk
//! (when >64 events span ≤10 distinct blocks the whole buffer is cleared).

use indexmap::{IndexMap, IndexSet};

use crate::holder_trend_detector::HolderTrendDetector;
use crate::state::TokenState;
use crate::types::{FactorValue, HolderEvent, HolderSeriesPoint};
use crate::util::js_or_zero;

pub const HOLDER_SERIES_MAX_POINTS: usize = 8;
pub const HOLDER_TREND_SKIP_SLOTS: usize = 4;

/// `_pushHolderSeriesPoint(state, blockNumber)` — direct path (cover same block,
/// append new block, cap 8; distinct blocks always increments and write-once
/// sets `_holderExSniperStartBlock` on the 5th distinct block).
pub fn push_holder_series_point(state: &mut TokenState, block_number: i64) {
    let holder_count = state.holder_count;
    if let Some(last) = state._holder_series.last_mut() {
        if last.block == block_number {
            last.count = holder_count;
            return;
        }
    }
    state._holder_distinct_blocks += 1;
    if state._holder_ex_sniper_start_block.is_none()
        && state._holder_distinct_blocks == (HOLDER_TREND_SKIP_SLOTS + 1) as i64
    {
        state._holder_ex_sniper_start_block = Some(block_number);
    }
    state._holder_series.push(HolderSeriesPoint {
        block: block_number,
        count: holder_count,
    });
    if state._holder_series.len() > HOLDER_SERIES_MAX_POINTS {
        state._holder_series.remove(0);
    }
}

/// `_recordHolderEvent(state, blockNumber, walletAddr, isBuy, tokenAmount)`.
pub fn record_holder_event(
    state: &mut TokenState,
    block_number: i64,
    wallet: Option<String>,
    is_buy: bool,
    token_amount: f64,
) {
    state._holder_events.push(HolderEvent {
        block: block_number,
        wallet,
        buy: is_buy,
        amt: token_amount,
    });
    if state._holder_events.len() > 64 {
        let mut blocks_seen: IndexSet<i64> = IndexSet::new();
        let mut cut_at = state._holder_events.len();
        for i in (0..state._holder_events.len()).rev() {
            blocks_seen.insert(state._holder_events[i].block);
            if blocks_seen.len() > HOLDER_SERIES_MAX_POINTS + 2 {
                cut_at = i + 1;
                break;
            }
        }
        if cut_at > 0 {
            state._holder_events.drain(0..cut_at);
        }
    }
    state._holder_series_dirty = true;
}

fn event_wallet_truthy(w: &Option<String>) -> Option<&str> {
    match w {
        Some(s) if !s.is_empty() => Some(s.as_str()),
        _ => None,
    }
}

/// `_rebuildHolderSeries(state)` — stable sort by block, ExSniper boundary
/// write-once, reverse-replay window start state, forward replay to block-end
/// counts (order-independent under deferred out-of-order wallet ticks).
pub fn rebuild_holder_series(state: &mut TokenState) {
    if state._holder_events.is_empty() {
        state._holder_series_dirty = false;
        return;
    }
    state._holder_events.sort_by(|a, b| a.block.cmp(&b.block));
    if state._holder_ex_sniper_start_block.is_none() {
        let mut seen_blocks = 0usize;
        let mut prev_block: Option<i64> = None;
        for e in &state._holder_events {
            if prev_block != Some(e.block) {
                seen_blocks += 1;
                prev_block = Some(e.block);
            }
            if seen_blocks == HOLDER_TREND_SKIP_SLOTS + 1 {
                state._holder_ex_sniper_start_block = Some(e.block);
                break;
            }
        }
    }
    let mut blocks_desc: Vec<i64> = Vec::new();
    for i in (0..state._holder_events.len()).rev() {
        let b = state._holder_events[i].block;
        if blocks_desc.is_empty() || b != blocks_desc[blocks_desc.len() - 1] {
            blocks_desc.push(b);
            if blocks_desc.len() >= HOLDER_SERIES_MAX_POINTS {
                break;
            }
        }
    }
    let window_min_block = match blocks_desc.last() {
        Some(v) => *v,
        None => {
            state._holder_series_dirty = false;
            return;
        }
    };
    let mut touched: IndexMap<String, f64> = IndexMap::new();
    for e in &state._holder_events {
        if e.block < window_min_block {
            continue;
        }
        if let Some(w) = event_wallet_truthy(&e.wallet) {
            let delta = if e.buy { e.amt } else { -e.amt };
            let prev = js_or_zero(touched.get(w).copied().unwrap_or(0.0));
            touched.insert(w.to_string(), prev + delta);
        }
    }
    let mut start_count = state.holder_count;
    let mut start_net: IndexMap<String, f64> = IndexMap::new();
    for (w, delta_win) in touched.iter() {
        let final_net = js_or_zero(state._wallet_net_tokens.get(w).copied().unwrap_or(0.0));
        let before = final_net - *delta_win;
        start_net.insert(w.clone(), before);
        if final_net > 0.0 {
            start_count -= 1;
        }
        if before > 0.0 {
            start_count += 1;
        }
    }
    let mut series: Vec<HolderSeriesPoint> = Vec::new();
    let mut net_now = start_net;
    let mut cnt = start_count;
    let mut cur_block: Option<i64> = None;
    for e in &state._holder_events {
        if e.block < window_min_block {
            continue;
        }
        if cur_block != Some(e.block) {
            if let Some(cb) = cur_block {
                series.push(HolderSeriesPoint {
                    block: cb,
                    count: cnt,
                });
            }
            cur_block = Some(e.block);
        }
        let w = match event_wallet_truthy(&e.wallet) {
            Some(v) => v,
            None => continue,
        };
        let prev = js_or_zero(net_now.get(w).copied().unwrap_or(0.0));
        let cur = prev + if e.buy { e.amt } else { -e.amt };
        net_now.insert(w.to_string(), cur);
        if prev <= 0.0 && cur > 0.0 {
            cnt += 1;
        } else if prev > 0.0 && cur <= 0.0 {
            cnt -= 1;
        }
    }
    if let Some(cb) = cur_block {
        series.push(HolderSeriesPoint {
            block: cb,
            count: cnt,
        });
    }
    if series.len() > HOLDER_SERIES_MAX_POINTS {
        let cut = series.len() - HOLDER_SERIES_MAX_POINTS;
        series.drain(0..cut);
    }
    state._holder_series = series;
    state._holder_series_dirty = false;
}

/// 14-key holderTrend factor block (caller gates by `_needAny(_HOLDER_TREND_FACTOR_KEYS)`).
/// Rebuilds the deferred event series when dirty.
pub fn holder_trend_factors(
    state: &mut TokenState,
    detector: &HolderTrendDetector,
) -> IndexMap<String, FactorValue> {
    if state._holder_series_dirty {
        rebuild_holder_series(state);
    }
    let counts: Vec<f64> = state._holder_series.iter().map(|h| h.count as f64).collect();
    let mut out: IndexMap<String, FactorValue> = IndexMap::new();
    out.insert(
        "holderTrendDataPoints".to_string(),
        FactorValue::Number(counts.len() as f64),
    );
    if counts.len() >= 2 {
        let first_count = counts[0];
        let last_count = counts[counts.len() - 1];
        let growth_ratio = if first_count > 0.0 {
            ((last_count - first_count) / first_count) * 100.0
        } else {
            0.0
        };
        out.insert(
            "holderTrendGrowthRatio".to_string(),
            FactorValue::Number(growth_ratio),
        );
        let mut h_rise_count = 0usize;
        for i in 1..counts.len() {
            if counts[i] > counts[i - 1] {
                h_rise_count += 1;
            }
        }
        let rise_ratio = h_rise_count as f64 / (counts.len() - 1) as f64;
        out.insert(
            "holderTrendRiseRatio".to_string(),
            FactorValue::Number(rise_ratio),
        );
        if counts.len() >= 5 {
            let mut recent4_rise = 0usize;
            for i in (counts.len() - 4)..counts.len() {
                if counts[i] > counts[i - 1] {
                    recent4_rise += 1;
                }
            }
            out.insert(
                "holderTrendRecent4RiseCount".to_string(),
                FactorValue::Number(recent4_rise as f64),
            );
        } else {
            out.insert(
                "holderTrendRecent4RiseCount".to_string(),
                FactorValue::Null,
            );
        }
        out.insert(
            "holderTrendCV".to_string(),
            FactorValue::Number(detector.calculate_cv(&counts)),
        );
        let h_check_size = if counts.len() < 5 { counts.len() } else { 5 };
        let h_recent = &counts[counts.len() - h_check_size..];
        let mut decrease_count = 0usize;
        for i in 1..h_recent.len() {
            if h_recent[i] < h_recent[i - 1] {
                decrease_count += 1;
            }
        }
        out.insert(
            "holderTrendRecentDecreaseCount".to_string(),
            FactorValue::Number(decrease_count as f64),
        );
        let h_recent_denom = if h_recent.len() >= 2 {
            (h_recent.len() - 1) as f64
        } else {
            1.0
        };
        out.insert(
            "holderTrendRecentDecreaseRatio".to_string(),
            FactorValue::Number(decrease_count as f64 / h_recent_denom),
        );
        let mut consecutive_decreases = 0usize;
        let mut i = counts.len() - 1;
        while i > 0 {
            if counts[i] < counts[i - 1] {
                consecutive_decreases += 1;
                i -= 1;
            } else {
                break;
            }
        }
        out.insert(
            "holderTrendConsecutiveDecreases".to_string(),
            FactorValue::Number(consecutive_decreases as f64),
        );
        if counts.len() >= 4 {
            let h_direction = detector.confirm_direction(&counts);
            out.insert(
                "holderTrendHolderCountUp".to_string(),
                FactorValue::Number(h_direction.up),
            );
            out.insert(
                "holderTrendMedianUp".to_string(),
                FactorValue::Number(h_direction.median_up),
            );
            out.insert(
                "holderTrendSlope".to_string(),
                FactorValue::Number(js_or_zero(h_direction.relative_slope)),
            );
            out.insert(
                "holderTrendStrengthScore".to_string(),
                FactorValue::Number(detector.calculate_trend_strength(&counts).score),
            );
        }
    }
    let ex_counts: Vec<f64> = match state._holder_ex_sniper_start_block {
        None => Vec::new(),
        Some(start) => state
            ._holder_series
            .iter()
            .filter(|h| h.block >= start)
            .map(|h| h.count as f64)
            .collect(),
    };
    out.insert(
        "holderTrendDataPointsExSniper".to_string(),
        FactorValue::Number(ex_counts.len() as f64),
    );
    if ex_counts.len() >= 4 {
        let ex_direction = detector.confirm_direction(&ex_counts);
        out.insert(
            "holderTrendSlopeExSniper".to_string(),
            FactorValue::Number(js_or_zero(ex_direction.relative_slope)),
        );
    }
    out
}
