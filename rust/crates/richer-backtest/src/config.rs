//! Backtest experiment config parsing / defaults / fail-fast validation
//! (backtest-engine.md §2.3 / §2.5 / §2.6 / §3.1).
//!
//! Pure: consumes experiment config + optional `config/default.json` base
//! (both ordered `JsonValue`), emits a typed [`BacktestConfig`]. DB-dependent
//! checks (source experiment existence, Case collection existence/membership)
//! are represented as channel selection + the CLI/loader repository boundary
//! (`richer-cli::backtest::ExperimentRepository` / `TickQueryClient`).

use crate::js_json::JsonValue;
use crate::pure;
use crate::time_iso;

/// Parsed `experiment.config.stopLoss` section (backtest §2.3).
#[derive(Debug, Clone, PartialEq)]
pub struct ParsedStopLoss {
    pub price_pct: Option<f64>,
    pub time_sec: Option<f64>,
    pub scan_interval_ms: Option<f64>,
}

impl ParsedStopLoss {
    pub fn parse(v: Option<&JsonValue>) -> ParsedStopLoss {
        let obj = match v {
            Some(o @ JsonValue::Object(_)) => Some(o),
            _ => None,
        };
        let get_num = |key: &str| -> Option<f64> {
            obj.and_then(|o| o.get(key))
                .filter(|x| !x.is_nullish())
                .map(|x| x.js_to_number())
        };
        let time_sec = get_num("timeStopMinutes")
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| n * 60.0);
        let price_pct = get_num("priceStopPercent").filter(|n| n.is_finite() && *n < 0.0);
        let scan_interval_ms = get_num("scanIntervalSec")
            .filter(|n| n.is_finite() && *n > 0.0)
            .map(|n| n * 1000.0);
        ParsedStopLoss {
            price_pct,
            time_sec,
            scan_interval_ms,
        }
    }

    pub fn enabled(&self) -> bool {
        self.price_pct.is_some() || self.time_sec.is_some()
    }

    pub fn hit_config(&self) -> pure::StopLossConfig {
        pure::StopLossConfig {
            price_pct: self.price_pct,
            time_sec: self.time_sec,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError(pub String);

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}
impl std::error::Error for ConfigError {}

#[derive(Debug, Clone, PartialEq)]
pub enum TokenChannel {
    SourceExperiment(String),
    CaseCollection(String),
    Window { start_ms: f64, end_ms: f64 },
}

#[derive(Debug, Clone, PartialEq)]
pub struct BacktestConfig {
    pub experiment_id: Option<String>,
    pub platform: String,
    pub platforms: Vec<String>,
    pub ws_section: String,
    pub ws_config: JsonValue,
    /// Raw experiment-owned `fourmemeWs` section (Q-WS-CFG: gate services read
    /// ONLY this, never base merge / flapWs).
    pub ws_cfg_raw: JsonValue,
    pub experiment_config: JsonValue,
    pub source_experiment_id: Option<String>,
    pub case_collection_id: Option<String>,
    pub allow_partial_case_sync: bool,
    pub start_time_ms: Option<f64>,
    pub end_time_ms: Option<f64>,
    pub tick_cache_scope_key: Option<String>,
    pub token_address_filter: Option<Vec<String>>,
    pub ignore_launch_price_bnb: bool,
    pub signal_gate_real: bool,
    pub write_normal_signals: bool,
    pub cache_enabled: bool,
    pub force_refresh_cache: bool,
    pub frozen_tick_cache: bool,
    pub env_frozen: bool,
    pub max_tick_rows: f64,
    /// Raw `backtest.maxTickRows` JS value (preserves [] -> 0 / "abc" -> NaN
    /// truthiness through engine_load_config_from_backtest; N1).
    pub max_tick_rows_raw: JsonValue,
    pub max_tracked_tokens: JsonValue,
    pub fa_prune_max_age_ms: f64,
    pub fa_prune_interval_ms: f64,
    pub fa_pre_filter: bool,
    pub tick_build_skip: bool,
    pub dust_tick_gate: bool,
    pub min_tick_bnb: f64,
    pub block_clock: bool,
    pub block_interval_ms: Option<f64>,
    pub strip_sender_address: bool,
    pub tpa_gate: JsonValue,
    pub factor_sell_filter: Option<JsonValue>,
    pub write_buffer_enabled: bool,
    pub initial_balance: JsonValue,
    pub trade_amount: f64,
    pub per_card_bnb: Option<f64>,
    pub stop_loss: ParsedStopLoss,
    pub signal_debounce_ms: f64,
    pub signal_debounce_max_wait_ms: f64,
    pub buy_signal_cooldown_ms: f64,
    pub buy_signal_max_per_token: f64,
    pub buy_signal_cooldown_ticks: f64,
    pub sell_hard_exits_enabled: bool,
    pub retired_sell_debounce_keys: Vec<String>,
}

impl BacktestConfig {
    /// Validated token-universe channel (window channel validated for finite
    /// bounds and `start < end`).
    pub fn token_channel(&self) -> Option<TokenChannel> {
        if let Some(src) = &self.source_experiment_id {
            return Some(TokenChannel::SourceExperiment(src.clone()));
        }
        if let Some(case) = &self.case_collection_id {
            return Some(TokenChannel::CaseCollection(case.clone()));
        }
        match (self.start_time_ms, self.end_time_ms) {
            (Some(s), Some(e)) if s.is_finite() && e.is_finite() => {
                Some(TokenChannel::Window { start_ms: s, end_ms: e })
            }
            _ => None,
        }
    }

    pub fn set_case_platforms(&mut self, platforms: Vec<String>) {
        self.platforms = platforms;
    }
}

pub fn ws_section_for_platform(platform: &str) -> &'static str {
    match platform {
        "flap" => "flapWs",
        "gang" => "gangWs",
        _ => "fourmemeWs",
    }
}

