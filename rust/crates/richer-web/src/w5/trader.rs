//! `POST /api/trader/:address/analyze-position` (web-server.js:3188-3198;
//! `PositionAnalysisService.analyzeWallet`, spec §7.4).
//!
//! Reuses `richer-analysis` `TpaGateService::_fetchAndBuildProfile` +
//! `wallet-scorer` (`scoreProfile` / `classifyHolderDetail`). DB access is
//! adapted through `TickStore` / `TokenProfileRepo` over the injected `WebDb`.
//! Ordering quirk (N6): `scoreProfile(merged)` runs BEFORE the `wallets`
//! category/tags merge; `classifyHolderDetail(merged)` runs AFTER.

use std::sync::Arc;

use serde_json::{Map, Value};

use richer_analysis::jsutil::{obj_set, prop as jprop};
use richer_analysis::tpa_io::{
    NoopLogger, TickStore, TokenProfileRepo, TpaDeps, ZeroDbClientProvider,
};
use richer_analysis::tpa_service::TpaGateService;
use richer_analysis::wallet::classifier::classify_holder_detail;
use richer_analysis::wallet::scorer::score_profile;
use richer_analysis::wallet::tpa_adapter::{RealWalletProfileBuilder, RealWalletScorer};
use richer_strategy::JsVal;

use crate::app::WebAppState;
use crate::db::WebDb;
use crate::http::Response;
use crate::js;
use crate::repo::{self, Query};
use crate::time_fmt::iso_now;
use crate::w2::ok_data;

struct WebClockAdapter(Arc<dyn crate::time_fmt::WebClock>);

impl richer_core::Clock for WebClockAdapter {
    fn now_ms(&self) -> richer_core::time::TimeMs {
        self.0.now_ms()
    }
}

struct DbTickStore {
    db: Arc<dyn WebDb>,
}

impl TickStore for DbTickStore {
    fn select_latest_tick_id(&mut self) -> Result<Option<f64>, String> {
        let q = Query::select("wss_price_ticks", "id")
            .order("id", false)
            .limit(1);
        let rows = repo::rows(self.db.as_ref(), q).map_err(|e| e.message)?;
        Ok(rows
            .first()
            .and_then(|r| r.get("id"))
            .map(|v| js::js_number(Some(v))))
    }

    fn select_ticks_before_id(
        &mut self,
        last_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        const COLS: &str =
            "id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number";
        let q = Query::select("wss_price_ticks", COLS)
            .lt("id", js::js_num_value(last_id))
            .order("id", false)
            .limit(limit as i64);
        let rows = repo::rows(self.db.as_ref(), q).map_err(|e| e.message)?;
        Ok(rows.iter().map(JsVal::from_json_value).collect())
    }

    fn fetch_wallet_ticks(
        &mut self,
        address: &str,
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        const COLS: &str =
            "id,token_address,bnb_amount,price_usd,trade_type,block_time,block_number";
        let or_expr = format!(
            "and(sender_address.is.null,trader_address.eq.{address}),sender_address.eq.{address}"
        );
        let q = Query::select("wss_price_ticks", COLS)
            .or_expr(&or_expr)
            .gt("block_time", Value::String(since_iso.to_string()))
            .lt("block_time", Value::String(as_of_iso.to_string()))
            .gt("id", js::js_num_value(after_id))
            .order("id", true)
            .limit(limit as i64);
        let rows = repo::rows(self.db.as_ref(), q).map_err(|e| e.message)?;
        Ok(rows.iter().map(JsVal::from_json_value).collect())
    }

    fn fetch_wallet_ticks_batch(
        &mut self,
        addresses: &[String],
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        const COLS: &str = "id,trader_address,sender_address,token_address,bnb_amount,price_usd,trade_type,block_time,block_number";
        let addr_list = addresses.join(",");
        let or_expr = format!(
            "and(sender_address.is.null,trader_address.in.({addr_list})),sender_address.in.({addr_list})"
        );
        let q = Query::select("wss_price_ticks", COLS)
            .or_expr(&or_expr)
            .gt("block_time", Value::String(since_iso.to_string()))
            .lt("block_time", Value::String(as_of_iso.to_string()))
            .gt("id", js::js_num_value(after_id))
            .order("id", true)
            .limit(limit as i64);
        let rows = repo::rows(self.db.as_ref(), q).map_err(|e| e.message)?;
        Ok(rows.iter().map(JsVal::from_json_value).collect())
    }
}

struct DbTokenProfileRepo {
    db: Arc<dyn WebDb>,
}

impl TokenProfileRepo for DbTokenProfileRepo {
    fn query_token_profile_chunk(&self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        const COLS: &str = "token_address,category,profile,classified_at,category_visible_at";
        let q = Query::select("token_profiles", COLS)
            .in_list("token_address", batch.iter().cloned().map(Value::String).collect());
        let rows = repo::rows(self.db.as_ref(), q).map_err(|e| e.message)?;
        Ok(rows.iter().map(JsVal::from_json_value).collect())
    }
}

