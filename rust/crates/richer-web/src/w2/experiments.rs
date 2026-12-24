//! W2 experiment management routes: list/detail/create/update/status/delete/
//! clear-all/analyze-all/stats/blacklist statistics. DIV-M6-001 fail-closed
//! delete guards live here.

use std::collections::HashSet;
use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::db::DbError;
use crate::http::{Request, Response};
use crate::js;
use crate::repo::{self, Query};
use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::validate::{
    validate_experiment_point_types, validate_pack,
};
use richer_strategy::strategy::value::JsVal;

use super::entities::{CreateFieldsJs, Experiment, JsDate};
use super::experiment_data::js_strict_eq;
use super::stats_service::calculate_experiment_stats;

const PROBE_TABLES: [(&str, &str); 14] = [
    ("strategy_signals", "experiment_id"),
    ("trades", "experiment_id"),
    ("experiment_tokens", "experiment_id"),
    ("portfolio_snapshots", "experiment_id"),
    ("token_monitoring_pool", "experiment_id"),
    ("narrative_analysis_rounds", "experiment_id"),
    ("experiment_events", "experiment_id"),
    ("token_holders", "experiment_id"),
    ("early_participant_trades", "experiment_id"),
    ("experiment_time_series_data", "experiment_id"),
    ("token_position_analyses", "experiment_id"),
    ("manual_trade_requests", "experiment_id"),
    ("wss_price_ticks", "experiment_id"),
    ("cheat_detection", "source_experiment_id"),
];

fn log_error(state: &WebAppState, msg: &str) {
    state.logger.error("WebServer", msg);
}

/// Propagate a checked JS ToPrimitive failure as the route outer-catch 500
/// (`Cannot convert object to primitive value`) before any further work.
macro_rules! w2_checked {
    ($expr:expr) => {
        match $expr {
            Ok(v) => v,
            Err(msg) => return super::error_json(500, &msg),
        }
    };
}

// ───────────────────────── ExperimentFactory ─────────────────────────

pub fn load_experiment(
    state: &WebAppState,
    id: &str,
) -> Result<Option<Experiment>, DbError> {
    let q = Query::select("experiments", "*").eq_str("id", id).single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) => Ok(Some(Experiment::from_db_row(&row, state.clock.now_ms()))),
            None => Ok(None),
        },
        Err(err) => {
            if err.code.as_deref() == Some("PGRST116") {
                Ok(None)
            } else {
                Err(err)
            }
        }
    }
}

/// `ExperimentFactory.load(id)` with a raw JSON value filter (JS `.eq` wire
/// semantics: object / non-string values are passed through as recorded, not
/// string-coerced before the query).
fn load_experiment_by_value(
    state: &WebAppState,
    id_value: &Value,
) -> Result<Option<Experiment>, DbError> {
    let q = Query::select("experiments", "*")
        .eq("id", id_value.clone())
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(row) => Ok(Some(Experiment::from_db_row(&row, state.clock.now_ms()))),
            None => Ok(None),
        },
        Err(err) => {
            if err.code.as_deref() == Some("PGRST116") {
                Ok(None)
            } else {
                Err(err)
            }
        }
    }
}

fn save_experiment(state: &WebAppState, exp: &mut Experiment) -> bool {
    let db_data = exp.to_database_format();
    let q = Query::upsert("experiments", db_data)
        .select_after("*")
        .single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(mut resp) => {
            if let Some(row) = resp.rows.pop() {
                if let Some(v) = row.get("created_at") {
                    exp.created_at = js_date_from_unconditional(Some(v));
                } else {
                    exp.created_at = JsDate::Invalid;
                }
                if let Some(v) = row.get("started_at") {
                    exp.started_at = js_date_from_unconditional(Some(v));
                } else {
                    exp.started_at = JsDate::Invalid;
                }
                if let Some(v) = row.get("stopped_at") {
                    if js::truthy(v) {
                        let ms = js::date_get_time(Some(v));
                        exp.stopped_at = if ms.is_nan() {
                            JsDate::Invalid
                        } else {
                            JsDate::Valid(ms)
                        };
                    }
                }
            }
            true
        }
        Err(err) => {
            log_error(state, &format!("❌ 保存实验失败: {}", err.message));
            false
        }
    }
}

fn js_date_from_unconditional(v: Option<&Value>) -> JsDate {
    let ms = match v {
        None => f64::NAN,
        Some(Value::Null) => 0.0,
        Some(x) => js::date_get_time(Some(x)),
    };
    if ms.is_nan() {
        JsDate::Invalid
    } else {
        JsDate::Valid(ms)
    }
}

pub fn create_from_config(
    state: &WebAppState,
    config: &Value,
    trading_mode: Option<&Value>,
) -> Result<Experiment, String> {
    let now_ms = state.clock.now_ms();
    let id = state.ids.uuid_v4();
    let mut exp = Experiment::from_config_at(config, trading_mode, now_ms, id)?;
    let errors = exp.validate();
    if !errors.is_empty() {
        return Err(format!("实验数据验证失败: {}", errors.join(", ")));
    }
    let _ = save_experiment(state, &mut exp);
    Ok(exp)
}

/// `createFromConfig` with raw JS value-model fields (route path): preserves
/// `1e400` → `Infinity` truthiness/String coercion inside `fromConfig` and
/// `validate()` while stored/response values follow JSON.stringify (null).
pub fn create_from_config_js(
    state: &WebAppState,
    config: &Value,
    fields: &CreateFieldsJs<'_>,
) -> Result<Experiment, String> {
    let now_ms = state.clock.now_ms();
    let id = state.ids.uuid_v4();
    let mut exp = Experiment::from_config_at_js(config, fields, now_ms, id)?;
    let trading_mode_truthy = fields.trading_mode.map(js::truthy_js).unwrap_or(false);
    // fromConfig's `||` fallbacks guarantee truthy experimentName / klineType.
    let errors = exp.validate_with_js_truthiness(true, trading_mode_truthy, true);
    if !errors.is_empty() {
        return Err(format!("实验数据验证失败: {}", errors.join(", ")));
    }
    let _ = save_experiment(state, &mut exp);
    Ok(exp)
}

pub(crate) fn factory_list(
    state: &WebAppState,
    filters: Option<&Value>,
    limit: Option<f64>,
    offset: Option<f64>,
) -> Vec<Experiment> {
    let mut q = Query::select("experiments", "*")
        .order("created_at", false)
        .order("id", true);
    if let Some(f) = filters {
        if let Some(st) = js::prop(Some(f), "status") {
            if js::truthy(st) {
                q = q.eq("status", st.clone());
            }
        }
        if let Some(tm) = js::prop(Some(f), "tradingMode") {
            if js::truthy(tm) {
                q = q.eq("trading_mode", tm.clone());
            }
        }
        if let Some(bc) = js::prop(Some(f), "blockchain") {
            if js::truthy(bc) {
                q = q.eq("blockchain", bc.clone());
            }
        }
    }
    if let Some(l) = limit {
        if l != 0.0 && !l.is_nan() {
            q = q.limit(l as i64);
        }
    }
    if let Some(o) = offset {
        if o != 0.0 && !o.is_nan() {
            let lim = match limit {
                Some(l) if l != 0.0 => l,
                _ => 50.0,
            };
            q = q.range(o as i64, o as i64 + lim as i64 - 1);
        }
    }
    match repo::rows(state.db.as_ref(), q) {
        Ok(rows) => rows
            .iter()
            .map(|r| Experiment::from_db_row(r, state.clock.now_ms()))
            .collect(),
        Err(_) => Vec::new(),
    }
}

fn factory_exists(state: &WebAppState, id: &str) -> bool {
    let q = Query::select("experiments", "id").eq_str("id", id).single();
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => true,
        Err(_) => false,
    }
}

fn factory_get_stats(state: &WebAppState) -> Value {
    let q = Query::select("experiments", "status, trading_mode, blockchain, created_at");
    match repo::rows(state.db.as_ref(), q) {
        Ok(rows) => {
            let mut by_status = Map::new();
            let mut by_mode = Map::new();
            let mut by_blockchain = Map::new();
            for exp in &rows {
                let get_key = |k: &str| -> String {
                    match exp.get(k) {
                        Some(v) => js::to_string_js(v),
                        None => "undefined".to_string(),
                    }
                };
                let cur = by_status
                    .get(&get_key("status"))
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                by_status.insert(get_key("status"), Value::from(cur + 1));
                let mode_key = get_key("trading_mode");
                let cur = by_mode.get(&mode_key).and_then(Value::as_i64).unwrap_or(0);
                by_mode.insert(mode_key, Value::from(cur + 1));
                let bc_key = get_key("blockchain");
                let cur = by_blockchain.get(&bc_key).and_then(Value::as_i64).unwrap_or(0);
                by_blockchain.insert(bc_key, Value::from(cur + 1));
            }
            let start = rows.len().saturating_sub(10);
            let recent: Vec<Value> = rows[start..].to_vec();
            super::obj_req(vec![
                ("total", Value::from(rows.len())),
                ("by_status", Value::Object(by_status)),
                ("by_mode", Value::Object(by_mode)),
                ("by_blockchain", Value::Object(by_blockchain)),
                ("recent", Value::Array(recent)),
            ])
        }
        Err(_) => super::obj_req(vec![
            ("total", Value::from(0)),
            ("by_status", Value::Object(Map::new())),
            ("by_mode", Value::Object(Map::new())),
            ("by_blockchain", Value::Object(Map::new())),
            ("recent", Value::Array(Vec::new())),
        ]),
    }
}

