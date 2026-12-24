//! Port of `src/market-analysis/cheat-snapshot.js` (baseline 093732b3).
//!
//! Full snapshot base shared with buy-point-analysis: row normalization,
//! wallet aggregation, `computeDerived` (all 182 keys), `countPumpDumps`,
//! famous roster loading and aggregator-router constants. Pure functions;
//! no DB/network/clock. Values are built as `JsVal` so JS number quirks
//! (NaN/±Infinity/-0/string numeric coercion) stay observable.

use indexmap::{IndexMap, IndexSet};
use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::engine_contract::JsThrowError;
use crate::jsutil::{
    js_add, js_gt, js_lowercase, js_lt, prop, round, str_of, strict_eq, to_fixed_num,
    to_fixed_str, to_num, truthy,
};
use crate::jstime::date_parse_value;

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

pub const GMGN_ROUTER_ADDR: &str = "0x1de460f363af910f51726def188f9004276bf4bc";

// ── internal constants (mirrors cheat-snapshot.js) ──
const EQUAL_AMOUNT_ROUND: f64 = 10000.0;
const EQUAL_AMOUNT_MIN_BNB: f64 = 0.001;
const SAME_BLOCK_CLUSTER_MIN: usize = 3;
const EXACT_EQUAL_BLOCK_MIN_WALLETS: usize = 2;
const EQUAL_BAND_PCT: f64 = 0.02;
const CHURN_WINDOW_SEC: f64 = 60.0;
const ACTIVITY_LOW_TPM: f64 = 15.0;
const ACTIVITY_HIGH_TPM: f64 = 70.0;
const ACTIVITY_ULTRA_TPM: f64 = 140.0;
const ACTIVITY_DUST_AVG_BNB: f64 = 0.05;
const ACTIVITY_LONG_GAP_SEC: f64 = 120.0;
const ACTIVITY_IDLE_GAP_SEC: f64 = 20.0;
const ACTIVITY_BUCKET_SEC: f64 = 30.0;
const ACTIVITY_CV_MIN_BUCKETS: f64 = 3.0;
const ACTIVITY_UNEVEN_CV: f64 = 1.0;
const PUMP_DUMP_MIN_PCT: f64 = 5.0;
const PUMP_DUMP_SIGMA_MULT: f64 = 1.5;
const NEAR_SEG_SEC: f64 = 30.0;
const NEAR_PRE_BG_SEC: f64 = 120.0;
const NEAR_PRE_WALLET_DUST_BNB: f64 = 0.02;
const ROUTER_ENTRY_MIN_BUYS: f64 = 15.0;
const NEAR_DUMP_MIN_SELLERS: usize = 4;
const NEAR_DUMP_MIN_SELL_BNB: f64 = 0.5;
const NEAR_DUMP_NEAR_SEC: f64 = 60.0;
const BURST_WAVE_SEC: f64 = 5.0;
const BURST_STALL_GAP_SEC: f64 = 30.0;
const BURST_SEG_SEARCH_SEC: f64 = 60.0;
const BURST_BUNDLE_WALLET_DUST_BNB: f64 = 0.03;
const BURST_SCAN_DUST_BNB: f64 = 0.03;
const BURST_WAVE_TAIL_GAP_SEC: f64 = 5.0;
const SPIKE_SEC: f64 = 3.0;
const SPIKE_CLUSTER_GAP_SEC: f64 = 60.0;
const POST_STALL_GAP_SEC: f64 = 300.0;
const PUMP_STABLE_R2: f64 = 0.95;
const PUMP_STABLE_MIN_POINTS: usize = 4;
const FAMOUS_FOLLOW_WINDOW_SEC: f64 = 60.0;
const FAMOUS_DOM_HIGH_PCT: f64 = 50.0;
const FAMOUS_DOM_MID_PCT: f64 = 25.0;
const SR_HOLDER_DUST_BNB: f64 = 0.015;

// ── small JS helpers ──

fn jn(x: f64) -> JsVal {
    JsVal::Number(x)
}

fn jz() -> JsVal {
    JsVal::Number(0.0)
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

/// JS `v ?? null` (nullish coalescing).
fn nullish_to_null(v: JsVal) -> JsVal {
    if is_nullish(&v) {
        JsVal::Null
    } else {
        v
    }
}

/// JS `v || 0`.
fn js_or_zero(v: &JsVal) -> JsVal {
    if v.js_truthy() {
        v.clone()
    } else {
        JsVal::Number(0.0)
    }
}

fn to_fixed_str_of(v: &JsVal, d: u32) -> String {
    to_fixed_str(to_num(v), d)
}

/// `+expr.toFixed(d)` where `expr` is a JsVal; non-number receivers throw
/// the V8-like TypeError at the JS call site (name = source expression).
fn to_fixed_val(v: &JsVal, d: u32, name: &str) -> Result<f64, JsThrowError> {
    match v {
        JsVal::Number(x) => Ok(to_fixed_num(*x, d)),
        JsVal::Null | JsVal::Undefined => Err(JsThrowError::type_error(format!(
            "Cannot read properties of {} (reading 'toFixed')",
            str_of(v)
        ))),
        _ => Err(JsThrowError::type_error(format!(
            "{}.toFixed is not a function",
            name
        ))),
    }
}

/// `+(expr).toFixed(d)` where the receiver expression is already numeric.
fn fixed_n(x: f64, d: u32) -> f64 {
    to_fixed_num(x, d)
}

fn js_max_vals(vals: &[f64]) -> f64 {
    let mut acc = f64::NEG_INFINITY;
    for &v in vals {
        if v.is_nan() {
            return f64::NAN;
        }
        if v > acc || (v == 0.0 && acc == 0.0 && v.is_sign_positive()) {
            acc = v;
        }
    }
    acc
}

fn js_min_vals(vals: &[f64]) -> f64 {
    let mut acc = f64::INFINITY;
    for &v in vals {
        if v.is_nan() {
            return f64::NAN;
        }
        if v < acc || (v == 0.0 && acc == 0.0 && v.is_sign_negative()) {
            acc = v;
        }
    }
    acc
}

fn js_max2(a: f64, b: f64) -> f64 {
    js_max_vals(&[a, b])
}

fn js_min2(a: f64, b: f64) -> f64 {
    js_min_vals(&[a, b])
}

fn js_abs(x: f64) -> f64 {
    x.abs()
}

fn js_log(x: f64) -> f64 {
    jsnum::log(x)
}

fn js_exp(x: f64) -> f64 {
    jsnum::exp(x)
}

fn js_sqrt(x: f64) -> f64 {
    jsnum::sqrt(x)
}

fn js_pow(x: f64, y: f64) -> f64 {
    jsnum::pow(x, y)
}

fn js_ceil(x: f64) -> f64 {
    jsnum::ceil(x)
}

fn js_floor(x: f64) -> f64 {
    jsnum::floor(x)
}

fn js_round(x: f64) -> f64 {
    ja_round(x)
}

// `round` imported from jsutil is jsnum round; kept under a distinct name so
// local helpers are obvious in the port.
fn ja_round(x: f64) -> f64 {
    round(x)
}

fn cmp_diff(a: f64, b: f64) -> std::cmp::Ordering {
    // JS comparator returning `a - b` where NaN is treated as +0 (keep order).
    let d = a - b;
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

fn cmp_diff_desc(a: f64, b: f64) -> std::cmp::Ordering {
    let d = b - a;
    if d.is_nan() || d == 0.0 {
        std::cmp::Ordering::Equal
    } else if d < 0.0 {
        std::cmp::Ordering::Less
    } else {
        std::cmp::Ordering::Greater
    }
}

/// JS Map key (SameValueZero; number vs string preserved).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
enum MKey {
    Num(u64),
    Str(String),
    Bool(bool),
    Null,
    Undef,
}

fn num_key_bits(x: f64) -> u64 {
    if x.is_nan() {
        0x7ff8_0000_0000_0000u64
    } else if x == 0.0 {
        0u64
    } else {
        x.to_bits()
    }
}

fn mkey(v: &JsVal) -> MKey {
    match v {
        JsVal::Number(n) => MKey::Num(num_key_bits(*n)),
        JsVal::String(s) => MKey::Str(s.clone()),
        JsVal::Bool(b) => MKey::Bool(*b),
        JsVal::Null => MKey::Null,
        JsVal::Undefined => MKey::Undef,
        _ => MKey::Str(str_of(v)),
    }
}

fn val_eq_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

fn is_router_set_has(s: &str) -> bool {
    AGGREGATOR_ROUTER_ADDRS.contains(&s)
}

// ── public router / roster helpers ──

pub fn is_router_wallet(wallet: &JsVal) -> bool {
    if matches!(wallet, JsVal::Null) {
        return false;
    }
    let s = js_lowercase(&str_of(wallet));
    is_router_set_has(&s)
}

pub fn is_router_trader(row: &JsVal) -> bool {
    let t = prop(row, "trader_address");
    if !t.js_truthy() {
        return false;
    }
    let s = js_lowercase(&str_of(&t));
    is_router_set_has(&s)
}

pub fn wallet_of(row: &JsVal) -> JsVal {
    let s = prop(row, "sender_address");
    if s.js_truthy() {
        return s;
    }
    let t = prop(row, "trader_address");
    if t.js_truthy() {
        return t;
    }
    JsVal::Null
}

const DEFAULT_ROSTER_JSON: &str =
    include_str!("../../../../config/rosters/famous-copy-wallets.json");

pub fn load_default_famous_roster() -> Option<Vec<String>> {
    let parsed: serde_json::Value = serde_json::from_str(DEFAULT_ROSTER_JSON).ok()?;
    let arr = parsed.get("wallets")?.as_array()?;
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = match item {
            serde_json::Value::String(s) => s.clone(),
            other => other.to_string(),
        };
        out.push(js_lowercase(&s));
    }
    Some(out)
}

fn list_from_wallet_container(v: &JsVal) -> Option<Vec<String>> {
    let items: &[JsVal] = match v {
        JsVal::Array(a) => a.as_ref(),
        JsVal::Object(entries) => {
            let get_arr = |k: &str| -> Option<Vec<JsVal>> {
                for (ek, ev) in entries.iter() {
                    if ek == k {
                        if let JsVal::Array(a) = ev {
                            return Some(a.as_ref().clone());
                        }
                    }
                }
                None
            };
            if let Some(a) = get_arr("$jsSet") {
                return Some(a.into_iter().map(|x| js_lowercase(&str_of(&x))).collect());
            }
            if let Some(a) = get_arr("injected") {
                return Some(a.into_iter().map(|x| js_lowercase(&str_of(&x))).collect());
            }
            return None;
        }
        _ => return None,
    };
    Some(items.iter().map(|x| js_lowercase(&str_of(x))).collect())
}

pub fn resolve_famous_roster(famous_roster_opt: &JsVal) -> Option<Vec<String>> {
    match famous_roster_opt {
        JsVal::Undefined => load_default_famous_roster(),
        JsVal::Null => None,
        JsVal::String(s) if s == "default" => load_default_famous_roster(),
        other => list_from_wallet_container(other),
    }
}

pub fn resolve_wallet_set(opt: &JsVal) -> Option<Vec<String>> {
    match opt {
        JsVal::Undefined | JsVal::Null => None,
        other => list_from_wallet_container(other),
    }
}

// ── internal row/tick/wallet model ──

#[derive(Clone, Debug)]
struct Tick {
    i: usize,
    dt: Option<f64>, // Some(NaN) is valid (dt=NaN quirk)
    is_buy: bool,
    bnb: JsVal,
    tok: JsVal,
    price_bnb: JsVal,
    wallet: JsVal,
    tr: JsVal,
    se: JsVal,
    block: JsVal,
    tx_hash: JsVal,
    via_router: bool,
    outlier: bool,
    quote: JsVal,
    sender_missing: bool,
}

impl Tick {
    fn bnb_or_zero(&self) -> JsVal {
        js_or_zero(&self.bnb)
    }
    fn tok_or_zero(&self) -> JsVal {
        js_or_zero(&self.tok)
    }
    fn wallet_key(&self) -> MKey {
        mkey(&self.wallet)
    }
    fn side_str(&self) -> &'static str {
        if self.is_buy {
            "BUY"
        } else {
            "SELL"
        }
    }
    fn to_jsval(&self) -> JsVal {
        JsVal::object_from(vec![
            ("i".to_string(), jn(self.i as f64)),
            (
                "dt".to_string(),
                match self.dt {
                    Some(v) => jn(v),
                    None => JsVal::Null,
                },
            ),
            ("side".to_string(), JsVal::str(self.side_str())),
            ("bnb".to_string(), self.bnb.clone()),
            ("tok".to_string(), self.tok.clone()),
            ("priceBnb".to_string(), self.price_bnb.clone()),
            ("wallet".to_string(), self.wallet.clone()),
            ("tr".to_string(), self.tr.clone()),
            ("se".to_string(), self.se.clone()),
            ("block".to_string(), self.block.clone()),
            ("txHash".to_string(), self.tx_hash.clone()),
            ("viaRouter".to_string(), JsVal::Bool(self.via_router)),
            ("outlier".to_string(), JsVal::Bool(self.outlier)),
            ("quote".to_string(), self.quote.clone()),
            ("senderMissing".to_string(), JsVal::Bool(self.sender_missing)),
        ])
    }
}

#[derive(Clone, Debug)]
struct Wallet {
    w: JsVal,
    buy_bnb: JsVal,
    buy_n: f64,
    sell_bnb: JsVal,
    sell_n: f64,
    buy_tok: JsVal,
    sell_tok: JsVal,
    max_buy_bnb: JsVal,
    first_buy_dt: Option<f64>,
    first_sell_dt: Option<f64>,
    last_act_dt: Option<f64>,
    is_creator: bool,
}

impl Wallet {
    fn to_jsval(&self) -> JsVal {
        JsVal::object_from(vec![
            ("w".to_string(), self.w.clone()),
            ("buyBnb".to_string(), self.buy_bnb.clone()),
            ("buyN".to_string(), jn(self.buy_n)),
            ("sellBnb".to_string(), self.sell_bnb.clone()),
            ("sellN".to_string(), jn(self.sell_n)),
            ("buyTok".to_string(), self.buy_tok.clone()),
            ("sellTok".to_string(), self.sell_tok.clone()),
            ("maxBuyBnb".to_string(), self.max_buy_bnb.clone()),
            (
                "firstBuyDt".to_string(),
                match self.first_buy_dt {
                    Some(v) => jn(v),
                    None => JsVal::Null,
                },
            ),
            (
                "firstSellDt".to_string(),
                match self.first_sell_dt {
                    Some(v) => jn(v),
                    None => JsVal::Null,
                },
            ),
            (
                "lastActDt".to_string(),
                match self.last_act_dt {
                    Some(v) => jn(v),
                    None => JsVal::Null,
                },
            ),
            ("isCreator".to_string(), JsVal::Bool(self.is_creator)),
        ])
    }
}

fn parse_tick_from_row(r: &JsVal, i: usize, base_ms: &JsVal) -> Tick {
    let ms = date_parse_value(&prop(r, "block_time"));
    let dt = if ms.is_finite() && !matches!(base_ms, JsVal::Null) {
        Some(js_round((ms - to_num(base_ms)) / 1000.0))
    } else {
        None
    };
    let is_buy = matches!(prop(r, "trade_type"), JsVal::String(ref s) if s == "buy");
    let bnb = prop(r, "bnb_amount");
    let tok = nullish_to_null(prop(r, "token_amount"));
    let price_bnb = nullish_to_null(prop(r, "price_bnb"));
    let wallet = wallet_of(r);
    let trader = prop(r, "trader_address");
    let sender = prop(r, "sender_address");
    let tr = if trader.js_truthy() {
        JsVal::String(js_lowercase(&str_of(&trader)))
    } else {
        JsVal::Null
    };
    let se = if sender.js_truthy() {
        JsVal::String(js_lowercase(&str_of(&sender)))
    } else {
        JsVal::Null
    };
    let block = nullish_to_null(prop(r, "block_number"));
    let tx_hash = nullish_to_null(prop(r, "tx_hash"));
    let via_router = is_router_trader(r);
    let outlier = matches!(prop(r, "price_outlier"), JsVal::Bool(true));
    let quote = nullish_to_null(prop(r, "quote_token"));
    let sender_missing = !sender.js_truthy();
    Tick {
        i,
        dt,
        is_buy,
        bnb,
        tok,
        price_bnb,
        wallet,
        tr,
        se,
        block,
        tx_hash,
        via_router,
        outlier,
        quote,
        sender_missing,
    }
}

fn parse_tick_from_jsval(t: &JsVal, fallback_i: usize) -> Tick {
    let dt = match prop(t, "dt") {
        JsVal::Number(n) => Some(n),
        JsVal::Null | JsVal::Undefined => None,
        other => Some(to_num(&other)),
    };
    let i = match prop(t, "i") {
        JsVal::Number(n) if n.is_finite() => n as usize,
        _ => fallback_i,
    };
    let is_buy = match prop(t, "side") {
        JsVal::String(ref s) => s == "BUY",
        _ => false,
    };
    Tick {
        i,
        dt,
        is_buy,
        bnb: prop(t, "bnb"),
        tok: prop(t, "tok"),
        price_bnb: prop(t, "priceBnb"),
        wallet: prop(t, "wallet"),
        tr: prop(t, "tr"),
        se: prop(t, "se"),
        block: nullish_to_null(prop(t, "block")),
        tx_hash: nullish_to_null(prop(t, "txHash")),
        via_router: truthy(&prop(t, "viaRouter")),
        outlier: matches!(prop(t, "outlier"), JsVal::Bool(true)),
        quote: nullish_to_null(prop(t, "quote")),
        sender_missing: truthy(&prop(t, "senderMissing")),
    }
}

fn parse_wallet_from_jsval(w: &JsVal) -> Wallet {
    let dt_opt = |k: &str| -> Option<f64> {
        match prop(w, k) {
            JsVal::Number(n) => Some(n),
            JsVal::Null | JsVal::Undefined => None,
            other => Some(to_num(&other)),
        }
    };
    Wallet {
        w: prop(w, "w"),
        buy_bnb: prop(w, "buyBnb"),
        buy_n: to_num(&prop(w, "buyN")),
        sell_bnb: prop(w, "sellBnb"),
        sell_n: to_num(&prop(w, "sellN")),
        buy_tok: prop(w, "buyTok"),
        sell_tok: prop(w, "sellTok"),
        max_buy_bnb: prop(w, "maxBuyBnb"),
        first_buy_dt: dt_opt("firstBuyDt"),
        first_sell_dt: dt_opt("firstSellDt"),
        last_act_dt: dt_opt("lastActDt"),
        is_creator: truthy(&prop(w, "isCreator")),
    }
}

