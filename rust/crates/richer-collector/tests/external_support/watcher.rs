//! ExternalMarketWatcher fixture scenario runner (fake ws client, scripted provider, fake clock/logger).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

use richer_collector::external_market::chain_configs::BSC;
use richer_collector::external_market::external_market_watcher::*;
use richer_collector::external_market::pool_discovery::EvmRpc;
use richer_collector::external_market::swap_decoder::{js_string_value, BuiltSwap, PoolInfo};
use richer_core::time::Clock;
use serde_json::{json, Map, Value};

use super::pool::{encode_call, summarize_calls, ScriptedProvider};
use super::*;

const DEFAULT_START_MS: f64 = 1_700_000_000_000.0;

#[derive(Clone)]
struct TestClock {
    inner: Rc<RefCell<f64>>,
}
impl TestClock {
    fn new(now: f64) -> Self {
        Self { inner: Rc::new(RefCell::new(now)) }
    }
    fn set(&self, now: f64) {
        *self.inner.borrow_mut() = now;
    }
    fn get(&self) -> f64 {
        *self.inner.borrow()
    }
}
impl Clock for TestClock {
    fn now_ms(&self) -> f64 {
        self.get()
    }
}

#[derive(Clone)]
struct FakeWatcherClient {
    state: Rc<RefCell<FakeClientState>>,
}
struct FakeClientState {
    subs: Vec<Value>,
    removed: Vec<String>,
    connect_calls: u64,
    stop_calls: u64,
    connected: bool,
    add_sub_error: Option<WsClientError>,
    sub_id: String,
}
impl WatcherWsClient for FakeWatcherClient {
    fn connect(&mut self) {
        let mut s = self.state.borrow_mut();
        s.connect_calls += 1;
        s.connected = true;
    }
    fn stop(&mut self) {
        let mut s = self.state.borrow_mut();
        s.stop_calls += 1;
        s.connected = false;
    }
    fn is_open(&self) -> bool {
        self.state.borrow().connected
    }
    fn add_subscription(&mut self, name: &str, params: Value) -> Result<String, WsClientError> {
        let mut s = self.state.borrow_mut();
        s.subs.push(json!({"name": name, "params": params}));
        if let Some(e) = &s.add_sub_error {
            return Err(e.clone());
        }
        Ok(format!("sub-{}", name))
    }
    fn remove_subscription(&mut self, name: &str) {
        self.state.borrow_mut().removed.push(name.to_string());
    }
}

#[derive(Clone)]
struct FakeLogger {
    state: Rc<RefCell<Vec<Value>>>,
    throw_levels: Vec<String>,
}
impl WatcherLogger for FakeLogger {
    fn log(&mut self, level: &str, experiment_id: &str, module: &str, message: &str) {
        self.state.borrow_mut().push(json!({
            "level": level,
            "args": [experiment_id, module, message],
        }));
        if self.throw_levels.iter().any(|l| l == level) {
            panic!("logger({level}) boom");
        }
    }
}

fn parse_optional_str(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(v) if is_undef_marker(v) => None,
        Some(v) => Some(js_string_value(v)),
    }
}

fn parse_f64_opt(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Null) | None => None,
        Some(v) if is_undef_marker(v) => None,
        Some(v) => f64_from_fixture(v),
    }
}

fn encode_stats_json(s: &WatcherStats, active_watches: usize, subscribed_pairs: Vec<String>, last_log_at: Option<f64>) -> Value {
    json!({
        "watchRequests": s.watch_requests,
        "watched": s.watched,
        "unwatched": s.unwatched,
        "logsReceived": s.logs_received,
        "droppedForeignLogs": s.dropped_foreign_logs,
        "staleLogs": s.stale_logs,
        "decodeErrors": s.decode_errors,
        "priceEvents": s.price_events,
        "anchorCount": s.anchor_count,
        "subscribeFailures": s.subscribe_failures,
        "activeWatches": active_watches,
        "subscribedPairs": subscribed_pairs,
        "lastLogAt": match last_log_at { Some(v) if v != 0.0 => enc_num(v), _ => Value::Null },
    })
}

fn encode_pool(pool: &PoolInfo) -> Value {
    json!({
        "address": pool.address,
        "version": pool.version,
        "token": pool.token,
        "quote": pool.quote,
        "token0": pool.token0,
        "token1": pool.token1,
        "decimals0": pool.decimals0,
        "decimals1": pool.decimals1,
    })
}

