//! Production DB seam for the M3 gate services (`BuyPointCheckService::DbClient`
//! and `CheatCheckService::CheatDb`) backed by `PostgrestStore`.
//!
//! Query shapes mirror the JS services:
//! - arb bot roster: `gmgn_wallet_profiles` keyset page (`address,tags`, order
//!   address asc, `gt address`, limit 1000);
//! - participant profiles: `gmgn_wallet_profiles` PK batch
//!   (`address,tags,created_at_sec,token_num,realized_profit,winrate`, in ≤50);
//! - `buy_point_analyses` / `cheat_detection` inserts (minimal returning);
//! - `wss_price_ticks` tail/head with `block_time <= anchor` + ordered
//!   `(block_number, log_index)` as one PostgREST `order=a.desc,b.desc`;
//! - `wss_events` token_create lookups.

use serde_json::Value;

use richer_analysis::buy_point::service::DbClient;
use richer_analysis::cheat_service::{CheatDb, TICK_SELECT_COLUMNS};
use richer_strategy::JsVal;

use crate::r#abstract::live::adapters::prod::postgrest::{PgFilter, PostgrestStore, SelectSpec};
use crate::r#abstract::lifecycle::jsval_to_json;

pub const PARTICIPANT_PROFILE_COLUMNS: &str =
    "address,tags,created_at_sec,token_num,realized_profit,winrate";

#[derive(Clone)]
pub struct AnalysisDbAdapter {
    pub store: PostgrestStore,
}

impl AnalysisDbAdapter {
    pub fn new(store: PostgrestStore) -> Self {
        Self { store }
    }

    fn rows_to_jsval(rows: Vec<Value>) -> Vec<JsVal> {
        rows.iter().map(JsVal::from_json_value).collect()
    }

    fn limit_usize(limit: f64) -> usize {
        if limit.is_finite() && limit > 0.0 {
            limit as usize
        } else {
            0
        }
    }

    fn query_ticks(
        &self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
        ascending: bool,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns(TICK_SELECT_COLUMNS)
            .eq("token_address", token);
        if let Some(iso) = anchor_iso {
            spec = spec.filter(PgFilter::lte("block_time", iso));
        }
        let spec = spec
            .order("block_number", ascending)
            .order("log_index", ascending)
            .limit(Self::limit_usize(limit));
        let rows = self
            .store
            .select_rows("wss_price_ticks", &spec)
            .map_err(|e| e.message)?;
        Ok(Self::rows_to_jsval(rows))
    }

    fn create_event_rows(&self, token: &str) -> Result<Vec<Value>, String> {
        let spec = SelectSpec::new()
            .columns("payload")
            .eq("token_address", token)
            .eq("kind", "token_create")
            .limit(1);
        self.store
            .select_rows("wss_events", &spec)
            .map_err(|e| e.message)
    }
}

impl DbClient for AnalysisDbAdapter {
    fn query_arb_bot_page(
        &mut self,
        after: Option<&str>,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        let mut spec = SelectSpec::new()
            .columns("address,tags")
            .order("address", true)
            .limit(limit);
        if let Some(a) = after {
            spec = spec.filter(PgFilter::gt("address", a));
        }
        let rows = self
            .store
            .select_rows("gmgn_wallet_profiles", &spec)
            .map_err(|e| format!("gmgn_wallet_profiles 加载失败: {}", e.message))?;
        Ok(Self::rows_to_jsval(rows))
    }

    fn query_participant_profiles(&mut self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        let mut out: Vec<JsVal> = Vec::new();
        for chunk in batch.chunks(50) {
            if chunk.is_empty() {
                continue;
            }
            let spec = SelectSpec::new()
                .columns(PARTICIPANT_PROFILE_COLUMNS)
                .filter(PgFilter::in_("address", chunk.to_vec()));
            let rows = self
                .store
                .select_rows("gmgn_wallet_profiles", &spec)
                .map_err(|e| format!("gmgn_wallet_profiles 查询失败: {}", e.message))?;
            out.extend(Self::rows_to_jsval(rows));
        }
        Ok(out)
    }

    fn insert_buy_point_analysis(&mut self, row: &JsVal) -> Result<(), String> {
        let val = jsval_to_json(row);
        self.store
            .insert_row("buy_point_analyses", &val, false, false, None)
            .map(|_| ())
            .map_err(|e| e.message)
    }

    fn query_ticks_tail(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.query_ticks(token, anchor_iso, limit, false)
    }

    fn query_ticks_head(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.query_ticks(token, anchor_iso, limit, true)
    }

    fn query_token_create_event(&mut self, token: &str) -> Result<Option<JsVal>, String> {
        let rows = self.create_event_rows(token)?;
        match rows.first() {
            Some(row) => match row.get("payload") {
                Some(p) => Ok(Some(JsVal::from_json_value(p))),
                None => Ok(Some(JsVal::Null)),
            },
            None => Ok(None),
        }
    }
}

impl CheatDb for AnalysisDbAdapter {
    fn pull_ticks_tail(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.query_ticks(token, anchor_iso, limit, false)
    }

    fn pull_ticks_head(
        &mut self,
        token: &str,
        anchor_iso: Option<&str>,
        limit: f64,
    ) -> Result<Vec<JsVal>, String> {
        self.query_ticks(token, anchor_iso, limit, true)
    }

    fn load_create_event_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String> {
        let rows = self.create_event_rows(token)?;
        Ok(Self::rows_to_jsval(rows))
    }

    fn insert_cheat_detection(&mut self, row: JsVal) -> Result<(), String> {
        let val = jsval_to_json(&row);
        self.store
            .insert_row("cheat_detection", &val, false, false, None)
            .map(|_| ())
            .map_err(|e| e.message)
    }
}
