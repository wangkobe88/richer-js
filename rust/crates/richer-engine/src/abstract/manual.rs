//! Manual trade command queue (`manual_trade_requests`; traders-live §4.8.9;
//! abstract-engine-mechanisms.md §8.4).
//!
//! Web writes rows only; the engine consumes at 2s (`manualTrade` interval):
//! CAS claim pending→executing, reuses `_executeBuy` / `_executeSell` paths
//! (manual buy bypasses gate layer / buy lock / hard exits; manual sell bypasses
//! sell lock / confirm window / takeover gate), refreshes lock mirrors each
//! round, and expires stale pending / crashed executing rows.

use richer_core::js::js_number_to_string;
use serde_json::{Map, Value};

use crate::config::to_js_number;
use crate::entities::{parse_date_ms, TradeSignal};
use crate::r#abstract::lifecycle::{
    factor_map_to_jsval, make_buy_state, AbstractEngine,
};
use crate::r#abstract::sell_path::jsval_number;
use crate::r#abstract::signals::{CardTrade, EngineSignal, TradeOutcome};
use crate::token_pool::BuyDecision;

const MANUAL_TTL_MS: f64 = 600_000.0;

fn json_number(x: f64) -> Value {
    if !x.is_finite() {
        return Value::Null;
    }
    if x == 0.0 {
        return Value::from(0);
    }
    if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_992.0 {
        if x > 0.0 {
            return Value::from(x as u64);
        }
        return Value::from(x as i64);
    }
    serde_json::Number::from_f64(x)
        .map(Value::Number)
        .unwrap_or(Value::Null)
}

fn js_slice(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

fn or_zero(x: f64) -> f64 {
    if x == 0.0 || x.is_nan() {
        0.0
    } else {
        x
    }
}

fn number_of(v: Option<&Value>) -> f64 {
    match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::String(s)) => richer_core::js::js_number_parse_str(s),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        _ => f64::NAN,
    }
}

fn row_str(row: &Value, key: &str) -> String {
    match row.get(key) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => String::new(),
        Some(other) => crate::entities::js_to_string(other),
    }
}

fn row_cards(row: &Value) -> Option<Value> {
    row.get("cards")
        .filter(|v| !v.is_null())
        .cloned()
}

fn trade_tx_display(outcome: &TradeOutcome) -> String {
    match &outcome.tx_hash {
        Some(s) => s.clone(),
        None => "undefined".to_string(),
    }
}

