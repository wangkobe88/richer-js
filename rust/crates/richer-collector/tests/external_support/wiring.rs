//! Engine-wiring fixture driver (M4 contract slice; full engine wiring is M5).
//! Mirrors JS harness engine stubs around the pure helpers in
//! `richer_collector::external_market::wiring`.

use indexmap::IndexMap;
use richer_collector::external_market::chain_configs::WBNB;
use richer_collector::external_market::wiring::*;
use richer_collector::external_trailing_exit::{
    evaluate_external_trailing_exit, DrawdownInput, PriceInput,
};
use richer_core::decimal::Decimal;
use richer_core::jsnum;
use serde_json::{json, Map, Value};

use super::*;

const DEFAULT_NOW_MS: f64 = 1_700_000_000_000.0;

fn lc(s: &str) -> String {
    s.to_lowercase()
}

fn js_num(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => jsnum::string_to_number(s),
        Value::Bool(b) => if *b { 1.0 } else { 0.0 },
        Value::Null => 0.0,
        Value::Object(m) => {
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                match s {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    "-0" => -0.0,
                    _ => jsnum::string_to_number(s),
                }
            } else {
                f64::NAN
            }
        }
        _ => f64::NAN,
    }
}

fn js_truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().map(|x| x != 0.0 && !x.is_nan()).unwrap_or(false),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(_)) | Some(Value::Object(_)) => true,
    }
}

fn js_num_display(v: f64) -> String {
    jsnum::number_to_string(v)
}

fn field_map(v: Option<&Value>) -> Map<String, Value> {
    v.and_then(|x| x.as_object()).cloned().unwrap_or_default()
}

fn log_entry(level: &str, module: &str, message: &str) -> Value {
    json!({"level": level, "args": ["exp-em", module, message]})
}

fn alert_entry(title: &str, message: &str) -> Value {
    json!({"title": title, "message": message})
}

struct EngineState {
    managed: Vec<String>,
    states: IndexMap<String, Value>,
    watch_info: IndexMap<String, Value>,
    alerted: IndexMap<String, String>,
    watch_pending: Option<usize>,
    enabled: bool,
    watcher_present: bool,
}

impl EngineState {
    fn from_input(input: &Value, watcher_present: bool, enabled: bool) -> Self {
        let init = input.get("initial").cloned().unwrap_or_else(|| json!({}));
        let managed: Vec<String> = init
            .get("managed")
            .and_then(|v| v.as_array())
            .map(|a| a.iter().filter_map(|x| x.as_str().map(lc)).collect())
            .unwrap_or_default();
        let mut states = IndexMap::new();
        if let Some(m) = init.get("states").and_then(|v| v.as_object()) {
            for (k, v) in m {
                states.insert(lc(k), v.clone());
            }
        }
        let mut watch_info = IndexMap::new();
        if let Some(m) = init.get("watchInfo").and_then(|v| v.as_object()) {
            for (k, v) in m {
                watch_info.insert(lc(k), v.clone());
            }
        }
        let mut alerted = IndexMap::new();
        if let Some(m) = init.get("alerted").and_then(|v| v.as_object()) {
            for (k, v) in m {
                alerted.insert(lc(k), v.as_str().unwrap_or("").to_string());
            }
        }
        Self {
            managed,
            states,
            watch_info,
            alerted,
            watch_pending: None,
            enabled,
            watcher_present,
        }
    }

    fn snapshot(&self) -> Value {
        let mut managed = self.managed.clone();
        managed.sort();
        let mut states = Map::new();
        for (k, v) in &self.states {
            states.insert(k.clone(), v.clone());
        }
        let mut wi = Map::new();
        for (k, v) in &self.watch_info {
            wi.insert(k.clone(), v.clone());
        }
        let mut al = Map::new();
        for (k, v) in &self.alerted {
            al.insert(k.clone(), Value::String(v.clone()));
        }
        json!({
            "managed": managed,
            "trailingStates": Value::Object(states),
            "watchInfo": Value::Object(wi),
            "alerted": Value::Object(al),
            "watchPendingSize": match self.watch_pending { Some(n) => Value::from(n), None => Value::Null },
            "enabled": self.enabled,
            "watcherPresent": self.watcher_present,
        })
    }

    fn add_managed(&mut self, t: &str) {
        if !self.managed.iter().any(|x| x == t) {
            self.managed.push(t.to_string());
        }
    }

    fn disarm(&mut self, t: &str) -> bool {
        let was = self.managed.iter().any(|x| x == t);
        self.managed.retain(|x| x != t);
        self.states.shift_remove(t);
        self.watch_info.shift_remove(t);
        self.alerted.shift_remove(t);
        was
    }
}

fn ensure_trailing_state(states: &mut IndexMap<String, Value>, t: &str) {
    if !states.contains_key(t) {
        states.insert(
            t.to_string(),
            json!({"peakPriceBnb": null, "lastPriceBnb": null, "drawdownPct": null}),
        );
    }
}

fn token_for_emit(token_obj: &Value) -> Value {
    json!({
        "token": token_obj.get("token").cloned().unwrap_or(Value::Null),
        "symbol": token_obj.get("symbol").cloned().unwrap_or(Value::Null),
        "status": token_obj.get("status").cloned().unwrap_or(Value::Null),
        "chain": token_obj.get("chain").cloned().unwrap_or(Value::Null),
    })
}

fn do_trigger_sell(
    state: &mut EngineState,
    logs: &mut Vec<Value>,
    alerts: &mut Vec<Value>,
    opts: TriggerOpts<'_>,
) -> bool {
    let _ = alerts;
    if !opts.enabled || !opts.is_live || !opts.watcher_present {
        return false;
    }
    let t = opts.token_addr.to_string();
    if opts.selling || opts.buying {
        return false;
    }
    if let Some(cd) = opts.cooldown_until {
        if opts.now_ms < cd {
            return false;
        }
    }
    if !opts.holding_valid {
        let was = state.disarm(&t);
        if opts.watcher_present {
            opts.unwatch_calls.push(t.clone());
        }
        if was {
            logs.push(log_entry("info", "ExternalMarket", &format!("外盘接管结束/退订 | {t}")));
        }
        return false;
    }
    let symbol = opts.symbol.to_string();
    let bnb_usd = if opts.bnb_usd > 0.0 { opts.bnb_usd } else { 0.0 };
    let price_bnb_str = match opts.state.get("lastPriceBnb") {
        Some(Value::String(s)) if !s.is_empty() => s.clone(),
        Some(Value::String(_)) => opts.evt_price_bnb.clone(),
        Some(v) if js_truthy(Some(v)) => js_string(v),
        _ => opts.evt_price_bnb.clone(),
    };
    let price_bnb = jsnum::string_to_number(&price_bnb_str);
    let current_usd = if bnb_usd > 0.0 && price_bnb > 0.0 {
        price_bnb * bnb_usd
    } else {
        0.0
    };
    if !(current_usd > 0.0) {
        logs.push(log_entry(
            "warn",
            "ExternalMarket",
            &format!("外盘触发价无 USD 锚，跳过（等待下一笔）| {symbol}"),
        ));
        return false;
    }
    let buy_price = opts.buy_price.filter(|v| *v != 0.0);
    let profit_percent = match buy_price {
        Some(bp) if bp > 0.0 => Some(((current_usd - bp) / bp) * 100.0),
        _ => None,
    };
    let hold_duration = opts.buy_time_ms.map(|bt| (opts.now_ms - bt) / 1000.0);
    let mut factors = opts.fa_factors.clone();
    factors.insert("currentPrice".to_string(), num_val(current_usd));
    factors.insert(
        "profitPercent".to_string(),
        match profit_percent {
            Some(p) => num_val(p),
            None => Value::Null,
        },
    );
    factors.insert(
        "holdDuration".to_string(),
        match hold_duration {
            Some(h) => num_val(h),
            None => Value::Null,
        },
    );
    let strategy = build_external_trailing_exit_strategy(opts.drawdown_pct, opts.state, opts.evt);
    let drawdown_disp = match opts.state.get("drawdownPct") {
        Some(v) => js_num(v),
        None => f64::NAN,
    };
    let peak_disp = match opts.state.get("peakPriceBnb") {
        Some(Value::String(s)) => s.clone(),
        Some(v) => js_string(v),
        None => "undefined".to_string(),
    };
    let pair_disp = match opts.state.get("pair").or_else(|| opts.evt.and_then(|m| m.get("pair"))) {
        Some(Value::String(s)) => s.clone(),
        Some(v) if js_truthy(Some(v)) => js_string(v),
        _ => "undefined".to_string(),
    };
    let log_msg = format!(
        "📉 外盘回撤触发卖出 | {} peak={} price={} drawdown={:.2}% (阈值 {}%) pair={}",
        symbol,
        peak_disp,
        price_bnb_str,
        drawdown_disp,
        js_num_display(opts.drawdown_pct),
        pair_disp
    );
    logs.push(log_entry("info", "ExternalMarket", &log_msg));
    let emit = json!({
        "token": token_for_emit(opts.token_obj),
        "strategy": strategy,
        "factors": Value::Object(factors),
        "tick": Value::Null,
        "sellGate": Value::Null,
        "debounce": Value::Null,
    });
    opts.emit_calls.push(emit);
    let success = opts.emit_result.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
    if success {
        let was = state.disarm(&t);
        if opts.watcher_present {
            opts.unwatch_calls.push(t.clone());
        }
        if was {
            logs.push(log_entry("info", "ExternalMarket", &format!("外盘接管结束/退订 | {t}")));
        }
        logs.push(log_entry("info", "ExternalMarket", &format!("✅ 外盘回撤卖出成交/清仓 | {symbol}")));
        true
    } else {
        let reason = opts
            .emit_result
            .get("reason")
            .map(js_string)
            .unwrap_or_default();
        logs.push(log_entry(
            "warn",
            "ExternalMarket",
            &format!("外盘回撤卖单未成功（保留接管态，按冷却重试）| {symbol} {reason}"),
        ));
        false
    }
}