pub fn object_set(obj: &mut JsonValue, key: &str, value: JsonValue) {
    if let JsonValue::Object(entries) = obj {
        if let Some(slot) = entries.iter_mut().rev().find(|(k, _)| k == key) {
            slot.1 = value;
        } else {
            entries.push((key.to_string(), value));
        }
    }
}

fn object_clone_or_empty(v: Option<&JsonValue>) -> JsonValue {
    match v {
        Some(JsonValue::Object(entries)) => JsonValue::Object(entries.clone()),
        _ => JsonValue::Object(Vec::new()),
    }
}

/// JS `{...base, ...overlay}` shallow merge preserving base key order and
/// overriding with overlay values.
pub fn merge_shallow(base: Option<&JsonValue>, overlay: Option<&JsonValue>) -> JsonValue {
    let mut out = object_clone_or_empty(base);
    if let Some(JsonValue::Object(entries)) = overlay {
        for (k, v) in entries {
            object_set(&mut out, k, v.clone());
        }
    }
    out
}

fn truthy_string(v: Option<&JsonValue>) -> Option<String> {
    match v {
        Some(x) if x.truthy() => Some(x.js_to_string()),
        _ => None,
    }
}

fn strict_true(v: Option<&JsonValue>) -> bool {
    matches!(v, Some(JsonValue::Bool(true)))
}

fn strict_false(v: Option<&JsonValue>) -> bool {
    matches!(v, Some(JsonValue::Bool(false)))
}

fn not_false(v: Option<&JsonValue>) -> bool {
    !strict_false(v)
}

fn non_nullish(v: Option<&JsonValue>) -> Option<&JsonValue> {
    match v {
        Some(x) if !x.is_nullish() => Some(x),
        _ => None,
    }
}

/// `backtest.*` config object (`experiment.config.backtest || {}`).
fn backtest_section(config: &JsonValue) -> &JsonValue {
    match config.get("backtest") {
        Some(v) if v.truthy() => v,
        _ => &EMPTY_OBJECT,
    }
}

static EMPTY_OBJECT: JsonValue = JsonValue::Object(Vec::new());

