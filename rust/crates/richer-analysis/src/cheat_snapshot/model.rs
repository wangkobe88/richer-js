//! Snapshot value models: internal tick/wallet rows, JS Map key and parsers.
//! (Value representation is ordered `JsVal`; derived keys are assembled in
//! `compute_derived_internal` in the parent module.)

use richer_strategy::JsVal;

use crate::jstime::date_parse_value;
use crate::jsutil::{js_lowercase, prop, str_of, to_num, truthy};

use super::constants::AGGREGATOR_ROUTER_ADDRS;
use super::{is_router_trader, js_or_zero, js_round, jn, nullish_to_null, wallet_of};

/// JS Map key (SameValueZero; number vs string preserved).
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub(crate) enum MKey {
    Num(u64),
    Str(String),
    Bool(bool),
    Null,
    Undef,
}

pub(crate) fn num_key_bits(x: f64) -> u64 {
    if x.is_nan() {
        0x7ff8_0000_0000_0000u64
    } else if x == 0.0 {
        0u64
    } else {
        x.to_bits()
    }
}

pub(crate) fn mkey(v: &JsVal) -> MKey {
    match v {
        JsVal::Number(n) => MKey::Num(num_key_bits(*n)),
        JsVal::String(s) => MKey::Str(s.clone()),
        JsVal::Bool(b) => MKey::Bool(*b),
        JsVal::Null => MKey::Null,
        JsVal::Undefined => MKey::Undef,
        _ => MKey::Str(str_of(v)),
    }
}

pub(crate) fn val_eq_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

pub(crate) fn is_router_set_has(s: &str) -> bool {
    AGGREGATOR_ROUTER_ADDRS.contains(&s)
}

#[derive(Clone, Debug)]
pub(crate) struct Tick {
    pub(crate) i: usize,
    pub(crate) dt: Option<f64>, // Some(NaN) is valid (dt=NaN quirk)
    pub(crate) is_buy: bool,
    pub(crate) bnb: JsVal,
    pub(crate) tok: JsVal,
    pub(crate) price_bnb: JsVal,
    pub(crate) wallet: JsVal,
    pub(crate) tr: JsVal,
    pub(crate) se: JsVal,
    pub(crate) block: JsVal,
    pub(crate) tx_hash: JsVal,
    pub(crate) via_router: bool,
    pub(crate) outlier: bool,
    pub(crate) quote: JsVal,
    pub(crate) sender_missing: bool,
}

impl Tick {
    pub(crate) fn bnb_or_zero(&self) -> JsVal {
        js_or_zero(&self.bnb)
    }
    pub(crate) fn tok_or_zero(&self) -> JsVal {
        js_or_zero(&self.tok)
    }
    pub(crate) fn wallet_key(&self) -> MKey {
        mkey(&self.wallet)
    }
    pub(crate) fn side_str(&self) -> &'static str {
        if self.is_buy {
            "BUY"
        } else {
            "SELL"
        }
    }
    pub(crate) fn to_jsval(&self) -> JsVal {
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
pub(crate) struct Wallet {
    pub(crate) w: JsVal,
    pub(crate) buy_bnb: JsVal,
    pub(crate) buy_n: f64,
    pub(crate) sell_bnb: JsVal,
    pub(crate) sell_n: f64,
    pub(crate) buy_tok: JsVal,
    pub(crate) sell_tok: JsVal,
    pub(crate) max_buy_bnb: JsVal,
    pub(crate) first_buy_dt: Option<f64>,
    pub(crate) first_sell_dt: Option<f64>,
    pub(crate) last_act_dt: Option<f64>,
    pub(crate) is_creator: bool,
}

impl Wallet {
    pub(crate) fn to_jsval(&self) -> JsVal {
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

pub(crate) fn parse_tick_from_row(r: &JsVal, i: usize, base_ms: &JsVal) -> Tick {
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

pub(crate) fn parse_tick_from_jsval(t: &JsVal, fallback_i: usize) -> Tick {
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

pub(crate) fn parse_wallet_from_jsval(w: &JsVal) -> Wallet {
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