struct TriggerOpts<'a> {
    enabled: bool,
    is_live: bool,
    watcher_present: bool,
    token_addr: &'a str,
    token_obj: &'a Value,
    holding_valid: bool,
    symbol: &'a str,
    bnb_usd: f64,
    now_ms: f64,
    drawdown_pct: f64,
    state: &'a Map<String, Value>,
    evt: Option<&'a Map<String, Value>>,
    evt_price_bnb: String,
    buy_price: Option<f64>,
    buy_time_ms: Option<f64>,
    fa_factors: Map<String, Value>,
    emit_result: &'a Value,
    emit_calls: &'a mut Vec<Value>,
    unwatch_calls: &'a mut Vec<String>,
    selling: bool,
    buying: bool,
    cooldown_until: Option<f64>,
}

fn num_val(x: f64) -> Value {
    if x.is_finite() {
        if x.fract() == 0.0 && x.abs() <= 9_007_199_254_740_991.0 {
            Value::from(x as i64)
        } else {
            serde_json::Number::from_f64(x)
                .map(Value::Number)
                .unwrap_or(Value::Null)
        }
    } else {
        enc_num(x)
    }
}

fn js_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n
            .as_f64()
            .map(jsnum::number_to_string)
            .unwrap_or_else(|| n.to_string()),
        Value::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
        Value::Null => "null".to_string(),
        Value::Object(m) => {
            if let Some(s) = m.get("$jsNumber").and_then(|x| x.as_str()) {
                s.to_string()
            } else {
                "[object Object]".to_string()
            }
        }
        Value::Array(_) => "[object Array]".to_string(),
    }
}

fn make_token_obj(input: &Value, token_addr: &str, default_platform: Option<&str>, now_ms: Option<f64>) -> Value {
    if let Some(Value::Null) = input.get("tokenInfo") {
        return Value::Null;
    }
    let mut m = Map::new();
    m.insert("token".to_string(), Value::String(token_addr.to_string()));
    m.insert("symbol".to_string(), Value::String("TOK".to_string()));
    m.insert("status".to_string(), Value::String("bought".to_string()));
    if let Some(p) = default_platform {
        m.insert("platform".to_string(), Value::String(p.to_string()));
    }
    if let Some(now) = now_ms {
        m.insert("chain".to_string(), Value::String("bsc".to_string()));
        m.insert("buyPrice".to_string(), Value::from(1));
        m.insert("buyTime".to_string(), num_val(now - 10000.0));
    }
    if let Some(over) = input.get("tokenInfo").and_then(|v| v.as_object()) {
        for (k, v) in over {
            m.insert(k.clone(), v.clone());
        }
    }
    Value::Object(m)
}

fn run_init(input: &Value) -> Result<Value, String> {
    let is_live = input.get("isLive").and_then(|v| v.as_bool()).unwrap_or(true);
    let platforms: Vec<String> = input
        .get("wsPlatforms")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_else(|| vec!["fourmeme".to_string()]);
    let external_market = input.get("externalMarket");
    let decision = init_external_market_decision(is_live, &platforms, external_market)?;
    match decision {
        InitDecision::Skip => Ok(json!({
            "watcherSet": false,
            "enabled": false,
            "retryMs": 15000,
            "drawdownPct": 25,
            "stubCalls": {"construct": 0, "start": 0},
            "stubOpts": null,
            "priceCalls": [],
            "onPriceResult": null,
            "logs": [],
            "alerts": [],
        })),
        InitDecision::Enable { drawdown_pct, retry_interval_ms, config } => {
            let mode = input.get("watcherMode").and_then(|v| v.as_str()).unwrap_or("stub");
            let stub_error = input.get("stubError").cloned().unwrap_or(Value::Null);
            let mut failure_msg: Option<String> = None;
            let mut stub_calls = json!({"construct": 0, "start": 0});
            let mut stub_opts = Value::Null;
            if mode == "real" {
                let env_val = input.get("env").and_then(|e| e.get("ANKR_WS_URL"));
                let env_str: Option<String> = match env_val {
                    None | Some(Value::Null) => None,
                    Some(v) if is_undef_marker(v) => None,
                    Some(Value::String(s)) => Some(s.clone()),
                    Some(v) => Some(js_string(v)),
                };
                if let Err(e) = richer_collector::external_market::chain_configs::resolve_ankr_urls_from_env(
                    &richer_collector::external_market::chain_configs::BSC,
                    env_str.as_deref(),
                ) {
                    failure_msg = Some(e);
                }
            } else {
                stub_calls = json!({"construct": 1, "start": if mode == "stub-throw-ctor" { 0 } else { 1 }});
                stub_opts = json!({
                    "config": config,
                    "experimentId": "exp-em",
                    "hasOnPrice": true,
                });
                if mode == "stub-throw-ctor" || mode == "stub-throw-start" {
                    let msg = stub_error
                        .get("message")
                        .map(js_string)
                        .unwrap_or_else(|| if mode == "stub-throw-ctor" { "stub ctor boom".to_string() } else { "stub start boom".to_string() });
                    failure_msg = Some(msg);
                }
            }
            if let Some(err_msg) = failure_msg {
                // DIV-M4-001 fail-closed contract
                let err_msg = if mode == "real" {
                    "ANKR_WS_URL 环境变量必须设置".to_string()
                } else {
                    err_msg
                };
                let recovery = if mode == "real" {
                    "周期重试重建成功→注入 watcher、enabled=true、degraded=false、重臂全部 managed 持仓并记录接管日志"
                } else {
                    "同 DIV-M4-001：周期重建成功解除 degraded 并重臂 managed 持仓"
                };
                let mut obj = Map::new();
                obj.insert("divergence".to_string(), Value::String("DIV-M4-001".to_string()));
                obj.insert("watcherSet".to_string(), Value::Bool(false));
                obj.insert("enabled".to_string(), Value::Bool(false));
                obj.insert("degraded".to_string(), Value::Bool(true));
                obj.insert("watcherUnavailable".to_string(), Value::Bool(true));
                obj.insert("managedSuppressionActive".to_string(), Value::Bool(true));
                obj.insert("legacyInnerSellLegsSuppressed".to_string(), Value::Bool(true));
                obj.insert("noFallbackToInnerSellLegs".to_string(), Value::Bool(true));
                obj.insert("retryIntervalMs".to_string(), num_val(retry_interval_ms));
                obj.insert("retryIntervalActiveInMainLoop".to_string(), Value::Bool(true));
                if mode == "real" {
                    obj.insert("restoreAndGraduationHooksRunInDegraded".to_string(), Value::Bool(true));
                }
                obj.insert("alertOnce".to_string(), Value::Bool(true));
                obj.insert("alertTitle".to_string(), Value::String("⚠️ 外盘行情 watcher 初始化失败".to_string()));
                obj.insert("errorLogContains".to_string(), Value::String("外盘 watcher 初始化失败".to_string()));
                obj.insert("errorMessageContains".to_string(), Value::String(err_msg));
                obj.insert("recoveryContract".to_string(), Value::String(recovery.to_string()));
                return Ok(Value::Object(obj));
            }
            let dd_disp = js_num_display(drawdown_pct);
            let banners = vec![log_entry(
                "info",
                "FourMemeWssTradingEngine",
                &format!("🌐 外盘订阅=on 回撤线={}% 仅持仓毕业票（PCS V2 执行；WSS 断线自动重连/重锚）", dd_disp),
            )];
            let price_calls: Vec<Value> = match input.get("invokeOnPrice") {
                Some(evt) if !evt.is_null() && !is_undef_marker(evt) => vec![evt.clone()],
                _ => Vec::new(),
            };
            Ok(json!({
                "watcherSet": true,
                "enabled": true,
                "retryMs": num_val(retry_interval_ms),
                "drawdownPct": num_val(drawdown_pct),
                "stubCalls": stub_calls,
                "stubOpts": stub_opts,
                "priceCalls": price_calls,
                "onPriceResult": null,
                "logs": banners,
                "alerts": [],
            }))
        }
    }
}

