//! Offline token classifier (M3-T5, `scripts/shared/token-classifier.js` +
//! `classifier-constants.js`, baseline `093732b3`, version `bsc-v3`).
//!
//! Pure functions over slim-tick `JsVal` objects (zero DB/network/clock).
//! Every threshold source (config-overridable vs hard-coded 9000/6000), the
//! closed flash-crash window `[tj-W, tj]`, the 13-key `classInfo`, and the
//! diagnostic reason strings are reproduced bit-for-bit (spec §2.5.1 / B6).

use std::collections::VecDeque;

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::jsutil::{prop, to_num};
use crate::jstime::{date_parse_value, to_iso_string};
use crate::v8_sort::v8_sort_by;

pub const CLASSIFIER_VERSION: &str = "bsc-v3";
pub const MIN_TICKS: f64 = 10.0;
pub const MIN_PRICE_UPDATE_BNB: f64 = 0.002;
pub const FLOOR_MC: f64 = 2000.0;
pub const FLASH_CRASH_WINDOW_MS: f64 = 8000.0;
pub const FLASH_CRASH_DROP_THRESHOLD: f64 = -50.0;
pub const FLASH_CRASH_REBOUND_K: f64 = 1.3;
pub const VIOLENT_BLOCK_PRE_MS: f64 = 3000.0;
pub const VIOLENT_BLOCK_POST_MS: f64 = 10000.0;
pub const VIOLENT_BLOCK_TOP_K: usize = 2;
pub const VIOLENT_BLOCK_DROP_THRESHOLD: f64 = -30.0;
pub const BLOCK_DUMP_MAX_BLOCKS: f64 = 2.0;
pub const BLOCK_DUMP_DROP_THRESHOLD: f64 = -30.0;
pub const FIRST_WINDOW_MS: f64 = 9000.0;
pub const MAP_DUST_BNB: f64 = 0.001;

pub const DEFAULT_QUALITY_MARKET_CAP_THRESHOLD: f64 = 8000.0;
pub const DEFAULT_HIGH_MCAP_MARKET_CAP_THRESHOLD: f64 = 15000.0;
pub const DEFAULT_PUMP_DUMP_PEAK_SECONDS: f64 = 15.0;
pub const DEFAULT_PUMP_DUMP_DRAWDOWN_PCT: f64 = 60.0;
pub const DEFAULT_PUMP_DUMP_MIN_MARKET_CAP: f64 = 9000.0;
pub const DEFAULT_PUMP_DUMP_GRADUATION_MIN_MARKET_CAP: f64 = 25000.0;
pub const DEFAULT_PUMP_DUMP_GRADUATION_MAX_TICKS: f64 = 50.0;
pub const DEFAULT_PUMP_DUMP_GRADUATION_MIN_DRAWDOWN_PCT: f64 = -6.0;
pub const DEFAULT_WASH_MIN_MARKET_CAP: f64 = 4000.0;
pub const DEFAULT_HIGH_MCAP_WASH_MARKET_CAP_THRESHOLD: f64 = 15000.0;
pub const DEFAULT_HIGH_MCAP_WASH_MAX_MIN_RATIO: f64 = 2.2;
pub const DEFAULT_HIGH_MCAP_WASH_BLOCK_DROP_THRESHOLD: f64 = -40.0;
pub const OPB_DEFAULT_MIN_TICKS: f64 = 10.0;
pub const OPB_DEFAULT_IDLE_SECONDS: f64 = 60.0;
pub const OPB_DEFAULT_BIG_IDLE_SECONDS: f64 = 600.0;
pub const OPB_DEFAULT_BIG_TICK_BNB: f64 = 0.05;

/// `DEFAULT_SCORING_PARAMS` as a JS object (key order as source).
pub fn default_scoring_params_jsval() -> JsVal {
    obj(vec![
        ("qualityMarketCapThreshold", JsVal::Number(DEFAULT_QUALITY_MARKET_CAP_THRESHOLD)),
        ("highMcapMarketCapThreshold", JsVal::Number(DEFAULT_HIGH_MCAP_MARKET_CAP_THRESHOLD)),
        ("pumpDumpPeakSeconds", JsVal::Number(DEFAULT_PUMP_DUMP_PEAK_SECONDS)),
        ("pumpDumpDrawdownPct", JsVal::Number(DEFAULT_PUMP_DUMP_DRAWDOWN_PCT)),
        ("pumpDumpMinMarketCap", JsVal::Number(DEFAULT_PUMP_DUMP_MIN_MARKET_CAP)),
        ("pumpDumpGraduationMinMarketCap", JsVal::Number(DEFAULT_PUMP_DUMP_GRADUATION_MIN_MARKET_CAP)),
        ("pumpDumpGraduationMaxTicks", JsVal::Number(DEFAULT_PUMP_DUMP_GRADUATION_MAX_TICKS)),
        ("pumpDumpGraduationMinDrawdownPct", JsVal::Number(DEFAULT_PUMP_DUMP_GRADUATION_MIN_DRAWDOWN_PCT)),
        ("washMinMarketCap", JsVal::Number(DEFAULT_WASH_MIN_MARKET_CAP)),
        ("highMcapWashMarketCapThreshold", JsVal::Number(DEFAULT_HIGH_MCAP_WASH_MARKET_CAP_THRESHOLD)),
        ("highMcapWashMaxMinRatio", JsVal::Number(DEFAULT_HIGH_MCAP_WASH_MAX_MIN_RATIO)),
        ("highMcapWashBlockDropThreshold", JsVal::Number(DEFAULT_HIGH_MCAP_WASH_BLOCK_DROP_THRESHOLD)),
    ])
}

