//! Configuration normalization / defaults (spec §1.1–1.2, §13.1 `config.rs`).
//!
//! Mirrors JS config reading semantics verbatim:
//! - `||` fallback: falsy values (0, NaN, "", null, undefined) take the fallback.
//! - `??` fallback: only null / undefined take the fallback.
//! - two-layer `tickBuffer.flushIntervalMs`: `config/default.json` supplies 500;
//!   when the object / key is missing the JS code fallback is `|| 2000`.

use std::collections::BTreeMap;

use serde_json::Value;

use crate::token_create_backfill::{normalize_token_create_backfill_config, BackfillConfig};

pub const DEFAULT_RPC_URLS: [&str; 5] = [
    "https://bsc-dataseed1.binance.org/",
    "https://bsc-dataseed2.binance.org/",
    "https://bsc-dataseed3.binance.org/",
    "https://bsc-dataseed1.defibit.io/",
    "https://bsc-dataseed2.defibit.io/",
];

pub const BSC_DATASEED_RPC_URL: &str = "https://bsc-dataseed1.binance.org/";

pub const ZERO_ADDRESS: &str = "0x0000000000000000000000000000000000000000";
pub const PANCAKE_V2_ROUTER: &str = "0x10ED43C718714eb63d5aA57B78B54704E256024E";
pub const WBNB_BSC: &str = "0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c";
pub const USDT_BSC: &str = "0x55d398326f99059fF775485246999027B3197955";
pub const PCS_V2_FACTORY: &str = "0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73";
pub const PCS_V3_FACTORY: &str = "0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865";
pub const V3_FEE_TIERS: [u32; 4] = [100, 500, 2500, 10000];
pub const TOKEN_MANAGER_HELPER3: &str = "0xF251F83e40a78868FcfA3FA4599Dad6494E46034";

pub const FM_DEFAULT_TOKEN_MANAGER_V2: &str = "0x5c952063c7fc8610FFDB798152D69F0B9550762b";
pub const FM_DEFAULT_TOKEN_MANAGER_V1: &str = "0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC";
pub const FL_DEFAULT_PORTAL: &str = "0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0";

pub const PENDING_LOG_MAX_WAIT_MS: f64 = 300.0;
pub const BLOCK_TIME_CACHE_SIZE: usize = 600;
pub const RING_HEAD_LIMIT: usize = 300;
pub const RING_TAIL_LIMIT: usize = 3000;
pub const RING_SWEEP_INTERVAL_MS: f64 = 300_000.0;
pub const RING_IDLE_MAX_MS: f64 = 3_600_000.0;
pub const QUOTE_BACKFILL_BLOCKS_PER_MIN: f64 = 80.0;
pub const FLAP_TOTAL_SUPPLY: f64 = 1e9;
pub const HEARTBEAT_INTERVAL_MS: f64 = 30_000.0;
pub const QUOTE_SET_BACKFILL_CHUNK: u64 = 2000;
pub const FM_START_ERROR: &str =
    "[FourMemeAnkrWsCollector] 缺少 ankr WSS 端点（config/.env ANKR_WS_URL 或 ANKR_API_KEY）";
pub const FL_START_ERROR: &str =
    "[FlapAnkrWsCollector] 缺少 ankr WSS 端点（config/.env ANKR_WS_URL 或 ANKR_API_KEY）";
pub const FM_LOG_TAG: &str = "FourMemeAnkrWsCollector";
pub const FL_LOG_TAG: &str = "FlapAnkrWsCollector";
pub const FM_BACKFILL_MODULE: &str = "FourMemeAnkrWsCollector";
pub const FL_BACKFILL_MODULE: &str = "FlapAnkrWsCollector";
pub const WR_LOG_TAG: &str = "WssEventWriter";
pub const SR_LOG_TAG: &str = "SenderResolver";

/// Environment variables injected by the host (never read from globals here).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct EnvConfig {
    pub vars: BTreeMap<String, String>,
}

