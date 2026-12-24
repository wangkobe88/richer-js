//! Mirror of `src/web/services/ExperimentDataService.js` W2 methods (read paths
//! + pagination + profile merge + error-swallow semantics).

use std::collections::{HashMap, HashSet};

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::db::DbError;
use crate::ids::IdGenerator;
use crate::js;
use crate::repo::{self, Query};

use super::entities::{signal_to_json, trade_to_json};

const DB_BATCH_CONCURRENCY: usize = 8;
const SIGNAL_ID_RE_LEN: usize = 36;

pub fn is_signal_id(v: &Value) -> bool {
    if let Value::String(s) = v {
        let b = s.as_bytes();
        if b.len() != SIGNAL_ID_RE_LEN {
            return false;
        }
        let pattern = [8usize, 4, 4, 4, 12];
        let mut idx = 0usize;
        for (pi, seg_len) in pattern.iter().enumerate() {
            for _ in 0..*seg_len {
                let c = b[idx];
                if !c.is_ascii_hexdigit() {
                    return false;
                }
                idx += 1;
            }
            if pi < pattern.len() - 1 {
                if b[idx] != b'-' {
                    return false;
                }
                idx += 1;
            }
        }
        true
    } else {
        false
    }
}

#[derive(Debug, Clone, Default)]
pub struct TradesOptions {
    pub success: Option<Value>,
    pub direction: Option<Value>,
    pub token_address: Option<Value>,
    pub limit: f64,
    pub offset: f64,
}

#[derive(Debug, Clone, Default)]
pub struct SignalsOptions {
    pub action: Option<Value>,
    pub signal_type: Option<Value>,
    pub exclude_signal_type: Option<Value>,
    pub token_address: Option<Value>,
    pub limit: f64,
    pub offset: f64,
    pub limit_is_default: bool,
}

#[derive(Debug, Clone, Default)]
pub struct TokensOptions {
    pub status: Option<Value>,
    pub limit: Option<f64>,
    pub offset: Option<f64>,
    pub light: bool,
    pub sort_by: Option<String>,
    pub sort_order: Option<String>,
}

pub struct DataService<'a> {
    pub state: &'a WebAppState,
}

fn db_err_msg(e: &DbError) -> String {
    e.message.clone()
}

impl<'a> DataService<'a> {
    pub fn new(state: &'a WebAppState) -> Self {
        Self { state }
    }

    fn db(&self) -> &dyn crate::db::WebDb {
        self.state.db.as_ref()
    }

    fn now_ms(&self) -> f64 {
        self.state.clock.now_ms()
    }

    fn now_iso(&self) -> String {
        js::now_iso(self.state.clock.as_ref())
    }

    fn ids(&self) -> &dyn IdGenerator {
        self.state.ids.as_ref()
    }

    /// `_getTargetExperimentIdForTokens`: backtest redirect via
    /// `experiments.config.backtest.sourceExperimentId`; any error → same id.
    fn target_experiment_id(&self, experiment_id: &str) -> String {
        let q = Query::select("experiments", "config")
            .eq_str("id", experiment_id)
            .single();
        let row = match repo::exec(self.db(), q) {
            Ok(mut r) => r.rows.pop(),
            Err(_) => None,
        };
        let row = match row {
            Some(r) => r,
            None => return experiment_id.to_string(),
        };
        let mut config = match row.get("config") {
            Some(c) => c.clone(),
            None => return experiment_id.to_string(),
        };
        if let Value::String(s) = &config {
            match serde_json::from_str::<Value>(s) {
                Ok(parsed) => config = parsed,
                Err(_) => return experiment_id.to_string(),
            }
        }
        if let Some(src) = js::prop(Some(&config), "backtest")
            .and_then(|b| js::prop(Some(b), "sourceExperimentId"))
        {
            if js::truthy(src) {
                return js::to_string_js(src);
            }
        }
        experiment_id.to_string()
    }

    /// `getTrades` raw DB rows (error caught → []).
    pub fn fetch_trade_rows(&self, experiment_id: &str, options: &TradesOptions) -> Vec<Value> {
        let offset = js::js_parse_int(Some(&js::js_num_value(options.offset)), None);
        let mut current_offset = if offset.is_nan() || offset == 0.0 {
            0i64
        } else {
            offset as i64
        };
        let mut limit = {
            let v = js::js_parse_int(Some(&js::js_num_value(options.limit)), None);
            if v.is_nan() || v == 0.0 {
                100.0
            } else {
                v
            }
        };
        if limit > 10000.0 {
            limit = 10000.0;
        }
        let mut remaining = limit;
        let mut all_data: Vec<Value> = Vec::new();
        while remaining > 0.0 {
            let page_size = remaining.min(1000.0);
            let mut q = Query::select("trades", "*").eq_str("experiment_id", experiment_id);
            if let Some(success) = &options.success {
                let want = matches!(success, Value::String(s) if s == "true");
                q = q.eq("success", Value::Bool(want));
            }
            if let Some(d) = &options.direction {
                if js::truthy(d) {
                    q = q.eq("trade_direction", d.clone());
                }
            }
            if let Some(ta) = &options.token_address {
                if js::truthy(ta) {
                    q = q.eq("token_address", ta.clone());
                }
            }
            q = q
                .range(current_offset, current_offset + page_size as i64 - 1)
                .order("created_at", false);
            let data = match repo::rows(self.db(), q) {
                Ok(rows) => rows,
                Err(_) => return Vec::new(),
            };
            if data.is_empty() {
                break;
            }
            let len = data.len();
            all_data.extend(data);
            remaining -= len as f64;
            current_offset += len as i64;
            if (len as f64) < page_size {
                break;
            }
        }
        all_data
    }

