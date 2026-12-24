//! Engine configuration: `_applyWsConfig` defaults, shallow merge, platform
//! routing and experiment-config parsers (abstract-engine-mechanisms.md §1.3,
//! §3.1, §6.6, §6.8).
//!
//! All defaults mirror the JS `??` / `===` expressions exactly. No DB / clock /
//! network access.

use richer_core::decimal::{Decimal, DECIMAL20};
use richer_core::js::{js_number_parse_str, js_number_to_string};
use richer_core::platforms::resolve_platforms_value;
use serde_json::{Map, Value};

fn prop<'a>(obj: &'a Value, key: &str) -> Option<&'a Value> {
    obj.as_object().and_then(|m| m.get(key))
}

/// JS `Number(v)` for a JSON value (missing/null handled by callers).
pub fn to_js_number(v: &Value) -> f64 {
    match v {
        Value::Number(n) => n.as_f64().unwrap_or(f64::NAN),
        Value::String(s) => js_number_parse_str(s),
        Value::Bool(b) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Value::Null => 0.0,
        _ => f64::NAN,
    }
}

/// JS `String(v)` for embedding raw values in error messages.
pub fn js_display_string(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => match n.as_f64() {
            Some(f) => js_number_to_string(f),
            None => n.to_string(),
        },
        Value::String(s) => s.clone(),
        Value::Array(items) => items
            .iter()
            .map(|x| {
                if matches!(x, Value::Null) {
                    String::new()
                } else {
                    js_display_string(x)
                }
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".to_string(),
    }
}

/// JS `obj[key] ?? default` then numeric coercion for numeric config keys.
fn num_or(w: &Value, key: &str, default: f64) -> f64 {
    match prop(w, key) {
        None | Some(Value::Null) => default,
        Some(v) => to_js_number(v),
    }
}

fn nested<'a>(w: &'a Value, section: &str) -> Option<&'a Value> {
    prop(w, section).filter(|v| v.is_object())
}

/// `_applyWsConfig(wsConfig)` exact internal field table (FourMeme L233-284).
#[derive(Debug, Clone, PartialEq)]
pub struct WsEngineConfig {
    pub signal_debounce_ms: f64,
    pub signal_debounce_max_wait_ms: f64,
    pub prune_interval_ms: f64,
    pub prune_max_age_ms: f64,
    pub token_pool_evict_min_age_ms: Option<f64>,
    pub portfolio_snapshot_interval_ms: f64,
    pub wss_down_threshold_ms: f64,
    pub wss_self_heal_ms: f64,
    pub signal_gate_per_tick_eval: bool,
    pub sell_hard_exits_enabled: bool,
    pub reserve_native: Decimal,
    pub live_slippage_pct: f64,
    pub live_max_gas_price_gwei: f64,
    pub live_gas_bid_multiplier: f64,
    pub live_gas_bid_min_gwei: f64,
    pub live_max_tax_bps: f64,
    pub live_holdings_sync_ms: f64,
    pub sell_failure_cooldown_ms: f64,
    pub live_min_out_ratio: f64,
    pub live_max_position_tokens: f64,
    pub sell_cb_failures: f64,
    pub sell_cb_cooldown_ms: f64,
    pub live_tx_wait_timeout_ms: f64,
    pub live_tx_receipt_via_wss: bool,
    pub buy_cb_failures: f64,
    pub dust_close_value_bnb: f64,
    /// Resolved `buySignalCooldownMs` etc. are consumed directly by
    /// `BuySignalThrottle`; retained here for logging/parity.
    pub buy_signal_cooldown_ms: f64,
    pub buy_signal_max_per_token: f64,
    pub buy_signal_cooldown_ticks: f64,
    /// `externalMarket` section (parsed on demand via `parse_external_market_config`).
    pub external_market: Value,
}

impl Default for WsEngineConfig {
    fn default() -> Self {
        apply_ws_config(&Value::Object(Map::new()))
    }
}

impl WsEngineConfig {
    pub fn from_json(ws: &Value) -> Self {
        apply_ws_config(ws)
    }
}