impl EnvConfig {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn from_pairs(pairs: &[(&str, &str)]) -> Self {
        let mut vars = BTreeMap::new();
        for (k, v) in pairs {
            vars.insert((*k).to_string(), (*v).to_string());
        }
        Self { vars }
    }

    pub fn get(&self, key: &str) -> Option<&str> {
        self.vars.get(key).map(|s| s.as_str())
    }

    /// `process.env.KEY || fallback` (empty string is falsy in JS).
    pub fn get_truthy(&self, key: &str) -> Option<&str> {
        self.get(key).filter(|s| !s.is_empty())
    }
}

// ── JS fallback helpers ────────────────────────────────────────────────

fn truthy_number(v: Option<&Value>) -> Option<f64> {
    match v {
        Some(Value::Number(n)) => {
            let x = n.as_f64().unwrap_or(f64::NAN);
            if x != 0.0 && !x.is_nan() {
                Some(x)
            } else {
                None
            }
        }
        Some(Value::Bool(true)) => Some(1.0),
        Some(Value::String(s)) => {
            let x = richer_core::jsnum::string_to_number(s);
            if x != 0.0 && !x.is_nan() {
                Some(x)
            } else {
                None
            }
        }
        Some(Value::Object(m)) => {
            if let Some(Value::String(s)) = m.get("$jsNumber") {
                match s.as_str() {
                    "Infinity" => Some(f64::INFINITY),
                    "NaN" | "-0" => None,
                    _ => None,
                }
            } else if let Some(Value::String(s)) = m.get("$jsBigInt") {
                let x = richer_core::jsnum::string_to_number(s);
                if x != 0.0 && !x.is_nan() { Some(x) } else { None }
            } else if m.get("$jsUndefined").is_some() {
                None
            } else {
                Some(f64::NAN)
            }
        }
        _ => None,
    }
}

/// `value || fallback` for numeric config keys.
pub fn js_or_num(v: Option<&Value>, fallback: f64) -> f64 {
    truthy_number(v).unwrap_or(fallback)
}

/// `value ?? fallback` for numeric config keys.
pub fn js_nullish_coalesce_num(v: Option<&Value>, fallback: f64) -> f64 {
    match v {
        None | Some(Value::Null) => fallback,
        Some(Value::Number(n)) => n.as_f64().unwrap_or(f64::NAN),
        Some(Value::Bool(b)) => {
            if *b {
                1.0
            } else {
                0.0
            }
        }
        Some(Value::String(s)) => richer_core::jsnum::string_to_number(s),
        Some(Value::Object(m)) => {
            if let Some(Value::String(s)) = m.get("$jsNumber") {
                match s.as_str() {
                    "NaN" => f64::NAN,
                    "Infinity" => f64::INFINITY,
                    "-Infinity" => f64::NEG_INFINITY,
                    "-0" => -0.0,
                    _ => f64::NAN,
                }
            } else if let Some(Value::String(s)) = m.get("$jsBigInt") {
                richer_core::jsnum::string_to_number(s)
            } else if m.get("$jsUndefined").is_some() {
                fallback
            } else {
                f64::NAN
            }
        }
        _ => f64::NAN,
    }
}

fn obj<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    v.get(key)
}

fn str_prop(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(|x| x.as_str()).map(|s| s.to_string())
}

fn num_prop(v: &Value, key: &str) -> Option<f64> {
    v.get(key).and_then(|x| x.as_f64())
}

pub fn lower_addr(a: &str) -> String {
    if a.is_empty() {
        String::new()
    } else {
        a.to_lowercase()
    }
}

/// `lowerAddr(a)` JS helper: `(a || '').toLowerCase()`.
pub fn lower_addr_opt(a: Option<&str>) -> String {
    a.unwrap_or("").to_lowercase()
}