impl AbstractEngine {
    /// `_consumeManualTrades()` — 2s consumer (live + virtual).
    pub fn consume_manual_trades(&mut self) -> Result<(), String> {
        if self.is_stopped || (self.is_live() && self.live_traders.is_empty()) {
            return Ok(());
        }
        if self.ports.manual_store.is_none() {
            return Err("手工交易消费失败: ManualTradeStore 未注入".to_string());
        }
        let exp_id = self.experiment_id.clone();

        // lock mirrors refresh (failure keeps old mirror — conservative blocking)
        let sell_locks = match self.ports.manual_store.as_ref() {
            Some(s) => s.list_manual_locks(&exp_id, "manual_sell_locked"),
            None => Ok(Vec::new()),
        };
        match sell_locks {
            Ok(list) => {
                self.manual_sell_locks = list.into_iter().collect();
            }
            Err(e) => {
                let msg = format!(
                    "停止卖出锁刷新失败（保留旧镜像继续消费）: 停止卖出锁查询失败: {}",
                    e.message
                );
                self.log_error("ManualTrade", &msg);
            }
        }
        let buy_locks = match self.ports.manual_store.as_ref() {
            Some(s) => s.list_manual_locks(&exp_id, "manual_buy_locked"),
            None => Ok(Vec::new()),
        };
        match buy_locks {
            Ok(list) => {
                self.manual_buy_locks = list.into_iter().collect();
            }
            Err(e) => {
                let msg = format!(
                    "禁止买入锁刷新失败（保留旧镜像继续消费）: 禁止买入锁查询失败: {}",
                    e.message
                );
                self.log_error("ManualTrade", &msg);
            }
        }

        let rows = match self.ports.manual_store.as_ref() {
            Some(s) => s.list_open_manual_requests(&exp_id, &["pending", "executing"], 10),
            None => Ok(Vec::new()),
        };
        let rows = match rows {
            Ok(r) => r,
            Err(e) => {
                return Err(format!("手工交易队列查询失败: {}", e.message));
            }
        };
        if rows.is_empty() {
            return Ok(());
        }
        let now = self.now_ms();
        let now_iso = self.now_iso();
        for row in rows {
            let id = row_str(&row, "id");
            let status = row_str(&row, "status");
            let direction = row_str(&row, "direction");
            let token = row_str(&row, "token_address");
            // JS `new Date(row.requested_at).getTime()`: `null` → 0 (always
            // expired); missing/invalid → NaN (never expired).
            let requested_ms = match row.get("requested_at") {
                Some(Value::Null) => 0.0,
                Some(v) => parse_date_ms(v).unwrap_or(f64::NAN),
                None => f64::NAN,
            };
            let expired = now - requested_ms > MANUAL_TTL_MS;
            if expired {
                let is_crashed = status == "executing";
                let new_status = if is_crashed { "failed" } else { "expired" };
                let err_msg = if is_crashed {
                    "执行中断（引擎进程崩溃残留）"
                } else {
                    "排队超时未执行（>10min）"
                };
                let patch = serde_json::json!({
                    "status": new_status,
                    "executed_at": now_iso,
                    "error": err_msg,
                });
                let updated = match self.ports.manual_store.as_ref() {
                    Some(s) => match s.expire_or_fail_crashed(&id, &status, &patch) {
                        Ok(b) => b,
                        Err(_) => false,
                    },
                    None => false,
                };
                if updated {
                    let msg = format!(
                        "手工交易命令滞留清理 | {direction} {token} → {new_status}"
                    );
                    self.log_warn("ManualTrade", &msg);
                }
                continue;
            }
            if status != "pending" {
                continue;
            }
            self.process_manual_trade_request(&row)?;
        }
        Ok(())
    }