// ───────────────────────── routes ─────────────────────────

pub fn list_experiments(state: &WebAppState, req: &Request) -> Response {
    let limit_raw = js::js_parse_int(super::qv(req, "limit").as_ref(), None);
    let limit = if limit_raw.is_nan() || limit_raw == 0.0 {
        50.0
    } else {
        limit_raw
    };
    let limit = limit.max(1.0).min(500.0);
    let offset_raw = js::js_parse_int(super::qv(req, "offset").as_ref(), None);
    let offset = if offset_raw.is_nan() || offset_raw == 0.0 {
        0.0
    } else {
        offset_raw
    }
    .max(0.0);
    let status = super::qv(req, "status");
    let mode = match super::qv(req, "mode") {
        Some(v) if js::truthy(&v) => Some(v),
        _ => super::qv(req, "tradingMode"),
    };
    let blockchain = super::qv(req, "blockchain");
    let virtual_exp_id = super::qv(req, "virtualExpId");

    let mut q = Query::select_count("experiments", "*")
        .order("created_at", false)
        .order("id", true);
    if let Some(v) = &status {
        if js::truthy(v) {
            q = q.eq("status", v.clone());
        }
    }
    if let Some(v) = &mode {
        if js::truthy(v) {
            q = q.eq("trading_mode", v.clone());
        }
    }
    if let Some(v) = &blockchain {
        if js::truthy(v) {
            q = q.eq("blockchain", v.clone());
        }
    }
    if let Some(v) = &virtual_exp_id {
        if js::truthy(v) {
            let target = js::to_string_js(v);
            let ok = !target.is_empty()
                && target
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            if !ok {
                return super::error_json(500, "非法的 virtualExpId 参数");
            }
            q = q.or_expr(&format!(
                "id.eq.{target},and(trading_mode.eq.backtest,config->backtest->>sourceExperimentId.eq.{target})"
            ));
        }
    }
    q = q.range(offset as i64, offset as i64 + limit as i64 - 1);
    match repo::exec(state.db.as_ref(), q) {
        Ok(resp) => {
            let experiments: Vec<Value> = resp
                .rows
                .iter()
                .map(|r| Experiment::from_db_row(r, state.clock.now_ms()).to_json(state.clock.now_ms()))
                .collect();
            let count = experiments.len();
            let total = resp.count.unwrap_or(0);
            let obj = super::obj_req(vec![
                ("success", Value::Bool(true)),
                ("data", Value::Array(experiments)),
                ("count", Value::from(count)),
                ("total", Value::from(total)),
                ("limit", js::js_num_value(limit)),
                ("offset", js::js_num_value(offset)),
            ]);
            super::json_response(200, &obj)
        }
        Err(err) => super::error_json(500, &err.message),
    }
}

pub fn get_experiment(state: &WebAppState, id: &str) -> Response {
    match load_experiment(state, id) {
        Ok(Some(exp)) => super::ok_data(exp.to_json(state.clock.now_ms())),
        Ok(None) => super::error_json(404, "实验不存在"),
        Err(err) => super::error_json(500, &err.message),
    }
}

fn js_int_in_range(v: &JsVal, lo: f64, hi: f64) -> bool {
    match v {
        JsVal::Number(x) => x.is_finite() && x.fract() == 0.0 && *x >= lo && *x <= hi,
        _ => false,
    }
}

fn js_obj_entries(v: &JsVal) -> Option<&[(String, JsVal)]> {
    match v {
        JsVal::Object(entries) => Some(entries.as_slice()),
        _ => None,
    }
}

fn js_obj_get<'a>(entries: &'a [(String, JsVal)], key: &str) -> Option<&'a JsVal> {
    entries.iter().find(|(k, _)| k == key).map(|(_, v)| v)
}

fn section_shape_error(key: &str) -> Response {
    super::error_json(400, &format!("{key} 段形状非法（须为对象）"))
}

