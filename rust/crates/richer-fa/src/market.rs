//! M1-T4g market-regime cross-section (module-level singleton in `SharedFaState`;
//! JS L5735–5896).

use indexmap::{IndexMap, IndexSet};
use serde_json::{Map, Value};

use crate::config::FactorParams;
use crate::shared::SharedFaState;
use crate::types::{FaError, TimeMs};
use crate::util::js_truthy_f64;

pub const MARKET_NEWBORN_WIN_MS: f64 = 3600000.0;
pub const MARKET_REGISTRY_TTL_MS: f64 = 3900000.0;
pub const MARKET_ROCKET_REL_PCT: f64 = 100.0;
pub const MARKET_DEATH_IDLE_MS: f64 = 540000.0;
pub const MARKET_FLOW_RING_LEN: usize = 11;
pub const MARKET_FLOW_MIN_SELL_BNB: f64 = 1.0;
pub const MARKET_NEWBORN_MAX_AGE_MS: f64 = 2400000.0;

pub const MARKET_SNAPSHOT_FACTOR_KEYS: [&str; 14] = [
    "marketNewbornCount1h",
    "marketRocketRate30m",
    "marketYoungMeanRet30m",
    "marketDeathRate30m",
    "marketFlowBsRatio10m",
    "marketBuyBnb10m",
    "marketSellBnb10m",
    "marketTotalBnb10m",
    "marketTradeCount10m",
    "marketActiveWallets10m",
    "marketActiveBuyers10m",
    "marketActiveSellers10m",
    "marketAvgTradeBnb10m",
    "marketBnbPerWallet10m",
];

const NEG_INDEX_TYPEERROR: &str = "Cannot read properties of undefined (reading 'k')";

#[derive(Debug, Clone)]
pub struct MarketRec {
    pub birth: TimeMs,
    pub first_price: Option<f64>,
    pub last_price: Option<f64>,
    pub last_rel_pct: Option<f64>,
    pub peak_rel_pct: Option<f64>,
    pub last_ts: TimeMs,
}

#[derive(Debug, Clone)]
pub struct MarketFlowSlot {
    pub k: f64,
    pub b: f64,
    pub s: f64,
    pub n: f64,
    pub w: IndexMap<String, u8>,
}

