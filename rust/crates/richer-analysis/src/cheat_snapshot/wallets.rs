//! Wallet aggregation, wallet identity, aggregator-router checks and famous roster.

use indexmap::IndexMap;
use richer_strategy::JsVal;

use crate::jsutil::{js_add, js_gt, js_lowercase, prop, str_of, to_num};
use crate::v8_sort::v8_sort_by;

use super::model::{is_router_set_has, parse_tick_from_jsval, MKey, Tick, Wallet};
use super::{cmp_diff_desc, jz};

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
    include_str!("../../../../../config/rosters/famous-copy-wallets.json");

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
    let raw: Vec<String> = match v {
        JsVal::Array(a) => a.iter().map(str_of).collect(),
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
                a.iter().map(str_of).collect()
            } else if let Some(a) = get_arr("injected") {
                a.iter().map(str_of).collect()
            } else {
                return None;
            }
        }
        _ => return None,
    };
    // JS Set semantics: preserve insertion order, preserve case (no lowercase),
    // SameValueZero dedupe (strings: exact equality).
    let mut out: Vec<String> = Vec::with_capacity(raw.len());
    for s in raw {
        if !out.contains(&s) {
            out.push(s);
        }
    }
    Some(out)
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

/// `loadFamousRoster()` (public name; reads `config/rosters/famous-copy-wallets.json`).
pub fn load_famous_roster() -> Option<Vec<String>> {
    load_default_famous_roster()
}

pub(crate) fn aggregate_wallets_internal(ticks: &[Tick], token_meta: &JsVal) -> Vec<Wallet> {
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
    v8_sort_by(&mut order, |a, b| cmp_diff_desc(to_num(&a.buy_bnb), to_num(&b.buy_bnb)));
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