/// Resolve WSS endpoint (spec §1.2).
pub fn resolve_ws_url(endpoint_from: Option<&str>, endpoint: Option<&str>, env: &EnvConfig) -> Option<String> {
    if endpoint_from == Some("env") {
        if let Some(u) = env.get_truthy("ANKR_WS_URL") {
            return Some(u.to_string());
        }
        if let Some(k) = env.get_truthy("ANKR_API_KEY") {
            return Some(format!("wss://rpc.ankr.com/bsc/ws/{}", k));
        }
        None
    } else {
        endpoint.filter(|s| !s.is_empty()).map(|s| s.to_string())
    }
}

/// Shared ANKR HTTP derivation (`resolveAnkrHttpUrlFromEnv` / `resolveAnkrHttpFromEnv`).
/// `ANKR_WS_URL` last `/` segment length >= 20 wins, else `ANKR_API_KEY` length >= 20.
pub fn resolve_ankr_http_from_env(env: &EnvConfig) -> Option<String> {
    let ws_url = env.get_truthy("ANKR_WS_URL").unwrap_or("");
    let ws_key = ws_url.rsplit('/').next().unwrap_or("");
    let key = if ws_key.chars().count() >= 20 {
        ws_key.to_string()
    } else {
        match env.get_truthy("ANKR_API_KEY") {
            Some(k) if k.chars().count() >= 20 => k.to_string(),
            _ => String::new(),
        }
    };
    if key.is_empty() {
        None
    } else {
        Some(format!("https://rpc.ankr.com/bsc/{}", key))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Fourmeme,
    Flap,
}

impl Platform {
    pub fn as_str(&self) -> &'static str {
        match self {
            Platform::Fourmeme => "fourmeme",
            Platform::Flap => "flap",
        }
    }

    pub fn section_key(&self) -> &'static str {
        match self {
            Platform::Fourmeme => "fourmemeWs",
            Platform::Flap => "flapWs",
        }
    }

    pub fn log_tag(&self) -> &'static str {
        match self {
            Platform::Fourmeme => FM_LOG_TAG,
            Platform::Flap => FL_LOG_TAG,
        }
    }

    pub fn start_error(&self) -> &'static str {
        match self {
            Platform::Fourmeme => FM_START_ERROR,
            Platform::Flap => FL_START_ERROR,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ReconnectConfig {
    pub min_delay_ms: f64,
    pub max_delay_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct TickBufferConfig {
    /// Raw configured value (before `|| 2000` code fallback). Used to preserve the
    /// two-layer default contract (default.json 500 vs missing -> 2000).
    pub raw_flush_interval_ms: Option<f64>,
    pub flush_interval_ms: f64,
    pub flush_threshold: f64,
    pub batch_size: f64,
    pub alert_threshold_rows: f64,
    pub alert_re_alert_ms: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct QuoteRateConfig {
    pub ttl_ms: f64,
    pub stale_max_ms: f64,
    pub neg_ttl_ms: f64,
    pub v2_min_wbnb_reserve: f64,
    /// fourmeme only (`?? 1000` / `?? 3`); harmless defaults on flap.
    pub retry_delay_ms: f64,
    pub retry_max_attempts: f64,
    /// flap only: `?? null`.
    pub backfill_rpc_url: Option<String>,
    /// flap only: `?? 43200`.
    pub full_backfill_minutes: f64,
    /// flap only: `?? 50000`.
    pub pending_backfill_max: f64,
}

impl QuoteRateConfig {
    pub fn defaults_for(platform: Platform) -> Self {
        match platform {
            Platform::Fourmeme => Self {
                ttl_ms: 30000.0,
                stale_max_ms: 300000.0,
                neg_ttl_ms: 60000.0,
                v2_min_wbnb_reserve: 0.01,
                retry_delay_ms: 1000.0,
                retry_max_attempts: 3.0,
                backfill_rpc_url: None,
                full_backfill_minutes: 43200.0,
                pending_backfill_max: 50000.0,
            },
            Platform::Flap => Self {
                ttl_ms: 30000.0,
                stale_max_ms: 300000.0,
                neg_ttl_ms: 60000.0,
                v2_min_wbnb_reserve: 0.01,
                retry_delay_ms: 1000.0,
                retry_max_attempts: 3.0,
                backfill_rpc_url: None,
                full_backfill_minutes: 43200.0,
                pending_backfill_max: 50000.0,
            },
        }
    }
}

/// Normalized collector configuration for a single platform's ws section.
#[derive(Debug, Clone, PartialEq)]
pub struct CollectorConfig {
    pub platform: Platform,
    pub dry_run: bool,
    pub endpoint_from: Option<String>,
    pub endpoint: Option<String>,
    pub token_manager_v2: String,
    pub token_manager_v1: String,
    pub subscribe_v1: bool,
    pub portal: String,
    pub ws_url: Option<String>,
    pub ping_interval_ms: f64,
    pub reconnect: ReconnectConfig,
    pub tick_buffer: TickBufferConfig,
    pub min_tick_bnb: f64,
    pub bnb_usd_refresh_ms: f64,
    pub quote_rate: QuoteRateConfig,
    pub token_create_backfill: BackfillConfig,
    pub env: EnvConfig,
}

impl CollectorConfig {
    /// `config/default.json`-equivalent sections (fourmemeWs / flapWs).
    pub fn default_json_section(platform: Platform) -> Value {
        match platform {
            Platform::Fourmeme => serde_json::json!({
                "endpointFrom": "env",
                "contracts": {
                    "tokenManagerV2": FM_DEFAULT_TOKEN_MANAGER_V2,
                    "tokenManagerV1": FM_DEFAULT_TOKEN_MANAGER_V1
                },
                "subscribeV1": false,
                "pingIntervalMs": 10000,
                "reconnect": { "minDelayMs": 2000, "maxDelayMs": 60000 },
                "tickBuffer": {
                    "flushIntervalMs": 500,
                    "flushThreshold": 100,
                    "batchSize": 500,
                    "alertThresholdRows": 100000,
                    "alertReAlertMs": 600000
                },
                "bnbUsd": { "refreshMs": 60000 },
                "minTickBnb": 0.001,
                "quoteRate": {
                    "ttlMs": 30000,
                    "staleMaxMs": 300000,
                    "negTtlMs": 60000,
                    "v2MinWbnbReserve": 0.01,
                    "retryDelayMs": 1000,
                    "retryMaxAttempts": 3
                }
            }),
            Platform::Flap => serde_json::json!({
                "endpointFrom": "env",
                "contracts": { "portal": FL_DEFAULT_PORTAL },
                "pingIntervalMs": 10000,
                "reconnect": { "minDelayMs": 2000, "maxDelayMs": 60000 },
                "tickBuffer": {
                    "flushIntervalMs": 500,
                    "flushThreshold": 100,
                    "batchSize": 500,
                    "alertThresholdRows": 100000,
                    "alertReAlertMs": 600000
                },
                "bnbUsd": { "refreshMs": 60000 },
                "minTickBnb": 0.001,
                "quoteRate": {
                    "ttlMs": 30000,
                    "staleMaxMs": 300000,
                    "negTtlMs": 60000,
                    "backfillRpcUrl": "ankrFromEnv",
                    "fullBackfillMinutes": 43200
                }
            }),
        }
    }

    /// Build normalized config from a JS-shaped config object `{ [section]: {...} }`.
    /// Missing section behaves like `{}` (code fallbacks).
    pub fn from_full_config(
        platform: Platform,
        full_config: &Value,
        env: &EnvConfig,
    ) -> Result<Self, String> {
        let section = full_config
            .get(platform.section_key())
            .cloned()
            .unwrap_or_else(|| serde_json::json!({}));
        Self::from_section(platform, &section, env)
    }

    pub fn from_section(
        platform: Platform,
        section: &Value,
        env: &EnvConfig,
    ) -> Result<Self, String> {
        let empty = serde_json::json!({});
        let sec = if section.is_object() { section } else { &empty };

        let dry_run = sec.get("dryRun").map(|v| v == &Value::Bool(true)).unwrap_or(false);

        let endpoint_from = str_prop(sec, "endpointFrom");
        let endpoint = str_prop(sec, "endpoint");
        let ws_url = resolve_ws_url(endpoint_from.as_deref(), endpoint.as_deref(), env);

        let contracts = sec.get("contracts").unwrap_or(&empty);
        let token_manager_v2 = lower_addr_opt(str_prop(contracts, "tokenManagerV2").as_deref());
        let token_manager_v1 = lower_addr_opt(str_prop(contracts, "tokenManagerV1").as_deref());
        let portal = lower_addr_opt(str_prop(contracts, "portal").as_deref());
        let subscribe_v1 = sec
            .get("subscribeV1")
            .map(|v| v == &Value::Bool(true))
            .unwrap_or(false);

        let ping_interval_ms = js_or_num(sec.get("pingIntervalMs"), 10000.0);
        let reconnect_v = sec.get("reconnect").unwrap_or(&empty);
        let reconnect = ReconnectConfig {
            min_delay_ms: js_or_num(reconnect_v.get("minDelayMs"), 2000.0),
            max_delay_ms: js_or_num(reconnect_v.get("maxDelayMs"), 60000.0),
        };

        let tb = sec.get("tickBuffer").unwrap_or(&empty);
        let raw_flush_interval_ms = tb.get("flushIntervalMs").and_then(|v| v.as_f64());
        let tick_buffer = TickBufferConfig {
            raw_flush_interval_ms,
            flush_interval_ms: js_or_num(tb.get("flushIntervalMs"), 2000.0),
            flush_threshold: js_or_num(tb.get("flushThreshold"), 100.0),
            batch_size: js_or_num(tb.get("batchSize"), 500.0),
            alert_threshold_rows: js_nullish_coalesce_num(tb.get("alertThresholdRows"), 100000.0),
            alert_re_alert_ms: js_nullish_coalesce_num(tb.get("alertReAlertMs"), 600000.0),
        };

        let min_tick_bnb = js_nullish_coalesce_num(sec.get("minTickBnb"), 0.001);
        let bnb_usd_refresh_ms = js_or_num(
            sec.get("bnbUsd").and_then(|v| v.get("refreshMs")),
            60000.0,
        );

        let qr = sec.get("quoteRate").unwrap_or(&empty);
        let qdef = QuoteRateConfig::defaults_for(platform);
        let quote_rate = QuoteRateConfig {
            ttl_ms: js_nullish_coalesce_num(qr.get("ttlMs"), qdef.ttl_ms),
            stale_max_ms: js_nullish_coalesce_num(qr.get("staleMaxMs"), qdef.stale_max_ms),
            neg_ttl_ms: js_nullish_coalesce_num(qr.get("negTtlMs"), qdef.neg_ttl_ms),
            v2_min_wbnb_reserve: js_nullish_coalesce_num(
                qr.get("v2MinWbnbReserve"),
                qdef.v2_min_wbnb_reserve,
            ),
            retry_delay_ms: js_nullish_coalesce_num(qr.get("retryDelayMs"), qdef.retry_delay_ms),
            retry_max_attempts: js_nullish_coalesce_num(
                qr.get("retryMaxAttempts"),
                qdef.retry_max_attempts,
            ),
            backfill_rpc_url: match qr.get("backfillRpcUrl") {
                Some(Value::String(s)) => Some(s.clone()),
                _ => None,
            },
            full_backfill_minutes: js_nullish_coalesce_num(
                qr.get("fullBackfillMinutes"),
                qdef.full_backfill_minutes,
            ),
            pending_backfill_max: js_nullish_coalesce_num(
                qr.get("pendingBackfillMax"),
                qdef.pending_backfill_max,
            ),
        };

        let token_create_backfill =
            normalize_token_create_backfill_config(sec.get("tokenCreateBackfill"))?;

        Ok(Self {
            platform,
            dry_run,
            endpoint_from,
            endpoint,
            token_manager_v2,
            token_manager_v1,
            subscribe_v1,
            portal,
            ws_url,
            ping_interval_ms,
            reconnect,
            tick_buffer,
            min_tick_bnb,
            bnb_usd_refresh_ms,
            quote_rate,
            token_create_backfill,
            env: env.clone(),
        })
    }

    /// `subscribeV1 && tokenManagerV1` gate.
    pub fn include_v1(&self) -> bool {
        self.subscribe_v1 && !self.token_manager_v1.is_empty()
    }

    /// FM log subscription addresses.
    pub fn fm_log_addresses(&self) -> Vec<String> {
        let mut addrs = vec![self.token_manager_v2.clone()];
        if self.include_v1() {
            addrs.push(self.token_manager_v1.clone());
        }
        addrs
    }

    /// FM backfill addresses.
    pub fn fm_backfill_addresses(&self) -> Vec<String> {
        self.fm_log_addresses()
    }

    pub fn log_addresses(&self) -> Vec<String> {
        match self.platform {
            Platform::Fourmeme => self.fm_log_addresses(),
            Platform::Flap => vec![self.portal.clone()],
        }
    }
}

// ── SenderResolver config (spec §1.1 senderResolve table) ──────────────

#[derive(Debug, Clone, PartialEq)]
pub struct SenderResolveConfig {
    pub enabled: bool,
    pub rpc_mode: String,
    pub rpc_urls: Option<Vec<String>>,
    pub concurrency: f64,
    pub backlog_limit: f64,
    pub retry_limit: f64,
    pub retry_delay_ms: f64,
    pub kind_cache_limit: f64,
    pub tx_from_cache_limit: f64,
    pub log_every: f64,
    pub call_timeout_ms: f64,
    pub block_cache_limit: f64,
    pub router_event_map_limit: f64,
    pub router_event_map: bool,
    pub seq_cache_limit: f64,
    pub shape_breaker_threshold: f64,
    pub shape_breaker_pause_ms: f64,
    pub wss_inflight_limit: f64,
    pub wss_request_timeout_ms: f64,
    pub wss_error_breaker_threshold: f64,
    pub wss_cooldown_ms: f64,
}

impl SenderResolveConfig {
    pub fn default_config() -> Self {
        Self {
            enabled: false,
            rpc_mode: "urls".to_string(),
            rpc_urls: None,
            concurrency: 4.0,
            backlog_limit: 20000.0,
            retry_limit: 2.0,
            retry_delay_ms: 3000.0,
            kind_cache_limit: 200000.0,
            tx_from_cache_limit: 50000.0,
            log_every: 10000.0,
            call_timeout_ms: 0.0,
            block_cache_limit: 16.0,
            router_event_map_limit: 50000.0,
            router_event_map: true,
            seq_cache_limit: 100000.0,
            shape_breaker_threshold: 10.0,
            shape_breaker_pause_ms: 600000.0,
            wss_inflight_limit: 32.0,
            wss_request_timeout_ms: 8000.0,
            wss_error_breaker_threshold: 5.0,
            wss_cooldown_ms: 600000.0,
        }
    }

    /// Engine reads `senderResolve.enabled === true` without code fallback (default.json true).
    pub fn from_json(v: Option<&Value>) -> Self {
        let empty = serde_json::json!({});
        let sec = match v {
            Some(x) if x.is_object() => x,
            _ => &empty,
        };
        let mut cfg = Self::default_config();
        cfg.enabled = sec.get("enabled") == Some(&Value::Bool(true));
        if let Some(m) = sec.get("rpcMode").and_then(|x| x.as_str()) {
            if !m.is_empty() {
                cfg.rpc_mode = m.to_string();
            }
        }
        cfg.rpc_urls = sec.get("rpcUrls").and_then(|x| x.as_array()).map(|arr| {
            arr.iter()
                .filter_map(|e| e.as_str().map(|s| s.to_string()))
                .collect()
        });
        cfg.concurrency = js_nullish_coalesce_num(sec.get("concurrency"), cfg.concurrency);
        cfg.backlog_limit = js_nullish_coalesce_num(sec.get("backlogLimit"), cfg.backlog_limit);
        cfg.retry_limit = js_nullish_coalesce_num(sec.get("retryLimit"), cfg.retry_limit);
        cfg.retry_delay_ms = js_nullish_coalesce_num(sec.get("retryDelayMs"), cfg.retry_delay_ms);
        cfg.kind_cache_limit =
            js_nullish_coalesce_num(sec.get("kindCacheLimit"), cfg.kind_cache_limit);
        cfg.tx_from_cache_limit =
            js_nullish_coalesce_num(sec.get("txFromCacheLimit"), cfg.tx_from_cache_limit);
        cfg.log_every = js_nullish_coalesce_num(sec.get("logEvery"), cfg.log_every);
        cfg.call_timeout_ms =
            js_nullish_coalesce_num(sec.get("callTimeoutMs"), cfg.call_timeout_ms);
        cfg.block_cache_limit =
            js_nullish_coalesce_num(sec.get("blockCacheLimit"), cfg.block_cache_limit);
        cfg.router_event_map_limit = js_nullish_coalesce_num(
            sec.get("routerEventMapLimit"),
            cfg.router_event_map_limit,
        );
        cfg.router_event_map = sec.get("routerEventMap") != Some(&Value::Bool(false));
        cfg.seq_cache_limit = js_nullish_coalesce_num(sec.get("seqCacheLimit"), cfg.seq_cache_limit);
        cfg.shape_breaker_threshold = js_nullish_coalesce_num(
            sec.get("shapeBreakerThreshold"),
            cfg.shape_breaker_threshold,
        );
        cfg.shape_breaker_pause_ms = js_nullish_coalesce_num(
            sec.get("shapeBreakerPauseMs"),
            cfg.shape_breaker_pause_ms,
        );
        cfg.wss_inflight_limit =
            js_nullish_coalesce_num(sec.get("wssInflightLimit"), cfg.wss_inflight_limit);
        cfg.wss_request_timeout_ms = js_nullish_coalesce_num(
            sec.get("wssRequestTimeoutMs"),
            cfg.wss_request_timeout_ms,
        );
        cfg.wss_error_breaker_threshold = js_nullish_coalesce_num(
            sec.get("wssErrorBreakerThreshold"),
            cfg.wss_error_breaker_threshold,
        );
        cfg.wss_cooldown_ms =
            js_nullish_coalesce_num(sec.get("wssCooldownMs"), cfg.wss_cooldown_ms);
        cfg
    }

    /// Resolve RPC URL pool (spec §7.4 / §1.2). `ankrFromEnv` derivation failure throws.
    pub fn resolve_rpc_urls(&self, env: &EnvConfig) -> Result<Vec<String>, String> {
        if self.rpc_mode == "ankrFromEnv" {
            match resolve_ankr_http_from_env(env) {
                Some(u) => Ok(vec![u]),
                None => Err(
                    "senderResolve.rpcMode=ankrFromEnv 但 ANKR_WS_URL/ANKR_API_KEY 均无法推导出合格 key"
                        .to_string(),
                ),
            }
        } else {
            match &self.rpc_urls {
                Some(urls) if !urls.is_empty() => Ok(urls.clone()),
                _ => Ok(DEFAULT_RPC_URLS.iter().map(|s| s.to_string()).collect()),
            }
        }
    }
}

/// WSS-down guard config keys read by engine (M5 contract; kept here for config tests).
pub fn wss_guard_defaults(section: &Value) -> (f64, f64) {
    let down = js_nullish_coalesce_num(section.get("wssDownGuardMs"), 900000.0);
    let heal = js_nullish_coalesce_num(section.get("downGuardSelfHealMs"), 300000.0);
    (down, heal)
}

pub fn request_field<'a>(v: &'a Value, key: &str) -> Option<&'a Value> {
    obj(v, key)
}

pub fn field_num(v: &Value, key: &str) -> Option<f64> {
    num_prop(v, key)
}
