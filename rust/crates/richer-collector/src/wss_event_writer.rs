//! Port of `src/collectors/wss-event-writer.js` (spec §9).

use std::cell::RefCell;
use std::collections::VecDeque;
use std::rc::Rc;

use serde_json::{Map, Value};

use crate::config::WR_LOG_TAG;
use crate::sinks::{DbClient, Logger};
use crate::timer_trace::TimerTrace;
use crate::types::{iso_from_ms, js_number_of, truthy};

pub const EVENT_RETRY_MS_DEFAULT: f64 = 30_000.0;
pub const EVENT_ALERT_THRESHOLD_ROWS_DEFAULT: f64 = 1000.0;
pub const EVENT_ALERT_RE_ALERT_MS_DEFAULT: f64 = 600_000.0;

#[derive(Debug, Clone, PartialEq)]
pub struct WssEventWriterConfig {
    pub event_retry_ms: f64,
    pub event_alert_threshold_rows: f64,
    pub event_alert_re_alert_ms: f64,
}

impl Default for WssEventWriterConfig {
    fn default() -> Self {
        Self {
            event_retry_ms: EVENT_RETRY_MS_DEFAULT,
            event_alert_threshold_rows: EVENT_ALERT_THRESHOLD_ROWS_DEFAULT,
            event_alert_re_alert_ms: EVENT_ALERT_RE_ALERT_MS_DEFAULT,
        }
    }
}