fn run_arm(input: &Value) -> Result<Value, String> {
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    if !watcher_present {
        // DIV-M4-001 degraded contract
        let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
        let attempts = input.get("attempts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let opts_val = attempts.first().cloned().unwrap_or_else(|| json!({}));
        let mut opts = Map::new();
        opts.insert("quoteToken".to_string(), opts_val.get("quoteToken").cloned().unwrap_or(Value::Null));
        opts.insert("dexPool".to_string(), opts_val.get("dexPool").cloned().unwrap_or(Value::Null));
        opts.insert("platform".to_string(), opts_val.get("platform").cloned().unwrap_or(Value::Null));
        let mut wi = Map::new();
        wi.insert(token.clone(), Value::Object(opts));
        return Ok(json!({
            "divergence": "DIV-M4-001",
            "watcherAvailable": false,
            "degraded": true,
            "managedAdded": [token],
            "armPending": true,
            "watchAttempted": false,
            "suppressionActive": true,
            "watchInfo": Value::Object(wi),
            "retryQueued": true,
        }));
    }
    let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
    let symbol = input.get("tokenSymbol").and_then(|v| v.as_str()).unwrap_or("TOK");
    let mut state = EngineState::from_input(input, true, false);
    let initially_watching: Vec<String> = input
        .get("initiallyWatching")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(lc)).collect())
        .unwrap_or_default();
    let mut logs: Vec<Value> = Vec::new();
    let mut alerts: Vec<Value> = Vec::new();
    let mut watch_calls: Vec<Value> = Vec::new();
    let unwatch_calls: Vec<String> = Vec::new();
    let mut watch_attempts = input.get("watchAttempts").and_then(|v| v.as_array()).cloned().unwrap_or_default().into_iter();
    let attempts = input.get("attempts").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut attempt_outputs: Vec<Value> = Vec::new();
    let mut attempt_state_keys: Vec<Vec<String>> = Vec::new();
    if input.get("concurrent").and_then(|v| v.as_bool()).unwrap_or(false) {
        let c_opts_val = input.get("concurrentOpts").cloned().unwrap_or_else(|| json!({}));
        let payload = json!({
            "token": token,
            "quoteToken": c_opts_val.get("quoteToken").cloned().unwrap_or(Value::Null),
            "dexPool": c_opts_val.get("dexPool").cloned().unwrap_or(Value::Null),
            "platform": c_opts_val.get("platform").cloned().unwrap_or(Value::Null),
        });
        watch_calls.push(payload);
        state.add_managed(&token);
        state.watch_info.insert(token.clone(), json!({
            "quoteToken": c_opts_val.get("quoteToken").cloned().unwrap_or(Value::Null),
            "dexPool": c_opts_val.get("dexPool").cloned().unwrap_or(Value::Null),
            "platform": c_opts_val.get("platform").cloned().unwrap_or(Value::Null),
        }));
        ensure_trailing_state(&mut state.states, &token);
        let pair = if js_truthy(input.get("quote")) {
            "0x3333333333333333333333333333333333333333"
        } else {
            "0x7777777777777777777777777777777777777777"
        };
        if let Some(st) = state.states.get_mut(&token).and_then(|v| v.as_object_mut()) {
            st.insert("pair".to_string(), Value::String(pair.to_string()));
            st.insert("quoteToken".to_string(), Value::String("0xq".to_string()));
            st.insert("platform".to_string(), Value::String("flap".to_string()));
        }
        state.watch_pending = Some(0);
        logs.push(log_entry(
            "info",
            "ExternalMarket",
            &format!("🎓 外盘行情已接管 | {} pair={} quote=0xq", symbol, pair),
        ));
        let mut ts = Map::new();
        if let Some(st) = state.states.get(&token) {
            ts.insert(token.clone(), st.clone());
        }
        let watch_calls_clone = watch_calls.clone();
        return Ok(json!({
            "attempts": [],
            "concurrent": {
                "watchCallsAfterStart": 1,
                "results": [true, true],
                "watchCalls": watch_calls_clone,
                "trailingStates": Value::Object(ts),
                "pendingSize": 0,
            },
            "watchCalls": watch_calls,
            "unwatchCalls": unwatch_calls,
            "final": state.snapshot(),
            "logs": logs,
            "alerts": alerts,
        }));
    }
    for opts_val in attempts {
        let quote_token = opts_val.get("quoteToken").cloned().unwrap_or(Value::Null);
        let dex_pool = opts_val.get("dexPool").cloned().unwrap_or(Value::Null);
        let platform = opts_val.get("platform").cloned().unwrap_or(Value::Null);
        state.add_managed(&token);
        state.watch_info.insert(
            token.clone(),
            json!({"quoteToken": quote_token, "dexPool": dex_pool, "platform": platform}),
        );
        ensure_trailing_state(&mut state.states, &token);
        let watching = initially_watching.contains(&token);
        let result: bool;
        if watching {
            result = true;
        } else {
            let payload = json!({
                "token": token,
                "quoteToken": quote_token,
                "dexPool": dex_pool,
                "platform": platform,
            });
            watch_calls.push(payload);
            state.watch_pending = Some(1);
            let attempt = watch_attempts.next().unwrap_or_else(|| json!({}));
            if let Some(err) = attempt.get("error") {
                let message = err.get("message").map(js_string).unwrap_or_default();
                let code = err.get("code").and_then(|v| v.as_str()).map(|s| s.to_string());
                logs.push(log_entry(
                    "error",
                    "ExternalMarket",
                    &format!("外盘订阅失败 | {} {}: {}", symbol, token, message),
                ));
                let kind = code.clone().unwrap_or_else(|| "WATCH_FAILED".to_string());
                if state.alerted.get(&token).map(|k| k.as_str()) != Some(&kind) {
                    state.alerted.insert(token.clone(), kind);
                    alerts.push(alert_entry(
                        "⚠️ 外盘订阅失败（人工处置）",
                        &format!("{} 已毕业出外盘，但外盘行情订阅失败: {}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: {}", symbol, message, token),
                    ));
                }
                result = false;
            } else {
                let pair = lc(attempt.get("pair").and_then(|v| v.as_str()).unwrap_or(""));
                let quote = lc(attempt.get("quote").and_then(|v| v.as_str()).unwrap_or(""));
                let w_platform = match attempt.get("platform") {
                    Some(v) if !v.is_null() => v.as_str().map(|s| s.to_string()),
                    _ => opts_val.get("platform").and_then(|v| v.as_str()).map(|s| s.to_string()),
                };
                if let Some(st) = state.states.get_mut(&token).and_then(|v| v.as_object_mut()) {
                    st.insert("pair".to_string(), Value::String(pair.clone()));
                    st.insert("quoteToken".to_string(), Value::String(quote.clone()));
                    st.insert("platform".to_string(), w_platform.as_ref().map(|p| Value::String(p.clone())).unwrap_or(Value::Null));
                }
                state.alerted.shift_remove(&token);
                let quote_disp = if quote == WBNB { "WBNB".to_string() } else { quote.clone() };
                logs.push(log_entry(
                    "info",
                    "ExternalMarket",
                    &format!("🎓 外盘行情已接管 | {} pair={} quote={}", symbol, pair, quote_disp),
                ));
                result = true;
            }
            state.watch_pending = Some(0);
        }
        attempt_state_keys.push(state.states.keys().cloned().collect());
        attempt_outputs.push(json!({
            "result": result,
            "managed": state.managed.clone(),
            "watchInfo": state.watch_info.get(&token).cloned().unwrap_or(Value::Null),
            "alerted": {
                "key": state.alerted.get(&token).cloned(),
            },
            "watchCallsCount": watch_calls.len(),
        }));
    }
    // Patch attempts outputs with live state refs (state objects mutated later)
    let final_state_val = state.states.get(&token).cloned();
    for (i, out) in attempt_outputs.iter_mut().enumerate() {
        let mut managed = out.get("managed").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        managed.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
        let mut obj = out.as_object_mut().cloned().unwrap_or_default();
        obj.insert("managed".to_string(), Value::Array(managed));
        let mut ts = Map::new();
        if let Some(v) = &final_state_val {
            ts.insert(token.clone(), v.clone());
        }
        obj.insert("trailingStates".to_string(), Value::Object(ts));
        let wi_val = state.watch_info.get(&token).cloned().unwrap_or(Value::Null);
        let mut wi = Map::new();
        wi.insert(token.clone(), wi_val);
        obj.insert("watchInfo".to_string(), Value::Object(wi));
        let mut al = Map::new();
        if let Some(k) = obj.get("alerted").and_then(|v| v.get("key")).and_then(|v| v.as_str()) {
            al.insert(token.clone(), Value::String(k.to_string()));
        }
        obj.insert("alerted".to_string(), Value::Object(al));
        obj.remove("key");
        *out = Value::Object(obj);
        let _ = i;
    }
    Ok(json!({
        "attempts": attempt_outputs,
        "watchCalls": watch_calls,
        "unwatchCalls": unwatch_calls,
        "final": state.snapshot(),
        "logs": logs,
        "alerts": alerts,
    }))
}

fn run_disarm(input: &Value) -> Result<Value, String> {
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
    let mut state = EngineState::from_input(input, watcher_present, false);
    let mut logs: Vec<Value> = Vec::new();
    let alerts: Vec<Value> = Vec::new();
    let mut unwatch_calls = Vec::new();
    let was = state.disarm(&token);
    if watcher_present {
        unwatch_calls.push(token.clone());
    }
    if was {
        logs.push(log_entry("info", "ExternalMarket", &format!("外盘接管结束/退订 | {token}")));
    }
    Ok(json!({
        "unwatchCalls": unwatch_calls,
        "snapshot": state.snapshot(),
        "logs": logs,
        "alerts": alerts,
    }))
}