fn aggregate_wallets_internal(ticks: &[Tick], token_meta: &JsVal) -> Vec<Wallet> {
    let mut order: Vec<Wallet> = Vec::new();
    let mut index: IndexMap<MKey, usize> = IndexMap::new();
    for t in ticks.iter() {
        if !t.wallet.js_truthy() {
            continue;
        }
        if is_router_wallet(&t.wallet) {
            continue;
        }
        let key = t.wallet_key();
        let pos = match index.get(&key) {
            Some(&p) => p,
            None => {
                let p = order.len();
                order.push(Wallet {
                    w: t.wallet.clone(),
                    buy_bnb: jz(),
                    buy_n: 0.0,
                    sell_bnb: jz(),
                    sell_n: 0.0,
                    buy_tok: jz(),
                    sell_tok: jz(),
                    max_buy_bnb: jz(),
                    first_buy_dt: None,
                    first_sell_dt: None,
                    last_act_dt: None,
                    is_creator: false,
                });
                index.insert(key, p);
                p
            }
        };
        let e = &mut order[pos];
        let bnb = t.bnb_or_zero();
        let tok = t.tok_or_zero();
        if t.is_buy {
            e.buy_bnb = js_add(&e.buy_bnb, &bnb);
            e.buy_n += 1.0;
            e.buy_tok = js_add(&e.buy_tok, &tok);
            if js_gt(&bnb, &e.max_buy_bnb) {
                e.max_buy_bnb = bnb.clone();
            }
            if e.first_buy_dt.is_none() {
                e.first_buy_dt = t.dt;
            }
        } else {
            e.sell_bnb = js_add(&e.sell_bnb, &bnb);
            e.sell_n += 1.0;
            e.sell_tok = js_add(&e.sell_tok, &tok);
            if e.first_sell_dt.is_none() {
                e.first_sell_dt = t.dt;
            }
        }
        if let Some(d) = t.dt {
            match e.last_act_dt {
                None => e.last_act_dt = Some(d),
                Some(prev) => {
                    if d > prev {
                        e.last_act_dt = Some(d);
                    }
                }
            }
        }
    }
    let creator: Option<String> = {
        let tm_truthy = token_meta.js_truthy();
        let ca = if tm_truthy {
            prop(token_meta, "creatorAddress")
        } else {
            JsVal::Undefined
        };
        if ca.js_truthy() {
            Some(js_lowercase(&str_of(&ca)))
        } else {
            None
        }
    };
    for e in order.iter_mut() {
        e.is_creator = match &creator {
            Some(c) => js_lowercase(&str_of(&e.w)) == *c,
            None => false,
        };
    }
    order.sort_by(|a, b| cmp_diff_desc(to_num(&a.buy_bnb), to_num(&b.buy_bnb)));
    order
}

pub fn aggregate_wallets(ticks: &JsVal, token_meta: &JsVal) -> JsVal {
    let items: Vec<Tick> = match ticks {
        JsVal::Array(a) => a
            .iter()
            .enumerate()
            .map(|(i, t)| parse_tick_from_jsval(t, i))
            .collect(),
        _ => Vec::new(),
    };
    let ws = aggregate_wallets_internal(&items, token_meta);
    JsVal::array(ws.iter().map(|w| w.to_jsval()).collect())
}

fn spread_to_object(src: &JsVal) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    crate::jsutil::spread_js_obj(&mut entries, src);
    JsVal::Object(std::sync::Arc::new(entries))
}

struct SnapshotData {
    token_meta: JsVal,
    anchor_tick_count: JsVal,
    capped: bool,
    dt_base: &'static str,
    ticks: Vec<Tick>,
    wallets: Vec<Wallet>,
}

fn build_snapshot_data(
    rows: &JsVal,
    token_meta: &JsVal,
    options: &JsVal,
) -> (SnapshotData, Option<Vec<String>>) {
    let raw_items: Vec<JsVal> = match rows {
        JsVal::Array(a) => a.as_ref().clone(),
        other if other.js_truthy() => match other {
            JsVal::String(s) => s.chars().map(|c| JsVal::str(c.to_string())).collect(),
            _ => Vec::new(),
        },
        _ => Vec::new(),
    };
    let mut sorted = raw_items;
    sorted.sort_by(|a, b| {
        let ba = {
            let v = prop(a, "block_number");
            if is_nullish(&v) { jz() } else { v }
        };
        let bb = {
            let v = prop(b, "block_number");
            if is_nullish(&v) { jz() } else { v }
        };
        if !strict_eq(&ba, &bb) {
            return cmp_diff(to_num(&ba), to_num(&bb));
        }
        let la = {
            let v = prop(a, "log_index");
            if is_nullish(&v) { jz() } else { v }
        };
        let lb = {
            let v = prop(b, "log_index");
            if is_nullish(&v) { jz() } else { v }
        };
        cmp_diff(to_num(&la), to_num(&lb))
    });

    let created_ms_raw: Option<f64> = {
        let tm_truthy = token_meta.js_truthy();
        let created = if tm_truthy {
            prop(token_meta, "createdAt")
        } else {
            JsVal::Undefined
        };
        if created.js_truthy() {
            Some(date_parse_value(&created))
        } else {
            None
        }
    };
    let created_ok = matches!(created_ms_raw, Some(v) if v.is_finite());
    let base_ms: JsVal = if created_ok {
        jn(created_ms_raw.unwrap_or(f64::NAN))
    } else if !sorted.is_empty() {
        jn(date_parse_value(&prop(&sorted[0], "block_time")))
    } else {
        JsVal::Null
    };
    let dt_base: &'static str = if created_ok { "created" } else { "first_tick" };

    let mut ticks: Vec<Tick> = Vec::with_capacity(sorted.len());
    for (i, r) in sorted.iter().enumerate() {
        let t = parse_tick_from_row(r, i, &base_ms.clone());
        ticks.push(t);
    }
    let token_meta_copy = spread_to_object(token_meta);
    let anchor_tick_count: JsVal = {
        let opt_val = prop(options, "anchorTickCount");
        match opt_val {
            JsVal::Number(n) if n.is_finite() => JsVal::Number(n),
            _ => JsVal::Number(ticks.len() as f64),
        }
    };
    let capped = matches!(prop(options, "capped"), JsVal::Bool(true));
    let wallets = aggregate_wallets_internal(&ticks, &token_meta_copy);
    let roster = resolve_famous_roster(&prop(options, "famousRoster"));
    let snap = SnapshotData {
        token_meta: token_meta_copy,
        anchor_tick_count,
        capped,
        dt_base,
        ticks,
        wallets,
    };
    (snap, roster)
}

pub fn try_build_snapshot_from_rows(
    rows: &JsVal,
    token_meta: &JsVal,
    options: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let (snap, roster) = build_snapshot_data(rows, token_meta, options);
    let derived = compute_derived_internal(&snap, roster.as_deref())?;
    let wallets_js = JsVal::array(snap.wallets.iter().map(|w| w.to_jsval()).collect());
    let ticks_js = JsVal::array(snap.ticks.iter().map(|t| t.to_jsval()).collect());
    Ok(JsVal::object_from(vec![
        ("tokenMeta".to_string(), snap.token_meta),
        (
            "anchor".to_string(),
            JsVal::object_from(vec![("tickCount".to_string(), snap.anchor_tick_count)]),
        ),
        ("capped".to_string(), JsVal::Bool(snap.capped)),
        ("dtBase".to_string(), JsVal::str(snap.dt_base)),
        ("ticks".to_string(), ticks_js),
        ("wallets".to_string(), wallets_js),
        ("derived".to_string(), derived),
    ]))
}

pub fn build_snapshot_from_rows(
    rows: &JsVal,
    token_meta: &JsVal,
    options: &JsVal,
) -> Result<JsVal, String> {
    match try_build_snapshot_from_rows(rows, token_meta, options) {
        Ok(v) => Ok(v),
        Err(e) => {
            if e.name == "TypeError" {
                Err(format!("TypeError: {}", e.message))
            } else {
                Err(e.message)
            }
        }
    }
}

fn snapshot_from_jsval(snapshot: &JsVal) -> SnapshotData {
    let token_meta = prop(snapshot, "tokenMeta");
    let ticks: Vec<Tick> = match prop(snapshot, "ticks") {
        JsVal::Array(a) => a
            .iter()
            .enumerate()
            .map(|(i, t)| parse_tick_from_jsval(t, i))
            .collect(),
        _ => Vec::new(),
    };
    let raw_wallets = prop(snapshot, "wallets");
    let mut wallets: Vec<Wallet> = Vec::new();
    let use_existing = match &raw_wallets {
        JsVal::Array(a) => !a.is_empty(),
        _ => false,
    };
    if use_existing {
        if let JsVal::Array(a) = raw_wallets {
            wallets = a.iter().map(parse_wallet_from_jsval).collect();
        }
    } else {
        wallets = aggregate_wallets_internal(&ticks, &token_meta);
    }
    SnapshotData {
        token_meta,
        anchor_tick_count: JsVal::Null,
        capped: matches!(prop(snapshot, "capped"), JsVal::Bool(true)),
        dt_base: "first_tick",
        ticks,
        wallets,
    }
}

pub fn compute_derived_checked(
    snapshot: &JsVal,
    famous_roster_opt: &JsVal,
) -> Result<JsVal, JsThrowError> {
    let snap = snapshot_from_jsval(snapshot);
    let roster = resolve_famous_roster(famous_roster_opt);
    compute_derived_internal(&snap, roster.as_deref())
}

pub fn compute_derived(snapshot: &JsVal, famous_roster_opt: &JsVal) -> JsVal {
    match compute_derived_checked(snapshot, famous_roster_opt) {
        Ok(v) => v,
        Err(_) => JsVal::Null,
    }
}

fn lower_of(v: &JsVal) -> String {
    js_lowercase(&str_of(v))
}