    pub fn get_formatted_trades(&self, experiment_id: &str, options: &TradesOptions) -> Value {
        let rows = self.fetch_trade_rows(experiment_id, options);
        let arr: Vec<Value> = rows
            .iter()
            .map(|r| trade_to_json(r, self.ids()))
            .collect();
        let filters = super::obj(vec![
            ("success", options.success.clone()),
            ("direction", options.direction.clone()),
            ("tokenAddress", options.token_address.clone()),
            ("limit", Some(js::js_num_value(options.limit))),
            ("offset", Some(js::js_num_value(options.offset))),
        ]);
        let mut metadata = Map::new();
        metadata.insert(
            "experimentId".to_string(),
            Value::String(experiment_id.to_string()),
        );
        metadata.insert("timestamp".to_string(), Value::String(self.now_iso()));
        metadata.insert("filters".to_string(), filters);
        let mut obj = Map::new();
        obj.insert("success".to_string(), Value::Bool(true));
        obj.insert("data".to_string(), Value::Array(arr.clone()));
        obj.insert("trades".to_string(), Value::Array(arr.clone()));
        obj.insert("count".to_string(), Value::from(arr.len()));
        obj.insert("metadata".to_string(), Value::Object(metadata));
        Value::Object(obj)
    }

    /// `getSignals` raw DB rows (error caught → []).
    pub fn fetch_signal_rows(&self, experiment_id: &str, options: &SignalsOptions) -> Vec<Value> {
        let offset = js::js_parse_int(Some(&js::js_num_value(options.offset)), None);
        let mut current_offset = if offset.is_nan() || offset == 0.0 {
            0i64
        } else {
            offset as i64
        };
        let mut limit = {
            let v = js::js_parse_int(Some(&js::js_num_value(options.limit)), None);
            if v.is_nan() || v == 0.0 {
                1000.0
            } else {
                v
            }
        };
        if options.limit_is_default && limit == 100.0 {
            limit = 1000.0;
        }
        if limit > 10000.0 {
            limit = 10000.0;
        }
        let mut remaining = limit;
        let mut all_data: Vec<Value> = Vec::new();
        let has_token = options
            .token_address
            .as_ref()
            .map(js::truthy)
            .unwrap_or(false);
        while remaining > 0.0 {
            let page_size = remaining.min(1000.0);
            let mut q = Query::select("strategy_signals", "*").eq_str("experiment_id", experiment_id);
            if let Some(ta) = &options.token_address {
                if js::truthy(ta) {
                    q = q.eq("token_address", ta.clone());
                }
            }
            if let Some(a) = &options.action {
                if js::truthy(a) {
                    q = q.eq("action", a.clone());
                }
            }
            if let Some(st) = &options.signal_type {
                if js::truthy(st) {
                    q = q.eq("signal_type", st.clone());
                }
            }
            if let Some(ex) = &options.exclude_signal_type {
                if js::truthy(ex) {
                    q = q.neq("signal_type", ex.clone());
                }
            }
            q = q.range(current_offset, current_offset + page_size as i64 - 1);
            if has_token {
                q = q.order("created_at", false);
            } else {
                q = q.order("action", false).order("created_at", false);
            }
            let data = match repo::rows(self.db(), q) {
                Ok(rows) => rows,
                Err(_) => return Vec::new(),
            };
            if data.is_empty() {
                break;
            }
            let len = data.len();
            all_data.extend(data);
            remaining -= len as f64;
            current_offset += len as i64;
            if (len as f64) < page_size {
                break;
            }
        }
        all_data
    }