fn decimal_or(v: Option<&Value>, default: &str) -> Decimal {
    match v {
        None | Some(Value::Null) => {
            Decimal::from_str_default(default).unwrap_or_else(|_| Decimal::nan(DECIMAL20))
        }
        Some(Value::Number(n)) => Decimal::from_f64_with(DECIMAL20, n.as_f64().unwrap_or(f64::NAN)),
        Some(Value::String(s)) => Decimal::from_str_default(s).unwrap_or_else(|_| Decimal::nan(DECIMAL20)),
        Some(other) => Decimal::from_f64_with(DECIMAL20, to_js_number(other)),
    }
}

/// Public decimal default helper (used by tests / adapters).
pub fn default_reserve_native() -> Decimal {
    decimal_or(None, "0.01")
}

/// `_applyWsConfig(wsConfig)`.
pub fn apply_ws_config(ws: &Value) -> WsEngineConfig {
    let live = nested(ws, "live");
    let live_prop = |key: &str| -> Option<&Value> { live.and_then(|o| prop(o, key)) };

    let evict = match prop(ws, "tokenPoolEvictMinAgeMs") {
        None | Some(Value::Null) => None,
        Some(v) => Some(to_js_number(v)),
    };

    WsEngineConfig {
        signal_debounce_ms: num_or(ws, "signalDebounceMs", 1500.0),
        signal_debounce_max_wait_ms: num_or(ws, "signalDebounceMaxWaitMs", 5000.0),
        prune_interval_ms: num_or(ws, "pruneIntervalMs", 300000.0),
        prune_max_age_ms: num_or(ws, "pruneMaxAgeMs", 1800000.0),
        token_pool_evict_min_age_ms: evict,
        portfolio_snapshot_interval_ms: num_or(ws, "portfolioSnapshotIntervalMs", 30000.0),
        wss_down_threshold_ms: num_or(ws, "wssDownGuardMs", 900000.0),
        wss_self_heal_ms: num_or(ws, "downGuardSelfHealMs", 300000.0),
        signal_gate_per_tick_eval: matches!(prop(ws, "signalGatePerTickEval"), Some(Value::Bool(true))),
        sell_hard_exits_enabled: !matches!(prop(ws, "sellHardExitsEnabled"), Some(Value::Bool(false))),
        reserve_native: decimal_or(live_prop("reserveNative"), "0.01"),
        live_slippage_pct: match live_prop("slippageTolerance") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 5.0,
        },
        live_max_gas_price_gwei: match live_prop("maxGasPrice") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 10.0,
        },
        live_gas_bid_multiplier: match live_prop("gasBidMultiplier") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 4.0,
        },
        live_gas_bid_min_gwei: match live_prop("gasBidMinGwei") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 0.2,
        },
        live_max_tax_bps: match live_prop("maxTaxBps") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 300.0,
        },
        live_holdings_sync_ms: match live_prop("holdingsSyncMs") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 300000.0,
        },
        sell_failure_cooldown_ms: match live_prop("sellFailureCooldownMs") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 60000.0,
        },
        live_min_out_ratio: match live_prop("minOutRatio") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 0.5,
        },
        live_max_position_tokens: match live_prop("maxPositionTokens") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 0.0,
        },
        sell_cb_failures: match live_prop("sellCircuitBreakerFailures") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 5.0,
        },
        sell_cb_cooldown_ms: match live_prop("sellCircuitBreakerCooldownMs") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 1800000.0,
        },
        live_tx_wait_timeout_ms: match live_prop("txWaitTimeoutMs") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 120000.0,
        },
        live_tx_receipt_via_wss: !matches!(live_prop("txReceiptViaWss"), Some(Value::Bool(false))),
        buy_cb_failures: match live_prop("buyCircuitBreakerFailures") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 3.0,
        },
        dust_close_value_bnb: match live_prop("dustCloseValueBnb") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 0.0001,
        },
        buy_signal_cooldown_ms: num_or(ws, "buySignalCooldownMs", f64::NAN),
        buy_signal_max_per_token: num_or(ws, "buySignalMaxPerToken", f64::NAN),
        buy_signal_cooldown_ticks: num_or(ws, "buySignalCooldownTicks", 0.0),
        external_market: match prop(ws, "externalMarket") {
            Some(v) if v.is_object() => v.clone(),
            _ => Value::Object(Map::new()),
        },
    }
}