/// `OPB_DEFAULTS` as a JS object.
pub fn opb_defaults_jsval() -> JsVal {
    obj(vec![
        ("minTicks", JsVal::Number(OPB_DEFAULT_MIN_TICKS)),
        ("idleSeconds", JsVal::Number(OPB_DEFAULT_IDLE_SECONDS)),
        ("bigIdleSeconds", JsVal::Number(OPB_DEFAULT_BIG_IDLE_SECONDS)),
        ("bigTickBnb", JsVal::Number(OPB_DEFAULT_BIG_TICK_BNB)),
        ("minAgeSeconds", JsVal::Number(10.0)),
    ])
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn num(x: f64) -> JsVal {
    JsVal::Number(x)
}

fn arr(ticks: &JsVal) -> &[JsVal] {
    match ticks {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

/// `Number(x) || 0` (NaN/±0 are falsy -> 0).
fn num_or_zero(v: &JsVal) -> f64 {
    let n = to_num(v);
    if n.is_nan() || n == 0.0 {
        0.0
    } else {
        n
    }
}

fn num_or_zero_f(x: f64) -> f64 {
    if x.is_nan() || x == 0.0 {
        0.0
    } else {
        x
    }
}

/// `config[key] ?? default` as f64.
fn cfg_or(config: &JsVal, key: &str, default: f64) -> f64 {
    let v = prop(config, key);
    match v {
        JsVal::Null | JsVal::Undefined => default,
        other => to_num(&other),
    }
}

/// `config[key] || default` as f64 (falsy incl. 0/NaN -> default).
fn cfg_truthy_or(config: &JsVal, key: &str, default: f64) -> f64 {
    let v = prop(config, key);
    if v.js_truthy() {
        to_num(&v)
    } else {
        default
    }
}

fn js_to_fixed(x: f64, digits: u32) -> String {
    let dv = jsnum::JsValue::Number(digits as f64);
    jsnum::to_fixed(x, Some(&dv)).unwrap_or_else(|e| e.to_string())
}

fn js_num_str(x: f64) -> String {
    jsnum::number_to_string(x)
}

/// `n.toLocaleString()` for finite numbers in Node's default en-US locale
/// (thousands grouping; used only in the graduation-dump diagnostic string).
fn to_locale_string(x: f64) -> String {
    if !x.is_finite() {
        return js_num_str(x);
    }
    let neg = x < 0.0;
    let ax = x.abs();
    let s = js_num_str(ax);
    let (int_part, frac_part) = match s.find('.') {
        Some(i) => (&s[..i], Some(&s[i..])),
        None => (s.as_str(), None),
    };
    let mut grouped = String::new();
    let bytes = int_part.as_bytes();
    for (i, ch) in bytes.iter().enumerate() {
        if i > 0 && (bytes.len() - i) % 3 == 0 {
            grouped.push(',');
        }
        grouped.push(*ch as char);
    }
    let mut out = String::new();
    if neg {
        out.push('-');
    }
    out.push_str(&grouped);
    if let Some(f) = frac_part {
        out.push_str(f);
    }
    out
}

/// `_priceUsable(tk)`.
pub fn price_usable(tk: &JsVal) -> bool {
    let reliable = prop(tk, "priceReliable").js_truthy();
    if !reliable {
        return false;
    }
    let bnb = num_or_zero(&prop(tk, "bnbAmount"));
    if bnb < MIN_PRICE_UPDATE_BNB {
        return false;
    }
    to_num(&prop(tk, "priceBnb")) > 0.0
}

fn tick_ts(tk: &JsVal) -> f64 {
    to_num(&prop(tk, "ts"))
}

fn tick_price_bnb(tk: &JsVal) -> f64 {
    to_num(&prop(tk, "priceBnb"))
}

fn tick_block_number(tk: &JsVal) -> JsVal {
    prop(tk, "blockNumber")
}

fn js_num_cmp(diff: f64) -> std::cmp::Ordering {
    if diff.is_nan() {
        std::cmp::Ordering::Equal
    } else if diff < 0.0 {
        std::cmp::Ordering::Less
    } else if diff > 0.0 {
        std::cmp::Ordering::Greater
    } else {
        std::cmp::Ordering::Equal
    }
}

/// JS `x || y || z` over numeric differences (NaN/0 falsy → next).
fn or_diff(parts: &[f64]) -> f64 {
    for &d in parts {
        if !d.is_nan() && d != 0.0 {
            return d;
        }
    }
    0.0
}

fn f64_same_value_zero(a: f64, b: f64) -> bool {
    a == b || (a.is_nan() && b.is_nan())
}

/// JS `Set`/`Map` key equality (SameValueZero) for primitive JsVals.
fn js_same_value_zero(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Undefined, JsVal::Undefined) => true,
        (JsVal::Null, JsVal::Null) => true,
        (JsVal::Bool(x), JsVal::Bool(y)) => x == y,
        (JsVal::Number(x), JsVal::Number(y)) => x == y || (x.is_nan() && y.is_nan()),
        (JsVal::String(x), JsVal::String(y)) => x == y,
        _ => false,
    }
}

/// `expr.toFixed(d)` at a JS source call site: non-Number receivers throw
/// V8 TypeError (`Number.prototype.toFixed` does not exist on string/null/…).
fn metric_to_fixed(v: &JsVal, d: u32, expr: &str) -> Result<String, JsThrowError> {
    match v {
        JsVal::Number(x) => Ok(js_to_fixed(*x, d)),
        JsVal::Null => Err(JsThrowError::type_error(
            "Cannot read properties of null (reading 'toFixed')",
        )),
        JsVal::Undefined => Err(JsThrowError::type_error(
            "Cannot read properties of undefined (reading 'toFixed')",
        )),
        _ => Err(JsThrowError::type_error(format!(
            "{}.toFixed is not a function",
            expr
        ))),
    }
}

// ───────────────────────── mapDbTickRow ─────────────────────────

/// `mapDbTickRow(t)` — DB row → slim tick, or JS `null`.
pub fn map_db_tick_row(t: &JsVal) -> JsVal {
    let token = prop(t, "token_address");
    if !token.js_truthy() {
        return JsVal::Null;
    }
    let trader = prop(t, "trader_address");
    if !trader.js_truthy() {
        return JsVal::Null;
    }
    let ts = date_parse_value(&prop(t, "block_time"));
    if !ts.is_finite() {
        return JsVal::Null;
    }
    let px = to_num(&prop(t, "price_bnb"));
    let bnb = num_or_zero(&prop(t, "bnb_amount"));
    let trade_type = prop(t, "trade_type").js_to_string().to_lowercase();
    let is_buy = trade_type == "buy";
    let price_usd_raw = prop(t, "price_usd");
    let price_usd = if price_usd_raw.is_nullish() {
        JsVal::Null
    } else {
        num(to_num(&price_usd_raw))
    };
    let block_number = {
        let v = prop(t, "block_number");
        if v.is_nullish() {
            num(0.0)
        } else {
            num(to_num(&v))
        }
    };
    let outlier = prop(t, "price_outlier").js_truthy();
    let price_reliable = !outlier && px > 0.0 && bnb >= MAP_DUST_BNB;
    let log_index = {
        let v = prop(t, "log_index");
        if v.is_nullish() {
            JsVal::Null
        } else {
            num(to_num(&v))
        }
    };
    obj(vec![
        ("ts", num(ts)),
        ("isBuy", JsVal::Bool(is_buy)),
        ("bnbAmount", num(bnb)),
        ("priceBnb", num(if px > 0.0 { px } else { 0.0 })),
        ("priceUsd", price_usd),
        ("traderAddress", trader),
        ("blockNumber", block_number),
        ("priceReliable", JsVal::Bool(price_reliable)),
        ("logIndex", log_index),
    ])
}

// ───────────────────────── flash crash ─────────────────────────

/// `findFlashCrashPeriod(ticks, {peakTimeMs})`. Returns object or `null`.
/// `peak_time_ms = None` corresponds to JS `null` (disabled).
pub fn find_flash_crash_period(ticks: &JsVal, peak_time_ms: Option<f64>) -> JsVal {
    // Each point keeps the raw `ts` JsVal (JS emits it verbatim; missing ts →
    // undefined) plus numeric coercions for arithmetic.
    let mut pts: Vec<(JsVal, f64, f64)> = Vec::new();
    for tk in arr(ticks) {
        if !price_usable(tk) {
            continue;
        }
        let t_raw = prop(tk, "ts");
        let t_num = to_num(&t_raw);
        pts.push((t_raw, t_num, tick_price_bnb(tk)));
    }
    let n = pts.len();
    if n < 2 {
        return JsVal::Null;
    }
    let mut suffix_max = vec![0.0f64; n + 1];
    for k in (0..n).rev() {
        suffix_max[k] = if pts[k].2 > suffix_max[k + 1] {
            pts[k].2
        } else {
            suffix_max[k + 1]
        };
    }
    let w = FLASH_CRASH_WINDOW_MS;
    let mut start = 0usize;
    if let Some(pm) = peak_time_ms {
        while start < n && pts[start].1 < pm {
            start += 1;
        }
    }
    let mut left = 0usize;
    let mut deque: VecDeque<usize> = VecDeque::new();
    for j in 0..n {
        let tj = pts[j].1;
        let pj = pts[j].2;
        while left < j && pts[left].1 < tj - w {
            left += 1;
        }
        while let Some(&front) = deque.front() {
            if front < left {
                deque.pop_front();
            } else {
                break;
            }
        }
        while let Some(&back) = deque.back() {
            if pts[back].2 <= pj {
                deque.pop_back();
            } else {
                break;
            }
        }
        deque.push_back(j);
        if j < start {
            continue;
        }
        let window_max = pts[*deque.front().unwrap_or(&j)].2;
        let inherit = if left > 0 { pts[left - 1].2 } else { 0.0 };
        let high = if inherit > window_max { inherit } else { window_max };
        if (pj - high) / high * 100.0 <= FLASH_CRASH_DROP_THRESHOLD
            && suffix_max[j + 1] <= FLASH_CRASH_REBOUND_K * pj
        {
            let hi_idx = if inherit > window_max && left > 0 {
                left - 1
            } else {
                *deque.front().unwrap_or(&j)
            };
            return obj(vec![
                ("peakTime", pts[hi_idx].0.clone()),
                ("peakPrice", num(pts[hi_idx].2)),
                ("floorTime", pts[j].0.clone()),
                ("floorPrice", num(pj)),
            ]);
        }
    }
    JsVal::Null
}

/// `hasFlashCrash(ticks, options)`.
pub fn has_flash_crash(ticks: &JsVal, peak_time_ms: Option<f64>) -> bool {
    !matches!(find_flash_crash_period(ticks, peak_time_ms), JsVal::Null)
}

// ───────────────────────── block drops / violent blocks ─────────────────────────

struct BlockDrop {
    bn: JsVal,
    drop: f64,
}

/// `_computeBlockDrops(ticks, flashCrashPeriod)`.
fn compute_block_drops(ticks: &JsVal, period: &JsVal) -> Vec<BlockDrop> {
    if !period.js_truthy() {
        return Vec::new();
    }
    let peak_time = to_num(&prop(period, "peakTime"));
    let floor_time = to_num(&prop(period, "floorTime"));
    let win_start = peak_time - VIOLENT_BLOCK_PRE_MS;
    let win_end = floor_time + VIOLENT_BLOCK_POST_MS;
    // Map insertion order (first-seen block number).
    let mut order: Vec<JsVal> = Vec::new();
    let mut map: Vec<(f64, f64, f64)> = Vec::new(); // (bn, firstPr, lastPr)
    for tk in arr(ticks) {
        if !price_usable(tk) {
            continue;
        }
        let ts = tick_ts(tk);
        if ts < win_start || ts > win_end {
            continue;
        }
        let bn_v = tick_block_number(tk);
        if bn_v.is_nullish() {
            continue;
        }
        let price = tick_price_bnb(tk);
        let bn = to_num(&bn_v);
        if let Some(idx) = map.iter().position(|(b, _, _)| f64_same_value_zero(*b, bn)) {
            map[idx].2 = price;
        } else {
            map.push((bn, price, price));
            order.push(bn_v);
        }
    }
    let mut drops: Vec<BlockDrop> = Vec::new();
    for (i, (_bn, first, last)) in map.iter().enumerate() {
        if *first > 0.0 {
            drops.push(BlockDrop {
                bn: order[i].clone(),
                drop: (*last - *first) / *first * 100.0,
            });
        }
    }
    v8_sort_by(&mut drops, |a, b| js_num_cmp(a.drop - b.drop));
    drops
}

fn top_violent_blocks(drops: &[BlockDrop]) -> Vec<JsVal> {
    drops
        .iter()
        .take(VIOLENT_BLOCK_TOP_K)
        .filter(|d| d.drop <= VIOLENT_BLOCK_DROP_THRESHOLD)
        .map(|d| d.bn.clone())
        .collect()
}

/// `computeViolentCrashBlocks(ticks, flashCrashPeriod)`.
pub fn compute_violent_crash_blocks(ticks: &JsVal, period: &JsVal) -> JsVal {
    let drops = compute_block_drops(ticks, period);
    JsVal::array(top_violent_blocks(&drops))
}

/// `computeMaxBlockDropPct(ticks, flashCrashPeriod)`.
pub fn compute_max_block_drop_pct(ticks: &JsVal, period: &JsVal) -> f64 {
    let drops = compute_block_drops(ticks, period);
    if drops.is_empty() {
        0.0
    } else {
        drops[0].drop
    }
}

// ───────────────────────── block dump ─────────────────────────

#[derive(Clone)]
struct DumpBlock {
    bn: f64,
    last_ts: f64,
    last_px: f64,
}

/// `findBlockDump(ticks, {maxBlocks, dropThreshold})`. Returns object or `null`.
pub fn find_block_dump(ticks: &JsVal, opts: &JsVal) -> JsVal {
    let max_blocks = {
        let v = prop(opts, "maxBlocks");
        if v.is_nullish() {
            BLOCK_DUMP_MAX_BLOCKS
        } else {
            to_num(&v)
        }
    };
    let drop_threshold = {
        let v = prop(opts, "dropThreshold");
        if v.is_nullish() {
            BLOCK_DUMP_DROP_THRESHOLD
        } else {
            to_num(&v)
        }
    };
    let ticks_arr = arr(ticks);
    let mut idx: Vec<usize> = Vec::new();
    for (i, tk) in ticks_arr.iter().enumerate() {
        if price_usable(tk) && !tick_block_number(tk).is_nullish() {
            idx.push(i);
        }
    }
    v8_sort_by(&mut idx, |&a, &b| {
        let ta = &ticks_arr[a];
        let tb = &ticks_arr[b];
        let bn_a = to_num(&tick_block_number(ta));
        let bn_b = to_num(&tick_block_number(tb));
        let d_bn = bn_a - bn_b;
        let la = prop(ta, "logIndex");
        let lb = prop(tb, "logIndex");
        let d_li = if !la.is_nullish() && !lb.is_nullish() {
            to_num(&la) - to_num(&lb)
        } else {
            0.0
        };
        let d_ts = tick_ts(ta) - tick_ts(tb);
        js_num_cmp(or_diff(&[d_bn, d_li, d_ts]))
    });
    let mut blocks: Vec<DumpBlock> = Vec::new();
    for i in idx {
        let tk = &ticks_arr[i];
        let bn = to_num(&tick_block_number(tk));
        let ts = tick_ts(tk);
        let px = tick_price_bnb(tk);
        if let Some(last) = blocks.last_mut() {
            if last.bn == bn {
                last.last_ts = ts;
                last.last_px = px;
                continue;
            }
        }
        blocks.push(DumpBlock {
            bn,
            last_ts: ts,
            last_px: px,
        });
    }
    for i in 1..blocks.len() {
        let prev = &blocks[i - 1];
        let mut end = i;
        while ((end - i + 1) as f64) < max_blocks
            && end + 1 < blocks.len()
            && blocks[end + 1].bn == blocks[end].bn + 1.0
        {
            end += 1;
        }
        let drop_pct = (blocks[end].last_px / prev.last_px - 1.0) * 100.0;
        if drop_pct <= drop_threshold {
            return obj(vec![
                ("peakTime", num(prev.last_ts)),
                ("peakPrice", num(prev.last_px)),
                ("floorTime", num(blocks[end].last_ts)),
                ("floorPrice", num(blocks[end].last_px)),
                ("blocks", num((end - i + 1) as f64)),
                ("dropPct", num(drop_pct)),
            ]);
        }
    }
    JsVal::Null
}

/// `findBlockDump(ticks)` with JS default options.
pub fn find_block_dump_default(ticks: &JsVal) -> JsVal {
    find_block_dump(ticks, &JsVal::object())
}

// ───────────────────────── metrics ─────────────────────────

/// `computeTickMetrics(ticks, totalSupply)` — empty ticks throws JS TypeError
/// (`ticks[peakIdx].ts` dereference), matching V8 verbatim.
pub fn compute_tick_metrics(
    ticks: &JsVal,
    total_supply: f64,
) -> Result<JsVal, JsThrowError> {
    let ticks_arr = arr(ticks);
    if ticks_arr.is_empty() {
        return Err(JsThrowError::type_error(
            "Cannot read properties of undefined (reading 'ts')",
        ));
    }
    let mut highest_price_bnb = 0.0f64;
    let mut highest_price_usd = 0.0f64;
    let mut peak_idx = 0usize;
    let mut last_price_bnb = 0.0f64;
    let mut first_usable_price_bnb = 0.0f64;
    let mut unique_traders: Vec<JsVal> = Vec::new();
    let mut total_buy_bnb = 0.0f64;
    let mut total_sell_bnb = 0.0f64;
    let mut buy_count = 0.0f64;
    let mut sell_count = 0.0f64;

    let first_time = tick_ts(&ticks_arr[0]);
    let mut after_first_9s_peak_price = 0.0f64;
    let mut running_min_after_first_9s = f64::INFINITY;
    let mut before_first_9s_peak_min = f64::INFINITY;
    let mut after_first_9s_reliable_count = 0.0f64;

    for (i, tick) in ticks_arr.iter().enumerate() {
        let trader = prop(tick, "traderAddress");
        if trader.js_truthy()
            && !unique_traders
                .iter()
                .any(|x| js_same_value_zero(x, &trader))
        {
            unique_traders.push(trader);
        }
        if price_usable(tick) {
            let price_bnb = tick_price_bnb(tick);
            let price_usd = num_or_zero(&prop(tick, "priceUsd"));
            if first_usable_price_bnb == 0.0 {
                first_usable_price_bnb = price_bnb;
            }
            if price_bnb > highest_price_bnb {
                highest_price_bnb = price_bnb;
                highest_price_usd = price_usd;
                peak_idx = i;
            }
            last_price_bnb = price_bnb;
            let ts = tick_ts(tick);
            if ts >= first_time + FIRST_WINDOW_MS {
                after_first_9s_reliable_count += 1.0;
                if price_bnb < running_min_after_first_9s {
                    running_min_after_first_9s = price_bnb;
                }
                if price_bnb > after_first_9s_peak_price {
                    after_first_9s_peak_price = price_bnb;
                    before_first_9s_peak_min = running_min_after_first_9s;
                }
            }
        }
        let bnb = num_or_zero(&prop(tick, "bnbAmount"));
        if prop(tick, "isBuy").js_truthy() {
            buy_count += 1.0;
            total_buy_bnb += bnb;
        } else {
            sell_count += 1.0;
            total_sell_bnb += bnb;
        }
    }

    let peak_time_seconds = (tick_ts(&ticks_arr[peak_idx]) - first_time) / 1000.0;
    let last_time = tick_ts(&ticks_arr[ticks_arr.len() - 1]);
    let age_seconds = (last_time - first_time) / 1000.0;
    let drawdown_from_highest_pct = if highest_price_bnb > 0.0 {
        (last_price_bnb - highest_price_bnb) / highest_price_bnb * 100.0
    } else {
        0.0
    };
    let max_market_cap = highest_price_usd * if total_supply > 0.0 { total_supply } else { 0.0 };
    let first_price_bnb = num_or_zero(&prop(&ticks_arr[0], "priceBnb"));
    let price_change_pct = if first_price_bnb > 0.0 {
        (last_price_bnb - first_price_bnb) / first_price_bnb * 100.0
    } else {
        0.0
    };
    let max_change_percent = if first_usable_price_bnb > 0.0 {
        num((highest_price_bnb - first_usable_price_bnb) / first_usable_price_bnb * 100.0)
    } else {
        JsVal::Null
    };
    let final_change_percent = if first_usable_price_bnb > 0.0 {
        num((last_price_bnb - first_usable_price_bnb) / first_usable_price_bnb * 100.0)
    } else {
        JsVal::Null
    };
    let before_peak_max_min_ratio =
        if after_first_9s_reliable_count >= 2.0
            && before_first_9s_peak_min > 0.0
            && before_first_9s_peak_min != f64::INFINITY
        {
            num(after_first_9s_peak_price / before_first_9s_peak_min)
        } else {
            JsVal::Null
        };

    Ok(obj(vec![
        ("highestPriceBnb", num(highest_price_bnb)),
        ("highestPriceUsd", num(highest_price_usd)),
        ("peakIdx", num(peak_idx as f64)),
        ("peakTimeSeconds", num(peak_time_seconds)),
        ("firstTickTime", num(first_time)),
        ("lastTickTime", num(last_time)),
        ("lastPriceBnb", num(last_price_bnb)),
        ("uniqueTraders", num(unique_traders.len() as f64)),
        ("totalBuyBnb", num(total_buy_bnb)),
        ("totalSellBnb", num(total_sell_bnb)),
        ("buyCount", num(buy_count)),
        ("sellCount", num(sell_count)),
        ("tickCount", num(ticks_arr.len() as f64)),
        ("ageSeconds", num(age_seconds)),
        ("drawdownFromHighestPct", num(drawdown_from_highest_pct)),
        ("maxMarketCap", num(max_market_cap)),
        ("priceChangePct", num(price_change_pct)),
        ("firstUsablePriceBnb", num(first_usable_price_bnb)),
        ("maxChangePercent", max_change_percent),
        ("finalChangePercent", final_change_percent),
        ("beforePeakMaxMinRatio", before_peak_max_min_ratio),
    ]))
}

// ───────────────────────── pump & dump ─────────────────────────

/// `isGraduationDump(metrics, config)`.
pub fn is_graduation_dump(metrics: &JsVal, config: &JsVal) -> bool {
    let grad_min_mc = cfg_or(
        config,
        "pumpDumpGraduationMinMarketCap",
        DEFAULT_PUMP_DUMP_GRADUATION_MIN_MARKET_CAP,
    );
    let grad_max_ticks = cfg_or(
        config,
        "pumpDumpGraduationMaxTicks",
        DEFAULT_PUMP_DUMP_GRADUATION_MAX_TICKS,
    );
    let grad_min_dd = cfg_or(
        config,
        "pumpDumpGraduationMinDrawdownPct",
        DEFAULT_PUMP_DUMP_GRADUATION_MIN_DRAWDOWN_PCT,
    );
    let max_mc = to_num(&prop(metrics, "maxMarketCap"));
    let tick_count = to_num(&prop(metrics, "tickCount"));
    let has_flash = prop(metrics, "hasFlashCrash").js_truthy();
    let dd = to_num(&prop(metrics, "drawdownFromHighestPct"));
    max_mc > grad_min_mc && tick_count < grad_max_ticks && !has_flash && dd >= grad_min_dd
}

/// `isPumpAndDump(metrics, config)`.
pub fn is_pump_and_dump(metrics: &JsVal, config: &JsVal) -> bool {
    if is_graduation_dump(metrics, config) {
        return true;
    }
    let peak_seconds = cfg_or(config, "pumpDumpPeakSeconds", DEFAULT_PUMP_DUMP_PEAK_SECONDS);
    let drawdown_pct = cfg_or(config, "pumpDumpDrawdownPct", DEFAULT_PUMP_DUMP_DRAWDOWN_PCT);
    let min_market_cap = cfg_or(config, "pumpDumpMinMarketCap", DEFAULT_PUMP_DUMP_MIN_MARKET_CAP);
    let peak_time_seconds = to_num(&prop(metrics, "peakTimeSeconds"));
    if peak_time_seconds > peak_seconds {
        return false;
    }
    let dd = to_num(&prop(metrics, "drawdownFromHighestPct"));
    if jsnum::abs(dd) < drawdown_pct {
        return false;
    }
    let max_mc = to_num(&prop(metrics, "maxMarketCap"));
    if max_mc < min_market_cap {
        return false;
    }
    true
}

// ───────────────────────── classifyFromMetrics ─────────────────────────

fn metrics_field(metrics: &JsVal, key: &str) -> f64 {
    to_num(&prop(metrics, key))
}

/// `classifyFromMetrics(metrics, config, options)` → `{ category, reason }`
/// (`reason` key always present; `undefined` unless `diagnostic`). Diagnostic
/// formatting calls `metrics.<field>.toFixed(d)` (TypeError on non-Number).
pub fn classify_from_metrics(
    metrics: &JsVal,
    config: &JsVal,
    diagnostic: bool,
) -> Result<JsVal, JsThrowError> {
    let quality_threshold = cfg_or(
        config,
        "qualityMarketCapThreshold",
        DEFAULT_QUALITY_MARKET_CAP_THRESHOLD,
    );
    let high_mcap_threshold = cfg_or(
        config,
        "highMcapMarketCapThreshold",
        DEFAULT_HIGH_MCAP_MARKET_CAP_THRESHOLD,
    );
    let wash_min_mcap = cfg_or(config, "washMinMarketCap", DEFAULT_WASH_MIN_MARKET_CAP);
    let high_mcap_wash_threshold = cfg_or(
        config,
        "highMcapWashMarketCapThreshold",
        DEFAULT_HIGH_MCAP_WASH_MARKET_CAP_THRESHOLD,
    );
    let high_mcap_wash_ratio_threshold = cfg_or(
        config,
        "highMcapWashMaxMinRatio",
        DEFAULT_HIGH_MCAP_WASH_MAX_MIN_RATIO,
    );
    let high_mcap_wash_block_drop_threshold = cfg_or(
        config,
        "highMcapWashBlockDropThreshold",
        DEFAULT_HIGH_MCAP_WASH_BLOCK_DROP_THRESHOLD,
    );

    let max_mc_raw = prop(metrics, "maxMarketCap");
    let max_mc = to_num(&max_mc_raw);
    let block_dump = prop(metrics, "blockDump");

    // 1. blockDump → wash (must run before high_mcap_wash)
    if block_dump.js_truthy() && max_mc >= wash_min_mcap {
        let drop_v = prop(&block_dump, "dropPct");
        let reason = if diagnostic {
            JsVal::String(format!(
                "blockDump(≤{}块 自上一block末价跌 {}% ≤ {}%, 不看回弹, mcap=${})",
                js_num_str(BLOCK_DUMP_MAX_BLOCKS),
                metric_to_fixed(&drop_v, 1, "metrics.blockDump.dropPct")?,
                js_num_str(BLOCK_DUMP_DROP_THRESHOLD),
                metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?
            ))
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("wash".into())),
            ("reason", reason),
        ]));
    }

    // 2. high_mcap_wash
    let has_flash = prop(metrics, "hasFlashCrash").js_truthy();
    let ratio_v = prop(metrics, "beforePeakMaxMinRatio");
    let ratio_ok = if ratio_v.is_nullish() {
        false
    } else {
        to_num(&ratio_v) >= high_mcap_wash_ratio_threshold
    };
    let max_block_drop_raw = prop(metrics, "maxBlockDropPct");
    let max_block_drop = if max_block_drop_raw.is_nullish() {
        0.0
    } else {
        to_num(&max_block_drop_raw)
    };
    if has_flash
        && max_mc >= high_mcap_wash_threshold
        && ratio_ok
        && max_block_drop > high_mcap_wash_block_drop_threshold
    {
        let reason = if diagnostic {
            let mbd_v = if max_block_drop_raw.is_nullish() {
                JsVal::Number(0.0)
            } else {
                max_block_drop_raw.clone()
            };
            JsVal::String(format!(
                "high_mcap_wash: flashCrash(peak rel急跌≤{}% + 谷底后起不来[反弹<{}]) + mcap=${} >= ${} + 扣前9秒ratio={} >= {} + maxBlockDrop={}% > {}%",
                js_num_str(FLASH_CRASH_DROP_THRESHOLD),
                js_num_str(FLASH_CRASH_REBOUND_K),
                metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?,
                js_num_str(high_mcap_wash_threshold),
                metric_to_fixed(&ratio_v, 2, "metrics.beforePeakMaxMinRatio")?,
                js_num_str(high_mcap_wash_ratio_threshold),
                metric_to_fixed(&mbd_v, 1, "(metrics.maxBlockDropPct ?? 0)")?,
                js_num_str(high_mcap_wash_block_drop_threshold)
            ))
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("high_mcap_wash".into())),
            ("reason", reason),
        ]));
    }

    // 3. wash
    if has_flash && max_mc >= wash_min_mcap {
        let reason = if diagnostic {
            JsVal::String(format!(
                "flashCrash(peak rel急跌≤{}% + 谷底后起不来[反弹<{}], mcap=${})",
                js_num_str(FLASH_CRASH_DROP_THRESHOLD),
                js_num_str(FLASH_CRASH_REBOUND_K),
                metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?
            ))
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("wash".into())),
            ("reason", reason),
        ]));
    }

    // 4. pump_dump
    if is_pump_and_dump(metrics, config) {
        let reason = if diagnostic {
            if is_graduation_dump(metrics, config) {
                let grad_min_mc = cfg_or(
                    config,
                    "pumpDumpGraduationMinMarketCap",
                    DEFAULT_PUMP_DUMP_GRADUATION_MIN_MARKET_CAP,
                );
                let grad_max_ticks = cfg_or(
                    config,
                    "pumpDumpGraduationMaxTicks",
                    DEFAULT_PUMP_DUMP_GRADUATION_MAX_TICKS,
                );
                let grad_min_dd = cfg_or(
                    config,
                    "pumpDumpGraduationMinDrawdownPct",
                    DEFAULT_PUMP_DUMP_GRADUATION_MIN_DRAWDOWN_PCT,
                );
                let dd_v = prop(metrics, "drawdownFromHighestPct");
                JsVal::String(format!(
                    "pump_dump[graduation断流]: maxMC=${}>${}, tickCount={}<{}断流, dd={}≥{}末价≈峰, 砸盘在PancakeSwap不可见",
                    metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?,
                    to_locale_string(grad_min_mc),
                    js_num_str(metrics_field(metrics, "tickCount")),
                    js_num_str(grad_max_ticks),
                    metric_to_fixed(&dd_v, 1, "metrics.drawdownFromHighestPct")?,
                    js_num_str(grad_min_dd)
                ))
            } else {
                let peak_seconds = cfg_or(config, "pumpDumpPeakSeconds", DEFAULT_PUMP_DUMP_PEAK_SECONDS);
                let drawdown_pct = cfg_or(config, "pumpDumpDrawdownPct", DEFAULT_PUMP_DUMP_DRAWDOWN_PCT);
                let min_mc = cfg_or(config, "pumpDumpMinMarketCap", DEFAULT_PUMP_DUMP_MIN_MARKET_CAP);
                JsVal::String(format!(
                    "pump_dump[内盘砸盘]: peak≤{}s, drawdown≥{}%, maxMC≥${}",
                    js_num_str(peak_seconds),
                    js_num_str(drawdown_pct),
                    js_num_str(min_mc)
                ))
            }
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("pump_dump".into())),
            ("reason", reason),
        ]));
    }

    // 5. high_mcap
    if max_mc >= high_mcap_threshold {
        let reason = if diagnostic {
            JsVal::String(format!(
                "high_mcap: maxMarketCap=${} >= ${}",
                metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?,
                js_num_str(high_mcap_threshold)
            ))
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("high_mcap".into())),
            ("reason", reason),
        ]));
    }

    // 6. quality (with hard-coded < 9000 early-peak → normal)
    if max_mc >= quality_threshold {
        let peak_seconds = cfg_or(config, "pumpDumpPeakSeconds", DEFAULT_PUMP_DUMP_PEAK_SECONDS);
        if max_mc < 9000.0 && metrics_field(metrics, "peakTimeSeconds") <= peak_seconds {
            let pt_v = prop(metrics, "peakTimeSeconds");
            let reason = if diagnostic {
                JsVal::String(format!(
                    "$8K-$9K early peak ({}s) → normal",
                    metric_to_fixed(&pt_v, 1, "metrics.peakTimeSeconds")?
                ))
            } else {
                JsVal::Undefined
            };
            return Ok(obj(vec![
                ("category", JsVal::String("normal".into())),
                ("reason", reason),
            ]));
        }
        let reason = if diagnostic {
            JsVal::String(format!(
                "maxMarketCap=${} >= ${}",
                metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?,
                js_num_str(quality_threshold)
            ))
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("quality".into())),
            ("reason", reason),
        ]));
    }

    // 7. hard-coded low_quality < 6000
    if max_mc < 6000.0 {
        return Ok(obj(vec![
            ("category", JsVal::String("low_quality".into())),
            ("reason", JsVal::Undefined),
        ]));
    }

    // 8. normal
    let reason = if diagnostic {
        JsVal::String(format!(
            "noWash(flash=false) noPumpDump, maxMarketCap=${} < ${}",
            metric_to_fixed(&max_mc_raw, 0, "metrics.maxMarketCap")?,
            js_num_str(quality_threshold)
        ))
    } else {
        JsVal::Undefined
    };
    Ok(obj(vec![
        ("category", JsVal::String("normal".into())),
        ("reason", reason),
    ]))
}