fn compute_derived_internal(
    snap: &SnapshotData,
    roster: Option<&[String]>,
) -> Result<JsVal, JsThrowError> {
    let ticks: &[Tick] = &snap.ticks;
    let wallets: Vec<Wallet> = if !snap.wallets.is_empty() {
        snap.wallets.clone()
    } else {
        aggregate_wallets_internal(ticks, &snap.token_meta)
    };
    let roster_has = |v: &JsVal| -> bool {
        match roster {
            Some(list) if !list.is_empty() => {
                let lw = lower_of(v);
                list.iter().any(|x| x == &lw)
            }
            _ => false,
        }
    };

    // ── 全量行计量 ──
    let mut total_buy_bnb = jz();
    let mut total_sell_bnb = jz();
    let mut buy_n = 0.0f64;
    let mut sell_n = 0.0f64;
    let mut router_buy_bnb = jz();
    let mut router_buy_n = 0.0f64;
    let mut unresolved_sender_tick_count = 0.0f64;
    for t in ticks.iter() {
        let bnb = t.bnb_or_zero();
        if t.is_buy {
            total_buy_bnb = js_add(&total_buy_bnb, &bnb);
            buy_n += 1.0;
        } else {
            total_sell_bnb = js_add(&total_sell_bnb, &bnb);
            sell_n += 1.0;
        }
        if t.via_router && t.is_buy {
            router_buy_bnb = js_add(&router_buy_bnb, &bnb);
            router_buy_n += 1.0;
        }
        if t.sender_missing {
            unresolved_sender_tick_count += 1.0;
        }
    }

    let tb = &total_buy_bnb;
    let ts = &total_sell_bnb;

    // ── 集中度 ──
    let n_wallets = wallets.len();
    let top1_buy_pct: Option<f64> = if to_num(tb) > 0.0 && n_wallets > 0 {
        Some((to_num(&wallets[0].buy_bnb) / to_num(tb)) * 100.0)
    } else {
        None
    };
    let top2_buy_pct: Option<f64> = if to_num(tb) > 0.0 && n_wallets > 1 {
        let pair = js_add(&wallets[0].buy_bnb, &wallets[1].buy_bnb);
        Some((to_num(&pair) / to_num(tb)) * 100.0)
    } else {
        None
    };
    let router_pct: Option<f64> = if to_num(tb) > 0.0 {
        Some((to_num(&router_buy_bnb) / to_num(tb)) * 100.0)
    } else {
        None
    };
    let router_entry_buy_pct: Option<f64> = if buy_n >= ROUTER_ENTRY_MIN_BUYS {
        Some(fixed_n((router_buy_n / buy_n) * 100.0, 1))
    } else {
        None
    };

    // ── 快进快出 ──
    let mut churn60s_wallet_count = 0.0f64;
    for e in wallets.iter() {
        if let (Some(fb), Some(fs)) = (e.first_buy_dt, e.first_sell_dt) {
            if fs - fb < CHURN_WINDOW_SEC {
                churn60s_wallet_count += 1.0;
            }
        }
    }

    // ── 零买入纯卖方锚 ──
    let mut no_buy_sell_bnb = jz();
    let mut no_buy_sell_wallets = 0.0f64;
    for e in wallets.iter() {
        let buy = js_or_zero(&e.buy_bnb);
        if to_num(&buy) > 0.0 {
            continue;
        }
        let sell = js_or_zero(&e.sell_bnb);
        if to_num(&sell) > 0.0 {
            no_buy_sell_bnb = js_add(&no_buy_sell_bnb, &sell);
            no_buy_sell_wallets += 1.0;
        }
    }
    let no_buy_sell_pct: Option<f64> = if to_num(ts) > 0.0 {
        Some(fixed_n((to_num(&no_buy_sell_bnb) / to_num(ts)) * 100.0, 1))
    } else {
        None
    };
    let total_volume_bnb = js_add(tb, ts);
    let no_buy_sell_volume_pct: Option<f64> = if to_num(&total_volume_bnb) > 0.0 {
        Some(fixed_n(
            (to_num(&no_buy_sell_bnb) / to_num(&total_volume_bnb)) * 100.0,
            1,
        ))
    } else {
        None
    };

    // ── insider 锚 ──
    let mut insider_sell_bnb = jz();
    let mut insider_sell_wallets = 0.0f64;
    let mut no_buy_sell_bnb_ex_creator = jz();
    let mut no_buy_sell_wallets_ex_creator = 0.0f64;
    for e in wallets.iter() {
        if e.is_creator {
            continue;
        }
        let buy = js_or_zero(&e.buy_bnb);
        let sell = js_or_zero(&e.sell_bnb);
        if to_num(&sell) > 0.0 && js_lt(&buy, &jn(to_num(&sell) * 0.1)) {
            insider_sell_bnb = js_add(&insider_sell_bnb, &sell);
            insider_sell_wallets += 1.0;
        }
        if strict_eq(&buy, &jz()) && to_num(&sell) > 0.0 {
            no_buy_sell_bnb_ex_creator = js_add(&no_buy_sell_bnb_ex_creator, &sell);
            no_buy_sell_wallets_ex_creator += 1.0;
        }
    }
    let insider_sell_pct: Option<f64> = if to_num(ts) > 0.0 {
        Some(fixed_n((to_num(&insider_sell_bnb) / to_num(ts)) * 100.0, 1))
    } else {
        None
    };
    let insider_sell_buy_pct: Option<f64> = if to_num(tb) > 0.0 {
        Some(fixed_n((to_num(&insider_sell_bnb) / to_num(tb)) * 100.0, 1))
    } else {
        None
    };
    let no_buy_sell_volume_pct_ex_creator: Option<f64> = if to_num(&total_volume_bnb) > 0.0 {
        Some(fixed_n(
            (to_num(&no_buy_sell_bnb_ex_creator) / to_num(&total_volume_bnb)) * 100.0,
            1,
        ))
    } else {
        None
    };

    let mut buyer_wallet_count = 0.0f64;
    for e in wallets.iter() {
        if e.buy_n > 0.0 {
            buyer_wallet_count += 1.0;
        }
    }
    let anchor_buy_sell_ratio: Option<f64> = if to_num(ts) > 0.0 {
        Some(fixed_n(to_num(tb) / to_num(ts), 2))
    } else {
        None
    };

    // ── 同块买入簇 ──
    let mut block_buys: IndexMap<MKey, Vec<usize>> = IndexMap::new();
    for (idx, t) in ticks.iter().enumerate() {
        if !t.is_buy || matches!(t.block, JsVal::Null) {
            continue;
        }
        block_buys.entry(mkey(&t.block)).or_default().push(idx);
    }
    let mut sb_pairs: Vec<(JsVal, Vec<usize>)> = block_buys
        .iter()
        .filter(|(_, a)| a.len() >= SAME_BLOCK_CLUSTER_MIN)
        .map(|(_, a)| (ticks[a[0]].block.clone(), a.clone()))
        .collect();
    sb_pairs.sort_by(|a, b| cmp_diff_desc(a.1.len() as f64, b.1.len() as f64));
    sb_pairs.truncate(10);
    let same_block_clusters: Vec<JsVal> = sb_pairs
        .iter()
        .map(|(block, a)| {
            let mut ws: IndexSet<MKey> = IndexSet::new();
            let mut sum = jz();
            for &i in a.iter() {
                ws.insert(ticks[i].wallet_key());
                sum = js_add(&sum, &ticks[i].bnb_or_zero());
            }
            JsVal::object_from(vec![
                ("block".to_string(), block.clone()),
                ("n".to_string(), jn(a.len() as f64)),
                ("wallets".to_string(), jn(ws.len() as f64)),
                ("sumBnb".to_string(), sum),
                (
                    "firstDt".to_string(),
                    match ticks[a[0]].dt {
                        Some(v) => jn(v),
                        None => JsVal::Null,
                    },
                ),
            ])
        })
        .collect();

    // ── 等额买入簇 ──
    let mut even_buckets: IndexMap<MKey, (f64, Vec<usize>)> = IndexMap::new();
    for (idx, t) in ticks.iter().enumerate() {
        if !t.is_buy {
            continue;
        }
        let bnb = t.bnb_or_zero();
        if to_num(&bnb) < EQUAL_AMOUNT_MIN_BNB {
            continue;
        }
        let k = js_round(to_num(&bnb) * EQUAL_AMOUNT_ROUND);
        let key = mkey(&jn(k));
        even_buckets.entry(key).or_insert((k, Vec::new())).1.push(idx);
    }
    let mut eq_list: Vec<(f64, Vec<usize>)> = even_buckets
        .values()
        .filter(|(_, a)| a.len() >= SAME_BLOCK_CLUSTER_MIN)
        .map(|(k, a)| (*k, a.clone()))
        .collect();
    eq_list.sort_by(|a, b| cmp_diff_desc(a.1.len() as f64, b.1.len() as f64));
    eq_list.truncate(10);
    let equal_clusters: Vec<JsVal> = eq_list
        .iter()
        .map(|(k, a)| {
            let mut ws: IndexSet<MKey> = IndexSet::new();
            for &i in a.iter() {
                ws.insert(ticks[i].wallet_key());
            }
            JsVal::object_from(vec![
                ("amt".to_string(), jn(*k / EQUAL_AMOUNT_ROUND)),
                ("n".to_string(), jn(a.len() as f64)),
                ("wallets".to_string(), jn(ws.len() as f64)),
                (
                    "firstDt".to_string(),
                    match ticks[a[0]].dt {
                        Some(v) => jn(v),
                        None => JsVal::Null,
                    },
                ),
            ])
        })
        .collect();

    // ── 精确等额同块簇 ──
    struct ExactCluster {
        block: JsVal,
        amt: f64,
        wallets: usize,
        n: usize,
        sum_bnb: JsVal,
        first_dt: Option<f64>,
    }
    let mut exact_clusters: Vec<ExactCluster> = Vec::new();
    for (_, arr) in block_buys.iter() {
        let mut buckets: IndexMap<String, Vec<usize>> = IndexMap::new();
        for &idx in arr.iter() {
            let t = &ticks[idx];
            if matches!(t.wallet, JsVal::Null | JsVal::Undefined) {
                continue;
            }
            let bnb = t.bnb_or_zero();
            if to_num(&bnb) < EQUAL_AMOUNT_MIN_BNB {
                continue;
            }
            let k = to_fixed_str_of(&bnb, 4);
            buckets.entry(k).or_default().push(idx);
        }
        for (k, a) in buckets.iter() {
            let mut ws: IndexSet<MKey> = IndexSet::new();
            for &i in a.iter() {
                ws.insert(ticks[i].wallet_key());
            }
            let wcount = ws.len();
            if wcount < EXACT_EQUAL_BLOCK_MIN_WALLETS {
                continue;
            }
            let mut sum = jz();
            for &i in a.iter() {
                sum = js_add(&sum, &ticks[i].bnb_or_zero());
            }
            exact_clusters.push(ExactCluster {
                block: ticks[a[0]].block.clone(),
                amt: to_num(&JsVal::String(k.clone())),
                wallets: wcount,
                n: a.len(),
                sum_bnb: sum,
                first_dt: ticks[a[0]].dt,
            });
        }
    }
    let mut exact_equal_block_buy_pct: Option<f64> = None;
    let mut exact_equal_block_cluster_count = 0.0f64;
    let mut exact_equal_block_max_wallets = 0.0f64;
    let mut exact_equal_block_clusters: Vec<JsVal> = Vec::new();
    if !exact_clusters.is_empty() {
        exact_clusters.sort_by(|a, b| cmp_diff_desc(to_num(&a.sum_bnb), to_num(&b.sum_bnb)));
        exact_equal_block_cluster_count = exact_clusters.len() as f64;
        let mut m = 0.0f64;
        for c in exact_clusters.iter() {
            m = js_max2(m, c.wallets as f64);
        }
        exact_equal_block_max_wallets = m;
        if to_num(tb) > 0.0 {
            let mut sum = jz();
            for c in exact_clusters.iter() {
                sum = js_add(&sum, &c.sum_bnb);
            }
            exact_equal_block_buy_pct =
                Some(fixed_n((to_num(&sum) / to_num(tb)) * 100.0, 1));
        }
        for c in exact_clusters.iter().take(5) {
            exact_equal_block_clusters.push(JsVal::object_from(vec![
                ("block".to_string(), c.block.clone()),
                ("amt".to_string(), jn(c.amt)),
                ("wallets".to_string(), jn(c.wallets as f64)),
                ("n".to_string(), jn(c.n as f64)),
                ("sumBnb".to_string(), c.sum_bnb.clone()),
                (
                    "firstDt".to_string(),
                    match c.first_dt {
                        Some(v) => jn(v),
                        None => JsVal::Null,
                    },
                ),
            ]));
        }
    }

    // ── 同块脉冲节拍 ──
    let mut pulse_all: Vec<(JsVal, Option<f64>, usize, usize, JsVal)> = Vec::new();
    for (_, arr) in block_buys.iter() {
        if arr.len() < SAME_BLOCK_CLUSTER_MIN {
            continue;
        }
        let mut ws: IndexSet<MKey> = IndexSet::new();
        let mut sum = jz();
        for &i in arr.iter() {
            ws.insert(ticks[i].wallet_key());
            sum = js_add(&sum, &ticks[i].bnb_or_zero());
        }
        pulse_all.push((
            ticks[arr[0]].block.clone(),
            ticks[arr[0]].dt,
            arr.len(),
            ws.len(),
            sum,
        ));
    }
    pulse_all.sort_by(|a, b| cmp_diff(to_num(&a.0), to_num(&b.0)));
    let mut pulse_block_count: Option<f64> = None;
    let mut pulse_block_buy_pct: Option<f64> = None;
    let mut pulse_max_gap_blocks: Option<f64> = None;
    let mut pulse_gap_blocks: Vec<JsVal> = Vec::new();
    let mut pulse_block_clusters: Vec<JsVal> = Vec::new();
    if !pulse_all.is_empty() {
        pulse_block_count = Some(pulse_all.len() as f64);
        if to_num(tb) > 0.0 {
            let mut sum = jz();
            for c in pulse_all.iter() {
                sum = js_add(&sum, &c.4);
            }
            pulse_block_buy_pct = Some(fixed_n((to_num(&sum) / to_num(tb)) * 100.0, 1));
        }
        for i in 1..pulse_all.len() {
            let gap = to_num(&pulse_all[i].0) - to_num(&pulse_all[i - 1].0) - 1.0;
            pulse_gap_blocks.push(jn(gap));
        }
        if !pulse_gap_blocks.is_empty() {
            let vals: Vec<f64> = pulse_gap_blocks.iter().map(to_num).collect();
            pulse_max_gap_blocks = Some(js_max_vals(&vals));
        }
        for c in pulse_all.iter().take(5) {
            pulse_block_clusters.push(JsVal::object_from(vec![
                ("block".to_string(), c.0.clone()),
                (
                    "dt".to_string(),
                    match c.1 {
                        Some(v) => jn(v),
                        None => JsVal::Null,
                    },
                ),
                ("n".to_string(), jn(c.2 as f64)),
                ("wallets".to_string(), jn(c.3 as f64)),
                ("sumBnb".to_string(), c.4.clone()),
            ]));
        }
    }

    // ── 持仓占比锚 ──
    let mut pos_net: IndexMap<MKey, f64> = IndexMap::new();
    for e in wallets.iter() {
        let net = to_num(&js_or_zero(&e.buy_bnb)) - to_num(&js_or_zero(&e.sell_bnb));
        if net > 0.0 {
            pos_net.insert(mkey(&e.w), net);
        }
    }
    let mut pos_total = 0.0f64;
    for v in pos_net.values() {
        pos_total += *v;
    }
    let hold_pct_of = |member_set: &IndexSet<MKey>| -> Option<f64> {
        if member_set.is_empty() || pos_total <= 0.0 {
            return None;
        }
        let mut m = 0.0f64;
        for w in member_set.iter() {
            m += pos_net.get(w).copied().unwrap_or(0.0);
        }
        Some((m / pos_total) * 100.0)
    };
    let mut sb_members: IndexSet<MKey> = IndexSet::new();
    for (_, arr) in block_buys.iter() {
        if arr.len() >= SAME_BLOCK_CLUSTER_MIN {
            for &i in arr.iter() {
                if ticks[i].wallet.js_truthy() {
                    sb_members.insert(ticks[i].wallet_key());
                }
            }
        }
    }
    let same_block_hold_pct = hold_pct_of(&sb_members);
    let band_base = js_log(1.0 + EQUAL_BAND_PCT);
    let mut bands: IndexMap<MKey, IndexSet<MKey>> = IndexMap::new();
    for t in ticks.iter() {
        if !t.is_buy || !t.wallet.js_truthy() {
            continue;
        }
        let bnb = t.bnb_or_zero();
        if to_num(&bnb) < EQUAL_AMOUNT_MIN_BNB {
            continue;
        }
        let k = js_round(js_log(to_num(&bnb)) / band_base);
        bands
            .entry(mkey(&jn(k)))
            .or_default()
            .insert(t.wallet_key());
    }
    let mut eq_members: IndexSet<MKey> = IndexSet::new();
    for ws in bands.values() {
        if ws.len() >= SAME_BLOCK_CLUSTER_MIN {
            for w in ws.iter() {
                eq_members.insert(w.clone());
            }
        }
    }
    let equal_band_hold_pct = hold_pct_of(&eq_members);

    // ── 组织买入占比锚 ──
    let mut buy_of: IndexMap<MKey, JsVal> = IndexMap::new();
    for e in wallets.iter() {
        buy_of.insert(mkey(&e.w), js_or_zero(&e.buy_bnb));
    }
    let sum_buy_of = |member_set: &IndexSet<MKey>| -> JsVal {
        let mut s = jz();
        for w in member_set.iter() {
            let v = buy_of.get(w).cloned().unwrap_or_else(jz);
            s = js_add(&s, &js_or_zero(&v));
        }
        s
    };
    let mut bundle_members: IndexSet<MKey> = IndexSet::new();
    for w in sb_members.iter() {
        bundle_members.insert(w.clone());
    }
    for w in eq_members.iter() {
        bundle_members.insert(w.clone());
    }
    let bundle_buy_pct: Option<f64> = if !bundle_members.is_empty() && to_num(tb) > 0.0 {
        let s = sum_buy_of(&bundle_members);
        Some(fixed_n((to_num(&s) / to_num(tb)) * 100.0, 1))
    } else {
        None
    };

    // ── 同块卖→买等额对敲锚 ──
    let mut wash_pair_count: Option<f64> = None;
    let mut wash_pair_sell_pct: Option<f64> = None;
    let mut wash_pair_buy_pct: Option<f64> = None;
    {
        let wash_band = js_log(1.0 + EQUAL_BAND_PCT);
        struct WashBlock {
            sells: Vec<usize>,
            buys: Vec<usize>,
        }
        let mut blks: IndexMap<MKey, WashBlock> = IndexMap::new();
        for (idx, t) in ticks.iter().enumerate() {
            if matches!(t.block, JsVal::Null) {
                continue;
            }
            if to_num(&t.bnb_or_zero()) < EQUAL_AMOUNT_MIN_BNB {
                continue;
            }
            let o = blks.entry(mkey(&t.block)).or_insert(WashBlock {
                sells: Vec::new(),
                buys: Vec::new(),
            });
            if t.is_buy {
                o.buys.push(idx);
            } else {
                o.sells.push(idx);
            }
        }
        let mut pair_n = 0.0f64;
        let mut pair_bnb = jz();
        for (_, o) in blks.iter() {
            let mut sells = o.sells.clone();
            for &bi in o.buys.iter() {
                let b_bnb = ticks[bi].bnb_or_zero();
                let si_pos = sells.iter().position(|&si| {
                    let s_bnb_raw = js_or_zero(&ticks[si].bnb);
                    let s_bnb = if s_bnb_raw.js_truthy() {
                        s_bnb_raw
                    } else {
                        jn(1.0)
                    };
                    let ratio = to_num(&b_bnb) / to_num(&s_bnb);
                    js_abs(js_log(ratio)) <= wash_band
                });
                if let Some(pos_in_vec) = si_pos {
                    sells.remove(pos_in_vec);
                    pair_n += 1.0;
                    pair_bnb = js_add(&pair_bnb, &b_bnb);
                }
            }
        }
        if pair_n > 0.0 {
            wash_pair_count = Some(pair_n);
            wash_pair_sell_pct = if to_num(ts) > 0.0 {
                Some((to_num(&pair_bnb) / to_num(ts)) * 100.0)
            } else {
                None
            };
            wash_pair_buy_pct = if to_num(tb) > 0.0 {
                Some((to_num(&pair_bnb) / to_num(tb)) * 100.0)
            } else {
                None
            };
        }
    }

    // ── 单一钱包持仓集中双锚 / 持仓分布 ──
    let mut pos_net_tok: IndexMap<MKey, f64> = IndexMap::new();
    for e in wallets.iter() {
        let net_tok = to_num(&js_or_zero(&e.buy_tok)) - to_num(&js_or_zero(&e.sell_tok));
        if net_tok > 0.0 {
            pos_net_tok.insert(mkey(&e.w), net_tok);
        }
    }
    let mut pos_tok_total = 0.0f64;
    for v in pos_net_tok.values() {
        pos_tok_total += *v;
    }
    let mut pos_sorted: Vec<(MKey, JsVal, f64)> = pos_net_tok
        .iter()
        .map(|(k, v)| (k.clone(), JsVal::Null, *v))
        .collect();
    // fill wallet raw values
    for item in pos_sorted.iter_mut() {
        if let Some(e) = wallets.iter().find(|e| &mkey(&e.w) == &item.0) {
            item.1 = e.w.clone();
        }
    }
    pos_sorted.sort_by(|a, b| cmp_diff_desc(a.2, b.2));
    let top1_net_tok = if !pos_sorted.is_empty() {
        pos_sorted[0].2
    } else {
        0.0
    };
    let top2_net_tok = if pos_sorted.len() > 1 {
        pos_sorted[1].2
    } else {
        0.0
    };
    let meta_for_supply = if snap.token_meta.js_truthy() {
        snap.token_meta.clone()
    } else {
        JsVal::object()
    };
    let total_supply: Option<f64> = {
        let v = prop(&meta_for_supply, "totalSupply");
        let n = to_num(&v);
        if n > 0.0 {
            Some(n)
        } else {
            None
        }
    };
    let top1_hold_supply_pct: Option<f64> =
        if total_supply.is_some() && top1_net_tok > 0.0 {
            Some((top1_net_tok / total_supply.unwrap_or(f64::NAN)) * 100.0)
        } else {
            None
        };
    let top1_hold_circ_pct: Option<f64> =
        if pos_tok_total > 0.0 && top1_net_tok > 0.0 {
            Some((top1_net_tok / pos_tok_total) * 100.0)
        } else {
            None
        };
    let top2_hold_supply_pct: Option<f64> =
        if total_supply.is_some() && top2_net_tok > 0.0 {
            Some((top2_net_tok / total_supply.unwrap_or(f64::NAN)) * 100.0)
        } else {
            None
        };
    let top1_top2_hold_supply_pct: Option<f64> =
        if total_supply.is_some() && top2_net_tok > 0.0 {
            Some(
                ((top1_net_tok + top2_net_tok) / total_supply.unwrap_or(f64::NAN)) * 100.0,
            )
        } else {
            None
        };
    let pos_holder_count = pos_sorted.len() as f64;
    let top3_net_tok = if pos_sorted.len() > 2 {
        pos_sorted[2].2
    } else {
        0.0
    };
    let top1_top2_hold_circ_pct: Option<f64> =
        if pos_tok_total > 0.0 && top2_net_tok > 0.0 {
            Some(((top1_net_tok + top2_net_tok) / pos_tok_total) * 100.0)
        } else {
            None
        };
    let top3_hold_circ_pct: Option<f64> =
        if pos_tok_total > 0.0 && top3_net_tok > 0.0 {
            Some(((top1_net_tok + top2_net_tok + top3_net_tok) / pos_tok_total) * 100.0)
        } else {
            None
        };
    let holder_hhi: Option<f64> = if pos_tok_total > 0.0 && pos_sorted.len() >= 2 {
        let mut s = 0.0f64;
        for (_, _, v) in pos_sorted.iter() {
            let share = *v / pos_tok_total;
            s += share * share;
        }
        Some(s)
    } else {
        None
    };
    let circ_supply_pct: Option<f64> =
        if total_supply.is_some() && pos_tok_total > 0.0 {
            Some((pos_tok_total / total_supply.unwrap_or(f64::NAN)) * 100.0)
        } else {
            None
        };
    let wallet_of_idx: IndexMap<MKey, usize> = wallets
        .iter()
        .enumerate()
        .map(|(i, e)| (mkey(&e.w), i))
        .collect();
    let mut top1_top2_first_buy_gap_sec: Option<f64> = None;
    {
        let w1 = if !pos_sorted.is_empty() {
            wallet_of_idx
                .get(&pos_sorted[0].0)
                .and_then(|&i| wallets.get(i))
        } else {
            None
        };
        let w2 = if pos_sorted.len() > 1 {
            wallet_of_idx.get(&pos_sorted[1].0).copied().map(|i| &wallets[i])
        } else {
            None
        };
        if let (Some(w1), Some(w2)) = (w1, w2) {
            if let (Some(d1), Some(d2)) = (w1.first_buy_dt, w2.first_buy_dt) {
                top1_top2_first_buy_gap_sec = Some(js_abs(d1 - d2));
            }
        }
    }
    let mut cluster_hold_supply_pct: Option<f64> = None;
    if let Some(tsup) = total_supply {
        if !bundle_members.is_empty() {
            let mut m = 0.0f64;
            for w in bundle_members.iter() {
                m += pos_net_tok.get(w).copied().unwrap_or(0.0);
            }
            if m > 0.0 {
                cluster_hold_supply_pct = Some((m / tsup) * 100.0);
            }
        }
    }
    let mut t1_plus_cluster_supply_pct: Option<f64> = None;
    if let Some(tsup) = total_supply {
        if !bundle_members.is_empty() && !pos_sorted.is_empty() {
            let t1_key = &pos_sorted[0].0;
            let mut m = top1_net_tok;
            for w in bundle_members.iter() {
                if w != t1_key {
                    m += pos_net_tok.get(w).copied().unwrap_or(0.0);
                }
            }
            t1_plus_cluster_supply_pct = Some((m / tsup) * 100.0);
        }
    }
    let mut first_buy_block_of: IndexMap<MKey, JsVal> = IndexMap::new();
    for t in ticks.iter() {
        if !t.is_buy || !t.wallet.js_truthy() {
            continue;
        }
        let k = t.wallet_key();
        if !first_buy_block_of.contains_key(&k) {
            first_buy_block_of.insert(k, t.block.clone());
        }
    }
    let holder_hhi_entities: Option<f64> = if pos_tok_total > 0.0 && pos_sorted.len() >= 2 {
        let mut ent_sum: IndexMap<String, f64> = IndexMap::new();
        for (w, wval, v) in pos_sorted.iter() {
            let k = match first_buy_block_of.get(w) {
                Some(blk) => format!("b{}", str_of(blk)),
                None => format!("solo_{}", str_of(wval)),
            };
            *ent_sum.entry(k).or_insert(0.0) += *v;
        }
        if ent_sum.len() < 2 {
            None
        } else {
            let mut h = 0.0f64;
            for v in ent_sum.values() {
                let share = *v / pos_tok_total;
                h += share * share;
            }
            Some(h)
        }
    } else {
        None
    };

    // ── famous 单极控盘锚 ──
    let mut famous_hold_pct: Option<f64> = None;
    let mut famous_top1_pct: Option<f64> = None;
    let mut famous_follower_pct: Option<f64> = None;
    let mut famous_dominance_pct: Option<f64> = None;
    let mut famous_dominance_level: Option<&'static str> = None;
    let mut famous_follower_top3_pct: Option<f64> = None;
    let mut famous_group_buy_pct: Option<f64> = None;
    let roster_nonempty = matches!(roster, Some(list) if !list.is_empty());
    if roster_nonempty && pos_total > 0.0 {
        let famous_in_win: Vec<&Wallet> = wallets
            .iter()
            .filter(|e| roster_has(&e.w))
            .collect();
        if !famous_in_win.is_empty() {
            let mut f_sum = 0.0f64;
            let mut f_top1 = 0.0f64;
            for e in famous_in_win.iter() {
                let net = pos_net.get(&mkey(&e.w)).copied().unwrap_or(0.0);
                f_sum += net;
                if net > f_top1 {
                    f_top1 = net;
                }
            }
            let famous_buy_dts: Vec<f64> = ticks
                .iter()
                .filter(|t| t.is_buy && t.dt.is_some() && t.wallet.js_truthy() && roster_has(&t.wallet))
                .filter_map(|t| t.dt)
                .collect();
            let mut followers: IndexSet<MKey> = IndexSet::new();
            for e in wallets.iter() {
                if roster_has(&e.w) {
                    continue;
                }
                let fb = match e.first_buy_dt {
                    Some(v) => v,
                    None => continue,
                };
                for fd in famous_buy_dts.iter() {
                    if fb >= *fd && fb - *fd <= FAMOUS_FOLLOW_WINDOW_SEC {
                        followers.insert(mkey(&e.w));
                        break;
                    }
                }
            }
            let mut fol_sum = 0.0f64;
            for w in followers.iter() {
                fol_sum += pos_net.get(w).copied().unwrap_or(0.0);
            }
            if !followers.is_empty() {
                let mut fol_pos_nets: Vec<f64> = followers
                    .iter()
                    .map(|w| js_max2(pos_net.get(w).copied().unwrap_or(0.0), 0.0))
                    .collect();
                fol_pos_nets.sort_by(|a, b| cmp_diff_desc(*a, *b));
                let fol_pos_sum: f64 = fol_pos_nets.iter().sum();
                if fol_pos_sum > 0.0 {
                    let top3: f64 = fol_pos_nets.iter().take(3).sum();
                    famous_follower_top3_pct =
                        Some(fixed_n((top3 / fol_pos_sum) * 100.0, 1));
                }
            }
            // famous ∪ followers buy share
            let mut fam_group: IndexSet<MKey> = IndexSet::new();
            for e in famous_in_win.iter() {
                fam_group.insert(mkey(&e.w));
            }
            for w in followers.iter() {
                fam_group.insert(w.clone());
            }
            famous_group_buy_pct = if to_num(tb) > 0.0 {
                let s = sum_buy_of(&fam_group);
                Some(fixed_n((to_num(&s) / to_num(tb)) * 100.0, 1))
            } else {
                None
            };
            famous_hold_pct = Some(fixed_n((f_sum / pos_total) * 100.0, 1));
            famous_top1_pct = Some(fixed_n((f_top1 / pos_total) * 100.0, 1));
            famous_follower_pct = Some(fixed_n((fol_sum / pos_total) * 100.0, 1));
            let dom = fixed_n(((f_sum + fol_sum) / pos_total) * 100.0, 1);
            famous_dominance_pct = Some(dom);
            famous_dominance_level = Some(if dom >= FAMOUS_DOM_HIGH_PCT {
                "high"
            } else if dom >= FAMOUS_DOM_MID_PCT {
                "mid"
            } else {
                "low"
            });
        }
    }

    // ── 活跃度锚 ──
    let dts: Vec<f64> = ticks.iter().filter_map(|t| t.dt).collect();
    let mut ticks_per_min: Option<f64> = None;
    let mut avg_trade_bnb: Option<f64> = None;
    let mut max_gap_sec: Option<f64> = None;
    let mut idle_pct: Option<f64> = None;
    let mut activity_level: Option<&'static str> = None;
    let mut activity_cv: Option<f64> = None;
    let mut activity_uneven: Option<bool> = None;
    let mut span_sec: Option<f64> = None;
    let mut tick_count: Option<f64> = None;
    if dts.len() >= 2 {
        let span = dts[dts.len() - 1] - dts[0];
        span_sec = Some(span);
        tick_count = Some(dts.len() as f64);
        let span_clamped = js_max2(1.0, span);
        ticks_per_min = Some(fixed_n((dts.len() as f64 / span_clamped) * 60.0, 2));
        let mut idle_sec = 0.0f64;
        for i in 1..dts.len() {
            let g = dts[i] - dts[i - 1];
            match max_gap_sec {
                None => {
                    if g > 0.0 {
                        max_gap_sec = Some(g);
                    }
                }
                Some(prev) => {
                    if g > prev {
                        max_gap_sec = Some(g);
                    }
                }
            }
            if g >= ACTIVITY_IDLE_GAP_SEC {
                idle_sec += g;
            }
        }
        idle_pct = Some(fixed_n((idle_sec / span_clamped) * 100.0, 1));
        let vol = js_add(tb, ts);
        avg_trade_bnb = Some(fixed_n(to_num(&vol) / ticks.len() as f64, 4));
        let tpm = ticks_per_min.unwrap_or(f64::NAN);
        let gap_v = max_gap_sec.unwrap_or(0.0);
        let avg_v = avg_trade_bnb.unwrap_or(f64::NAN);
        activity_level = Some(if gap_v >= ACTIVITY_LONG_GAP_SEC
            || tpm < ACTIVITY_LOW_TPM
            || avg_v < ACTIVITY_DUST_AVG_BNB
        {
            "low"
        } else if tpm >= ACTIVITY_ULTRA_TPM {
            "ultra"
        } else if tpm >= ACTIVITY_HIGH_TPM {
            "high"
        } else {
            "mid"
        });
        let bucket_n = js_ceil(span_clamped / ACTIVITY_BUCKET_SEC);
        if bucket_n >= ACTIVITY_CV_MIN_BUCKETS && bucket_n.is_finite() {
            let bn = bucket_n as usize;
            let mut cnt: Vec<f64> = vec![0.0; bn];
            for dt in dts.iter() {
                let raw_idx = js_floor((dt - dts[0]) / ACTIVITY_BUCKET_SEC);
                let idx = js_min2((bn as f64) - 1.0, raw_idx);
                if idx.is_finite() && idx >= 0.0 && (idx as usize) < bn {
                    cnt[idx as usize] += 1.0;
                }
            }
            let mean = dts.len() as f64 / bn as f64;
            let mut sq = 0.0f64;
            for v in cnt.iter() {
                let d = *v - mean;
                sq += js_pow(d, 2.0);
            }
            let std = js_sqrt(sq / bn as f64);
            let cv = fixed_n(std / mean, 2);
            activity_cv = Some(cv);
            activity_uneven = Some(cv >= ACTIVITY_UNEVEN_CV);
        }
    }

    // ── D3.73 时间衰减加权活跃度 ──
    let mut act_weighted_throughput_bnb_per_min: Option<f64> = None;
    if dts.len() >= 2 {
        let t_end_w = dts[dts.len() - 1];
        let mut wsum = 0.0f64;
        for t in ticks.iter() {
            if let Some(dt) = t.dt {
                let dt_ago = t_end_w - dt;
                if dt_ago < 0.0 || dt_ago > 120.0 {
                    continue;
                }
                wsum += to_num(&t.bnb_or_zero()) * js_exp(-dt_ago / 60.0);
            }
        }
        let norm_min = (60.0 * (1.0 - js_exp(-2.0))) / 60.0;
        act_weighted_throughput_bnb_per_min = Some(fixed_n(wsum / norm_min, 2));
    }

    // ── 全窗金额三锚 + 临近段七键 + 尾窗键 ──
    let mut buy_median_bnb: Option<f64> = None;
    let mut throughput_bnb_per_min: Option<f64> = None;
    let mut max_drawdown_pct: Option<f64> = None;
    let mut pump_dump_pumps: Option<f64> = None;
    let mut pump_dump_dumps: Option<f64> = None;
    let mut near_seg_tick_n: Option<f64> = None;
    let mut near_seg_ticks_per_min: Option<f64> = None;
    let mut near_seg_buy_median_bnb: Option<f64> = None;
    let mut near_seg_bnb_per_min: Option<f64> = None;
    let mut near_seg_max_gap_sec: Option<f64> = None;
    let mut near_seg_buy_n: Option<f64> = None;
    let mut near_seg_sell_n: Option<f64> = None;
    let mut near_tail10_tick_n: Option<f64> = None;
    let mut near_tail10_bnb_per_min: Option<f64> = None;
    let mut near_pre20_bnb_per_min: Option<f64> = None;
    let mut near_tail5_tick_n: Option<f64> = None;
    let mut near_tail5_buy_n: Option<f64> = None;
    let mut near_tail5_buy_bnb: Option<f64> = None;
    let mut near_tail10_sell_wallets: Option<f64> = None;
    let mut near_tail10_buy_n: Option<f64> = None;
    let mut near_tail10_buy_bnb: Option<f64> = None;
    let mut near_seg_buy_bnb: Option<f64> = None;
    let mut near_seg_sell_bnb: Option<f64> = None;
    let mut near_pre10_gap_sec: Option<f64> = None;
    let mut near_pre10_wallets: Option<f64> = None;

    if dts.len() >= 2 {
        let span_clamped_amt = js_max2(1.0, span_sec.unwrap_or(f64::NAN));
        let mut buy_amts: Vec<JsVal> = ticks
            .iter()
            .filter(|t| t.is_buy)
            .map(|t| t.bnb_or_zero())
            .collect();
        buy_amts.sort_by(|a, b| cmp_diff(to_num(a), to_num(b)));
        if !buy_amts.is_empty() {
            let mid = js_floor((buy_amts.len() as f64 - 1.0) / 2.0) as usize;
            buy_median_bnb = Some(to_fixed_val(
                &buy_amts[mid],
                6,
                "buyAmts[Math.floor((buyAmts.length - 1) / 2)]",
            )?);
        }
        let vol = js_add(tb, ts);
        throughput_bnb_per_min = Some(fixed_n(
            (to_num(&vol) / span_clamped_amt) * 60.0,
            2,
        ));
        let mut rel_px: Vec<JsVal> = Vec::new();
        for t in ticks.iter() {
            if t.outlier || is_nullish(&t.price_bnb) || !(to_num(&t.price_bnb) > 0.0) {
                continue;
            }
            rel_px.push(t.price_bnb.clone());
        }
        if rel_px.len() >= 2 {
            let mut pk = rel_px[0].clone();
            let mut dd = 0.0f64;
            for p in rel_px.iter() {
                if js_gt(p, &pk) {
                    pk = p.clone();
                }
                let d = (to_num(&pk) - to_num(p)) / to_num(&pk);
                if d > dd {
                    dd = d;
                }
            }
            max_drawdown_pct = Some(fixed_n(dd * 100.0, 1));
        }
        let prices_f: Vec<f64> = rel_px.iter().map(to_num).collect();
        let pd = count_pump_dumps_f64(&prices_f, None, None);
        if let Some((pumps, dumps)) = pd {
            pump_dump_pumps = Some(pumps);
            pump_dump_dumps = Some(dumps);
        }
        let span_v = span_sec.unwrap_or(f64::NAN);
        if span_v > NEAR_SEG_SEC {
            let from_dt = dts[dts.len() - 1] - NEAR_SEG_SEC;
            let mut seg_n = 0.0f64;
            let mut seg_buy_n = 0.0f64;
            let mut seg_sell_n = 0.0f64;
            let mut seg_bnb_sum = jz();
            let mut seg_buy_bnb_sum = jz();
            let mut seg_sell_bnb_sum = jz();
            let mut seg_buy_amts: Vec<JsVal> = Vec::new();
            let mut seg_dts: Vec<f64> = Vec::new();
            for t in ticks.iter() {
                let dt = match t.dt {
                    Some(v) => v,
                    None => continue,
                };
                if dt <= from_dt {
                    continue;
                }
                seg_n += 1.0;
                seg_dts.push(dt);
                let bnb = t.bnb_or_zero();
                seg_bnb_sum = js_add(&seg_bnb_sum, &bnb);
                if t.is_buy {
                    seg_buy_n += 1.0;
                    seg_buy_amts.push(bnb.clone());
                    seg_buy_bnb_sum = js_add(&seg_buy_bnb_sum, &bnb);
                } else {
                    seg_sell_n += 1.0;
                    seg_sell_bnb_sum = js_add(&seg_sell_bnb_sum, &bnb);
                }
            }
            near_seg_tick_n = Some(seg_n);
            near_seg_ticks_per_min = Some(fixed_n((seg_n / NEAR_SEG_SEC) * 60.0, 2));
            near_seg_bnb_per_min = Some(fixed_n(
                (to_num(&seg_bnb_sum) / NEAR_SEG_SEC) * 60.0,
                2,
            ));
            near_seg_buy_n = Some(seg_buy_n);
            near_seg_sell_n = Some(seg_sell_n);
            near_seg_buy_bnb = Some(to_fixed_val(&seg_buy_bnb_sum, 4, "segBuyBnbSum")?);
            near_seg_sell_bnb = Some(to_fixed_val(&seg_sell_bnb_sum, 4, "segSellBnbSum")?);
            seg_buy_amts.sort_by(|a, b| cmp_diff(to_num(a), to_num(b)));
            if !seg_buy_amts.is_empty() {
                let mid = js_floor((seg_buy_amts.len() as f64 - 1.0) / 2.0) as usize;
                near_seg_buy_median_bnb = Some(to_fixed_val(
                    &seg_buy_amts[mid],
                    6,
                    "segBuyAmts[Math.floor((segBuyAmts.length - 1) / 2)]",
                )?);
            }
            let mut sg = 0.0f64;
            for i in 1..seg_dts.len() {
                sg = js_max2(sg, seg_dts[i] - seg_dts[i - 1]);
            }
            near_seg_max_gap_sec = Some(sg);
        }

        let last_dt = dts[dts.len() - 1];
        let mut t10_n = 0.0f64;
        let mut t10_bnb = jz();
        let mut t5_n = 0.0f64;
        let mut t5_buy_n = 0.0f64;
        let mut t5_buy_bnb = jz();
        let mut pre20_bnb = jz();
        let mut t10_buy_n = 0.0f64;
        let mut t10_buy_bnb = jz();
        let mut t10_sell_w: IndexSet<MKey> = IndexSet::new();
        for t in ticks.iter() {
            let dt = match t.dt {
                Some(v) => v,
                None => continue,
            };
            let bnb = t.bnb_or_zero();
            if dt > last_dt - 10.0 {
                t10_n += 1.0;
                t10_bnb = js_add(&t10_bnb, &bnb);
                if t.is_buy {
                    t10_buy_n += 1.0;
                    t10_buy_bnb = js_add(&t10_buy_bnb, &bnb);
                } else if t.wallet.js_truthy() {
                    t10_sell_w.insert(t.wallet_key());
                }
                if dt > last_dt - 5.0 {
                    t5_n += 1.0;
                    if t.is_buy {
                        t5_buy_n += 1.0;
                        t5_buy_bnb = js_add(&t5_buy_bnb, &bnb);
                    }
                }
            } else if dt > last_dt - 30.0 {
                pre20_bnb = js_add(&pre20_bnb, &bnb);
            }
        }
        near_tail10_tick_n = Some(t10_n);
        near_tail10_bnb_per_min = Some(fixed_n((to_num(&t10_bnb) / 10.0) * 60.0, 2));
        near_pre20_bnb_per_min = Some(fixed_n((to_num(&pre20_bnb) / 20.0) * 60.0, 2));
        near_tail5_tick_n = Some(t5_n);
        near_tail5_buy_n = Some(t5_buy_n);
        near_tail5_buy_bnb = Some(to_fixed_val(&t5_buy_bnb, 4, "_t5BuyBnb")?);
        near_tail10_sell_wallets = Some(t10_sell_w.len() as f64);
        near_tail10_buy_n = Some(t10_buy_n);
        near_tail10_buy_bnb = Some(to_fixed_val(&t10_buy_bnb, 4, "_t10BuyBnb")?);

        let mut pre_max_dt: Option<f64> = None;
        let mut tail_min_dt: Option<f64> = None;
        let mut pre_bg_bnb: IndexMap<MKey, JsVal> = IndexMap::new();
        for t in ticks.iter() {
            let dt = match t.dt {
                Some(v) => v,
                None => continue,
            };
            if dt > last_dt - 10.0 {
                match tail_min_dt {
                    None => tail_min_dt = Some(dt),
                    Some(v) => {
                        if dt < v {
                            tail_min_dt = Some(dt);
                        }
                    }
                }
            } else {
                match pre_max_dt {
                    None => pre_max_dt = Some(dt),
                    Some(v) => {
                        if dt > v {
                            pre_max_dt = Some(dt);
                        }
                    }
                }
                if dt > last_dt - 10.0 - NEAR_PRE_BG_SEC && t.wallet.js_truthy() {
                    let k = t.wallet_key();
                    let prev = pre_bg_bnb.get(&k).cloned().unwrap_or_else(jz);
                    pre_bg_bnb.insert(k, js_add(&prev, &t.bnb_or_zero()));
                }
            }
        }
        if let (Some(pmax), Some(tmin)) = (pre_max_dt, tail_min_dt) {
            near_pre10_gap_sec = Some(tmin - pmax);
            let mut bg_wallets = 0.0f64;
            for v in pre_bg_bnb.values() {
                if to_num(v) >= NEAR_PRE_WALLET_DUST_BNB {
                    bg_wallets += 1.0;
                }
            }
            near_pre10_wallets = Some(bg_wallets);
        }
    }

    // ── burst 波强度 / 单段绑定波 / 出口段 / 流量簇 / 捆绑收割 ──
    let mut burst_wave_buy_bnb: Option<f64> = None;
    let mut burst_wave_wallets: Option<f64> = None;
    let mut burst_wave_start_vs_launch_pct: Option<f64> = None;
    let mut burst_exit_vs_launch_pct: Option<f64> = None;
    let mut burst_last_gap_sec: Option<f64> = None;
    let mut burst_exit_wave_from_dt: Option<f64> = None;
    let mut burst_exit_wave_end_dt: Option<f64> = None;
    let mut burst_exit_wave_buy_bnb: Option<f64> = None;
    let mut burst_exit_wave_wallets: Option<f64> = None;
    let mut burst_sec_since_wave_end: Option<f64> = None;
    let mut burst_wave_wallet_net_bnb: Option<f64> = None;
    let mut burst_wave_sell_back_pct: Option<f64> = None;
    let mut burst_wave_net_bnb: Option<f64> = None;
    let mut burst_wave_wallet_avg_bnb: Option<f64> = None;
    let mut burst_wave_wallet_median_bnb: Option<f64> = None;
    let mut burst_exit_seg_buy_bnb: Option<f64> = None;
    let mut burst_exit_seg_sell_bnb: Option<f64> = None;
    let mut burst_exit_seg_sell_pct: Option<f64> = None;
    let mut burst_wave_seg_buy_bnb: Option<f64> = None;
    let mut burst_wave_seg_sell_bnb: Option<f64> = None;
    let mut burst_wave_seg_sell_pct: Option<f64> = None;
    let mut burst_sec_since_seg_end: Option<f64> = None;
    let mut burst_pre_seg_ticks_per_min: Option<f64> = None;
    let mut burst_pre_seg_bnb_per_min: Option<f64> = None;
    let mut burst_wave_bundle_max_wallets: Option<f64> = None;
    let mut burst_wave_bundle_adj_pair_sum: Option<f64> = None;
    let mut stall_restart_exit_side: Option<&'static str> = None;
    let mut stall_restart_exit_bnb: Option<f64> = None;
    let mut stall_restart_exit_to_anchor_sec: Option<f64> = None;
    let mut stall_restart_wave_rows: Option<f64> = None;
    let mut stall_restart_early_wallets: Option<f64> = None;
    let mut stall_restart_vol_pre_bnb: Option<f64> = None;
    let mut stall_restart_holders: Option<f64> = None;
    let mut stall_restart_buyers: Option<f64> = None;
    let mut stall_restart_retention: Option<f64> = None;

    let wave_ticks_all: Vec<usize> = ticks
        .iter()
        .enumerate()
        .filter(|(_, t)| t.dt.is_some())
        .map(|(i, _)| i)
        .collect();
    let burst_scan: Vec<usize> = wave_ticks_all
        .iter()
        .copied()
        .filter(|&i| to_num(&ticks[i].bnb_or_zero()) >= BURST_SCAN_DUST_BNB)
        .collect();
    if wave_ticks_all.len() >= 2 {
        let mut last_gap_idx: isize = -1;
        for i in 1..burst_scan.len() {
            let a = ticks[burst_scan[i]].dt.unwrap_or(f64::NAN);
            let b = ticks[burst_scan[i - 1]].dt.unwrap_or(f64::NAN);
            if a - b >= BURST_STALL_GAP_SEC {
                last_gap_idx = i as isize;
            }
        }
        {
            let quote_tk = if wave_ticks_all
                .iter()
                .any(|&i| ticks[i].quote.js_truthy())
            {
                JsVal::str("quote")
            } else {
                JsVal::Null
            };
            let const_launch: JsVal = {
                let tm_truthy = snap.token_meta.js_truthy();
                let per = if tm_truthy {
                    prop(&snap.token_meta, "launchPriceBnb")
                } else {
                    JsVal::Undefined
                };
                if to_num(&per) > 0.0 {
                    per
                } else {
                    let platform = if tm_truthy {
                        prop(&snap.token_meta, "platform")
                    } else {
                        JsVal::Null
                    };
                    resolve_launch_js(&platform, &quote_tk)
                }
            };
            let mut min_rel = jz();
            for &ti in wave_ticks_all.iter() {
                let t = &ticks[ti];
                if !t.outlier
                    && to_num(&t.price_bnb) > 0.0
                    && (strict_eq(&min_rel, &jz()) || js_lt(&t.price_bnb, &min_rel))
                {
                    min_rel = t.price_bnb.clone();
                }
            }
            let launch = if !matches!(const_launch, JsVal::Null) && to_num(&const_launch) > 0.0
            {
                floor_launch_js(&const_launch, &min_rel)
            } else {
                JsVal::Null
            };
            if !matches!(launch, JsVal::Null) && to_num(&launch) > 0.0 {
                let first_rel = wave_ticks_all
                    .iter()
                    .copied()
                    .find(|&i| !ticks[i].outlier && to_num(&ticks[i].price_bnb) > 0.0);
                if let Some(fi) = first_rel {
                    burst_wave_start_vs_launch_pct = Some(fixed_n(
                        ((to_num(&ticks[fi].price_bnb) / to_num(&launch)) - 1.0) * 100.0,
                        1,
                    ));
                }
                if last_gap_idx >= 0 {
                    let exit_rel = burst_scan[(last_gap_idx as usize)..]
                        .iter()
                        .copied()
                        .find(|&i| !ticks[i].outlier && to_num(&ticks[i].price_bnb) > 0.0);
                    if let Some(ei) = exit_rel {
                        burst_exit_vs_launch_pct = Some(fixed_n(
                            ((to_num(&ticks[ei].price_bnb) / to_num(&launch)) - 1.0) * 100.0,
                            1,
                        ));
                    }
                }
            }
            let mut cur_n = 0.0f64;
            let mut cur_buy = jz();
            let mut best_n = 0.0f64;
            let mut best_buy = jz();
            let mut best_wallet_n = 0.0f64;
            let mut cur_wallets: IndexMap<MKey, f64> = IndexMap::new();
            let mut jj = 0usize;
            for i in 0..wave_ticks_all.len() {
                let ti = wave_ticks_all[i];
                let t = &ticks[ti];
                cur_n += 1.0;
                if t.is_buy {
                    cur_buy = js_add(&cur_buy, &t.bnb_or_zero());
                }
                if t.wallet.js_truthy() {
                    let k = t.wallet_key();
                    *cur_wallets.entry(k).or_insert(0.0) += 1.0;
                }
                let tdt = t.dt.unwrap_or(f64::NAN);
                while tdt - ticks[wave_ticks_all[jj]].dt.unwrap_or(f64::NAN) > BURST_WAVE_SEC {
                    let ui = wave_ticks_all[jj];
                    let u = &ticks[ui];
                    cur_n -= 1.0;
                    if u.is_buy {
                        cur_buy =
                            JsVal::Number(to_num(&cur_buy) - to_num(&u.bnb_or_zero()));
                    }
                    if u.wallet.js_truthy() {
                        let k = u.wallet_key();
                        let n = cur_wallets.get(&k).copied().unwrap_or(1.0) - 1.0;
                        if n <= 0.0 {
                            cur_wallets.shift_remove(&k);
                        } else {
                            cur_wallets.insert(k, n);
                        }
                    }
                    jj += 1;
                }
                if cur_n > best_n {
                    best_n = cur_n;
                    best_buy = cur_buy.clone();
                    best_wallet_n = cur_wallets.len() as f64;
                }
            }
            burst_wave_buy_bnb = Some(to_fixed_val(&best_buy, 4, "bestBuy")?);
            burst_wave_wallets = Some(best_wallet_n);
        }

        if last_gap_idx >= 1 {
            let exit_idx = burst_scan[last_gap_idx as usize];
            let exit_dt = ticks[exit_idx].dt.unwrap_or(f64::NAN);
            let prev_scan_idx = burst_scan[(last_gap_idx - 1) as usize];
            burst_last_gap_sec = Some(exit_dt - ticks[prev_scan_idx].dt.unwrap_or(f64::NAN));
            let exit_all_idx = wave_ticks_all
                .iter()
                .position(|&i| i == exit_idx)
                .unwrap_or(0usize);
            let mut zone: Vec<usize> = Vec::new();
            for &i in wave_ticks_all.iter().skip(exit_all_idx) {
                if ticks[i].dt.unwrap_or(f64::NAN) - exit_dt > BURST_SEG_SEARCH_SEC {
                    break;
                }
                zone.push(i);
            }
            let mut win: Vec<usize> = Vec::new();
            for &i in burst_scan.iter().skip(last_gap_idx as usize) {
                if ticks[i].dt.unwrap_or(f64::NAN) - exit_dt > BURST_WAVE_SEC {
                    break;
                }
                win.push(i);
            }
            stall_restart_exit_side = Some(ticks[exit_idx].side_str());
            stall_restart_exit_bnb =
                Some(to_fixed_val(&ticks[exit_idx].bnb, 4, "_exitTick.bnb")?);
            stall_restart_wave_rows = Some(win.len() as f64);
            {
                let sr_prev_all_idx = wave_ticks_all
                    .iter()
                    .position(|&i| i == prev_scan_idx)
                    .unwrap_or(0usize);
                let mut sr_wallets: IndexSet<MKey> = IndexSet::new();
                let mut sr_vol = jz();
                let mut sr_first_rel = 0.0f64;
                struct SrAgg {
                    net_tok: JsVal,
                    buy_bnb: JsVal,
                }
                let mut sr_agg: IndexMap<MKey, SrAgg> = IndexMap::new();
                for i in 0..exit_all_idx {
                    let ti = wave_ticks_all[i];
                    let t = &ticks[ti];
                    if i <= sr_prev_all_idx && t.wallet.js_truthy() {
                        sr_wallets.insert(t.wallet_key());
                    }
                    sr_vol = js_add(&sr_vol, &t.bnb_or_zero());
                    if sr_first_rel == 0.0 && !t.outlier && to_num(&t.price_bnb) > 0.0 {
                        sr_first_rel = to_num(&t.price_bnb);
                    }
                    if !t.wallet.js_truthy() {
                        continue;
                    }
                    let k = t.wallet_key();
                    let a = sr_agg.entry(k).or_insert(SrAgg {
                        net_tok: jz(),
                        buy_bnb: jz(),
                    });
                    if t.is_buy {
                        a.net_tok = js_add(&a.net_tok, &t.tok_or_zero());
                        a.buy_bnb = js_add(&a.buy_bnb, &t.bnb_or_zero());
                    } else {
                        a.net_tok = JsVal::Number(
                            to_num(&a.net_tok) - to_num(&t.tok_or_zero()),
                        );
                    }
                }
                let mut sr_holders = 0.0f64;
                let mut sr_buyers = 0.0f64;
                for a in sr_agg.values() {
                    if to_num(&a.buy_bnb) >= SR_HOLDER_DUST_BNB {
                        sr_buyers += 1.0;
                    }
                    if to_num(&a.net_tok) > 0.0
                        && to_num(&a.net_tok) * sr_first_rel >= SR_HOLDER_DUST_BNB
                    {
                        sr_holders += 1.0;
                    }
                }
                stall_restart_early_wallets = Some(sr_wallets.len() as f64);
                stall_restart_vol_pre_bnb = Some(to_fixed_val(&sr_vol, 4, "_srVol")?);
                stall_restart_holders = Some(sr_holders);
                stall_restart_buyers = Some(sr_buyers);
                stall_restart_retention = if sr_buyers > 0.0 {
                    Some(fixed_n(sr_holders / sr_buyers, 3))
                } else {
                    None
                };
            }
            let last_wave_ti = *wave_ticks_all.last().unwrap_or(&exit_idx);
            stall_restart_exit_to_anchor_sec =
                Some(ticks[last_wave_ti].dt.unwrap_or(f64::NAN) - exit_dt);
            if win.len() >= 2 {
                burst_exit_wave_from_dt = Some(ticks[win[0]].dt.unwrap_or(f64::NAN));
                let mut net = jz();
                for &ti in win.iter() {
                    let t = &ticks[ti];
                    let add = if t.is_buy {
                        t.bnb_or_zero()
                    } else {
                        JsVal::Number(-to_num(&t.bnb_or_zero()))
                    };
                    net = js_add(&net, &add);
                }
                burst_wave_net_bnb = Some(to_fixed_val(&net, 4, "_win.reduce")?);
                let buy_rows: Vec<usize> = win
                    .iter()
                    .copied()
                    .filter(|&i| ticks[i].is_buy)
                    .collect();
                let mut last_buy_dt: Option<f64> = None;
                for &ti in buy_rows.iter() {
                    let d = ticks[ti].dt.unwrap_or(f64::NAN);
                    match last_buy_dt {
                        None => last_buy_dt = Some(d),
                        Some(v) => {
                            if d > v {
                                last_buy_dt = Some(d);
                            }
                        }
                    }
                }
                burst_exit_wave_end_dt = last_buy_dt;
                let mut buy_sum = jz();
                for &ti in buy_rows.iter() {
                    buy_sum = js_add(&buy_sum, &ticks[ti].bnb_or_zero());
                }
                burst_exit_wave_buy_bnb =
                    Some(to_fixed_val(&buy_sum, 4, "_buyRows.reduce")?);
                let mut wave_wallet_buys: IndexMap<MKey, JsVal> = IndexMap::new();
                for &ti in buy_rows.iter() {
                    let t = &ticks[ti];
                    if !t.wallet.js_truthy() {
                        continue;
                    }
                    let k = t.wallet_key();
                    let prev = wave_wallet_buys.get(&k).cloned().unwrap_or_else(jz);
                    wave_wallet_buys.insert(k, js_add(&prev, &t.bnb_or_zero()));
                }
                burst_exit_wave_wallets = Some(wave_wallet_buys.len() as f64);
                if !buy_rows.is_empty() && !wave_wallet_buys.is_empty() {
                    let mut sums: Vec<JsVal> = wave_wallet_buys.values().cloned().collect();
                    sums.sort_by(|a, b| cmp_diff(to_num(a), to_num(b)));
                    let mid = js_floor(sums.len() as f64 / 2.0) as usize;
                    if sums.len() % 2 == 1 {
                        burst_wave_wallet_median_bnb = Some(to_fixed_val(
                            &sums[mid],
                            4,
                            "burstWaveWalletMedianBnb",
                        )?);
                    } else {
                        let pair = js_add(&sums[mid - 1], &sums[mid]);
                        burst_wave_wallet_median_bnb =
                            Some(fixed_n(to_num(&pair) / 2.0, 4));
                    }
                    let mut all_sum = jz();
                    for v in sums.iter() {
                        all_sum = js_add(&all_sum, v);
                    }
                    burst_wave_wallet_avg_bnb = Some(fixed_n(
                        to_num(&all_sum) / wave_wallet_buys.len() as f64,
                        4,
                    ));
                    let mut wb = jz();
                    let mut ws = jz();
                    for &ti in wave_ticks_all.iter() {
                        let t = &ticks[ti];
                        if !t.wallet.js_truthy() || !wave_wallet_buys.contains_key(&t.wallet_key())
                        {
                            continue;
                        }
                        if t.is_buy {
                            wb = js_add(&wb, &t.bnb_or_zero());
                        } else {
                            ws = js_add(&ws, &t.bnb_or_zero());
                        }
                    }
                    burst_wave_wallet_net_bnb =
                        Some(fixed_n(to_num(&wb) - to_num(&ws), 4));
                    burst_wave_sell_back_pct =
                        Some(fixed_n((to_num(&ws) / to_num(&wb)) * 100.0, 1));
                    if let Some(lbd) = last_buy_dt {
                        burst_sec_since_wave_end =
                            Some(ticks[last_wave_ti].dt.unwrap_or(f64::NAN) - lbd);
                    }
                }
            }
            // CD401 出口整窗卖压
            let mut seg_buy = jz();
            let mut seg_sell = jz();
            for &ti in wave_ticks_all.iter().skip(exit_all_idx) {
                let t = &ticks[ti];
                if t.is_buy {
                    seg_buy = js_add(&seg_buy, &t.bnb_or_zero());
                } else {
                    seg_sell = js_add(&seg_sell, &t.bnb_or_zero());
                }
            }
            burst_exit_seg_buy_bnb = Some(to_fixed_val(&seg_buy, 4, "_segBuy")?);
            burst_exit_seg_sell_bnb = Some(to_fixed_val(&seg_sell, 4, "_segSell")?);
            let seg_total = js_add(&seg_buy, &seg_sell);
            if to_num(&seg_total) > 0.0 {
                burst_exit_seg_sell_pct = Some(fixed_n(
                    (to_num(&seg_sell) / to_num(&seg_total)) * 100.0,
                    1,
                ));
            }
            // CD407 burst 流量簇
            {
                let mut best_buy = jz();
                let mut best_sell = jz();
                let mut best_total = jn(-1.0);
                let mut best_end_dt: Option<f64> = None;
                let mut i = exit_all_idx;
                while i < wave_ticks_all.len() {
                    let mut c_buy = jz();
                    let mut c_sell = jz();
                    let mut prev: Option<usize> = None;
                    let mut j = i;
                    while j < wave_ticks_all.len() {
                        let ti = wave_ticks_all[j];
                        let t = &ticks[ti];
                        if let Some(p) = prev {
                            let pdt = ticks[p].dt.unwrap_or(f64::NAN);
                            if t.dt.unwrap_or(f64::NAN) - pdt >= BURST_WAVE_TAIL_GAP_SEC {
                                break;
                            }
                        }
                        if t.is_buy {
                            c_buy = js_add(&c_buy, &t.bnb_or_zero());
                        } else {
                            c_sell = js_add(&c_sell, &t.bnb_or_zero());
                        }
                        prev = Some(ti);
                        j += 1;
                    }
                    let tot = js_add(&c_buy, &c_sell);
                    if js_gt(&tot, &best_total) {
                        best_total = tot;
                        best_buy = c_buy;
                        best_sell = c_sell;
                        best_end_dt = prev.and_then(|p| ticks[p].dt);
                    }
                    i = j;
                }
                if to_num(&best_total) > 0.0 {
                    burst_wave_seg_buy_bnb =
                        Some(to_fixed_val(&best_buy, 4, "_bestBuy")?);
                    burst_wave_seg_sell_bnb =
                        Some(to_fixed_val(&best_sell, 4, "_bestSell")?);
                    burst_wave_seg_sell_pct = Some(fixed_n(
                        (to_num(&best_sell) / to_num(&best_total)) * 100.0,
                        1,
                    ));
                    if let Some(be) = best_end_dt {
                        burst_sec_since_seg_end =
                            Some(ticks[last_wave_ti].dt.unwrap_or(f64::NAN) - be);
                    }
                }
            }
            // T143 背景活跃度
            if exit_all_idx > 0 {
                let pre_end = ticks[wave_ticks_all[exit_all_idx - 1]]
                    .dt
                    .unwrap_or(f64::NAN);
                let pre_start = pre_end - 60.0;
                let mut pn = 0.0f64;
                let mut pb = jz();
                let mut i = exit_all_idx;
                while i > 0 {
                    i -= 1;
                    let t = &ticks[wave_ticks_all[i]];
                    let d = t.dt.unwrap_or(f64::NAN);
                    if d < pre_start || d > pre_end {
                        break;
                    }
                    pn += 1.0;
                    pb = js_add(&pb, &t.bnb_or_zero());
                }
                burst_pre_seg_ticks_per_min = Some(pn);
                burst_pre_seg_bnb_per_min = Some(to_fixed_val(&pb, 4, "_pb")?);
            }
            // CD405 捆绑收割
            {
                let mut max_w = 0.0f64;
                let mut adj_sum = 0.0f64;
                let mut block_buys_b: IndexMap<MKey, (JsVal, IndexMap<String, JsVal>)> =
                    IndexMap::new();
                for &ti in zone.iter() {
                    let t = &ticks[ti];
                    if !t.is_buy || matches!(t.block, JsVal::Null | JsVal::Undefined) {
                        continue;
                    }
                    if !t.wallet.js_truthy() {
                        continue;
                    }
                    let bw = lower_of(&t.wallet);
                    if is_router_set_has(&bw) {
                        continue;
                    }
                    let key = mkey(&t.block);
                    let entry = block_buys_b
                        .entry(key)
                        .or_insert_with(|| (t.block.clone(), IndexMap::new()));
                    let prev = entry.1.get(&bw).cloned().unwrap_or_else(jz);
                    entry.1.insert(bw, js_add(&prev, &t.bnb_or_zero()));
                }
                let mut bl2: Vec<(JsVal, f64)> = block_buys_b
                    .values()
                    .map(|(block, per)| {
                        let n = per
                            .values()
                            .filter(|v| to_num(v) >= BURST_BUNDLE_WALLET_DUST_BNB)
                            .count() as f64;
                        (block.clone(), n)
                    })
                    .collect();
                bl2.sort_by(|a, b| cmp_diff(to_num(&a.0), to_num(&b.0)));
                for b in bl2.iter() {
                    if b.1 > max_w {
                        max_w = b.1;
                    }
                }
                for i in 1..bl2.len() {
                    if to_num(&bl2[i].0) - to_num(&bl2[i - 1].0) != 1.0 {
                        continue;
                    }
                    let s = bl2[i].1 + bl2[i - 1].1;
                    if s > adj_sum {
                        adj_sum = s;
                    }
                }
                burst_wave_bundle_max_wallets = Some(max_w);
                burst_wave_bundle_adj_pair_sum = Some(adj_sum);
            }
        }
    }

    // ── burst 尖刺族 ──
    let mut spike_pre_gap_sec: Option<f64> = None;
    let mut spike_cluster_split: Option<bool> = None;
    let mut spike_cluster_n: Option<f64> = None;
    let mut spike_cluster_span_sec: Option<f64> = None;
    let mut spike_cluster_buy_bnb: Option<f64> = None;
    let mut spike_buy_bnb: Option<f64> = None;
    let mut spike_buy_n: Option<f64> = None;
    let mut spike_wallets: Option<f64> = None;
    let mut spike_from_dt: Option<f64> = None;
    let mut spike_to_dt: Option<f64> = None;
    let mut spike_pos_pct: Option<f64> = None;
    let mut spike_buy_pct_in_burst: Option<f64> = None;
    let mut spike_pos_net_bnb: Option<f64> = None;
    let mut spike_hold_pct_all: Option<f64> = None;
    {
        let dt_ticks: Vec<usize> = ticks
            .iter()
            .enumerate()
            .filter(|(_, t)| t.dt.is_some())
            .map(|(i, _)| i)
            .collect();
        if dt_ticks.len() >= 2 {
            let mut max_gap = 0.0f64;
            let mut gap_idx: isize = -1;
            for i in 1..dt_ticks.len() {
                let g = ticks[dt_ticks[i]].dt.unwrap_or(f64::NAN)
                    - ticks[dt_ticks[i - 1]].dt.unwrap_or(f64::NAN);
                if g > max_gap {
                    max_gap = g;
                    gap_idx = i as isize;
                }
            }
            spike_pre_gap_sec = Some(max_gap);
            let split = max_gap >= SPIKE_CLUSTER_GAP_SEC;
            spike_cluster_split = Some(split);
            let cluster: Vec<usize> = if split {
                dt_ticks[(gap_idx as usize)..].to_vec()
            } else {
                dt_ticks.clone()
            };
            spike_cluster_n = Some(cluster.len() as f64);
            spike_cluster_span_sec = if !cluster.is_empty() {
                Some(
                    ticks[*cluster.last().unwrap_or(&cluster[0])]
                        .dt
                        .unwrap_or(f64::NAN)
                        - ticks[cluster[0]].dt.unwrap_or(f64::NAN),
                )
            } else {
                None
            };
            let cluster_buy_rows: Vec<usize> = cluster
                .iter()
                .copied()
                .filter(|&i| ticks[i].is_buy)
                .collect();
            let mut cluster_buy = jz();
            for &ti in cluster_buy_rows.iter() {
                cluster_buy = js_add(&cluster_buy, &ticks[ti].bnb_or_zero());
            }
            spike_cluster_buy_bnb = Some(to_fixed_val(&cluster_buy, 4, "clusterBuy")?);
            let mut pos_net_by_wallet: IndexMap<String, f64> = IndexMap::new();
            let mut denom_pos_net = 0.0f64;
            for e in wallets.iter() {
                let net = to_num(&js_or_zero(&e.buy_bnb)) - to_num(&js_or_zero(&e.sell_bnb));
                if net > 0.0 {
                    pos_net_by_wallet.insert(lower_of(&e.w), net);
                    denom_pos_net += net;
                }
            }
            if !cluster_buy_rows.is_empty() && to_num(&cluster_buy) > 0.0 {
                let mut buys = cluster_buy_rows.clone();
                buys.sort_by(|&a, &b| {
                    cmp_diff(
                        ticks[a].dt.unwrap_or(f64::NAN),
                        ticks[b].dt.unwrap_or(f64::NAN),
                    )
                });
                let mut j = 0usize;
                let mut cur_buy = jz();
                let mut cur_n = 0.0f64;
                let mut cur_w: IndexMap<String, f64> = IndexMap::new();
                struct SpikeBest {
                    buy: JsVal,
                    buy_n: f64,
                    wallet_n: f64,
                    from_dt: f64,
                    to_dt: f64,
                    wallets: IndexSet<String>,
                }
                let mut best: Option<SpikeBest> = None;
                for i in 0..buys.len() {
                    let ti = buys[i];
                    let t = &ticks[ti];
                    cur_buy = js_add(&cur_buy, &t.bnb_or_zero());
                    cur_n += 1.0;
                    let tdt = t.dt.unwrap_or(f64::NAN);
                    if t.wallet.js_truthy() {
                        let k = lower_of(&t.wallet);
                        *cur_w.entry(k).or_insert(0.0) += 1.0;
                    }
                    while tdt - ticks[buys[j]].dt.unwrap_or(f64::NAN) > SPIKE_SEC {
                        let ui = buys[j];
                        let u = &ticks[ui];
                        cur_buy =
                            JsVal::Number(to_num(&cur_buy) - to_num(&u.bnb_or_zero()));
                        cur_n -= 1.0;
                        if u.wallet.js_truthy() {
                            let k = lower_of(&u.wallet);
                            let n = cur_w.get(&k).copied().unwrap_or(1.0) - 1.0;
                            if n <= 0.0 {
                                cur_w.shift_remove(&k);
                            } else {
                                cur_w.insert(k, n);
                            }
                        }
                        j += 1;
                    }
                    let better = match &best {
                        None => true,
                        Some(b) => {
                            let rhs = js_add(&b.buy, &jn(1e-12));
                            if js_gt(&cur_buy, &rhs) {
                                true
                            } else {
                                js_abs(to_num(&cur_buy) - to_num(&b.buy)) <= 1e-12
                                    && (cur_w.len() as f64) > b.wallet_n
                            }
                        }
                    };
                    if better {
                        let mut ws: IndexSet<String> = IndexSet::new();
                        for k in cur_w.keys() {
                            ws.insert(k.clone());
                        }
                        best = Some(SpikeBest {
                            buy: cur_buy.clone(),
                            buy_n: cur_n,
                            wallet_n: cur_w.len() as f64,
                            from_dt: ticks[buys[j]].dt.unwrap_or(f64::NAN),
                            to_dt: tdt,
                            wallets: ws,
                        });
                    }
                }
                if let Some(b) = best {
                    let mut num_pos_net = 0.0f64;
                    for w in b.wallets.iter() {
                        num_pos_net += pos_net_by_wallet.get(w).copied().unwrap_or(0.0);
                    }
                    spike_buy_bnb = Some(to_fixed_val(&b.buy, 4, "best.buy")?);
                    spike_buy_n = Some(b.buy_n);
                    spike_wallets = Some(b.wallet_n);
                    spike_from_dt = Some(b.from_dt);
                    spike_to_dt = Some(b.to_dt);
                    spike_buy_pct_in_burst = Some(fixed_n(
                        (to_num(&b.buy) / to_num(&cluster_buy)) * 100.0,
                        1,
                    ));
                    spike_pos_net_bnb = Some(fixed_n(num_pos_net, 4));
                    spike_hold_pct_all = if denom_pos_net > 0.0 {
                        Some(fixed_n((num_pos_net / denom_pos_net) * 100.0, 1))
                    } else {
                        None
                    };
                    match spike_cluster_span_sec {
                        Some(span) if span > 0.0 => {
                            let first_dt = ticks[cluster[0]].dt.unwrap_or(f64::NAN);
                            let raw =
                                js_round(((b.from_dt - first_dt) / span) * 100.0);
                            spike_pos_pct =
                                Some(js_max_vals(&[0.0, js_min_vals(&[100.0, raw])]));
                        }
                        _ => {
                            spike_pos_pct = Some(0.0);
                        }
                    }
                }
            }
        }
    }

    // ── D3.58 断流重启段锚族 ──
    let mut post_stall_span_sec: Option<f64> = None;
    let mut post_stall_buy_bnb: Option<f64> = None;
    let mut post_stall_buyer_count: Option<f64> = None;
    let mut post_stall_fresh_buyer_pct: Option<f64> = None;
    let mut post_stall_equal_cluster_pct: Option<f64> = None;
    let mut post_stall_max_block_buy_pct: Option<f64> = None;
    {
        let dt_ticks2: Vec<usize> = ticks
            .iter()
            .enumerate()
            .filter(|(_, t)| t.dt.is_some())
            .map(|(i, _)| i)
            .collect();
        if dt_ticks2.len() >= 2 {
            let mut max_gap2 = 0.0f64;
            let mut gap_idx2: isize = -1;
            for i in 1..dt_ticks2.len() {
                let g = ticks[dt_ticks2[i]].dt.unwrap_or(f64::NAN)
                    - ticks[dt_ticks2[i - 1]].dt.unwrap_or(f64::NAN);
                if g > max_gap2 {
                    max_gap2 = g;
                    gap_idx2 = i as isize;
                }
            }
            if max_gap2 >= POST_STALL_GAP_SEC {
                let seg = &dt_ticks2[(gap_idx2 as usize)..];
                let pre = &dt_ticks2[..(gap_idx2 as usize)];
                post_stall_span_sec = Some(
                    ticks[*seg.last().unwrap_or(&seg[0])].dt.unwrap_or(f64::NAN)
                        - ticks[seg[0]].dt.unwrap_or(f64::NAN),
                );
                let seg_buys: Vec<usize> = seg
                    .iter()
                    .copied()
                    .filter(|&i| ticks[i].is_buy)
                    .collect();
                let mut seg_buy_sum = jz();
                for &ti in seg_buys.iter() {
                    seg_buy_sum = js_add(&seg_buy_sum, &ticks[ti].bnb_or_zero());
                }
                let seg_buy_bnb_rounded =
                    to_fixed_val(&seg_buy_sum, 4, "segBuys.reduce")?;
                post_stall_buy_bnb = Some(seg_buy_bnb_rounded);
                let mut seg_buyer_set: IndexSet<String> = IndexSet::new();
                for &ti in seg_buys.iter() {
                    if ticks[ti].wallet.js_truthy() {
                        seg_buyer_set.insert(lower_of(&ticks[ti].wallet));
                    }
                }
                post_stall_buyer_count = Some(seg_buyer_set.len() as f64);
                if !seg_buyer_set.is_empty() && seg_buy_bnb_rounded > 0.0 {
                    let mut pre_wallets: IndexSet<String> = IndexSet::new();
                    for &ti in pre.iter() {
                        if ticks[ti].wallet.js_truthy() {
                            pre_wallets.insert(lower_of(&ticks[ti].wallet));
                        }
                    }
                    let fresh = seg_buyer_set
                        .iter()
                        .filter(|w| !pre_wallets.contains(*w))
                        .count() as f64;
                    post_stall_fresh_buyer_pct = Some(fixed_n(
                        (fresh / seg_buyer_set.len() as f64) * 100.0,
                        1,
                    ));
                    let mut seg_block_buys: IndexMap<MKey, Vec<usize>> = IndexMap::new();
                    for &ti in seg_buys.iter() {
                        let t = &ticks[ti];
                        if matches!(t.block, JsVal::Null | JsVal::Undefined) {
                            continue;
                        }
                        seg_block_buys.entry(mkey(&t.block)).or_default().push(ti);
                    }
                    let mut cluster_bnb = jz();
                    let mut max_blk_bnb = jz();
                    for (_, arr) in seg_block_buys.iter() {
                        let mut blk_bnb = jz();
                        for &ti in arr.iter() {
                            blk_bnb = js_add(&blk_bnb, &ticks[ti].bnb_or_zero());
                        }
                        if js_gt(&blk_bnb, &max_blk_bnb) {
                            max_blk_bnb = blk_bnb.clone();
                        }
                        let mut buckets: IndexMap<String, Vec<usize>> = IndexMap::new();
                        for &ti in arr.iter() {
                            let t = &ticks[ti];
                            if matches!(t.wallet, JsVal::Null | JsVal::Undefined) {
                                continue;
                            }
                            let bnb = t.bnb_or_zero();
                            if to_num(&bnb) < EQUAL_AMOUNT_MIN_BNB {
                                continue;
                            }
                            let k = to_fixed_str_of(&bnb, 4);
                            buckets.entry(k).or_default().push(ti);
                        }
                        for (_, a) in buckets.iter() {
                            let mut ws: IndexSet<MKey> = IndexSet::new();
                            for &ti in a.iter() {
                                ws.insert(ticks[ti].wallet_key());
                            }
                            if ws.len() >= EXACT_EQUAL_BLOCK_MIN_WALLETS {
                                for &ti in a.iter() {
                                    cluster_bnb =
                                        js_add(&cluster_bnb, &ticks[ti].bnb_or_zero());
                                }
                            }
                        }
                    }
                    post_stall_equal_cluster_pct = Some(fixed_n(
                        (to_num(&cluster_bnb) / seg_buy_bnb_rounded) * 100.0,
                        1,
                    ));
                    post_stall_max_block_buy_pct = Some(fixed_n(
                        (to_num(&max_blk_bnb) / seg_buy_bnb_rounded) * 100.0,
                        1,
                    ));
                }
            }
        }
    }

    // ── 协同买入参考四键 ──
    let mut max_block_buy_count = 0.0f64;
    let mut max_block_buy_pct: Option<f64> = None;
    let mut max_block_pre_gap_sec: Option<f64> = None;
    let mut same_amount_wallet_pct: Option<f64> = None;
    {
        struct BuyBlock {
            block: JsVal,
            n: f64,
            bnb: JsVal,
            first_dt: Option<f64>,
        }
        let mut buy_blocks: IndexMap<MKey, BuyBlock> = IndexMap::new();
        let mut buy_wallets: IndexSet<String> = IndexSet::new();
        let mut amt_buckets: IndexMap<String, IndexSet<String>> = IndexMap::new();
        for t in ticks.iter() {
            if !t.is_buy {
                continue;
            }
            let wl = if t.wallet.js_truthy() {
                Some(lower_of(&t.wallet))
            } else {
                None
            };
            if let Some(w) = &wl {
                buy_wallets.insert(w.clone());
            }
            if !is_nullish(&t.bnb) {
                let k = to_fixed_str_of(&t.bnb, 4);
                let set = amt_buckets.entry(k).or_default();
                if let Some(w) = &wl {
                    set.insert(w.clone());
                }
            }
            if matches!(t.block, JsVal::Null | JsVal::Undefined) {
                continue;
            }
            let key = mkey(&t.block);
            let o = buy_blocks.entry(key).or_insert_with(|| BuyBlock {
                block: t.block.clone(),
                n: 0.0,
                bnb: jz(),
                first_dt: t.dt,
            });
            o.n += 1.0;
            o.bnb = js_add(&o.bnb, &t.bnb_or_zero());
        }
        if !buy_blocks.is_empty() {
            let mut max_key: Option<MKey> = None;
            let mut max_n = 0.0f64;
            let mut max_bnb = jz();
            let mut has_max = false;
            for (k, o) in buy_blocks.iter() {
                let better = !has_max
                    || o.n > max_n
                    || (o.n == max_n && js_gt(&o.bnb, &max_bnb));
                if better {
                    has_max = true;
                    max_key = Some(k.clone());
                    max_n = o.n;
                    max_bnb = o.bnb.clone();
                }
            }
            max_block_buy_count = max_n;
            max_block_buy_pct = if to_num(tb) > 0.0 {
                Some(fixed_n((to_num(&max_bnb) / to_num(tb)) * 100.0, 1))
            } else {
                None
            };
            let mut ordered: Vec<(MKey, f64)> = buy_blocks
                .iter()
                .map(|(k, o)| (k.clone(), to_num(&o.block)))
                .collect();
            ordered.sort_by(|a, b| cmp_diff(a.1, b.1));
            if let Some(mk) = max_key {
                if let Some(pos) = ordered.iter().position(|(k, _)| *k == mk) {
                    if pos > 0 {
                        let prev_key = &ordered[pos - 1].0;
                        let max_first = buy_blocks.get(&mk).and_then(|o| o.first_dt);
                        let prev_first =
                            buy_blocks.get(prev_key).and_then(|o| o.first_dt);
                        if let (Some(a), Some(b)) = (max_first, prev_first) {
                            max_block_pre_gap_sec =
                                Some(js_max_vals(&[0.0, a - b]));
                        }
                    }
                }
            }
        }
        if !buy_wallets.is_empty() {
            let mut top_n = 0.0f64;
            for s in amt_buckets.values() {
                if s.len() as f64 > top_n {
                    top_n = s.len() as f64;
                }
            }
            same_amount_wallet_pct = Some(fixed_n(
                (top_n / buy_wallets.len() as f64) * 100.0,
                1,
            ));
        }
    }

    // ── holdings 补腿 / creatorPeakHoldSupplyPct / holdingsProfile ──
    let creator_addr: Option<String> = {
        let tm_truthy = snap.token_meta.js_truthy();
        let ca = if tm_truthy {
            prop(&snap.token_meta, "creatorAddress")
        } else {
            JsVal::Undefined
        };
        if ca.js_truthy() {
            Some(js_lowercase(&str_of(&ca)))
        } else {
            None
        }
    };
    let mut creator_peak_hold_supply_pct: Option<f64> = None;
    let mut creator_wallet: Option<String> = None;
    let mut creator_buy_bnb = jz();
    let mut creator_buy_n = 0.0f64;
    let mut creator_sell_bnb = jz();
    let mut creator_sell_n = 0.0f64;
    if let Some(ca) = &creator_addr {
        let mut net = jz();
        let mut peak = jz();
        let mut saw_buy = false;
        let mut tok_missing = false;
        for t in ticks.iter() {
            let w = if t.wallet.js_truthy() {
                Some(lower_of(&t.wallet))
            } else {
                None
            };
            let hit = match &w {
                Some(ws) if ws == ca => true,
                _ => val_eq_str(&t.tr, ca) || val_eq_str(&t.se, ca),
            };
            if !hit {
                continue;
            }
            creator_wallet = Some(ca.clone());
            if t.is_buy {
                creator_buy_bnb = js_add(&creator_buy_bnb, &t.bnb_or_zero());
                creator_buy_n += 1.0;
            } else {
                creator_sell_bnb = js_add(&creator_sell_bnb, &t.bnb_or_zero());
                creator_sell_n += 1.0;
            }
            if is_nullish(&t.tok) {
                tok_missing = true;
                break;
            }
            if t.is_buy {
                saw_buy = true;
                net = js_add(&net, &t.tok);
            } else {
                net = JsVal::Number(to_num(&net) - to_num(&t.tok));
            }
            if js_gt(&net, &peak) {
                peak = net.clone();
            }
        }
        if !tok_missing && saw_buy && to_num(&peak) > 0.0 {
            if let Some(tsup) = total_supply {
                creator_peak_hold_supply_pct =
                    Some(fixed_n((to_num(&peak) / tsup) * 100.0, 2));
            }
        }
    }
    let holdings_profile: Vec<JsVal> = pos_sorted
        .iter()
        .take(3)
        .map(|(k, wval, net_tok)| {
            let we = wallet_of_idx
                .get(k)
                .and_then(|&i| wallets.get(i));
            let supply_pct = match total_supply {
                Some(tsup) => jn((*net_tok / tsup) * 100.0),
                None => JsVal::Null,
            };
            let circ_pct = if pos_tok_total > 0.0 {
                jn((*net_tok / pos_tok_total) * 100.0)
            } else {
                JsVal::Null
            };
            let opt_dt = |d: Option<f64>| -> JsVal {
                match d {
                    Some(v) => jn(v),
                    None => JsVal::Null,
                }
            };
            JsVal::object_from(vec![
                ("w".to_string(), wval.clone()),
                ("netTok".to_string(), jn(*net_tok)),
                ("supplyPct".to_string(), supply_pct),
                ("circPct".to_string(), circ_pct),
                (
                    "buyBnb".to_string(),
                    we.map(|e| js_or_zero(&e.buy_bnb)).unwrap_or_else(jz),
                ),
                (
                    "buyN".to_string(),
                    jn(we.map(|e| e.buy_n).unwrap_or(0.0)),
                ),
                (
                    "sellBnb".to_string(),
                    we.map(|e| js_or_zero(&e.sell_bnb)).unwrap_or_else(jz),
                ),
                (
                    "sellN".to_string(),
                    jn(we.map(|e| e.sell_n).unwrap_or(0.0)),
                ),
                (
                    "firstBuyDt".to_string(),
                    opt_dt(we.and_then(|e| e.first_buy_dt)),
                ),
                (
                    "firstSellDt".to_string(),
                    opt_dt(we.and_then(|e| e.first_sell_dt)),
                ),
                (
                    "firstBuyBlock".to_string(),
                    first_buy_block_of
                        .get(k)
                        .cloned()
                        .unwrap_or(JsVal::Null),
                ),
            ])
        })
        .collect();

    // ── 簇占在场流通两锚 ──
    let hold_tok_circ_pct_of = |member_set: &IndexSet<MKey>| -> Option<f64> {
        if member_set.is_empty() || pos_tok_total <= 0.0 {
            return None;
        }
        let mut m = 0.0f64;
        for w in member_set.iter() {
            m += pos_net_tok.get(w).copied().unwrap_or(0.0);
        }
        Some((m / pos_tok_total) * 100.0)
    };
    let same_block_hold_circ_pct = hold_tok_circ_pct_of(&sb_members);
    let equal_band_hold_circ_pct = hold_tok_circ_pct_of(&eq_members);

    // ── 簇闭环锚 ──
    let mut cluster_round_trip_pct: Option<f64> = None;
    let mut cluster_round_trip_sell_pct: Option<f64> = None;
    let mut cluster_round_trip_blocks = 0.0f64;
    let mut cluster_round_trips: Vec<JsVal> = Vec::new();
    if !bundle_members.is_empty() {
        struct RtCluster {
            kind: &'static str,
            label: String,
            members: IndexSet<MKey>,
            first_dt: Option<f64>,
        }
        let mut rt_clusters: Vec<RtCluster> = Vec::new();
        for (_, arr) in block_buys.iter() {
            if arr.len() < SAME_BLOCK_CLUSTER_MIN {
                continue;
            }
            let mut ws: IndexSet<MKey> = IndexSet::new();
            for &i in arr.iter() {
                if ticks[i].wallet.js_truthy() {
                    ws.insert(ticks[i].wallet_key());
                }
            }
            rt_clusters.push(RtCluster {
                kind: "same_block",
                label: format!("块{}", str_of(&ticks[arr[0]].block)),
                members: ws,
                first_dt: ticks[arr[0]].dt,
            });
        }
        for (k, a) in even_buckets.values() {
            let mut ws: IndexSet<MKey> = IndexSet::new();
            for &i in a.iter() {
                if ticks[i].wallet.js_truthy() {
                    ws.insert(ticks[i].wallet_key());
                }
            }
            if ws.len() < SAME_BLOCK_CLUSTER_MIN {
                continue;
            }
            rt_clusters.push(RtCluster {
                kind: "equal",
                label: format!("{}×{}", to_fixed_str(*k / EQUAL_AMOUNT_ROUND, 4), ws.len()),
                members: ws,
                first_dt: ticks[a[0]].dt,
            });
        }
        let mut member_sells: IndexMap<MKey, Vec<usize>> = IndexMap::new();
        for (i, t) in ticks.iter().enumerate() {
            if t.is_buy || !t.wallet.js_truthy() {
                continue;
            }
            let k = t.wallet_key();
            if !bundle_members.contains(&k) {
                continue;
            }
            member_sells.entry(k).or_default().push(i);
        }
        let mut counted: IndexMap<usize, JsVal> = IndexMap::new();
        let mut counted_blocks: IndexSet<MKey> = IndexSet::new();
        struct RtTripVal {
            sort_key: f64,
            js: JsVal,
        }
        let mut trip_vals: Vec<RtTripVal> = Vec::new();
        for c in rt_clusters.iter() {
            let mut sell_blocks: IndexMap<MKey, Vec<usize>> = IndexMap::new();
            for w in c.members.iter() {
                let fb = match first_buy_block_of.get(w) {
                    Some(v) if !is_nullish(v) => v.clone(),
                    _ => continue,
                };
                if let Some(sells) = member_sells.get(w) {
                    for &si in sells.iter() {
                        let s = &ticks[si];
                        if matches!(s.block, JsVal::Null | JsVal::Undefined) {
                            continue;
                        }
                        if js_lt(&s.block, &fb) {
                            continue;
                        }
                        sell_blocks
                            .entry(mkey(&s.block))
                            .or_default()
                            .push(si);
                    }
                }
            }
            struct BlockSell {
                block: JsVal,
                dt: Option<f64>,
                n: usize,
                sell_bnb: JsVal,
            }
            let mut blocks: Vec<BlockSell> = Vec::new();
            for (_, a) in sell_blocks.iter() {
                let mut ws: IndexSet<MKey> = IndexSet::new();
                for &si in a.iter() {
                    ws.insert(ticks[si].wallet_key());
                }
                if ws.len() < 2 {
                    continue;
                }
                let mut sb = jz();
                for &si in a.iter() {
                    sb = js_add(&sb, &ticks[si].bnb_or_zero());
                }
                blocks.push(BlockSell {
                    block: ticks[a[0]].block.clone(),
                    dt: ticks[a[0]].dt,
                    n: a.len(),
                    sell_bnb: sb,
                });
            }
            blocks.sort_by(|a, b| cmp_diff(to_num(&a.block), to_num(&b.block)));
            if blocks.is_empty() {
                continue;
            }
            let mut buy_bnb = jz();
            for w in c.members.iter() {
                let v = buy_of.get(w).cloned().unwrap_or_else(jz);
                buy_bnb = js_add(&buy_bnb, &js_or_zero(&v));
            }
            let mut sell_bnb = jz();
            for b in blocks.iter() {
                sell_bnb = js_add(&sell_bnb, &b.sell_bnb);
            }
            let buy_rounded = to_fixed_val(&buy_bnb, 4, "buyBnb")?;
            let sell_rounded = to_fixed_val(&sell_bnb, 4, "sellBnb")?;
            let mut blocks_js: Vec<JsVal> = Vec::new();
            for b in blocks.iter() {
                let b_rounded = to_fixed_val(&b.sell_bnb, 4, "b.sellBnb")?;
                blocks_js.push(JsVal::object_from(vec![
                    ("block".to_string(), b.block.clone()),
                    (
                        "dt".to_string(),
                        match b.dt {
                            Some(v) => jn(v),
                            None => JsVal::Null,
                        },
                    ),
                    ("n".to_string(), jn(b.n as f64)),
                    ("sellBnb".to_string(), jn(b_rounded)),
                ]));
            }
            let trip_js = JsVal::object_from(vec![
                ("kind".to_string(), JsVal::str(c.kind)),
                ("label".to_string(), JsVal::String(c.label.clone())),
                ("wallets".to_string(), jn(c.members.len() as f64)),
                (
                    "firstDt".to_string(),
                    match c.first_dt {
                        Some(v) => jn(v),
                        None => JsVal::Null,
                    },
                ),
                ("buyBnb".to_string(), jn(buy_rounded)),
                ("sellBnb".to_string(), jn(sell_rounded)),
                ("blocks".to_string(), JsVal::array(blocks_js)),
            ]);
            trip_vals.push(RtTripVal {
                sort_key: sell_rounded,
                js: trip_js,
            });
            for b in blocks.iter() {
                counted_blocks.insert(mkey(&b.block));
                if let Some(list) = sell_blocks.get(&mkey(&b.block)) {
                    for &si in list.iter() {
                        counted.insert(ticks[si].i, ticks[si].bnb_or_zero());
                    }
                }
            }
        }
        trip_vals.sort_by(|a, b| cmp_diff_desc(a.sort_key, b.sort_key));
        trip_vals.truncate(5);
        cluster_round_trips = trip_vals.into_iter().map(|x| x.js).collect();
        cluster_round_trip_blocks = counted_blocks.len() as f64;
        if !counted.is_empty() {
            let mut rt_bnb = jz();
            for v in counted.values() {
                rt_bnb = js_add(&rt_bnb, v);
            }
            let denom_buy = sum_buy_of(&bundle_members);
            cluster_round_trip_pct = if to_num(&denom_buy) > 0.0 {
                Some(fixed_n(
                    (to_num(&rt_bnb) / to_num(&denom_buy)) * 100.0,
                    1,
                ))
            } else {
                None
            };
            cluster_round_trip_sell_pct = if to_num(ts) > 0.0 {
                Some(fixed_n((to_num(&rt_bnb) / to_num(ts)) * 100.0, 1))
            } else {
                None
            };
        } else {
            cluster_round_trip_pct = Some(0.0);
        }
    }

    // ── 价格拱 ──
    let mut first: Option<JsVal> = None;
    let mut ath: Option<JsVal> = None;
    let mut ath_dt: Option<f64> = None;
    let mut last: Option<JsVal> = None;
    for t in ticks.iter() {
        if t.outlier || is_nullish(&t.price_bnb) {
            continue;
        }
        if first.is_none() {
            first = Some(t.price_bnb.clone());
        }
        let set_ath = match &ath {
            None => true,
            Some(a) => js_gt(&t.price_bnb, a),
        };
        if set_ath {
            ath = Some(t.price_bnb.clone());
            ath_dt = t.dt;
        }
        last = Some(t.price_bnb.clone());
    }
    let price_arc = match (&first, &ath, &last) {
        (Some(f), Some(a), Some(l)) => JsVal::object_from(vec![
            ("first".to_string(), f.clone()),
            ("ath".to_string(), a.clone()),
            (
                "athDt".to_string(),
                match ath_dt {
                    Some(v) => jn(v),
                    None => JsVal::Null,
                },
            ),
            ("last".to_string(), l.clone()),
        ]),
        _ => JsVal::Null,
    };

    // ── T205 阶段前提锚 ──
    let mut ath_vs_launch_pct: Option<f64> = None;
    {
        let mut min_rel_stage = jz();
        for t in ticks.iter() {
            if !t.outlier
                && to_num(&t.price_bnb) > 0.0
                && (strict_eq(&min_rel_stage, &jz()) || js_lt(&t.price_bnb, &min_rel_stage))
            {
                min_rel_stage = t.price_bnb.clone();
            }
        }
        let tm_truthy = snap.token_meta.js_truthy();
        let per = if tm_truthy {
            prop(&snap.token_meta, "launchPriceBnb")
        } else {
            JsVal::Undefined
        };
        let const_stage = if to_num(&per) > 0.0 {
            per
        } else {
            let platform = if tm_truthy {
                prop(&snap.token_meta, "platform")
            } else {
                JsVal::Null
            };
            resolve_launch_js(&platform, &JsVal::Null)
        };
        let launch_stage =
            if !matches!(const_stage, JsVal::Null) && to_num(&const_stage) > 0.0 {
                floor_launch_js(&const_stage, &min_rel_stage)
            } else {
                JsVal::Null
            };
        if !matches!(launch_stage, JsVal::Null)
            && to_num(&launch_stage) > 0.0
            && matches!(&ath, Some(a) if to_num(a) > 0.0)
        {
            if let Some(a) = &ath {
                ath_vs_launch_pct = Some(fixed_n(
                    ((to_num(a) / to_num(&launch_stage)) - 1.0) * 100.0,
                    1,
                ));
            }
        }
    }

    // ── pump 数值锚族 ──
    let mut pump_stable_points: Option<f64> = None;
    let mut pump_stable_span_sec: Option<f64> = None;
    let mut pump_stable_r2: Option<f64> = None;
    let mut pump_stable_slope_pct_per_min: Option<f64> = None;
    let mut pump_rise_per_buy_bnb: Option<f64> = None;
    let mut pump_sell_tick_count_pct: Option<f64> = None;
    {
        let mut rel_pump: Vec<(f64, f64)> = Vec::new();
        for t in ticks.iter() {
            if t.outlier || is_nullish(&t.price_bnb) {
                continue;
            }
            let dt = match t.dt {
                Some(v) => v,
                None => continue,
            };
            if !(to_num(&t.price_bnb) > 0.0) {
                continue;
            }
            rel_pump.push((dt, js_log(to_num(&t.price_bnb))));
        }
        if rel_pump.len() >= PUMP_STABLE_MIN_POINTS {
            struct PumpBest {
                points: f64,
                span: f64,
                r2: f64,
                slope: f64,
            }
            let mut best: Option<PumpBest> = None;
            for i in 0..rel_pump.len() {
                let mut n = 0.0f64;
                let mut sx = 0.0f64;
                let mut sy = 0.0f64;
                let mut sxx = 0.0f64;
                let mut syy = 0.0f64;
                let mut sxy = 0.0f64;
                for j in i..rel_pump.len() {
                    let x = rel_pump[j].0 - rel_pump[i].0;
                    let y = rel_pump[j].1;
                    n += 1.0;
                    sx += x;
                    sy += y;
                    sxx += x * x;
                    syy += y * y;
                    sxy += x * y;
                    if n < 3.0 {
                        continue;
                    }
                    let dx = n * sxx - sx * sx;
                    let dy = n * syy - sy * sy;
                    if dx <= 0.0 || dy <= 0.0 {
                        continue;
                    }
                    let num = n * sxy - sx * sy;
                    let r2 = js_pow(num, 2.0) / (dx * dy);
                    if r2 >= PUMP_STABLE_R2 {
                        let span = rel_pump[j].0 - rel_pump[i].0;
                        let better = match &best {
                            None => true,
                            Some(b) => span > b.span,
                        };
                        if better {
                            best = Some(PumpBest {
                                points: n,
                                span,
                                r2,
                                slope: num / dx,
                            });
                        }
                    }
                }
            }
            pump_stable_points = Some(best.as_ref().map(|b| b.points).unwrap_or(0.0));
            pump_stable_span_sec = Some(best.as_ref().map(|b| b.span).unwrap_or(0.0));
            if let Some(b) = &best {
                pump_stable_r2 = Some(fixed_n(b.r2, 3));
                pump_stable_slope_pct_per_min = Some(fixed_n(b.slope * 60.0 * 100.0, 2));
            }
            let log_rise =
                rel_pump[rel_pump.len() - 1].1 - rel_pump[0].1;
            let max_buy = js_max_vals(&[to_num(tb), 0.001]);
            pump_rise_per_buy_bnb = Some(fixed_n(log_rise / max_buy, 2));
            pump_sell_tick_count_pct = Some(fixed_n(
                (sell_n / ticks.len() as f64) * 100.0,
                1,
            ));
        }
    }

    // ── CD400 贴锚组织性砸出零承接锚族 ──
    let mut near_dump_qual_blocks: Option<f64> = None;
    let mut near_dump_min_absorb_bnb: Option<f64> = None;
    let mut near_dump_worst_sellers: Option<f64> = None;
    let mut near_dump_worst_sell_bnb: Option<f64> = None;
    let mut near_dump_worst_sec_to_anchor: Option<f64> = None;
    let mut near_dump_worst_same_blk_buy_bnb: Option<f64> = None;
    {
        let mut anchor_dt: Option<f64> = None;
        for i in (0..ticks.len()).rev() {
            if let Some(d) = ticks[i].dt {
                anchor_dt = Some(d);
                break;
            }
        }
        #[derive(Clone)]
        struct BlockAgg {
            block: JsVal,
            last_dt: Option<f64>,
            sell_bnb: JsVal,
            buy_bnb: JsVal,
            sellers: IndexSet<String>,
        }
        let mut block_agg: IndexMap<MKey, BlockAgg> = IndexMap::new();
        if anchor_dt.is_some() {
            for t in ticks.iter() {
                if matches!(t.block, JsVal::Null | JsVal::Undefined) {
                    continue;
                }
                if !t.wallet.js_truthy() {
                    continue;
                }
                let w = lower_of(&t.wallet);
                if is_router_set_has(&w) {
                    continue;
                }
                let b = block_agg.entry(mkey(&t.block)).or_insert_with(|| BlockAgg {
                    block: t.block.clone(),
                    last_dt: None,
                    sell_bnb: jz(),
                    buy_bnb: jz(),
                    sellers: IndexSet::new(),
                });
                if t.is_buy {
                    b.buy_bnb = js_add(&b.buy_bnb, &t.bnb_or_zero());
                } else {
                    b.sell_bnb = js_add(&b.sell_bnb, &t.bnb_or_zero());
                    b.sellers.insert(w);
                }
                if let Some(d) = t.dt {
                    match b.last_dt {
                        None => b.last_dt = Some(d),
                        Some(prev) => {
                            if d > prev {
                                b.last_dt = Some(d);
                            }
                        }
                    }
                }
            }
        }
        if !block_agg.is_empty() {
            let mut bl: Vec<BlockAgg> = block_agg.values().cloned().collect();
            bl.sort_by(|a, b| cmp_diff(to_num(&a.block), to_num(&b.block)));
            let mut suffix: Vec<JsVal> = vec![jz(); bl.len() + 1];
            for i in (0..bl.len()).rev() {
                suffix[i] = js_add(&suffix[i + 1], &bl[i].buy_bnb);
            }
            let anchor_val = anchor_dt.unwrap_or(f64::NAN);
            let mut qual_n = 0.0f64;
            let mut worst: Option<(BlockAgg, f64)> = None;
            for i in 0..bl.len() {
                let b = &bl[i];
                if b.sellers.len() < NEAR_DUMP_MIN_SELLERS {
                    continue;
                }
                if to_num(&b.sell_bnb) < NEAR_DUMP_MIN_SELL_BNB {
                    continue;
                }
                if b.last_dt.is_none() || anchor_val - b.last_dt.unwrap_or(f64::NAN) > NEAR_DUMP_NEAR_SEC {
                    continue;
                }
                qual_n += 1.0;
                let absorb = to_fixed_val(&suffix[i + 1], 4, "_suffix[i + 1]")?;
                let better = match &worst {
                    None => true,
                    Some((_, w)) => absorb < *w,
                };
                if better {
                    worst = Some((b.clone(), absorb));
                }
            }
            if qual_n > 0.0 {
                if let Some((w, absorb)) = worst {
                    near_dump_qual_blocks = Some(qual_n);
                    near_dump_min_absorb_bnb = Some(absorb);
                    near_dump_worst_sellers = Some(w.sellers.len() as f64);
                    near_dump_worst_sell_bnb =
                        Some(to_fixed_val(&w.sell_bnb, 4, "_worst.sellBnb")?);
                    near_dump_worst_sec_to_anchor =
                        Some(anchor_val - w.last_dt.unwrap_or(f64::NAN));
                    near_dump_worst_same_blk_buy_bnb =
                        Some(to_fixed_val(&w.buy_bnb, 4, "_worst.buyBnb")?);
                }
            }
        }
    }

    // ── output (exact JS key order) ──
    fn push_opt(out: &mut Vec<(String, JsVal)>, k: &str, v: Option<f64>) {
        out.push((
            k.to_string(),
            match v {
                Some(x) => JsVal::Number(x),
                None => JsVal::Null,
            },
        ));
    }
    let mut out: Vec<(String, JsVal)> = Vec::with_capacity(190);
    macro_rules! pn {
        ($k:expr, $v:expr $(,)?) => {
            push_opt(&mut out, $k, $v)
        };
    }
    out.push(("totalBuyBnb".to_string(), total_buy_bnb.clone()));
    out.push(("totalSellBnb".to_string(), total_sell_bnb.clone()));
    out.push(("buyN".to_string(), jn(buy_n)));
    out.push(("sellN".to_string(), jn(sell_n)));
    out.push(("walletCount".to_string(), jn(wallets.len() as f64)));
    pn!("top1BuyPct", top1_buy_pct);
    pn!("top2BuyPct", top2_buy_pct);
    pn!("routerPct", router_pct);
    out.push(("routerBuyN".to_string(), jn(router_buy_n)));
    pn!("routerEntryBuyPct", router_entry_buy_pct);
    out.push((
        "unresolvedSenderTickCount".to_string(),
        jn(unresolved_sender_tick_count),
    ));
    out.push((
        "churn60sWalletCount".to_string(),
        jn(churn60s_wallet_count),
    ));
    out.push((
        "sameBlockClusters".to_string(),
        JsVal::array(same_block_clusters),
    ));
    out.push((
        "equalClusters".to_string(),
        JsVal::array(equal_clusters),
    ));
    pn!("sameBlockHoldPct", same_block_hold_pct);
    pn!("equalBandHoldPct", equal_band_hold_pct);
    pn!("bundleBuyPct", bundle_buy_pct);
    pn!("washPairCount", wash_pair_count);
    pn!("washPairSellPct", wash_pair_sell_pct);
    pn!("washPairBuyPct", wash_pair_buy_pct);
    pn!("top1HoldSupplyPct", top1_hold_supply_pct);
    pn!("top1HoldCircPct", top1_hold_circ_pct);
    pn!("top2HoldSupplyPct", top2_hold_supply_pct);
    pn!("top1Top2HoldSupplyPct", top1_top2_hold_supply_pct);
    pn!("top1Top2FirstBuyGapSec", top1_top2_first_buy_gap_sec);
    out.push(("posHolderCount".to_string(), jn(pos_holder_count)));
    pn!("top1Top2HoldCircPct", top1_top2_hold_circ_pct);
    pn!("top3HoldCircPct", top3_hold_circ_pct);
    pn!("holderHHI", holder_hhi);
    pn!("holderHHIEntities", holder_hhi_entities);
    pn!("circSupplyPct", circ_supply_pct);
    pn!("clusterHoldSupplyPct", cluster_hold_supply_pct);
    pn!("t1PlusClusterSupplyPct", t1_plus_cluster_supply_pct);
    out.push((
        "holdingsProfile".to_string(),
        JsVal::array(holdings_profile),
    ));
    pn!("sameBlockHoldCircPct", same_block_hold_circ_pct);
    pn!("equalBandHoldCircPct", equal_band_hold_circ_pct);
    pn!("clusterRoundTripPct", cluster_round_trip_pct);
    pn!("clusterRoundTripSellPct", cluster_round_trip_sell_pct);
    out.push((
        "clusterRoundTripBlocks".to_string(),
        jn(cluster_round_trip_blocks),
    ));
    out.push((
        "clusterRoundTrips".to_string(),
        JsVal::array(cluster_round_trips),
    ));
    pn!("famousHoldPct", famous_hold_pct);
    pn!("famousTop1Pct", famous_top1_pct);
    pn!("famousFollowerPct", famous_follower_pct);
    pn!("famousDominancePct", famous_dominance_pct);
    out.push((
        "famousDominanceLevel".to_string(),
        match famous_dominance_level {
            Some(s) => JsVal::str(s),
            None => JsVal::Null,
        },
    ));
    pn!("famousFollowerTop3Pct", famous_follower_top3_pct);
    pn!("famousGroupBuyPct", famous_group_buy_pct);
    pn!("ticksPerMin", ticks_per_min);
    pn!("avgTradeBnb", avg_trade_bnb);
    pn!("maxGapSec", max_gap_sec);
    pn!("idlePct", idle_pct);
    pn!("spanSec", span_sec);
    pn!("tickCount", tick_count);
    pn!("buyMedianBnb", buy_median_bnb);
    pn!("throughputBnbPerMin", throughput_bnb_per_min);
    pn!("maxDrawdownPct", max_drawdown_pct);
    pn!("pumpDumpPumps", pump_dump_pumps);
    pn!("pumpDumpDumps", pump_dump_dumps);
    pn!("nearSegTickN", near_seg_tick_n);
    pn!("nearSegTicksPerMin", near_seg_ticks_per_min);
    pn!("nearSegBuyMedianBnb", near_seg_buy_median_bnb);
    pn!("nearSegBnbPerMin", near_seg_bnb_per_min);
    pn!("nearSegMaxGapSec", near_seg_max_gap_sec);
    pn!("nearSegBuyN", near_seg_buy_n);
    pn!("nearSegSellN", near_seg_sell_n);
    pn!("nearSegBuyBnb", near_seg_buy_bnb);
    pn!("nearSegSellBnb", near_seg_sell_bnb);
    pn!("nearTail10TickN", near_tail10_tick_n);
    pn!("nearTail10BnbPerMin", near_tail10_bnb_per_min);
    pn!("nearPre20BnbPerMin", near_pre20_bnb_per_min);
    pn!("nearTail5TickN", near_tail5_tick_n);
    pn!("nearTail5BuyN", near_tail5_buy_n);
    pn!("nearTail5BuyBnb", near_tail5_buy_bnb);
    pn!("nearTail10SellWallets", near_tail10_sell_wallets);
    pn!("nearTail10BuyN", near_tail10_buy_n);
    pn!("nearTail10BuyBnb", near_tail10_buy_bnb);
    pn!(
        "actWeightedThroughputBnbPerMin",
        act_weighted_throughput_bnb_per_min,
    );
    pn!("nearPre10GapSec", near_pre10_gap_sec);
    pn!("nearPre10Wallets", near_pre10_wallets);
    pn!("burstWaveBuyBnb", burst_wave_buy_bnb);
    pn!("burstWaveWallets", burst_wave_wallets);
    pn!("burstWaveStartVsLaunchPct", burst_wave_start_vs_launch_pct);
    pn!("burstExitVsLaunchPct", burst_exit_vs_launch_pct);
    pn!("burstLastGapSec", burst_last_gap_sec);
    pn!("burstExitWaveFromDt", burst_exit_wave_from_dt);
    pn!("burstExitWaveEndDt", burst_exit_wave_end_dt);
    pn!("burstExitWaveBuyBnb", burst_exit_wave_buy_bnb);
    pn!("burstExitWaveWallets", burst_exit_wave_wallets);
    pn!("burstSecSinceWaveEnd", burst_sec_since_wave_end);
    pn!("burstWaveWalletNetBnb", burst_wave_wallet_net_bnb);
    pn!("burstWaveSellBackPct", burst_wave_sell_back_pct);
    pn!("burstWaveNetBnb", burst_wave_net_bnb);
    pn!("burstWaveWalletAvgBnb", burst_wave_wallet_avg_bnb);
    pn!("burstWaveWalletMedianBnb", burst_wave_wallet_median_bnb);
    pn!("burstExitSegBuyBnb", burst_exit_seg_buy_bnb);
    pn!("burstExitSegSellBnb", burst_exit_seg_sell_bnb);
    pn!("burstExitSegSellPct", burst_exit_seg_sell_pct);
    pn!("burstWaveSegBuyBnb", burst_wave_seg_buy_bnb);
    pn!("burstWaveSegSellBnb", burst_wave_seg_sell_bnb);
    pn!("burstWaveSegSellPct", burst_wave_seg_sell_pct);
    pn!("burstSecSinceSegEnd", burst_sec_since_seg_end);
    pn!("burstPreSegTicksPerMin", burst_pre_seg_ticks_per_min);
    pn!("burstPreSegBnbPerMin", burst_pre_seg_bnb_per_min);
    pn!("burstWaveBundleMaxWallets", burst_wave_bundle_max_wallets);
    pn!("burstWaveBundleAdjPairSum", burst_wave_bundle_adj_pair_sum);
    pn!("nearDumpQualBlocks", near_dump_qual_blocks);
    pn!("nearDumpMinAbsorbBnb", near_dump_min_absorb_bnb);
    pn!("nearDumpWorstSellers", near_dump_worst_sellers);
    pn!("nearDumpWorstSellBnb", near_dump_worst_sell_bnb);
    pn!("nearDumpWorstSecToAnchor", near_dump_worst_sec_to_anchor);
    pn!("nearDumpWorstSameBlkBuyBnb", near_dump_worst_same_blk_buy_bnb);
    pn!("spikePreGapSec", spike_pre_gap_sec);
    out.push((
        "spikeClusterSplit".to_string(),
        match spike_cluster_split {
            Some(b) => JsVal::Bool(b),
            None => JsVal::Null,
        },
    ));
    pn!("spikeClusterN", spike_cluster_n);
    pn!("spikeClusterSpanSec", spike_cluster_span_sec);
    pn!("spikeClusterBuyBnb", spike_cluster_buy_bnb);
    pn!("spikeBuyBnb", spike_buy_bnb);
    pn!("spikeBuyN", spike_buy_n);
    pn!("spikeWallets", spike_wallets);
    pn!("spikeFromDt", spike_from_dt);
    pn!("spikeToDt", spike_to_dt);
    pn!("spikePosPct", spike_pos_pct);
    pn!("spikeBuyPctInBurst", spike_buy_pct_in_burst);
    pn!("spikePosNetBnb", spike_pos_net_bnb);
    pn!("spikeHoldPctAll", spike_hold_pct_all);
    pn!("pumpStablePoints", pump_stable_points);
    pn!("pumpStableSpanSec", pump_stable_span_sec);
    pn!("pumpStableR2", pump_stable_r2);
    pn!("pumpStableSlopePctPerMin", pump_stable_slope_pct_per_min);
    pn!("pumpRisePerBuyBnb", pump_rise_per_buy_bnb);
    pn!("pumpSellTickCountPct", pump_sell_tick_count_pct);
    pn!("noBuySellPct", no_buy_sell_pct);
    out.push(("noBuySellBnb".to_string(), no_buy_sell_bnb));
    out.push((
        "noBuySellWallets".to_string(),
        jn(no_buy_sell_wallets),
    ));
    pn!("noBuySellVolumePct", no_buy_sell_volume_pct);
    pn!("insiderSellPct", insider_sell_pct);
    pn!("insiderSellBuyPct", insider_sell_buy_pct);
    out.push((
        "insiderSellWallets".to_string(),
        jn(insider_sell_wallets),
    ));
    out.push((
        "noBuySellWalletsExCreator".to_string(),
        jn(no_buy_sell_wallets_ex_creator),
    ));
    out.push((
        "noBuySellBnbExCreator".to_string(),
        no_buy_sell_bnb_ex_creator,
    ));
    pn!(
        "noBuySellVolumePctExCreator",
        no_buy_sell_volume_pct_ex_creator,
    );
    out.push((
        "buyerWalletCount".to_string(),
        jn(buyer_wallet_count),
    ));
    pn!("anchorBuySellRatio", anchor_buy_sell_ratio);
    pn!("exactEqualBlockBuyPct", exact_equal_block_buy_pct);
    out.push((
        "exactEqualBlockClusterCount".to_string(),
        jn(exact_equal_block_cluster_count),
    ));
    out.push((
        "exactEqualBlockMaxWallets".to_string(),
        jn(exact_equal_block_max_wallets),
    ));
    out.push((
        "exactEqualBlockClusters".to_string(),
        JsVal::array(exact_equal_block_clusters),
    ));
    pn!("pulseBlockCount", pulse_block_count);
    pn!("pulseBlockBuyPct", pulse_block_buy_pct);
    pn!("pulseMaxGapBlocks", pulse_max_gap_blocks);
    out.push((
        "pulseGapBlocks".to_string(),
        JsVal::array(pulse_gap_blocks),
    ));
    out.push((
        "pulseBlockClusters".to_string(),
        JsVal::array(pulse_block_clusters),
    ));
    pn!("postStallSpanSec", post_stall_span_sec);
    pn!("postStallBuyBnb", post_stall_buy_bnb);
    pn!("postStallBuyerCount", post_stall_buyer_count);
    pn!("postStallFreshBuyerPct", post_stall_fresh_buyer_pct);
    pn!("postStallEqualClusterPct", post_stall_equal_cluster_pct);
    pn!("postStallMaxBlockBuyPct", post_stall_max_block_buy_pct);
    out.push((
        "stallRestartExitSide".to_string(),
        match stall_restart_exit_side {
            Some(s) => JsVal::str(s),
            None => JsVal::Null,
        },
    ));
    pn!("stallRestartExitBnb", stall_restart_exit_bnb);
    pn!(
        "stallRestartExitToAnchorSec",
        stall_restart_exit_to_anchor_sec,
    );
    pn!("stallRestartWaveRows", stall_restart_wave_rows);
    pn!("stallRestartEarlyWallets", stall_restart_early_wallets);
    pn!("stallRestartVolPreBnb", stall_restart_vol_pre_bnb);
    pn!("stallRestartHolders", stall_restart_holders);
    pn!("stallRestartBuyers", stall_restart_buyers);
    pn!("stallRestartRetention", stall_restart_retention);
    out.push((
        "maxBlockBuyCount".to_string(),
        jn(max_block_buy_count),
    ));
    pn!("maxBlockBuyPct", max_block_buy_pct);
    pn!("maxBlockPreGapSec", max_block_pre_gap_sec);
    pn!("sameAmountWalletPct", same_amount_wallet_pct);
    pn!("creatorPeakHoldSupplyPct", creator_peak_hold_supply_pct);
    out.push((
        "creatorWallet".to_string(),
        match creator_wallet {
            Some(s) => JsVal::String(s),
            None => JsVal::Null,
        },
    ));
    out.push(("creatorBuyBnb".to_string(), creator_buy_bnb));
    out.push(("creatorBuyN".to_string(), jn(creator_buy_n)));
    out.push(("creatorSellBnb".to_string(), creator_sell_bnb));
    out.push(("creatorSellN".to_string(), jn(creator_sell_n)));
    out.push((
        "activityLevel".to_string(),
        match activity_level {
            Some(s) => JsVal::str(s),
            None => JsVal::Null,
        },
    ));
    pn!("activityCv", activity_cv);
    out.push((
        "activityUneven".to_string(),
        match activity_uneven {
            Some(b) => JsVal::Bool(b),
            None => JsVal::Null,
        },
    ));
    out.push(("priceArc".to_string(), price_arc));
    pn!("athVsLaunchPct", ath_vs_launch_pct);
    Ok(JsVal::object_from(out))
}