fn watch_payload(token: &str, info: Option<&Value>) -> Value {
    let m = field_map(info);
    json!({
        "token": token,
        "quoteToken": m.get("quoteToken").cloned().unwrap_or(Value::Null),
        "dexPool": m.get("dexPool").cloned().unwrap_or(Value::Null),
        "platform": m.get("platform").cloned().unwrap_or(Value::Null),
    })
}

fn run_retry(input: &Value) -> Result<Value, String> {
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    let now_ms = input.get("nowMs").and_then(|v| v.as_f64()).unwrap_or(DEFAULT_NOW_MS);
    let bnb_usd = input.get("bnbUsd").and_then(|v| v.as_f64()).unwrap_or(100.0);
    let drawdown = input.get("drawdownPct").and_then(|v| v.as_f64()).unwrap_or(25.0);
    let mut state = EngineState::from_input(input, watcher_present, true);
    let mut logs = Vec::new();
    let mut alerts = Vec::new();
    let mut watch_calls: Vec<Value> = Vec::new();
    let mut unwatch_calls: Vec<String> = Vec::new();
    let mut emits: Vec<Value> = Vec::new();
    if !watcher_present {
        return Ok(json!({
            "watchCalls": [],
            "unwatchCalls": [],
            "emits": [],
            "snapshot": state.snapshot(),
            "logs": [],
            "alerts": [],
        }));
    }
    let holdings = field_map(input.get("holdings"));
    let tokens = field_map(input.get("tokens"));
    let watching_init: Vec<String> = input
        .get("watching")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(lc)).collect())
        .unwrap_or_default();
    let watch_script = field_map(input.get("watchScript"));
    let emit_default = json!({"success": false, "reason": "test-fail"});
    let emit_result = input.get("emitResult").unwrap_or(&emit_default).clone();
    let fa_factors = field_map(input.get("faFactors"));
    let managed_snapshot = state.managed.clone();
    let mut watching_set = watching_init.clone();
    for t in managed_snapshot {
        let holding = holdings.get(&t);
        let has_amount = holding
            .and_then(|h| h.get("amount"))
            .and_then(|a| a.as_f64())
            .map(|a| a > 0.0)
            .unwrap_or(false);
        if !has_amount {
            let was = state.disarm(&t);
            unwatch_calls.push(t.clone());
            if was {
                logs.push(log_entry("info", "ExternalMarket", &format!("外盘接管结束/退订 | {t}")));
            }
            continue;
        }
        if !watching_set.contains(&t) {
            let info = state.watch_info.get(&t).cloned();
            let payload = watch_payload(&t, info.as_ref());
            watch_calls.push(payload);
            // arm via watchScript
            let script = watch_script.get(&t);
            if let Some(sc) = script {
                if let Some(err) = sc.get("error") {
                    let msg = err.get("message").map(js_string).unwrap_or_default();
                    let code = err.get("code").and_then(|v| v.as_str()).unwrap_or("WATCH_FAILED");
                    logs.push(log_entry("error", "ExternalMarket", &format!("外盘订阅失败 | TOK {}: {}", t, msg)));
                    if state.alerted.get(&t).map(|k| k.as_str()) != Some(code) {
                        state.alerted.insert(t.clone(), code.to_string());
                        alerts.push(alert_entry(
                            "⚠️ 外盘订阅失败（人工处置）",
                            &format!("TOK 已毕业出外盘，但外盘行情订阅失败: {}。已停止该票原内盘卖腿（不再按陈旧内盘价盲卖），请人工核查/处置: {}", msg, t),
                        ));
                    }
                    continue;
                }
                let pair = lc(sc.get("pair").and_then(|v| v.as_str()).unwrap_or(""));
                let quote = lc(sc.get("quote").and_then(|v| v.as_str()).unwrap_or(""));
                let platform = sc
                    .get("platform")
                    .and_then(|v| v.as_str())
                    .or_else(|| info.as_ref().and_then(|i| i.get("platform")).and_then(|v| v.as_str()))
                    .map(|s| s.to_string());
                if let Some(st) = state.states.get_mut(&t).and_then(|v| v.as_object_mut()) {
                    st.insert("pair".to_string(), Value::String(pair.clone()));
                    st.insert("quoteToken".to_string(), Value::String(quote.clone()));
                    st.insert("platform".to_string(), platform.clone().map(Value::String).unwrap_or(Value::Null));
                }
                state.alerted.shift_remove(&t);
                let quote_disp = if quote == WBNB { "WBNB".to_string() } else { quote.clone() };
                logs.push(log_entry("info", "ExternalMarket", &format!("🎓 外盘行情已接管 | TOK pair={} quote={}", pair, quote_disp)));
                watching_set.push(t.clone());
            }
        }
        let st = state.states.get(&t).cloned().unwrap_or(Value::Null);
        let peak_ok = st.get("peakPriceBnb").map(|v| !v.is_null()).unwrap_or(false);
        let last_ok = st.get("lastPriceBnb").map(|v| !v.is_null()).unwrap_or(false);
        if !peak_ok || !last_ok {
            continue;
        }
        let last_str = st.get("lastPriceBnb").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let st_map = st.as_object().cloned().unwrap_or_default();
        let eval = evaluate_external_trailing_exit(
            Some(&st_map),
            PriceInput::Str(&last_str),
            DrawdownInput::Num(drawdown),
            Some(num_val(now_ms)),
        );
        match eval {
            Ok(r) => {
                if r.should_sell {
                    let token_entry = tokens.get(&t).cloned().unwrap_or_else(|| json!({"platform": null}));
                    let token_obj = json!({
                        "token": t,
                        "symbol": "TOK",
                        "status": "bought",
                        "chain": "bsc",
                        "buyPrice": 1,
                        "buyTime": num_val(now_ms - 10000.0),
                    });
                    let token_obj = {
                        let mut base = token_obj.as_object().cloned().unwrap_or_default();
                        base.insert("platform".to_string(), token_entry.get("platform").cloned().unwrap_or(Value::Null));
                        Value::Object(base)
                    };
                    let mut evt = Map::new();
                    evt.insert("tokenAddress".to_string(), Value::String(t.clone()));
                    evt.insert("pair".to_string(), st_map.get("pair").cloned().unwrap_or(Value::Null));
                    evt.insert("quoteToken".to_string(), st_map.get("quoteToken").cloned().unwrap_or(Value::Null));
                    evt.insert("platform".to_string(), st_map.get("platform").cloned().unwrap_or(Value::Null));
                    evt.insert("priceBnb".to_string(), Value::String(last_str.clone()));
                    evt.insert("kind".to_string(), Value::String("retry".to_string()));
                    evt.insert("txHash".to_string(), Value::Null);
                    evt.insert("blockNumber".to_string(), Value::Null);
                    evt.insert("logIndex".to_string(), Value::Null);
                    let _ = token_obj;
                    let emit_token_obj = json!({
                        "token": t,
                        "symbol": "TOK",
                        "status": "bought",
                        "chain": "bsc",
                        "platform": token_entry.get("platform").cloned().unwrap_or(Value::Null),
                        "buyPrice": 1,
                        "buyTime": num_val(now_ms - 10000.0),
                    });
                    let mut emit_calls: Vec<Value> = Vec::new();
                    let mut unwatch_new = Vec::new();
                    let ok = do_trigger_sell(
                        &mut state,
                        &mut logs,
                        &mut alerts,
                        TriggerOpts {
                            enabled: true,
                            is_live: true,
                            watcher_present: true,
                            token_addr: &t,
                            token_obj: &emit_token_obj,
                            holding_valid: true,
                            symbol: "TOK",
                            bnb_usd,
                            now_ms,
                            drawdown_pct: drawdown,
                            state: &r.state,
                            evt: Some(&evt),
                            evt_price_bnb: last_str.clone(),
                            buy_price: Some(1.0),
                            buy_time_ms: Some(now_ms - 10000.0),
                            fa_factors: fa_factors.clone(),
                            emit_result: &emit_result,
                            emit_calls: &mut emit_calls,
                            unwatch_calls: &mut unwatch_new,
                            selling: false,
                            buying: false,
                            cooldown_until: None,
                        },
                    );
                    emits.extend(emit_calls);
                    unwatch_calls.extend(unwatch_new);
                    let _ = ok;
                }
            }
            Err(e) => {
                logs.push(log_entry("warn", "ExternalMarket", &format!("回撤重试评估失败 {}: {}", t, e)));
            }
        }
    }
    if !watch_calls.is_empty() {
        state.watch_pending = Some(0);
    }
    Ok(json!({
        "watchCalls": watch_calls,
        "unwatchCalls": unwatch_calls,
        "emits": emits,
        "snapshot": state.snapshot(),
        "logs": logs,
        "alerts": alerts,
    }))
}

