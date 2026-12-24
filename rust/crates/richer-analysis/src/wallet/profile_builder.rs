//! `wallet-profile-builder.js`: amountBucket / minIgnoreNull / buildProfileFromTicks /
//! mergeOfflineProfile (Value/JsVal layer replicates JS dynamic semantics).

use indexmap::IndexMap;
use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::jstime::date_ms_of;
use crate::jsutil::*;
use crate::wallet::constants::*;

fn cmp_num(a: f64, b: f64) -> std::cmp::Ordering {
    let d = a - b;
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

/// `amountBucket(maxBnb)` (NaN → `big`, `-Infinity` → `dust`).
pub fn amount_bucket(max_bnb: f64) -> &'static str {
    if max_bnb < DUST_BNB {
        "dust"
    } else if max_bnb < TINY_BNB {
        "tiny"
    } else if max_bnb < LARGE_BNB {
        "small"
    } else if max_bnb < MEDIUM_BNB {
        "medium"
    } else {
        "big"
    }
}

/// JS `ToPrimitive` for relational comparison on JSON-like values (Array/Object → String).
fn relational_primitive(v: &JsVal) -> JsVal {
    match v {
        JsVal::Array(_) | JsVal::Object(_) => JsVal::String(v.js_to_string()),
        other => other.clone(),
    }
}

/// JS `<` relational comparison including composite ToPrimitive string branch.
fn relational_lt(a: &JsVal, b: &JsVal) -> bool {
    let pa = relational_primitive(a);
    let pb = relational_primitive(b);
    js_lt(&pa, &pb)
}

/// `minIgnoreNull(...vals)` — ignore null/undefined, JS `<` comparison, NaN sticky once first.
pub fn min_ignore_null(vals: &[JsVal]) -> JsVal {
    let mut m: Option<JsVal> = None;
    for v in vals {
        if v.is_nullish() {
            continue;
        }
        match &m {
            None => m = Some(v.clone()),
            Some(cur) => {
                if relational_lt(v, cur) {
                    m = Some(v.clone());
                }
            }
        }
    }
    m.unwrap_or(JsVal::Null)
}

fn prop_throw(v: &JsVal, key: &str) -> Result<JsVal, String> {
    match v {
        JsVal::Null => Err(format!(
            "Cannot read properties of null (reading '{}')",
            key
        )),
        JsVal::Undefined => Err(format!(
            "Cannot read properties of undefined (reading '{}')",
            key
        )),
        _ => Ok(prop(v, key)),
    }
}

fn str_in(s: &JsVal, list: &[&str]) -> bool {
    match s {
        JsVal::String(x) => list.iter().any(|c| x == c),
        _ => false,
    }
}

fn read_ticks(ticks: &JsVal) -> Result<Vec<JsVal>, String> {
    match ticks {
        JsVal::Array(a) => Ok(a.as_slice().to_vec()),
        // JS `for (const t of "ab")` iterates one-character strings (each row has no
        // `token_address` and is skipped).
        JsVal::String(s) => Ok(s.chars().map(|c| JsVal::String(c.to_string())).collect()),
        _ => Err("ticks is not iterable".to_string()),
    }
}

#[derive(Default)]
struct TokAgg {
    max_bnb: f64,
    buys: Vec<(f64, f64)>,
    sells: Vec<(f64, f64, JsVal)>,
}

/// JS SameValueZero for Map keys (primitives only; object/array keys compare by identity,
/// and distinct decoded instances are never identical).
fn map_key_eq(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::Number(x), JsVal::Number(y)) => (x.is_nan() && y.is_nan()) || x == y,
        (JsVal::String(x), JsVal::String(y)) => x == y,
        (JsVal::Bool(x), JsVal::Bool(y)) => x == y,
        (JsVal::Null, JsVal::Null) => true,
        (JsVal::Undefined, JsVal::Undefined) => true,
        _ => false,
    }
}

