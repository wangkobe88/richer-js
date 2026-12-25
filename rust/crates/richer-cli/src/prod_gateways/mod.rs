//! Production PostgREST gateways for M3 CLI tools.
//!
//! Shared, audited transport path: `richer-engine` `PostgrestStore` (safe
//! `curl -K` 0600 transport, service-key headers, 72s timeout, PostgREST error
//! mapping) + `richer-supabase` request builders. Individual tool gateways are
//! thin per-query mappings whose parameter shapes mirror the JS scripts (see
//! each module's comments for the JS source lines).
//!
//! Security / env rules:
//! - Only `SUPABASE_SERVICE_KEY` is accepted (anon key is silently filtered by
//!   RLS on `wss_price_ticks` / `wss_events` / `strategy_library` — CLAUDE.md
//!   red line 3); missing URL/service key fails loudly with a clear message
//!   that never includes the key material.
//! - Secrets live only in the `0600` temp `curl -K` config file created by
//!   `richer_supabase::curl_transport` (never in argv/logs/errors).
//! - `ProdStore` resolves env lazily at construction; DB-less modes (e.g.
//!   `cheat-regression --list`) construct the gateway without touching the
//!   network, and any DB call without configuration returns a clear error.

use std::collections::BTreeMap;

use richer_engine::r#abstract::live::adapters::prod::{
    build_mutation_request, clean_select_columns, encode_q, PgFilter, PostgrestStore,
    SafeCurlTransport, SelectSpec, StdEnvConfig, SupabaseConfig,
};
use richer_engine::traits::EnvConfig;
use richer_strategy::JsVal;

use crate::tools_json::parse_ordered;

pub mod backtest_token_case;
pub mod buy_point;
pub mod cheat;
pub mod daily;
pub mod exp_tools;
pub mod gmgn;
pub mod golden_dog;
pub mod noconv;
pub mod profile;
pub mod scan;
pub mod scan_copy;
pub mod wallet_profiles;

pub use backtest_token_case::ProdBtcGateway;
pub use buy_point::{ProdBuildSetGateway, ProdBuyPointGateway};
pub use cheat::ProdCheatGateway;
pub use daily::ProdMachineRosterGateway;
pub use exp_tools::{ProdExpTypesGateway, ProdExpWindowGateway};
pub use gmgn::{ProdGmgnForensicsGateway, ProdGmgnProfilesGateway};
pub use golden_dog::ProdGoldenDogGateway;
pub use noconv::ProdNoconvGateway;
pub use profile::ProdTokenProfileGateway;
pub use scan::ProdScanGateway;
pub use scan_copy::ProdCopyScanGateway;
pub use wallet_profiles::ProdWalletProfileGateway;

/// JS `dotenv.config({ path: './config/.env' })` location used by the CLI
/// tools (relative to the process cwd, matching `backtest_prod`).
pub const DEFAULT_DOTENV_PATH: &str = "config/.env";

/// Service-key-only PostgREST store shared by every M3 gateway.
pub struct ProdStore {
    inner: Result<PostgrestStore, String>,
}

impl ProdStore {
    /// Read `SUPABASE_URL` / `SUPABASE_SERVICE_KEY` from the process env and
    /// `config/.env` (process env wins, matching `dotenv.config()` defaults).
    pub fn from_env() -> Self {
        let env = StdEnvConfig::from_process().with_dotenv_file(DEFAULT_DOTENV_PATH);
        let mut map: BTreeMap<String, String> = BTreeMap::new();
        for key in ["SUPABASE_URL", "SUPABASE_SERVICE_KEY"] {
            if let Some(v) = env.get_env(key) {
                map.insert(key.to_string(), v);
            }
        }
        Self::from_map(&map)
    }

    /// Build from explicit env pairs (tests / hosts that already loaded config).
    pub fn from_pairs(pairs: &[(&str, &str)]) -> Self {
        let map: BTreeMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        Self::from_map(&map)
    }

    fn from_map(map: &BTreeMap<String, String>) -> Self {
        Self {
            inner: store_from_env_map(map),
        }
    }

    /// Inject an already constructed store (tests use loopback/fake transports).
    pub fn from_store(store: PostgrestStore) -> Self {
        Self { inner: Ok(store) }
    }

    fn client(&self) -> Result<&PostgrestStore, String> {
        match &self.inner {
            Ok(store) => Ok(store),
            Err(msg) => Err(format!("数据库配置错误: {}", msg)),
        }
    }

    fn select_rows(&self, table: &str, spec: &SelectSpec) -> Result<Vec<JsVal>, String> {
        let store = self.client()?;
        let text = store
            .select_rows_raw(table, spec)
            .map_err(|e| e.message)?;
        parse_rows_text(&text).map_err(|e| format!("{} 响应解析失败: {}", table, e))
    }