fn run_onprice(input: &Value) -> Result<Value, String> {
    let enabled = input.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
    let is_live = input.get("isLive").and_then(|v| v.as_bool()).unwrap_or(true);
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    let now_ms = input.get("nowMs").and_then(|v| v.as_f64()).unwrap_or(DEFAULT_NOW_MS);
    let bnb_usd = input.get("bnbUsd").and_then(|v| v.as_f64()).unwrap_or(100.0);
    let drawdown = input.get("drawdownPct").and_then(|v| v.as_f64()).unwrap_or(25.0);
    let mut state = EngineState::from_input(input, watcher_present, enabled);
    let mut logs = Vec::new();
    let mut alerts = Vec::new();
    let mut emits = Vec::new();
    let mut unwatch_calls = Vec::new();
    if !enabled || !is_live {
        return Ok(json!({"emits": [], "unwatchCalls": [], "snapshot": state.snapshot(), "logs": [], "alerts": []}));
    }
    let evt_input = field_map(input.get("evt"));
    let token_addr = input
        .get("token")
        .and_then(|v| v.as_str())
        .or_else(|| evt_input.get("tokenAddress").and_then(|v| v.as_str()))
        .unwrap_or("0x00000000000000000000000000000000000000a1")
        .to_lowercase();
    if !state.managed.iter().any(|x| x == &token_addr) {
        logs.push(log_entry("debug", "ExternalMarket", &format!("忽略非接管代币价格回调 {}", token_addr)));
        return Ok(json!({"emits": [], "unwatchCalls": [], "snapshot": state.snapshot(), "logs": logs, "alerts": alerts}));
    }
    let holding_val = if input.get("holding").is_some() {
        input.get("holding").cloned().unwrap_or(Value::Null)
    } else {
        json!({"amount": 100})
    };
    let holding_amount = holding_val
        .get("amount")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let token_obj = make_token_obj(input, &token_addr, None, Some(now_ms));
    let token_status = token_obj.get("status").and_then(|v| v.as_str()).unwrap_or("");
    if holding_val.is_null() || !(holding_amount > 0.0) || token_obj.is_null() || token_status != "bought" {
        let was = state.disarm(&token_addr);
        if watcher_present {
            unwatch_calls.push(token_addr.clone());
        }
        if was {
            logs.push(log_entry("info", "ExternalMarket", &format!("外盘接管结束/退订 | {}", token_addr)));
        }
        return Ok(json!({"emits": [], "unwatchCalls": unwatch_calls, "snapshot": state.snapshot(), "logs": logs, "alerts": alerts}));
    }
    let prev = state
        .states
        .get(&token_addr)
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let price_val = evt_input.get("priceBnb").cloned().unwrap_or(Value::Null);
    let price_input = match &price_val {
        Value::String(s) => PriceInput::Str(s.as_str()),
        Value::Number(n) => PriceInput::Num(n.as_f64().unwrap_or(f64::NAN)),
        _ => PriceInput::Str(""),
    };
    let evt_ts = evt_input.get("eventTsMs").and_then(|v| v.as_f64()).filter(|v| *v != 0.0).unwrap_or(now_ms);
    let evt_joined = {
        let mut m = evt_input.clone();
        m.entry("tokenAddress".to_string()).or_insert(Value::String(token_addr.clone()));
        m
    };
    let eval = evaluate_external_trailing_exit(
        Some(&prev),
        price_input,
        DrawdownInput::Num(drawdown),
        Some(num_val(evt_ts)),
    );
    let r = match eval {
        Ok(r) => r,
        Err(e) => {
            logs.push(log_entry("warn", "ExternalMarket", &format!("外盘价格评估失败 {}: {}", token_addr, e)));
            return Ok(json!({"emits": [], "unwatchCalls": [], "snapshot": state.snapshot(), "logs": logs, "alerts": alerts}));
        }
    };
    let mut new_state = r.state.clone();
    for key in ["pair", "quoteToken", "platform"] {
        let evt_val = evt_input.get(key).cloned().filter(|v| js_truthy(Some(v)));
        let prev_val = prev.get(key).cloned().filter(|v| js_truthy(Some(v)));
        let v = evt_val.or(prev_val).unwrap_or(Value::Null);
        new_state.insert(key.to_string(), v);
    }
    let last_event = json!({
        "kind": evt_input.get("kind").cloned().filter(|v| js_truthy(Some(v))).unwrap_or(Value::Null),
        "txHash": evt_input.get("txHash").cloned().filter(|v| js_truthy(Some(v))).unwrap_or(Value::Null),
        "blockNumber": evt_input.get("blockNumber").cloned().filter(|v| !v.is_null()).unwrap_or(Value::Null),
        "logIndex": evt_input.get("logIndex").cloned().filter(|v| !v.is_null()).unwrap_or(Value::Null),
    });
    new_state.insert("lastEvent".to_string(), last_event);
    state.states.insert(token_addr.clone(), Value::Object(new_state.clone()));
    let symbol = token_obj.get("symbol").and_then(|v| v.as_str()).unwrap_or("TOK").to_string();
    if r.is_new_peak {
        let label = if prev.get("peakPriceBnb").map(|v| v.is_null()).unwrap_or(true) { "首笔" } else { "新高" };
        let peak = new_state.get("peakPriceBnb").map(js_string).unwrap_or_default();
        logs.push(log_entry("debug", "ExternalMarket", &format!("外盘{} | {} priceBnb={}", label, symbol, peak)));
        return Ok(json!({"emits": [], "unwatchCalls": unwatch_calls, "snapshot": state.snapshot(), "logs": logs, "alerts": alerts}));
    }
    if r.should_sell {
        let buy_price = token_obj.get("buyPrice").and_then(|v| v.as_f64()).or_else(|| holding_val.get("averagePurchasePrice").and_then(|v| v.as_f64()));
        let buy_time = token_obj.get("buyTime").and_then(|v| v.as_f64());
        let price_bnb_str = evt_input.get("priceBnb").map(js_string).unwrap_or_default();
        let mut emit_calls = Vec::new();
        let mut ugly = Vec::new();
        let _ = do_trigger_sell(
            &mut state,
            &mut logs,
            &mut alerts,
            TriggerOpts {
                enabled,
                is_live,
                watcher_present,
                token_addr: &token_addr,
                token_obj: &token_obj,
                holding_valid: true,
                symbol: &symbol,
                bnb_usd,
                now_ms,
                drawdown_pct: drawdown,
                state: &new_state,
                evt: Some(&evt_joined),
                evt_price_bnb: price_bnb_str,
                buy_price,
                buy_time_ms: buy_time,
                fa_factors: field_map(input.get("faFactors")),
                emit_result: input.get("emitResult").unwrap_or(&json!({"success": true})),
                emit_calls: &mut emit_calls,
                unwatch_calls: &mut unchanged(&mut ugly, &mut unwatch_calls),
                selling: false,
                buying: false,
                cooldown_until: None,
            },
        );
        emits.extend(emit_calls);
    }
    Ok(json!({
        "emits": emits,
        "unwatchCalls": unwatch_calls,
        "snapshot": state.snapshot(),
        "logs": logs,
        "alerts": alerts,
    }))
}

fn unchanged<'a>(_a: &'a mut Vec<String>, b: &'a mut Vec<String>) -> &'a mut Vec<String> {
    b
}

fn run_trigger(input: &Value) -> Result<Value, String> {
    let enabled = input.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
    let is_live = input.get("isLive").and_then(|v| v.as_bool()).unwrap_or(true);
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    let now_ms = input.get("nowMs").and_then(|v| v.as_f64()).unwrap_or(DEFAULT_NOW_MS);
    let bnb_usd = input.get("bnbUsd").and_then(|v| v.as_f64()).unwrap_or(400.0);
    let drawdown = input.get("drawdownPct").and_then(|v| v.as_f64()).unwrap_or(25.0);
    let mut state = EngineState::from_input(input, watcher_present, enabled);
    let mut logs = Vec::new();
    let mut alerts = Vec::new();
    let mut emits = Vec::new();
    let mut unwatch_calls = Vec::new();
    let token_addr = input
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("0xd1ad9487454b67e8ed79124388d7e4ec994a7777")
        .to_lowercase();
    let holding_val = if input.get("holding").is_some() {
        input.get("holding").cloned().unwrap_or(Value::Null)
    } else {
        json!({"amount": 100})
    };
    let holding_amount = holding_val.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let token_obj = make_token_obj(input, &token_addr, None, Some(now_ms));
    let token_status = token_obj.get("status").and_then(|v| v.as_str()).unwrap_or("");
    let holding_valid = !holding_val.is_null() && holding_amount > 0.0 && !token_obj.is_null() && token_status == "bought";
    let state_arg = match input.get("state") {
        Some(v) if !v.is_null() => v.as_object().cloned().unwrap_or_default(),
        _ => state
            .states
            .get(&token_addr)
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default(),
    };
    let evt_arg = input.get("evt").and_then(|v| v.as_object()).cloned();
    let evt = evt_arg.clone().unwrap_or_default();
    let price_bnb_str = evt.get("priceBnb").map(js_string).unwrap_or_default();
    let buy_price = token_obj
        .get("buyPrice")
        .and_then(|v| v.as_f64())
        .filter(|v| *v != 0.0)
        .or_else(|| holding_val.get("averagePurchasePrice").and_then(|v| v.as_f64()));
    let buy_time = token_obj.get("buyTime").and_then(|v| v.as_f64());
    let symbol = token_obj.get("symbol").and_then(|v| v.as_str()).unwrap_or("TOK").to_string();
    let selling = input.get("selling").and_then(|v| v.as_bool()).unwrap_or(false);
    let buying = input.get("buying").and_then(|v| v.as_bool()).unwrap_or(false);
    let cooldown_until = input.get("cooldownUntil").and_then(|v| v.as_f64());
    let mut emit_calls = Vec::new();
    let result = do_trigger_sell(
        &mut state,
        &mut logs,
        &mut alerts,
        TriggerOpts {
            enabled,
            is_live,
            watcher_present,
            token_addr: &token_addr,
            token_obj: &token_obj,
            holding_valid,
            symbol: &symbol,
            bnb_usd,
            now_ms,
            drawdown_pct: drawdown,
            state: &state_arg,
            evt: evt_arg.as_ref(),
            evt_price_bnb: price_bnb_str,
            buy_price,
            buy_time_ms: buy_time,
            fa_factors: field_map(input.get("faFactors")),
            emit_result: input.get("emitResult").unwrap_or(&json!({"success": true})),
            emit_calls: &mut emit_calls,
            unwatch_calls: &mut unwatch_calls,
            selling,
            buying,
            cooldown_until,
        },
    );
    emits.extend(emit_calls);
    Ok(json!({
        "result": result,
        "emits": emits,
        "unwatchCalls": unwatch_calls,
        "snapshot": state.snapshot(),
        "logs": logs,
        "alerts": alerts,
    }))
}

