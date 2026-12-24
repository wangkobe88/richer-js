//! W1 core routes: `/`, `/health`, `/api`, `/api/supabase-config`, plus page
//! routing glue (see `pages.rs`).

use crate::config::WebEnv;
use crate::http::Response;
use crate::pages::strip_optional_trailing_slash;
use crate::time_fmt::{iso_now, TimeError, WebClock};

/// Exact `/api` documentation payload (793 bytes, baseline key order).
pub const API_INDEX_JSON: &str = r#"{"name":"Richer-js Web API","description":"Fourmeme 交易实验系统","endpoints":{"experiments":{"GET /api/experiments":"获取实验列表","GET /api/experiment/:id":"获取实验详情","POST /api/experiments":"创建新实验","PUT /api/experiment/:id":"更新实验信息","PUT /api/experiment/:id/status":"更新实验状态","DELETE /api/experiment/:id":"删除实验"},"data":{"GET /api/experiment/:id/signals":"获取交易信号","GET /api/experiment/:id/narrative-rounds":"获取叙事分析轮次（C84）","GET /api/experiment/:id/trades":"获取交易记录","GET /api/experiment/:id/metrics":"获取运行时指标","GET /api/experiment/:id/stats":"获取实验统计"},"stats":{"GET /api/stats":"获取系统统计","DELETE /api/experiments/clear-all":"清空所有数据"}}}"#;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreRoute {
    Root,
    Health,
    ApiIndex,
    SupabaseConfig,
}

pub fn match_core(req: &crate::http::Request) -> Option<CoreRoute> {
    if !(req.method_is("GET") || req.method_is("HEAD")) {
        return None;
    }
    let path = strip_optional_trailing_slash(req.path());
    if path == "/" {
        return Some(CoreRoute::Root);
    }
    if path.eq_ignore_ascii_case("/health") {
        return Some(CoreRoute::Health);
    }
    if path.eq_ignore_ascii_case("/api") {
        return Some(CoreRoute::ApiIndex);
    }
    if path.eq_ignore_ascii_case("/api/supabase-config") {
        return Some(CoreRoute::SupabaseConfig);
    }
    None
}

/// `res.redirect('/experiments')` (302 + `Vary: Accept`): Express `res.format`
/// negotiates text/plain (`Found. Redirecting to ...`), text/html
/// (`<p>Found. Redirecting to ...</p>`), or an empty default body.
pub fn root_response(req: &crate::http::Request) -> Response {
    let kind = negotiate_redirect(req.header("accept"));
    let mut resp = match kind {
        RedirectKind::Text => Response::text(
            302,
            "text/plain; charset=utf-8",
            b"Found. Redirecting to /experiments".to_vec(),
        ),
        RedirectKind::Html => Response::text(
            302,
            "text/html; charset=utf-8",
            b"<p>Found. Redirecting to /experiments</p>".to_vec(),
        ),
        RedirectKind::Default => Response::new(302, Vec::new()),
    };
    resp.set_header("Location", "/experiments");
    resp.append_vary("Accept");
    resp
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RedirectKind {
    Text,
    Html,
    Default,
}

fn redirect_quality(accept: &str, target_type: &str, target_sub: &str) -> Option<f64> {
    let mut best: Option<(u8, f64)> = None;
    for raw in accept.split(',') {
        let item = raw.trim();
        if item.is_empty() {
            continue;
        }
        let mut parts = item.split(';');
        let media = match parts.next() {
            Some(part) => part.trim().to_ascii_lowercase(),
            None => String::new(),
        };
        let mut q = 1.0f64;
        for param in parts {
            let kv: Vec<&str> = param.splitn(2, '=').collect();
            if kv.len() == 2 && kv[0].trim().eq_ignore_ascii_case("q") {
                if let Ok(parsed) = kv[1].trim().parse::<f64>() {
                    if parsed.is_finite() {
                        q = parsed;
                    }
                }
            }
        }
        let (typ, sub) = match media.split_once('/') {
            Some((t, s)) => (t, s),
            None => continue,
        };
        let specificity = if typ == target_type && sub == target_sub {
            2u8
        } else if typ == target_type && sub == "*" {
            1u8
        } else if typ == "*" && sub == "*" {
            0u8
        } else {
            continue;
        };
        let better = match best {
            None => true,
            Some((bs, bq)) => specificity > bs || (specificity == bs && q > bq),
        };
        if better {
            best = Some((specificity, q));
        }
    }
    best.map(|(_, q)| q)
}

fn negotiate_redirect(accept: Option<&str>) -> RedirectKind {
    let header = match accept {
        Some(v) if !v.trim().is_empty() => v,
        _ => "*/*",
    };
    let text_q = redirect_quality(header, "text", "plain");
    let html_q = redirect_quality(header, "text", "html");
    match (text_q, html_q) {
        (None, None) => RedirectKind::Default,
        (Some(tq), None) => {
            if tq > 0.0 {
                RedirectKind::Text
            } else {
                RedirectKind::Default
            }
        }
        (None, Some(hq)) => {
            if hq > 0.0 {
                RedirectKind::Html
            } else {
                RedirectKind::Default
            }
        }
        (Some(tq), Some(hq)) => {
            if tq <= 0.0 && hq <= 0.0 {
                RedirectKind::Default
            } else if hq > tq {
                RedirectKind::Html
            } else {
                RedirectKind::Text
            }
        }
    }
}

/// `{ status:'ok', timestamp:<toISOString>, service:'richer-js' }`.
pub fn health_response(clock: &dyn WebClock) -> Result<Response, TimeError> {
    let timestamp = iso_now(clock)?;
    let body = format!(
        "{{\"status\":\"ok\",\"timestamp\":\"{timestamp}\",\"service\":\"richer-js\"}}"
    );
    Ok(Response::json_raw(200, &body))
}

pub fn api_index_response() -> Response {
    Response::json_raw(200, API_INDEX_JSON)
}

/// `{ supabaseUrl, supabaseAnonKey }` with undefined keys omitted; never the
/// service key (service-key red line).
pub fn supabase_config_response(env: &WebEnv) -> Response {
    Response::json_value(200, &env.supabase_config_json())
}
