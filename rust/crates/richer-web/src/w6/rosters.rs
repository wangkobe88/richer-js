//! W6 roster routes (spec §8.3; JS baseline `src/web-server.js:2858-3002`):
//! famous-copy-wallets (file mtime cache), smartmoney-accum (missing → 200
//! empty), arb-bot-wallets (`gmgn_wallet_profiles` 1000-row cursor pagination,
//! 10min TTL cache, fail-open 200 `reason:'load_failed'`).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::fs::FsKind;
use crate::http::Response;
use crate::js;
use crate::repo::{self, Query};
use crate::services::rosters::{
    apply_arb_bot_row, arb_bot_payload, build_famous_roster, build_smart_money,
};
use crate::services::parse_json_js;
use crate::w2::{error_json, ok_data};

use super::obj_req;

pub const ARB_BOT_TTL_MS: f64 = 10.0 * 60.0 * 1000.0;

#[derive(Debug, Clone)]
pub struct FamousCacheEntry {
    pub cache_key: String,
    pub payload: Value,
}

#[derive(Debug, Clone)]
pub struct SmartMoneyCacheEntry {
    pub cache_key: String,
    pub payload: Value,
}

#[derive(Debug, Clone)]
pub struct ArbBotCacheEntry {
    pub loaded_at: f64,
    pub payload: Value,
}

/// Process-wide roster caches attached to `WebAppState`.
#[derive(Default)]
pub struct RosterCache {
    pub famous: Mutex<Option<FamousCacheEntry>>,
    pub smart_money: Mutex<Option<SmartMoneyCacheEntry>>,
    pub arb_bot: Mutex<Option<ArbBotCacheEntry>>,
}

impl RosterCache {
    pub fn new() -> Self {
        Self::default()
    }
}

pub type SharedRosterCache = Arc<RosterCache>;

fn num_str(x: f64) -> String {
    richer_core::jsnum::number_to_string(x)
}

fn roster_file_path(state: &WebAppState, name: &str) -> PathBuf {
    state
        .roots
        .repo_root
        .join("config")
        .join("rosters")
        .join(name)
}

fn path_exists(state: &WebAppState, path: &Path) -> bool {
    !matches!(state.fs.kind(path), FsKind::NotFound)
}

fn stat_mtime_ms(state: &WebAppState, path: &Path) -> Result<f64, String> {
    match state.fs.kind(path) {
        FsKind::NotFound => Err(format!(
            "ENOENT: no such file or directory, stat '{}'",
            path.display()
        )),
        FsKind::Error(message) => Err(message),
        _ => Ok(state.fs.modified_ms(path).unwrap_or(0.0)),
    }
}

fn read_text(state: &WebAppState, path: &Path) -> Result<String, String> {
    match state.fs.read(path) {
        Ok(bytes) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(crate::fs::FsError::NotFound) => Err(format!(
            "ENOENT: no such file or directory, open '{}'",
            path.display()
        )),
        Err(crate::fs::FsError::Io(message)) => Err(message),
    }
}

/// `GET /api/rosters/famous-wallets` (web-server.js:2858-2893).
pub fn famous_wallets(state: &WebAppState) -> Response {
    let roster_path = roster_file_path(state, "famous-copy-wallets.json");
    let profiles_path = roster_file_path(state, "famous-wallet-profiles.json");
    let result: Result<Value, String> = (|| {
        let roster_ms = stat_mtime_ms(state, &roster_path)?;
        let profiles_exists = path_exists(state, &profiles_path);
        let profiles_ms = if profiles_exists {
            Some(stat_mtime_ms(state, &profiles_path)?)
        } else {
            None
        };
        let cache_key = format!(
            "{}|{}",
            num_str(roster_ms),
            match profiles_ms {
                Some(ms) => num_str(ms),
                None => "none".to_string(),
            }
        );
        {
            let guard = state
                .roster_cache
                .famous
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = guard.as_ref() {
                if entry.cache_key == cache_key {
                    return Ok(entry.payload.clone());
                }
            }
        }
        let roster_text = read_text(state, &roster_path)?;
        let parsed_roster = parse_json_js(&roster_text)?;
        let parsed_profiles = if profiles_exists {
            let profiles_text = read_text(state, &profiles_path)?;
            Some(parse_json_js(&profiles_text)?)
        } else {
            None
        };
        let payload = build_famous_roster(&parsed_roster, parsed_profiles.as_ref())?;
        {
            let mut guard = state
                .roster_cache
                .famous
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(FamousCacheEntry {
                cache_key,
                payload: payload.clone(),
            });
        }
        Ok(payload)
    })();
    match result {
        Ok(data) => ok_data(data),
        Err(message) => {
            state
                .logger
                .error("WebServer", &format!("读取 famous 名单失败: {message}"));
            error_json(500, &message)
        }
    }
}