/// Convert `JsVal` to plain JSON value (`JSON.stringify` semantics: undefined
/// object keys dropped, non-finite numbers → null).
fn jsval_to_json(v: &JsVal) -> Value {
    match v {
        JsVal::Undefined => Value::Null,
        JsVal::Null => Value::Null,
        JsVal::Bool(b) => Value::Bool(*b),
        JsVal::Number(n) => js::js_num_value(*n),
        JsVal::String(s) => Value::String(s.clone()),
        JsVal::Array(items) => Value::Array(items.iter().map(jsval_to_json).collect()),
        JsVal::Object(entries) => {
            let mut m = Map::new();
            for (k, item) in entries.iter() {
                if matches!(item, JsVal::Undefined) {
                    continue;
                }
                m.insert(k.clone(), jsval_to_json(item));
            }
            Value::Object(m)
        }
    }
}

fn run_analyze_wallet(state: &WebAppState, address: &str) -> Result<Value, String> {
    if address.is_empty() {
        return Err("address 必填".to_string());
    }
    let now = state.clock.now_ms();
    let cfg = serde_json::json!({ "walletScore": { "enabled": true } });
    let cfg_js = JsVal::from_json_value(&cfg);
    let deps = TpaDeps {
        clock: Box::new(WebClockAdapter(state.clock.clone())),
        logger: Box::new(NoopLogger),
        profile_builder: Box::new(RealWalletProfileBuilder),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: false,
        client_provider: Some(Box::new(ZeroDbClientProvider)),
    };
    let mut analyzer = TpaGateService::new(&cfg_js, deps)?;
    let mut store = DbTickStore {
        db: state.db.clone(),
    };
    let mut profile_repo = DbTokenProfileRepo {
        db: state.db.clone(),
    };
    let wrapper = analyzer.fetch_and_build_profile(
        &mut store,
        &mut profile_repo,
        address,
        now,
        true,
    )?;
    let merged = jprop(&wrapper, "profile");
    let breakdown = jprop(&wrapper, "breakdown");
    let incremental = if breakdown.js_truthy() && jprop(&breakdown, "inc").js_truthy() {
        let inc = jprop(&breakdown, "inc");
        let packed = TpaGateService::pack_profile(&inc, Some(&JsVal::str("realtime")))?;
        jsval_to_json(&packed)
    } else {
        Value::Null
    };
    let mut merged_profile = merged;

    // N6: scoreProfile BEFORE the wallets tags/category merge.
    let score_js = match score_profile(&merged_profile, &JsVal::Undefined, None) {
        Ok(v) => v,
        Err(_) => JsVal::Null,
    };
    let score_json = if matches!(score_js, JsVal::Null) {
        Value::Null
    } else {
        jsval_to_json(&score_js)
    };

    // DB offline tags/category merge (only fills null/undefined; never overrides).
    let wq = Query::select("wallets", "category,tags")
        .eq_str("address", address)
        .limit(1);
    if let Ok(resp) = repo::exec(state.db.as_ref(), wq) {
        if let Some(row) = resp.rows.first() {
            if js::truthy(row) {
                if jprop(&merged_profile, "tags").is_nullish() {
                    let tags = match row.get("tags") {
                        Some(v) if js::truthy(v) => v.clone(),
                        _ => Value::Null,
                    };
                    obj_set(&mut merged_profile, "tags", JsVal::from_json_value(&tags));
                }
                if jprop(&merged_profile, "category").is_nullish() {
                    let category = match row.get("category") {
                        Some(v) if js::truthy(v) => v.clone(),
                        _ => Value::Null,
                    };
                    obj_set(
                        &mut merged_profile,
                        "category",
                        JsVal::from_json_value(&category),
                    );
                }
            }
        }
    }

    // Layer1 nature AFTER merge.
    let nature_json = match classify_holder_detail(&merged_profile, None) {
        Ok(detail) => jsval_to_json(&detail.to_jsval()),
        Err(_) => Value::Null,
    };

    let analyzed_at = iso_now(state.clock.as_ref()).map_err(|e| e.message().to_string())?;
    let data = crate::w2::obj_req(vec![
        ("address", Value::String(address.to_string())),
        ("analyzedAt", Value::String(analyzed_at)),
        ("offline", Value::Null),
        ("incremental", incremental),
        ("profile", jsval_to_json(&merged_profile)),
        ("score", score_json),
        ("nature", nature_json),
    ]);
    Ok(data)
}

pub fn analyze_position(state: &WebAppState, address: &str) -> Response {
    match run_analyze_wallet(state, address) {
        Ok(data) => ok_data(data),
        Err(message) => crate::w2::error_json(500, &message),
    }
}
