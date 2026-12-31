//! Virtual restart recovery (`_loadHoldings`, `_restoreHeldTokenPoolState`;
//! abstract-engine-mechanisms.md §8.1, §8.3).

use std::cmp::Ordering;

use richer_core::decimal::{Decimal, DECIMAL20};
use richer_core::js::js_number_to_string;
use richer_fa::types::TokenInfo;
use serde_json::{Map, Value};

use crate::entities::{js_truthy, parse_date_ms};
use crate::js_format::js_to_fixed;
use crate::ledger::InitialPosition;
use crate::r#abstract::lifecycle::{AbstractEngine, EngineError, RestoreAnchor};
use crate::token_pool::BuyDecision;

#[derive(Debug, Clone)]
pub struct HeldTokenRestore {
    pub token_address: String,
    pub buy_price_usd: f64,
    pub buy_time_ms: f64,
    pub point_type: Option<String>,
}

#[derive(Debug, Clone)]
struct LastBuy {
    price: f64,
    time_ms: f64,
    point_type: Option<String>,
}

fn get_any<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    row.get(camel).or_else(|| row.get(snake))
}

fn row_str(row: &Value, camel: &str, snake: &str) -> Option<String> {
    match get_any(row, camel, snake)? {
        Value::String(s) => Some(s.clone()),
        Value::Null => None,
        other => Some(crate::entities::js_to_string(other)),
    }
}