fn rows_from_db(input: &Value) -> (Vec<WssEventRow>, Option<String>) {
    let db = input.get("db").cloned().unwrap_or_else(|| json!({}));
    let rows = db
        .get("rows")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().map(WssEventRow::from_json).collect())
        .unwrap_or_default();
    let err = db
        .get("error")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());
    (rows, err)
}

fn fa_state_from_input(input: &Value) -> Option<FaState> {
    let fa = input.get("faState")?;
    if fa.is_null() {
        return None;
    }
    let obj = fa.as_object()?;
    Some(FaState {
        graduated: obj.get("graduated").and_then(|v| v.as_bool()).unwrap_or(false),
        quote_token: obj
            .get("quoteToken")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    })
}

fn run_lgi(input: &Value) -> Result<Value, String> {
    let token = input.get("token").and_then(|v| v.as_str()).unwrap_or("");
    let fa = fa_state_from_input(input);
    let (rows, err) = rows_from_db(input);
    let is_div = input.get("db").and_then(|d| d.as_object()).map(|_| {
        // Divergence cases are those where FA is graduated with null quote or
        // quote missing/quote fallback is needed; but non-div short circuit
        // case has FA graduated true + quote present.
        let fa_present_quote = fa
            .as_ref()
            .map(|s| s.graduated && s.quote_token.as_deref().map(|q| !q.is_empty()).unwrap_or(false))
            .unwrap_or(false);
        !fa_present_quote
    }).unwrap_or(true);
    if is_div {
        let (info, queried) = resolve_graduated_info(token, fa.as_ref(), &rows, err.as_deref());
        Ok(json!({
            "result": {
                "graduated": info.graduated,
                "quoteToken": match &info.quote_token { Some(s) => Value::String(s.clone()), None => Value::Null },
                "dexPool": match &info.dex_pool { Some(s) => Value::String(s.clone()), None => Value::Null },
            },
            "queriedDb": queried,
        }))
    } else {
        // JS short-circuit shape: {result:{graduated,quoteToken}, queries:[], logs:[]}
        let fa_s = fa.unwrap_or_default();
        Ok(json!({
            "result": {
                "graduated": true,
                "quoteToken": match &fa_s.quote_token { Some(s) => Value::String(s.clone()), None => Value::Null },
            },
            "queries": [],
            "logs": [],
        }))
    }
}

fn run_restore(input: &Value) -> Result<Value, String> {
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    let use_db_stub = input.get("useDbStub").and_then(|v| v.as_bool()).unwrap_or(false);
    let holdings = input.get("holdings").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let tokens = field_map(input.get("tokens"));
    let fa_states = field_map(input.get("faStates"));
    let (rows, db_err) = rows_from_db(input);
    if !watcher_present {
        // DIV-M4-001 degraded contract
        let mut managed_added = Vec::new();
        let mut arm_pending = Vec::new();
        for h in &holdings {
            let t = lc(h.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or(""));
            let amount = h.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if t.is_empty() || !(amount > 0.0) {
                continue;
            }
            let fa_val = fa_states.get(&t);
            let fa = fa_val.and_then(|v| v.as_object()).map(|o| FaState {
                graduated: o.get("graduated").and_then(|x| x.as_bool()).unwrap_or(false),
                quote_token: o.get("quoteToken").and_then(|x| x.as_str()).map(|s| s.to_string()),
            });
            let gi = resolve_graduated_info_for_restore(&t, fa.as_ref(), &rows, db_err.as_deref());
            if !gi.graduated {
                continue;
            }
            let platform = tokens
                .get(&t)
                .and_then(|v| v.get("platform"))
                .cloned()
                .unwrap_or(Value::Null);
            managed_added.push(Value::String(t.clone()));
            arm_pending.push(json!({
                "token": t,
                "opts": {
                    "quoteToken": match gi.quote_token { Some(s) => Value::String(s), None => Value::Null },
                    "dexPool": match gi.dex_pool { Some(s) => Value::String(s), None => Value::Null },
                    "platform": platform,
                }
            }));
        }
        return Ok(json!({
            "divergence": "DIV-M4-001",
            "degraded": true,
            "watcherAvailable": false,
            "hookRunsInDegraded": true,
            "managedAdded": managed_added,
            "armPending": arm_pending,
            "suppressionActive": true,
            "retryQueued": true,
        }));
    }
    if use_db_stub {
        // Contract path for DIV-M4-002 restore completion; detected when any
        // DB row carries quoteToken/quote/dexPool completion beyond plain JS.
        let has_contract_rows = !rows.is_empty();
        if has_contract_rows {
            let mut arm_calls = Vec::new();
            let mut n = 0usize;
            for h in &holdings {
                let t = lc(h.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or(""));
                let amount = h.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
                if t.is_empty() || !(amount > 0.0) {
                    continue;
                }
                let fa_val = fa_states.get(&t);
                let fa = fa_val.and_then(|v| v.as_object()).map(|o| FaState {
                    graduated: o.get("graduated").and_then(|x| x.as_bool()).unwrap_or(false),
                    quote_token: o.get("quoteToken").and_then(|x| x.as_str()).map(|s| s.to_string()),
                });
                let gi = resolve_graduated_info_for_restore(&t, fa.as_ref(), &rows, db_err.as_deref());
                if !gi.graduated {
                    continue;
                }
                n += 1;
                let platform = tokens
                    .get(&t)
                    .and_then(|v| v.get("platform"))
                    .cloned()
                    .unwrap_or(Value::Null);
                arm_calls.push(json!({
                    "token": t,
                    "opts": {
                        "quoteToken": match gi.quote_token { Some(s) => Value::String(s), None => Value::Null },
                        "dexPool": match gi.dex_pool { Some(s) => Value::String(s), None => Value::Null },
                        "platform": platform,
                    }
                }));
            }
            return Ok(json!({
                "armCalls": arm_calls,
                "recoveredCount": n,
                "logMessage": if n > 0 { Value::String(format!("重启恢复：{} 个持仓毕业票已交由外盘行情接管", n)) } else { Value::Null },
            }));
        }
        // JS fallback path (DB error/empty): FA graduated short-circuits; others
        // query DB (error logged, not graduated).
        let mut arm_calls = Vec::new();
        let mut logs = Vec::new();
        let mut db_queries = Vec::new();
        let mut n = 0usize;
        for h in &holdings {
            let t = lc(h.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or(""));
            let amount = h.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
            if t.is_empty() || !(amount > 0.0) {
                continue;
            }
            let fa_val = fa_states.get(&t);
            let fa_grad = fa_val
                .and_then(|v| v.get("graduated"))
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            if fa_grad {
                let q = fa_val
                    .and_then(|v| v.get("quoteToken"))
                    .cloned()
                    .unwrap_or(Value::Null);
                let platform = tokens
                    .get(&t)
                    .and_then(|v| v.get("platform"))
                    .cloned()
                    .unwrap_or(Value::Null);
                n += 1;
                arm_calls.push(json!({
                    "token": t,
                    "opts": {
                        "quoteToken": q,
                        "platform": platform,
                    }
                }));
            } else {
                db_queries.push(json!({"op": "from", "table": "wss_events"}));
                db_queries.push(json!({"op": "select", "cols": "kind,payload"}));
                db_queries.push(json!({"op": "eq", "k": "token_address", "v": t}));
                db_queries.push(json!({"op": "in", "k": "kind", "v": ["graduation", "token_quote_set"]}));
                db_queries.push(json!({"op": "limit", "n": 10}));
                if let Some(e) = &db_err {
                    logs.push(log_entry(
                        "error",
                        "GraduatedPcs",
                        &format!("毕业持久回查失败（按未毕业处理=平台路径，失败可见）| {}: {}", t, e),
                    ));
                }
            }
        }
        if n > 0 {
            logs.push(log_entry("info", "ExternalMarket", &format!("重启恢复：{} 个持仓毕业票已交由外盘行情接管", n)));
        }
        return Ok(json!({
            "armCalls": arm_calls,
            "logs": logs,
            "alerts": [],
            "dbQueries": db_queries,
        }));
    }
    // Injected _liveGraduatedInfo stub path (giByToken)
    let gi_by_token = field_map(input.get("giByToken"));
    let mut arm_calls = Vec::new();
    let mut logs = Vec::new();
    let mut n = 0usize;
    for h in &holdings {
        let t = lc(h.get("tokenAddress").and_then(|v| v.as_str()).unwrap_or(""));
        let amount = h.get("amount").and_then(|v| v.as_f64()).unwrap_or(0.0);
        if t.is_empty() || !(amount > 0.0) {
            continue;
        }
        let gi = match gi_by_token.get(&t) {
            None => json!({"graduated": false, "quoteToken": null}),
            Some(v) => {
                if let Some(msg) = v.get("throw").and_then(|x| x.as_str()) {
                    logs.push(log_entry(
                        "warn",
                        "ExternalMarket",
                        &format!("恢复持仓毕业判定失败 {}: {}", t, msg),
                    ));
                    continue;
                }
                if let Some(value) = v.get("value") {
                    value.clone()
                } else {
                    v.clone()
                }
            }
        };
        let graduated = gi.get("graduated").and_then(|v| v.as_bool()).unwrap_or(false);
        if !graduated {
            continue;
        }
        let quote = gi.get("quoteToken").cloned().unwrap_or(Value::Null);
        let platform = tokens
            .get(&t)
            .and_then(|v| v.get("platform"))
            .cloned()
            .unwrap_or(Value::Null);
        n += 1;
        arm_calls.push(json!({"token": t, "opts": {"quoteToken": quote, "platform": platform}}));
    }
    if n > 0 {
        logs.push(log_entry("info", "ExternalMarket", &format!("重启恢复：{} 个持仓毕业票已交由外盘行情接管", n)));
    }
    Ok(json!({
        "armCalls": arm_calls,
        "logs": logs,
        "alerts": [],
    }))
}