    pub fn get_formatted_signals(&self, experiment_id: &str, options: &SignalsOptions) -> Value {
        let rows = self.fetch_signal_rows(experiment_id, options);
        let now_ms = self.now_ms();
        let arr: Vec<Value> = rows
            .iter()
            .map(|r| signal_to_json(r, self.ids(), now_ms))
            .collect();
        let filters = super::obj(vec![
            ("action", options.action.clone()),
            ("signalType", options.signal_type.clone()),
            ("excludeSignalType", options.exclude_signal_type.clone()),
            ("tokenAddress", options.token_address.clone()),
            ("limit", Some(js::js_num_value(options.limit))),
            ("offset", Some(js::js_num_value(options.offset))),
        ]);
        let mut metadata = Map::new();
        metadata.insert(
            "experimentId".to_string(),
            Value::String(experiment_id.to_string()),
        );
        metadata.insert("timestamp".to_string(), Value::String(self.now_iso()));
        metadata.insert("filters".to_string(), filters);
        let mut obj = Map::new();
        obj.insert("success".to_string(), Value::Bool(true));
        obj.insert("signals".to_string(), Value::Array(arr.clone()));
        obj.insert("count".to_string(), Value::from(arr.len()));
        obj.insert("metadata".to_string(), Value::Object(metadata));
        Value::Object(obj)
    }

    /// `getExperimentStats`: interleaved trades/signals pagination matching the
    /// JS `Promise.all` microtask order, then OQ-13 counts (direction/tradeType
    /// are absent on Trade entities → buy/sell/virtual/live always 0).
    pub fn get_experiment_stats(&self, experiment_id: &str) -> Value {
        struct FetchState {
            offset: i64,
            remaining: f64,
            all: Vec<Value>,
            done: bool,
            failed: bool,
        }
        fn trade_step(
            svc: &DataService,
            experiment_id: &str,
            opts: &TradesOptions,
            st: &mut FetchState,
        ) {
            if st.done {
                return;
            }
            let page_size = st.remaining.min(1000.0);
            let mut q = Query::select("trades", "*").eq_str("experiment_id", experiment_id);
            if let Some(success) = &opts.success {
                let want = matches!(success, Value::String(s) if s == "true");
                q = q.eq("success", Value::Bool(want));
            }
            if let Some(d) = &opts.direction {
                if js::truthy(d) {
                    q = q.eq("trade_direction", d.clone());
                }
            }
            if let Some(ta) = &opts.token_address {
                if js::truthy(ta) {
                    q = q.eq("token_address", ta.clone());
                }
            }
            q = q
                .range(st.offset, st.offset + page_size as i64 - 1)
                .order("created_at", false);
            match repo::rows(svc.db(), q) {
                Ok(data) => {
                    if data.is_empty() {
                        st.done = true;
                        return;
                    }
                    let len = data.len();
                    st.all.extend(data);
                    st.remaining -= len as f64;
                    st.offset += len as i64;
                    if (len as f64) < page_size || st.remaining <= 0.0 {
                        st.done = true;
                    }
                }
                Err(_) => {
                    st.failed = true;
                    st.all.clear();
                    st.done = true;
                }
            }
        }
        fn signal_step(
            svc: &DataService,
            experiment_id: &str,
            opts: &SignalsOptions,
            st: &mut FetchState,
        ) {
            if st.done {
                return;
            }
            let page_size = st.remaining.min(1000.0);
            let mut q =
                Query::select("strategy_signals", "*").eq_str("experiment_id", experiment_id);
            if let Some(ta) = &opts.token_address {
                if js::truthy(ta) {
                    q = q.eq("token_address", ta.clone());
                }
            }
            if let Some(a) = &opts.action {
                if js::truthy(a) {
                    q = q.eq("action", a.clone());
                }
            }
            if let Some(x) = &opts.signal_type {
                if js::truthy(x) {
                    q = q.eq("signal_type", x.clone());
                }
            }
            if let Some(x) = &opts.exclude_signal_type {
                if js::truthy(x) {
                    q = q.neq("signal_type", x.clone());
                }
            }
            q = q.range(st.offset, st.offset + page_size as i64 - 1);
            if opts
                .token_address
                .as_ref()
                .map(js::truthy)
                .unwrap_or(false)
            {
                q = q.order("created_at", false);
            } else {
                q = q.order("action", false).order("created_at", false);
            }
            match repo::rows(svc.db(), q) {
                Ok(data) => {
                    if data.is_empty() {
                        st.done = true;
                        return;
                    }
                    let len = data.len();
                    st.all.extend(data);
                    st.remaining -= len as f64;
                    st.offset += len as i64;
                    if (len as f64) < page_size || st.remaining <= 0.0 {
                        st.done = true;
                    }
                }
                Err(_) => {
                    st.failed = true;
                    st.all.clear();
                    st.done = true;
                }
            }
        }

        let trade_opts = TradesOptions {
            success: None,
            direction: None,
            token_address: None,
            limit: 10000.0,
            offset: 0.0,
        };
        let signal_opts = SignalsOptions {
            action: None,
            signal_type: None,
            exclude_signal_type: None,
            token_address: None,
            limit: 10000.0,
            offset: 0.0,
            limit_is_default: false,
        };
        let mut ts = FetchState {
            offset: 0,
            remaining: 10000.0,
            all: Vec::new(),
            done: false,
            failed: false,
        };
        let mut ss = FetchState {
            offset: 0,
            remaining: 10000.0,
            all: Vec::new(),
            done: false,
            failed: false,
        };
        trade_step(self, experiment_id, &trade_opts, &mut ts);
        signal_step(self, experiment_id, &signal_opts, &mut ss);
        while !ts.done || !ss.done {
            if !ts.done {
                trade_step(self, experiment_id, &trade_opts, &mut ts);
            }
            if !ss.done {
                signal_step(self, experiment_id, &signal_opts, &mut ss);
            }
        }
        let trades = if ts.failed { Vec::new() } else { ts.all };
        let signals = if ss.failed { Vec::new() } else { ss.all };

        let total_trades = trades.len();
        let successful = trades
            .iter()
            .filter(|row| {
                let success = match row.get("success") {
                    Some(Value::Null) | None => &Value::Bool(false),
                    Some(v) => v,
                };
                js::truthy(success)
            })
            .count();
        let total_signals = signals.len();
        let buy_signals = signals
            .iter()
            .filter(|row| matches!(row.get("signal_type"), Some(Value::String(s)) if s == "BUY"))
            .count();
        let sell_signals = signals
            .iter()
            .filter(|row| matches!(row.get("signal_type"), Some(Value::String(s)) if s == "SELL"))
            .count();
        let success_rate = if total_trades > 0 {
            js::js_to_fixed(successful as f64 / total_trades as f64 * 100.0, 2)
                .parse::<f64>()
                .unwrap_or(0.0)
        } else {
            0.0
        };
        let trades_obj = super::obj_req(vec![
            ("total", Value::from(total_trades)),
            ("successful", Value::from(successful)),
            ("failed", Value::from(total_trades - successful)),
            ("successRate", js::js_num_value(success_rate)),
            ("buy", Value::from(0)),
            ("sell", Value::from(0)),
            ("virtual", Value::from(0)),
            ("live", Value::from(0)),
        ]);
        let signals_obj = super::obj_req(vec![
            ("total", Value::from(total_signals)),
            ("buy", Value::from(buy_signals)),
            ("sell", Value::from(sell_signals)),
        ]);
        let summary_obj = super::obj_req(vec![
            ("totalTrades", Value::from(total_trades)),
            ("totalSignals", Value::from(total_signals)),
            ("successRate", js::js_num_value(success_rate)),
        ]);
        super::obj_req(vec![
            ("trades", trades_obj),
            ("signals", signals_obj),
            ("summary", summary_obj),
        ])
    }

