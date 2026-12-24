//! Engine ledgers beyond PortfolioManager: card ledger (`_tokenCards`),
//! round ledger (`_roundLedger`), cumulative loss (`_cumLossTotals`), token
//! locks (`_tokenLocks`), card sizing and precision clamp helpers
//! (abstract-engine-mechanisms.md §6.4, §7.1–§7.2, §8.1).
//!
//! Keys are the raw token address passed by callers (OQ-M5-10 JS parity),
//! NOT lowercased — unlike PM positions.

use indexmap::IndexMap;
use richer_core::decimal::{Decimal, DECIMAL20};
use serde_json::Value;

fn dec(x: f64) -> Decimal {
    Decimal::from_f64_with(DECIMAL20, x)
}

fn zero() -> Decimal {
    Decimal::zero(DECIMAL20)
}

/// `_tokenCards`: token address → remaining card count.
#[derive(Debug, Clone, Default)]
pub struct CardLedger {
    cards: IndexMap<String, f64>,
}

impl CardLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, addr: &str) -> f64 {
        self.cards.get(addr).copied().unwrap_or(0.0)
    }

    pub fn set(&mut self, addr: &str, cards: f64) {
        self.cards.insert(addr.to_string(), cards);
    }

    pub fn delete(&mut self, addr: &str) {
        self.cards.shift_remove(addr);
    }

    pub fn len(&self) -> usize {
        self.cards.len()
    }

    pub fn is_empty(&self) -> bool {
        self.cards.is_empty()
    }

    /// Replay `metadata.cardTrade.after` (finite): >0 set, else delete. Runs
    /// independently of qty/price validity gates.
    pub fn replay_after(&mut self, addr: &str, card_trade: Option<&Value>) {
        if let Some(ct) = card_trade.and_then(|v| v.as_object()) {
            if let Some(after) = ct.get("after").and_then(|v| v.as_f64()) {
                if after.is_finite() {
                    if after > 0.0 {
                        self.cards.insert(addr.to_string(), after);
                    } else {
                        self.cards.shift_remove(addr);
                    }
                }
            }
        }
    }

    /// Sell-success card write-back: `signal.cardTrade` → set(after>0)/delete;
    /// no cardTrade + fullyClosed → delete; partial without cardTrade unchanged.
    pub fn apply_sell_success(
        &mut self,
        addr: &str,
        card_trade: Option<&CardTrade>,
        fully_closed: bool,
    ) {
        if let Some(ct) = card_trade {
            if ct.after > 0.0 {
                self.cards.insert(addr.to_string(), ct.after);
            } else {
                self.cards.shift_remove(addr);
            }
        } else if fully_closed {
            self.cards.shift_remove(addr);
        }
    }

    pub fn to_map(&self) -> Value {
        let mut m = serde_json::Map::new();
        for (k, v) in &self.cards {
            m.insert(k.clone(), Value::from(*v));
        }
        Value::Object(m)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CardTrade {
    pub cards: f64,
    pub before: f64,
    pub after: f64,
}

impl CardTrade {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("cards".to_string(), Value::from(self.cards));
        m.insert("before".to_string(), Value::from(self.before));
        m.insert("after".to_string(), Value::from(self.after));
        Value::Object(m)
    }
}

/// `_emitSellSignal` card sizing (step 9):
/// - cards mechanism on ∧ `strategy.cards != null` ∧ `tokenCards > 0`:
///   `soldN = cards=='all' ? tokenCards : min(cards, tokenCards)`;
///   `sellPct = soldN >= tokenCards ? 1 : soldN / tokenCards`;
///   `cardTrade = {cards: soldN, before: tokenCards, after: tokenCards - soldN}`
/// - otherwise full sell `sellPct = 1`, `cardTrade = None`.
pub fn sell_card_sizing(
    cards_enabled: bool,
    strategy_cards: Option<&Value>,
    token_cards: f64,
) -> (f64, Option<CardTrade>) {
    if !cards_enabled {
        return (1.0, None);
    }
    let cards_v = match strategy_cards {
        Some(v) if !v.is_null() => v,
        _ => return (1.0, None),
    };
    if !(token_cards > 0.0) {
        return (1.0, None);
    }
    let sold_n = match cards_v {
        Value::String(s) if s == "all" => token_cards,
        Value::Number(n) => n.as_f64().map(|c| c.min(token_cards)).unwrap_or(token_cards),
        _ => token_cards,
    };
    let sell_pct = if sold_n >= token_cards {
        1.0
    } else {
        sold_n / token_cards
    };
    (
        sell_pct,
        Some(CardTrade {
            cards: sold_n,
            before: token_cards,
            after: token_cards - sold_n,
        }),
    )
}