fn internal_map_key(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => format!("s:{}", s),
        JsVal::Number(n) => format!("n:{}", num_str(*n)),
        JsVal::Bool(b) => format!("b:{}", b),
        JsVal::Null => "null".to_string(),
        JsVal::Undefined => "undefined".to_string(),
        JsVal::Array(_) | JsVal::Object(_) => format!("o:{}", v.js_to_string()),
    }
}

fn map_lookup<'a>(pairs: &'a [(JsVal, JsVal)], tok: &JsVal) -> Option<&'a JsVal> {
    pairs
        .iter()
        .find(|(k, _)| map_key_eq(k, tok))
        .map(|(_, v)| v)
}

/// `buildProfileFromTicks(ticks, tokenProfiles, opts = {})`.
pub fn build_profile_from_ticks(
    ticks: &JsVal,
    token_profiles: &JsVal,
    opts: &JsVal,
) -> Result<JsVal, String> {
    let empty_opts = JsVal::object();
    let opts_v = match opts {
        JsVal::Undefined => &empty_opts,
        other => other,
    };
    if matches!(opts_v, JsVal::Null) {
        return Err("Cannot read properties of null (reading 'largeTradeBnb')".to_string());
    }
    let large_raw = prop(opts_v, "largeTradeBnb");
    let large_trade_bnb = if large_raw.is_nullish() {
        1.0
    } else {
        to_num(&large_raw)
    };
    let eff_raw = prop(opts_v, "effectiveTradeBnb");
    let effective_trade_bnb = if eff_raw.is_nullish() {
        0.4
    } else {
        to_num(&eff_raw)
    };
    let rows = read_ticks(ticks)?;
    let rows: Vec<&JsVal> = rows.iter().collect();
    // tokenProfiles instanceof Map → only Map marker accepted; else empty Map.
    let map_entries: Option<Vec<(JsVal, JsVal)>> = as_map_entries(token_profiles);
    let tp_pairs: Vec<(JsVal, JsVal)> = map_entries.unwrap_or_default();

    let as_of_raw = prop(opts_v, "asOfMs");
    let as_of_ms: Option<f64> = if as_of_raw.is_nullish() {
        None
    } else {
        Some(to_num(&as_of_raw))
    };
    let recent_raw = prop(opts_v, "recentMs");
    let recent_ms = if recent_raw.is_nullish() {
        BAD_ACTION_RECENT_MS
    } else {
        to_num(&recent_raw)
    };
    let recent_since: Option<f64> = as_of_ms.map(|a| a - recent_ms);

    let mut by_token: IndexMap<String, (JsVal, TokAgg)> = IndexMap::new();
    let mut total_bnb = 0.0f64;
    let mut tick_count = 0.0f64;
    let mut buy_count = 0.0f64;
    let mut sell_count = 0.0f64;
    let mut large_trade_count = 0.0f64;
    let mut effective_trade_count = 0.0f64;
    let mut first_seen = JsVal::Null;

    for t in rows.iter() {
        let tok_v = prop_throw(t, "token_address")?;
        if !tok_v.js_truthy() {
            continue;
        }
        let tok_key = internal_map_key(&tok_v);
        let bnb = num_or_zero(&prop(t, "bnb_amount"));
        let _price = num_or_zero(&prop(t, "price_usd"));
        let bt = date_ms_of(&prop(t, "block_time"));
        let trade_type = prop(t, "trade_type");
        total_bnb += bnb;
        tick_count += 1.0;
        if matches!(&trade_type, JsVal::String(s) if s == "buy") {
            buy_count += 1.0;
        } else if matches!(&trade_type, JsVal::String(s) if s == "sell") {
            sell_count += 1.0;
        }
        if bnb >= large_trade_bnb {
            large_trade_count += 1.0;
        }
        if bnb >= effective_trade_bnb {
            effective_trade_count += 1.0;
        }
        let first_update = match &first_seen {
            JsVal::Null => true,
            JsVal::Number(n) => bt < *n,
            _ => false,
        };
        if first_update {
            first_seen = JsVal::Number(bt);
        }
        let entry = by_token
            .entry(tok_key)
            .or_insert_with(|| (tok_v.clone(), TokAgg::default()));
        let e = &mut entry.1;
        if bnb > e.max_bnb {
            e.max_bnb = bnb;
        }
        if matches!(&trade_type, JsVal::String(s) if s == "buy") {
            e.buys.push((bt, bnb));
        } else if matches!(&trade_type, JsVal::String(s) if s == "sell") {
            e.sells.push((bt, bnb, prop(t, "block_number")));
        }
    }

    // buckets
    let mut dust = 0.0f64;
    let mut tiny = 0.0f64;
    let mut small = 0.0f64;
    let mut medium = 0.0f64;
    let mut big = 0.0f64;
    for (_, e) in by_token.values() {
        match amount_bucket(e.max_bnb) {
            "dust" => dust += 1.0,
            "tiny" => tiny += 1.0,
            "small" => small += 1.0,
            "medium" => medium += 1.0,
            _ => big += 1.0,
        }
    }
    let total = by_token.len() as f64;

    // hold FIFO
    let mut hold_secs: Vec<f64> = Vec::new();
    for (_, e) in by_token.values() {
        let mut evs: Vec<(f64, bool)> = Vec::new();
        for (bt, bnb) in &e.buys {
            if *bnb >= HOLD_PAIR_MIN_BNB {
                evs.push((*bt, true));
            }
        }
        for (bt, bnb, _) in &e.sells {
            if *bnb >= HOLD_PAIR_MIN_BNB {
                evs.push((*bt, false));
            }
        }
        if evs.is_empty() {
            continue;
        }
        evs.sort_by(|a, b| cmp_num(a.0, b.0));
        let mut buy_q: Vec<f64> = Vec::new();
        let mut head = 0usize;
        for (t, is_buy) in evs {
            if is_buy {
                buy_q.push(t);
            } else if head < buy_q.len() {
                let sec = jsnum::round((t - buy_q[head]) / 1000.0);
                hold_secs.push(max2(0.0, sec));
                head += 1;
            }
        }
    }
    hold_secs.sort_by(|a, b| cmp_num(*a, *b));
    let avg_hold_seconds = if !hold_secs.is_empty() {
        let sum = hold_secs.iter().fold(0.0f64, |a, x| a + x);
        jsnum::round(sum / hold_secs.len() as f64)
    } else {
        0.0
    };
    let median_hold_seconds = if !hold_secs.is_empty() {
        JsVal::Number(hold_secs[(hold_secs.len() / 2) as usize])
    } else {
        JsVal::Null
    };

    // aggregatedTradeCount
    let mut aggregated_trade_count = 0.0f64;
    for (_, e) in by_token.values() {
        let mut evs: Vec<(f64, bool)> = Vec::new();
        for (bt, _) in &e.buys {
            evs.push((*bt, true));
        }
        for (bt, _, _) in &e.sells {
            evs.push((*bt, false));
        }
        if evs.is_empty() {
            continue;
        }
        evs.sort_by(|a, b| cmp_num(a.0, b.0));
        let mut prev_t: Option<f64> = None;
        let mut prev_buy: Option<bool> = None;
        for (t, is_buy) in evs {
            let same_dir_gap = match (prev_buy, prev_t) {
                (Some(pb), Some(pt)) => pb == is_buy && (t - pt) < AVG_AGG_GAP_MS,
                _ => false,
            };
            if prev_t.is_none() || !same_dir_gap {
                aggregated_trade_count += 1.0;
            }
            prev_t = Some(t);
            prev_buy = Some(is_buy);
        }
    }

    // bad_action
    let mut bad_action_24h = false;
    let mut bad_count = 0.0f64;
    let mut bad_buy_count = 0.0f64;
    let mut bad_sell_count = 0.0f64;
    let mut early_large_buy_count = 0.0f64;
    let mut crash_large_sell_count = 0.0f64;
    let mut tier2_count = 0.0f64;
    for (_, (tok_v, e)) in by_token.iter() {
        let prof_owned = map_lookup(&tp_pairs, tok_v).cloned();
        let prof = match prof_owned {
            Some(p) if p.js_truthy() => p,
            _ => continue,
        };
        let cat = prop(&prof, "category");
        if str_in(&cat, &BAD_ACTION_NEUTRAL_CATEGORIES) {
            continue;
        }
        let first_tick_time = prop(&prof, "firstTickTime");
        if first_tick_time.js_truthy() {
            let is_buy_cat = str_in(&cat, &BAD_BUY_CATEGORIES);
            let ft_num = to_num(&first_tick_time);
            for (bt, bnb) in &e.buys {
                let age = *bt - ft_num;
                if age >= 0.0 && age < BAD_BUY_EARLY_MS && *bnb >= BAD_BUY_BNB {
                    early_large_buy_count += 1.0;
                    if is_buy_cat {
                        bad_buy_count += 1.0;
                        bad_count += 1.0;
                        if let Some(rs) = recent_since {
                            if *bt >= rs {
                                bad_action_24h = true;
                            }
                        }
                    }
                }
            }
        }
        let fcp = prop(&prof, "flashCrashPeriod");
        if fcp.js_truthy() {
            let is_sell_cat = str_in(&cat, &BAD_SELL_CATEGORIES);
            let peak = to_num(&prop(&fcp, "peakTime"));
            let floor = to_num(&prop(&fcp, "floorTime"));
            for (bt, bnb, _) in &e.sells {
                if *bt >= peak && *bt <= floor && *bnb >= BAD_SELL_BNB {
                    crash_large_sell_count += 1.0;
                    if is_sell_cat {
                        bad_sell_count += 1.0;
                        bad_count += 1.0;
                        if let Some(rs) = recent_since {
                            if *bt >= rs {
                                bad_action_24h = true;
                            }
                        }
                    }
                }
            }
            let vcb = prop(&prof, "violentCrashBlocks");
            // JS truthiness gate: `prof.violentCrashBlocks && prof.violentCrashBlocks.length`.
            let vcb_len_truthy = match &vcb {
                JsVal::Array(a) => !a.is_empty(),
                JsVal::String(s) => !s.is_empty(),
                JsVal::Object(_) => prop(&vcb, "length").js_truthy(),
                _ => false,
            };
            if is_sell_cat && vcb.js_truthy() && vcb_len_truthy {
                let items: Vec<JsVal> = match &vcb {
                    JsVal::Array(a) => a.iter().cloned().collect(),
                    JsVal::String(s) => s.chars().map(|c| JsVal::String(c.to_string())).collect(),
                    JsVal::Object(_) => as_set_items(&vcb).unwrap_or_default(),
                    _ => Vec::new(),
                };
                for (_, bnb, block) in &e.sells {
                    if block.is_nullish() {
                        continue;
                    }
                    let in_set = items.iter().any(|x| strict_eq(x, block));
                    if in_set && *bnb >= TIER2_SELL_LO_BNB && *bnb < TIER2_SELL_HI_BNB {
                        tier2_count += 1.0;
                    }
                }
            }
        }
    }

    let mut effective_token_count = 0.0f64;
    for (_, e) in by_token.values() {
        if e.max_bnb >= effective_trade_bnb {
            effective_token_count += 1.0;
        }
    }

    let buckets = JsVal::object_pairs([
        ("total", JsVal::Number(total)),
        ("dust", JsVal::Number(dust)),
        ("tiny", JsVal::Number(tiny)),
        ("small", JsVal::Number(small)),
        ("medium", JsVal::Number(medium)),
        ("big", JsVal::Number(big)),
    ]);
    let dust_ratio = if total > 0.0 { dust / total } else { 0.0 };
    let low_ratio = if total > 0.0 {
        (dust + tiny + small) / total
    } else {
        0.0
    };
    let low_tiny_ratio = if total > 0.0 { (dust + tiny) / total } else { 0.0 };
    let avg_bnb = if aggregated_trade_count > 0.0 {
        total_bnb / aggregated_trade_count
    } else {
        0.0
    };
    let bad_buy_ratio = if early_large_buy_count > 0.0 {
        bad_buy_count / early_large_buy_count
    } else {
        0.0
    };
    let bad_sell_ratio = if crash_large_sell_count > 0.0 {
        bad_sell_count / crash_large_sell_count
    } else {
        0.0
    };
    let bad_ratio = if large_trade_count > 0.0 {
        bad_count / large_trade_count
    } else {
        0.0
    };
    let tier2_ratio = if effective_trade_count > 0.0 {
        JsVal::Number(tier2_count / effective_trade_count)
    } else {
        JsVal::Null
    };

    Ok(JsVal::object_pairs([
        ("rawTotal", JsVal::Number(total)),
        ("tokenCount", JsVal::Number(total)),
        ("tickCount", JsVal::Number(tick_count)),
        ("totalBnb", JsVal::Number(total_bnb)),
        ("aggregatedTradeCount", JsVal::Number(aggregated_trade_count)),
        ("avgBnb", JsVal::Number(avg_bnb)),
        ("buyCount", JsVal::Number(buy_count)),
        ("sellCount", JsVal::Number(sell_count)),
        ("largeTradeCount", JsVal::Number(large_trade_count)),
        ("effectiveTradeCount", JsVal::Number(effective_trade_count)),
        ("effectiveTokenCount", JsVal::Number(effective_token_count)),
        ("buckets", buckets),
        ("dustRatio", JsVal::Number(dust_ratio)),
        ("lowRatio", JsVal::Number(low_ratio)),
        ("lowTinyRatio", JsVal::Number(low_tiny_ratio)),
        ("avgHoldSeconds", JsVal::Number(avg_hold_seconds)),
        ("medianHoldSeconds", median_hold_seconds),
        ("firstSeenMs", first_seen),
        ("badAction", JsVal::Bool(bad_action_24h)),
        ("badCount14d", JsVal::Number(bad_count)),
        ("badBuyCount", JsVal::Number(bad_buy_count)),
        ("badSellCount", JsVal::Number(bad_sell_count)),
        ("earlyLargeBuyCount", JsVal::Number(early_large_buy_count)),
        ("crashLargeSellCount", JsVal::Number(crash_large_sell_count)),
        ("badBuyRatio", JsVal::Number(bad_buy_ratio)),
        ("badSellRatio", JsVal::Number(bad_sell_ratio)),
        ("badRatio", JsVal::Number(bad_ratio)),
        ("tier2CrashBlockSellCount", JsVal::Number(tier2_count)),
        ("tier2Ratio", tier2_ratio),
    ]))
}