// ───────────────────────── classifyToken ─────────────────────────

/// `classifyToken(ticks, config, options)`.
pub fn classify_token(
    ticks: &JsVal,
    config: &JsVal,
    diagnostic: bool,
) -> Result<JsVal, JsThrowError> {
    let total_supply = num_or_zero(&prop(config, "totalSupply"));
    let ticks_arr = arr(ticks);
    let n = ticks_arr.len();
    if (n as f64) < MIN_TICKS {
        let metrics = if n > 0 {
            compute_tick_metrics(ticks, total_supply)?
        } else {
            JsVal::Null
        };
        let (max_change, final_change) = if metrics.is_nullish() {
            (JsVal::Null, JsVal::Null)
        } else {
            let a = prop(&metrics, "maxChangePercent");
            let b = prop(&metrics, "finalChangePercent");
            (
                if a.is_nullish() { JsVal::Null } else { a },
                if b.is_nullish() { JsVal::Null } else { b },
            )
        };
        // JS: `firstTickTime: ticks.length ? ticks[0].ts : null` (missing ts → undefined).
        let first_tick = if n > 0 {
            prop(&ticks_arr[0], "ts")
        } else {
            JsVal::Null
        };
        let last_tick = if n > 0 {
            prop(&ticks_arr[n - 1], "ts")
        } else {
            JsVal::Null
        };
        let reason = if diagnostic {
            JsVal::String(format!(
                "low_activity: ticks={} < MIN_TICKS={}",
                n,
                js_num_str(MIN_TICKS)
            ))
        } else {
            JsVal::Undefined
        };
        return Ok(obj(vec![
            ("category", JsVal::String("low_activity".into())),
            ("maxMarketCap", num(0.0)),
            ("classInfo", JsVal::Null),
            ("flashCrashPeriod", JsVal::Null),
            ("blockDump", JsVal::Null),
            ("violentCrashBlocks", JsVal::array(Vec::new())),
            ("firstTickTime", first_tick),
            ("lastTickTime", last_tick),
            ("maxChangePercent", max_change),
            ("finalChangePercent", final_change),
            ("reason", reason),
        ]));
    }

    let mut metrics = compute_tick_metrics(ticks, total_supply)?;
    let peak_idx = to_num(&prop(&metrics, "peakIdx")) as usize;
    let peak_time_ms = tick_ts(&ticks_arr[peak_idx.min(n - 1)]);
    let flash_crash_period = find_flash_crash_period(ticks, Some(peak_time_ms));
    crate::jsutil::obj_set(&mut metrics, "flashCrashPeriod", flash_crash_period.clone());
    let has_flash = !matches!(flash_crash_period, JsVal::Null);
    crate::jsutil::obj_set(&mut metrics, "hasFlashCrash", JsVal::Bool(has_flash));
    let block_dump = find_block_dump_default(ticks);
    crate::jsutil::obj_set(&mut metrics, "blockDump", block_dump.clone());
    let crash_period = if has_flash {
        flash_crash_period.clone()
    } else if !matches!(block_dump, JsVal::Null) {
        block_dump.clone()
    } else {
        JsVal::Null
    };
    let block_drops = compute_block_drops(ticks, &crash_period);
    let violent = top_violent_blocks(&block_drops);
    let max_block_drop = if block_drops.is_empty() { 0.0 } else { block_drops[0].drop };
    crate::jsutil::obj_set(&mut metrics, "violentCrashBlocks", JsVal::array(violent.clone()));
    crate::jsutil::obj_set(&mut metrics, "maxBlockDropPct", num(max_block_drop));

    let cls = classify_from_metrics(&metrics, config, diagnostic)?;
    let category = prop(&cls, "category");
    let reason = prop(&cls, "reason");
    let max_mc = prop(&metrics, "maxMarketCap");
    let class_info = obj(vec![
        ("maxMarketCap", max_mc.clone()),
        ("uniqueTraders", prop(&metrics, "uniqueTraders")),
        ("totalBuyBnb", prop(&metrics, "totalBuyBnb")),
        ("totalSellBnb", prop(&metrics, "totalSellBnb")),
        ("priceChangePct", prop(&metrics, "priceChangePct")),
        ("drawdownFromHighestPct", prop(&metrics, "drawdownFromHighestPct")),
        ("highestPriceBnb", prop(&metrics, "highestPriceBnb")),
        ("highestPriceUsd", prop(&metrics, "highestPriceUsd")),
        ("buyCount", prop(&metrics, "buyCount")),
        ("sellCount", prop(&metrics, "sellCount")),
        ("tickCount", prop(&metrics, "tickCount")),
        ("peakTimeSeconds", prop(&metrics, "peakTimeSeconds")),
        ("hasFlashCrash", JsVal::Bool(has_flash)),
    ]);
    let flash_out = if crash_period.is_nullish() {
        JsVal::Null
    } else {
        crash_period
    };
    let block_dump_out = if block_dump.is_nullish() {
        JsVal::Null
    } else {
        block_dump
    };
    Ok(obj(vec![
        ("category", category),
        ("maxMarketCap", max_mc),
        ("classInfo", class_info),
        ("reason", reason),
        ("flashCrashPeriod", flash_out),
        ("blockDump", block_dump_out),
        ("violentCrashBlocks", JsVal::array(violent)),
        ("firstTickTime", prop(&metrics, "firstTickTime")),
        ("lastTickTime", prop(&metrics, "lastTickTime")),
        ("maxChangePercent", prop(&metrics, "maxChangePercent")),
        ("finalChangePercent", prop(&metrics, "finalChangePercent")),
    ]))
}

