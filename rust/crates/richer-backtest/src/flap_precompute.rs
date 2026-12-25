//! Speculative precomputation of flap P0 fits (pure CPU, ~20ms each can
//! dominate replay). Runs over the loaded tick array at load time on a small
//! worker pool and returns `fingerprint -> p0` entries; FA uses an entry only
//! when the fingerprint of its actual first 35 fit ticks matches exactly, so
//! any prediction mismatch (prune/re-anchor, meta override, edge cases) simply
//! falls through to the normal inline fit with identical semantics.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use richer_core::jsnum::JsValue;
use richer_fa::flap_p0::{fit_flap_p0_pure, flap_p0_fingerprint_hex};
use richer_fa::types::FlapFitTick;
use richer_fa::FactorParams;

use crate::data_sources::TokenMetaMap;
use crate::engine_load::ReplayTick;

const OUTLIER_RATIO: f64 = 1000.0;

struct PredState {
    platform: Option<String>,
    launch_set: bool,
    done: bool,
    recent_prices: Vec<f64>,
    last_block: Option<i64>,
    last_log: Option<i64>,
    fit_ticks: Vec<FlapFitTick>,
}

#[allow(unused_assignments)]
fn median_recent(recent: &[f64]) -> f64 {
    let len = recent.len();
    if len == 3 {
        let (a, b, c) = (recent[0], recent[1], recent[2]);
        if a < b {
            if b < c { b } else if a < c { c } else { a }
        } else if a < c { a } else if b < c { c } else { b }
    } else if len == 4 {
        let mut a = recent[0];
        let mut b = recent[1];
        let mut c = recent[2];
        let mut d = recent[3];
        let mut t;
        if a > b { t = a; a = b; b = t; }
        if c > d { t = c; c = d; d = t; }
        if a > c { t = a; a = c; c = t; }
        if b > d { t = b; b = d; d = t; }
        if b > c { t = b; b = c; c = t; }
        c
    } else {
        let mut a = recent[0];
        let mut b = recent[1];
        let mut c = recent[2];
        let mut d = recent[3];
        let mut e = recent[4];
        let mut t;
        if a > b { t = a; a = b; b = t; }
        if d > e { t = d; d = e; e = t; }
        if c > e { t = c; c = e; e = t; }
        if c > d { t = c; c = d; d = t; }
        if a > d { t = a; a = d; d = t; }
        if a > c { t = a; a = c; c = t; }
        if b > e { t = b; b = e; e = t; }
        if b > d { t = b; b = d; d = t; }
        if b > c { t = b; b = c; c = t; }
        c
    }
}

/// Predict the first 35 `_launchFitTicks` for every flap token and compute
/// their P0 fits in parallel. Returns fingerprint -> p0 (only >0).
pub fn precompute_flap_p0_cache(
    ticks: &[ReplayTick],
    token_meta: &TokenMetaMap,
    params: &FactorParams,
    ignore_launch_price_bnb: bool,
    workers: usize,
) -> HashMap<String, f64> {
    if ignore_launch_price_bnb || ticks.is_empty() {
        return HashMap::new();
    }
    let mut states: HashMap<String, PredState> = HashMap::new();
    for t in ticks {
        let token = t.token_address.as_str();
        if token.is_empty() || !(t.timestamp.is_finite() && t.timestamp != 0.0) {
            continue;
        }
        let st = states.entry(token.to_string()).or_insert_with(|| {
            let launch_set = token_meta
                .get(token)
                .and_then(|m| m.get("launchPriceBnb"))
                .and_then(|v| v.as_f64())
                .map_or(false, |v| v > 0.0);
            PredState {
                platform: if t.platform.is_empty() {
                    None
                } else {
                    Some(t.platform.clone())
                },
                launch_set,
                done: launch_set,
                recent_prices: Vec::new(),
                last_block: None,
                last_log: None,
                fit_ticks: Vec::new(),
            }
        });
        if st.done {
            continue;
        }
        if !matches!(st.platform.as_deref(), Some(p) if !p.is_empty()) && !t.platform.is_empty() {
            st.platform = Some(t.platform.clone());
        }
        let mut chain_late = false;
        if t.block_number.is_finite() && t.log_index.is_finite() {
            let bn = t.block_number as i64;
            let li = t.log_index as i64;
            if let Some(lb) = st.last_block {
                let ll = st.last_log.unwrap_or(0);
                if bn < lb || (bn == lb && li <= ll) {
                    chain_late = true;
                } else {
                    st.last_block = Some(bn);
                    st.last_log = Some(li);
                }
            } else {
                st.last_block = Some(bn);
                st.last_log = Some(li);
            }
        }
        let price_bnb = t.price_bnb;
        let mut price_outlier = false;
        if !chain_late && price_bnb > 0.0 {
            let mut accepted = true;
            let len = st.recent_prices.len();
            if len >= 3 {
                let mid = median_recent(&st.recent_prices);
                if mid > 0.0 && (price_bnb > mid * OUTLIER_RATIO || price_bnb < mid / OUTLIER_RATIO) {
                    accepted = false;
                }
            }
            if accepted {
                st.recent_prices.push(price_bnb);
                if st.recent_prices.len() > 5 {
                    st.recent_prices.remove(0);
                }
            } else {
                price_outlier = true;
            }
        }
        let price_reliable = !chain_late
            && price_bnb > 0.0
            && !price_outlier
            && t.bnb_amount >= params.min_price_update_bnb;
        if price_reliable
            && st.platform.as_deref() == Some("flap")
            && !st.launch_set
            && st.fit_ticks.len() < 35
            && t.token_amount > 0.0
        {
            st.fit_ticks.push(FlapFitTick::from_js_values(
                JsValue::Str(t.trade_type.clone()),
                t.bnb_amount,
                t.token_amount,
                price_bnb,
            ));
            if st.fit_ticks.len() >= 35 {
                st.done = true;
            }
        }
    }
    let jobs: Vec<Vec<FlapFitTick>> = states
        .into_values()
        .filter(|s| s.fit_ticks.len() == 35)
        .map(|s| s.fit_ticks)
        .collect();
    if jobs.is_empty() {
        return HashMap::new();
    }
    let out: Mutex<HashMap<String, f64>> = Mutex::new(HashMap::new());
    let next = AtomicUsize::new(0);
    let workers = workers.max(1).min(jobs.len());
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| loop {
                let i = next.fetch_add(1, Ordering::SeqCst);
                if i >= jobs.len() {
                    break;
                }
                let ticks = &jobs[i];
                let fp = flap_p0_fingerprint_hex(ticks);
                if let Some(p0) = fit_flap_p0_pure(ticks) {
                    if p0 > 0.0 {
                        if let Ok(mut g) = out.lock() {
                            g.insert(fp, p0);
                        }
                    }
                }
            });
        }
    });
    out.into_inner().unwrap_or_default()
}