fn encode_cursor(c: &Option<WatchCursor>) -> Value {
    match c {
        Some(c) => json!({"blockNumber": enc_num(c.block_number as f64), "logIndex": enc_num(c.log_index as f64)}),
        None => Value::Null,
    }
}

fn encode_watch(w: &Watch) -> Value {
    json!({
        "token": w.token,
        "pair": w.pair,
        "quote": w.quote,
        "platform": match &w.platform { Some(p) => Value::String(p.clone()), None => Value::Null },
        "pool": encode_pool(&w.pool),
        "reserve0": enc_big_u(&w.reserve0),
        "reserve1": enc_big_u(&w.reserve1),
        "cursor": encode_cursor(&w.cursor),
        "active": w.active,
        "lastEmitTx": match &w.last_emit_tx { Some(s) => Value::String(s.clone()), None => Value::Null },
        "lastPriceQuote": match &w.last_price_quote { Some(d) => enc_dec(d), None => Value::Null },
        "lastPriceBnb": match &w.last_price_bnb { Some(d) => enc_dec(d), None => Value::Null },
        "lastEventAt": match w.last_event_at { Some(v) => enc_num(v), None => Value::Null },
        "lastError": match &w.last_error { Some(s) => Value::String(s.clone()), None => Value::Null },
    })
}

fn encode_watch_result(w: &Watch) -> Value {
    json!({
        "pair": w.pair,
        "quote": w.quote,
        "platform": match &w.platform { Some(p) => Value::String(p.clone()), None => Value::Null },
        "active": w.active,
        "cursor": encode_cursor(&w.cursor),
    })
}

fn encode_swap(swap: &Option<BuiltSwap>) -> Value {
    match swap {
        None => Value::Null,
        Some(s) => json!({
            "side": s.side,
            "amountToken": enc_dec(&s.amount_token),
            "amountQuote": enc_dec(&s.amount_quote),
            "priceQuote": match &s.price_quote { Some(d) => enc_dec(d), None => Value::Null },
        }),
    }
}

fn encode_price_event(e: &PriceEvent) -> Value {
    json!({
        "tokenAddress": e.token_address,
        "pair": e.pair,
        "quoteToken": e.quote_token,
        "platform": match &e.platform { Some(p) => Value::String(p.clone()), None => Value::Null },
        "priceQuote": enc_dec(&e.price_quote),
        "priceBnb": enc_dec(&e.price_bnb),
        "kind": e.kind,
        "swap": encode_swap(&e.swap),
        "txHash": e.tx_hash,
        "blockNumber": enc_num(e.block_number as f64),
        "logIndex": enc_num(e.log_index as f64),
        "eventTsMs": enc_num(e.event_ts_ms),
    })
}

fn encode_quote_rate_calls(calls: &[QuoteRateCall]) -> Vec<Value> {
    calls
        .iter()
        .map(|c| match c {
            QuoteRateCall::Override { quote, deferred, index } => {
                if *deferred {
                    json!({"quote": quote, "deferred": true, "index": index.unwrap_or(0)})
                } else {
                    json!({"quote": quote, "deferred": false})
                }
            }
        })
        .collect()
}

struct ScenarioCtx {
    watcher: ExternalMarketWatcher,
    provider: Rc<ScriptedProvider>,
    client_state: Rc<RefCell<FakeClientState>>,
    logs: Rc<RefCell<Vec<Value>>>,
    prices: Rc<RefCell<Vec<PriceEvent>>>,
    clock: TestClock,
}