/// Buy cardTrade creation (virtual/live): `_cardsEnabled && manualAmountBnb == null`.
pub fn buy_card_trade(
    cards_enabled: bool,
    manual_amount_bnb: Option<&Value>,
    signal_cards: Option<&Value>,
    token_cards_before: f64,
) -> Option<CardTrade> {
    if !cards_enabled {
        return None;
    }
    if manual_amount_bnb.map(|v| !v.is_null()).unwrap_or(false) {
        return None;
    }
    let cards_n = match signal_cards {
        Some(v) if !v.is_null() => match v {
            Value::Number(n) => n.as_f64().unwrap_or(1.0),
            _ => 1.0,
        },
        _ => 1.0,
    };
    Some(CardTrade {
        cards: cards_n,
        before: token_cards_before,
        after: token_cards_before + cards_n,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct RoundLedgerEntry {
    pub buy_usd: f64,
    pub sell_usd_gross: f64,
    pub buy_time: f64,
    pub leg_count: f64,
}

impl RoundLedgerEntry {
    pub fn to_json(&self) -> Value {
        let mut m = serde_json::Map::new();
        m.insert("buyUsd".to_string(), Value::from(self.buy_usd));
        m.insert("sellUsdGross".to_string(), Value::from(self.sell_usd_gross));
        m.insert("buyTime".to_string(), Value::from(self.buy_time));
        m.insert("legCount".to_string(), Value::from(self.leg_count));
        Value::Object(m)
    }
}

/// `_roundLedger`: token address → current round accumulation.
#[derive(Debug, Clone, Default)]
pub struct RoundLedger {
    entries: IndexMap<String, RoundLedgerEntry>,
}

impl RoundLedger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn set_buy(&mut self, addr: &str, buy_usd: f64, buy_time: f64) {
        self.entries.insert(
            addr.to_string(),
            RoundLedgerEntry {
                buy_usd,
                sell_usd_gross: 0.0,
                buy_time,
                leg_count: 0.0,
            },
        );
    }

    pub fn get(&self, addr: &str) -> Option<&RoundLedgerEntry> {
        self.entries.get(addr)
    }

    /// Apply a sell leg: `sellUsdGross = Decimal(sellUsdGross).plus(legProceedsUsd).toNumber()`;
    /// `legCount = (legCount || 0) + 1`.
    pub fn add_sell_leg(&mut self, addr: &str, leg_proceeds_usd: f64, now_ms: f64) -> RoundLedgerEntry {
        let entry = self
            .entries
            .entry(addr.to_string())
            .or_insert_with(|| RoundLedgerEntry {
                buy_usd: 0.0,
                sell_usd_gross: 0.0,
                buy_time: now_ms,
                leg_count: 0.0,
            });
        entry.sell_usd_gross = dec(entry.sell_usd_gross).plus(&dec(leg_proceeds_usd)).to_number();
        entry.leg_count = (entry.leg_count) + 1.0;
        entry.clone()
    }

    /// Full close: returnRate = buyUsd>0 ? (sell-buy)/buy*100 : 0;
    /// pnl = Decimal(sellGross).minus(buyUsd).toNumber(); removes the entry.
    pub fn close_full(&mut self, addr: &str) -> Option<(f64, f64)> {
        let entry = self.entries.shift_remove(addr)?;
        let return_rate = if entry.buy_usd > 0.0 {
            (entry.sell_usd_gross - entry.buy_usd) / entry.buy_usd * 100.0
        } else {
            0.0
        };
        let pnl = dec(entry.sell_usd_gross).minus(&dec(entry.buy_usd)).to_number();
        Some((return_rate, pnl))
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn to_map(&self) -> Value {
        let mut m = serde_json::Map::new();
        for (k, v) in &self.entries {
            m.insert(k.clone(), v.to_json());
        }
        Value::Object(m)
    }
}

/// `legProceedsUsd` (virtual `_executeSell` / live Decimal formula):
/// `bnbReceived != null && > 0 → Decimal(bnbReceived).mul(bnbUsd).toNumber()`;
/// else `sellPrice > 0 → Decimal(qtySold).mul(sellPrice).toNumber()`; else 0.
pub fn leg_proceeds_usd(
    bnb_received: Option<f64>,
    bnb_usd: f64,
    qty_sold: f64,
    sell_price: f64,
) -> f64 {
    if let Some(br) = bnb_received {
        if br > 0.0 {
            return dec(br).times(&dec(bnb_usd)).to_number();
        }
    }
    if sell_price > 0.0 {
        return dec(qty_sold).times(&dec(sell_price)).to_number();
    }
    0.0
}

/// Sell-side precision clamp (relative diff ≤ 1e-9 → clamp to held).
/// Used by `_loadHoldings` replay and `_liveRecordTrade` (`Insufficient token balance`).
pub fn clamp_sell_to_held(held: &Decimal, sell: &Decimal) -> Option<Decimal> {
    if !held.gt(&zero()) {
        return None;
    }
    if !sell.gt(held) {
        return None;
    }
    let diff_rel = sell.minus(held).div(held);
    if diff_rel.lte_f64(1e-9) {
        Some(Decimal::from_decimal_with(DECIMAL20, held))
    } else {
        None
    }
}

/// `_loadHoldings` clamp variant (JS `(sell - held) <= held * 1e-9`, not the
/// division form used by live/backtest record paths).
pub fn clamp_sell_to_held_load_holdings(held: &Decimal, sell: &Decimal) -> Option<Decimal> {
    if !held.gt(&zero()) {
        return None;
    }
    if !sell.gt(held) {
        return None;
    }
    let diff = sell.minus(held);
    let tol = held.times(&Decimal::from_f64_with(DECIMAL20, 1e-9));
    if diff.lte(&tol) {
        Some(Decimal::from_decimal_with(DECIMAL20, held))
    } else {
        None
    }
}

/// `_cumLossTotals` update: `_pct = profitPercent` (or computed from
/// latest/buyPrice when non-finite); multiplied by `sellPercentage ?? 1`
/// (here `sell_pct`); added to current total; returns new total.
pub fn update_cum_loss_total(
    current: f64,
    profit_percent: Option<f64>,
    latest_price: f64,
    token_buy_price: Option<f64>,
    sell_pct: f64,
) -> f64 {
    let pct = match profit_percent {
        Some(p) if p.is_finite() => p,
        _ => {
            if latest_price > 0.0 {
                match token_buy_price {
                    Some(bp) if bp > 0.0 => (latest_price - bp) / bp * 100.0,
                    _ => f64::NAN,
                }
            } else {
                f64::NAN
            }
        }
    };
    if pct.is_finite() {
        current + pct * sell_pct
    } else {
        current
    }
}