// ───────────────────────── firstIdle visible at ─────────────────────────

/// `computeFirstIdleVisibleAt(ticks, cfg)` → number (ms) or JS `null`.
pub fn compute_first_idle_visible_at(ticks: &JsVal, cfg: &JsVal) -> JsVal {
    let min_ticks = cfg_truthy_or(cfg, "minTicks", MIN_TICKS);
    let idle_ms = cfg_truthy_or(cfg, "idleSeconds", OPB_DEFAULT_IDLE_SECONDS) * 1000.0;
    let big_idle_ms = cfg_truthy_or(cfg, "bigIdleSeconds", OPB_DEFAULT_BIG_IDLE_SECONDS) * 1000.0;
    let big_bnb = {
        let v = prop(cfg, "bigTickBnb");
        if v.is_nullish() {
            OPB_DEFAULT_BIG_TICK_BNB
        } else {
            to_num(&v)
        }
    };
    let mut pts: Vec<(f64, bool)> = Vec::new();
    for t in arr(ticks) {
        let ts_v = prop(t, "ts");
        if ts_v.is_nullish() {
            continue;
        }
        let ts = to_num(&ts_v);
        let bnb = num_or_zero(&prop(t, "bnbAmount"));
        pts.push((ts, bnb >= big_bnb));
    }
    if (pts.len() as f64) < min_ticks {
        return JsVal::Null;
    }
    v8_sort_by(&mut pts, |a, b| js_num_cmp(a.0 - b.0));

    let mut vis1: Option<f64> = None;
    for i in 1..pts.len() {
        if (i as f64) >= min_ticks && pts[i].0 - pts[i - 1].0 >= idle_ms {
            vis1 = Some(pts[i - 1].0 + idle_ms);
            break;
        }
    }
    let mut vis2: Option<f64> = None;
    let mut j = 0usize;
    for i in 0..pts.len() {
        if !pts[i].1 {
            continue;
        }
        let fire_at = pts[i].0 + big_idle_ms;
        let mut k = i + 1;
        while k < pts.len() && !pts[k].1 {
            k += 1;
        }
        if k < pts.len() && pts[k].0 < fire_at {
            continue;
        }
        while j < pts.len() && pts[j].0 < fire_at {
            j += 1;
        }
        if j >= pts.len() {
            break;
        }
        if (j + 1) as f64 >= min_ticks {
            vis2 = Some(fire_at);
            break;
        }
    }
    match (vis1, vis2) {
        (None, None) => JsVal::Null,
        (Some(a), None) => num(a),
        (None, Some(b)) => num(b),
        (Some(a), Some(b)) => num(jsnum::min(&[jsnum::JsValue::Number(a), jsnum::JsValue::Number(b)]).unwrap_or(a)),
    }
}

/// `isWashTradingToken` compatibility shim (always false in source).
pub fn is_wash_trading_token() -> bool {
    false
}

/// `new Date(tsMs).toISOString()` used by offline profile rows (test helper).
pub fn ts_to_iso(ms: f64) -> Result<String, String> {
    to_iso_string(ms)
}

/// `computeFirstIdleVisibleAt` output as ISO string (used by `buildProfileRow`).
pub fn compute_first_idle_visible_at_iso(ticks: &JsVal, cfg: &JsVal) -> JsVal {
    let v = compute_first_idle_visible_at(ticks, cfg);
    match v {
        JsVal::Number(ms) => match to_iso_string(ms) {
            Ok(s) => JsVal::String(s),
            Err(_) => JsVal::Null,
        },
        other => other,
    }
}

// Keep `num_or_zero_f` reachable for clippy dead-code in test builds.
#[allow(dead_code)]
fn _unused_num_or_zero_f(x: f64) -> f64 {
    num_or_zero_f(x)
}