    /// `getSignalPointTypesBySignalIds` — errors propagate.
    pub fn get_signal_point_types(
        &self,
        experiment_id: &str,
        signal_ids: &[Value],
    ) -> Result<Vec<Value>, DbError> {
        let mut ids: Vec<String> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for item in signal_ids {
            if let Value::String(s) = item {
                if !s.is_empty() && seen.insert(s.clone()) {
                    ids.push(s.clone());
                }
            }
        }
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut all_rows: Vec<Value> = Vec::new();
        for chunk in ids.chunks(100) {
            let vals: Vec<Value> = chunk.iter().map(|s| Value::String(s.clone())).collect();
            let q = Query::select("strategy_signals", "id, token_address, metadata->pointType")
                .eq_str("experiment_id", experiment_id)
                .in_list("id", vals);
            let rows = repo::rows(self.db(), q)?;
            all_rows.extend(rows);
        }
        Ok(all_rows
            .iter()
            .map(|r| {
                super::obj_req(vec![
                    ("signal_id", r.get("id").cloned().unwrap_or(Value::Null)),
                    (
                        "token_address",
                        r.get("token_address").cloned().unwrap_or(Value::Null),
                    ),
                    (
                        "point_type",
                        r.get("pointType").cloned().unwrap_or(Value::Null),
                    ),
                ])
            })
            .collect())
    }

    fn categorize_rejection_reason(reason: &Value) -> Result<String, String> {
        if !js::truthy(reason) {
            return Ok("未知原因".to_string());
        }
        let text = match reason {
            Value::String(s) => s.clone(),
            _ => return Err("reason.toLowerCase is not a function".to_string()),
        };
        let r = text.to_lowercase();
        if r.contains("negative_dev") || r.contains("负面dev") {
            return Ok("Dev钱包负面".to_string());
        }
        if r.contains("黑名单") || r.contains("blacklist") {
            return Ok("黑/白名单检查".to_string());
        }
        if r.contains("早期参与者")
            || r.contains("pretrader")
            || r.contains("volumepermin")
            || r.contains("countpermin")
            || r.contains("highvaluepermin")
        {
            return Ok("早期参与者指标".to_string());
        }
        if r.contains("dev持仓") || r.contains("devholding") {
            return Ok("Dev持仓超标".to_string());
        }
        if r.contains("大额持仓") || r.contains("maxholding") || r.contains("largeholding") {
            return Ok("大额持仓超标".to_string());
        }
        if r.contains("预检查失败") {
            return Ok("预检查失败".to_string());
        }
        if js::js_length(&text) < 30 {
            return Ok(text);
        }
        Ok("其他原因".to_string())
    }