fn snapshot_value(ctx: &ScenarioCtx, summary_calls: bool) -> Value {
    let w = &ctx.watcher;
    let stats = encode_stats_json(
        &w.stats,
        w.active_watches_count(),
        w.subscribed_pairs(),
        w.last_log_at,
    );
    let mut watches = Map::new();
    for (t, watch) in w.watches.iter() {
        watches.insert(t.clone(), encode_watch(watch));
    }
    let pair_to_token: Vec<Value> = w
        .pair_to_token
        .iter()
        .map(|(p, t)| json!([p, t]))
        .collect();
    let quote_rate_cache: Vec<Value> = w
        .quote_rate_cache
        .iter()
        .map(|(q, v)| json!({"quote": q, "rate": enc_dec(&v.rate), "atMs": enc_num(v.at_ms)}))
        .collect();
    let decimals_cache: Vec<Value> = w
        .decimals_cache
        .iter()
        .map(|(a, d)| json!([a, d]))
        .collect();
    let prices: Vec<Value> = ctx.prices.borrow().iter().map(encode_price_event).collect();
    let cs = ctx.client_state.borrow();
    let calls = ctx.provider.calls();
    let provider_calls = if summary_calls {
        summarize_calls(&calls)
    } else {
        Value::Array(calls.iter().map(encode_call).collect())
    };
    let logs = ctx.logs.borrow().clone();
    json!({
        "getStats": stats,
        "watches": Value::Object(watches),
        "pairToToken": pair_to_token,
        "quoteRateCache": quote_rate_cache,
        "decimalsCache": decimals_cache,
        "prices": prices,
        "client": {
            "subs": cs.subs,
            "removed": cs.removed,
            "connectCalls": cs.connect_calls,
            "stopCalls": cs.stop_calls,
            "connected": cs.connected,
        },
        "logs": logs,
        "quoteRateCalls": encode_quote_rate_calls(&w.quote_rate_calls),
        "providerCalls": provider_calls,
        "timers": [],
        "now": enc_num(ctx.clock.get()),
        "started": w.started(),
        "stopped": w.stopped(),
    })
}

fn stats_out(ctx: &ScenarioCtx) -> Value {
    encode_stats_json(
        &ctx.watcher.stats,
        ctx.watcher.active_watches_count(),
        ctx.watcher.subscribed_pairs(),
        ctx.watcher.last_log_at,
    )
}

fn parse_watch_args(v: &Value) -> WatcherWatchArgs {
    WatcherWatchArgs {
        token: parse_optional_str(v.get("token")),
        quote_token: parse_optional_str(v.get("quoteToken")),
        dex_pool: parse_optional_str(v.get("dexPool")),
        platform: parse_optional_str(v.get("platform")),
    }
}

pub fn run_watcher_ctor(input: &Value) -> Result<Value, String> {
    let config_val = input.get("config").cloned().unwrap_or_else(|| json!({}));
    let config = WatcherConfig::from_json(&config_val);
    let inject_ws = input.get("injectWsClient").and_then(|v| v.as_bool()).unwrap_or(false);
    let inject_provider = input.get("injectProvider").and_then(|v| v.as_bool()).unwrap_or(false);
    let env_val = input.get("env").and_then(|e| e.get("ANKR_WS_URL"));
    let env_str: Option<String> = match env_val {
        None => None,
        Some(v) if is_undef_marker(v) => None,
        Some(Value::Null) => None,
        Some(Value::String(s)) => Some(s.clone()),
        Some(v) => Some(js_string_value(v)),
    };
    match WatcherInitInfo::resolve(&config, inject_ws, inject_provider, env_str.as_deref()) {
        Ok(info) => Ok(json!({
            "ok": true,
            "result": {
                "clientKind": info.client_kind,
                "providerKind": info.provider_kind,
                "hasFactoryV2": info.has_factory_v2,
                "fetchTimeoutMs": enc_num(info.fetch_timeout_ms),
                "quoteRateTtlMs": enc_num(info.quote_rate_ttl_ms),
                "pingIntervalMs": enc_num(info.ping_interval_ms),
                "clientUrlMasked": match info.client_url_masked { Some(s) => Value::String(s), None => Value::Null },
                "clientPingMs": match info.client_ping_ms { Some(v) => enc_num(v), None => Value::Null },
                "providerTimeoutMs": match info.provider_timeout_ms { Some(v) => enc_num(v), None => Value::Null },
            }
        })),
        Err(e) => Ok(json!({
            "ok": false,
            "error": match e.code {
                Some(code) => json!({"name": "Error", "message": e.message, "code": code}),
                None => json!({"name": "Error", "message": e.message}),
            }
        })),
    }
}

