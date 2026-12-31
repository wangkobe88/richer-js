//! Virtual execution layer: `_executeBuy` / `_executeSell` / `executeTrade`
//! (abstract-engine-mechanisms.md §7.1, §7.2, §10.2).
//!
//! Live execution is owned by `traders` + `abstract/live.rs`; this module keeps
//! the shared success/failure accounting exactly once (PM 0.5% fee, `_tokenCards`,
//! `_roundLedger`, completed pairs, token status writes, FA clearBuyState).

use richer_core::decimal::{Decimal, DECIMAL20};
use richer_core::js::js_number_to_string;
use richer_core::jsnum;
use serde_json::{Map, Value};

use crate::config::{
    buy_amount_for, calculate_buy_amount, point_type_card_quota_for, BuyAmountResult,
};
use crate::entities::{parse_date_ms, Trade};
use crate::js_format::js_to_fixed;
use crate::r#abstract::lifecycle::{AbstractEngine, RoundLedgerEntry};
use crate::r#abstract::signals::{CardTrade, EngineSignal, TradeOutcome};
use crate::token_pool::CompletedPair;

fn dec_from_f64(x: f64) -> Decimal {
    Decimal::from_f64_with(DECIMAL20, x)
}

/// `String(n)` for JS numbers.
fn num_str(x: f64) -> String {
    js_number_to_string(x)
}

pub(crate) fn signal_cards_value(signal: &EngineSignal) -> Option<&Value> {
    signal.cards.as_ref().filter(|v| !v.is_null())
}

fn signal_quota_json(signal: &EngineSignal) -> Value {
    let mut m = Map::new();
    if let Some(v) = signal_cards_value(signal) {
        m.insert("cards".into(), v.clone());
    }
    if let Some(v) = signal.manual_amount_bnb {
        m.insert("manualAmountBnb".into(), json_number(v));
    }
    let mut meta = Map::new();
    if let Some(pt) = signal.metadata.get("pointType") {
        meta.insert("pointType".into(), pt.clone());
    }
    m.insert("metadata".into(), Value::Object(meta));
    Value::Object(m)
}

pub(crate) fn json_number(x: f64) -> Value {
    if x.is_finite() {
        serde_json::Number::from_f64(x)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    }
}

/// `parseFloat(Decimal.toFixed(...))` — legacy number round-trip helper.
fn parse_float_decimal(d: &Decimal) -> f64 {
    let s = d.value_of();
    jsnum::parse_float(&s)
}

pub struct TradeRequest<'a> {
    pub token_address: &'a str,
    pub symbol: &'a str,
    pub direction: &'a str,
    pub amount: Decimal,
    pub price: f64,
    pub signal_id: Option<&'a str>,
    pub metadata: Value,
}

impl AbstractEngine {
    /// `currentBalance` getter (PM cash balance).
    pub fn virtual_current_balance(&mut self) -> f64 {
        self.current_balance()
    }

    /// `_calculateBuyAmount(signal)` virtual cash gate.
    pub fn calculate_virtual_buy_amount(&mut self, signal: &EngineSignal) -> f64 {
        let balance = self.virtual_current_balance();
        let signal_json = signal_quota_json(signal);
        match calculate_buy_amount(&self.buy_amount_cfg, &signal_json, balance) {
            BuyAmountResult::Ok(v) => v,
            BuyAmountResult::Insufficient { need, have } => {
                let tag = self.exp_tag();
                let msg = format!("余额不足: 需要 {}，当前 {}", num_str(need), num_str(have));
                self.log_warn(&tag, &msg);
                0.0
            }
        }
    }

    pub fn point_type_card_quota(
        &self,
        signal: &EngineSignal,
    ) -> crate::config::PointTypeCardQuota {
        let signal_json = signal_quota_json(signal);
        point_type_card_quota_for(&self.buy_amount_cfg.point_type_card_quota, &signal_json)
    }

    /// `_buyAmountFor(signal)` public helper (used by logs / live).
    pub fn buy_amount_for_signal(&self, signal: &EngineSignal) -> f64 {
        buy_amount_for(&self.buy_amount_cfg, &signal_quota_json(signal))
    }

