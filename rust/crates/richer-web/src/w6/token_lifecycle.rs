//! `GET /api/experiment/:id/token-lifecycle` — 代币生命周期分类段读取（只读派生表）。
//!
//! 按实验取最新一次分类 run（`token_lifecycle_runs`，created_at 倒序），返回该
//! token 的连续类别段（`token_lifecycle_segments`，按 start_block 升序），形状与
//! 信号页「代币生命周期类别」图一致（可用 `from`/`to` 粗筛时间窗）。

use serde_json::{Map, Value};

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::repo::{self, Query};
use crate::time_fmt::parse_http_date_ms;
use crate::w2::{error_json, ok_data, qv, route_params};

fn str_or(v: Option<&Value>, fallback: &str) -> String {
    match v {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Null) | None => fallback.to_string(),
        Some(other) => other.to_string(),
    }
}

fn to_ms(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => {
            if let Ok(n) = s.parse::<f64>() {
                Some(n)
            } else {
                parse_http_date_ms(s)
            }
        }
        _ => None,
    }
}

fn num_or_str_id(v: Option<&Value>) -> Value {
    match v {
        Some(Value::Number(n)) => Value::Number(n.clone()),
        Some(Value::String(s)) => match s.parse::<i64>() {
            Ok(n) => Value::from(n),
            Err(_) => Value::String(s.clone()),
        },
        _ => Value::Null,
    }
}

pub fn token_lifecycle_route(
    state: &WebAppState,
    experiment_id: &str,
    req: &Request,
) -> Response {
    let token = match qv(req, "token") {
        Some(Value::String(s)) if !s.is_empty() => s,
        _ => return error_json(400, "缺少必需参数: token"),
    };
    let from_ms = to_ms(qv(req, "from").as_ref());
    let to_ms_v = to_ms(qv(req, "to").as_ref());

    // 1. 最新分类 run
    let run_q = Query::select(
        "token_lifecycle_runs",
        "id, classifier_version, definitions, source, status, created_at",
    )
    .eq("experiment_id", Value::String(experiment_id.to_string()))
    .order("created_at", false)
    .limit(1);
    let run = match repo::rows(state.db.as_ref(), run_q) {
        Ok(rows) => rows.into_iter().next(),
        Err(e) => {
            state
                .logger
                .error("WebServer", &format!("token-lifecycle run 读取失败: {}", e.message));
            return error_json(500, &e.message);
        }
    };
    let Some(run) = run else {
        return ok_data(serde_json::json!({
            "available": false,
            "reason": "no_run",
            "segments": [],
        }));
    };
    let run_id = num_or_str_id(run.get("id"));

    // 2. 该 token 的分类段（start_block 升序）
    let seg_q = Query::select(
        "token_lifecycle_segments",
        "id, token_address, token_type, label, family, start_block, start_time, end_block, end_time, rule, evidence",
    )
    .eq("run_id", run_id.clone())
    .eq("token_address", Value::String(token.clone()))
    .order("start_block", true)
    .limit(5000);
    let rows = match repo::rows(state.db.as_ref(), seg_q) {
        Ok(r) => r,
        Err(e) => {
            state
                .logger
                .error("WebServer", &format!("token-lifecycle 段读取失败: {}", e.message));
            return error_json(500, &e.message);
        }
    };

    let mut segments: Vec<Value> = Vec::new();
    for r in rows {
        let start_ms = to_ms(r.get("start_time")).unwrap_or(0.0);
        let end_ms = to_ms(r.get("end_time"));
        // 窗筛：e >= from && s <= to（语义同 JS TokenLifecycleStore.listSegments）
        if let Some(from) = from_ms {
            match end_ms {
                Some(e) if e < from => continue,
                None => { /* open-ended counts as +infinity -> keep */ }
                _ => {}
            }
        }
        if let Some(to) = to_ms_v {
            if start_ms > to {
                continue;
            }
        }
        let start_block = r.get("start_block").and_then(|v| v.as_i64()).unwrap_or(0);
        let end_block = r.get("end_block").and_then(|v| v.as_i64());
        let token_type = str_or(r.get("token_type"), "other");
        let mut m = Map::new();
        m.insert("id".into(), r.get("id").cloned().unwrap_or(Value::Null));
        m.insert("tokenType".into(), Value::String(token_type.clone()));
        m.insert(
            "label".into(),
            Value::String(str_or(r.get("label"), &token_type)),
        );
        m.insert(
            "family".into(),
            Value::String(str_or(r.get("family"), "other")),
        );
        m.insert("startBlock".into(), Value::from(start_block));
        m.insert(
            "endBlock".into(),
            end_block.map(Value::from).unwrap_or(Value::Null),
        );
        m.insert("startTime".into(), Value::from(start_ms));
        m.insert(
            "endTime".into(),
            end_ms.map(Value::from).unwrap_or(Value::Null),
        );
        m.insert(
            "rule".into(),
            r.get("rule").cloned().unwrap_or(Value::Null),
        );
        m.insert(
            "evidence".into(),
            r.get("evidence").cloned().unwrap_or(Value::Null),
        );
        segments.push(Value::Object(m));
    }

    let defs = run.get("definitions").cloned().unwrap_or(Value::Null);
    let fallback = defs
        .get("fallback")
        .and_then(|v| v.as_str())
        .unwrap_or("other")
        .to_string();
    let classes = defs
        .get("classes")
        .cloned()
        .unwrap_or_else(|| Value::Array(Vec::new()));

    let data = serde_json::json!({
        "available": true,
        "runId": num_or_str_id(run.get("id")),
        "classifierVersion": str_or(run.get("classifier_version"), ""),
        "source": str_or(run.get("source"), "engine"),
        "status": str_or(run.get("status"), "active"),
        "fallback": fallback,
        "classes": classes,
        "segments": segments,
    });
    ok_data(data)
}

/// 路由入口：`/api/experiment/:id/token-lifecycle` → `(experiment_id)`.
pub fn route(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();
    let p = route_params!(crate::w2::match_pattern(
        path,
        &["api", "experiment", ":id", "token-lifecycle"]
    ))?;
    Some(token_lifecycle_route(state, &p[0], req))
}