    /// `_processManualTradeRequest(row, client)`.
    pub fn process_manual_trade_request(&mut self, row: &Value) -> Result<(), String> {
        let id = row_str(row, "id");
        let direction = row_str(row, "direction");
        let token_address = row_str(row, "token_address");
        let cards = row_cards(row);
        let mut meta = Map::new();
        meta.insert("isManualTrade".into(), Value::Bool(true));
        meta.insert("manualRequestId".into(), Value::String(id.clone()));
        meta.insert(
            "cards".into(),
            cards.clone().unwrap_or(Value::Null),
        );
        let meta = Value::Object(meta);

        // strategy execution mutex: leave pending for next round
        if self.buying_tokens.contains(&token_address)
            || self.selling_tokens.contains(&token_address)
        {
            return Ok(());
        }
        let claimed = match self.ports.manual_store.as_ref() {
            Some(s) => match s.claim_manual_request(&id) {
                Ok(b) => b,
                Err(_) => false,
            },
            None => false,
        };
        if !claimed {
            return Ok(());
        }

        let token = self.get_token(&token_address).cloned();
        let symbol = token
            .as_ref()
            .and_then(|t| t.symbol.clone())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.ports
                    .fa
                    .token_snapshot(&token_address)
                    .and_then(|s| s.symbol)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or_else(|| token_address.chars().take(10).collect());
        let price_usd = self.manual_trade_price_usd(&token_address);

        let result: TradeOutcome = if direction == "buy" {
            if !(price_usd > 0.0) {
                TradeOutcome::fail(
                    "FA 无该 token 价格状态（引擎未见过该票），手工买拒绝：L1 预成交锚缺失",
                )
            } else if token.is_none() {
                TradeOutcome::fail("token 不在本实验监控池，手工买拒绝（买后状态无法推进）")
            } else {
                match self.execute_manual_buy(
                    row,
                    token.as_ref(),
                    &symbol,
                    price_usd,
                    &meta,
                ) {
                    Ok(r) => r,
                    Err(e) => TradeOutcome::fail(if e.is_empty() {
                        "手工交易执行异常".to_string()
                    } else {
                        e
                    }),
                }
            }
        } else {
            match self.execute_manual_sell(row, &symbol, price_usd, &meta) {
                Ok(r) => r,
                Err(e) => TradeOutcome::fail(if e.is_empty() {
                    "手工交易执行异常".to_string()
                } else {
                    e
                }),
            }
        };

        let mut patch = Map::new();
        patch.insert(
            "status".into(),
            Value::String(if result.success { "success" } else { "failed" }.to_string()),
        );
        patch.insert("executed_at".into(), Value::String(self.now_iso()));
        if result.success {
            // JS virtual `_executeSell`/`_executeBuy` (executeTrade) results do
            // not carry qtySold/bnbReceived/priceUsd → request result keys are
            // null; live carries the chain/accounting values.
            let live = self.is_live();
            let mut rmap = Map::new();
            rmap.insert(
                "tradeId".into(),
                result
                    .trade_id
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            rmap.insert(
                "txHash".into(),
                result
                    .tx_hash
                    .clone()
                    .map(Value::String)
                    .unwrap_or(Value::Null),
            );
            rmap.insert(
                "qtySold".into(),
                if live {
                    result.qty_sold.map(json_number).unwrap_or(Value::Null)
                } else {
                    Value::Null
                },
            );
            rmap.insert(
                "bnbReceived".into(),
                if live {
                    result.bnb_received.map(json_number).unwrap_or(Value::Null)
                } else {
                    Value::Null
                },
            );
            rmap.insert(
                "priceUsd".into(),
                if live {
                    result.price_usd.map(json_number).unwrap_or(Value::Null)
                } else {
                    Value::Null
                },
            );
            patch.insert("result".into(), Value::Object(rmap));
        } else {
            let reason = result
                .reason
                .clone()
                .or_else(|| result.message.clone())
                .or_else(|| result.error.clone())
                .unwrap_or_else(|| "未知失败".to_string());
            patch.insert("error".into(), Value::String(js_slice(&reason, 2000)));
        }
        let patch_val = Value::Object(patch);
        if let Some(store) = self.ports.manual_store.as_ref() {
            // JS: `await client.from(...).update(patch).eq('id', id)` never
            // throws on an update error; the engine ignores it and continues
            // with the rest of the batch.
            let _ = store.finalize_manual_request(&id, &patch_val);
        }
        if result.success {
            let side = if direction == "buy" { "买" } else { "卖" };
            let msg = format!(
                "✅ 手工{side}成交 | {} tx={}",
                symbol,
                trade_tx_display(&result)
            );
            self.log_info("ManualTrade", &msg);
        } else {
            let side = if direction == "buy" { "买" } else { "卖" };
            let reason = result
                .reason
                .clone()
                .or_else(|| result.message.clone())
                .unwrap_or_else(|| "未知失败".to_string());
            let msg = format!("❌ 手工{side}失败 | {} {}", symbol, reason);
            self.log_warn("ManualTrade", &msg);
        }
        Ok(())
    }

    /// `_manualTradePriceUsd(tokenAddress)` — factor price first, state×bnbUsd fallback.
    pub fn manual_trade_price_usd(&mut self, token_address: &str) -> f64 {
        let now = self.now_ms();
        let from_factors = match self.ports.fa.build_factor_map(token_address, now) {
            Some(map) => {
                let vals = factor_map_to_jsval(&map);
                or_zero(jsval_number(&vals.prop("currentPrice")).unwrap_or(f64::NAN))
            }
            None => 0.0,
        };
        if from_factors > 0.0 {
            return from_factors;
        }
        let price_bnb = self
            .ports
            .fa
            .token_snapshot(token_address)
            .map(|s| s.current_price_bnb)
            .filter(|n| n.is_finite() && *n != 0.0)
            .unwrap_or(0.0);
        let bnb_usd = self.get_bnb_usd();
        if price_bnb > 0.0 && bnb_usd > 0.0 {
            price_bnb * bnb_usd
        } else {
            0.0
        }
    }

    /// `_executeManualBuy(row, token, symbol, priceUsd, meta)`.
    pub fn execute_manual_buy(
        &mut self,
        row: &Value,
        token: Option<&crate::token_pool::PoolToken>,
        symbol: &str,
        price_usd: f64,
        meta: &Value,
    ) -> Result<TradeOutcome, String> {
        let token = match token {
            Some(t) => t.clone(),
            None => return Ok(TradeOutcome::fail("token 不在本实验监控池，手工买拒绝（买后状态无法推进）")),
        };
        let cards = row_cards(row);
        if cards.is_some() && !self.cards_enabled {
            return Ok(TradeOutcome::fail(
                "卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工买拒绝",
            ));
        }
        let token_address = token.token.clone();
        let now = self.now_ms();
        let reason = match &cards {
            Some(cv) => format!(
                "手动买入 {}卡",
                js_number_to_string(to_js_number(cv))
            ),
            None => "手动买入（显式金额）".to_string(),
        };
        let manual_amount = if cards.is_some() {
            None
        } else {
            Some(number_of(row.get("amount_bnb")))
        };
        let mut signal = EngineSignal::new_buy(
            symbol,
            &token_address,
            "bsc",
            price_usd,
            &reason,
            None,
            Some("手工交易"),
            cards.clone(),
            Value::Object(Map::new()),
            now,
        );
        signal.confidence = 0.0;
        signal.manual_amount_bnb = manual_amount;
        signal.strategy_id = None;
        signal.strategy_name = Some("手工交易".to_string());

        self.buying_tokens.insert(token_address.clone());
        let outcome = self.execute_manual_buy_inner(row, &signal, symbol, price_usd, meta);
        self.buying_tokens.shift_remove(&token_address);
        if let Some(pf) = &self.native_balance_prefetch {
            if pf.token_address == token_address {
                self.native_balance_prefetch = None;
            }
        }
        outcome
    }

    fn execute_manual_buy_inner(
        &mut self,
        row: &Value,
        signal: &EngineSignal,
        symbol: &str,
        price_usd: f64,
        meta: &Value,
    ) -> Result<TradeOutcome, String> {
        let token_address = signal.token_address.clone();
        if self.is_live() {
            self.start_native_balance_prefetch(&token_address);
        }
        self.prefetch_live_nonce();
        let (signal_id, signal_row) = self.save_manual_signal(signal, row)?;
        let mut exec_meta = match meta.as_object() {
            Some(m) => m.clone(),
            None => Map::new(),
        };
        exec_meta.insert("signalId".into(), Value::String(signal_id.clone()));
        let exec_meta = Value::Object(exec_meta);
        let result = self.execute_buy(signal, Some(&signal_id), &exec_meta)?;
        if result.success {
            let now = self.now_ms();
            let exec_price_usd = result
                .price_usd
                .filter(|p| p.is_finite() && *p != 0.0)
                .unwrap_or(price_usd);
            self.token_pool.mark_as_bought(
                &token_address,
                Some("bsc"),
                &BuyDecision {
                    buy_price: Some(exec_price_usd),
                    buy_time: Some(now),
                },
                &*self.ports.clock,
            );
            let buy_price_bnb = self
                .ports
                .fa
                .token_snapshot(&token_address)
                .map(|s| s.current_price_bnb)
                .filter(|v| v.is_finite() && *v != 0.0)
                .unwrap_or(0.0);
            let buy_state = make_buy_state(
                Some(buy_price_bnb),
                Some(exec_price_usd),
                Some(now),
                Some(signal.timestamp_ms),
                result.price_bnb,
            );
            self.ports
                .fa
                .set_buy_state(&token_address, &buy_state, now);
            self.ports
                .fa
                .mark_bought_by_point_type(&token_address, None);
            let _ = self.write_token_status(&token_address, "bought");
        }
        self.finalize_manual_signal(&signal_id, signal_row.as_ref(), &result, symbol);
        Ok(result)
    }

    /// `_executeManualSell(row, symbol, priceUsd, meta)`.
    pub fn execute_manual_sell(
        &mut self,
        row: &Value,
        symbol: &str,
        price_usd: f64,
        meta: &Value,
    ) -> Result<TradeOutcome, String> {
        let token_address = row_str(row, "token_address");
        if !self.is_live() && !(price_usd > 0.0) {
            return Ok(TradeOutcome::fail(
                "virtual 无有效价格（断流/FA 无状态），手工卖拒绝：0 价卖出记 0 所得=脏数据",
            ));
        }
        let cards = row_cards(row);
        if cards.is_some() && !self.cards_enabled {
            return Ok(TradeOutcome::fail(
                "卡牌机制未启用（positionManagement.perCardBNB 缺失），cards 手工卖拒绝",
            ));
        }
        let mut sell_pct_num = number_of(row.get("sell_pct"));
        let mut card_trade: Option<CardTrade> = None;
        let mut reason = "手动卖出 100% 余仓".to_string();
        if let Some(cv) = &cards {
            let token_cards = self.token_cards.get(&token_address).copied().unwrap_or(0);
            if token_cards <= 0 {
                return Ok(TradeOutcome::fail(
                    "卡账本为 0（无卡可卖），cards 手工卖拒绝",
                ));
            }
            let cards_num = to_js_number(cv);
            let sold_n = (cards_num.min(token_cards as f64)) as i64;
            sell_pct_num = if (sold_n as f64) >= (token_cards as f64) {
                1.0
            } else {
                sold_n as f64 / token_cards as f64
            };
            card_trade = Some(CardTrade {
                cards: sold_n,
                before: token_cards,
                after: token_cards - sold_n,
            });
            reason = format!("手动卖出 {sold_n}卡（余卡 {token_cards}）");
        } else if self.cards_enabled {
            let token_cards = self.token_cards.get(&token_address).copied().unwrap_or(0);
            let pct = if sell_pct_num.is_finite() && sell_pct_num > 0.0 && sell_pct_num <= 1.0 {
                sell_pct_num
            } else {
                1.0
            };
            if token_cards > 0 && pct >= 1.0 {
                card_trade = Some(CardTrade {
                    cards: token_cards,
                    before: token_cards,
                    after: 0,
                });
            }
        }
        let sell_pct_final =
            if sell_pct_num.is_finite() && sell_pct_num > 0.0 && sell_pct_num <= 1.0 {
                sell_pct_num
            } else {
                1.0
            };
        let signal_price = if price_usd.is_finite() && price_usd != 0.0 {
            price_usd
        } else {
            0.0
        };
        let now = self.now_ms();
        let mut signal = EngineSignal::new_sell(
            symbol,
            &token_address,
            "bsc",
            signal_price,
            &reason,
            None,
            Some("手工交易"),
            None,
            None,
            None,
            sell_pct_final,
            card_trade,
            Map::new(),
            Value::Object(Map::new()),
            now,
        );
        signal.confidence = 0.0;
        signal.strategy_id = None;
        signal.strategy_name = Some("手工交易".to_string());

        let mut pcs_override: Option<Box<dyn crate::traits::Trader>> = None;
        if self.is_live() {
            let gi = self.live_graduated_info(&token_address);
            if gi.graduated {
                self.ensure_pcs_trader()
                    .map_err(|e| e.message().to_string())?;
                let msg = format!("毕业票手工卖路由 PCS V2 外盘 | {symbol}");
                self.log_info("ManualTrade", &msg);
                pcs_override = self.pcs_trader.take();
            }
        }

        self.selling_tokens.insert(token_address.clone());
        let outcome = self.execute_manual_sell_inner(row, &signal, symbol, meta, &mut pcs_override);
        self.selling_tokens.shift_remove(&token_address);
        if let Some(t) = pcs_override {
            self.pcs_trader = Some(t);
        }
        outcome
    }

    fn execute_manual_sell_inner(
        &mut self,
        row: &Value,
        signal: &EngineSignal,
        symbol: &str,
        meta: &Value,
        pcs_override: &mut Option<Box<dyn crate::traits::Trader>>,
    ) -> Result<TradeOutcome, String> {
        if self.is_live() {
            self.prefetch_live_nonce();
        }
        let (signal_id, signal_row) = self.save_manual_signal(signal, row)?;
        let mut exec_meta = match meta.as_object() {
            Some(m) => m.clone(),
            None => Map::new(),
        };
        exec_meta.insert("signalId".into(), Value::String(signal_id.clone()));
        let exec_meta = Value::Object(exec_meta);
        let override_trader: Option<&mut dyn crate::traits::Trader> = match pcs_override {
            Some(t) => Some(&mut **t),
            None => None,
        };
        let result = self.execute_sell(signal, Some(&signal_id), &exec_meta, override_trader)?;
        self.finalize_manual_signal(&signal_id, signal_row.as_ref(), &result, symbol);
        Ok(result)
    }

    /// `_saveManualSignal(signal, row)`.
    pub fn save_manual_signal(
        &mut self,
        signal: &EngineSignal,
        row: &Value,
    ) -> Result<(String, Option<Value>), String> {
        let id = row_str(row, "id");
        let cards = row_cards(row);
        let mut meta = Map::new();
        meta.insert("isManualTrade".into(), Value::Bool(true));
        meta.insert("manualRequestId".into(), Value::String(id));
        meta.insert("cards".into(), cards.unwrap_or(Value::Null));
        meta.insert(
            "price".into(),
            if signal.price.is_finite() {
                json_number(signal.price)
            } else {
                Value::Null
            },
        );
        meta.insert("strategyId".into(), Value::Null);
        meta.insert("strategyName".into(), Value::String("手工交易".into()));
        let confidence = if signal.confidence != 0.0 && signal.confidence.is_finite() {
            signal.confidence
        } else {
            0.9
        };
        let signal_id = self.ports.ids.uuid_v4();
        let trade_signal = TradeSignal::new_basic(
            signal_id.clone(),
            &self.experiment_id,
            &signal.token_address,
            &signal.symbol,
            if signal.chain.is_empty() { "bsc" } else { &signal.chain },
            &signal.action.to_uppercase(),
            &signal.action.to_lowercase(),
            json_number(confidence),
            &signal.reason,
            Value::Object(meta),
            signal.timestamp_ms,
        );
        let row_value = trade_signal
            .to_database_format()
            .map_err(|e| format!("保存交易信号失败: {e}"))?;
        let inserted = match self.ports.signal_repo.as_deref() {
            Some(repo) => repo
                .insert_signal(&row_value)
                .map_err(|e| format!("保存交易信号失败: {e}"))?,
            None => return Err("保存交易信号失败: SignalRepo 未注入".to_string()),
        };
        let signal_row = if inserted.is_object() {
            Some(inserted)
        } else {
            None
        };
        self.register_signal_row(&signal_id, signal_row.as_ref());
        Ok((signal_id, signal_row))
    }

    /// `_finalizeManualSignal(signalId, signalRow, result)`.
    pub fn finalize_manual_signal(
        &mut self,
        signal_id: &str,
        signal_row: Option<&Value>,
        result: &TradeOutcome,
        _symbol: &str,
    ) {
        let result_value = result.to_value();
        let status = if result.success { "executed" } else { "failed" };
        self.update_signal_status(signal_id, status, Some(&result_value), signal_row);
    }

}