impl Default for MarketFlowSlot {
    fn default() -> Self {
        Self {
            k: 0.0,
            b: 0.0,
            s: 0.0,
            n: 0.0,
            w: IndexMap::new(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct MarketSnapshot {
    pub minute_key: f64,
    pub fed_age_ms: f64,
    pub newborn1h: f64,
    pub cohort_n: f64,
    pub rocket_rate: Option<f64>,
    pub young_mean_ret_pct: Option<f64>,
    pub death_rate: Option<f64>,
    pub flow_buy_bnb: f64,
    pub flow_sell_bnb: f64,
    pub flow_bs_ratio: Option<f64>,
    pub total_bnb: f64,
    pub trade_count: f64,
    pub active_wallets: f64,
    pub active_buyers: f64,
    pub active_sellers: f64,
    pub avg_trade_bnb: Option<f64>,
    pub bnb_per_wallet: Option<f64>,
}

fn opt_num(v: Option<f64>) -> Value {
    match v {
        Some(x) => richer_core::jsnum::encode_number(x),
        None => Value::Null,
    }
}

impl MarketSnapshot {
    pub fn to_json(&self) -> Value {
        use richer_core::jsnum::encode_number;
        let mut m = Map::new();
        m.insert("minuteKey".to_string(), encode_number(self.minute_key));
        m.insert("fedAgeMs".to_string(), encode_number(self.fed_age_ms));
        m.insert("newborn1h".to_string(), encode_number(self.newborn1h));
        m.insert("cohortN".to_string(), encode_number(self.cohort_n));
        m.insert("rocketRate".to_string(), opt_num(self.rocket_rate));
        m.insert(
            "youngMeanRetPct".to_string(),
            opt_num(self.young_mean_ret_pct),
        );
        m.insert("deathRate".to_string(), opt_num(self.death_rate));
        m.insert(
            "flowBuyBnb".to_string(),
            encode_number(self.flow_buy_bnb),
        );
        m.insert(
            "flowSellBnb".to_string(),
            encode_number(self.flow_sell_bnb),
        );
        m.insert("flowBsRatio".to_string(), opt_num(self.flow_bs_ratio));
        m.insert("totalBnb".to_string(), encode_number(self.total_bnb));
        m.insert("tradeCount".to_string(), encode_number(self.trade_count));
        m.insert(
            "activeWallets".to_string(),
            encode_number(self.active_wallets),
        );
        m.insert(
            "activeBuyers".to_string(),
            encode_number(self.active_buyers),
        );
        m.insert(
            "activeSellers".to_string(),
            encode_number(self.active_sellers),
        );
        m.insert("avgTradeBnb".to_string(), opt_num(self.avg_trade_bnb));
        m.insert("bnbPerWallet".to_string(), opt_num(self.bnb_per_wallet));
        Value::Object(m)
    }
}

#[derive(Debug, Clone)]
pub struct MarketRegime {
    pub started_at: Option<TimeMs>,
    pub registry: IndexMap<String, MarketRec>,
    pub fifo: Vec<String>,
    pub ring_flow: Vec<MarketFlowSlot>,
    pub snap_minute: Option<f64>,
    pub snap: Option<MarketSnapshot>,
}

impl MarketRegime {
    pub fn new() -> Self {
        Self {
            started_at: None,
            registry: IndexMap::new(),
            fifo: Vec::new(),
            ring_flow: (0..MARKET_FLOW_RING_LEN)
                .map(|_| MarketFlowSlot::default())
                .collect(),
            snap_minute: None,
            snap: None,
        }
    }
}

impl Default for MarketRegime {
    fn default() -> Self {
        Self::new()
    }
}

/// JS `M.ringFlow[mk % 11]`: negative / NaN / non-integer remainder is an
/// undefined array index -> `slot.k` TypeError in JS (L5753).
fn ring_index(rem: f64) -> Option<usize> {
    if rem.is_nan() {
        return None;
    }
    if rem == 0.0 {
        return Some(0);
    }
    if rem >= 0.0 && rem <= 10.0 && rem.fract() == 0.0 {
        return Some(rem as usize);
    }
    None
}

fn neg_index_error() -> FaError {
    FaError::JsTypeError {
        message: NEG_INDEX_TYPEERROR.to_string(),
    }
}

/// JS `_marketRegisterBirth(tokenAddress, state, ts)` (L5735–5746).
/// `created_at_ms` is the JS `state.createdAtMs` number (null is 0.0 here).
pub fn register_birth(
    shared: &mut SharedFaState,
    token_address: &str,
    created_at_ms: TimeMs,
    ts: TimeMs,
) {
    if !shared.market_feed_enabled {
        return;
    }
    let m = match shared.market_regime.as_mut() {
        Some(m) => m,
        None => return,
    };
    if m.started_at.is_none() {
        m.started_at = Some(ts);
    }
    if m.registry.contains_key(token_address) {
        return;
    }
    let birth = created_at_ms;
    if !(birth > 0.0) || ts - birth > MARKET_NEWBORN_MAX_AGE_MS {
        return;
    }
    m.registry.insert(
        token_address.to_string(),
        MarketRec {
            birth,
            first_price: None,
            last_price: None,
            last_rel_pct: None,
            peak_rel_pct: None,
            last_ts: ts,
        },
    );
    m.fifo.push(token_address.to_string());
}

fn note_wallet(slot: &mut MarketFlowSlot, wallet_addr: Option<&str>, is_buy: bool) {
    let addr = match wallet_addr {
        Some(s) if !s.is_empty() => s,
        _ => return,
    };
    let w = addr.to_lowercase();
    let prev = slot.w.get(&w).copied().unwrap_or(0);
    let next = prev | if is_buy { 1u8 } else { 2u8 };
    if next != prev {
        slot.w.insert(w, next);
    }
}

/// JS `_marketBucket(M, mk)` (L5752–5762) combined with `_marketOnTick`.
/// Returns `Ok(None)` when a stale minute is outside its reused slot.
fn bucket_slot(m: &mut MarketRegime, mk: f64) -> Result<Option<&mut MarketFlowSlot>, FaError> {
    let idx = match ring_index(mk % MARKET_FLOW_RING_LEN as f64) {
        Some(i) => i,
        None => return Err(neg_index_error()),
    };
    let slot = &mut m.ring_flow[idx];
    if slot.k == mk {
        return Ok(Some(slot));
    }
    if js_truthy_f64(slot.k) && mk < slot.k {
        return Ok(None);
    }
    slot.k = mk;
    slot.b = 0.0;
    slot.s = 0.0;
    slot.n = 0.0;
    slot.w.clear();
    Ok(Some(slot))
}

/// JS `_marketOnTick` (L5779–5808). Returns `Err(TypeError)` for a negative /
/// non-finite minute index (JS `ringFlow[mk % 11]` undefined).
#[allow(clippy::too_many_arguments)]
pub fn on_tick(
    shared: &mut SharedFaState,
    token_address: &str,
    ts: TimeMs,
    is_buy: bool,
    bnb_amount: f64,
    price_bnb: f64,
    price_reliable: bool,
    market_wallet_addr: Option<&str>,
) -> Result<(), FaError> {
    if !shared.market_feed_enabled {
        return Ok(());
    }
    let m = match shared.market_regime.as_mut() {
        Some(m) => m,
        None => return Ok(()),
    };
    let mk = (ts / 60000.0).floor();
    {
        let slot = bucket_slot(m, mk)?;
        if let Some(fs) = slot {
            if is_buy {
                fs.b += bnb_amount;
            } else {
                fs.s += bnb_amount;
            }
            fs.n += 1.0;
            note_wallet(fs, market_wallet_addr, is_buy);
        }
    }
    if let Some(rec) = m.registry.get_mut(token_address) {
        rec.last_ts = ts;
        if price_reliable && price_bnb > 0.0 {
            if rec.first_price.is_none() {
                rec.first_price = Some(price_bnb);
            }
            rec.last_price = Some(price_bnb);
            let first = rec.first_price.unwrap_or(f64::NAN);
            let rel = (price_bnb / first - 1.0) * 100.0;
            rec.last_rel_pct = Some(rel);
            let update_peak = match rec.peak_rel_pct {
                None => rel > 0.0,
                Some(p) => rel > p,
            };
            if update_peak {
                rec.peak_rel_pct = Some(rel);
            }
        }
    }
    loop {
        let head = match m.fifo.first() {
            Some(h) => h.clone(),
            None => break,
        };
        if let Some(hr) = m.registry.get(&head) {
            if ts - hr.birth <= MARKET_REGISTRY_TTL_MS {
                break;
            }
        }
        m.registry.shift_remove(&head);
        m.fifo.remove(0);
    }
    Ok(())
}

/// JS `_marketOnWalletTick` (L5814–5819): only adds wallet mask (no flow/count).
pub fn on_wallet_tick(
    shared: &mut SharedFaState,
    ts: TimeMs,
    is_buy: bool,
    wallet_addr: Option<&str>,
) -> Result<(), FaError> {
    if !shared.market_feed_enabled {
        return Ok(());
    }
    let wallet = match wallet_addr {
        Some(s) if !s.is_empty() => s,
        _ => return Ok(()),
    };
    let m = match shared.market_regime.as_mut() {
        Some(m) => m,
        None => return Ok(()),
    };
    let mk = (ts / 60000.0).floor();
    let slot = bucket_slot(m, mk)?;
    if let Some(fs) = slot {
        note_wallet(fs, Some(wallet), is_buy);
    }
    Ok(())
}

/// JS `_getMarketSnapshot(now)` (L5826–5888), with minute-bucket memo.
pub fn get_market_snapshot(
    shared: &mut SharedFaState,
    now: TimeMs,
    fp: &FactorParams,
) -> Option<MarketSnapshot> {
    if !shared.market_feed_enabled {
        return None;
    }
    let m = shared.market_regime.as_mut()?;
    let mk = (now / 60000.0).floor();
    if m.snap_minute == Some(mk) && m.snap.is_some() {
        return m.snap.clone();
    }
    let cohort_win = fp.market_cohort_win_ms;
    let mature_ms = fp.market_mature_ms;
    let min_cohort = fp.market_min_cohort;
    let mut newborn1h = 0.0f64;
    let mut cohort_n = 0.0f64;
    let mut rockets = 0.0f64;
    let mut death_n = 0.0f64;
    let mut ret_sum = 0.0f64;
    let mut ret_n = 0.0f64;
    for rec in m.registry.values() {
        let age = now - rec.birth;
        if age <= MARKET_NEWBORN_WIN_MS {
            newborn1h += 1.0;
        }
        if age >= mature_ms && age <= cohort_win {
            cohort_n += 1.0;
            if let Some(p) = rec.peak_rel_pct {
                if p >= MARKET_ROCKET_REL_PCT {
                    rockets += 1.0;
                }
            }
            if let Some(r) = rec.last_rel_pct {
                ret_sum += r;
                ret_n += 1.0;
            }
            if now - rec.last_ts >= MARKET_DEATH_IDLE_MS {
                death_n += 1.0;
            }
        }
    }
    let mut fb = 0.0f64;
    let mut fsv = 0.0f64;
    let mut trade_count = 0.0f64;
    let mut wallet_set: IndexSet<String> = IndexSet::new();
    let mut buyer_set: IndexSet<String> = IndexSet::new();
    let mut seller_set: IndexSet<String> = IndexSet::new();
    for s in m.ring_flow.iter() {
        if s.k > 0.0 && mk - s.k < MARKET_FLOW_RING_LEN as f64 {
            fb += s.b;
            fsv += s.s;
            trade_count += if js_truthy_f64(s.n) { s.n } else { 0.0 };
            for (w, mask) in s.w.iter() {
                wallet_set.insert(w.clone());
                if mask & 1 != 0 {
                    buyer_set.insert(w.clone());
                }
                if mask & 2 != 0 {
                    seller_set.insert(w.clone());
                }
            }
        }
    }
    let total_bnb = fb + fsv;
    let active_wallets = wallet_set.len() as f64;
    let snap = MarketSnapshot {
        minute_key: mk,
        fed_age_ms: match m.started_at {
            None => 0.0,
            Some(st) => now - st,
        },
        newborn1h,
        cohort_n,
        rocket_rate: if cohort_n >= min_cohort {
            Some(rockets / cohort_n)
        } else {
            None
        },
        young_mean_ret_pct: if cohort_n >= min_cohort && ret_n > 0.0 {
            Some(ret_sum / ret_n)
        } else {
            None
        },
        death_rate: if cohort_n >= min_cohort {
            Some(death_n / cohort_n)
        } else {
            None
        },
        flow_buy_bnb: fb,
        flow_sell_bnb: fsv,
        flow_bs_ratio: if fsv >= MARKET_FLOW_MIN_SELL_BNB {
            Some(fb / fsv)
        } else {
            None
        },
        total_bnb,
        trade_count,
        active_wallets,
        active_buyers: buyer_set.len() as f64,
        active_sellers: seller_set.len() as f64,
        avg_trade_bnb: if trade_count > 0.0 {
            Some(total_bnb / trade_count)
        } else {
            None
        },
        bnb_per_wallet: if active_wallets > 0.0 {
            Some(total_bnb / active_wallets)
        } else {
            None
        },
    };
    m.snap_minute = Some(mk);
    m.snap = Some(snap.clone());
    Some(snap)
}

/// JS static `getMarketRegistrySize()` over a shared state handle.
pub fn registry_size(shared: &SharedFaState) -> usize {
    shared
        .market_regime
        .as_ref()
        .map(|m| m.registry.len())
        .unwrap_or(0)
}