/// `_mergedWsConfig()`: shallow spread `{...base[section], ...experiment.config[section]}`.
///
/// JS object spread copies own enumerable properties; non-object / null / missing
/// sources contribute nothing (string spread is not meaningful for config and is
/// treated as empty here).
pub fn merged_ws_config(base_root: &Value, section: &str, experiment_config: Option<&Value>) -> Value {
    let mut out = Map::new();
    if let Some(base_section) = prop(base_root, section).and_then(|v| v.as_object()) {
        for (k, v) in base_section {
            out.insert(k.clone(), v.clone());
        }
    }
    if let Some(exp) = experiment_config {
        if let Some(exp_section) = prop(exp, section).and_then(|v| v.as_object()) {
            for (k, v) in exp_section {
                out.insert(k.clone(), v.clone());
            }
        }
    }
    Value::Object(out)
}

/// Experiment config object (`experiment.config`; non-object → `{}`).
pub fn experiment_config(experiment: &Value) -> &Value {
    static EMPTY: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    match prop(experiment, "config") {
        Some(v) if v.is_object() => v,
        _ => EMPTY.get_or_init(|| Value::Object(Map::new())),
    }
}

/// `resolvePlatforms(experiment.config.platform)` (B11: unknown/missing → fourmeme).
pub fn experiment_platforms(experiment_config: &Value) -> Vec<&'static str> {
    resolve_platforms_value(prop(experiment_config, "platform"))
}

/// Retired sell-debounce keys present in the experiment's own ws section.
pub fn retired_sell_debounce_keys(
    experiment_config: &Value,
    ws_section: &str,
) -> Vec<&'static str> {
    let section = prop(experiment_config, ws_section);
    richer_core::sell_debounce::retired_sell_debounce_keys(section)
}

// ───────────────────────────── experiment config parsers ─────────────────────────────