    /// `getRejectionStats` — DB error caught → zero structure.
    pub fn get_rejection_stats(&self, experiment_id: &str) -> Value {
        let q = Query::select("strategy_signals", "id, metadata, reason")
            .eq_str("experiment_id", experiment_id);
        let rows = match repo::rows(self.db(), q) {
            Ok(r) => r,
            Err(_) => {
                return super::obj_req(vec![
                    ("totalRejected", Value::from(0)),
                    ("byReason", Value::Object(Map::new())),
                ]);
            }
        };
        let mut by_reason = Map::new();
        let mut total_rejected = 0usize;
        for row in &rows {
            let md = row.get("metadata");
            let status = js::prop(md, "execution_status");
            if !matches!(status, Some(Value::String(s)) if s == "failed") {
                continue;
            }
            total_rejected += 1;
            let exec_reason = js::prop(md, "execution_reason");
            let reason_val = if js::truthy_opt(exec_reason) {
                exec_reason.cloned().unwrap_or(Value::Null)
            } else if js::truthy_opt(row.get("reason")) {
                row.get("reason").cloned().unwrap_or(Value::Null)
            } else {
                Value::String("未知原因".to_string())
            };
            let category = match Self::categorize_rejection_reason(&reason_val) {
                Ok(c) => c,
                Err(_) => {
                    return super::obj_req(vec![
                        ("totalRejected", Value::from(0)),
                        ("byReason", Value::Object(Map::new())),
                    ]);
                }
            };
            let count = by_reason
                .get(&category)
                .and_then(Value::as_i64)
                .unwrap_or(0);
            by_reason.insert(category, Value::from(count + 1));
        }
        super::obj_req(vec![
            ("totalRejected", Value::from(total_rejected)),
            ("byReason", Value::Object(by_reason)),
        ])
    }

    pub fn get_portfolio_snapshots(&self, experiment_id: &str, limit: i64) -> Value {
        let q = Query::select("portfolio_snapshots", "*")
            .eq_str("experiment_id", experiment_id)
            .order("snapshot_time", true)
            .limit(limit);
        match repo::rows(self.db(), q) {
            Ok(rows) => {
                let count = rows.len();
                super::obj_req(vec![
                    ("success", Value::Bool(true)),
                    ("snapshots", Value::Array(rows)),
                    ("count", Value::from(count)),
                ])
            }
            Err(err) => {
                if err.code.as_deref() == Some("42P01") {
                    super::obj_req(vec![
                        ("success", Value::Bool(true)),
                        ("snapshots", Value::Array(Vec::new())),
                        ("count", Value::from(0)),
                    ])
                } else {
                    super::obj_req(vec![
                        ("success", Value::Bool(false)),
                        ("error", Value::String(db_err_msg(&err))),
                        ("snapshots", Value::Array(Vec::new())),
                        ("count", Value::from(0)),
                    ])
                }
            }
        }
    }

    fn tokens_single_query(
        &self,
        target_id: &str,
        options: &TokensOptions,
        offset: i64,
        limit: i64,
    ) -> Result<Vec<Value>, DbError> {
        const LIGHT_COLUMNS: &str = "token_address, token_symbol, platform, data_source, human_judges, status, manual_sell_locked, manual_buy_locked";
        let columns = if options.light { LIGHT_COLUMNS } else { "*" };
        let mut q = Query::select("experiment_tokens", columns).eq_str("experiment_id", target_id);
        if let Some(st) = &options.status {
            if js::truthy(st) {
                q = q.eq("status", st.clone());
            }
        }
        let sort_by = match &options.sort_by {
            Some(s) if !s.is_empty() => s.clone(),
            _ => "discovered_at".to_string(),
        };
        let sort_order = match &options.sort_order {
            Some(s) if !s.is_empty() => s.clone(),
            _ => "desc".to_string(),
        };
        q = q
            .order(&sort_by, sort_order == "asc")
            .range(offset, offset + limit - 1);
        repo::rows(self.db(), q)
    }