pub fn create_experiment(state: &WebAppState, req: &Request) -> Response {
    if let Some(resp) = super::destructure_guard(req, "experiment_name") {
        return resp;
    }
    let get = |k: &str| super::body_prop(req, k);
    let experiment_name = get("experiment_name");
    let experiment_description = get("experiment_description");
    let trading_mode = get("trading_mode");
    let kline_type = get("kline_type");
    let platform = get("platform");
    let initial_balance = get("initial_balance");
    let strategy = get("strategy");
    let virtual_obj = get("virtual");
    let backtest = get("backtest");
    let wallet = get("wallet");
    let reserve_native = get("reserveNative");
    let max_position_tokens = get("maxPositionTokens");
    let stop_loss = get("stopLoss");
    let tpa_gate = get("tpaGate");
    let fourmeme_ws = get("fourmemeWs");
    let flap_ws = get("flapWs");
    let point_types = get("pointTypes");

    // 1. platform validation (B6: gang 400 fail-fast before any DB/crypto work).
    let resolved_platform = match &platform {
        Some(v) if js::truthy_js(v) => v.clone(),
        _ => JsVal::String("fourmeme".to_string()),
    };
    if matches!(&resolved_platform, JsVal::String(s) if s == "gang") {
        return super::error_json(
            400,
            "platform=gang 已停用且不在 Gate 0 迁移范围（可选 fourmeme / flap / both）",
        );
    }
    let platform_ok = matches!(&resolved_platform, JsVal::String(s)
        if s == "fourmeme" || s == "flap" || s == "both");
    if !platform_ok {
        let platform_disp = w2_checked!(resolved_platform.js_to_string_checked());
        return super::error_json(
            400,
            &format!(
                "不支持的 platform: {}（可选 fourmeme / flap / both）",
                platform_disp
            ),
        );
    }

    // 2. base config (JSON.stringify semantics at the config/DB boundary)
    let mut config = Map::new();
    if let Some(v) = &experiment_name {
        config.insert(
            "name".to_string(),
            js::jsval_to_value(v).unwrap_or(Value::Null),
        );
    }
    if let Some(v) = &experiment_description {
        config.insert(
            "description".to_string(),
            js::jsval_to_value(v).unwrap_or(Value::Null),
        );
    }
    config.insert("blockchain".to_string(), Value::String("bsc".to_string()));
    config.insert(
        "platform".to_string(),
        js::jsval_to_value(&resolved_platform).unwrap_or(Value::Null),
    );
    let kline_cfg = match &kline_type {
        Some(v) if js::truthy_js(v) => js::jsval_to_value(v).unwrap_or(Value::Null),
        _ => Value::String("1m".to_string()),
    };
    config.insert("kline_type".to_string(), kline_cfg);

    let strategy_trade_amount = |strategy: &Option<JsVal>| -> Result<Value, String> {
        match js::prop_js(strategy.as_ref(), "tradeAmount") {
            Some(v) => Ok(js::js_num_value(js::js_parse_float_js_checked(Some(v))?)),
            None => Ok(Value::from(0.1)),
        }
    };
    let virtual_initial =
        |virtual_obj: &Option<JsVal>, initial_balance: &Option<JsVal>| -> Result<Value, String> {
            if let Some(v) = js::prop_js(virtual_obj.as_ref(), "initialBalance") {
                if js::truthy_js(v) {
                    return Ok(js::jsval_to_value(v).unwrap_or(Value::Null));
                }
            }
            let parsed = js::js_parse_float_js_checked(initial_balance.as_ref())?;
            if parsed.is_nan() || parsed == 0.0 {
                Ok(Value::from(100))
            } else {
                Ok(js::js_num_value(parsed))
            }
        };

    let tm_is = |name: &str| matches!(&trading_mode, Some(JsVal::String(s)) if s == name);

    if tm_is("virtual") {
        let init = w2_checked!(virtual_initial(&virtual_obj, &initial_balance));
        let trade = w2_checked!(strategy_trade_amount(&strategy));
        let virt = super::obj_req(vec![
            ("initialBalance", init),
            ("tradeAmount", trade),
        ]);
        config.insert("virtual".to_string(), virt);
    } else if tm_is("backtest") {
        let bt_initial = w2_checked!(virtual_initial(&backtest, &initial_balance));
        let mut backtest_config = Map::new();
        backtest_config.insert("initialBalance".to_string(), bt_initial);
        let bt = &backtest;
        let source_id = js::prop_js(bt.as_ref(), "sourceExperimentId").cloned();
        let case_id = js::prop_js(bt.as_ref(), "caseCollectionId").cloned();
        if source_id.as_ref().map(js::truthy_js).unwrap_or(false) {
            backtest_config.insert(
                "sourceExperimentId".to_string(),
                source_id
                    .as_ref()
                    .and_then(js::jsval_to_value)
                    .unwrap_or(Value::Null),
            );
        } else if case_id.as_ref().map(js::truthy_js).unwrap_or(false) {
            let case_id_js = match case_id.as_ref() {
                Some(v) => v,
                None => &JsVal::Null,
            };
            let detail = match crate::w4::service::get_detail_compat_js(state, case_id_js) {
                Ok(d) => d,
                Err(msg) => {
                    return super::error_json(400, &format!("Case 集合不可用: {msg}"));
                }
            };
            let tokens = match detail.get("tokens").and_then(Value::as_array) {
                Some(t) if !t.is_empty() => t.clone(),
                _ => {
                    return super::error_json(
                        400,
                        "Case 集合为空（先在集合页添加代币）",
                    );
                }
            };
            let not_synced: Vec<&Value> = tokens
                .iter()
                .filter(|t| {
                    !matches!(js::prop(Some(t), "sync_state"), Some(Value::String(s)) if s == "synced")
                })
                .collect();
            let allow_partial = matches!(
                js::prop_js(bt.as_ref(), "allowPartialCaseSync"),
                Some(JsVal::Bool(true))
            );
            if !allow_partial && !not_synced.is_empty() {
                let sample: Vec<String> = not_synced
                    .iter()
                    .take(5)
                    .map(|t| js::to_string_opt(js::prop(Some(t), "token_address")))
                    .collect();
                let ellipsis = if not_synced.len() > 5 { " …" } else { "" };
                return super::error_json(
                    400,
                    &format!(
                        "Case 集合含 {} 个未同步成员（{}{}）——回测将缺该部分数据；确认接受请显式配 backtest.allowPartialCaseSync=true",
                        not_synced.len(),
                        sample.join(", "),
                        ellipsis
                    ),
                );
            }
            backtest_config.insert(
                "caseCollectionId".to_string(),
                case_id
                    .as_ref()
                    .and_then(js::jsval_to_value)
                    .unwrap_or(Value::Null),
            );
            if matches!(
                js::prop_js(bt.as_ref(), "ignoreLaunchPriceBnb"),
                Some(JsVal::Bool(true))
            ) {
                backtest_config.insert("ignoreLaunchPriceBnb".to_string(), Value::Bool(true));
            }
            let start_raw = js::prop_js(bt.as_ref(), "startTime").cloned();
            let end_raw = js::prop_js(bt.as_ref(), "endTime").cloned();
            let start_ms = match &start_raw {
                Some(v) if js::truthy_js(v) => w2_checked!(js::date_get_time_js_checked(Some(v))),
                _ => f64::NAN,
            };
            let end_ms = match &end_raw {
                Some(v) if js::truthy_js(v) => w2_checked!(js::date_get_time_js_checked(Some(v))),
                _ => f64::NAN,
            };
            let mut case_start: Option<f64> = if start_ms.is_finite() { Some(start_ms) } else { None };
            let mut case_end: Option<f64> = if end_ms.is_finite() { Some(end_ms) } else { None };
            // JS: caseStartMs = backtest?.startTime ? new Date(...).getTime() : null;
            // Number.isFinite(null) is false; only finite values write ISO.
            let case_start_raw: Option<f64> = if start_raw.as_ref().map(js::truthy_js).unwrap_or(false) {
                Some(start_ms)
            } else {
                None
            };
            let case_end_raw: Option<f64> = if end_raw.as_ref().map(js::truthy_js).unwrap_or(false) {
                Some(end_ms)
            } else {
                None
            };
            if let Some(ms) = case_start_raw {
                if ms.is_finite() {
                    backtest_config.insert(
                        "startTime".to_string(),
                        js::iso_or_null(ms),
                    );
                    case_start = Some(ms);
                }
            }
            if let Some(ms) = case_end_raw {
                if ms.is_finite() {
                    backtest_config.insert("endTime".to_string(), js::iso_or_null(ms));
                    case_end = Some(ms);
                }
            }
            let has_both = backtest_config.contains_key("startTime")
                && backtest_config.contains_key("endTime");
            if has_both {
                if let (Some(s), Some(e)) = (case_start, case_end) {
                    if s >= e {
                        return super::error_json(400, "backtest.startTime 必须早于 endTime");
                    }
                }
            }
            config.insert("platform".to_string(), Value::String("both".to_string()));
        } else {
            let start_raw = js::prop_js(bt.as_ref(), "startTime").cloned();
            let end_raw = js::prop_js(bt.as_ref(), "endTime").cloned();
            let start_ms = match &start_raw {
                Some(v) if js::truthy_js(v) => w2_checked!(js::date_get_time_js_checked(Some(v))),
                _ => f64::NAN,
            };
            let end_ms = match &end_raw {
                Some(v) if js::truthy_js(v) => w2_checked!(js::date_get_time_js_checked(Some(v))),
                _ => f64::NAN,
            };
            if !start_ms.is_finite() || !end_ms.is_finite() {
                return super::error_json(
                    400,
                    "回测实验缺少数据时间范围（backtest.startTime / backtest.endTime 二者必填）",
                );
            }
            if start_ms >= end_ms {
                return super::error_json(400, "backtest.startTime 必须早于 endTime");
            }
            backtest_config.insert("startTime".to_string(), js::iso_or_null(start_ms));
            backtest_config.insert("endTime".to_string(), js::iso_or_null(end_ms));
        }
        config.insert("backtest".to_string(), Value::Object(backtest_config));
    } else if tm_is("live") {
        let wallet_ref = wallet.as_ref();
        let executor_id = js::prop_js(wallet_ref, "executorId").cloned();
        let reuse_id = js::prop_js(wallet_ref, "reuseExperimentId").cloned();
        let wallet_private_key = js::prop_js(wallet_ref, "privateKey").cloned();
        let wallet_address = js::prop_js(wallet_ref, "address").cloned();
        if executor_id.as_ref().map(js::truthy_js).unwrap_or(false) {
            let eid_val = executor_id.unwrap_or(JsVal::Null);
            let eid = js::jsval_to_value(&eid_val).unwrap_or(Value::Null);
            let q = Query::select("executors", "name, address, blockchain, reserve_native")
                .eq("id", eid.clone())
                .single();
            let row = match repo::exec(state.db.as_ref(), q) {
                Ok(mut resp) => resp.rows.pop(),
                Err(_) => None,
            };
            let executor = match row {
                Some(r) if js::truthy(&r) => r,
                _ => {
                    // JS error template `${wallet.executorId}` invokes ToPrimitive
                    // after the (object-filtered) executors select returned no row.
                    let eid_str = w2_checked!(eid_val.js_to_string_checked());
                    return super::error_json(400, &format!("执行器不存在: {eid_str}"));
                }
            };
            let blockchain = executor.get("blockchain").cloned().unwrap_or(Value::Null);
            if !matches!(&blockchain, Value::String(s) if s == "bsc") {
                return super::error_json(
                    400,
                    &format!(
                        "执行器区块链不符: {}（BSC-only）",
                        js::to_string_js(&blockchain)
                    ),
                );
            }
            if let Some(wa) = &wallet_address {
                if js::truthy_js(wa) {
                    let sub = match wa {
                        JsVal::String(s) => s.to_lowercase(),
                        _ => {
                            return super::error_json(
                                500,
                                "wallet.address.toLowerCase is not a function",
                            );
                        }
                    };
                    let exec_addr = executor.get("address").cloned().unwrap_or(Value::Null);
                    let exec_lower = match &exec_addr {
                        Value::String(s) => s.to_lowercase(),
                        Value::Null => {
                            return super::error_json(
                                500,
                                "Cannot read properties of undefined (reading 'toLowerCase')",
                            );
                        }
                        _ => {
                            return super::error_json(
                                500,
                                "executor.address.toLowerCase is not a function",
                            );
                        }
                    };
                    if sub != exec_lower {
                        let wa_str = match wa {
                            JsVal::String(s) => s.clone(),
                            _ => String::new(),
                        };
                        return super::error_json(
                            400,
                            &format!(
                                "执行器地址不匹配: 表 {} ≠ 提交 {}",
                                js::to_string_js(&exec_addr),
                                wa_str
                            ),
                        );
                    }
                }
            }
            config.insert(
                "wallet".to_string(),
                super::obj_req(vec![
                    ("executorId", eid),
                    (
                        "address",
                        executor.get("address").cloned().unwrap_or(Value::Null),
                    ),
                ]),
            );
        } else if reuse_id.as_ref().map(js::truthy_js).unwrap_or(false) {
            let rid = reuse_id.unwrap_or(JsVal::Null);
            let rid_value = js::jsval_to_value(&rid).unwrap_or(Value::Null);
            let source_exp = match load_experiment_by_value(state, &rid_value) {
                Ok(x) => x,
                Err(err) => return super::error_json(500, &err.message),
            };
            let source_wallet = source_exp
                .as_ref()
                .and_then(|e| js::prop(Some(&e.config), "wallet"))
                .cloned();
            let sw_pk = js::prop(source_wallet.as_ref(), "privateKey").cloned();
            let sw_addr = js::prop(source_wallet.as_ref(), "address").cloned();
            if !sw_pk.as_ref().map(js::truthy).unwrap_or(false)
                || !sw_addr.as_ref().map(js::truthy).unwrap_or(false)
            {
                let rid_str = w2_checked!(rid.js_to_string_checked());
                return super::error_json(
                    400,
                    &format!("源实验 {} 无钱包配置，无法复用", rid_str),
                );
            }
            let sw_addr_val = sw_addr.unwrap_or(Value::Null);
            if let Some(wa) = &wallet_address {
                if js::truthy_js(wa) {
                    let sub = match wa {
                        JsVal::String(s) => s.to_lowercase(),
                        _ => {
                            return super::error_json(
                                500,
                                "wallet.address.toLowerCase is not a function",
                            );
                        }
                    };
                    let src_lower = match &sw_addr_val {
                        Value::String(s) => s.to_lowercase(),
                        _ => {
                            return super::error_json(
                                500,
                                "sourceWallet.address.toLowerCase is not a function",
                            );
                        }
                    };
                    if sub != src_lower {
                        let wa_str = match wa {
                            JsVal::String(s) => s.clone(),
                            _ => String::new(),
                        };
                        return super::error_json(
                            400,
                            &format!(
                                "复用钱包地址不匹配：源实验 {} ≠ 提交 {}",
                                js::to_string_js(&sw_addr_val),
                                wa_str
                            ),
                        );
                    }
                }
            }
            config.insert(
                "wallet".to_string(),
                super::obj_req(vec![
                    ("address", sw_addr_val),
                    ("privateKey", sw_pk.unwrap_or(Value::Null)),
                ]),
            );
        } else if wallet_private_key.as_ref().map(js::truthy_js).unwrap_or(false) {
            let pk_val = wallet_private_key.unwrap_or(JsVal::Null);
            let pk_str = match &pk_val {
                JsVal::String(s) => s.clone(),
                // Node cipher.update(non-string) throws inside CryptoUtils.encrypt →
                // external error is always `数据加密失败`.
                _ => return super::error_json(500, "数据加密失败"),
            };
            let cipher = match state.crypto.encrypt(&pk_str) {
                Ok(c) => c,
                Err(msg) => return super::error_json(500, &msg),
            };
            let mut w = Map::new();
            if let Some(a) = &wallet_address {
                w.insert(
                    "address".to_string(),
                    js::jsval_to_value(a).unwrap_or(Value::Null),
                );
            }
            w.insert("privateKey".to_string(), Value::String(cipher));
            config.insert("wallet".to_string(), Value::Object(w));
        } else {
            return super::error_json(
                400,
                "实盘交易需要选择执行器（或提供钱包私钥/复用历史钱包）",
            );
        }

        let live_section = if matches!(&resolved_platform, JsVal::String(s) if s == "flap") {
            "flapWs"
        } else {
            "fourmemeWs"
        };
        let live_defaults = js::prop(Some(&state.default_config), live_section)
            .and_then(|sec| js::prop(Some(sec), "live"))
            .cloned()
            .unwrap_or_else(|| Value::Object(Map::new()));
        let default_or = |key: &str, fallback: Value| -> Value {
            match js::prop(Some(&live_defaults), key) {
                Some(Value::Null) | None => fallback,
                Some(v) => v.clone(),
            }
        };
        let reserve_native_val = match &reserve_native {
            Some(v) => {
                let parsed = w2_checked!(js::js_parse_float_js_checked(Some(v)));
                js::js_num_value(parsed)
            }
            None => default_or("reserveNative", Value::from(0.01)),
        };
        let strategy_live = js::prop_js(strategy.as_ref(), "live");
        let slippage = match js::prop_js(strategy_live, "slippageTolerance") {
            None | Some(JsVal::Null) | Some(JsVal::Undefined) => {
                default_or("slippageTolerance", Value::from(20))
            }
            Some(v) => js::jsval_to_value(v).unwrap_or(Value::Null),
        };
        let max_gas = match js::prop_js(strategy_live, "maxGasPrice") {
            None | Some(JsVal::Null) | Some(JsVal::Undefined) => {
                default_or("maxGasPrice", Value::from(10))
            }
            Some(v) => js::jsval_to_value(v).unwrap_or(Value::Null),
        };
        let max_pos = match &max_position_tokens {
            Some(v) => {
                let parsed = w2_checked!(js::js_parse_int_js_checked(Some(v), Some(10.0)));
                if parsed.is_nan() || parsed == 0.0 {
                    Value::from(0)
                } else {
                    js::js_num_value(parsed)
                }
            }
            None => Value::from(0),
        };
        let live_params = super::obj_req(vec![
            ("reserveNative", reserve_native_val),
            ("slippageTolerance", slippage),
            ("maxGasPrice", max_gas),
            ("maxPositionTokens", max_pos),
        ]);
        config.insert(
            live_section.to_string(),
            super::obj_req(vec![("live", live_params)]),
        );
    } else {
        let parsed = w2_checked!(js::js_parse_float_js_checked(initial_balance.as_ref()));
        let init = if parsed.is_nan() || parsed == 0.0 {
            Value::from(100)
        } else {
            js::js_num_value(parsed)
        };
        let trade = w2_checked!(strategy_trade_amount(&strategy));
        let virt = super::obj_req(vec![
            ("initialBalance", init),
            ("tradeAmount", trade),
        ]);
        config.insert("virtual".to_string(), virt);
    }

    // 4. reject retired sections on presence (even null).
    let has_stall = match &req.parsed_body {
        Some(JsVal::Object(m)) => m.iter().any(|(k, _)| k == "stallClose"),
        _ => false,
    };
    let has_burst = match &req.parsed_body {
        Some(JsVal::Object(m)) => m.iter().any(|(k, _)| k == "burstCooldown"),
        _ => false,
    };
    if has_stall || has_burst {
        return super::error_json(
            400,
            "stallClose/burstCooldown 已归策略包（T202 策略库二期：断流卖出=包内 stall 卖腿〔T233〕，冷盘卖出=definition burstCooldown），实验层不再接受这两段",
        );
    }

    // 5. advanced sections (Rust contract excludes gangWs).
    let advanced: [(&str, Option<JsVal>); 4] = [
        ("stopLoss", stop_loss),
        ("tpaGate", tpa_gate),
        ("fourmemeWs", fourmeme_ws),
        ("flapWs", flap_ws),
    ];
    let mut ws_sections: Vec<(&str, JsVal)> = Vec::new();
    for (key, val) in advanced {
        let val = match val {
            None => continue,
            Some(JsVal::Null) => continue,
            Some(v) => v,
        };
        if js_obj_entries(&val).is_none() {
            return section_shape_error(key);
        }
        if key == "fourmemeWs" || key == "flapWs" {
            let mut merged: Map<String, Value> = match js::jsval_to_value(&val) {
                Some(Value::Object(m)) => m,
                _ => Map::new(),
            };
            if let Some(Value::Object(existing)) = config.get(key).cloned() {
                for (k, v) in existing {
                    merged.insert(k, v);
                }
            }
            config.insert(key.to_string(), Value::Object(merged));
            ws_sections.push((key, val));
        } else {
            config.insert(
                key.to_string(),
                js::jsval_to_value(&val).unwrap_or(Value::Null),
            );
        }
    }

    // 6. ws nested validation (fourmemeWs / flapWs only).
    for (sec, sec_js) in &ws_sections {
        let sec_map: &[(String, JsVal)] = js_obj_entries(sec_js).unwrap_or(&[]);
        if let Some(nr) = js_obj_get(sec_map, "narrativeRetry") {
            if !matches!(nr, JsVal::Null) {
                let nr_map = match js_obj_entries(nr) {
                    Some(m) => m,
                    None => {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry 段形状非法（须为对象）"),
                        );
                    }
                };
                if let Some(v) = js_obj_get(nr_map, "enabled") {
                    if !matches!(v, JsVal::Bool(_)) {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry.enabled 须为布尔"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(nr_map, "intervalMs") {
                    if !js_int_in_range(v, 1000.0, 600000.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry.intervalMs 须为整数 [1000,600000]（穿透 TTL 毫秒）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(nr_map, "maxAnalyses") {
                    if !js_int_in_range(v, 1.0, 50.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry.maxAnalyses 须为整数 [1,50]（含首析的真跑上限）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(nr_map, "windowSec") {
                    if !js_int_in_range(v, 60.0, 7200.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry.windowSec 须为整数 [60,7200]（秒；不得低于 worker retryWindowSec——拉黑先于重析翻正=误拉黑且无撤销路径）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(nr_map, "noCorpusIntervalMs") {
                    if !js_int_in_range(v, 1000.0, 600000.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry.noCorpusIntervalMs 须为整数 [1000,600000]（零语料臂补轮间隔毫秒）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(nr_map, "noCorpusMaxAnalyses") {
                    if !js_int_in_range(v, 1.0, 50.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.narrativeRetry.noCorpusMaxAnalyses 须为整数 [1,50]（零语料臂含首析的真跑上限）"),
                        );
                    }
                }
            }
        }
        if let Some(obs) = js_obj_get(sec_map, "observationSignals") {
            if !matches!(obs, JsVal::Null) {
                let obs_map = match js_obj_entries(obs) {
                    Some(m) => m,
                    None => {
                        return super::error_json(
                            400,
                            &format!("{sec}.observationSignals 段形状非法（须为对象）"),
                        );
                    }
                };
                if let Some(v) = js_obj_get(obs_map, "enabled") {
                    if !matches!(v, JsVal::Bool(_)) {
                        return super::error_json(
                            400,
                            &format!("{sec}.observationSignals.enabled 须为布尔"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(obs_map, "maxPerToken") {
                    if !js_int_in_range(v, 1.0, 10.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.observationSignals.maxPerToken 须为整数 [1,10]（每票观察行上限）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(obs_map, "intervalMs") {
                    if !js_int_in_range(v, 5000.0, 3600000.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.observationSignals.intervalMs 须为整数 [5000,3600000]（间隔补采毫秒）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(obs_map, "marketCapThreshold") {
                    if !js_int_in_range(v, 0.0, 1000000.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.observationSignals.marketCapThreshold 须为整数 [0,1000000]（USD 市值臂阈值）"),
                        );
                    }
                }
            }
        }
        if let Some(cd) = js_obj_get(sec_map, "cheatCheck") {
            if !matches!(cd, JsVal::Null) {
                let cd_map = match js_obj_entries(cd) {
                    Some(m) => m,
                    None => {
                        return super::error_json(
                            400,
                            &format!("{sec}.cheatCheck 段形状非法（须为对象）"),
                        );
                    }
                };
                if js_obj_get(cd_map, "enabled").is_some() {
                    return super::error_json(
                        400,
                        &format!("{sec}.cheatCheck.enabled 已归策略包 modules.cheatCheck（T202）——实验层不再接受该键"),
                    );
                }
                if let Some(v) = js_obj_get(cd_map, "actFrontGate") {
                    if !matches!(v, JsVal::Null) {
                        return super::error_json(
                            400,
                            &format!("{sec}.cheatCheck.actFrontGate 已归策略包 modules.actFrontGate（T202）——实验层不再接受该段"),
                        );
                    }
                }
                if let Some(gate) = js_obj_get(cd_map, "gate") {
                    if !matches!(gate, JsVal::Null) {
                        let gate_map = match js_obj_entries(gate) {
                            Some(m) => m,
                            None => {
                                return super::error_json(
                                    400,
                                    &format!("{sec}.cheatCheck.gate 段形状非法（须为对象）"),
                                );
                            }
                        };
                        if let Some(v) = js_obj_get(gate_map, "awaitMs") {
                            if !js_int_in_range(v, 1000.0, 120000.0) {
                                return super::error_json(
                                    400,
                                    &format!("{sec}.cheatCheck.gate.awaitMs 须为整数 [1000,120000]（买点竞速毫秒）"),
                                );
                            }
                        }
                        if let Some(v) = js_obj_get(gate_map, "alwaysRecheck") {
                            if !matches!(v, JsVal::Bool(_)) {
                                return super::error_json(
                                    400,
                                    &format!("{sec}.cheatCheck.gate.alwaysRecheck 须为布尔（CD389 每信号重判）"),
                                );
                            }
                        }
                    }
                }
                if let Some(v) = js_obj_get(sec_map, "buySignalCooldownMs") {
                    if !js_int_in_range(v, 0.0, 3600000.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.buySignalCooldownMs 须为整数 [0,3600000]（买信号冷却毫秒，0=关）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(sec_map, "buySignalCooldownTicks") {
                    if !js_int_in_range(v, 0.0, 10000.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.buySignalCooldownTicks 须为整数 [0,10000]（买信号冷却 tick 增量门，0=关）"),
                        );
                    }
                }
                if let Some(v) = js_obj_get(sec_map, "buySignalMaxPerToken") {
                    if !js_int_in_range(v, 0.0, 100.0) {
                        return super::error_json(
                            400,
                            &format!("{sec}.buySignalMaxPerToken 须为整数 [0,100]（每 token 买信号发射上限，0=不限）"),
                        );
                    }
                }
                if let Some(bp) = js_obj_get(sec_map, "buyPointCheck") {
                    if let Some(bp_map) = js_obj_entries(bp) {
                        if js_obj_get(bp_map, "enabled").is_some() {
                            return super::error_json(
                                400,
                                &format!("{sec}.buyPointCheck.enabled 已归策略包 modules.buyPointCheck（T202）——实验层不再接受该键"),
                            );
                        }
                        if let Some(fc) = js_obj_get(bp_map, "factorCheck") {
                            if let Some(fc_map) = js_obj_entries(fc) {
                                if js_obj_get(fc_map, "enabled").is_some() {
                                    return super::error_json(
                                        400,
                                        &format!("{sec}.buyPointCheck.factorCheck.enabled 已归策略包 modules.factorCheck（T202）——实验层不再接受该键"),
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    // 7. strategy payload
    let strategy_truthy = strategy.as_ref().map(js::truthy_js).unwrap_or(false);
    if strategy_truthy {
        let old_shape = js::prop_js(strategy.as_ref(), "buyStrategies")
            .map(js::truthy_js)
            .unwrap_or(false)
            || js::prop_js(strategy.as_ref(), "sellStrategies")
                .map(js::truthy_js)
                .unwrap_or(false)
            || matches!(
                js::prop_js(strategy.as_ref(), "libraryRefs"),
                Some(JsVal::Array(_))
            );
        if old_shape {
            return super::error_json(
                400,
                "旧内嵌策略腿形状（buyStrategies/sellStrategies/libraryRefs）已退役（T202 策略库二期）：交易策略请在策略库建/选策略包，创建页提交 strategyId",
            );
        }
    }
    if !strategy_truthy {
        return super::error_json(
            400,
            "缺少 strategy 载荷（strategy.strategyId 必填——策略库交易策略包）",
        );
    }
    let strategy_id_val = js::prop_js(strategy.as_ref(), "strategyId").cloned();
    let strategy_id = match &strategy_id_val {
        Some(JsVal::String(s)) if is_uuid(s) => s.clone(),
        _ => {
            return super::error_json(
                400,
                "strategy.strategyId 必填（策略库交易策略包 id，uuid）",
            );
        }
    };
    let lib_q = Query::select(
        "strategy_library",
        "id, name, description, definition, version, created_at, updated_at",
    )
    .eq_str("id", &strategy_id)
    .single();
    let pack_row = match repo::exec(state.db.as_ref(), lib_q) {
        Ok(mut resp) => match resp.rows.pop() {
            Some(r) => r,
            None => {
                return super::error_json(
                    400,
                    &format!(
                        "strategyId 对应策略包不存在或不可读: 策略库条目查询失败: JSON object requested, multiple (or no) rows returned"
                    ),
                );
            }
        },
        Err(err) => {
            return super::error_json(
                400,
                &format!(
                    "strategyId 对应策略包不存在或不可读: 策略库条目查询失败: {}",
                    err.message
                ),
            );
        }
    };
    let definition = pack_row.get("definition").cloned();
    let def_jsval = match &definition {
        Some(v) => JsVal::from_json_value(v),
        None => JsVal::Undefined,
    };
    let key_sets = FactorKeySets::baseline();
    let pack_check = validate_pack(&def_jsval, &key_sets);
    // B6: a JS TypeError thrown by validatePack (e.g. own `toString` object in a
    // condition field) propagates to the outer catch → 500 with JS message
    // (zero further DB); only ordinary invalid packs produce the 400 prefix.
    if let Some(t) = &pack_check.thrown {
        return super::error_json(500, t);
    }
    if !pack_check.valid {
        let pack_name = match pack_row.get("name") {
            Some(v) => js::to_string_js(v),
            None => "undefined".to_string(),
        };
        let detail = pack_check.errors.join("; ");
        return super::error_json(
            400,
            &format!(
                "策略包 {} definition 非法: {}",
                pack_name, detail
            ),
        );
    }
    config.insert("strategyId".to_string(), Value::String(strategy_id));

    if let Some(pt) = &point_types {
        if !matches!(pt, JsVal::Null) {
            let pt_check = validate_experiment_point_types(pt, Some(&def_jsval));
            if !pt_check.valid {
                let detail = match &pt_check.thrown {
                    Some(t) => t.clone(),
                    None => pt_check.errors.join("；"),
                };
                return super::error_json(
                    400,
                    &format!("pointTypes 非法：{}", detail),
                );
            }
            config.insert(
                "pointTypes".to_string(),
                js::jsval_to_value(pt).unwrap_or(Value::Null),
            );
        }
    }

    let mut sc_entries: Vec<(String, Value)> = Vec::new();
    let trade_amount_val = js::prop_js(strategy.as_ref(), "tradeAmount").cloned();
    if let Some(v) = trade_amount_val {
        if js::truthy_js(&v) {
            config.insert(
                "tradeAmount".to_string(),
                js::jsval_to_value(&v).unwrap_or(Value::Null),
            );
        }
    }
    if let Some(pm) = js::prop_js(strategy.as_ref(), "positionManagement") {
        if js::truthy_js(pm) {
            let per_card_val = js::prop_js(Some(pm), "perCardBNB");
            let per_card = w2_checked!(js::js_parse_float_js_checked(per_card_val));
            if per_card.is_finite() && per_card > 0.0 {
                config.insert(
                    "positionManagement".to_string(),
                    super::obj_req(vec![("perCardBNB", js::js_num_value(per_card))]),
                );
            }
        }
    }
    let stats_v = js::prop_js(strategy.as_ref(), "stats");
    if stats_v.map(js::truthy_js).unwrap_or(false) {
        sc_entries.push((
            "stats".to_string(),
            stats_v
                .and_then(js::jsval_to_value)
                .unwrap_or(Value::Null),
        ));
    }
    let crc_v = js::prop_js(strategy.as_ref(), "contractRiskCheck");
    if crc_v.map(js::truthy_js).unwrap_or(false) {
        sc_entries.push((
            "contractRiskCheck".to_string(),
            crc_v
                .and_then(js::jsval_to_value)
                .unwrap_or(Value::Null),
        ));
    }
    if let Some(v) = js::prop_js(strategy.as_ref(), "eventRecording") {
        sc_entries.push((
            "eventRecording".to_string(),
            js::jsval_to_value(v).unwrap_or(Value::Null),
        ));
    }
    let pbc_v = js::prop_js(strategy.as_ref(), "permanentBlockCondition");
    if pbc_v.map(js::truthy_js).unwrap_or(false) {
        sc_entries.push((
            "permanentBlockCondition".to_string(),
            pbc_v
                .and_then(js::jsval_to_value)
                .unwrap_or(Value::Null),
        ));
    }
    if !sc_entries.is_empty() {
        let mut sc = Map::new();
        for (k, v) in sc_entries {
            sc.insert(k, v);
        }
        config.insert("strategiesConfig".to_string(), Value::Object(sc));
    }

    // 8. create + save (save errors swallowed → still 200).
    let config_value = Value::Object(config);
    let create_fields = CreateFieldsJs {
        name: experiment_name.as_ref(),
        description: experiment_description.as_ref(),
        kline_type: kline_type.as_ref(),
        trading_mode: trading_mode.as_ref(),
    };
    match create_from_config_js(state, &config_value, &create_fields) {
        Ok(exp) => super::ok_data(exp.to_json(state.clock.now_ms())),
        Err(msg) => {
            log_error(state, &format!("创建实验失败: {msg}"));
            super::error_json(500, &msg)
        }
    }
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    let pattern = [8usize, 4, 4, 4, 12];
    let mut idx = 0usize;
    for (pi, seg) in pattern.iter().enumerate() {
        for _ in 0..*seg {
            if !b[idx].is_ascii_hexdigit() {
                return false;
            }
            idx += 1;
        }
        if pi < pattern.len() - 1 {
            if b[idx] != b'-' {
                return false;
            }
            idx += 1;
        }
    }
    true
}

pub fn update_experiment(state: &WebAppState, req: &Request, id: &str) -> Response {
    if let Some(resp) = super::destructure_guard(req, "experiment_name") {
        return resp;
    }
    let name = super::body_prop(req, "experiment_name").and_then(|v| js::jsval_to_value(&v));
    let desc =
        super::body_prop(req, "experiment_description").and_then(|v| js::jsval_to_value(&v));
    if !factory_exists(state, id) {
        return super::error_json(500, "实验不存在");
    }
    let now_iso = js::now_iso(state.clock.as_ref());
    let mut update = Map::new();
    update.insert("config".to_string(), Value::Null);
    update.insert("updated_at".to_string(), Value::String(now_iso));
    if let Some(v) = name {
        update.insert("experiment_name".to_string(), v);
    }
    if let Some(v) = desc {
        update.insert("experiment_description".to_string(), v);
    }
    let q = Query::update("experiments", Value::Object(update)).eq_str("id", id);
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => super::ok_true(),
        Err(err) => super::error_json(500, &err.message),
    }
}

pub fn rename_experiment(state: &WebAppState, req: &Request, id: &str) -> Response {
    if let Some(resp) = super::destructure_guard(req, "experimentName") {
        return resp;
    }
    let name = super::body_prop(req, "experimentName");
    let s = match &name {
        Some(JsVal::String(s)) if !s.is_empty() => s.clone(),
        _ => return super::error_json(400, "无效的实验名字"),
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return super::error_json(400, "实验名字不能为空");
    }
    if js::js_length(&s) > 100 {
        return super::error_json(400, "实验名字不能超过100个字符");
    }
    let q = Query::update(
        "experiments",
        super::obj_req(vec![("experiment_name", Value::String(trimmed.to_string()))]),
    )
    .eq_str("id", id);
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => super::ok_true(),
        Err(err) => super::error_json(500, &err.message),
    }
}

pub fn update_status(state: &WebAppState, req: &Request, id: &str) -> Response {
    if let Some(resp) = super::destructure_guard(req, "status") {
        return resp;
    }
    let status = super::body_prop(req, "status");
    let now_iso = js::now_iso(state.clock.as_ref());
    let mut update = Map::new();
    let status_is = |name: &str| matches!(&status, Some(JsVal::String(s)) if s == name);
    let status_value = status
        .as_ref()
        .and_then(js::jsval_to_value)
        .unwrap_or(Value::Null);
    if status.is_some() {
        update.insert("status".to_string(), status_value.clone());
    }
    if status_is("running") {
        update.insert("started_at".to_string(), Value::String(now_iso.clone()));
        update.insert("stopped_at".to_string(), Value::Null);
    }
    if status_is("completed") || status_is("failed") || status_is("stopped") {
        update.insert("stopped_at".to_string(), Value::String(now_iso.clone()));
    }
    // Ensure status / stopped_at override (same values; keeps order).
    if status.is_some() {
        update.insert("status".to_string(), status_value);
    }
    if status_is("completed") || status_is("failed") || status_is("stopped") {
        update.insert("stopped_at".to_string(), Value::String(now_iso));
    }
    let q = Query::update("experiments", Value::Object(update)).eq_str("id", id);
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => super::ok_true(),
        Err(_) => super::error_json(500, "更新状态失败"),
    }
}

pub fn delete_experiment(state: &WebAppState, id: &str) -> Response {
    // DIV-M6-001 fail-closed: 14 attribution probes in fixed order.
    let mut hit_tables: Vec<&str> = Vec::new();
    for (table, col) in PROBE_TABLES {
        let q = Query::count_head(table).eq_str(col, id);
        match repo::exec(state.db.as_ref(), q) {
            Ok(resp) => {
                if resp.count.unwrap_or(0) > 0 {
                    hit_tables.push(table);
                }
            }
            Err(err) => {
                return super::error_json(500, &err.message);
            }
        }
    }
    if !hit_tables.is_empty() {
        let msg = format!(
            "实验存在归属数据（{}），拒绝删除：绝不删有数据的实验（红线①），请只停进程并置 status=stopped 留行，是否删除须由用户裁定",
            hit_tables.join(",")
        );
        return super::error_json_with(
            409,
            &msg,
            vec![(
                "blockingTables",
                Value::Array(
                    hit_tables
                        .iter()
                        .map(|t| Value::String(t.to_string()))
                        .collect(),
                ),
            )],
        );
    }
    match load_experiment(state, id) {
        Ok(Some(exp)) => {
            if matches!(&exp.status, Value::String(s) if s == "running") {
                return super::error_json_with(
                    409,
                    "实验正在运行（status=running），拒绝删除：请先停止进程并置 status=stopped 留行",
                    vec![("blockingTables", Value::Array(Vec::new()))],
                );
            }
        }
        Ok(None) => {}
        Err(err) => return super::error_json(500, &err.message),
    }
    let q = Query::delete("experiments").eq_str("id", id);
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => super::ok_true(),
        Err(_) => super::error_json(500, "删除实验失败"),
    }
}

pub fn clear_all(state: &WebAppState) -> Response {
    let experiments = factory_list(state, None, Some(1000.0), None);
    let mut blocking_ids: Vec<Value> = Vec::new();
    let mut union_tables: Vec<&str> = Vec::new();
    for exp in &experiments {
        let id = js::to_string_js(&exp.id);
        let mut hit_tables: Vec<&str> = Vec::new();
        for (table, col) in PROBE_TABLES {
            let q = Query::count_head(table).eq_str(col, &id);
            match repo::exec(state.db.as_ref(), q) {
                Ok(resp) => {
                    if resp.count.unwrap_or(0) > 0 {
                        hit_tables.push(table);
                        if !union_tables.contains(&table) {
                            union_tables.push(table);
                        }
                    }
                }
                Err(err) => return super::error_json(500, &err.message),
            }
        }
        // load status check
        match load_experiment(state, &id) {
            Ok(Some(row)) => {
                let running = matches!(&row.status, Value::String(s) if s == "running");
                if running || !hit_tables.is_empty() {
                    blocking_ids.push(exp.id.clone());
                }
            }
            Ok(None) => {
                if !hit_tables.is_empty() {
                    blocking_ids.push(exp.id.clone());
                }
            }
            Err(err) => return super::error_json(500, &err.message),
        }
    }
    if !blocking_ids.is_empty() {
        // Preserve fixed table order for blockingTables union.
        let ordered: Vec<Value> = PROBE_TABLES
            .iter()
            .filter(|(t, _)| union_tables.contains(t))
            .map(|(t, _)| Value::String(t.to_string()))
            .collect();
        let msg = format!(
            "存在有数据的实验（{} 个），拒绝整体清空：绝不删有数据的实验（红线①）；请只停进程并置 status=stopped 留行，是否删除须由用户裁定",
            blocking_ids.len()
        );
        return super::error_json_with(
            409,
            &msg,
            vec![
                ("blockingTables", Value::Array(ordered)),
                ("blockingExperimentIds", Value::Array(blocking_ids)),
            ],
        );
    }
    let mut cleared = 0usize;
    for exp in &experiments {
        let id = js::to_string_js(&exp.id);
        let q = Query::delete("experiments").eq_str("id", &id);
        match repo::exec(state.db.as_ref(), q) {
            Ok(_) => cleared += 1,
            Err(_) => {
                return super::error_json_with(
                    500,
                    &format!("清空数据失败：删除实验 {id} 失败"),
                    vec![("cleared", Value::from(cleared))],
                );
            }
        }
    }
    let mut m = Map::new();
    m.insert("success".to_string(), Value::Bool(true));
    m.insert(
        "message".to_string(),
        Value::String(format!("已清空 {cleared} 个实验")),
    );
    super::json_response(200, &Value::Object(m))
}

pub fn analyze_all(state: &WebAppState) -> Response {
    let experiments = factory_list(state, None, Some(1000.0), Some(0.0));
    let mut processed = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    let mut details: Vec<Value> = Vec::new();
    for exp in &experiments {
        let exp_data = exp.to_json(state.clock.now_ms());
        let has_stats = exp_data
            .get("stats")
            .and_then(|s| {
                if !js::truthy(s) {
                    return None;
                }
                s.get("tokenCount")
            })
            .map(|v| js::js_number(Some(v)) > 0.0)
            .unwrap_or(false);
        if has_stats {
            skipped += 1;
            details.push(super::obj(vec![
                ("id", Some(exp.id.clone())),
                ("name", exp_data.get("experimentName").cloned()),
                ("status", Some(Value::String("skipped".to_string()))),
                ("reason", Some(Value::String("已有统计数据".to_string()))),
            ]));
            continue;
        }
        let status = exp_data.get("status").cloned().unwrap_or(Value::Null);
        if !matches!(&status, Value::String(s) if s == "stopped" || s == "completed") {
            skipped += 1;
            details.push(super::obj(vec![
                ("id", Some(exp.id.clone())),
                ("name", exp_data.get("experimentName").cloned()),
                ("status", Some(Value::String("skipped".to_string()))),
                ("reason", Some(Value::String("实验未完成".to_string()))),
            ]));
            continue;
        }
        let id = js::to_string_js(&exp.id);
        match calculate_experiment_stats(state, &id) {
            Ok(stats) => {
                let q = Query::update(
                    "experiments",
                    super::obj_req(vec![("stats", stats.clone())]),
                )
                .eq("id", exp.id.clone());
                match repo::exec(state.db.as_ref(), q) {
                    Ok(_) => {
                        processed += 1;
                        details.push(super::obj_req(vec![
                            ("id", exp.id.clone()),
                            (
                                "name",
                                exp_data
                                    .get("experimentName")
                                    .cloned()
                                    .unwrap_or(Value::Null),
                            ),
                            ("status", Value::String("success".to_string())),
                            ("stats", stats),
                        ]));
                    }
                    Err(err) => {
                        failed += 1;
                        details.push(super::obj_req(vec![
                            ("id", exp.id.clone()),
                            ("name", exp.experiment_name.clone().unwrap_or(Value::String("未知".to_string()))),
                            ("status", Value::String("failed".to_string())),
                            (
                                "error",
                                Value::String(format!("保存统计数据失败: {}", err.message)),
                            ),
                        ]));
                    }
                }
            }
            Err(err) => {
                failed += 1;
                let name = match &exp.experiment_name {
                    Some(v) if js::truthy(v) => v.clone(),
                    _ => Value::String("未知".to_string()),
                };
                details.push(super::obj_req(vec![
                    ("id", exp.id.clone()),
                    ("name", name),
                    ("status", Value::String("failed".to_string())),
                    ("error", Value::String(err)),
                ]));
            }
        }
    }
    let data = super::obj_req(vec![
        ("total", Value::from(experiments.len())),
        ("processed", Value::from(processed)),
        ("failed", Value::from(failed)),
        ("skipped", Value::from(skipped)),
        ("details", Value::Array(details)),
    ]);
    super::ok_data(data)
}

pub fn recompute_stats(state: &WebAppState, id: &str) -> Response {
    let stats = match calculate_experiment_stats(state, id) {
        Ok(s) => s,
        Err(msg) => return super::error_json(500, &msg),
    };
    let q = Query::update(
        "experiments",
        super::obj_req(vec![("stats", stats.clone())]),
    )
    .eq_str("id", id);
    match repo::exec(state.db.as_ref(), q) {
        Ok(_) => super::ok_data(stats),
        Err(err) => super::error_json(
            500,
            &format!("保存统计数据失败: {}", err.message),
        ),
    }
}

pub fn system_stats(state: &WebAppState) -> Response {
    super::ok_data(factory_get_stats(state))
}

// ───────────────────────── blacklist stats ─────────────────────────

fn experiment_chain_and_redirect(
    state: &WebAppState,
    original_id: &str,
) -> (Value, String) {
    let q = Query::select("experiments", "config, blockchain")
        .eq_str("id", original_id)
        .single();
    let row = match repo::exec(state.db.as_ref(), q) {
        Ok(mut r) => r.rows.pop(),
        Err(_) => None,
    };
    let chain = row
        .as_ref()
        .and_then(|r| r.get("blockchain"))
        .filter(|v| js::truthy(v))
        .cloned()
        .unwrap_or_else(|| Value::String("bsc".to_string()));
    let mut experiment_id = original_id.to_string();
    if let Some(src) = row
        .as_ref()
        .and_then(|r| r.get("config"))
        .and_then(|c| js::prop(Some(c), "backtest"))
        .and_then(|b| js::prop(Some(b), "sourceExperimentId"))
    {
        if js::truthy(src) {
            experiment_id = js::to_string_js(src);
        }
    }
    (chain, experiment_id)
}

/// JS `w.address.toLowerCase()` inside the holder-blacklist handler:
/// non-string addresses throw a V8 TypeError that express turns into 500.
fn lowercase_wallet_address(w: &Value) -> Result<String, String> {
    match w.get("address") {
        Some(Value::String(s)) => Ok(s.to_lowercase()),
        Some(Value::Null) => Err(
            "Cannot read properties of null (reading 'toLowerCase')".to_string(),
        ),
        None => Err(
            "Cannot read properties of undefined (reading 'toLowerCase')".to_string(),
        ),
        Some(_) => Err("w.address.toLowerCase is not a function".to_string()),
    }
}

pub fn holder_blacklist_stats(state: &WebAppState, id: &str) -> Response {
    let (chain, experiment_id) = experiment_chain_and_redirect(state, id);
    let chain_is_all = matches!(&chain, Value::String(s) if s == "all");
    let mut blacklist_set: HashSet<String> = HashSet::new();
    let mut offset = 0i64;
    loop {
        let mut q = Query::select("wallets", "address")
            .in_strs("category", &["dev", "pump_group", "negative_holder"]);
        if !chain_is_all {
            q = q.eq("chain", chain.clone());
        }
        q = q.range(offset, offset + 999);
        let rows = match repo::exec(state.db.as_ref(), q) {
            Ok(r) => r.rows,
            Err(_) => Vec::new(),
        };
        if rows.is_empty() {
            break;
        }
        for w in &rows {
            match lowercase_wallet_address(w) {
                Ok(s) => {
                    blacklist_set.insert(s);
                }
                Err(msg) => return super::error_json(500, &msg),
            }
        }
        offset += 1000;
        if rows.len() != 1000 {
            break;
        }
    }
    let mut whitelist_set: HashSet<String> = HashSet::new();
    offset = 0;
    loop {
        let mut q = Query::select("wallets", "address").eq_str("category", "good_holder");
        if !chain_is_all {
            q = q.eq("chain", chain.clone());
        }
        q = q.range(offset, offset + 999);
        let rows = match repo::exec(state.db.as_ref(), q) {
            Ok(r) => r.rows,
            Err(_) => Vec::new(),
        };
        if rows.is_empty() {
            break;
        }
        for w in &rows {
            match lowercase_wallet_address(w) {
                Ok(s) => {
                    whitelist_set.insert(s);
                }
                Err(msg) => return super::error_json(500, &msg),
            }
        }
        offset += 1000;
        if rows.len() != 1000 {
            break;
        }
    }
    struct TokenStat {
        key: Option<Value>,
        has_blacklist: bool,
        blacklisted_holders: usize,
        has_whitelist: bool,
        whitelisted_holders: usize,
        seen_blacklist: HashSet<String>,
        seen_whitelist: HashSet<String>,
    }
    let mut token_stats: Vec<TokenStat> = Vec::new();
    offset = 0;
    loop {
        let q = Query::select("token_holders", "token_address, holder_data")
            .eq_str("experiment_id", &experiment_id)
            .range(offset, offset + 999);
        let rows = match repo::exec(state.db.as_ref(), q) {
            Ok(r) => r.rows,
            Err(_) => Vec::new(),
        };
        if rows.is_empty() {
            break;
        }
        for snapshot in &rows {
            let token_key = snapshot.get("token_address").cloned();
            let idx = match token_stats
                .iter()
                .position(|s| match (&s.key, &token_key) {
                    (None, None) => true,
                    (Some(a), Some(b)) => js_strict_eq(a, b),
                    _ => false,
                }) {
                Some(i) => i,
                None => {
                    token_stats.push(TokenStat {
                        key: token_key,
                        has_blacklist: false,
                        blacklisted_holders: 0,
                        has_whitelist: false,
                        whitelisted_holders: 0,
                        seen_blacklist: HashSet::new(),
                        seen_whitelist: HashSet::new(),
                    });
                    token_stats.len() - 1
                }
            };
            let stats = &mut token_stats[idx];
            let holders = js::prop(snapshot.get("holder_data"), "holders");
            if let Some(holders) = holders {
                if js::truthy(holders) {
                    let arr = match holders.as_array() {
                        Some(a) => a.clone(),
                        None => {
                            return super::error_json(
                                500,
                                "snapshot.holder_data.holders is not iterable",
                            );
                        }
                    };
                    for holder in &arr {
                        let addr_opt = js::prop(Some(holder), "address");
                        let addr = match addr_opt {
                            Some(Value::String(s)) if !s.is_empty() => s.to_lowercase(),
                            Some(Value::String(_)) | Some(Value::Null) | None => continue,
                            Some(_) => {
                                return super::error_json(
                                    500,
                                    "holder.address.toLowerCase is not a function",
                                );
                            }
                        };
                        if blacklist_set.contains(&addr)
                            && !stats.seen_blacklist.contains(&addr)
                        {
                            stats.seen_blacklist.insert(addr.clone());
                            stats.has_blacklist = true;
                            stats.blacklisted_holders += 1;
                        }
                        if whitelist_set.contains(&addr)
                            && !stats.seen_whitelist.contains(&addr)
                        {
                            stats.seen_whitelist.insert(addr.clone());
                            stats.has_whitelist = true;
                            stats.whitelisted_holders += 1;
                        }
                    }
                }
            }
        }
        offset += 1000;
        if rows.len() != 1000 {
            break;
        }
    }
    let total_tokens = token_stats.len();
    let blacklisted: Vec<Value> = token_stats
        .iter()
        .filter(|s| s.has_blacklist)
        .map(|s| {
            let mut m = Map::new();
            if let Some(k) = &s.key {
                m.insert("token".to_string(), k.clone());
            }
            m.insert("hasBlacklist".to_string(), Value::Bool(s.has_blacklist));
            m.insert(
                "blacklistedHolders".to_string(),
                Value::from(s.blacklisted_holders),
            );
            m.insert("hasWhitelist".to_string(), Value::Bool(s.has_whitelist));
            m.insert(
                "whitelistedHolders".to_string(),
                Value::from(s.whitelisted_holders),
            );
            Value::Object(m)
        })
        .collect();
    let whitelisted: Vec<Value> = token_stats
        .iter()
        .filter(|s| s.has_whitelist)
        .map(|s| {
            let mut m = Map::new();
            if let Some(k) = &s.key {
                m.insert("token".to_string(), k.clone());
            }
            m.insert("hasBlacklist".to_string(), Value::Bool(s.has_blacklist));
            m.insert(
                "blacklistedHolders".to_string(),
                Value::from(s.blacklisted_holders),
            );
            m.insert("hasWhitelist".to_string(), Value::Bool(s.has_whitelist));
            m.insert(
                "whitelistedHolders".to_string(),
                Value::from(s.whitelisted_holders),
            );
            Value::Object(m)
        })
        .collect();
    let data = super::obj_req(vec![
        ("totalTokens", Value::from(total_tokens)),
        ("blacklistedTokens", Value::from(blacklisted.len())),
        ("blacklistedTokenList", Value::Array(blacklisted)),
        ("blacklistWalletCount", Value::from(blacklist_set.len())),
        ("whitelistedTokens", Value::from(whitelisted.len())),
        ("whitelistedTokenList", Value::Array(whitelisted)),
        ("whitelistWalletCount", Value::from(whitelist_set.len())),
    ]);
    super::ok_data(data)
}

fn js_num_gt(a: &Value, b: &Value) -> bool {
    let na = js::js_number(Some(a));
    let nb = js::js_number(Some(b));
    na > nb
}

fn value_or_zero(v: Option<&Value>) -> Value {
    match v {
        Some(x) if js::truthy(x) => x.clone(),
        _ => Value::from(0),
    }
}

pub fn early_trader_blacklist_stats(state: &WebAppState, id: &str) -> Response {
    let (chain, experiment_id) = experiment_chain_and_redirect(state, id);
    let chain_is_all = matches!(&chain, Value::String(s) if s == "all");
    struct TokenStat {
        key: Value,
        has_blacklist: bool,
        blacklisted_traders: Value,
        has_whitelist: bool,
        whitelisted_traders: Value,
        unique_participants: Value,
    }
    let mut token_stats: Vec<TokenStat> = Vec::new();
    let mut offset = 0i64;
    loop {
        let q = Query::select("strategy_signals", "token_address, metadata, action")
            .eq_str("experiment_id", &experiment_id)
            .eq_str("action", "buy")
            .range(offset, offset + 999);
        let rows = match repo::exec(state.db.as_ref(), q) {
            Ok(r) => r.rows,
            Err(_) => Vec::new(),
        };
        if rows.is_empty() {
            break;
        }
        for signal in &rows {
            let token_addr = match signal.get("token_address") {
                Some(v) if js::truthy(v) => v.clone(),
                _ => continue,
            };
            let pre = js::prop(signal.get("metadata"), "preBuyCheckFactors");
            if !pre.map(js::truthy).unwrap_or(false) {
                continue;
            }
            let pre = pre.unwrap_or(&Value::Null);
            let blacklist_count = value_or_zero(js::prop(Some(pre), "earlyTraderBlacklistCount"));
            let whitelist_count = value_or_zero(js::prop(Some(pre), "earlyTraderWhitelistCount"));
            let idx = token_stats
                .iter()
                .position(|s| js_strict_eq(&s.key, &token_addr));
            match idx {
                None => {
                    let unique =
                        value_or_zero(js::prop(Some(pre), "earlyTraderUniqueParticipants"));
                    token_stats.push(TokenStat {
                        key: token_addr,
                        has_blacklist: js_num_gt(&blacklist_count, &Value::from(0)),
                        blacklisted_traders: blacklist_count,
                        has_whitelist: js_num_gt(&whitelist_count, &Value::from(0)),
                        whitelisted_traders: whitelist_count,
                        unique_participants: unique,
                    });
                }
                Some(i) => {
                    let existing = &mut token_stats[i];
                    if js_num_gt(&blacklist_count, &existing.blacklisted_traders) {
                        existing.blacklisted_traders = blacklist_count.clone();
                        existing.has_blacklist = js_num_gt(&blacklist_count, &Value::from(0));
                    }
                    if js_num_gt(&whitelist_count, &existing.whitelisted_traders) {
                        existing.whitelisted_traders = whitelist_count.clone();
                        existing.has_whitelist = js_num_gt(&whitelist_count, &Value::from(0));
                    }
                }
            }
        }
        offset += 1000;
        if rows.len() != 1000 {
            break;
        }
    }
    // wallet count probes (count exact head; errors swallowed → 0)
    let mut bq = Query::count_head("wallets")
        .in_strs("category", &["dev", "pump_group", "negative_holder"]);
    if !chain_is_all {
        bq = bq.eq("chain", chain.clone());
    }
    let blacklist_wallet_count = match repo::exec(state.db.as_ref(), bq) {
        Ok(r) => r.count.unwrap_or(0),
        Err(_) => 0,
    };
    let mut wq = Query::count_head("wallets").eq_str("category", "good_holder");
    if !chain_is_all {
        wq = wq.eq("chain", chain.clone());
    }
    let whitelist_wallet_count = match repo::exec(state.db.as_ref(), wq) {
        Ok(r) => r.count.unwrap_or(0),
        Err(_) => 0,
    };
    let shape = |s: &TokenStat| -> Value {
        super::obj_req(vec![
            ("token", s.key.clone()),
            ("hasBlacklist", Value::Bool(s.has_blacklist)),
            ("blacklistedTraders", s.blacklisted_traders.clone()),
            ("hasWhitelist", Value::Bool(s.has_whitelist)),
            ("whitelistedTraders", s.whitelisted_traders.clone()),
            ("uniqueParticipants", s.unique_participants.clone()),
        ])
    };
    let blacklisted: Vec<Value> = token_stats
        .iter()
        .filter(|s| s.has_blacklist)
        .map(shape)
        .collect();
    let whitelisted: Vec<Value> = token_stats
        .iter()
        .filter(|s| s.has_whitelist)
        .map(shape)
        .collect();
    let data = super::obj_req(vec![
        ("totalTokens", Value::from(token_stats.len())),
        ("blacklistedTokens", Value::from(blacklisted.len())),
        ("blacklistedTokenList", Value::Array(blacklisted)),
        ("blacklistWalletCount", Value::from(blacklist_wallet_count)),
        ("whitelistedTokens", Value::from(whitelisted.len())),
        ("whitelistedTokenList", Value::Array(whitelisted)),
        ("whitelistWalletCount", Value::from(whitelist_wallet_count)),
    ]);
    super::ok_data(data)
}