fn resolve_launch_js(platform: &JsVal, _quote: &JsVal) -> JsVal {
    match platform {
        JsVal::String(s) if s == "fourmeme" => {
            jn(richer_core::launch_price::FOURMEME_LAUNCH_PRICE_BNB)
        }
        JsVal::String(s) if s == "flap" => {
            jn(richer_core::launch_price::FLAP_LAUNCH_PRICE_BNB)
        }
        _ => JsVal::Null,
    }
}

fn floor_launch_js(launch_const: &JsVal, min_rel: &JsVal) -> JsVal {
    if matches!(launch_const, JsVal::Null) || !(to_num(launch_const) > 0.0) {
        return JsVal::Null;
    }
    if !is_nullish(min_rel)
        && to_num(min_rel) > 0.0
        && to_num(min_rel) < to_num(launch_const)
    {
        return min_rel.clone();
    }
    launch_const.clone()
}

fn count_pump_dumps_f64(
    prices: &[f64],
    min_pct_opt: Option<f64>,
    sigma_mult_opt: Option<f64>,
) -> Option<(f64, f64)> {
    let min_pct = match min_pct_opt {
        Some(v) if v.is_finite() && v > 0.0 => v,
        _ => PUMP_DUMP_MIN_PCT,
    };
    let sigma_mult = match sigma_mult_opt {
        Some(v) if v.is_finite() && v > 0.0 => v,
        _ => PUMP_DUMP_SIGMA_MULT,
    };
    if prices.len() < 3 {
        return None;
    }
    let mut lr: Vec<f64> = Vec::new();
    for i in 1..prices.len() {
        let a = prices[i - 1];
        let b = prices[i];
        if a > 0.0 && b > 0.0 {
            lr.push(js_log(b / a));
        }
    }
    if lr.len() < 2 {
        return None;
    }
    let mut mean = 0.0f64;
    for v in lr.iter() {
        mean += *v;
    }
    mean /= lr.len() as f64;
    let mut variance = 0.0f64;
    for v in lr.iter() {
        variance += (*v - mean) * (*v - mean);
    }
    variance /= lr.len() as f64;
    let sigma = js_sqrt(variance);
    let theta = js_max_vals(&[min_pct / 100.0, sigma_mult * sigma]);
    if !(theta > 0.0) || !theta.is_finite() {
        return None;
    }
    let mut ext = prices[0];
    let mut trend = 0i32;
    let mut pumps = 0.0f64;
    let mut dumps = 0.0f64;
    for i in 1..prices.len() {
        let p = prices[i];
        if trend == 0 {
            if p >= ext * (1.0 + theta) {
                trend = 1;
            } else if p <= ext * (1.0 - theta) {
                trend = -1;
            }
        } else if trend == 1 {
            if p > ext {
                ext = p;
            } else if p <= ext * (1.0 - theta) {
                pumps += 1.0;
                ext = p;
                trend = -1;
            }
        } else if p < ext {
            ext = p;
        } else if p >= ext * (1.0 + theta) {
            dumps += 1.0;
            ext = p;
            trend = 1;
        }
    }
    Some((pumps, dumps))
}

fn read_opt_num(opts: &JsVal, k: &str) -> Option<f64> {
    let v = prop(opts, k);
    match v {
        JsVal::Number(n) if n.is_finite() => Some(n),
        _ => None,
    }
}

pub fn count_pump_dumps(prices: &JsVal, opts: &JsVal) -> JsVal {
    let arr: Vec<f64> = match prices {
        JsVal::Array(a) => a.iter().map(to_num).collect(),
        _ => {
            return JsVal::Null;
        }
    };
    let min_pct = read_opt_num(opts, "minPct");
    let sigma_mult = read_opt_num(opts, "sigmaMult");
    match count_pump_dumps_f64(&arr, min_pct, sigma_mult) {
        Some((pumps, dumps)) => JsVal::object_from(vec![
            ("pumps".to_string(), jn(pumps)),
            ("dumps".to_string(), jn(dumps)),
            ("total".to_string(), jn(pumps + dumps)),
        ]),
        None => JsVal::Null,
    }
}