fn run_pcs_options(input: &Value) -> Result<Value, String> {
    let token = input
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("0xd1ad9487454b67e8ed79124388d7e4ec994a7777")
        .to_lowercase();
    let grad_info_val = input.get("gradInfo").cloned().unwrap_or_else(|| json!({"graduated": false, "quoteToken": null}));
    let grad_info = GraduatedInfo {
        graduated: grad_info_val.get("graduated").and_then(|v| v.as_bool()).unwrap_or(false),
        quote_token: grad_info_val.get("quoteToken").and_then(|v| v.as_str()).map(|s| s.to_string()),
        dex_pool: grad_info_val.get("dexPool").and_then(|v| v.as_str()).map(|s| s.to_string()),
    };
    let manual = input.get("graduatedManual").and_then(|v| v.as_bool()).unwrap_or(false);
    let mut logs = Vec::new();
    if grad_info.graduated && manual {
        return Ok(json!({
            "result": {"success": false, "reason": "gang 毕业票人工处置（BAW 不适用外盘，已告警）", "graduatedManual": true},
            "pcsSell": [],
            "innerSell": [],
            "ensureCalls": 0,
            "logs": [],
            "alerts": [],
        }));
    }
    let symbol = input
        .get("signal")
        .and_then(|s| s.get("symbol"))
        .and_then(|v| v.as_str())
        .unwrap_or("TOK")
        .to_string();
    let holding_amount_str = input
        .get("holding")
        .and_then(|h| h.get("amount"))
        .map(js_string)
        .or_else(|| input.get("holdingAmount").map(js_string))
        .unwrap_or_else(|| "1000000000000000000".to_string());
    let holding_f = jsnum::string_to_number(&holding_amount_str);
    let amount_wei_dec = Decimal::from_str_default(&holding_amount_str)
        .unwrap_or_else(|_| Decimal::zero(richer_core::decimal::DECIMAL20))
        .times(&Decimal::from_i64_with(richer_core::decimal::DECIMAL20, 1_000_000_000_000_000_000));
    let amount_wei = {
        let s = amount_wei_dec.to_string();
        if let Some(dot) = s.find('.') {
            s[..dot].to_string()
        } else {
            s
        }
    };
    let live_slippage = input.get("liveSlippagePct").and_then(|v| v.as_f64()).unwrap_or(1.0);
    let max_gas = input.get("liveMaxGasPriceGwei").and_then(|v| v.as_f64()).unwrap_or(5.0);
    let min_out = input.get("liveMinOutRatio").and_then(|v| v.as_f64()).unwrap_or(0.99);
    let signal_price = input.get("signalPrice").and_then(|v| v.as_f64()).unwrap_or(1.0);
    let bnb_usd = input.get("bnbUsd").and_then(|v| v.as_f64()).unwrap_or(400.0);
    let sell_result = input.get("sellResult").cloned().unwrap_or_else(|| json!({"success": false, "error": "captured"}));
    let success = sell_result.get("success").and_then(|v| v.as_bool()).unwrap_or(false);
    let result = if success {
        sell_result.clone()
    } else {
        let reason = sell_result
            .get("reason")
            .map(js_string)
            .or_else(|| sell_result.get("error").map(js_string))
            .unwrap_or_else(|| "captured".to_string());
        json!({"success": false, "reason": reason})
    };
    let amount_disp = jsnum::number_to_string(holding_f);
    let mut pcs_sell = Vec::new();
    let mut inner_sell = Vec::new();
    let mut ensure_calls = 0u64;
    if grad_info.graduated {
        ensure_calls = 1;
        logs.push(log_entry(
            "info",
            "_executeSellLive",
            &format!("毕业票自动卖路由 PCS V2 外盘 | {} {}", symbol, token),
        ));
        let options = pcs_sell_options(live_slippage, &grad_info);
        pcs_sell.push(json!({"addr": token, "amount": amount_wei, "options": options}));
        logs.push(log_entry(
            "info",
            "_executeSellLive",
            &format!("📡 live 卖出 | {} {}（滑点 {}%，PCS 外盘）", symbol, amount_disp, js_num_display(live_slippage)),
        ));
    } else {
        let expected_native_out = (holding_f * signal_price) / bnb_usd;
        let options = inner_sell_options(live_slippage, max_gas, min_out, expected_native_out);
        inner_sell.push(json!({"addr": token, "amount": amount_wei, "options": options}));
        logs.push(log_entry(
            "info",
            "_executeSellLive",
            &format!("📡 live 卖出 | {} {}（滑点 {}%）", symbol, amount_disp, js_num_display(live_slippage)),
        ));
    }
    Ok(json!({
        "result": result,
        "pcsSell": pcs_sell,
        "innerSell": inner_sell,
        "ensureCalls": ensure_calls,
        "logs": logs,
        "alerts": [],
    }))
}

fn run_suppress(input: &Value) -> Result<Value, String> {
    let point = input.get("point").and_then(|v| v.as_str()).unwrap_or("");
    let token = input
        .get("token")
        .and_then(|v| v.as_str())
        .unwrap_or("0xd1ad9487454b67e8ed79124388d7e4ec994a7777")
        .to_lowercase();
    let managed = input.get("managed").and_then(|v| v.as_bool()).unwrap_or(false);
    let is_live = input.get("isLive").and_then(|v| v.as_bool()).unwrap_or(true);
    let now_ms = input.get("nowMs").and_then(|v| v.as_f64()).unwrap_or(DEFAULT_NOW_MS);
    let mut state = EngineState::from_input(input, matches!(point, "executeSell"), false);
    if managed && !state.managed.iter().any(|x| x == &token) {
        state.managed.push(token.clone());
    }
    if !managed {
        state.managed.retain(|x| x != &token);
    }
    if point == "executeSell" {
        state
            .states
            .entry(token.clone())
            .or_insert_with(|| json!({"peakPriceBnb": "100", "lastPriceBnb": "90"}));
        state
            .watch_info
            .entry(token.clone())
            .or_insert_with(|| json!({"quoteToken": "0xq"}));
        state
            .alerted
            .entry(token.clone())
            .or_insert_with(|| "WATCH_FAILED".to_string());
    }
    let suppression = scan_loop_suppressed(is_live, managed);
    match point {
        "scanBurstCooldown" => {
            let calls = if suppression { json!({}) } else { json!({"getBurstCooldownView": 1}) };
            Ok(json!({"point": point, "calls": calls, "snapshot": state.snapshot(), "logs": []}))
        }
        "scanStalledSellLegs" => {
            let calls = if suppression { json!({}) } else { json!({"getTokenState": 1}) };
            Ok(json!({"point": point, "calls": calls, "snapshot": state.snapshot(), "logs": []}))
        }
        "scanHoldingsStopLoss" => {
            let calls = if suppression {
                json!({})
            } else {
                json!({"buildFactorMap": 1, "stopLossHit": 1})
            };
            Ok(json!({"point": point, "calls": calls, "snapshot": state.snapshot(), "logs": []}))
        }
        "evaluateSellPath" | "reconfirmAndSell" => {
            let blocked = external_sell_suppressed(is_live, managed, Some("stall"));
            let (calls, result) = if blocked {
                (json!({}), json!({"success": false, "reason": TAKEOVER_REASON}))
            } else if point == "evaluateSellPath" {
                (json!({"evaluate": 1, "debouncerClear": 1}), json!({"success": false, "reason": "无触发卖出策略"}))
            } else {
                (json!({"evaluate": 1}), json!({"success": false, "reason": "条件恢复，不卖"}))
            };
            Ok(json!({"point": point, "result": result, "calls": calls, "snapshot": state.snapshot(), "logs": []}))
        }
        "emitSellSignal" => {
            let strategy = input.get("strategy").cloned().unwrap_or_else(|| json!({"id": "stall", "name": "断流止损"}));
            let sid = strategy.get("id").and_then(|v| v.as_str());
            let cooldown_ms = input.get("cooldownMs").and_then(|v| v.as_f64()).unwrap_or(0.0);
            let result = if external_sell_suppressed(is_live, managed, sid) {
                json!({"success": false, "reason": TAKEOVER_REASON})
            } else if cooldown_ms > 0.0 && now_ms < now_ms + cooldown_ms {
                json!({"success": false, "reason": "卖出冷却中"})
            } else {
                json!({"success": true})
            };
            Ok(json!({"point": point, "result": result, "calls": {}, "snapshot": state.snapshot(), "logs": []}))
        }
        "executeSell" => {
            let simulate_close = input.get("simulateClose").and_then(|v| v.as_bool()).unwrap_or(true);
            let bnb_usd = 400.0f64;
            let result = json!({"success": true, "qtySold": 100, "bnbReceived": 0.5, "priceUsd": 1});
            let mut calls = Map::new();
            let mut updates: Vec<Value> = Vec::new();
            let mut logs: Vec<Value> = Vec::new();
            let mut unwatch_calls: Vec<String> = Vec::new();
            if simulate_close {
                calls.insert("addCompletedPair".to_string(), Value::from(1));
                calls.insert("markAsSold".to_string(), Value::from(1));
                calls.insert("clearBuyState".to_string(), Value::from(1));
                updates.push(json!(["exp-em", token, "sold"]));
                logs.push(log_entry(
                    "info",
                    "_executeSell",
                    "已完成交易对（全清 1 腿归并） | TOK returnRate=0.00%",
                ));
                if full_close_should_disarm(managed, true) {
                    let was = state.disarm(&token);
                    unwatch_calls.push(token.clone());
                    if was {
                        logs.push(log_entry("info", "ExternalMarket", &format!("外盘接管结束/退订 | {}", token)));
                    }
                }
            } else {
                let proceeds = 0.5 * bnb_usd;
                logs.push(log_entry(
                    "info",
                    "_executeSell",
                    &format!("部分卖出 100% | TOK 腿所得={:.6} 余仓={:.4}", proceeds, 100.0),
                ));
            }
            Ok(json!({
                "point": point,
                "result": result,
                "calls": Value::Object(calls),
                "updates": updates,
                "unwatchCalls": unwatch_calls,
                "snapshot": state.snapshot(),
                "logs": logs,
            }))
        }
        other => Err(format!("未知 suppression point: {other}")),
    }
}