    /// `getTokens` — error caught → [].
    pub fn get_tokens(&self, experiment_id: &str, options: &TokensOptions) -> Vec<Value> {
        let target_id = self.target_experiment_id(experiment_id);
        let offset_f = js::js_parse_int(
            Some(&js::js_num_value(options.offset.unwrap_or(f64::NAN))),
            None,
        );
        let mut limit = js::js_parse_int(
            Some(&js::js_num_value(options.limit.unwrap_or(f64::NAN))),
            None,
        );
        if limit.is_nan() || limit == 0.0 {
            limit = 100.0;
        }
        if limit > 10000.0 {
            limit = 10000.0;
        }
        let offset = if offset_f.is_nan() || offset_f == 0.0 {
            0i64
        } else {
            offset_f as i64
        };
        if limit <= 1000.0 {
            return match self.tokens_single_query(&target_id, options, offset, limit as i64) {
                Ok(rows) => rows,
                Err(_) => Vec::new(),
            };
        }
        let page_size = 1000i64;
        let mut all_tokens: Vec<Value> = Vec::new();
        let mut current_offset = offset;
        let mut remaining = limit;
        let mut done = false;
        while remaining > 0.0 && !done {
            let mut offsets: Vec<i64> = Vec::new();
            for i in 0..DB_BATCH_CONCURRENCY {
                if (i as f64) * (page_size as f64) < remaining {
                    offsets.push(current_offset + (i as i64) * page_size);
                }
            }
            // JS `_mapLimit` emits all first-wave batch queries in array order
            // before Promise.all rejects; any page error makes getTokens return [].
            let mut pages: Vec<Vec<Value>> = Vec::new();
            let mut any_err = false;
            for off in &offsets {
                let page_limit = page_size.min((limit - (*off - offset) as f64) as i64);
                match self.tokens_single_query(&target_id, options, *off, page_limit) {
                    Ok(rows) => pages.push(rows),
                    Err(_) => {
                        any_err = true;
                        pages.push(Vec::new());
                    }
                }
            }
            if any_err {
                return Vec::new();
            }
            for page_tokens in pages {
                if (page_tokens.len() as i64) < page_size {
                    done = true;
                }
                all_tokens.extend(page_tokens);
            }
            current_offset += (offsets.len() as i64) * page_size;
            remaining = limit - all_tokens.len() as f64;
            if remaining <= 0.0 {
                done = true;
            }
        }
        let cap = limit as usize;
        if all_tokens.len() > cap {
            all_tokens.truncate(cap);
        }
        all_tokens
    }

    /// `getTokenProfilesByAddresses` → token_address → row (error → empty).
    pub fn get_token_profiles_by_addresses(
        &self,
        addresses: &[Value],
    ) -> HashMap<String, Value> {
        let mut map: HashMap<String, Value> = HashMap::new();
        if addresses.is_empty() {
            return map;
        }
        let mut batches: Vec<Vec<Value>> = Vec::new();
        for chunk in addresses.chunks(200) {
            batches.push(chunk.to_vec());
        }
        let mut pages: Vec<Vec<Value>> = Vec::new();
        for batch in &batches {
            let q = Query::select(
                "token_profiles",
                "token_address, category, peak_mcap_usd, max_change_percent, final_change_percent, classifier_version",
            )
            .in_list("token_address", batch.clone());
            match repo::rows(self.db(), q) {
                Ok(rows) => pages.push(rows),
                Err(_) => return HashMap::new(),
            }
        }
        for rows in pages {
            for r in rows {
                if let Some(addr) = r.get("token_address").and_then(Value::as_str) {
                    map.insert(addr.to_string(), r);
                }
            }
        }
        map
    }

    fn merge_profiles_into_tokens(tokens: &mut [Value], profile_map: &HashMap<String, Value>) {
        for t in tokens.iter_mut() {
            let addr = match t.get("token_address").and_then(Value::as_str) {
                Some(a) => a.to_string(),
                None => continue,
            };
            if let Some(p) = profile_map.get(&addr) {
                if let Some(map) = t.as_object_mut() {
                    if let Some(v) = p.get("category") {
                        map.insert("token_category".to_string(), v.clone());
                    }
                    if let Some(v) = p.get("peak_mcap_usd") {
                        map.insert("peak_mcap_usd".to_string(), v.clone());
                    }
                    let max_change = match p.get("max_change_percent") {
                        Some(Value::Null) | None => Value::Null,
                        Some(v) => v.clone(),
                    };
                    let final_change = match p.get("final_change_percent") {
                        Some(Value::Null) | None => Value::Null,
                        Some(v) => v.clone(),
                    };
                    map.insert("max_change_percent".to_string(), max_change);
                    map.insert("final_change_percent".to_string(), final_change);
                }
            }
        }
    }

    pub fn get_formatted_tokens(&self, experiment_id: &str, options: &TokensOptions) -> Value {
        let mut tokens = self.get_tokens(experiment_id, options);
        let addresses: Vec<Value> = tokens
            .iter()
            .filter_map(|t| t.get("token_address").cloned())
            .filter(js::truthy)
            .collect();
        let profile_map = self.get_token_profiles_by_addresses(&addresses);
        Self::merge_profiles_into_tokens(&mut tokens, &profile_map);
        let total = tokens.len();
        let monitoring = tokens
            .iter()
            .filter(|t| matches!(t.get("status"), Some(Value::String(s)) if s == "monitoring"))
            .count();
        let bought = tokens
            .iter()
            .filter(|t| matches!(t.get("status"), Some(Value::String(s)) if s == "bought"))
            .count();
        let exited = tokens
            .iter()
            .filter(|t| matches!(t.get("status"), Some(Value::String(s)) if s == "exited"))
            .count();
        let stats = super::obj_req(vec![
            ("total", Value::from(total)),
            ("monitoring", Value::from(monitoring)),
            ("bought", Value::from(bought)),
            ("exited", Value::from(exited)),
        ]);
        let filters = super::obj(vec![
            ("status", options.status.clone()),
            (
                "limit",
                Some(js::js_num_value(options.limit.unwrap_or(f64::NAN))),
            ),
            (
                "offset",
                Some(js::js_num_value(options.offset.unwrap_or(f64::NAN))),
            ),
            ("light", Some(Value::Bool(options.light))),
        ]);
        let mut metadata = Map::new();
        metadata.insert(
            "experimentId".to_string(),
            Value::String(experiment_id.to_string()),
        );
        metadata.insert("timestamp".to_string(), Value::String(self.now_iso()));
        metadata.insert("filters".to_string(), filters);
        super::obj_req(vec![
            ("success", Value::Bool(true)),
            ("tokens", Value::Array(tokens)),
            ("count", Value::from(total)),
            ("stats", stats),
            ("metadata", Value::Object(metadata)),
        ])
    }

