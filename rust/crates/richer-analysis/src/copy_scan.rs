//! Pure logic for `scripts/scan-copy-trade-clusters.cjs` (M3-T13):
//! - row normalization (`normalizeTickRow` inline in `fetchAll`)
//! - `pass1` (per-wallet distinct tokens → active set)
//! - `pass2` (per-token first-buy / last-sell window pairing)
//! - pair-cache payload dump / load / load-log formatting
//! - `report` anchor / FLY buyer checks
//!
//! Zero DB / network / clock. Ordering follows JS Map/Set insertion order and
//! UTF-16 string comparisons.

use std::collections::{HashMap, HashSet};

use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::jsutil::{
    js_add, js_gt, js_lt, js_lowercase, max2, min2, prop, spread_js_obj, strict_eq, to_num,
};
use crate::jstime::date_ms_of;
use crate::roster::{build_roster_pairs, BuildRosterResult, RosterOpts, RosterPair};

/// Collector dust threshold (same domain as FA factor input).
pub const MIN_TICK_BNB: f64 = 0.001;
/// PostgREST max-rows page size (keyset pagination red line).
pub const PAGE: usize = 1000;
/// Anchor wallets (user-designated; missed anchor = criterion drift).
pub const ANCHORS: [&str; 3] = [
    "0xbf004bff64725914ee36d03b87d6965b0ced4903",
    "0xa83b73f5644cde337b61da79589f10ea15548811",
    "0xd6ab395c3aa21499e50e13bc87d134f2c54e0244",
];
/// FLY mirror token (22% holder true follower; 40 hex digits).
pub const FLY_TOKEN: &str = "0x4ec2c14230a818fcb8947c3999f7a4a872437777";

fn js_str_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn js_str_lt(a: &str, b: &str) -> bool {
    js_str_cmp(a, b) == std::cmp::Ordering::Less
}

/// One normalized in-memory row after `fetchAll` filtering:
/// `{ w, t, buy: 1|0, bnb, blk }` (JS object; `blk` kept raw).
#[derive(Debug, Clone)]
pub struct ScanRow {
    pub w: String,
    pub t: String,
    pub buy: bool,
    pub bnb: f64,
    pub blk: JsVal,
}

impl ScanRow {
    pub fn new(w: &str, t: &str, buy: bool, bnb: f64, blk: f64) -> Self {
        ScanRow {
            w: w.to_string(),
            t: t.to_string(),
            buy,
            bnb,
            blk: JsVal::Number(blk),
        }
    }
}

