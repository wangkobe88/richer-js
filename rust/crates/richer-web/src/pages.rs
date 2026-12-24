//! Page route table: 27 active/U page routes out of 32 baseline templates; the
//! 5 X pages are deliberately not registered → 404 per DIV-M6-002;
//! `/ave-tx-test` is registered near the end of the baseline router and included
//! here.

use crate::http::{decode_path_param, Request};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PagePattern {
    Static(&'static str),
    /// `/prefix/:param/suffix`
    ParamSuffix {
        prefix: &'static str,
        suffix: &'static str,
    },
    /// `/prefix/:param`
    ParamOnly { prefix: &'static str },
}

#[derive(Debug, Clone, Copy)]
pub struct PageRoute {
    pub pattern: PagePattern,
    pub template: &'static str,
    pub slice: &'static str,
}

/// Baseline registration order (27 of the 32 templates are active/U pages; the
/// 5 X templates are intentionally absent). `/ave-tx-test` is registered after
/// the APIs in JS and has no route conflict.
pub const PAGE_ROUTES: &[PageRoute] = &[
    PageRoute { pattern: PagePattern::Static("/experiments"), template: "experiments.html", slice: "W2" },
    PageRoute { pattern: PagePattern::Static("/create-experiment"), template: "create_experiment.html", slice: "W2" },
    PageRoute { pattern: PagePattern::Static("/wallets"), template: "wallets.html", slice: "W5" },
    PageRoute { pattern: PagePattern::Static("/wallet-analysis"), template: "wallet_analysis.html", slice: "W8" },
    PageRoute { pattern: PagePattern::Static("/wallet-ave-query"), template: "wallet_ave_query.html", slice: "W8" },
    PageRoute { pattern: PagePattern::Static("/token-holders"), template: "token-holders.html", slice: "W5" },
    PageRoute { pattern: PagePattern::Static("/platform-tokens"), template: "platform_tokens.html", slice: "W8" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/signal-stats" }, template: "experiment_signal_stats.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/signals" }, template: "experiment_signals.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/trades" }, template: "experiment_trades.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/tokens" }, template: "experiment_tokens.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/token-returns" }, template: "experiment_token_returns.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/position-analysis" }, template: "experiment_position_analysis.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/cheat-analysis" }, template: "experiment_cheat_analysis.html", slice: "W2" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/hourly-stats" }, template: "experiment_hourly_stats.html", slice: "W7" },
    PageRoute { pattern: PagePattern::Static("/token-detail"), template: "token_detail.html", slice: "U" },
    PageRoute { pattern: PagePattern::Static("/token-ticks"), template: "token_ticks.html", slice: "W6" },
    PageRoute { pattern: PagePattern::ParamOnly { prefix: "/trader/" }, template: "trader_detail.html", slice: "W6" },
    PageRoute { pattern: PagePattern::Static("/monitor"), template: "monitor.html", slice: "W7" },
    PageRoute { pattern: PagePattern::Static("/model-metrics"), template: "model_metrics.html", slice: "W7" },
    PageRoute { pattern: PagePattern::Static("/strategy-library"), template: "strategy-library.html", slice: "W3" },
    PageRoute { pattern: PagePattern::Static("/case-collections"), template: "case-collections.html", slice: "W4" },
    PageRoute { pattern: PagePattern::Static("/executors"), template: "executors.html", slice: "W5" },
    PageRoute { pattern: PagePattern::Static("/api-status"), template: "api-status.html", slice: "W7" },
    PageRoute { pattern: PagePattern::ParamSuffix { prefix: "/experiment/", suffix: "/manual" }, template: "experiment_manual.html", slice: "W5" },
    PageRoute { pattern: PagePattern::ParamOnly { prefix: "/experiment/" }, template: "experiment_detail.html", slice: "W2" },
    PageRoute { pattern: PagePattern::Static("/ave-tx-test"), template: "ave-tx-test.html", slice: "W8" },
];

/// X (Gate 0, not migrated) pages: baseline served these HTML templates but
/// Rust routes fall through to 404 `{success:false,error:'Not found'}`
/// (DIV-M6-002). Kept as data for negative tests / pages.json documentation.
pub const DISABLED_PAGES: &[(&str, &str)] = &[
    ("/experiment/:id/narrative", "experiment_narrative.html"),
    ("/narrative-analyzer", "narrative-analyzer.html"),
    ("/narrative-tasks", "narrative_tasks.html"),
    ("/news-monitor", "news-monitor.html"),
    ("/news-accounts", "news-accounts.html"),
];

/// Strip one optional trailing slash (Express non-strict routing). `/` stays `/`.
pub fn strip_optional_trailing_slash(path: &str) -> &str {
    if path.len() > 1 && path.ends_with('/') {
        &path[..path.len() - 1]
    } else {
        path
    }
}

/// Result of matching a GET/HEAD page request (Express 5 route matching +
/// `decodeURIComponent` on captured params: malformed percent → 500
/// `Failed to decode param '<raw>'` via the error middleware, zero DB).
pub enum PageMatch {
    NoMatch,
    Matched(&'static PageRoute),
    DecodeError(String),
}

/// Match a GET/HEAD page request to its route.
pub fn match_page(req: &Request) -> PageMatch {
    if !(req.method_is("GET") || req.method_is("HEAD")) {
        return PageMatch::NoMatch;
    }
    let path = strip_optional_trailing_slash(req.path());
    for route in PAGE_ROUTES {
        match pattern_match(route.pattern, path) {
            PatternOutcome::NoMatch => {}
            PatternOutcome::Matched => return PageMatch::Matched(route),
            PatternOutcome::DecodeError(msg) => return PageMatch::DecodeError(msg),
        }
    }
    PageMatch::NoMatch
}

enum PatternOutcome {
    NoMatch,
    Matched,
    DecodeError(String),
}

fn pattern_match(pattern: PagePattern, path: &str) -> PatternOutcome {
    match pattern {
        PagePattern::Static(literal) => {
            if path.eq_ignore_ascii_case(literal) {
                PatternOutcome::Matched
            } else {
                PatternOutcome::NoMatch
            }
        }
        PagePattern::ParamSuffix { prefix, suffix } => {
            if path.len() <= prefix.len() + suffix.len() {
                return PatternOutcome::NoMatch;
            }
            let lower = path.to_ascii_lowercase();
            let prefix_l = prefix.to_ascii_lowercase();
            let suffix_l = suffix.to_ascii_lowercase();
            if !lower.starts_with(&prefix_l) || !lower.ends_with(&suffix_l) {
                return PatternOutcome::NoMatch;
            }
            let middle = &path[prefix.len()..path.len() - suffix.len()];
            if middle.is_empty() || middle.contains('/') {
                return PatternOutcome::NoMatch;
            }
            match decode_path_param(middle) {
                Ok(_) => PatternOutcome::Matched,
                Err(msg) => PatternOutcome::DecodeError(msg),
            }
        }
        PagePattern::ParamOnly { prefix } => {
            if path.len() <= prefix.len() {
                return PatternOutcome::NoMatch;
            }
            let prefix_l = prefix.to_ascii_lowercase();
            if !path.to_ascii_lowercase().starts_with(&prefix_l) {
                return PatternOutcome::NoMatch;
            }
            let middle = &path[prefix.len()..];
            if middle.is_empty() || middle.contains('/') {
                return PatternOutcome::NoMatch;
            }
            match decode_path_param(middle) {
                Ok(_) => PatternOutcome::Matched,
                Err(msg) => PatternOutcome::DecodeError(msg),
            }
        }
    }
}