fn truthy_or_zero(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::Number(0.0)
    }
}

fn js_add_or_zero(a: &JsVal, b: &JsVal) -> JsVal {
    js_add(&truthy_or_zero(a), &truthy_or_zero(b))
}

fn div_ratio(numer: &JsVal, denom: &JsVal, denom_cmp_zero: fn(&JsVal, &JsVal) -> bool) -> JsVal {
    if denom_cmp_zero(denom, &JsVal::Number(0.0)) {
        JsVal::Number(to_num(numer) / to_num(denom))
    } else {
        JsVal::Number(0.0)
    }
}

fn gt_zero(a: &JsVal, _b: &JsVal) -> bool {
    js_gt(a, &JsVal::Number(0.0))
}

/// `mergeOfflineProfile(offline, inc)` (pure; no input mutation).
pub fn merge_offline_profile(offline: &JsVal, inc: &JsVal) -> Result<JsVal, String> {
    let empty = JsVal::object();
    let o: &JsVal = if offline.js_truthy() { offline } else { &empty };
    let i: &JsVal = if inc.js_truthy() { inc } else { &empty };

    let o_tick = truthy_or_zero(&prop(o, "tickCount"));
    let o_agg_raw = prop(o, "aggregatedTradeCount");
    if js_gt(&o_tick, &JsVal::Number(0.0)) && o_agg_raw.is_nullish() {
        return Err("stale offline profile: missing aggregatedTradeCount (rerun build-wallet-profiles)".to_string());
    }

    let total_bnb = js_add_or_zero(&prop(o, "totalBnb"), &prop(i, "totalBnb"));
    let tick_count = js_add_or_zero(&prop(o, "tickCount"), &prop(i, "tickCount"));
    let agg = js_add_or_zero(&prop(o, "aggregatedTradeCount"), &prop(i, "aggregatedTradeCount"));
    let buy_count = js_add_or_zero(&prop(o, "buyCount"), &prop(i, "buyCount"));
    let sell_count = js_add_or_zero(&prop(o, "sellCount"), &prop(i, "sellCount"));
    let large_count = js_add_or_zero(&prop(o, "largeTradeCount"), &prop(i, "largeTradeCount"));
    let eff_count = js_add_or_zero(&prop(o, "effectiveTradeCount"), &prop(i, "effectiveTradeCount"));
    let bad_count = js_add_or_zero(&prop(o, "badCount14d"), &prop(i, "badCount14d"));
    let early_buy = js_add_or_zero(&prop(o, "earlyLargeBuyCount"), &prop(i, "earlyLargeBuyCount"));
    let crash_sell = js_add_or_zero(&prop(o, "crashLargeSellCount"), &prop(i, "crashLargeSellCount"));
    let bad_buy = js_add_or_zero(&prop(o, "badBuyCount"), &prop(i, "badBuyCount"));
    let bad_sell = js_add_or_zero(&prop(o, "badSellCount"), &prop(i, "badSellCount"));
    let tier2 = js_add_or_zero(&prop(o, "tier2CrashBlockSellCount"), &prop(i, "tier2CrashBlockSellCount"));

    let avg_bnb = div_ratio(&total_bnb, &agg, gt_zero);
    let bad_buy_ratio = div_ratio(&bad_buy, &early_buy, gt_zero);
    let bad_sell_ratio = div_ratio(&bad_sell, &crash_sell, gt_zero);
    let bad_ratio = div_ratio(&bad_count, &large_count, gt_zero);
    let tier2_ratio = if js_gt(&eff_count, &JsVal::Number(0.0)) {
        JsVal::Number(to_num(&tier2) / to_num(&eff_count))
    } else {
        JsVal::Null
    };
    let first_seen = min_ignore_null(&[prop(o, "firstSeenMs"), prop(i, "firstSeenMs")]);
    let bad_action = JsVal::Bool(prop(o, "badAction").js_truthy() || prop(i, "badAction").js_truthy());

    // Keep every own key even when the value is `undefined` (JS object still has
    // the own property; fixture codec encodes it as `{"$jsUndefined": true}`).
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    let mut push = |k: &str, v: JsVal| {
        entries.push((k.to_string(), v));
    };
    push("rawTotal", prop(o, "tokenCount"));
    push("tokenCount", prop(o, "tokenCount"));
    push("effectiveTokenCount", prop(o, "effectiveTokenCount"));
    push("tickCount", tick_count);
    push("totalBnb", total_bnb);
    push("aggregatedTradeCount", agg);
    push("avgBnb", avg_bnb);
    push("buyCount", buy_count);
    push("sellCount", sell_count);
    push("largeTradeCount", large_count);
    push("effectiveTradeCount", eff_count);
    push("buckets", prop(o, "buckets"));
    push("dustRatio", prop(o, "dustRatio"));
    push("lowRatio", prop(o, "lowRatio"));
    push("lowTinyRatio", prop(o, "lowTinyRatio"));
    push("avgHoldSeconds", prop(o, "avgHoldSeconds"));
    push("medianHoldSeconds", prop(o, "medianHoldSeconds"));
    push("firstSeenMs", first_seen);
    push("badAction", bad_action);
    push("badCount14d", bad_count);
    push("badBuyCount", bad_buy);
    push("badSellCount", bad_sell);
    push("earlyLargeBuyCount", early_buy);
    push("crashLargeSellCount", crash_sell);
    push("badBuyRatio", bad_buy_ratio);
    push("badSellRatio", bad_sell_ratio);
    push("badRatio", bad_ratio);
    push("tier2CrashBlockSellCount", tier2);
    push("tier2Ratio", tier2_ratio);
    Ok(JsVal::object_from(entries))
}

// silence unused import if jsnum only used through round
const _: fn(f64) -> f64 = jsnum::round;
