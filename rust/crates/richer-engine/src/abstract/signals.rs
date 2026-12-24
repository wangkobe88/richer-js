//! Signal persistence pipeline & `processSignal` (abstract-engine-mechanisms.md
//! §5.5–§5.7): async insert retry (150ms), metadata write chain, terminal
//! status update, signal row cache, notification filter.

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use richer_core::timer::TimerHandle;

use crate::entities::TradeSignal;
use crate::r#abstract::lifecycle::{AbstractEngine, EngineMode, EngineTaskKind};
use crate::r#abstract::status::{
    build_metadata_update, build_status_update, compose_signal_row,
    normal_blocked_metadata, signal_notification_decision, BuyNotificationState,
    NotificationDecision, SignalRowCache, SIGNAL_INSERT_RETRY_MS,
};

// ───────────────────────────── signal & outcome shapes ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CardTrade {
    pub cards: i64,
    pub before: i64,
    pub after: i64,
}

impl CardTrade {
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("cards".into(), Value::from(self.cards));
        m.insert("before".into(), Value::from(self.before));
        m.insert("after".into(), Value::from(self.after));
        Value::Object(m)
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct TradeOutcome {
    pub success: bool,
    pub reason: Option<String>,
    pub message: Option<String>,
    pub error: Option<String>,
    pub trade_id: Option<String>,
    pub tx_hash: Option<String>,
    pub trade: Option<Value>,
    pub price_usd: Option<f64>,
    pub price_bnb: Option<f64>,
    pub qty_sold: Option<f64>,
    pub bnb_received: Option<f64>,
    pub dust_close: bool,
    pub external_disposal: bool,
    pub graduated_manual: bool,
}

impl TradeOutcome {
    pub fn ok() -> Self {
        Self {
            success: true,
            ..Self::default()
        }
    }
    pub fn fail(reason: impl Into<String>) -> Self {
        Self {
            success: false,
            reason: Some(reason.into()),
            ..Self::default()
        }
    }
    pub fn fail_message(message: impl Into<String>) -> Self {
        Self {
            success: false,
            message: Some(message.into()),
            ..Self::default()
        }
    }
    pub fn with_reason(mut self, reason: impl Into<String>) -> Self {
        self.reason = Some(reason.into());
        self
    }
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("success".into(), Value::Bool(self.success));
        if let Some(v) = &self.reason {
            m.insert("reason".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.message {
            m.insert("message".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.error {
            m.insert("error".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.trade_id {
            m.insert("tradeId".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.tx_hash {
            m.insert("txHash".into(), Value::String(v.clone()));
        }
        if let Some(v) = &self.trade {
            m.insert("trade".into(), v.clone());
        }
        if let Some(v) = self.price_usd {
            m.insert("priceUsd".into(), Value::from(v));
        }
        if let Some(v) = self.price_bnb {
            m.insert("priceBnb".into(), Value::from(v));
        }
        if let Some(v) = self.qty_sold {
            m.insert("qtySold".into(), Value::from(v));
        }
        if let Some(v) = self.bnb_received {
            m.insert("bnbReceived".into(), Value::from(v));
        }
        if self.dust_close {
            m.insert("dustClose".into(), Value::Bool(true));
        }
        if self.external_disposal {
            m.insert("externalDisposal".into(), Value::Bool(true));
        }
        if self.graduated_manual {
            m.insert("graduatedManual".into(), Value::Bool(true));
        }
        Value::Object(m)
    }
}

/// Engine-internal signal object mirroring the JS `signal` literal.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct EngineSignal {
    pub action: String,
    pub symbol: String,
    pub token_address: String,
    pub chain: String,
    pub price: f64,
    pub confidence: f64,
    pub reason: String,
    pub strategy_id: Option<String>,
    pub strategy_name: Option<String>,
    pub cards: Option<Value>,
    pub manual_amount_bnb: Option<f64>,
    pub sell_percentage: Option<f64>,
    pub card_trade: Option<CardTrade>,
    pub buy_price: Option<f64>,
    pub profit_percent: Option<f64>,
    pub hold_duration: Option<f64>,
    pub factors: Option<Value>,
    pub metadata: Map<String, Value>,
    pub timestamp_ms: f64,
}

impl EngineSignal {
    pub fn new_buy(
        symbol: &str,
        token_address: &str,
        chain: &str,
        price: f64,
        reason: &str,
        strategy_id: Option<&str>,
        strategy_name: Option<&str>,
        cards: Option<Value>,
        factors: Value,
        timestamp_ms: f64,
    ) -> Self {
        let mut s = Self {
            action: "buy".to_string(),
            symbol: symbol.to_string(),
            token_address: token_address.to_string(),
            chain: chain.to_string(),
            price,
            confidence: 80.0,
            reason: reason.to_string(),
            strategy_id: strategy_id.map(|x| x.to_string()),
            strategy_name: strategy_name.map(|x| x.to_string()),
            cards,
            factors: Some(factors),
            timestamp_ms,
            ..Self::default()
        };
        s.metadata = Map::new();
        s
    }

    pub fn new_sell(
        symbol: &str,
        token_address: &str,
        chain: &str,
        price: f64,
        reason: &str,
        strategy_id: Option<&str>,
        strategy_name: Option<&str>,
        buy_price: Option<f64>,
        profit_percent: Option<f64>,
        hold_duration: Option<f64>,
        sell_percentage: f64,
        card_trade: Option<CardTrade>,
        metadata: Map<String, Value>,
        factors: Value,
        timestamp_ms: f64,
    ) -> Self {
        Self {
            action: "sell".to_string(),
            symbol: symbol.to_string(),
            token_address: token_address.to_string(),
            chain: chain.to_string(),
            price,
            confidence: 80.0,
            reason: reason.to_string(),
            strategy_id: strategy_id.map(|x| x.to_string()),
            strategy_name: strategy_name.map(|x| x.to_string()),
            cards: None,
            manual_amount_bnb: None,
            sell_percentage: Some(sell_percentage),
            card_trade,
            buy_price,
            profit_percent,
            hold_duration,
            factors: Some(factors),
            metadata,
            timestamp_ms,
        }
    }
}

// ───────────────────────────── pipeline state ─────────────────────────────

#[derive(Debug, Clone, PartialEq)]
enum DeferredOp {
    Metadata {
        signal_id: String,
        additional: Value,
        direct_fields: Option<Value>,
    },
    Status {
        signal_id: String,
        status: String,
        result: Option<Value>,
        signal_row: Option<Value>,
    },
}

#[derive(Debug, Clone)]
struct PendingInsert {
    trade_signal: TradeSignal,
    timer: Option<TimerHandle>,
}

#[derive(Debug, Default)]
pub struct SignalPipeline {
    pub cache: SignalRowCache,
    pending_inserts: HashMap<String, PendingInsert>,
    /// Signal ids whose single 150ms retry also failed (`SignalRowLost`):
    /// metadata/status updates skip instead of hitting a row that does not exist.
    failed_inserts: HashSet<String>,
    deferred: HashMap<String, Vec<DeferredOp>>,
    pub buy_notification_states: HashMap<String, BuyNotificationState>,
    /// Insert retry error logged count (observability for tests).
    pub insert_lost_count: u64,
    pub insert_first_failure_count: u64,
}

impl SignalPipeline {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn pending_insert_count(&self) -> usize {
        self.pending_inserts.len()
    }
}

impl AbstractEngine {
    /// Whether an async signal insert is still pending (failed first attempt,
    /// waiting for the 150ms retry).
    pub fn signal_insert_pending(&self, signal_id: &str) -> bool {
        self.signals.pending_inserts.contains_key(signal_id)
    }

    pub(crate) fn save_signal_once(&mut self, trade_signal: &TradeSignal) -> Result<Option<Value>, String> {
        let row = trade_signal.to_database_format()?;
        let repo = self
            .ports
            .signal_repo
            .as_deref()
            .ok_or_else(|| "SignalRepo 未注入".to_string())?;
        let inserted = repo.insert_signal(&row).map_err(|e| e.to_string())?;
        if inserted.is_object() {
            Ok(Some(inserted))
        } else {
            Ok(None)
        }
    }

    pub fn register_signal_row(&mut self, signal_id: &str, row: Option<&Value>) {
        self.signals.cache.register(signal_id, row);
    }

    /// Virtual `await tradeSignal.save()`.
    pub fn save_virtual_signal(
        &mut self,
        trade_signal: &TradeSignal,
    ) -> Result<(String, Option<Value>), String> {
        let inserted = self.save_signal_once(trade_signal)?;
        let signal_id = trade_signal.id.clone();
        self.register_signal_row(&signal_id, inserted.as_ref());
        Ok((signal_id, inserted))
    }

    /// `_enqueueSignalInsert(tradeSignal)` (LAT-11 live async insert with one
    /// 150ms retry). Returns the pre-generated `signalId`.
    pub fn enqueue_signal_insert(&mut self, trade_signal: TradeSignal) -> String {
        let signal_id = trade_signal.id.clone();
        match self.save_signal_once(&trade_signal) {
            Ok(row) => {
                self.register_signal_row(&signal_id, row.as_ref());
            }
            Err(err) => {
                self.signals.insert_first_failure_count += 1;
                let tag = self.exp_tag();
                self.log_error(
                    &tag,
                    &format!("信号行异步落库失败（150ms 后重试一次）: {err}"),
                );
                let timer = self.schedule_engine_timeout(
                    SIGNAL_INSERT_RETRY_MS,
                    &format!("signal-insert:{signal_id}"),
                    richer_core::timer::TimerKind::Debounce,
                    EngineTaskKind::SignalInsertRetry {
                        signal_id: signal_id.clone(),
                    },
                );
                self.signals.pending_inserts.insert(
                    signal_id.clone(),
                    PendingInsert {
                        trade_signal,
                        timer: Some(timer),
                    },
                );
            }
        }
        signal_id
    }

    /// Run the single 150ms retry for a pending insert. Returns `true` when
    /// the signal row is persisted (or nothing was pending and no earlier
    /// attempt failed) and `false` when the final attempt failed.
    fn complete_signal_insert_retry(&mut self, signal_id: &str) -> bool {
        let pending = match self.signals.pending_inserts.remove(signal_id) {
            Some(p) => p,
            None => return !self.signals.failed_inserts.contains(signal_id),
        };
        let tag = self.exp_tag();
        match self.save_signal_once(&pending.trade_signal) {
            Ok(row) => {
                self.signals.failed_inserts.remove(signal_id);
                self.register_signal_row(signal_id, row.as_ref());
                self.flush_deferred_ops(signal_id);
                true
            }
            Err(err) => {
                self.signals.insert_lost_count += 1;
                self.signals.failed_inserts.insert(signal_id.to_string());
                self.log_error(
                    &tag,
                    &format!(
                        "SignalRowLost 信号行异步落库重试失败（thread_id=1）| signalId={signal_id} error={err}"
                    ),
                );
                self.fail_deferred_ops(signal_id);
                false
            }
        }
    }

    /// `_awaitSignalRowReadyForTrade`: synchronous await of the pending 150ms
    /// retry (LAT-11 trades.signal_id FK). The scheduled timer is cancelled
    /// first so the retry runs exactly once; the injected sleeper models the
    /// `setTimeout(150)`. Only a final failure logs `SignalRowLost`.
    pub fn await_signal_row_ready_for_trade(
        &mut self,
        signal: &EngineSignal,
        signal_id: Option<&str>,
    ) -> bool {
        let sid = match signal_id.filter(|s| !s.is_empty()) {
            Some(s) => s.to_string(),
            None => return true,
        };
        let mut ready = true;
        if let Some(pending) = self.signals.pending_inserts.get(&sid) {
            let timer = pending.timer;
            if let Some(handle) = timer {
                self.clear_engine_timer(handle);
            }
            self.ports.sleeper.sleep_ms(SIGNAL_INSERT_RETRY_MS);
            ready = self.complete_signal_insert_retry(&sid);
        } else if self.signals.failed_inserts.contains(&sid) {
            ready = false;
        }
        if !ready {
            let sym = if signal.symbol.is_empty() {
                signal.token_address.clone()
            } else {
                signal.symbol.clone()
            };
            self.log_error(
                "SignalRowLost",
                &format!(
                    "signal 行未落库（trade 行 FK 将失败，交易按成功收口）| {sym} signalId={sid}"
                ),
            );
        }
        ready
    }

    fn flush_deferred_ops(&mut self, signal_id: &str) {
        let ops = self
            .signals
            .deferred
            .remove(signal_id)
            .unwrap_or_default();
        for op in ops {
            match op {
                DeferredOp::Metadata {
                    signal_id,
                    additional,
                    direct_fields,
                } => {
                    self.update_signal_metadata(&signal_id, &additional, direct_fields.as_ref());
                }
                DeferredOp::Status {
                    signal_id,
                    status,
                    result,
                    signal_row,
                } => {
                    self.update_signal_status(&signal_id, &status, result.as_ref(), signal_row.as_ref());
                }
            }
        }
    }

    fn fail_deferred_ops(&mut self, signal_id: &str) {
        let ops = self
            .signals
            .deferred
            .remove(signal_id)
            .unwrap_or_default();
        let tag = self.exp_tag();
        for op in ops {
            match op {
                DeferredOp::Metadata { .. } => {
                    self.log_warn(&tag, "信号行未落库，跳过元数据更新");
                }
                DeferredOp::Status { .. } => {
                    self.log_error(&tag, "信号行未落库，终态更新跳过");
                }
            }
        }
    }

    /// `_queueSignalMetadataWrite(signalId, metadata)` — chained, swallowed warn.
    pub fn queue_signal_metadata_write(&mut self, signal_id: &str, metadata: Value) {
        if self.signals.pending_inserts.contains_key(signal_id) {
            self.signals
                .deferred
                .entry(signal_id.to_string())
                .or_default()
                .push(DeferredOp::Metadata {
                    signal_id: signal_id.to_string(),
                    additional: metadata,
                    direct_fields: None,
                });
            return;
        }
        self.update_signal_metadata(signal_id, &metadata, None);
    }

    /// `_updateSignalMetadata(signalId, additionalMetadata, directFields=null)`.
    pub fn update_signal_metadata(
        &mut self,
        signal_id: &str,
        additional: &Value,
        direct_fields: Option<&Value>,
    ) {
        let tag = self.exp_tag();
        if !additional.is_object() {
            self.log_warn(&tag, "无效的元数据对象（非对象）");
            return;
        }
        if self.signals.pending_inserts.contains_key(signal_id) {
            self.signals
                .deferred
                .entry(signal_id.to_string())
                .or_default()
                .push(DeferredOp::Metadata {
                    signal_id: signal_id.to_string(),
                    additional: additional.clone(),
                    direct_fields: direct_fields.cloned(),
                });
            return;
        }
        if self.signals.failed_inserts.contains(signal_id) {
            self.log_warn(&tag, "信号行未落库，跳过元数据更新");
            return;
        }
        let current = match self.signals.cache.get(signal_id).cloned() {
            Some(row) => row.get("metadata").cloned().unwrap_or(Value::Null),
            None => match self.ports.signal_repo.as_deref() {
                Some(repo) => match repo.select_metadata(signal_id) {
                    Ok(v) => v,
                    Err(e) => {
                        self.log_error(&tag, &format!("获取信号数据失败: {e}"));
                        return;
                    }
                },
                None => {
                    self.log_error(&tag, "获取信号数据失败: SignalRepo 未注入");
                    return;
                }
            },
        };
        let update = match build_metadata_update(Some(&current), additional, direct_fields) {
            Ok(u) => u,
            Err(e) => {
                self.log_warn(&tag, e);
                return;
            }
        };
        let new_metadata = update.get("metadata").cloned().unwrap_or(Value::Null);
        let repo = match self.ports.signal_repo.as_deref() {
            Some(r) => r,
            None => {
                self.log_error(&tag, "更新信号元数据失败: SignalRepo 未注入");
                self.signals.cache.delete(signal_id);
                return;
            }
        };
        if let Err(e) = repo.update_metadata(signal_id, &new_metadata) {
            self.log_error(&tag, &format!("更新信号元数据失败: {e}"));
            self.signals.cache.delete(signal_id);
            return;
        }
        let mut direct_commits: Vec<(String, Value)> = Vec::new();
        if let Some(df) = direct_fields.and_then(|d| d.as_object()) {
            for key in ["gmgn_security_raw_data", "gmgn_token_info_raw_data"] {
                if let Some(v) = df.get(key) {
                    direct_commits.push((key.to_string(), v.clone()));
                }
            }
        }
        self.signals
            .cache
            .commit_metadata(signal_id, &new_metadata, &direct_commits);
    }

    /// `_updateSignalStatus(signalId, status, result, signalRow=null)`.
    pub fn update_signal_status(
        &mut self,
        signal_id: &str,
        status: &str,
        result: Option<&Value>,
        signal_row: Option<&Value>,
    ) {
        let tag = self.exp_tag();
        if self.signals.pending_inserts.contains_key(signal_id) {
            self.signals
                .deferred
                .entry(signal_id.to_string())
                .or_default()
                .push(DeferredOp::Status {
                    signal_id: signal_id.to_string(),
                    status: status.to_string(),
                    result: result.cloned(),
                    signal_row: signal_row.cloned(),
                });
            return;
        }
        if self.signals.failed_inserts.contains(signal_id) {
            self.log_error(&tag, "信号行未落库，终态更新跳过");
            return;
        }
        let cached_row = self.signals.cache.get(signal_id).cloned();
        let current_metadata = match &cached_row {
            Some(row) => row.get("metadata").cloned().unwrap_or(Value::Null),
            None => match self.ports.signal_repo.as_deref() {
                Some(repo) => match repo.select_metadata(signal_id) {
                    Ok(v) => v,
                    Err(e) => {
                        self.log_error(&tag, &format!("获取信号数据失败: {e}"));
                        return;
                    }
                },
                None => {
                    self.log_error(&tag, "获取信号数据失败: SignalRepo 未注入");
                    return;
                }
            },
        };
        let status_update =
            build_status_update(Some(&current_metadata), status, result, &*self.ports.clock);
        let repo = match self.ports.signal_repo.as_deref() {
            Some(r) => r,
            None => {
                self.log_error(&tag, "更新信号状态失败: SignalRepo 未注入");
                self.signals.cache.delete(signal_id);
                return;
            }
        };
        if let Err(e) = repo.update_status(signal_id, &status_update.update_data) {
            self.log_error(&tag, &format!("更新信号状态失败: {e}"));
            self.signals.cache.delete(signal_id);
            return;
        }
        let base_row = signal_row.or(cached_row.as_ref());
        let composed = compose_signal_row(base_row, &status_update.metadata, status_update.executed);
        self.send_signal_notification_with_filter(signal_id, &status_update.metadata, composed.as_ref());
        self.signals.cache.delete(signal_id);
    }

    fn send_signal_notification_with_filter(
        &mut self,
        signal_id: &str,
        new_metadata: &Value,
        composed: Option<&Value>,
    ) {
        let tag = self.exp_tag();
        if self.mode == EngineMode::Virtual && false {
            return;
        }
        if !self.event_recording_config.enabled {
            return;
        }
        let signal = match composed {
            Some(s) => s.clone(),
            None => match self.ports.signal_repo.as_deref() {
                Some(repo) => match repo.select_full(signal_id) {
                    Ok(Some(row)) => row,
                    Ok(None) => return,
                    Err(e) => {
                        self.log_warn(&tag, &format!("获取信号数据失败: {e}"));
                        return;
                    }
                },
                None => return,
            },
        };
        let decision = signal_notification_decision(
            self.mode.as_str(),
            &self.event_recording_config,
            &signal,
            &mut self.signals.buy_notification_states,
        );
        if decision != NotificationDecision::Send {
            return;
        }
        let experiment_info = crate::r#abstract::status::build_experiment_info(
            Some(&self.experiment_id),
            self.mode.as_str(),
            Some(&self.blockchain),
            self.experiment_row.as_ref(),
        );
        let mut composed_signal = signal.clone();
        if let Some(obj) = composed_signal.as_object_mut() {
            obj.insert("metadata".to_string(), new_metadata.clone());
        }
        if let Some(sink) = self.ports.event_sink.as_ref() {
            if let Err(e) = sink.create_event(&composed_signal, &experiment_info) {
                self.log_warn(&tag, &format!("发送信号通知失败: {e}"));
            }
        }
    }

    /// Normal point-type drop patch (`execution_status=blocked` + reason).
    pub fn normal_drop_patch() -> Value {
        Value::Object(normal_blocked_metadata())
    }

    /// `processSignal(signal, existingSignalId = null)` (§5.5 FourMeme impl).
    pub fn process_signal(
        &mut self,
        signal: &EngineSignal,
        existing_signal_id: Option<&str>,
    ) -> Result<TradeOutcome, String> {
        if !self.initialized && self.experiment_id.is_empty() {
            return Err("引擎未初始化".to_string());
        }
        if self.is_stopped {
            return Ok(TradeOutcome::fail_message("引擎已停止"));
        }
        let mut signal_id = existing_signal_id.map(|s| s.to_string());
        let mut signal_row: Option<Value> = None;

        if signal_id.is_none() {
            let trade_signal = self.build_trade_signal_for_process(signal);
            if self.is_live() {
                let enq_id = self.enqueue_signal_insert(trade_signal);
                signal_id = Some(enq_id);
                signal_row = None;
            } else {
                match self.save_virtual_signal(&trade_signal) {
                    Ok((id, row)) => {
                        signal_id = Some(id);
                        signal_row = row;
                    }
                    Err(e) => return Err(e),
                }
            }
        }
        let signal_id = signal_id.unwrap_or_default();
        let signal_time_iso = crate::traits::iso_from_ms(signal.timestamp_ms);
        let mut metadata = Map::new();
        metadata.insert("signalId".into(), Value::String(signal_id.clone()));
        metadata.insert("loopCount".into(), Value::from(self.loop_count));
        metadata.insert("timestamp".into(), Value::String(signal_time_iso));
        metadata.insert(
            "factors".into(),
            signal.factors.clone().unwrap_or(Value::Null),
        );
        if let Some(ext) = signal.metadata.get("externalMarket") {
            metadata.insert("externalMarket".into(), ext.clone());
        }
        let metadata = Value::Object(metadata);
        let tag = self.exp_tag();
        let action = signal.action.to_lowercase();
        let outcome = if action == "buy" {
            self.execute_buy(signal, Some(&signal_id), &metadata)
        } else if action == "sell" {
            self.execute_sell(signal, Some(&signal_id), &metadata, None)
        } else {
            Ok(TradeOutcome {
                success: false,
                message: Some(format!("未知动作: {}", signal.action)),
                ..TradeOutcome::default()
            })
        };
        match outcome {
            Ok(res) => {
                let result_value = res.to_value();
                let status = if res.success { "executed" } else { "failed" };
                self.update_signal_status(
                    &signal_id,
                    status,
                    Some(&result_value),
                    signal_row.as_ref(),
                );
                Ok(res)
            }
            Err(error) => {
                self.log_error(
                    &tag,
                    &format!("信号执行失败 | signalId={signal_id} error={error}"),
                );
                let fail_value = serde_json::json!({"message": error, "error": error});
                self.update_signal_status(&signal_id, "failed", Some(&fail_value), signal_row.as_ref());
                Ok(TradeOutcome {
                    success: false,
                    message: Some(error),
                    ..TradeOutcome::default()
                })
            }
        }
    }

    fn build_trade_signal_for_process(&self, signal: &EngineSignal) -> TradeSignal {
        let mut meta = signal.metadata.clone();
        if let Some(Value::Object(factors)) = &signal.factors {
            for (k, v) in factors {
                meta.insert(k.clone(), v.clone());
            }
        }
        meta.insert("price".into(), serde_json::json!(signal.price));
        meta.insert(
            "strategyId".into(),
            signal
                .strategy_id
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        meta.insert(
            "strategyName".into(),
            signal
                .strategy_name
                .clone()
                .map(Value::String)
                .unwrap_or(Value::Null),
        );
        let confidence = if signal.confidence != 0.0 && !signal.confidence.is_nan() {
            signal.confidence
        } else {
            0.5
        };
        let id = self.ports.ids.uuid_v4();
        TradeSignal::new_basic(
            id,
            &self.experiment_id,
            &signal.token_address,
            &signal.symbol,
            &signal.chain,
            &signal.action.to_uppercase(),
            &signal.action.to_lowercase(),
            serde_json::json!(confidence),
            if signal.reason.is_empty() { "" } else { &signal.reason },
            Value::Object(meta),
            signal.timestamp_ms,
        )
    }
}

// Timer dispatch hook used by `intervals.rs::on_engine_timer`.
impl AbstractEngine {
    pub fn handle_signal_insert_retry_task(&mut self, signal_id: &str) {
        let _ = self.complete_signal_insert_retry(signal_id);
    }
}