impl WssEventWriterConfig {
    /// `config.eventRetryMs || 30000`, `?? 1000`, `?? 600000`.
    pub fn from_json(v: Option<&Value>) -> Self {
        let empty = serde_json::json!({});
        let sec = match v {
            Some(x) if x.is_object() => x,
            _ => &empty,
        };
        // JS `config.eventRetryMs || 30000`; `?? 1000` / `?? 600000`.
        // Use shared JS fallback helpers (numeric strings coerce like JS).
        let retry = {
            let raw = crate::config::js_or_num(
                sec.get("eventRetryMs"),
                EVENT_RETRY_MS_DEFAULT,
            );
            if raw.is_nan() { EVENT_RETRY_MS_DEFAULT } else { raw }
        };
        let alert_threshold = {
            let raw = crate::config::js_nullish_coalesce_num(
                sec.get("eventAlertThresholdRows"),
                EVENT_ALERT_THRESHOLD_ROWS_DEFAULT,
            );
            if raw.is_nan() { EVENT_ALERT_THRESHOLD_ROWS_DEFAULT } else { raw }
        };
        let re_alert = {
            let raw = crate::config::js_nullish_coalesce_num(
                sec.get("eventAlertReAlertMs"),
                EVENT_ALERT_RE_ALERT_MS_DEFAULT,
            );
            if raw.is_nan() { EVENT_ALERT_RE_ALERT_MS_DEFAULT } else { raw }
        };
        Self {
            event_retry_ms: retry,
            event_alert_threshold_rows: alert_threshold,
            event_alert_re_alert_ms: re_alert,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct WssEventRow {
    pub kind: String,
    pub platform: String,
    pub token_address: Value,
    pub payload: Value,
    pub block_time: Value,
    /// Harness raw-row override (e.g. set_field `_queue` rows with arbitrary keys).
    pub raw: Option<Value>,
}

impl WssEventRow {
    pub fn to_json(&self) -> Value {
        if let Some(raw) = &self.raw {
            return raw.clone();
        }
        let mut m = Map::new();
        m.insert("kind".to_string(), Value::String(self.kind.clone()));
        m.insert("platform".to_string(), Value::String(self.platform.clone()));
        m.insert("token_address".to_string(), self.token_address.clone());
        m.insert("payload".to_string(), self.payload.clone());
        m.insert("block_time".to_string(), self.block_time.clone());
        Value::Object(m)
    }

    /// Build row exactly like `enqueue` (WR:76-90).
    pub fn build(kind: &str, platform: &str, info: &Value) -> Self {
        let token_address = if truthy(info.get("token")) {
            info.get("token").cloned().unwrap_or(Value::Null)
        } else {
            Value::Null
        };
        let block_time = if truthy(info.get("blockTimeMs")) {
            let ms = js_number_of(info.get("blockTimeMs"));
            Value::String(iso_from_ms(ms))
        } else {
            Value::Null
        };
        Self {
            kind: kind.to_string(),
            platform: platform.to_string(),
            token_address,
            payload: info.clone(),
            block_time,
            raw: None,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct WssEventWriterStats {
    pub events_written: i64,
    pub events_failed: i64,
    pub queue_peak: i64,
    pub queue_alerts: i64,
}

pub struct WssEventWriter {
    pub cfg: WssEventWriterConfig,
    pub queue: VecDeque<WssEventRow>,
    pub stats: WssEventWriterStats,
    pub started: bool,
    pub stopped: bool,
    pub writing: bool,
    pub queue_alerted: bool,
    pub last_queue_alert_at: f64,
    pub next_retry_at: Option<f64>,
    timer_trace: Option<Rc<RefCell<TimerTrace>>>,
    timer_id: Option<u64>,
}

impl WssEventWriter {
    pub fn new(cfg: WssEventWriterConfig) -> Self {
        Self {
            cfg,
            queue: VecDeque::new(),
            stats: WssEventWriterStats::default(),
            started: false,
            stopped: false,
            writing: false,
            queue_alerted: false,
            last_queue_alert_at: 0.0,
            next_retry_at: None,
            timer_trace: None,
            timer_id: None,
        }
    }

    pub fn set_timer_trace(&mut self, trace: Rc<RefCell<TimerTrace>>) {
        self.timer_trace = Some(trace);
    }

    /// Earliest pending retry timer due (None when stopped/not started).
    pub fn next_due(&self) -> Option<f64> {
        if self.stopped || !self.started {
            return None;
        }
        self.next_retry_at
    }

    /// `start()`: idempotent; schedules 30s retry interval. A stopped writer
    /// can be re-opened in the same process (`stopped` cleared, retry timer
    /// re-armed; QA M5 N3) so queued rows drain on subsequent pumps.
    pub fn start(&mut self, logger: &dyn Logger, now_ms: f64) {
        if self.next_retry_at.is_some() {
            return;
        }
        self.stopped = false;
        self.started = true;
        let due = now_ms + self.cfg.event_retry_ms;
        if let Some(tr) = &self.timer_trace {
            let id = tr
                .borrow_mut()
                .schedule("interval", self.cfg.event_retry_ms, due);
            self.timer_id = Some(id);
        }
        self.next_retry_at = Some(due);
        let _ = logger;
    }

    /// Timer pump for the retry interval (setInterval semantics).
    pub fn pump_timers(
        &mut self,
        now_ms: f64,
        db: &mut dyn DbClient,
        logger: &dyn Logger,
    ) {
        if self.stopped || !self.started {
            return;
        }
        let mut guard = 0;
        while let Some(due) = self.next_retry_at {
            if now_ms < due {
                break;
            }
            guard += 1;
            if guard > 100_000 {
                break;
            }
            if let Some(tr) = &self.timer_trace {
                if let Some(id) = self.timer_id {
                    tr.borrow_mut().fire_interval(id, now_ms);
                }
            }
            self.next_retry_at = Some(due + self.cfg.event_retry_ms);
            self.flush(db, now_ms, logger);
        }
    }

    /// `enqueue(kind, platform, info)` — tries immediate insert; failures (incl.
    /// pre-`start()` with unavailable supabase) push into the retry queue and
    /// bump the watermark (OQ Q7 lifecycle boundary replicated verbatim).
    pub fn enqueue(
        &mut self,
        kind: &str,
        platform: &str,
        info: &Value,
        db: Option<&mut dyn DbClient>,
        now_ms: f64,
        logger: &dyn Logger,
    ) -> WssEventRow {
        let row = WssEventRow::build(kind, platform, info);
        let write_ok = match db {
            Some(client) => match self.write(&row, client) {
                Ok(()) => true,
                Err(_) => false,
            },
            None => false,
        };
        if !write_ok {
            self.queue.push_back(row.clone());
            self.check_queue_watermark(now_ms, logger);
            let token = info.get("token").cloned();
            let token_str = match token {
                Some(Value::String(s)) => s,
                Some(Value::Null) => "null".to_string(),
                None => "undefined".to_string(),
                Some(v) => js_num_or_json(&v),
            };
            logger.warn(&format!(
                "event 落库失败进重试队列 | kind={} platform={} token={} queue={}",
                kind,
                platform,
                token_str,
                self.queue.len()
            ));
        }
        row
    }

    fn write(&mut self, row: &WssEventRow, db: &mut dyn DbClient) -> Result<(), String> {
        // Before start(), JS `_supabase` is null -> `_write` throws TypeError
        // (sync inside async -> rejected promise), which enqueue/flush catch.
        if !self.started {
            return Err("Cannot read properties of null (reading 'from')".to_string());
        }
        let arr = vec![row.to_json()];
        match db.insert("wss_events", &arr) {
            Ok(()) => {
                self.stats.events_written += 1;
                Ok(())
            }
            Err(e) => Err(e.message),
        }
    }

    /// `_flush()` — per-row independent retry; survivors preserve relative order.
    pub fn flush(
        &mut self,
        db: &mut dyn DbClient,
        now_ms: f64,
        logger: &dyn Logger,
    ) {
        let mut no_inject = |_n: usize| -> Option<WssEventRow> { None };
        self.flush_with_inject(db, now_ms, logger, &mut no_inject);
    }

    /// Same as [`flush`] with a hook invoked before each row write (allows tests
    /// to enqueue during a flush — JS batch 4b "flush 中 enqueue 不丢").
    pub fn flush_with_inject(
        &mut self,
        db: &mut dyn DbClient,
        now_ms: f64,
        logger: &dyn Logger,
        inject: &mut dyn FnMut(usize) -> Option<WssEventRow>,
    ) {
        if self.writing || self.queue.is_empty() {
            return;
        }
        self.writing = true;
        let mut survivors: VecDeque<WssEventRow> = VecDeque::new();
        let mut failed = 0i64;
        let mut first_err: Option<String> = None;
        let mut attempted = 0usize;
        loop {
            if let Some(extra) = inject(attempted) {
                self.queue.push_back(extra);
            }
            let row = match self.queue.pop_front() {
                Some(r) => r,
                None => break,
            };
            attempted += 1;
            match self.write(&row, db) {
                Ok(()) => {}
                Err(e) => {
                    self.stats.events_failed += 1;
                    failed += 1;
                    if first_err.is_none() {
                        first_err = Some(e);
                    }
                    survivors.push_back(row);
                }
            }
        }
        self.queue = survivors;
        self.writing = false;
        if failed > 0 {
            let msg = first_err.unwrap_or_else(|| "undefined".to_string());
            logger.warn(&format!(
                "events 重试 {} 条失败保留（下轮再试） | queue={} 首错: {}",
                failed,
                self.queue.len(),
                msg
            ));
        }
        self.check_queue_watermark(now_ms, logger);
    }

    pub fn check_queue_watermark(&mut self, now_ms: f64, logger: &dyn Logger) {
        let len = self.queue.len() as i64;
        if len > self.stats.queue_peak {
            self.stats.queue_peak = len;
        }
        let threshold = self.cfg.event_alert_threshold_rows;
        if (len as f64) > threshold {
            if !self.queue_alerted
                || now_ms - self.last_queue_alert_at >= self.cfg.event_alert_re_alert_ms
            {
                self.queue_alerted = true;
                self.last_queue_alert_at = now_ms;
                self.stats.queue_alerts += 1;
                logger.error(&format!(
                    "重试队列高水位 | queue={} > {}（per-row 重试继续，绝不丢事件）",
                    len,
                    crate::types::js_num_to_string(threshold)
                ));
            }
        } else if self.queue_alerted && (len as f64) <= threshold {
            self.queue_alerted = false;
            logger.info(&format!("重试队列回落 | queue={}", len));
        }
    }

    pub fn stop(&mut self, db: &mut dyn DbClient, now_ms: f64, logger: &dyn Logger) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        if let Some(tr) = &self.timer_trace {
            if let Some(id) = self.timer_id.take() {
                tr.borrow_mut().clear(id);
            }
        }
        self.next_retry_at = None;
        self.flush(db, now_ms, logger);
        if !self.queue.is_empty() {
            let mut kinds: Vec<String> = Vec::new();
            for row in &self.queue {
                if !kinds.iter().any(|k| k == &row.kind) {
                    kinds.push(row.kind.clone());
                }
            }
            logger.error(&format!(
                "停机残余 {} 条 event 未落库（kind={}）——token_create 残余=对应 token 永久不可见",
                self.queue.len(),
                kinds.join(",")
            ));
        }
        let _ = WR_LOG_TAG;
    }

    pub fn get_stats(&self) -> Value {
        let mut m = Map::new();
        m.insert(
            "eventsWritten".to_string(),
            Value::from(self.stats.events_written),
        );
        m.insert(
            "eventsFailed".to_string(),
            Value::from(self.stats.events_failed),
        );
        m.insert("queuePeak".to_string(), Value::from(self.stats.queue_peak));
        m.insert(
            "queueAlerts".to_string(),
            Value::from(self.stats.queue_alerts),
        );
        m.insert(
            "queueLength".to_string(),
            Value::from(self.queue.len() as i64),
        );
        Value::Object(m)
    }
}

fn js_num_or_json(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => crate::types::js_num_to_string(n.as_f64().unwrap_or(f64::NAN)),
        Value::Bool(b) => b.to_string(),
        _ => "null".to_string(),
    }
}
