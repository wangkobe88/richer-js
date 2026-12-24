//! Wallet analysis routes (spec §10.1, `web-server.js:1526-1667`).

use serde_json::{Map, Value};

use super::{body_default_guard, body_guard, body_or, body_val, fail500, obj_req};
use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::js;
use crate::services::wallet_analysis::{
    ProfileFilters, WalletAnalysisService,
};
use crate::w2::{error_json, ok_data, qv};
use richer_core::jsnum;
use richer_strategy::strategy::value::JsVal;

fn parse_int_or(query_val: Option<&Value>, default: f64) -> f64 {
    let n = js::js_parse_int(query_val, None);
    if n.is_nan() || n == 0.0 {
        default
    } else {
        n
    }
}

/// `GET /api/wallet-analysis/token-count`.
pub fn token_count(state: &WebAppState) -> Response {
    let svc = WalletAnalysisService::from_state(state);
    match svc.get_annotated_tokens(None) {
        Ok(tokens) => ok_data(obj_req(vec![("count", Value::from(tokens.len() as i64))])),
        Err(message) => fail500(state, "获取标注代币数量失败", &message),
    }
}

/// `GET /api/wallet-analysis/experiments`.
pub fn experiments(state: &WebAppState) -> Response {
    let svc = WalletAnalysisService::from_state(state);
    match svc.get_available_experiments() {
        Ok(rows) => ok_data(Value::Array(rows)),
        Err(message) => fail500(state, "获取实验列表失败", &message),
    }
}

/// `POST /api/wallet-analysis/generate-profiles` (fire-and-forget task).
pub fn generate_profiles(state: &WebAppState) -> Response {
    let task_id = jsnum::number_to_string(state.clock.now_ms());
    let svc = WalletAnalysisService::from_state(state);
    let logger = state.logger.clone();
    let task_for_log = task_id.clone();
    let on_progress: Box<dyn FnMut(&Value) + Send> = Box::new(move |progress: &Value| {
        let pct = progress
            .get("progress")
            .map(js::to_string_js)
            .unwrap_or_else(|| "undefined".to_string());
        let msg = progress
            .get("message")
            .map(js::to_string_js)
            .unwrap_or_else(|| "undefined".to_string());
        logger.info(
            "WebServer",
            &format!("[钱包分析] {task_for_log}: {pct}% - {msg}"),
        );
        if progress.get("status").and_then(Value::as_str) == Some("completed") {
            let stats = progress
                .get("stats")
                .map(js::to_string_js)
                .unwrap_or_default();
            logger.info(
                "WebServer",
                &format!("[钱包分析] {task_for_log} 完成 stats={stats}"),
            );
        }
    });
    svc.start_generate_profiles(task_id.clone(), Some(on_progress));
    super::ok_plain(vec![
        ("success", Value::Bool(true)),
        ("taskId", Value::String(task_id)),
    ])
}

/// `GET /api/wallet-analysis/generate-profiles/:taskId/status`.
pub fn task_status(state: &WebAppState, task_id: &str) -> Response {
    let svc = WalletAnalysisService::from_state(state);
    let task_status = svc.get_task_status(task_id);
    let is_not_found =
        task_status.get("status").and_then(Value::as_str) == Some("not_found");
    if is_not_found {
        match svc.get_stats() {
            Ok(stats) => {
                let total = stats
                    .get("totalProfiles")
                    .cloned()
                    .unwrap_or(Value::from(0));
                let mut stats_obj = Map::new();
                stats_obj.insert("totalWallets".to_string(), total);
                let data = obj_req(vec![
                    ("status", Value::String("completed".to_string())),
                    ("progress", Value::from(100)),
                    ("message", Value::String("完成".to_string())),
                    ("stats", Value::Object(stats_obj)),
                ]);
                ok_data(data)
            }
            Err(message) => fail500(state, "获取任务状态失败", &message),
        }
    } else {
        ok_data(task_status)
    }
}

/// `POST /api/wallet-analysis/generate-labels`.
pub fn generate_labels(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_guard(req, "algorithmConfig") {
        return resp;
    }
    let algorithm_config = body_val(req, "algorithmConfig");
    let svc = WalletAnalysisService::from_state(state);
    let config_opt = match algorithm_config {
        JsVal::Undefined => None,
        other => Some(other),
    };
    match svc.generate_labels(config_opt.as_ref()) {
        Ok(result) => ok_data(result),
        Err(message) => fail500(state, "生成标签失败", &message),
    }
}

/// `POST /api/wallet-analysis/sync-to-wallets`.
pub fn sync_to_wallets(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = body_default_guard(req, "mode") {
        return resp;
    }
    let mode = body_or(req, "mode", JsVal::str("upsert"));
    let svc = WalletAnalysisService::from_state(state);
    match svc.sync_to_wallets(&mode) {
        Ok(result) => ok_data(result),
        Err(message) => fail500(state, "同步失败", &message),
    }
}

/// `GET /api/wallet-analysis/profiles`.
pub fn profiles(state: &WebAppState, req: &Request) -> Response {
    let label = qv(req, "label");
    let dominant_category = qv(req, "dominant_category");
    let search = qv(req, "search");
    let page_raw = qv(req, "page");
    let limit_raw = qv(req, "limit");
    let filters = ProfileFilters {
        label,
        dominant_category,
        search,
        page: Some(parse_int_or(page_raw.as_ref(), 1.0)),
        limit: Some(parse_int_or(limit_raw.as_ref(), 50.0)),
    };
    let svc = WalletAnalysisService::from_state(state);
    match svc.get_profiles(&filters) {
        Ok(result) => ok_data(result),
        Err(message) => fail500(state, "获取钱包画像失败", &message),
    }
}

/// `GET /api/wallet-analysis/profiles/:address`.
pub fn profile_detail(state: &WebAppState, req: &Request, address: &str) -> Response {
    let blockchain = match qv(req, "blockchain") {
        Some(v) if js::truthy(&v) => v,
        _ => Value::String("bsc".to_string()),
    };
    let svc = WalletAnalysisService::from_state(state);
    match svc.get_profile(address, &blockchain) {
        Some(profile) => ok_data(profile),
        None => error_json(404, "钱包画像不存在"),
    }
}

/// `GET /api/wallet-analysis/stats`.
pub fn stats(state: &WebAppState) -> Response {
    let svc = WalletAnalysisService::from_state(state);
    match svc.get_stats() {
        Ok(result) => ok_data(result),
        Err(message) => fail500(state, "获取统计失败", &message),
    }
}