    /// supabase-js `.maybeSingle()` semantics: 0 rows → `None`, 1 row → row,
    /// >1 rows → PGRST116 error (fetch up to 2 rows to detect multiples).
    fn select_maybe_single(
        &self,
        table: &str,
        spec: &SelectSpec,
    ) -> Result<Option<JsVal>, String> {
        let mut s = spec.clone();
        s.limit = Some(2);
        let rows = self.select_rows(table, &s)?;
        if rows.len() > 1 {
            return Err("JSON object requested, multiple (or no) rows returned".to_string());
        }
        Ok(rows.into_iter().next())
    }

    /// `select(columns, { count: 'exact', head: true })` (HEAD request).
    fn count_head(
        &self,
        table: &str,
        columns: &str,
        filters: &[PgFilter],
    ) -> Result<f64, String> {
        let store = self.client()?;
        store
            .count_head_columns(table, columns, filters)
            .map(|n| n as f64)
            .map_err(|e| e.message)
    }

    /// `select(columns, { count: 'exact' })` without `head` (GET + `Prefer:
    /// count=exact`); JS reads `head.count || 0`, so a missing `Content-Range`
    /// count maps to 0.
    fn count_exact_get(&self, table: &str, spec: &SelectSpec) -> Result<f64, String> {
        let store = self.client()?;
        let (_text, count) = store
            .select_rows_with_count_raw(table, spec)
            .map_err(|e| e.message)?;
        Ok(match count {
            Some(n) if n > 0 => n as f64,
            _ => 0.0,
        })
    }

    /// supabase-js `.upsert(rows, { onConflict })` (merge-duplicates).
    fn upsert_rows(
        &self,
        table: &str,
        rows: &[JsVal],
        on_conflict: Option<&str>,
    ) -> Result<(), String> {
        let values = jsvals_to_json_values(rows)?;
        let store = self.client()?;
        store
            .upsert_rows(table, &values, on_conflict)
            .map_err(|e| e.message)
    }

    /// `update(patch).eq(...).select(columns)`: PATCH with
    /// `Prefer: return=representation` and an explicit `select` query param,
    /// returning raw response rows parsed with JS JSON semantics.
    fn update_rows_returning(
        &self,
        table: &str,
        filters: &[PgFilter],
        patch: &JsVal,
        columns: &str,
    ) -> Result<Vec<JsVal>, String> {
        let patch_value = jsval_to_json_value(patch, "update patch")?;
        let store = self.client()?;
        let mut req = build_mutation_request(
            &store.cfg,
            "PATCH",
            table,
            filters,
            Some(&patch_value),
            &["return=representation".to_string()],
            None,
            store.timeout_ms,
        );
        if !columns.is_empty() {
            req.url.push(if req.url.contains('?') { '&' } else { '?' });
            req.url.push_str("select=");
            req.url.push_str(&encode_q(&clean_select_columns(columns)));
        }
        let resp = store.request_raw(&req).map_err(|e| e.message)?;
        parse_rows_text(&resp.body_string()).map_err(|e| format!("{} 响应解析失败: {}", table, e))
    }
}

fn store_from_env_map(map: &BTreeMap<String, String>) -> Result<PostgrestStore, String> {
    let url = map
        .get("SUPABASE_URL")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "SUPABASE_URL 未设置（进程环境与 config/.env 均缺失）".to_string())?;
    let key = map
        .get("SUPABASE_SERVICE_KEY")
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            "SUPABASE_SERVICE_KEY 未设置（M3 DB 工具必须使用 service key；anon key 会被 RLS 静默过滤）"
                .to_string()
        })?;
    let cfg = SupabaseConfig {
        url: url.trim_end_matches('/').to_string(),
        service_key: key.clone(),
    };
    Ok(PostgrestStore::new(
        cfg,
        Box::new(SafeCurlTransport::new()),
    ))
}

/// Parse a PostgREST response body into ordered `JsVal` rows (JS `JSON.parse`).
pub fn parse_rows_text(text: &str) -> Result<Vec<JsVal>, String> {
    if text.trim().is_empty() {
        return Ok(Vec::new());
    }
    let root = parse_ordered(text)?;
    match root {
        JsVal::Array(items) => Ok(items.as_ref().clone()),
        JsVal::Null => Ok(Vec::new()),
        JsVal::Object(_) => Ok(vec![root]),
        _ => Err("非法 JSON 响应（非数组/对象）".to_string()),
    }
}

fn jsval_to_json_value(v: &JsVal, label: &str) -> Result<serde_json::Value, String> {
    if matches!(v, JsVal::Undefined) {
        return Err(format!("{} 不能为 undefined", label));
    }
    let text = v.js_json_stringify();
    serde_json::from_str(&text).map_err(|e| format!("{} JSON 序列化非法: {}", label, e))
}

/// Convert ordered `JsVal` rows to `serde_json::Value` payloads for writes.
pub fn jsvals_to_json_values(rows: &[JsVal]) -> Result<Vec<serde_json::Value>, String> {
    let mut out = Vec::with_capacity(rows.len());
    for row in rows {
        out.push(jsval_to_json_value(row, "待写入行")?);
    }
    Ok(out)
}