pub fn run_watcher_scenario(input: &Value) -> Result<Value, String> {
    let start_ms = input
        .get("startMs")
        .and_then(|v| f64_from_fixture(v))
        .unwrap_or(DEFAULT_START_MS);
    let clock = TestClock::new(start_ms);
    let clock_dyn: Rc<dyn Clock> = Rc::new(clock.clone());
    let provider_script = input.get("providerScript").cloned().unwrap_or_else(|| json!({}));
    let provider = Rc::new(ScriptedProvider::new(&provider_script));
    let provider_dyn: Rc<dyn EvmRpc> = provider.clone();
    let ws_opts = input.get("wsClient").cloned().unwrap_or(Value::Null);
    let add_sub_error = ws_opts.get("addSubscriptionError").and_then(|e| {
        if is_undef_marker(e) || e.is_null() {
            None
        } else {
            let message = e
                .get("message")
                .map(js_string_value)
                .unwrap_or_else(|| js_string_value(e));
            let code = e.get("code").and_then(|c| c.as_str()).map(|s| s.to_string());
            Some(WsClientError { message, code })
        }
    });
    let client_state = Rc::new(RefCell::new(FakeClientState {
        subs: Vec::new(),
        removed: Vec::new(),
        connect_calls: 0,
        stop_calls: 0,
        connected: false,
        add_sub_error,
        sub_id: ws_opts
            .get("subId")
            .and_then(|v| v.as_str())
            .unwrap_or("sub")
            .to_string(),
    }));
    let fake_client = FakeWatcherClient {
        state: client_state.clone(),
    };
    let logs = Rc::new(RefCell::new(Vec::<Value>::new()));
    let throw_levels: Vec<String> = input
        .get("logger")
        .and_then(|l| l.get("throwLevels"))
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let fake_logger = FakeLogger {
        state: logs.clone(),
        throw_levels,
    };
    let prices = Rc::new(RefCell::new(Vec::<PriceEvent>::new()));
    let prices_clone = prices.clone();
    let config_val = input.get("config").cloned().unwrap_or_else(|| json!({}));
    let config = WatcherConfig::from_json(&config_val);
    let experiment_id = input
        .get("experimentId")
        .and_then(|v| v.as_str())
        .unwrap_or("exp-em")
        .to_string();
    let mut watcher = ExternalMarketWatcher::new(
        config,
        experiment_id,
        &BSC,
        provider_dyn,
        Box::new(fake_client),
        clock_dyn,
        Box::new(fake_logger),
        Box::new(move |evt| {
            prices_clone.borrow_mut().push(evt);
        }),
    );
    if let Some(d) = input.get("discoveryOverride") {
        if !is_undef_marker(d) && !d.is_null() {
            if d.as_str() == Some("empty") {
                watcher.set_discovery_override_empty();
            } else if let Some(err) = d.get("error") {
                let message = err
                    .get("message")
                    .map(js_string_value)
                    .unwrap_or_else(|| js_string_value(err));
                let code = err.get("code").and_then(|c| c.as_str()).map(|s| s.to_string());
                watcher.set_discovery_override_error(message, code);
            } else if let Some(ret) = d.get("return") {
                watcher.set_discovery_override_return(
                    ret.get("pair").and_then(|v| v.as_str()).map(|s| s.to_string()),
                    ret.get("quote").and_then(|v| v.as_str()).map(|s| s.to_string()),
                );
            }
        }
    }
    if let Some(rdo) = input.get("readDecimalsOverride") {
        if !rdo.is_null() && !is_undef_marker(rdo) {
            if let Some(n) = f64_from_fixture(rdo) {
                if rdo.is_number() {
                    watcher.set_read_decimals_override_number(n as u32);
                } else if let Some(obj) = rdo.as_object() {
                    let mut map = HashMap::new();
                    for (k, v) in obj {
                        map.insert(k.to_lowercase(), f64_from_fixture(v).unwrap_or(0.0) as u32);
                    }
                    watcher.set_read_decimals_override_map(map);
                } else {
                    watcher.set_read_decimals_override_number(n as u32);
                }
            }
        }
    }
    if let Some(qro) = input.get("quoteRateOverride") {
        if !qro.is_null() && !is_undef_marker(qro) {
            watcher.set_quote_rate_override(js_string_value(qro));
        }
    }
    if input
        .get("deferredQuoteRate")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        watcher.enable_deferred_quote_rate();
    }
    let summary_calls = input
        .get("providerCallsSummary")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let mut ctx = ScenarioCtx {
        watcher,
        provider,
        client_state,
        logs,
        prices,
        clock,
    };
    let mut step_outcomes: Vec<Value> = Vec::new();
    let steps = input.get("steps").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    for step in steps {
        let op = step.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let mut out = Map::new();
        out.insert("op".to_string(), Value::String(op.to_string()));
        let res: Result<Value, String> = (|| match op {
            "start" => {
                ctx.watcher.start();
                let connect_calls = ctx.client_state.borrow().connect_calls;
                Ok(json!({"started": ctx.watcher.started(), "stopClientCalls": connect_calls}))
            }
            "stop" => {
                ctx.watcher.stop();
                let w = &ctx.watcher;
                Ok(json!({
                    "stopped": w.stopped(),
                    "started": w.started(),
                    "watchesSize": w.watches.len(),
                    "pairToTokenSize": w.pair_to_token.len(),
                    "quoteRateCacheSize": w.quote_rate_cache.len(),
                    "decimalsCacheSize": w.decimals_cache.len(),
                    "stats": stats_out(&ctx),
                }))
            }
            "watch" => {
                let args_val = step.get("args").cloned().unwrap_or_else(|| json!({}));
                let args = parse_watch_args(&args_val);
                match ctx.watcher.watch(&args) {
                    Ok(w) => {
                        let cs = ctx.client_state.borrow();
                        Ok(json!({
                            "watch": encode_watch_result(&w),
                            "client": {"subs": cs.subs, "removed": cs.removed},
                        }))
                    }
                    Err(e) => {
                        let cs = ctx.client_state.borrow();
                        // watch failure also records result block in fixture.
                        out.insert("_watch_error_result".to_string(), json!({
                            "stats": stats_out(&ctx),
                            "watchesSize": ctx.watcher.watches.len(),
                            "pairToTokenSize": ctx.watcher.pair_to_token.len(),
                            "client": {"subs": cs.subs, "removed": cs.removed},
                        }));
                        match e.code {
                            Some(code) => Err(format!("__CODED__{}|{}", code, e.message)),
                            None => Err(e.message),
                        }
                    }
                }
            }
            "unwatch" => {
                let token = step.get("token").cloned().unwrap_or(Value::Null);
                let token_str = js_string_value(&token);
                let ret = ctx.watcher.unwatch(&token_str);
                let removed = ctx.client_state.borrow().removed.clone();
                Ok(json!({"ret": ret, "removed": removed}))
            }
            "emitSubscribed" => {
                let name = step.get("name").and_then(|v| v.as_str()).unwrap_or("");
                ctx.watcher.handle_subscribed(name);
                let cursor = step
                    .get("token")
                    .and_then(|v| v.as_str())
                    .and_then(|t| ctx.watcher.get_watch(t).cloned())
                    .and_then(|w| w.cursor);
                let logs_all = ctx.logs.borrow();
                let tail: Vec<Value> = logs_all.iter().rev().take(2).rev().cloned().collect();
                Ok(json!({
                    "anchorCount": ctx.watcher.stats.anchor_count,
                    "cursor": encode_cursor(&cursor),
                    "logsTail": tail,
                }))
            }
            "emitNotification" => {
                let name = step.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let log = step.get("log").cloned().unwrap_or(Value::Null);
                let _ = ctx.watcher.on_client_notification(name, &log);
                Ok(json!({
                    "pricesCount": ctx.prices.borrow().len(),
                    "quoteRateCalls": encode_quote_rate_calls(&ctx.watcher.quote_rate_calls),
                }))
            }
            "resolveDeferred" => {
                let index = step.get("index").and_then(|v| v.as_u64()).unwrap_or(0) as usize;
                let value = step.get("value").cloned().unwrap_or(Value::Null);
                let value_str = js_string_value(&value);
                ctx.watcher.resolve_deferred(index, &value_str)?;
                Ok(json!({
                    "pricesCount": ctx.prices.borrow().len(),
                    "quoteRateCalls": encode_quote_rate_calls(&ctx.watcher.quote_rate_calls),
                }))
            }
            "flush" => Ok(json!({
                "pricesCount": ctx.prices.borrow().len(),
                "quoteRateCalls": encode_quote_rate_calls(&ctx.watcher.quote_rate_calls),
            })),
            "clientEmitError" => {
                let message = step.get("message").map(js_string_value).unwrap_or_default();
                ctx.watcher.on_client_error(&message);
                let logs_all = ctx.logs.borrow();
                let tail: Vec<Value> = logs_all.iter().rev().take(2).rev().cloned().collect();
                Ok(json!({"logsTail": tail}))
            }
            "clientEmitClose" => {
                let why = parse_optional_str(step.get("why"));
                ctx.watcher.on_client_close(why.as_deref());
                let logs_all = ctx.logs.borrow();
                let tail: Vec<Value> = logs_all.iter().rev().take(2).rev().cloned().collect();
                Ok(json!({"logsTail": tail}))
            }
            "setClock" => {
                let now = step.get("nowMs").and_then(|v| f64_from_fixture(v)).unwrap_or(0.0);
                ctx.clock.set(now);
                Ok(json!({"now": enc_num(now)}))
            }
            "getStats" => Ok(stats_out(&ctx)),
            "getWatch" => {
                let token = step.get("token").map(js_string_value).unwrap_or_default();
                match ctx.watcher.get_watch(&token) {
                    Some(w) => Ok(encode_watch(w)),
                    None => Ok(Value::Null),
                }
            }
            "isWatching" => {
                let token = step.get("token").map(js_string_value).unwrap_or_default();
                Ok(Value::Bool(ctx.watcher.is_watching(&token)))
            }
            "snapshot" => Ok(snapshot_value(&ctx, summary_calls)),
            other => Err(format!("watcher.scenario: 未知 step.op {other}")),
        })();
        let watch_error_result = out.shift_remove("_watch_error_result");
        match res {
            Ok(v) => {
                out.insert("ok".to_string(), Value::Bool(true));
                out.insert("result".to_string(), v);
            }
            Err(e) => {
                out.insert("ok".to_string(), Value::Bool(false));
                let (code, message) = if let Some(rest) = e.strip_prefix("__CODED__") {
                    match rest.split_once('|') {
                        Some((c, m)) => (Some(c.to_string()), m.to_string()),
                        None => (None, rest.to_string()),
                    }
                } else {
                    (None, e)
                };
                let mut err = Map::new();
                err.insert("name".to_string(), Value::String("Error".to_string()));
                err.insert("message".to_string(), Value::String(message));
                if let Some(c) = code {
                    err.insert("code".to_string(), Value::String(c));
                }
                out.insert("error".to_string(), Value::Object(err));
                if let Some(r) = watch_error_result {
                    out.insert("result".to_string(), r);
                }
            }
        }
        step_outcomes.push(Value::Object(out));
    }
    let final_snap = snapshot_value(&ctx, summary_calls);
    // JS watch() result returns live wsClient.subs/removed arrays.
    let final_client = final_snap.get("client").cloned().unwrap_or(Value::Null);
    if let Some(fc) = final_client.as_object() {
        for out in step_outcomes.iter_mut() {
            if let Some(cl) = out
                .get_mut("result")
                .and_then(|r| r.get_mut("client"))
                .and_then(|c| c.as_object_mut())
            {
                if let Some(subs) = fc.get("subs").cloned() {
                    cl.insert("subs".to_string(), subs);
                }
                if let Some(rem) = fc.get("removed").cloned() {
                    cl.insert("removed".to_string(), rem);
                }
            }
        }
    }
    // JS snapshot returns live references for prices/logs/quoteRateCalls/
    // client.subs/removed (and full providerCalls); later mutations are visible
    // in earlier serialized snapshots.
    for out in step_outcomes.iter_mut() {
        if out.get("op").and_then(|v| v.as_str()) == Some("snapshot") {
            if let Some(res) = out.get_mut("result").and_then(|v| v.as_object_mut()) {
                for key in ["prices", "logs", "quoteRateCalls"] {
                    if let Some(v) = final_snap.get(key).cloned() {
                        res.insert(key.to_string(), v);
                    }
                }
                if !summary_calls {
                    if let Some(v) = final_snap.get("providerCalls").cloned() {
                        res.insert("providerCalls".to_string(), v);
                    }
                }
                if let (Some(cl), Some(fc)) = (
                    res.get_mut("client").and_then(|v| v.as_object_mut()),
                    final_snap.get("client").and_then(|v| v.as_object()),
                ) {
                    if let Some(subs) = fc.get("subs").cloned() {
                        cl.insert("subs".to_string(), subs);
                    }
                    if let Some(rem) = fc.get("removed").cloned() {
                        cl.insert("removed".to_string(), rem);
                    }
                }
            }
        }
    }
    Ok(json!({"steps": step_outcomes, "final": final_snap}))
}