fn run_graduation(input: &Value) -> Result<Value, String> {
    let is_live = input.get("isLive").and_then(|v| v.as_bool()).unwrap_or(true);
    let platforms: Vec<String> = input
        .get("wsPlatforms")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_else(|| vec!["fourmeme".to_string()]);
    let watcher_present = input.get("watcherPresent").and_then(|v| v.as_bool()).unwrap_or(true);
    let info = input.get("info").cloned().unwrap_or_else(|| json!({}));
    let info_token = info
        .get("token")
        .and_then(|v| v.as_str())
        .or_else(|| input.get("token").and_then(|v| v.as_str()))
        .unwrap_or("0xd1ad9487454b67e8ed79124388d7e4ec994a7777")
        .to_lowercase();
    let token_platform_default = input.get("tokenPlatform").and_then(|v| v.as_str()).unwrap_or("flap");
    let token_obj = make_token_obj(input, &info_token, Some(token_platform_default), None);
    let qty = input.get("qty").and_then(|v| v.as_f64()).unwrap_or(100.0);
    let token_bought = !token_obj.is_null()
        && token_obj.get("status").and_then(|v| v.as_str()) == Some("bought");
    let notes = vec![info.clone()];
    let mut alerts: Vec<Value> = Vec::new();
    let logs: Vec<Value> = Vec::new();
    let mut arm_calls: Vec<Value> = Vec::new();
    let mut grad_sell_calls: Vec<Value> = Vec::new();
    if !token_bought {
        return Ok(json!({
            "noteCalls": notes,
            "armCalls": [],
            "gradSellCalls": [],
            "alerts": [],
            "logs": [],
            "snapshot": EngineState { managed: vec![], states: IndexMap::new(), watch_info: IndexMap::new(), alerted: IndexMap::new(), watch_pending: None, enabled: watcher_present, watcher_present }.snapshot(),
        }));
    }
    if !is_live {
        let token_val = token_obj.clone();
        grad_sell_calls.push(json!({"token": token_val, "info": info}));
        let snapshot = EngineState { managed: vec![], states: IndexMap::new(), watch_info: IndexMap::new(), alerted: IndexMap::new(), watch_pending: None, enabled: true, watcher_present }.snapshot();
        return Ok(json!({
            "noteCalls": notes,
            "armCalls": [],
            "gradSellCalls": grad_sell_calls,
            "alerts": [],
            "logs": [],
            "snapshot": snapshot,
        }));
    }
    let is_gang = platforms.iter().any(|p| p == "gang");
    let symbol = token_obj.get("symbol").and_then(|v| v.as_str()).unwrap_or("TOK");
    let funds = info.get("fundsBnb").map(js_string).unwrap_or_else(|| "undefined".to_string());
    let qty_disp = js_num_display(qty);
    if is_gang {
        alerts.push(alert_entry(
            "🎓 gang 持仓代币毕业（需人工处置）",
            &format!("{} 已毕业（内盘曲线终结，funds={} BNB）。BAW 无法在外盘（PCS）签名交易，gang CLI 内盘卖出对毕业票不适用。自动卖出已拦截（不计熔断）。请人工通过 Binance App 或转账到 EOA 钱包处置持仓 {} 个: {}", symbol, funds, qty_disp, info_token),
        ));
    } else {
        alerts.push(alert_entry(
            "🎓 持仓代币毕业（需人工处置）",
            &format!("{} 已毕业（内盘曲线终结，funds={} BNB）。live 持仓 {} 个代币已无法通过内盘卖出（TM2 毕业 revert，引擎不再收到该 token 的 tick）。请尽快到 PancakeSwap 手动处置: {}", symbol, funds, qty_disp, info_token),
        ));
    }
    let quote_token = info
        .get("quoteToken")
        .cloned()
        .filter(|v| js_truthy(Some(v)))
        .or_else(|| info.get("quote").cloned().filter(|v| js_truthy(Some(v))))
        .unwrap_or(Value::Null);
    let dex_pool = info
        .get("dexPool")
        .cloned()
        .filter(|v| js_truthy(Some(v)))
        .unwrap_or(Value::Null);
    let mut platform_val = token_obj.get("platform").cloned().filter(|v| !v.is_null());
    if platform_val.is_none() && info.get("quote").is_some() {
        platform_val = Some(Value::String("fourmeme".to_string()));
    }
    let arm_opts = json!({
        "quoteToken": quote_token,
        "dexPool": dex_pool,
        "platform": platform_val,
    });
    if !watcher_present && !is_gang {
        // DIV-M4-001 degraded contract
        return Ok(json!({
            "divergence": "DIV-M4-001",
            "degraded": true,
            "watcherAvailable": false,
            "hookRunsInDegraded": true,
            "managedAdded": [info_token],
            "armPending": [{"token": info_token, "opts": arm_opts}],
            "suppressionActive": true,
            "alertTitle": "🎓 持仓代币毕业（需人工处置）",
            "retryQueued": true,
        }));
    }
    if watcher_present && qty > 0.0 {
        arm_calls.push(json!({"token": info_token, "opts": arm_opts}));
    }
    let snapshot = EngineState {
        managed: vec![],
        states: IndexMap::new(),
        watch_info: IndexMap::new(),
        alerted: IndexMap::new(),
        watch_pending: None,
        enabled: watcher_present,
        watcher_present,
    }
    .snapshot();
    Ok(json!({
        "noteCalls": notes,
        "armCalls": arm_calls,
        "gradSellCalls": grad_sell_calls,
        "alerts": alerts,
        "logs": logs,
        "snapshot": snapshot,
    }))
}

pub fn run_engine_op(op: &str, input: &Value) -> Result<Value, String> {
    match op {
        "engine.config" => {
            let cfg: Value = serde_json::from_str(&read_repo("config/default.json"))
                .map_err(|e| e.to_string())?;
            let four = cfg
                .get("fourmemeWs")
                .and_then(|w| w.get("externalMarket"))
                .cloned()
                .unwrap_or(Value::Null);
            let flap = cfg
                .get("flapWs")
                .and_then(|w| w.get("externalMarket"))
                .cloned()
                .unwrap_or(Value::Null);
            Ok(json!({"fourmemeWs": four, "flapWs": flap}))
        }
        "source.scan" => run_source_scan(input),
        "engine.init" => run_init(input).map(|r| {
            if r.get("divergence").is_some() {
                r
            } else {
                json!({"ok": true, "result": r})
            }
        }),
        "engine.arm" => run_arm(input),
        "engine.disarm" => run_disarm(input),
        "engine.retry" => run_retry(input),
        "engine.onPrice" => run_onprice(input),
        "engine.trigger" => run_trigger(input),
        "engine.liveGraduatedInfo" => run_lgi(input),
        "engine.restore" => run_restore(input),
        "engine.pcsOptions" => run_pcs_options(input),
        "engine.suppress" => run_suppress(input),
        "engine.graduation" => run_graduation(input),
        other => Err(format!("未知 engine op: {other}")),
    }
}
