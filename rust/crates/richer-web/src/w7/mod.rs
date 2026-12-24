//! W7 monitor & ops slice: `/api/events` (+purge), `/api/model-metrics` (+:id),
//! `/api/experiment/:id/hourly-stats`, `/api/api-status` (spec §9; pages are
//! registered in `pages.rs`).

use crate::app::WebAppState;
use crate::http::{Request, Response};
use crate::w2::{is_get, match_pattern, route_params};

pub mod api_status;
pub mod events;
pub mod hourly_stats;
pub mod model_metrics;

pub use api_status::{
    ApiStatusCache, CurlHttpFetch, FetchError, FetchResponse, HttpFetch, NoNetworkHttp,
};
pub use hourly_stats::HourlyStatsCache;

/// W7 dispatch in baseline registration order. Returns `None` when no W7 route
/// matches (caller falls through to pages / 404).
pub fn dispatch(state: &WebAppState, req: &Request) -> Option<Response> {
    let path = req.path();

    if is_get(req) {
        if match_pattern(path, &["api", "events"]).is_some() {
            return Some(events::list(state, req));
        }
        if match_pattern(path, &["api", "model-metrics"]).is_some() {
            return Some(model_metrics::list(state, req));
        }
        if let Some(p) = route_params!(match_pattern(path, &["api", "model-metrics", ":id"])) {
            return Some(model_metrics::get_one(state, &p[0]));
        }
        if let Some(p) =
            route_params!(match_pattern(path, &["api", "experiment", ":id", "hourly-stats"]))
        {
            return Some(hourly_stats::route(state, req, &p[0]));
        }
        if match_pattern(path, &["api", "api-status"]).is_some() {
            return Some(api_status::route(state, req));
        }
    }

    if req.method_is("DELETE") {
        if match_pattern(path, &["api", "events", "purge"]).is_some() {
            return Some(events::purge(state, req));
        }
    }

    None
}