fn finite_number(v: Option<&Value>) -> Option<f64> {
    let n = to_js_number(v?);
    if n.is_finite() {
        Some(n)
    } else {
        None
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StopLossConfig {
    pub time_stop_sec: Option<f64>,
    pub price_stop_pct: Option<f64>,
    pub scan_interval_ms: Option<f64>,
    pub enabled: bool,
}

/// Engine-level stop-loss legs config (§2.3 step 24 / §6.6).
pub fn parse_stop_loss_config(experiment_config: &Value) -> StopLossConfig {
    let sl = prop(experiment_config, "stopLoss");
    let time_stop_sec = match finite_number(sl.and_then(|o| prop(o, "timeStopMinutes"))) {
        Some(n) if n > 0.0 => Some(n * 60.0),
        _ => None,
    };
    let price_stop_pct = match finite_number(sl.and_then(|o| prop(o, "priceStopPercent"))) {
        Some(n) if n < 0.0 => Some(n),
        _ => None,
    };
    let scan_interval_ms = match finite_number(sl.and_then(|o| prop(o, "scanIntervalSec"))) {
        Some(n) if n > 0.0 => Some(n * 1000.0),
        _ => None,
    };
    StopLossConfig {
        time_stop_sec,
        price_stop_pct,
        scan_interval_ms,
        enabled: time_stop_sec.is_some() || price_stop_pct.is_some(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CardConfig {
    pub per_card_bnb: Option<f64>,
    pub cards_enabled: bool,
}

/// `positionManagement.perCardBNB` (§2.3 step 23).
pub fn parse_card_config(experiment_config: &Value) -> CardConfig {
    let raw = prop(experiment_config, "positionManagement").and_then(|o| prop(o, "perCardBNB"));
    let per_card = match raw {
        Some(v) => {
            let n = to_js_number(v);
            if n.is_finite() && n > 0.0 {
                Some(n)
            } else {
                None
            }
        }
        None => None,
    };
    CardConfig {
        per_card_bnb: per_card,
        cards_enabled: per_card.is_some(),
    }
}

/// `tradeAmount || 0.1`.
pub fn parse_trade_amount(experiment_config: &Value) -> f64 {
    match prop(experiment_config, "tradeAmount") {
        Some(v) if js_value_truthy(v) => to_js_number(v),
        _ => 0.1,
    }
}

fn js_value_truthy(v: &Value) -> bool {
    match v {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => match n.as_f64() {
            Some(f) => f != 0.0 && !f.is_nan(),
            None => false,
        },
        Value::String(s) => !s.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `engineInitial || experiment.initial_capital || 10`.
pub fn parse_initial_balance(engine_initial: Option<f64>, experiment: &Value) -> f64 {
    if let Some(v) = engine_initial {
        if v != 0.0 && !v.is_nan() && v.is_finite() {
            return v;
        }
    }
    if let Some(v) = prop(experiment, "initial_capital") {
        if js_value_truthy(v) {
            let n = to_js_number(v);
            if n != 0.0 && !n.is_nan() {
                return n;
            }
        }
    }
    10.0
}

/// `_calculateBuyAmount` / `_buyAmountFor` inputs (§7.1).
#[derive(Debug, Clone, PartialEq)]
pub struct BuyAmountConfig {
    pub trade_amount: f64,
    pub per_card_bnb: Option<f64>,
    pub cards_enabled: bool,
    /// `pointTypes.cardQuota` map (type → ratio).
    pub point_type_card_quota: Map<String, Value>,
}

impl BuyAmountConfig {
    pub fn from_experiment_config(experiment_config: &Value) -> Self {
        let trade_amount = parse_trade_amount(experiment_config);
        let card = parse_card_config(experiment_config);
        let quota = prop(experiment_config, "pointTypes")
            .and_then(|o| prop(o, "cardQuota"))
            .and_then(|v| v.as_object())
            .cloned()
            .unwrap_or_default();
        Self {
            trade_amount,
            per_card_bnb: card.per_card_bnb,
            cards_enabled: card.cards_enabled,
            point_type_card_quota: quota,
        }
    }
}

/// `_pointTypeCardQuotaFor(signal)` result.
#[derive(Debug, Clone, PartialEq)]
pub struct PointTypeCardQuota {
    pub ty: Option<String>,
    pub ratio: f64,
    pub configured: bool,
}

/// Resolve pointType card quota for a signal (reads `signal.metadata.pointType.type`).
pub fn point_type_card_quota_for(
    quota_map: &Map<String, Value>,
    signal: &Value,
) -> PointTypeCardQuota {
    let ty = prop(signal, "metadata")
        .and_then(|m| prop(m, "pointType"))
        .and_then(|pt| prop(pt, "type"))
        .and_then(|t| t.as_str())
        .map(|s| s.to_string());
    match &ty {
        Some(t) => match quota_map.get(t) {
            Some(v) => PointTypeCardQuota {
                ty: ty.clone(),
                ratio: to_js_number(v),
                configured: true,
            },
            None => PointTypeCardQuota {
                ty: ty.clone(),
                ratio: 1.0,
                configured: false,
            },
        },
        None => PointTypeCardQuota {
            ty: None,
            ratio: 1.0,
            configured: false,
        },
    }
}

/// Multiply two JS numbers through Decimal (`new Decimal(a).mul(b).toNumber()`).
fn decimal_mul_to_number(a: f64, b: f64) -> f64 {
    Decimal::from_f64_with(DECIMAL20, a)
        .times(&Decimal::from_f64_with(DECIMAL20, b))
        .to_number()
}

/// `_buyAmountFor(signal)` (§7.1).
pub fn buy_amount_for(cfg: &BuyAmountConfig, signal: &Value) -> f64 {
    if let Some(Value::Number(v)) = prop(signal, "manualAmountBnb") {
        // JS `Number.isFinite(signal.manualAmountBnb) && > 0` — number only.
        if let Some(n) = v.as_f64() {
            if n.is_finite() && n > 0.0 {
                return n;
            }
        }
    }
    let quota = point_type_card_quota_for(&cfg.point_type_card_quota, signal);
    let ratio = quota.ratio;
    if cfg.cards_enabled {
        let cards = match prop(signal, "cards") {
            Some(v) if !v.is_null() => to_js_number(v),
            _ => 1.0,
        };
        let per_card = match cfg.per_card_bnb {
            Some(v) => v,
            None => 0.0,
        };
        if ratio == 1.0 {
            decimal_mul_to_number(per_card, cards)
        } else {
            decimal_mul_to_number(decimal_mul_to_number(per_card, cards), ratio)
        }
    } else if ratio == 1.0 {
        cfg.trade_amount
    } else {
        decimal_mul_to_number(cfg.trade_amount, ratio)
    }
}

/// `_calculateBuyAmount(signal)` virtual cash gate (returns `None` for 0/failure).
#[derive(Debug, Clone, PartialEq)]
pub enum BuyAmountResult {
    Ok(f64),
    Insufficient { need: f64, have: f64 },
}

pub fn calculate_buy_amount(
    cfg: &BuyAmountConfig,
    signal: &Value,
    current_balance: f64,
) -> BuyAmountResult {
    let trade_amount = buy_amount_for(cfg, signal);
    if current_balance < trade_amount {
        BuyAmountResult::Insufficient {
            need: trade_amount,
            have: current_balance,
        }
    } else {
        BuyAmountResult::Ok(trade_amount)
    }
}

/// `_calculateBuyAmount` succeeded amount (0 on insufficient balance).
pub fn calculate_buy_amount_number(
    cfg: &BuyAmountConfig,
    signal: &Value,
    current_balance: f64,
) -> f64 {
    match calculate_buy_amount(cfg, signal, current_balance) {
        BuyAmountResult::Ok(v) => v,
        BuyAmountResult::Insufficient { .. } => 0.0,
    }
}

// ───────────────────────────── externalMarket config (§6.8) ─────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct ExternalMarketConfig {
    pub enabled: bool,
    pub drawdown_sell_pct: f64,
    pub retry_interval_ms: f64,
}

/// Parse `externalMarket` config; invalid `drawdownSellPct` throws exact message.
pub fn parse_external_market_config(
    ws_merged: &Value,
) -> Result<ExternalMarketConfig, String> {
    let cfg = prop(ws_merged, "externalMarket")
        .and_then(|v| v.as_object())
        .cloned()
        .unwrap_or_default();
    let enabled = !matches!(cfg.get("enabled"), Some(Value::Bool(false)));
    let dd = match cfg.get("drawdownSellPct") {
        None | Some(Value::Null) => 25.0,
        Some(raw) => {
            let n = richer_core::js::js_number_parse(raw);
            if !n.is_finite() || n <= 0.0 || n >= 100.0 {
                return Err(format!(
                    "externalMarket.drawdownSellPct 非法: {}",
                    js_display_string(raw)
                ));
            }
            n
        }
    };
    let retry = match cfg.get("retryIntervalMs") {
        None | Some(Value::Null) => 15000.0,
        Some(Value::Number(v)) => {
            // JS `Number.isFinite(cfg.retryIntervalMs) && >= 1000` — number only.
            match v.as_f64() {
                Some(n) if n.is_finite() && n >= 1000.0 => n,
                _ => 15000.0,
            }
        }
        Some(_) => 15000.0,
    };
    Ok(ExternalMarketConfig {
        enabled,
        drawdown_sell_pct: dd,
        retry_interval_ms: retry,
    })
}

/// Small helper mirroring JS `Math.floor(new Date(createdAt*1000).getTime()/1000)`.
pub fn token_create_time_sec(token: &Value) -> Option<i64> {
    let created = prop(token, "createdAt")?;
    if !js_value_truthy(created) {
        return None;
    }
    let sec = to_js_number(created);
    if !sec.is_finite() {
        return None;
    }
    let ms = (sec * 1000.0).trunc();
    Some((ms / 1000.0).floor() as i64)
}