fn js_number_of(v: Option<&Value>) -> f64 {
    match v {
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => richer_core::js::js_number_parse_str(s),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

/// `new Decimal(v)` for replay: strings parse exact decimals, numbers via f64.
fn decimal_of_value(v: Option<&Value>) -> Decimal {
    match v {
        Some(Value::String(s)) if !s.is_empty() => {
            Decimal::from_str_default(s).unwrap_or_else(|_| Decimal::nan(DECIMAL20))
        }
        Some(Value::Number(n)) => {
            Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(f64::NAN))
        }
        Some(v) if js_truthy(v) => {
            Decimal::from_f64_with(DECIMAL20, js_number_of(Some(v)))
        }
        _ => Decimal::from_i64_with(DECIMAL20, 0),
    }
}

fn row_created_ms(row: &Value) -> f64 {
    match get_any(row, "createdAt", "created_at") {
        Some(v) => parse_date_ms(v).unwrap_or(f64::NAN),
        None => f64::NAN,
    }
}

fn compare_created(a: f64, b: f64) -> Ordering {
    if a.is_nan() || b.is_nan() {
        Ordering::Equal
    } else if a < b {
        Ordering::Less
    } else if a > b {
        Ordering::Greater
    } else {
        Ordering::Equal
    }
}

impl AbstractEngine {
    /// Virtual `_loadHoldings()` (§8.1).
    pub fn load_holdings_virtual(&mut self) {
        let tag = self.exp_tag();
        let rows = match self.ports.trade_repo.as_deref() {
            Some(repo) => match repo.get_trades(&self.experiment_id, 10000) {
                Ok(r) => r,
                Err(e) => {
                    self.log_error(&tag, &format!("❌ 加载持仓失败: {e}"));
                    return;
                }
            },
            None => {
                self.log_error(&tag, "❌ 加载持仓失败: TradeRepo 未注入");
                return;
            }
        };
        if rows.is_empty() {
            return;
        }
        let mut trades = rows;
        trades.sort_by(|a, b| compare_created(row_created_ms(a), row_created_ms(b)));
        let mut last_buy_by_token: std::collections::HashMap<String, LastBuy> =
            std::collections::HashMap::new();
        for trade in &trades {
            let success = get_any(trade, "success", "success")
                .map(js_truthy)
                .unwrap_or(false);
            if !success {
                continue;
            }
            let direction = row_str(trade, "tradeDirection", "trade_direction")
                .or_else(|| row_str(trade, "direction", "direction"))
                .unwrap_or_default();
            let token_address = row_str(trade, "tokenAddress", "token_address").unwrap_or_default();
            let is_buy = direction == "buy";
            let token_amount_val = if is_buy {
                get_any(trade, "outputAmount", "output_amount")
            } else {
                get_any(trade, "inputAmount", "input_amount")
            };
            let unit_price_val = get_any(trade, "unitPrice", "unit_price");
            let token_amount = js_number_of(token_amount_val);
            let token_price = js_number_of(unit_price_val);
            if is_buy {
                let point_type = trade
                    .get("metadata")
                    .and_then(|m| m.get("pointType"))
                    .and_then(|p| p.get("type"))
                    .and_then(|t| t.as_str())
                    .map(|s| s.to_string());
                last_buy_by_token.insert(
                    token_address.clone(),
                    LastBuy {
                        price: token_price,
                        time_ms: row_created_ms(trade),
                        point_type,
                    },
                );
            }
            // Card ledger replay (independent of qty/price validity)
            let card_after = trade
                .get("metadata")
                .and_then(|m| m.get("cardTrade"))
                .and_then(|c| c.get("after"))
                .map(|v| js_number_of(Some(v)));
            if let Some(after) = card_after {
                if after.is_finite() {
                    let cards = after as i64;
                    if cards > 0 {
                        self.token_cards.insert(token_address.clone(), cards);
                    } else {
                        self.token_cards.shift_remove(&token_address);
                    }
                }
            }
            if !(token_amount > 0.0) || !(token_price > 0.0) {
                continue;
            }
            let amount_dec = decimal_of_value(token_amount_val);
            let price_dec = decimal_of_value(unit_price_val);
            let first = self.portfolio_manager.execute_trade(
                &self.portfolio_id,
                &token_address,
                &direction,
                &amount_dec,
                &price_dec,
                Some(0.001),
                &*self.ports.clock,
                &*self.ports.ids,
            );
            if let Err(err) = first {
                let mut handled = false;
                if direction == "sell" && err.contains("Insufficient token balance") {
                    let avail = self
                        .portfolio_manager
                        .get_portfolio(&self.portfolio_id)
                        .and_then(|pf| {
                            pf.positions
                                .get(&token_address.to_lowercase())
                                .map(|p| p.amount.clone())
                        });
                    if let Some(avail) = avail {
                        let zero = Decimal::from_i64_with(DECIMAL20, 0);
                        let tolerance = avail.times(&Decimal::from_f64_with(DECIMAL20, 1e-9));
                        if avail.gt(&zero)
                            && amount_dec.minus(&avail).lte(&tolerance)
                        {
                            let _ = self.portfolio_manager.execute_trade(
                                &self.portfolio_id,
                                &token_address,
                                "sell",
                                &avail,
                                &price_dec,
                                Some(0.001),
                                &*self.ports.clock,
                                &*self.ports.ids,
                            );
                            handled = true;
                        }
                    }
                }
                if !handled {
                    self.log_error(
                        &tag,
                        &format!(
                            "⚠️ 持仓重放单票失败已跳过（其余票继续恢复）: {token_address} {direction} {err}"
                        ),
                    );
                }
            }
        }
        let position_addrs: Vec<String> = self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .map(|pf| pf.positions.keys().cloned().collect())
            .unwrap_or_default();
        if !position_addrs.is_empty() {
            let mut held: Vec<HeldTokenRestore> = Vec::new();
            for addr_lower in &position_addrs {
                if let Some(last) = last_buy_by_token.get(addr_lower) {
                    let price = if last.price != 0.0 && !last.price.is_nan() {
                        last.price
                    } else {
                        0.0
                    };
                    let time_ms = if last.time_ms.is_finite() {
                        last.time_ms
                    } else {
                        0.0
                    };
                    held.push(HeldTokenRestore {
                        token_address: addr_lower.clone(),
                        buy_price_usd: price,
                        buy_time_ms: time_ms,
                        point_type: last.point_type.clone(),
                    });
                }
            }
            self.restore_held_token_pool_state(&held);
            let balance = self
                .portfolio_manager
                .get_portfolio(&self.portfolio_id)
                .map(|pf| pf.cash_balance.to_number())
                .unwrap_or(0.0);
            let msg = format!(
                "📦 持仓加载完成: {} 个代币, 余额 {}（FA 锚点待重启后首个 tick 落位: {} 个）",
                position_addrs.len(),
                js_to_fixed(balance, 4),
                self.restore_anchors.len()
            );
            self.log_info(&tag, &msg);
        }
    }

    /// `_restoreHeldTokenPoolState(heldTokens)` (§8.3).
    pub fn restore_held_token_pool_state(&mut self, held: &[HeldTokenRestore]) {
        if held.is_empty() {
            return;
        }
        let tag = self.exp_tag();
        let addrs: Vec<String> = held.iter().map(|h| h.token_address.clone()).collect();
        let meta_rows = match self.ports.token_repo.as_deref() {
            Some(repo) => match repo.get_tokens_meta_for_restore(&self.experiment_id, &addrs) {
                Ok(rows) => rows,
                Err(e) => {
                    self.log_error(&tag, &format!("获取恢复代币元数据失败: {e}"));
                    Vec::new()
                }
            },
            None => {
                self.log_error(&tag, "获取恢复代币元数据失败: TokenRepo 未注入");
                Vec::new()
            }
        };
        let mut meta_by_addr: std::collections::HashMap<String, Value> =
            std::collections::HashMap::new();
        for r in meta_rows {
            if let Some(a) = r.get("token_address").and_then(|v| v.as_str()) {
                meta_by_addr.insert(a.to_string(), r.clone());
            }
        }
        // 税率因子：恢复持仓的代币从全局 token_tax_profiles 批量取（失败只告警）。
        let tax_rows = match self.ports.token_repo.as_deref() {
            Some(repo) => match repo.load_token_tax_batch(&addrs) {
                Ok(rows) => rows,
                Err(e) => {
                    self.log_warn(&tag, &format!("恢复持仓税率档案读取失败（税率因子不注入）: {e}"));
                    Vec::new()
                }
            },
            None => Vec::new(),
        };
        let mut tax_by_addr: std::collections::HashMap<String, Value> =
            std::collections::HashMap::new();
        for r in tax_rows {
            if let Some(a) = r.get("token_address").and_then(|v| v.as_str()) {
                tax_by_addr.insert(a.to_lowercase(), r.clone());
            }
        }
        let now = self.now_ms();
        for h in held {
            let empty = Value::Object(Map::new());
            let meta = meta_by_addr.get(&h.token_address).unwrap_or(&empty);
            let created_at_sec = match meta.get("created_at") {
                Some(v) if js_truthy(v) => parse_date_ms(v).map(|ms| ms / 1000.0),
                _ => None,
            };
            let raw = meta.get("raw_api_data");
            let raw_total_supply = raw
                .and_then(|r| r.get("totalSupply"))
                .map(|v| js_number_of(Some(v)))
                .filter(|n| *n != 0.0 && !n.is_nan())
                .unwrap_or(0.0);
            let symbol = meta
                .get("token_symbol")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let creator = meta
                .get("creator_address")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .or_else(|| {
                    raw.and_then(|r| r.get("creator"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(|s| s.to_string())
                });
            let create_tx = raw
                .and_then(|r| r.get("txHash"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
            let platform = meta
                .get("platform")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string());
            let info = TokenInfo {
                created_at_ms: created_at_sec.map(|s| s * 1000.0),
                total_supply: Some(raw_total_supply),
                name: raw
                    .and_then(|r| r.get("name"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string()),
                symbol: Some(symbol.clone()),
                creator_address: creator.clone(),
                create_tx_hash: create_tx,
                platform: platform.clone(),
                launch_price_bnb: None,
                graduation_threshold_bnb: None,
            };
            self.ports
                .fa
                .register_token(&h.token_address, &info, now);
            if let Some(row) = tax_by_addr.get(&h.token_address.to_lowercase()) {
                if let Some(snap) = richer_fa::snapshot_from_tax_row(row) {
                    self.ports
                        .fa
                        .set_token_tax_factors(&h.token_address, &snap);
                }
            }
            let restore_platform = platform.or_else(|| {
                if self.platforms.len() == 1 {
                    Some(self.platforms[0].clone())
                } else {
                    None
                }
            });
            let mut td = Map::new();
            td.insert("token".into(), Value::String(h.token_address.clone()));
            td.insert("chain".into(), Value::String("bsc".into()));
            if let Some(p) = &restore_platform {
                td.insert("platform".into(), Value::String(p.clone()));
            }
            td.insert("data_source".into(), Value::String("wss".into()));
            td.insert(
                "name".into(),
                Value::String(
                    raw.and_then(|r| r.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string(),
                ),
            );
            td.insert("symbol".into(), Value::String(symbol));
            td.insert(
                "created_at".into(),
                created_at_sec
                    .map(|s| serde_json::json!(s))
                    .unwrap_or(Value::Null),
            );
            td.insert("current_price_usd".into(), Value::Null);
            td.insert(
                "creator_address".into(),
                creator
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            self.token_pool
                .add_token(&Value::Object(td), &*self.ports.clock);
            let buy_time = if h.buy_time_ms != 0.0 && h.buy_time_ms.is_finite() {
                h.buy_time_ms
            } else {
                now
            };
            let bpu = if h.buy_price_usd != 0.0 && !h.buy_price_usd.is_nan() {
                h.buy_price_usd
            } else {
                0.0
            };
            self.token_pool.mark_as_bought(
                &h.token_address,
                Some("bsc"),
                &BuyDecision {
                    buy_price: Some(bpu),
                    buy_time: Some(buy_time),
                },
                &*self.ports.clock,
            );
            self.restore_anchors.insert(
                h.token_address.clone(),
                RestoreAnchor {
                    buy_price_usd: bpu,
                    buy_time,
                    point_type: h.point_type.clone(),
                },
            );
        }
        let _ = js_number_to_string(0.0);
    }
}

// ───────────────────────────── live restart recovery (§8.2) ─────────────────────────────

#[derive(Debug, Clone)]
struct LiveLastBuy {
    price_usd: f64,
    time_ms: f64,
    metadata: Option<Value>,
}

#[derive(Debug, Clone, Default)]
struct LiveBookEntry {
    qty: f64,
    cost_usd: f64,
    last_buy: Option<LiveLastBuy>,
}

fn or_zero(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        0.0
    } else {
        x
    }
}

impl AbstractEngine {
    /// `_loadHoldingsLive()` (traders-live §4.8.3; DIV-M4-001 hook never gated
    /// on watcher presence).
    pub fn load_holdings_live(&mut self) -> Result<(), EngineError> {
        let tag = "FourMemeWssTradingEngine".to_string();
        let rows = match self.ports.trade_repo.as_deref() {
            Some(repo) => match repo.get_trades(&self.experiment_id, 10000) {
                Ok(r) => r,
                Err(e) => {
                    self.log_error("DataService", &format!("获取交易数据失败: {e}"));
                    Vec::new()
                }
            },
            None => {
                self.log_error(&tag, "加载 live 持仓失败: TradeRepo 未注入");
                return Err(EngineError::new("live 持仓加载失败: TradeRepo 未注入"));
            }
        };
        let mut trades = rows;
        trades.sort_by(|a, b| compare_created(row_created_ms(a), row_created_ms(b)));

        let mut book: indexmap::IndexMap<String, LiveBookEntry> = indexmap::IndexMap::new();
        for trade in &trades {
            let success = get_any(trade, "success", "success")
                .map(js_truthy)
                .unwrap_or(false);
            if !success {
                continue;
            }
            let direction = row_str(trade, "tradeDirection", "trade_direction")
                .or_else(|| row_str(trade, "direction", "direction"))
                .unwrap_or_default();
            let token_address = row_str(trade, "tokenAddress", "token_address").unwrap_or_default();
            let is_buy = direction == "buy";
            let qty_val = if is_buy {
                get_any(trade, "outputAmount", "output_amount")
            } else {
                get_any(trade, "inputAmount", "input_amount")
            };
            let price_val = get_any(trade, "unitPrice", "unit_price");
            let qty = or_zero(js_number_of(qty_val));
            let price = or_zero(js_number_of(price_val));

            // card ledger replay (independent of qty/price validity)
            let card_after = trade
                .get("metadata")
                .and_then(|m| m.get("cardTrade"))
                .and_then(|c| c.get("after"))
                .map(|v| js_number_of(Some(v)));
            if let Some(after) = card_after {
                if after.is_finite() {
                    let cards = after as i64;
                    if cards > 0 {
                        self.token_cards.insert(token_address.clone(), cards);
                    } else {
                        self.token_cards.shift_remove(&token_address);
                    }
                }
            }
            if !(qty > 0.0) || !(price > 0.0) {
                continue;
            }
            let mut entry = book.get(&token_address).cloned().unwrap_or_default();
            if is_buy {
                entry.qty += qty;
                entry.cost_usd += qty * price;
                entry.last_buy = Some(LiveLastBuy {
                    price_usd: price,
                    time_ms: row_created_ms(trade),
                    metadata: trade
                        .get("metadata")
                        .filter(|m| js_truthy(m))
                        .cloned(),
                });
            } else if entry.qty > 0.0 {
                let remain_ratio = ((entry.qty - qty) / entry.qty).max(0.0);
                entry.cost_usd *= remain_ratio;
                entry.qty *= remain_ratio;
            }
            book.insert(token_address, entry);
        }

        let mut positions: Vec<InitialPosition> = Vec::new();
        let mut anchor_sources: Vec<(String, f64, Option<LiveLastBuy>)> = Vec::new();
        for (token_address, entry) in &book {
            if !(entry.qty > 0.0) {
                continue;
            }
            let avg_price_usd = entry.cost_usd / entry.qty;
            let on_chain_qty = self.get_on_chain_token_balance(token_address);
            if let Some(q) = on_chain_qty {
                if q <= 0.0 {
                    let msg = format!(
                        "⚠️ 恢复跳过：链上余额为 0（已外部处置）| {} 账面 {}",
                        token_address,
                        js_number_to_string(entry.qty)
                    );
                    self.log_warn(&tag, &msg);
                    continue;
                }
            }
            let final_qty = on_chain_qty.unwrap_or(entry.qty);
            if let Some(q) = on_chain_qty {
                if (q - entry.qty).abs() / entry.qty > 0.01 {
                    let msg = format!(
                        "⚠️ 恢复数量偏差>1%：链上 {} vs 账面 {}（以链上为准）| {}",
                        js_number_to_string(q),
                        js_number_to_string(entry.qty),
                        token_address
                    );
                    self.log_warn(&tag, &msg);
                }
            }
            let price = if avg_price_usd != 0.0 && !avg_price_usd.is_nan() {
                avg_price_usd
            } else {
                entry
                    .last_buy
                    .as_ref()
                    .map(|b| b.price_usd)
                    .filter(|p| *p != 0.0 && !p.is_nan())
                    .unwrap_or(0.0)
            };
            positions.push(InitialPosition {
                token_address: token_address.clone(),
                amount: Decimal::from_f64_with(DECIMAL20, final_qty),
                price: Decimal::from_f64_with(DECIMAL20, price),
                pnl: None,
            });
            anchor_sources.push((token_address.clone(), avg_price_usd, entry.last_buy.clone()));
        }

        self.reconcile_live_cash().map_err(EngineError::new)?;

        if !positions.is_empty() {
            self.portfolio_manager
                .set_initial_positions(&self.portfolio_id, &positions, &*self.ports.clock)
                .map_err(EngineError::new)?;
            let now = self.now_ms();
            let mut held: Vec<HeldTokenRestore> = Vec::new();
            for (token_address, avg, last_buy) in &anchor_sources {
                let last_price = last_buy
                    .as_ref()
                    .map(|b| b.price_usd)
                    .filter(|p| *p != 0.0 && !p.is_nan())
                    .unwrap_or(0.0);
                let buy_price_usd = if *avg != 0.0 && !avg.is_nan() {
                    *avg
                } else {
                    last_price
                };
                let buy_time_ms = match last_buy {
                    Some(b) if b.time_ms.is_finite() && b.time_ms != 0.0 => b.time_ms,
                    _ => now,
                };
                let point_type = last_buy
                    .as_ref()
                    .and_then(|b| b.metadata.as_ref())
                    .and_then(|m| m.get("pointType"))
                    .and_then(|p| p.as_str())
                    .map(|s| s.to_string());
                held.push(HeldTokenRestore {
                    token_address: token_address.clone(),
                    buy_price_usd,
                    buy_time_ms,
                    point_type,
                });
            }
            self.restore_held_token_pool_state(&held);
        }

        let cash_str = self
            .portfolio_manager
            .get_portfolio(&self.portfolio_id)
            .map(|pf| pf.cash_balance.to_fixed(2))
            .unwrap_or_else(|| "0".to_string());
        let bnb_usd = self.get_bnb_usd();
        let msg = format!(
            "📦 live 持仓恢复完成: {} 个代币, cash={} USD 名义（BNB/USD≈{}）",
            positions.len(),
            cash_str,
            js_number_to_string(bnb_usd)
        );
        self.log_info(&tag, &msg);

        // DIV-M4-001: never gated on watcher presence (degraded still registers managed).
        self.register_graduated_holdings_for_external_market();
        Ok(())
    }
}