    fn signal_cards_n(signal: &EngineSignal) -> f64 {
        match signal_cards_value(signal) {
            Some(v) => crate::config::to_js_number(v),
            None => 1.0,
        }
    }

    /// 该票单边实际扣费率（协议费 + 交易税，bps/10000）；无税率档案 → None（沿用旧默认 0.5%）。
    pub(crate) fn token_tax_fee_rate(&self, token_address: &str, is_buy: bool) -> Option<f64> {
        self.ports
            .fa
            .get_token_tax_factors(token_address)
            .and_then(|s| richer_fa::tax_factors::effective_fee_rate(&s, is_buy))
    }

    /// Virtual `_executeBuy` (§7.2).
    pub fn execute_buy(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
        metadata: &Value,
    ) -> Result<TradeOutcome, String> {
        if self.is_live() {
            return self.execute_buy_live(signal, signal_id, metadata);
        }
        let tag = self.exp_tag();
        let amount_in_bnb = self.calculate_virtual_buy_amount(signal);
        if !(amount_in_bnb > 0.0) {
            return Ok(TradeOutcome::fail("余额不足或计算金额为0"));
        }
        let card_trade: Option<CardTrade> = if self.cards_enabled && signal.manual_amount_bnb.is_none()
        {
            let cards_n = Self::signal_cards_n(signal) as i64;
            let before = *self.token_cards.get(&signal.token_address).unwrap_or(&0);
            Some(CardTrade {
                cards: cards_n,
                before,
                after: before + cards_n,
            })
        } else {
            None
        };
        let price = if signal.price != 0.0 && !signal.price.is_nan() {
            signal.price
        } else {
            0.0
        };
        let token_amount = if price > 0.0 {
            dec_from_f64(amount_in_bnb).div(&dec_from_f64(price)).to_number()
        } else {
            0.0
        };
        let pt_quota = self.point_type_card_quota(signal);

        let mut trade_meta = match metadata.as_object() {
            Some(m) => m.clone(),
            None => Map::new(),
        };
        let pt_type = signal
            .metadata
            .get("pointType")
            .and_then(|p| p.get("type"))
            .and_then(|t| t.as_str())
            .map(|s| s.to_string());
        if let Some(t) = &pt_type {
            trade_meta.insert("pointType".into(), Value::String(t.clone()));
        }
        if pt_quota.configured {
            let mut q = Map::new();
            q.insert(
                "type".into(),
                pt_quota
                    .ty
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            q.insert("ratio".into(), json_number(pt_quota.ratio));
            let leg_cards = match signal_cards_value(signal) {
                Some(v) => v.clone(),
                None => Value::from(1),
            };
            q.insert("legCards".into(), leg_cards);
            trade_meta.insert("pointTypeCardQuota".into(), Value::Object(q));
        }
        if let Some(ct) = &card_trade {
            trade_meta.insert("cardTrade".into(), ct.to_value());
        }
        let req = TradeRequest {
            token_address: &signal.token_address,
            symbol: &signal.symbol,
            direction: "buy",
            amount: dec_from_f64(token_amount),
            price,
            signal_id,
            metadata: Value::Object(trade_meta),
        };
        let result = match self.execute_trade(&req) {
            Ok(r) => r,
            Err(e) => {
                self.log_error(&tag, &format!("异常 | {e}"));
                return Ok(TradeOutcome {
                    success: false,
                    reason: Some(if e.is_empty() {
                        "买入执行异常".to_string()
                    } else {
                        e.clone()
                    }),
                    error: Some(e),
                    ..TradeOutcome::default()
                });
            }
        };
        if result.success {
            if let Some(ct) = &card_trade {
                self.token_cards.insert(signal.token_address.clone(), ct.after);
            }
            let now = self.now_ms();
            let buy_cost_usd = match self.token_tax_fee_rate(&signal.token_address, true) {
                Some(rate) => amount_in_bnb * (1.0 + rate),
                None => amount_in_bnb,
            };
            self.round_ledger.insert(
                signal.token_address.clone(),
                RoundLedgerEntry {
                    buy_usd: buy_cost_usd,
                    sell_usd_gross: 0.0,
                    buy_time: now,
                    leg_count: 0,
                },
            );
        }
        Ok(result)
    }

    /// Shared `executeTrade(tradeRequest)` (§7.2 Abstract).
    pub fn execute_trade(&mut self, req: &TradeRequest<'_>) -> Result<TradeOutcome, String> {
        let tag = self.exp_tag();
        let (current_price, pos_current_price) = match self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
        {
            Some(pf) => {
                let pos_price = pf
                    .positions
                    .get(&req.token_address.to_lowercase())
                    .map(|p| p.current_price.to_number())
                    .unwrap_or(0.0);
                (pf_current_price(req.price, pos_price), Some(()))
            }
            None => return Err("投资组合不存在".to_string()),
        };
        let _ = pos_current_price;
        let is_buy = req.direction.to_lowercase() == "buy";
        let token_amount = parse_float_decimal(&req.amount);
        let price = current_price;
        let tax_fee_rate = self.token_tax_fee_rate(req.token_address, is_buy);
        let input_amount = if is_buy {
            token_amount * price
        } else {
            token_amount
        };
        let output_amount = if is_buy {
            token_amount
        } else {
            token_amount * price
        };
        let created_at_ms = req
            .metadata
            .get("timestamp")
            .and_then(parse_date_ms)
            .unwrap_or_else(|| self.now_ms());
        let trade_id = self.ports.ids.trade_id(self.now_ms());
        let input_currency = if is_buy {
            "BNB".to_string()
        } else {
            req.symbol.to_string()
        };
        let output_currency = if is_buy {
            req.symbol.to_string()
        } else {
            "BNB".to_string()
        };
        let mut trade = Trade::new_basic(
            trade_id,
            &self.experiment_id,
            req.signal_id.map(|s| s.to_string()),
            req.token_address,
            req.symbol,
            &req.direction.to_lowercase(),
            "pending",
            false,
            true,
            &input_currency,
            &output_currency,
            &num_str(input_amount),
            &num_str(output_amount),
            &num_str(price),
            None,
            req.metadata.clone(),
            created_at_ms,
            None,
        );
        // `_portfolioManager.executeTrade(portfolioId, tokenAddress, direction,
        // tradeRequest.amount, currentPrice)` — 有税率档案用实际费率（协议费+税），
        // 无档案回退 PM 默认 fee 0.005。
        let pm_result = self.portfolio_manager.execute_trade(
            &self.portfolio_id,
            req.token_address,
            &req.direction.to_lowercase(),
            &req.amount,
            &dec_from_f64(current_price),
            tax_fee_rate,
            &*self.ports.clock,
            &*self.ports.ids,
        );
        let outcome = match pm_result {
            Err(err) => {
                self.log_error(
                    &tag,
                    &format!("PortfolioManager.executeTrade 异常: {err}"),
                );
                trade.mark_as_failed(&err);
                let reason = if err.is_empty() {
                    "交易执行异常".to_string()
                } else {
                    err.clone()
                };
                return Ok(TradeOutcome {
                    success: false,
                    message: Some(reason.clone()),
                    reason: Some(reason.clone()),
                    error: Some(reason),
                    ..TradeOutcome::default()
                });
            }
            Ok(o) => o,
        };
        // 有税率档案：成交记录金额改用 PM Decimal 实际结算额（买入成本含费 / 卖出所得扣费），
        // 使 PnL 统计（trades input/output_amount 口径）与现金账同步扣除。
        if tax_fee_rate.is_some() {
            let total = outcome.trade.total_cost.value_of();
            if is_buy {
                trade.input_amount = Value::String(total);
            } else {
                trade.output_amount = Value::String(total);
            }
        }
        // result.success true (Rust Ok); mark success then save.
        trade.mark_as_success(&*self.ports.clock);
        let row = trade.to_database_format()?;
        let repo = self
            .ports
            .trade_repo
            .as_deref()
            .ok_or_else(|| "TradeRepo 未注入".to_string())?;
        repo.insert_trade(&row).map_err(|e| e.to_string())?;
        self.log_info(&tag, "交易已执行");
        let trade_view = serde_json::json!({
            "id": trade.id.clone(),
            "tokenSymbol": trade.token_symbol.clone(),
            "tradeDirection": trade.trade_direction.clone(),
            "inputAmount": trade.input_amount.clone(),
            "outputAmount": trade.output_amount.clone(),
            "unitPrice": trade.unit_price.clone(),
            "success": Value::Bool(true),
        });
        let _ = &outcome;
        Ok(TradeOutcome {
            success: true,
            trade_id: Some(trade.id.clone()),
            trade: Some(trade_view),
            price_usd: Some(price),
            ..TradeOutcome::default()
        })
    }

    /// `_executeSell` (§7.2) — shared virtual/live orchestration & accounting.
    pub fn execute_sell(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
        metadata: &Value,
        trader_override: Option<&mut dyn crate::traits::Trader>,
    ) -> Result<TradeOutcome, String> {
        let tag = self.exp_tag();
        let holding = match self.get_holding(&signal.token_address) {
            Some(h) if h.amount.to_number() > 0.0 => h,
            _ => return Ok(TradeOutcome::fail("无持仓")),
        };
        let sell_pct = match signal.sell_percentage {
            Some(p) if p.is_finite() && p > 0.0 && p <= 1.0 => p,
            _ => 1.0,
        };
        let qty_before = holding.amount.to_number();
        let mut virtual_amount_dec: Option<Decimal> = None;
        let result: TradeOutcome = if self.is_live() {
            match self.execute_sell_live(
                signal,
                signal_id,
                metadata,
                &holding,
                sell_pct,
                trader_override,
            ) {
                Ok(r) => r,
                Err(e) => return Ok(TradeOutcome::fail(e)),
            }
        } else {
            let amount_to_sell = holding.amount.times(&dec_from_f64(sell_pct));
            virtual_amount_dec = Some(amount_to_sell.clone());
            let price = if signal.price != 0.0 && !signal.price.is_nan() {
                signal.price
            } else {
                0.0
            };
            let mut trade_meta = match metadata.as_object() {
                Some(m) => m.clone(),
                None => Map::new(),
            };
            if let Some(v) = signal.buy_price {
                trade_meta.insert("buyPrice".into(), json_number(v));
            }
            if let Some(v) = signal.profit_percent {
                trade_meta.insert("profitPercent".into(), json_number(v));
            }
            if let Some(v) = signal.hold_duration {
                trade_meta.insert("holdDuration".into(), json_number(v));
            }
            trade_meta.insert("sellPercentage".into(), json_number(sell_pct));
            if let Some(ct) = &signal.card_trade {
                trade_meta.insert("cardTrade".into(), ct.to_value());
            }
            let req = TradeRequest {
                token_address: &signal.token_address,
                symbol: &signal.symbol,
                direction: "sell",
                amount: amount_to_sell.clone(),
                price,
                signal_id,
                metadata: Value::Object(trade_meta),
            };
            match self.execute_trade(&req) {
                Ok(r) => r,
                Err(e) => {
                    return Ok(TradeOutcome {
                        success: false,
                        reason: Some(e),
                        ..TradeOutcome::default()
                    })
                }
            }
        };
        if result.success {
            self.sell_cooldown_until.shift_remove(&signal.token_address);
            self.sell_fail_streak.shift_remove(&signal.token_address);
            let qty_sold_dec = match result.qty_sold {
                Some(q) => dec_from_f64(q),
                None => match virtual_amount_dec {
                    Some(v) => v,
                    None => dec_from_f64(qty_before).times(&dec_from_f64(sell_pct)),
                },
            };
            let sell_price = result.price_usd.unwrap_or_else(|| {
                if signal.price != 0.0 && !signal.price.is_nan() {
                    signal.price
                } else {
                    0.0
                }
            });
            let sell_price = if sell_price != 0.0 && !sell_price.is_nan() {
                sell_price
            } else {
                0.0
            };
            let gross_leg_proceeds_usd = match result.bnb_received {
                Some(b) if b > 0.0 => {
                    let rate = self.get_bnb_usd();
                    dec_from_f64(b).times(&dec_from_f64(rate)).to_number()
                }
                _ => {
                    if sell_price > 0.0 {
                        qty_sold_dec.times(&dec_from_f64(sell_price)).to_number()
                    } else {
                        0.0
                    }
                }
            };
            let sell_fee_rate = if self.is_live() {
                None
            } else {
                self.token_tax_fee_rate(&signal.token_address, false)
            };
            let leg_proceeds_usd = match sell_fee_rate {
                Some(rate) => gross_leg_proceeds_usd * (1.0 - rate),
                None => gross_leg_proceeds_usd,
            };
            let fully_closed = self
                .get_holding(&signal.token_address)
                .map(|h| h.amount.to_number() <= 0.0)
                .unwrap_or(true);
            if let Some(ct) = &signal.card_trade {
                if ct.after > 0 {
                    self.token_cards.insert(signal.token_address.clone(), ct.after);
                } else {
                    self.token_cards.shift_remove(&signal.token_address);
                }
            } else if fully_closed {
                self.token_cards.shift_remove(&signal.token_address);
            }
            let now = self.now_ms();
            let mut ledger = self
                .round_ledger
                .get(&signal.token_address)
                .cloned()
                .unwrap_or(RoundLedgerEntry {
                    buy_usd: 0.0,
                    sell_usd_gross: 0.0,
                    buy_time: now,
                    leg_count: 0,
                });
            ledger.sell_usd_gross = dec_from_f64(ledger.sell_usd_gross)
                .plus(&dec_from_f64(leg_proceeds_usd))
                .to_number();
            ledger.leg_count += 1;
            let chain = if signal.chain.is_empty() {
                "bsc".to_string()
            } else {
                signal.chain.clone()
            };
            let token_buy_time = self
                .get_token(&signal.token_address)
                .and_then(|t| t.buy_time);
            if fully_closed {
                if let Some(buy_time) = token_buy_time {
                    let sell_time = self.now_ms();
                    let return_rate = if ledger.buy_usd > 0.0 {
                        (ledger.sell_usd_gross - ledger.buy_usd) / ledger.buy_usd * 100.0
                    } else {
                        0.0
                    };
                    let pnl = dec_from_f64(ledger.sell_usd_gross)
                        .minus(&dec_from_f64(ledger.buy_usd))
                        .to_number();
                    self.token_pool.add_completed_pair(
                        &signal.token_address,
                        Some(&chain),
                        CompletedPair {
                            buy_time: Some(buy_time),
                            sell_time: Some(sell_time),
                            return_rate: Some(return_rate),
                            pnl: Some(pnl),
                        },
                    );
                    let msg = format!(
                        "已完成交易对（全清 {} 腿归并） | {} returnRate={}%",
                        ledger.leg_count,
                        signal.symbol,
                        js_to_fixed(return_rate, 2)
                    );
                    self.log_info(&tag, &msg);
                }
                self.round_ledger.shift_remove(&signal.token_address);
                self.token_pool
                    .mark_as_sold(&signal.token_address, Some(&chain), &*self.ports.clock);
                let _ = self.write_token_status(&signal.token_address, "sold");
                self.ports.fa.clear_buy_state(&signal.token_address, "default");
                let lower = signal.token_address.to_lowercase();
                if self.external_managed_tokens.contains(&lower) {
                    self.disarm_external_market_watch(&signal.token_address);
                }
            } else {
                self.round_ledger
                    .insert(signal.token_address.clone(), ledger.clone());
                let remaining = self
                    .get_holding(&signal.token_address)
                    .map(|h| h.amount.to_number())
                    .unwrap_or(0.0);
                let mut line = format!(
                    "部分卖出 {}% | {} 腿所得={} 余仓={}",
                    js_to_fixed(sell_pct * 100.0, 0),
                    signal.symbol,
                    js_to_fixed(leg_proceeds_usd, 6),
                    js_to_fixed(remaining, 4)
                );
                if let Some(ct) = &signal.card_trade {
                    line.push_str(&format!(" 余卡={}", ct.after));
                }
                self.log_info(&tag, &line);
            }
            let mut out = result;
            out.qty_sold = Some(qty_sold_dec.to_number());
            Ok(out)
        } else if self.is_live() {
            let addr = signal.token_address.clone();
            let reason_display = result
                .reason
                .clone()
                .unwrap_or_else(|| "未知原因".to_string());
            if result.external_disposal {
                let cooldown = self.ws.sell_cb_cooldown_ms;
                let min = cooldown / 60000.0;
                self.sell_cooldown_until
                    .insert(addr.clone(), self.now_ms() + cooldown);
                let msg = format!(
                    "⛓️ 链上余额为 0（外部处置，不计熔断连败）| {} 账面 {}，长冷却 {}min，请人工核查仓位",
                    signal.symbol,
                    result.reason.clone().unwrap_or_else(|| "undefined".to_string()),
                    js_number_to_string(min)
                );
                self.log_error(&tag, &msg);
                let alert_msg = format!(
                    "{} 链上余额为 0（可能钱包外已卖出/转走），账面仍记持仓。已长冷却 {}min（不计熔断）。请人工核查持仓 {}",
                    signal.symbol,
                    js_number_to_string(min),
                    addr
                );
                self.notify_live_alert("⛓️ 外部处置仓位", &alert_msg);
                return Ok(result);
            }
            if result.graduated_manual {
                let cooldown = self.ws.sell_cb_cooldown_ms;
                let min = cooldown / 60000.0;
                self.sell_cooldown_until
                    .insert(addr.clone(), self.now_ms() + cooldown);
                let msg = format!(
                    "🎓 gang 毕业票人工处置中（不计熔断，长冷却 {}min）| {}",
                    js_number_to_string(min),
                    signal.symbol
                );
                self.log_info(&tag, &msg);
                return Ok(result);
            }
            let streak = self.sell_fail_streak.get(&addr).copied().unwrap_or(0) + 1;
            self.sell_fail_streak.insert(addr.clone(), streak);
            let mut cooldown_ms = self.ws.sell_failure_cooldown_ms;
            let threshold = self.ws.sell_cb_failures;
            let reason_raw = result.reason.clone().unwrap_or_default();
            if (streak as f64) >= threshold {
                cooldown_ms = self.ws.sell_cb_cooldown_ms;
                let min = self.ws.sell_cb_cooldown_ms / 60000.0;
                let msg = format!(
                    "🛑 卖出熔断 | {} 连续失败 {streak} 次（阈值 {}），长冷却 {}min，请人工核查（{}）",
                    signal.symbol,
                    js_number_to_string(threshold),
                    js_number_to_string(min),
                    reason_display
                );
                self.log_error(&tag, &msg);
                let alert_msg = format!(
                    "{} 连续卖出失败 {streak} 次，已长冷却 {}min。原因: {}。请人工核查持仓 {}",
                    signal.symbol,
                    js_number_to_string(min),
                    reason_display,
                    addr
                );
                self.notify_live_alert("🛑 卖出熔断", &alert_msg);
            } else {
                let sec = self.ws.sell_failure_cooldown_ms / 1000.0;
                let msg = format!(
                    "live 卖出失败（连败 {streak}/{}），冷却 {}s | {} {}",
                    js_number_to_string(threshold),
                    js_number_to_string(sec),
                    signal.symbol,
                    reason_raw
                );
                self.log_warn(&tag, &msg);
            }
            self.sell_cooldown_until
                .insert(addr, self.now_ms() + cooldown_ms);
            Ok(result)
        } else {
            Ok(result)
        }
    }

    /// `_queueTokenStatusWrite` (sync model: direct update, errors logged).
    pub fn write_token_status(&mut self, token_address: &str, status: &str) -> Result<(), String> {
        let tag = self.exp_tag();
        let repo = match self.ports.token_repo.as_deref() {
            Some(r) => r,
            None => {
                self.log_error(
                    &tag,
                    &format!("更新代币状态失败({status}) | {token_address} TokenRepo 未注入"),
                );
                return Err("TokenRepo 未注入".to_string());
            }
        };
        if let Err(e) = repo.update_token_status(&self.experiment_id, token_address, status) {
            self.log_error(
                &tag,
                &format!("更新代币状态失败({status}) | {token_address} {e}"),
            );
            return Err(e.to_string());
        }
        Ok(())
    }
}

fn pf_current_price(request_price: f64, position_price: f64) -> f64 {
    if request_price != 0.0 && !request_price.is_nan() {
        request_price
    } else {
        position_price
    }
}