    pub fn get_token_metadata_by_addresses(
        &self,
        experiment_id: &str,
        addresses: &[Value],
    ) -> Vec<Value> {
        if addresses.is_empty() {
            return Vec::new();
        }
        let target_id = self.target_experiment_id(experiment_id);
        let mut all_results: Vec<Value> = Vec::new();
        for chunk in addresses.chunks(200) {
            let q = Query::select(
                "experiment_tokens",
                "token_address, platform, data_source, raw_api_data, human_judges",
            )
            .eq_str("experiment_id", &target_id)
            .in_list("token_address", chunk.to_vec());
            match repo::rows(self.db(), q) {
                Ok(rows) => all_results.extend(rows),
                Err(_) => return Vec::new(),
            }
        }
        let profile_map = self.get_token_profiles_by_addresses(addresses);
        Self::merge_profiles_into_tokens(&mut all_results, &profile_map);
        all_results
    }

    pub fn get_token(&self, experiment_id: &str, token_address: &str) -> Option<Value> {
        let target_id = self.target_experiment_id(experiment_id);
        let q = Query::select("experiment_tokens", "*")
            .eq_str("experiment_id", &target_id)
            .eq_str("token_address", token_address)
            .single();
        match repo::exec(self.db(), q) {
            Ok(mut resp) => resp.rows.pop(),
            Err(_) => None,
        }
    }

    /// `getTokensWithSignals` (never throws in JS; returns envelope).
    pub fn get_tokens_with_signals(&self, experiment_id: &str) -> Value {
        let exp_q = Query::select("experiments", "config")
            .eq_str("id", experiment_id)
            .single();
        let experiment_row = match repo::exec(self.db(), exp_q) {
            Ok(mut r) => r.rows.pop(),
            Err(_) => None,
        };
        let mut data_experiment_id = experiment_id.to_string();
        if let Some(src) = experiment_row
            .as_ref()
            .and_then(|r| r.get("config"))
            .and_then(|c| js::prop(Some(c), "backtest"))
            .and_then(|b| js::prop(Some(b), "sourceExperimentId"))
        {
            if js::truthy(src) {
                data_experiment_id = js::to_string_js(src);
            }
        }
        let tokens = self.get_tokens(
            &data_experiment_id,
            &TokensOptions {
                limit: Some(10000.0),
                ..Default::default()
            },
        );
        let signals = self.fetch_signal_rows(
            &data_experiment_id,
            &SignalsOptions {
                limit: 10000.0,
                ..Default::default()
            },
        );
        let mut signal_map: Vec<(Option<Value>, (usize, usize, usize))> = Vec::new();
        let find_or_push = |map: &mut Vec<(Option<Value>, (usize, usize, usize))>,
                            key: &Option<Value>|
         -> usize {
            for (i, (k, _)) in map.iter().enumerate() {
                if js_strict_eq_opt(k, key) {
                    return i;
                }
            }
            map.push((key.clone(), (0, 0, 0)));
            map.len() - 1
        };
        for sig in &signals {
            let addr = sig.get("token_address").cloned();
            let idx = find_or_push(&mut signal_map, &addr);
            let stats = &mut signal_map[idx].1;
            stats.0 += 1;
            if matches!(sig.get("signal_type"), Some(Value::String(s)) if s == "BUY") {
                stats.1 += 1;
            }
            if matches!(sig.get("signal_type"), Some(Value::String(s)) if s == "SELL") {
                stats.2 += 1;
            }
        }
        let mut tokens_with_signals: Vec<Value> = tokens
            .iter()
            .map(|token| {
                let key = token.get("token_address").cloned();
                let stats = signal_map
                    .iter()
                    .find(|(k, _)| js_strict_eq_opt(k, &key))
                    .map(|(_, s)| *s)
                    .unwrap_or((0, 0, 0));
                let raw_symbol = js::prop(Some(token), "raw_api_data")
                    .and_then(|r| js::prop(Some(r), "symbol"))
                    .cloned();
                let symbol_val = match token.get("token_symbol") {
                    Some(x) if js::truthy(x) => x.clone(),
                    _ => match raw_symbol {
                        Some(x) if js::truthy(&x) => x,
                        _ => Value::String("Unknown".to_string()),
                    },
                };
                let mut obj = Map::new();
                if let Some(v) = &key {
                    obj.insert("token_address".to_string(), v.clone());
                }
                obj.insert("token_symbol".to_string(), symbol_val.clone());
                if let Some(v) = &key {
                    obj.insert("address".to_string(), v.clone());
                }
                obj.insert("symbol".to_string(), symbol_val);
                if let Some(v) = token.get("status") {
                    obj.insert("status".to_string(), v.clone());
                }
                if let Some(v) = token.get("discovered_at") {
                    obj.insert("discovered_at".to_string(), v.clone());
                    obj.insert("discoveredAt".to_string(), v.clone());
                }
                obj.insert("hasSignals".to_string(), Value::Bool(stats.0 > 0));
                obj.insert("signalCount".to_string(), Value::from(stats.0));
                obj.insert("buySignalCount".to_string(), Value::from(stats.1));
                obj.insert("sellSignalCount".to_string(), Value::from(stats.2));
                if let Some(v) = token.get("raw_api_data") {
                    obj.insert("raw_api_data".to_string(), v.clone());
                }
                Value::Object(obj)
            })
            .collect();
        // Stable sort by discoveredAt descending; NaN comparator => Equal.
        let time_of = |v: &Value| -> Option<f64> {
            let raw = v.get("discoveredAt").cloned();
            let ms = match raw {
                None => f64::NAN,
                Some(Value::Null) => 0.0,
                Some(x) => js::date_get_time(Some(&x)),
            };
            Some(ms)
        };
        tokens_with_signals.sort_by(|a, b| {
            let ta = time_of(a).unwrap_or(f64::NAN);
            let tb = time_of(b).unwrap_or(f64::NAN);
            let diff = tb - ta;
            if diff.is_nan() || diff == 0.0 {
                std::cmp::Ordering::Equal
            } else if diff > 0.0 {
                std::cmp::Ordering::Greater
            } else {
                std::cmp::Ordering::Less
            }
        });
        let count = tokens_with_signals.len();
        super::obj_req(vec![
            ("success", Value::Bool(true)),
            ("data", Value::Array(tokens_with_signals)),
            ("count", Value::from(count)),
        ])
    }