/// Parse and validate backtest experiment config.
pub fn parse_backtest_config(
    experiment_config: &JsonValue,
    base_config: Option<&JsonValue>,
    env_frozen: bool,
) -> Result<BacktestConfig, ConfigError> {
    let bt = backtest_section(experiment_config);

    // Platform + wsSection + shallow-merged wsConfig.
    let platform = match experiment_config.get("platform") {
        Some(v) if v.truthy() => v.js_to_string(),
        _ => "fourmeme".to_string(),
    };
    let ws_section = ws_section_for_platform(&platform).to_string();
    let base_ws = base_config.and_then(|b| b.get(&ws_section));
    let exp_ws = experiment_config.get(&ws_section);
    let mut ws_config = merge_shallow(base_ws, exp_ws);

    // Channels.
    let source_experiment_id = truthy_string(bt.get("sourceExperimentId"));
    let case_collection_id = truthy_string(bt.get("caseCollectionId"));
    if case_collection_id.is_some() && source_experiment_id.is_some() {
        return Err(ConfigError(
            "backtest.caseCollectionId 与 sourceExperimentId 互斥（Case 集合通道 vs 源实验通道，同时配置=口径歧义）"
                .to_string(),
        ));
    }
    let start_raw = bt.get("startTime");
    let end_raw = bt.get("endTime");
    let start_time_ms = match start_raw {
        Some(v) if v.truthy() => Some(time_iso::js_date_value_ms(Some(v))),
        _ => None,
    };
    let end_time_ms = match end_raw {
        Some(v) if v.truthy() => Some(time_iso::js_date_value_ms(Some(v))),
        _ => None,
    };
    let tick_cache_scope_key: Option<String>;
    if source_experiment_id.is_some() {
        tick_cache_scope_key = None; // source experiment id is used directly as cache dir
    } else if let Some(case) = &case_collection_id {
        tick_cache_scope_key = Some(pure::build_case_cache_scope_key(case));
    } else {
        let start_ok = start_time_ms.map(|v| v.is_finite()).unwrap_or(false);
        let end_ok = end_time_ms.map(|v| v.is_finite()).unwrap_or(false);
        if !start_ok || !end_ok {
            return Err(ConfigError(
                "回测实验缺少 token 集口径：需 sourceExperimentId（旧通道）或 startTime+endTime（新通道，二者必填）"
                    .to_string(),
            ));
        }
        let s = start_time_ms.unwrap_or(f64::NAN);
        let e = end_time_ms.unwrap_or(f64::NAN);
        if s >= e {
            let s_raw = start_raw.map(|v| v.js_to_string()).unwrap_or_default();
            let e_raw = end_raw.map(|v| v.js_to_string()).unwrap_or_default();
            return Err(ConfigError(format!(
                "backtest.startTime 必须早于 endTime: {} >= {}",
                s_raw, e_raw
            )));
        }
        tick_cache_scope_key = Some(pure::build_window_cache_scope_key(s, e).map_err(ConfigError)?);
    }

    // tokenAddresses explicit array => non-empty filter; else null.
    let token_address_filter = match bt.get("tokenAddresses") {
        Some(JsonValue::Array(items)) => {
            let list: Vec<String> = items
                .iter()
                .map(|a| a.js_to_string().to_lowercase())
                .filter(|s| !s.is_empty())
                .collect();
            if list.is_empty() {
                return Err(ConfigError(
                    "backtest.tokenAddresses 显式配置但为空——单票限定地址缺失，拒绝启动（防全量误跑）"
                        .to_string(),
                ));
            }
            Some(list)
        }
        _ => None,
    };

    // Cache flags + frozen mutual exclusion (constructor order).
    let cache_enabled = !strict_false(bt.get("cacheEnabled"));
    let force_refresh_cache = strict_true(bt.get("forceRefreshCache"));
    let config_frozen = strict_true(bt.get("frozenTickCache"));
    let frozen_tick_cache = config_frozen || env_frozen;
    if frozen_tick_cache && !cache_enabled {
        return Err(ConfigError(
            "backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）"
                .to_string(),
        ));
    }
    if frozen_tick_cache && force_refresh_cache {
        return Err(ConfigError(
            "backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）"
                .to_string(),
        ));
    }

    let max_tick_rows_raw = match bt.get("maxTickRows") {
        Some(v) if v.truthy() => v.clone(),
        _ => JsonValue::Number(1_000_000.0),
    };
    let max_tick_rows = crate::tick_source::resolve_max_tick_rows(bt.get("maxTickRows"));
    let max_tracked_tokens = match non_nullish(bt.get("maxTrackedTokens")) {
        Some(v) => v.clone(),
        None => JsonValue::Number(100_000.0),
    };
    object_set(&mut ws_config, "maxTrackedTokens", max_tracked_tokens.clone());

    let fa_prune_max_age_ms = match non_nullish(bt.get("faPruneMaxAgeSec")) {
        Some(v) => v.js_to_number() * 1000.0,
        None => 30.0 * 60.0 * 1000.0,
    };
    let fa_prune_interval_ms = match non_nullish(bt.get("faPruneIntervalSec")) {
        Some(v) => v.js_to_number() * 1000.0,
        None => 5.0 * 60.0 * 1000.0,
    };
    let min_tick_bnb = match ws_config.get("minTickBnb") {
        Some(v) => {
            let n = v.js_to_number();
            if n.is_finite() && n >= 0.0 {
                n
            } else {
                0.001
            }
        }
        None => 0.001,
    };
    let block_clock = not_false(bt.get("blockClock"));
    // JS constructs BlockClock only when blockClock !== false (BacktestEngine.js L1223);
    // rejected values keep the original JS String(value) in the error message (core spec Q5).
    let block_interval_ms = if block_clock {
        match bt.get("blockIntervalMs") {
            None => None,
            Some(v) => {
                let n = v.js_to_number();
                if !(n > 0.0) || n >= 1000.0 {
                    return Err(ConfigError(format!(
                        "BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 {}",
                        v.js_to_string()
                    )));
                }
                Some(n)
            }
        }
    } else {
        None
    };

    // initialBalance truthy override (0/""/null keep 100).
    let initial_balance = match bt.get("initialBalance") {
        Some(v) if v.truthy() => v.clone(),
        _ => JsonValue::Number(100.0),
    };
    // tradeAmount || 0.1.
    let trade_amount = match experiment_config.get("tradeAmount") {
        Some(v) if v.truthy() => v.js_to_number(),
        _ => 0.1,
    };
    let per_card_bnb = match experiment_config
        .get("positionManagement")
        .and_then(|pm| pm.get("perCardBNB"))
    {
        Some(v) if !v.is_nullish() => {
            let n = v.js_to_number();
            if n.is_finite() && n > 0.0 {
                Some(n)
            } else {
                None
            }
        }
        _ => None,
    };
    let stop_loss = ParsedStopLoss::parse(experiment_config.get("stopLoss"));
    let tpa_gate = match experiment_config.get("tpaGate") {
        Some(v) if v.truthy() => v.clone(),
        _ => JsonValue::Object(Vec::new()),
    };
    let factor_sell_filter = ws_config.get("factorSellFilter").cloned().filter(|v| !v.is_nullish());

    // Throttle / debounce (engine fallbacks when keys absent).
    let signal_debounce_ms = match non_nullish(ws_config.get("signalDebounceMs")) {
        Some(v) => v.js_to_number(),
        None => 1500.0,
    };
    let signal_debounce_max_wait_ms = match non_nullish(ws_config.get("signalDebounceMaxWaitMs")) {
        Some(v) => v.js_to_number(),
        None => 5000.0,
    };
    let buy_signal_cooldown_ms = match non_nullish(ws_config.get("buySignalCooldownMs")) {
        Some(v) => v.js_to_number(),
        None => 3000.0,
    };
    let buy_signal_max_per_token = match non_nullish(ws_config.get("buySignalMaxPerToken")) {
        Some(v) => v.js_to_number(),
        None => 5.0,
    };
    let buy_signal_cooldown_ticks = match non_nullish(ws_config.get("buySignalCooldownTicks")) {
        Some(v) => v.js_to_number(),
        None => 0.0,
    };
    let sell_hard_exits_enabled = not_false(ws_config.get("sellHardExitsEnabled"));

    // Retired sell debounce keys present on experiment-owned ws section only.
    let mut retired_sell_debounce_keys = Vec::new();
    if let Some(JsonValue::Object(entries)) = exp_ws {
        for key in ["sellDebounceMs", "sellDebounceMinTicks", "sellDebounceMaxWaitMs"] {
            if entries.iter().any(|(k, _)| k == key) {
                retired_sell_debounce_keys.push(key.to_string());
            }
        }
    }

    // Platforms: resolvePlatforms(platform); case member union applied later.
    let platforms: Vec<String> = richer_core::platforms::resolve_platforms(Some(platform.as_str()))
        .into_iter()
        .map(|s| s.to_string())
        .collect();

    let ws_cfg_raw = match experiment_config.get("fourmemeWs") {
        Some(v) if v.truthy() => v.clone(),
        _ => JsonValue::Object(Vec::new()),
    };
    Ok(BacktestConfig {
        experiment_id: None,
        platform,
        platforms,
        ws_section,
        ws_config,
        ws_cfg_raw,
        experiment_config: experiment_config.clone(),
        source_experiment_id,
        case_collection_id,
        allow_partial_case_sync: strict_true(bt.get("allowPartialCaseSync")),
        start_time_ms,
        end_time_ms,
        tick_cache_scope_key,
        token_address_filter,
        ignore_launch_price_bnb: strict_true(bt.get("ignoreLaunchPriceBnb")),
        signal_gate_real: strict_true(bt.get("signalGateReal")),
        write_normal_signals: strict_true(bt.get("writeNormalSignals")),
        cache_enabled,
        force_refresh_cache,
        frozen_tick_cache,
        env_frozen,
        max_tick_rows,
        max_tick_rows_raw,
        max_tracked_tokens,
        fa_prune_max_age_ms,
        fa_prune_interval_ms,
        fa_pre_filter: not_false(bt.get("faPreFilter")),
        tick_build_skip: not_false(bt.get("tickBuildSkip")),
        dust_tick_gate: not_false(bt.get("dustTickGate")),
        min_tick_bnb,
        block_clock,
        block_interval_ms,
        strip_sender_address: strict_true(bt.get("stripSenderAddress")),
        tpa_gate,
        factor_sell_filter,
        write_buffer_enabled: not_false(bt.get("writeBufferEnabled")),
        initial_balance,
        trade_amount,
        per_card_bnb,
        stop_loss,
        signal_debounce_ms,
        signal_debounce_max_wait_ms,
        buy_signal_cooldown_ms,
        buy_signal_max_per_token,
        buy_signal_cooldown_ticks,
        sell_hard_exits_enabled,
        retired_sell_debounce_keys,
    })
}
