//! Pure engine-wiring contracts for external-market (M4 spec §2.7).
//!
//! Full `FourMemeWssTradingEngine` orchestration lives in `richer-engine` M5;
//! this module carries the deterministic pieces shared with M4 parity tests and
//! future M5 call sites: DIV-M4-001 init decisions, DIV-M4-002 graduated-info
//! resolution (DB payload completion + FA graduated write-once), 7 suppression
//! predicates, trailing-exit strategy/metadata construction, and PCS quote
//! source selection (B4).

use richer_core::jsnum;
use serde_json::{json, Map, Value};

use super::chain_configs::{NATIVE_TOKEN_ADDRESS, ZERO_ADDRESS};

pub const TAKEOVER_REASON: &str = "外盘回撤策略接管中（原自动卖腿抑制）";
pub const EXTERNAL_STRATEGY_ID: &str = "externalTrailingExit";

/// `normNonNative(q)`: lowercase; empty / zero address / native sentinel -> null.
pub fn normalize_non_native_quote(q: Option<&str>) -> Option<String> {
    match q {
        None => None,
        Some(s) if s.is_empty() => None,
        Some(s) => {
            let l = s.to_lowercase();
            if l == ZERO_ADDRESS || l == NATIVE_TOKEN_ADDRESS {
                None
            } else {
                Some(l)
            }
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct FaState {
    pub graduated: bool,
    pub quote_token: Option<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct WssEventRow {
    pub token_address: Option<String>,
    pub kind: String,
    pub payload: Map<String, Value>,
}

impl WssEventRow {
    pub fn from_json(v: &Value) -> Self {
        let token_address = v
            .get("token_address")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string());
        let kind = v
            .get("kind")
            .and_then(|x| x.as_str())
            .unwrap_or("")
            .to_string();
        let payload = v
            .get("payload")
            .and_then(|x| x.as_object())
            .cloned()
            .unwrap_or_default();
        Self {
            token_address,
            kind,
            payload,
        }
    }
}

fn payload_str(payload: &Map<String, Value>, key: &str) -> Option<String> {
    match payload.get(key) {
        Some(Value::String(s)) if !s.is_empty() => Some(s.clone()),
        Some(Value::Null) | None => None,
        Some(v) => {
            let s = match v {
                Value::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
                Value::Number(n) => n.to_string(),
                _ => return None,
            };
            if s.is_empty() { None } else { Some(s) }
        }
    }
}

fn payload_dex_pool(payload: &Map<String, Value>) -> Option<String> {
    match payload.get("dexPool") {
        Some(Value::String(s)) if !s.is_empty() => Some(s.to_lowercase()),
        _ => None,
    }
}

fn rows_for_token(rows: &[WssEventRow], token: &str) -> Vec<WssEventRow> {
    let t = token.to_lowercase();
    rows.iter()
        .filter(|r| match &r.token_address {
            None => true,
            Some(a) => a.to_lowercase() == t,
        })
        .cloned()
        .collect()
}

#[derive(Clone, Debug, PartialEq)]
pub struct GraduatedInfo {
    pub graduated: bool,
    pub quote_token: Option<String>,
    pub dex_pool: Option<String>,
}

/// DIV-M4-002 `_liveGraduatedInfo` contract (sell-route + general path).
/// Returns `(info, queriedDb)`; FA `graduated === true` is never downgraded.
pub fn resolve_graduated_info(
    token: &str,
    fa: Option<&FaState>,
    db_rows: &[WssEventRow],
    db_error: Option<&str>,
) -> (GraduatedInfo, bool) {
    let st = fa;
    let db_failed = db_error.is_some();
    let rows = if db_failed {
        Vec::new()
    } else {
        rows_for_token(db_rows, token)
    };
    let grad_row = rows.iter().find(|r| r.kind == "graduation");
    let quote_row = rows.iter().find(|r| r.kind == "token_quote_set");
    let empty = Map::new();
    let gp = grad_row.map(|r| &r.payload).unwrap_or(&empty);
    let qp = quote_row.map(|r| &r.payload).unwrap_or(&empty);
    let norm = |x: Option<String>| normalize_non_native_quote(x.as_deref());
    let dex_pool = payload_dex_pool(gp);
    if let Some(st) = st {
        if st.graduated {
            if let Some(q) = st.quote_token.as_deref() {
                if !q.is_empty() {
                    return (
                        GraduatedInfo {
                            graduated: true,
                            quote_token: Some(q.to_string()),
                            dex_pool: None,
                        },
                        false,
                    );
                }
            }
            if db_failed {
                return (
                    GraduatedInfo {
                        graduated: true,
                        quote_token: None,
                        dex_pool: None,
                    },
                    true,
                );
            }
            let quote = norm(payload_str(gp, "quoteToken"))
                .or_else(|| norm(payload_str(gp, "quote")))
                .or_else(|| norm(payload_str(qp, "quoteToken")))
                .or_else(|| norm(st.quote_token.clone()));
            return (
                GraduatedInfo {
                    graduated: true,
                    quote_token: quote,
                    dex_pool,
                },
                true,
            );
        }
    }
    if db_failed {
        return (
            GraduatedInfo {
                graduated: false,
                quote_token: None,
                dex_pool: None,
            },
            true,
        );
    }
    let quote = norm(payload_str(gp, "quoteToken"))
        .or_else(|| norm(payload_str(gp, "quote")))
        .or_else(|| norm(payload_str(qp, "quoteToken")));
    (
        GraduatedInfo {
            graduated: grad_row.is_some(),
            quote_token: quote,
            dex_pool,
        },
        true,
    )
}

/// DIV-M4-002 restore-path graduated-info resolution.
pub fn resolve_graduated_info_for_restore(
    token: &str,
    fa: Option<&FaState>,
    db_rows: &[WssEventRow],
    db_error: Option<&str>,
) -> GraduatedInfo {
    let db_failed = db_error.is_some();
    let st = fa;
    if db_failed {
        return match st {
            Some(s) if s.graduated => GraduatedInfo {
                graduated: true,
                quote_token: s.quote_token.clone(),
                dex_pool: None,
            },
            _ => GraduatedInfo {
                graduated: false,
                quote_token: None,
                dex_pool: None,
            },
        };
    }
    let rows = rows_for_token(db_rows, token);
    let grad_row = rows.iter().find(|r| r.kind == "graduation");
    let quote_row = rows.iter().find(|r| r.kind == "token_quote_set");
    let empty = Map::new();
    let gp = grad_row.map(|r| &r.payload).unwrap_or(&empty);
    let qp = quote_row.map(|r| &r.payload).unwrap_or(&empty);
    let norm = |x: Option<String>| normalize_non_native_quote(x.as_deref());
    let dex_pool = payload_dex_pool(gp);
    if grad_row.is_some() {
        let quote = norm(payload_str(gp, "quoteToken"))
            .or_else(|| norm(payload_str(gp, "quote")))
            .or_else(|| norm(payload_str(qp, "quoteToken")))
            .or_else(|| norm(st.and_then(|s| s.quote_token.clone())));
        return GraduatedInfo {
            graduated: true,
            quote_token: quote,
            dex_pool,
        };
    }
    if let Some(s) = st {
        if s.graduated {
            return GraduatedInfo {
                graduated: true,
                quote_token: s.quote_token.clone(),
                dex_pool: None,
            };
        }
    }
    GraduatedInfo {
        graduated: false,
        quote_token: norm(payload_str(qp, "quoteToken")),
        dex_pool: None,
    }
}

/// DIV-M4-001 init decision.
#[derive(Clone, Debug, PartialEq)]
pub enum InitDecision {
    Skip,
    Enable {
        drawdown_pct: f64,
        retry_interval_ms: f64,
        config: Value,
    },
}

fn js_number_value(v: &Value) -> f64 {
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

fn js_display(v: &Value) -> String {
    match v {
        Value::Null => "null".to_string(),
        Value::Bool(b) => if *b { "true".to_string() } else { "false".to_string() },
        Value::Number(n) => n
            .as_f64()
            .map(jsnum::number_to_string)
            .unwrap_or_else(|| n.to_string()),
        Value::String(s) => s.clone(),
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

pub fn init_external_market_decision(
    is_live: bool,
    platforms: &[String],
    external_market: Option<&Value>,
) -> Result<InitDecision, String> {
    if !is_live {
        return Ok(InitDecision::Skip);
    }
    let has_platform = platforms
        .iter()
        .any(|p| p == "fourmeme" || p == "flap");
    if !has_platform {
        return Ok(InitDecision::Skip);
    }
    let empty = Value::Object(Map::new());
    let cfg = external_market.unwrap_or(&empty);
    if let Some(Value::Bool(false)) = cfg.get("enabled") {
        return Ok(InitDecision::Skip);
    }
    let dd_raw = cfg.get("drawdownSellPct");
    let dd = match dd_raw {
        None | Some(Value::Null) => 25.0,
        Some(v) => js_number_value(v),
    };
    if !dd.is_finite() || dd <= 0.0 || dd >= 100.0 {
        let disp = match dd_raw {
            None => "undefined".to_string(),
            Some(v) => js_display(v),
        };
        return Err(format!("externalMarket.drawdownSellPct 非法: {disp}"));
    }
    let retry_ms = match cfg.get("retryIntervalMs") {
        Some(Value::Number(n)) => {
            let v = n.as_f64().unwrap_or(f64::NAN);
            if v.is_finite() && v >= 1000.0 { v } else { 15000.0 }
        }
        _ => 15000.0,
    };
    Ok(InitDecision::Enable {
        drawdown_pct: dd,
        retry_interval_ms: retry_ms,
        config: cfg.clone(),
    })
}

/// Sell-leg suppression predicate (points 4/5/6): live && managed &&
/// strategy.id !== 'externalTrailingExit'.
pub fn external_sell_suppressed(
    is_live: bool,
    managed: bool,
    strategy_id: Option<&str>,
) -> bool {
    is_live && managed && strategy_id != Some(EXTERNAL_STRATEGY_ID)
}

/// Scan-loop suppression predicates (points 1/2/3) + point 7 full-close disarm.
pub fn scan_loop_suppressed(is_live: bool, managed: bool) -> bool {
    is_live && managed
}

pub fn full_close_should_disarm(managed: bool, fully_closed: bool) -> bool {
    managed && fully_closed
}

/// B4: PCS options quoteAddress/quoteToken come solely from
/// `gradInfo.quoteToken` (never trailing state/metadata).
pub fn pcs_sell_options(
    live_slippage_pct: f64,
    grad_info: &GraduatedInfo,
) -> Value {
    let slippage = (live_slippage_pct / 100.0).max(0.001).min(0.5);
    let quote = match &grad_info.quote_token {
        Some(q) if !q.is_empty() => Value::String(q.clone()),
        _ => Value::Null,
    };
    json!({
        "slippage": slippage,
        "quoteAddress": quote.clone(),
        "quoteToken": quote,
    })
}

pub fn inner_sell_options(
    slippage_pct: f64,
    max_gas_price_gwei: f64,
    min_out_ratio: f64,
    expected_native_out: f64,
) -> Value {
    json!({
        "slippageTolerance": slippage_pct,
        "maxGasPrice": max_gas_price_gwei,
        "minOutRatio": min_out_ratio,
        "expectedNativeOut": expected_native_out,
    })
}

/// External trailing exit hard-exit strategy object (`_trigger...`).
pub fn build_external_trailing_exit_strategy(
    drawdown_pct: f64,
    state: &Map<String, Value>,
    evt: Option<&Map<String, Value>>,
) -> Value {
    let get_str = |m: &Map<String, Value>, k: &str| -> Option<String> {
        match m.get(k) {
            Some(Value::String(s)) => Some(s.clone()),
            Some(Value::Number(n)) => Some(
                n.as_f64()
                    .map(jsnum::number_to_string)
                    .unwrap_or_else(|| n.to_string()),
            ),
            _ => None,
        }
    };
    let evt_map = evt;
    let pair = get_str(state, "pair")
        .or_else(|| evt_map.and_then(|m| get_str(m, "pair")))
        .map(Value::String)
        .unwrap_or(Value::Null);
    let quote_token = get_str(state, "quoteToken")
        .or_else(|| evt_map.and_then(|m| get_str(m, "quoteToken")))
        .map(Value::String)
        .unwrap_or(Value::Null);
    let platform = get_str(state, "platform")
        .or_else(|| evt_map.and_then(|m| get_str(m, "platform")))
        .map(Value::String)
        .unwrap_or(Value::Null);
    let peak_price = match state.get("peakPriceBnb") {
        Some(Value::String(s)) => s.clone(),
        Some(v) => js_display(v),
        None => "undefined".to_string(),
    };
    let price_bnb_str = match get_str(state, "lastPriceBnb") {
        Some(s) => s,
        None => match evt_map.and_then(|m| m.get("priceBnb")) {
            Some(Value::String(s)) => s.clone(),
            Some(v) if !matches!(v, Value::Null) => js_display(v),
            _ => String::new(),
        },
    };
    let drawdown_pct_val = state.get("drawdownPct").cloned().unwrap_or(Value::Null);
    let event_kind = evt_map
        .and_then(|m| m.get("kind"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("retry")
        .to_string();
    let tx_hash = evt_map
        .and_then(|m| m.get("txHash"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(|s| Value::String(s.to_string()))
        .unwrap_or(Value::Null);
    let block_number = evt_map
        .and_then(|m| m.get("blockNumber"))
        .cloned()
        .filter(|v| !matches!(v, Value::Null))
        .unwrap_or(Value::Null);
    let log_index = evt_map
        .and_then(|m| m.get("logIndex"))
        .cloned()
        .filter(|v| !matches!(v, Value::Null))
        .unwrap_or(Value::Null);
    let meta = json!({
        "externalMarket": {
            "pair": pair,
            "quoteToken": quote_token,
            "platform": platform,
            "peakPriceBnb": peak_price,
            "triggerPriceBnb": price_bnb_str,
            "drawdownPct": drawdown_pct_val,
            "thresholdPct": drawdown_pct,
            "source": "ankr_wss",
            "eventKind": event_kind,
            "txHash": tx_hash,
            "blockNumber": block_number,
            "logIndex": log_index,
        }
    });
    json!({
        "id": EXTERNAL_STRATEGY_ID,
        "name": format!("外盘回撤止盈全清（峰值下跌{}%）", jsnum::number_to_string(drawdown_pct)),
        "action": "sell",
        "cards": "all",
        "sellPercentage": 1,
        "bypassDebounce": true,
        "priority": 0,
        "lockTokenAfterSell": false,
        "maxExecutions": null,
        "cumulativeLossLockPct": null,
        "emitMetadata": meta,
    })
}