/// `n.toLocaleString()` for finite numbers in Node's default en-US locale.
pub fn to_locale_string(x: f64) -> String {
    if !x.is_finite() {
        return jsnum::number_to_string(x);
    }
    let neg = x < 0.0;
    let ax = x.abs();
    let s = jsnum::number_to_string(ax);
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

/// Inline row conversion/filter from `fetchAll`:
/// dust (`Number(bnb_amount) >= 0.001`), optional in-memory time window
/// (`new Date(block_time).getTime() >= sinceMs`), `wallet=(sender||trader).lower`,
/// `token=token_address.lower`, `buy = trade_type === 'buy'`.
pub fn normalize_tick_row(
    row: &JsVal,
    with_time_filter: bool,
    since_ms: f64,
) -> Result<Option<ScanRow>, String> {
    let bnb = to_num(&prop(row, "bnb_amount"));
    if !(bnb >= MIN_TICK_BNB) {
        return Ok(None);
    }
    if !with_time_filter {
        let bt = date_ms_of(&prop(row, "block_time"));
        if !(bt >= since_ms) {
            return Ok(None);
        }
    }
    let sender = prop(row, "sender_address");
    let wallet_v = if sender.js_truthy() {
        sender
    } else {
        let trader = prop(row, "trader_address");
        if trader.js_truthy() {
            trader
        } else {
            JsVal::str("")
        }
    };
    let wallet = match &wallet_v {
        JsVal::String(s) => js_lowercase(s),
        JsVal::Undefined | JsVal::Null => String::new(),
        other => {
            return Err(format!(
                "TypeError: {}.toLowerCase is not a function",
                other.js_to_string()
            ))
        }
    };
    if wallet.is_empty() {
        return Ok(None);
    }
    let token_v = prop(row, "token_address");
    let token = match &token_v {
        JsVal::String(s) => js_lowercase(s),
        JsVal::Undefined | JsVal::Null => {
            return Err("TypeError: Cannot read properties of null (reading 'toLowerCase')".to_string())
        }
        other => {
            return Err(format!(
                "TypeError: {}.toLowerCase is not a function",
                other.js_to_string()
            ))
        }
    };
    let buy = strict_eq(&prop(row, "trade_type"), &JsVal::str("buy"));
    let blk = prop(row, "block_number");
    Ok(Some(ScanRow { w: wallet, t: token, buy, bnb, blk }))
}

#[derive(Debug, Clone)]
pub struct Pass1Result {
    pub wallet_count: usize,
    pub active: Vec<String>,
}

/// `pass1(rows)`: per-wallet distinct token Set; active iff `size >= minTokens`.
pub fn pass1(rows: &[ScanRow], min_tokens: f64) -> Pass1Result {
    let mut idx: HashMap<String, usize> = HashMap::new();
    let mut order: Vec<String> = Vec::new();
    let mut token_sets: Vec<HashSet<String>> = Vec::new();
    for r in rows {
        let i = match idx.get(&r.w) {
            Some(&i) => i,
            None => {
                let i = order.len();
                order.push(r.w.clone());
                idx.insert(r.w.clone(), i);
                token_sets.push(HashSet::new());
                i
            }
        };
        token_sets[i].insert(r.t.clone());
    }
    let active: Vec<String> = order
        .iter()
        .enumerate()
        .filter(|(i, _)| (token_sets[*i].len() as f64) >= min_tokens)
        .map(|(_, w)| w.clone())
        .collect();
    Pass1Result { wallet_count: order.len(), active }
}

#[derive(Debug, Clone, Default)]
pub struct PairStat {
    pub co: f64,
    pub sell_sync: f64,
    pub even: f64,
    pub later_a: f64,
    pub later_b: f64,
}

impl PairStat {
    /// `{ co, sellSync, even, laterA, laterB }` (insertion order matches JS).
    pub fn to_jsval(&self) -> JsVal {
        JsVal::object_pairs([
            ("co", JsVal::Number(self.co)),
            ("sellSync", JsVal::Number(self.sell_sync)),
            ("even", JsVal::Number(self.even)),
            ("laterA", JsVal::Number(self.later_a)),
            ("laterB", JsVal::Number(self.later_b)),
        ])
    }

    pub fn to_roster_pair(&self, key: &str) -> RosterPair {
        RosterPair {
            key: key.to_string(),
            co: JsVal::Number(self.co),
            sell_sync: JsVal::Number(self.sell_sync),
            even: JsVal::Number(self.even),
            later_a: JsVal::Number(self.later_a),
            later_b: JsVal::Number(self.later_b),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Pass2Result {
    pub token_index_count: usize,
    pub pair_eval: f64,
    pub pairs: Vec<(String, PairStat)>,
}

fn pair_key(a: &str, b: &str) -> String {
    if js_str_lt(a, b) {
        format!("{}|{}", a, b)
    } else {
        format!("{}|{}", b, a)
    }
}

/// `pass2(rows, active)`: per-token first-buy / last-sell indices → sliding
/// window pair co-occurrence (`co`, `sellSync`, `even`, `laterA`, `laterB`).
pub fn pass2(
    rows: &[ScanRow],
    active: &[String],
    block_win: f64,
    sell_win: f64,
) -> Pass2Result {
    let active_set: HashSet<&str> = active.iter().map(String::as_str).collect();
    // token → ordered map wallet → (blk, bnb)
    let mut fb_order: Vec<String> = Vec::new();
    let mut fb_idx: HashMap<String, usize> = HashMap::new();
    let mut fb_wallets: Vec<Vec<String>> = Vec::new();
    let mut fb_wallet_idx: Vec<HashMap<String, usize>> = Vec::new();
    let mut fb_vals: Vec<Vec<(JsVal, f64)>> = Vec::new();
    // token → wallet → raw last sell blk
    let mut last_sell: HashMap<String, HashMap<String, JsVal>> = HashMap::new();

    for r in rows {
        if !active_set.contains(r.w.as_str()) {
            continue;
        }
        if r.buy {
            let ti = match fb_idx.get(&r.t) {
                Some(&i) => i,
                None => {
                    let i = fb_order.len();
                    fb_order.push(r.t.clone());
                    fb_idx.insert(r.t.clone(), i);
                    fb_wallets.push(Vec::new());
                    fb_wallet_idx.push(HashMap::new());
                    fb_vals.push(Vec::new());
                    i
                }
            };
            match fb_wallet_idx[ti].get(&r.w).copied() {
                Some(wi) => {
                    if js_lt(&r.blk, &fb_vals[ti][wi].0) {
                        fb_vals[ti][wi] = (r.blk.clone(), r.bnb);
                    }
                }
                None => {
                    let wi = fb_wallets[ti].len();
                    fb_wallets[ti].push(r.w.clone());
                    fb_wallet_idx[ti].insert(r.w.clone(), wi);
                    fb_vals[ti].push((r.blk.clone(), r.bnb));
                }
            }
        } else {
            let m = last_sell.entry(r.t.clone()).or_insert_with(HashMap::new);
            match m.get(&r.w) {
                Some(cur) if cur.js_truthy() && !js_gt(&r.blk, cur) => {}
                _ => {
                    m.insert(r.w.clone(), r.blk.clone());
                }
            }
        }
    }

    let mut pair_order: Vec<String> = Vec::new();
    let mut pair_idx: HashMap<String, usize> = HashMap::new();
    let mut pairs: Vec<PairStat> = Vec::new();
    let mut pair_eval = 0.0_f64;

    for ti in 0..fb_order.len() {
        let tok = &fb_order[ti];
        let mut evs: Vec<(String, JsVal, f64)> = fb_wallets[ti]
            .iter()
            .enumerate()
            .map(|(wi, w)| (w.clone(), fb_vals[ti][wi].0.clone(), fb_vals[ti][wi].1))
            .collect();
        // JS `Array.prototype.sort((a,b)=>a.blk-b.blk)` (stable; NaN comparator = +0)
        evs.sort_by(|a, b| {
            let d = to_num(&a.1) - to_num(&b.1);
            if d.is_nan() || d == 0.0 {
                std::cmp::Ordering::Equal
            } else if d < 0.0 {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        });
        let sells = last_sell.get(tok);
        for i in 0..evs.len() {
            let a = &evs[i];
            for j in (i + 1)..evs.len() {
                let b = &evs[j];
                let diff = to_num(&b.1) - to_num(&a.1);
                if !(diff <= block_win) {
                    break;
                }
                pair_eval += 1.0;
                let k = pair_key(&a.0, &b.0);
                let pi = match pair_idx.get(&k) {
                    Some(&i) => i,
                    None => {
                        let i = pairs.len();
                        pair_order.push(k.clone());
                        pair_idx.insert(k.clone(), i);
                        pairs.push(PairStat::default());
                        i
                    }
                };
                let st = &mut pairs[pi];
                st.co += 1.0;
                if js_lt(&a.1, &b.1) {
                    st.later_b += 1.0;
                } else if js_lt(&b.1, &a.1) {
                    st.later_a += 1.0;
                }
                let hi = max2(a.2, b.2);
                let lo = min2(a.2, b.2);
                if lo > 0.0 && hi / lo <= 1.25 {
                    st.even += 1.0;
                }
                if let Some(sells_map) = sells {
                    let sa = sells_map.get(&a.0);
                    let sb = sells_map.get(&b.0);
                    if let (Some(sa), Some(sb)) = (sa, sb) {
                        if !sa.is_nullish() && !sb.is_nullish() {
                            let d = (to_num(sa) - to_num(sb)).abs();
                            if d <= sell_win {
                                st.sell_sync += 1.0;
                            }
                        }
                    }
                }
            }
        }
    }

    let out_pairs: Vec<(String, PairStat)> = pair_order
        .into_iter()
        .map(|k| {
            let st = pairs[pair_idx[&k]].clone();
            (k, st)
        })
        .collect();
    Pass2Result {
        token_index_count: fb_order.len(),
        pair_eval,
        pairs: out_pairs,
    }
}

/// `arr.push({ k, ...st })` array.
pub fn pairs_to_array(pairs: &[(String, PairStat)]) -> JsVal {
    JsVal::array(
        pairs
            .iter()
            .map(|(k, st)| {
                let mut entries: Vec<(String, JsVal)> = vec![("k".to_string(), JsVal::str(k.clone()))];
                if let JsVal::Object(es) = st.to_jsval() {
                    for (key, v) in es.iter() {
                        entries.push((key.clone(), v.clone()));
                    }
                }
                JsVal::object_from(entries)
            })
            .collect(),
    )
}

fn set_obj_key(entries: &mut Vec<(String, JsVal)>, key: &str, val: JsVal) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

pub struct PairsDump {
    pub payload: JsVal,
    pub fly_buyers: Vec<String>,
    pub wallet_count: usize,
    pub pairs_count: usize,
}

/// `dumpPairs` payload construction (`{ meta: {...meta, pairCount, wallets}, pairs }`).
pub fn dump_pairs_payload(
    meta: &JsVal,
    pairs: &[(String, PairStat)],
    rows: &[ScanRow],
    min_tokens: f64,
) -> PairsDump {
    let pairs_arr = pairs_to_array(pairs);
    let mut fly_buyers: Vec<String> = Vec::new();
    let mut fly_seen: HashSet<String> = HashSet::new();
    for r in rows {
        if r.t == FLY_TOKEN && r.buy && fly_seen.insert(r.w.clone()) {
            fly_buyers.push(r.w.clone());
        }
    }
    // wallet-level stats: insertion order = wallet first appearance in rows
    let mut w_order: Vec<String> = Vec::new();
    let mut w_idx: HashMap<String, usize> = HashMap::new();
    let mut w_tokens: Vec<HashSet<String>> = Vec::new();
    let mut w_buys: Vec<f64> = Vec::new();
    let mut w_sells: Vec<f64> = Vec::new();
    for r in rows {
        let i = match w_idx.get(&r.w) {
            Some(&i) => i,
            None => {
                let i = w_order.len();
                w_order.push(r.w.clone());
                w_idx.insert(r.w.clone(), i);
                w_tokens.push(HashSet::new());
                w_buys.push(0.0);
                w_sells.push(0.0);
                i
            }
        };
        w_tokens[i].insert(r.t.clone());
        if r.buy {
            w_buys[i] += 1.0;
        } else {
            w_sells[i] += 1.0;
        }
    }
    let mut wallets_entries: Vec<(String, JsVal)> = Vec::new();
    for (i, w) in w_order.iter().enumerate() {
        let token_n = w_tokens[i].len() as f64;
        if token_n < min_tokens {
            continue;
        }
        wallets_entries.push((
            w.clone(),
            JsVal::object_pairs([
                ("tokens", JsVal::Number(token_n)),
                ("buys", JsVal::Number(w_buys[i])),
                ("sells", JsVal::Number(w_sells[i])),
            ]),
        ));
    }
    let wallet_count = wallets_entries.len();

    let mut meta_entries: Vec<(String, JsVal)> = Vec::new();
    spread_js_obj(&mut meta_entries, meta);
    set_obj_key(
        &mut meta_entries,
        "flyBuyers",
        JsVal::array(fly_buyers.iter().map(|w| JsVal::str(w.clone())).collect()),
    );
    set_obj_key(&mut meta_entries, "walletCount", JsVal::Number(wallet_count as f64));
    let mut meta_out = meta_entries;
    set_obj_key(&mut meta_out, "pairCount", JsVal::Number(pairs.len() as f64));
    set_obj_key(&mut meta_out, "wallets", JsVal::object_from(wallets_entries));
    let payload = JsVal::object_pairs([
        ("meta", JsVal::object_from(meta_out)),
        ("pairs", pairs_arr),
    ]);
    PairsDump { payload, fly_buyers, wallet_count, pairs_count: pairs.len() }
}

pub struct LoadedPairs {
    pub pairs: Vec<(String, JsVal)>,
    pub meta: JsVal,
}

/// `loadPairsCache` JSON structure → Map entries (dedupe keeps first position,
/// last value, matching JS `Map.prototype.set`) + meta.
pub fn parse_pairs_cache(parsed: &JsVal) -> Result<LoadedPairs, String> {
    let pairs_v = prop(parsed, "pairs");
    let items = match &pairs_v {
        JsVal::Array(a) => a,
        _ => {
            return Err("TypeError: parsed.pairs is not iterable".to_string());
        }
    };
    let mut order: Vec<String> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();
    let mut vals: Vec<JsVal> = Vec::new();
    for p in items.iter() {
        let entries = match p {
            JsVal::Object(e) => e,
            _ => {
                return Err("TypeError: Cannot destructure property 'k' of undefined".to_string())
            }
        };
        let mut k_v = JsVal::Undefined;
        let mut rest: Vec<(String, JsVal)> = Vec::new();
        for (key, v) in entries.iter() {
            if key == "k" {
                k_v = v.clone();
            } else {
                rest.push((key.clone(), v.clone()));
            }
        }
        // JS Map keys preserve raw type; real cache keys are strings. Use JS
        // string rendering here (buildRoster expects string keys).
        let k = k_v.js_to_string();
        match index.get(&k) {
            Some(&i) => vals[i] = JsVal::object_from(rest),
            None => {
                let i = vals.len();
                order.push(k.clone());
                index.insert(k.clone(), i);
                vals.push(JsVal::object_from(rest));
            }
        }
    }
    let pairs = order
        .into_iter()
        .enumerate()
        .map(|(i, k)| (k, vals[i].clone()))
        .collect();
    let meta = prop(parsed, "meta");
    Ok(LoadedPairs { pairs, meta })
}

/// `loadPairsCache` log line meta part:
/// `meta=${JSON.stringify({ ...parsed.meta, flyBuyers: parsed.meta.flyBuyers?.length + ' 个 FLY 买家' })}`.
pub fn format_load_cache_line(parsed: &JsVal, pair_count: usize) -> Result<String, String> {
    let meta = prop(parsed, "meta");
    if meta.is_nullish() {
        let kind = match meta {
            JsVal::Null => "null",
            _ => "undefined",
        };
        return Err(format!(
            "TypeError: Cannot read properties of {} (reading 'flyBuyers')",
            kind
        ));
    }
    let fb = prop(&meta, "flyBuyers");
    let len_v = if fb.is_nullish() { JsVal::Undefined } else { prop(&fb, "length") };
    let disp = js_add(&len_v, &JsVal::str(" 个 FLY 买家"));
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    spread_js_obj(&mut entries, &meta);
    set_obj_key(&mut entries, "flyBuyers", disp);
    Ok(format!(
        "[缓存] 读回 pair 统计 {} 对（meta={}）",
        to_locale_string(pair_count as f64),
        JsVal::object_from(entries).js_json_stringify()
    ))
}

/// `new Set(fetchMeta.flyBuyers)` → ordered unique list of string values.
pub fn fly_buyers_from_meta(meta: &JsVal) -> Result<Vec<String>, String> {
    let fb = prop(meta, "flyBuyers");
    match &fb {
        JsVal::Null | JsVal::Undefined => Ok(Vec::new()),
        JsVal::Array(items) => {
            let mut out: Vec<String> = Vec::new();
            let mut seen: HashSet<String> = HashSet::new();
            for it in items.iter() {
                let s = it.js_to_string();
                if seen.insert(s.clone()) {
                    out.push(s);
                }
            }
            Ok(out)
        }
        JsVal::String(s) => {
            // JS string iterator yields code points (not UTF-16 units).
            let mut out: Vec<String> = Vec::new();
            let mut seen: HashSet<String> = HashSet::new();
            for ch in s.chars() {
                let x = ch.to_string();
                if seen.insert(x.clone()) {
                    out.push(x);
                }
            }
            Ok(out)
        }
        _ => Err("TypeError: fetchMeta.flyBuyers is not iterable".to_string()),
    }
}

/// `new Set(fetchMeta.flyBuyers)` when meta is missing `.flyBuyers` → empty.
pub fn fly_buyers_from_meta_opt(meta: &JsVal) -> Result<Vec<String>, String> {
    if meta.is_nullish() {
        let kind = match meta {
            JsVal::Null => "null",
            _ => "undefined",
        };
        return Err(format!(
            "TypeError: Cannot read properties of {} (reading 'flyBuyers')",
            kind
        ));
    }
    fly_buyers_from_meta(meta)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScanReport {
    pub anchor_ok: bool,
    pub fly_buyers: usize,
    pub fly_hits: Vec<String>,
}

/// `report(wallets, flyBuyerSet)`.
pub fn report(wallets: &[JsVal], fly_buyers: &[String]) -> ScanReport {
    let mut anchor_ok = true;
    for a in ANCHORS.iter() {
        let hit = wallets
            .iter()
            .any(|w| matches!(prop(w, "address"), JsVal::String(ref s) if s == a));
        if !hit {
            anchor_ok = false;
        }
    }
    let mut roster: HashSet<String> = HashSet::new();
    for w in wallets {
        if let JsVal::String(s) = prop(w, "address") {
            roster.insert(s);
        }
    }
    let fly_hits: Vec<String> = fly_buyers
        .iter()
        .filter(|w| roster.contains(w.as_str()))
        .cloned()
        .collect();
    ScanReport { anchor_ok, fly_buyers: fly_buyers.len(), fly_hits }
}

/// Convert loaded cache pairs to `RosterPair` records (raw stats preserved).
pub fn roster_pairs_from_loaded(pairs: &[(String, JsVal)]) -> Vec<RosterPair> {
    pairs
        .iter()
        .map(|(k, st)| RosterPair::from_entry(k.clone(), st))
        .collect()
}

/// Convert fresh pass2 pairs to `RosterPair` records (numeric stats).
pub fn roster_pairs_from_scan(pairs: &[(String, PairStat)]) -> Vec<RosterPair> {
    pairs.iter().map(|(k, st)| st.to_roster_pair(k)).collect()
}

/// `buildRoster` wrapper over scan pairs (shared pure implementation).
pub fn build_roster_from_scan(pairs: &[(String, PairStat)], opts: &RosterOpts) -> BuildRosterResult {
    let records = roster_pairs_from_scan(pairs);
    build_roster_pairs(&records, opts)
}