fn smart_money_missing_payload() -> Value {
    let meta = obj_req(vec![("reason", Value::String("file_missing".to_string()))]);
    obj_req(vec![
        ("wallets", Value::Array(Vec::new())),
        ("profiles", Value::Object(Map::new())),
        ("meta", meta),
    ])
}

/// `GET /api/rosters/smart-money-wallets` (web-server.js:2901-2945).
pub fn smart_money_wallets(state: &WebAppState) -> Response {
    let path = roster_file_path(state, "smartmoney-accum.json");
    let result: Result<Value, String> = (|| {
        if !path_exists(state, &path) {
            return Ok(smart_money_missing_payload());
        }
        let mtime = stat_mtime_ms(state, &path)?;
        let cache_key = num_str(mtime);
        {
            let guard = state
                .roster_cache
                .smart_money
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if let Some(entry) = guard.as_ref() {
                if entry.cache_key == cache_key {
                    return Ok(entry.payload.clone());
                }
            }
        }
        let text = read_text(state, &path)?;
        let parsed = parse_json_js(&text)?;
        let payload = build_smart_money(&parsed);
        {
            let mut guard = state
                .roster_cache
                .smart_money
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *guard = Some(SmartMoneyCacheEntry {
                cache_key,
                payload: payload.clone(),
            });
        }
        Ok(payload)
    })();
    match result {
        Ok(data) => ok_data(data),
        Err(message) => {
            state
                .logger
                .error("WebServer", &format!("读取聪明钱名单失败: {message}"));
            error_json(500, &message)
        }
    }
}

fn arb_bot_fail_open_payload() -> Value {
    let meta = obj_req(vec![("reason", Value::String("load_failed".to_string()))]);
    obj_req(vec![
        ("wallets", Value::Array(Vec::new())),
        ("profiles", Value::Object(Map::new())),
        ("meta", meta),
    ])
}

/// `GET /api/rosters/arb-bot-wallets` (web-server.js:2952-3002).
pub fn arb_bot_wallets(state: &WebAppState) -> Response {
    let now = state.clock.now_ms();
    {
        let guard = state
            .roster_cache
            .arb_bot
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(entry) = guard.as_ref() {
            if now - entry.loaded_at < ARB_BOT_TTL_MS {
                return ok_data(entry.payload.clone());
            }
        }
    }
    let result: Result<Value, String> = (|| {
        let mut wallets: Vec<Value> = Vec::new();
        let mut profiles: Map<String, Value> = Map::new();
        let mut after: Option<Value> = None;
        loop {
            let mut q = Query::select(
                "gmgn_wallet_profiles",
                "address,tags,buy_count,sell_count,token_num,winrate,realized_profit",
            )
            .order("address", true)
            .limit(1000);
            if let Some(after_val) = &after {
                q = q.gt("address", after_val.clone());
            }
            let rows = repo::rows(state.db.as_ref(), q).map_err(|e| e.message)?;
            if rows.is_empty() {
                break;
            }
            for row in &rows {
                apply_arb_bot_row(&mut wallets, &mut profiles, row);
            }
            let last_addr = rows.last().and_then(|r| r.get("address")).cloned();
            after = match last_addr {
                Some(v) if js::truthy(&v) => Some(v),
                _ => None,
            };
            if rows.len() < 1000 {
                break;
            }
        }
        Ok(arb_bot_payload(&wallets, &profiles))
    })();
    match result {
        Ok(payload) => {
            let loaded_at = state.clock.now_ms();
            {
                let mut guard = state
                    .roster_cache
                    .arb_bot
                    .lock()
                    .unwrap_or_else(|poisoned| poisoned.into_inner());
                *guard = Some(ArbBotCacheEntry {
                    loaded_at,
                    payload: payload.clone(),
                });
            }
            let count = payload
                .get("wallets")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            state.logger.info(
                "WebServer",
                &format!("arbBot 机器名单加载: {count} 址（signals 图标记）"),
            );
            ok_data(payload)
        }
        Err(message) => {
            state
                .logger
                .error("WebServer", &format!("读取机器钱包名单失败: {message}"));
            ok_data(arb_bot_fail_open_payload())
        }
    }
}