    pub fn get_token_stats(&self, experiment_id: &str) -> Value {
        let tokens = self.get_tokens(
            experiment_id,
            &TokensOptions {
                limit: Some(10000.0),
                ..Default::default()
            },
        );
        // JS awaits getTrades then discards counts because Trade entities have
        // no `direction` (OQ-13 → buyCount/sellCount/tradeCount always 0).
        let _trades = self.fetch_trade_rows(
            experiment_id,
            &TradesOptions {
                limit: 10000.0,
                ..Default::default()
            },
        );
        let tokens_with_stats: Vec<Value> = tokens
            .iter()
            .map(|t| {
                let mut obj = match t {
                    Value::Object(m) => m.clone(),
                    _ => Map::new(),
                };
                obj.insert("tradeCount".to_string(), Value::from(0));
                obj.insert("buyCount".to_string(), Value::from(0));
                obj.insert("sellCount".to_string(), Value::from(0));
                Value::Object(obj)
            })
            .collect();
        let total = tokens_with_stats.len();
        let monitoring = tokens_with_stats
            .iter()
            .filter(|t| matches!(t.get("status"), Some(Value::String(s)) if s == "monitoring"))
            .count();
        let bought = tokens_with_stats
            .iter()
            .filter(|t| matches!(t.get("status"), Some(Value::String(s)) if s == "bought"))
            .count();
        let exited = tokens_with_stats
            .iter()
            .filter(|t| matches!(t.get("status"), Some(Value::String(s)) if s == "exited"))
            .count();
        let buy_rate = if total > 0 {
            js::js_to_fixed(bought as f64 / total as f64 * 100.0, 1)
        } else {
            "0".to_string()
        };
        super::obj_req(vec![
            ("total", Value::from(total)),
            ("monitoring", Value::from(monitoring)),
            ("bought", Value::from(bought)),
            ("exited", Value::from(exited)),
            ("buyRate", Value::String(buy_rate)),
            ("tokens", Value::Array(tokens_with_stats)),
        ])
    }
}

pub fn js_strict_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Null, Value::Null) => true,
        (Value::Bool(x), Value::Bool(y)) => x == y,
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(a), Some(b)) => a == b,
            _ => x == y,
        },
        (Value::String(x), Value::String(y)) => x == y,
        _ => false,
    }
}

fn js_strict_eq_opt(a: &Option<Value>, b: &Option<Value>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(x), Some(y)) => js_strict_eq(x, y),
        _ => false,
    }
}
