//! Shared `send@1.2.1` semantics for static files and `res.sendFile` pages:
//! Range parsing (`range-parser` with `combine: true`), ETag formatting,
//! conditional GET / If-Range freshness and precondition checks.

use crate::http::Request;
use crate::time_fmt::parse_http_date_ms;

pub enum RangeParse {
    Full,
    Partial(usize, usize),
    Unsatisfiable,
}

/// send `BYTES_RANGE_REGEXP = /^ *bytes=/`
pub fn is_bytes_range(header: &str) -> bool {
    let trimmed = header.trim_start_matches(' ');
    trimmed.starts_with("bytes=")
}

/// JS `parseInt(str, 10)` prefix semantics (leading whitespace, sign, digits).
fn parse_js_int(raw: &str) -> Option<f64> {
    let mut s = raw.trim_start();
    let mut negative = false;
    if let Some(rest) = s.strip_prefix('+') {
        s = rest;
    } else if let Some(rest) = s.strip_prefix('-') {
        negative = true;
        s = rest;
    }
    let mut digits = String::new();
    for ch in s.chars() {
        if ch.is_ascii_digit() {
            digits.push(ch);
        } else {
            break;
        }
    }
    if digits.is_empty() {
        return None;
    }
    let mut value = match digits.parse::<f64>() {
        Ok(v) => v,
        Err(_) => f64::INFINITY,
    };
    if negative {
        value = -value;
    }
    Some(value)
}

#[derive(Clone)]
struct ParsedRange {
    start: usize,
    end: usize,
    index: usize,
}

/// `range-parser@1.2.1` with `{ combine: true }` as used by `send`.
pub fn parse_ranges(header: &str, size: usize) -> RangeParse {
    let eq = match header.find('=') {
        Some(idx) => idx,
        None => return RangeParse::Full,
    };
    let spec = match header.get(eq + 1..) {
        Some(s) => s,
        None => return RangeParse::Full,
    };
    let size_f = size as f64;
    let max_end = size_f - 1.0;
    let mut ranges: Vec<ParsedRange> = Vec::new();
    for (index, part) in spec.split(',').enumerate() {
        let mut split = part.split('-');
        let first = match split.next() {
            Some(v) => v,
            None => "",
        };
        let second = split.next();
        let mut start = parse_js_int(first);
        let mut end = match second {
            Some(v) => parse_js_int(v),
            None => None,
        };
        if start.is_none() {
            match end {
                Some(e) => {
                    start = Some(size_f - e);
                    end = Some(max_end);
                }
                None => {}
            }
        } else if end.is_none() {
            end = Some(max_end);
        }
        let start_v = match start {
            Some(v) if v.is_finite() => v,
            _ => continue,
        };
        let mut end_v = match end {
            Some(v) if v.is_finite() => v,
            _ => continue,
        };
        if end_v > max_end {
            end_v = max_end;
        }
        if start_v.is_nan() || end_v.is_nan() || start_v > end_v || start_v < 0.0 || end_v < 0.0 {
            continue;
        }
        if start_v > usize::MAX as f64 || end_v > usize::MAX as f64 {
            continue;
        }
        ranges.push(ParsedRange {
            start: start_v as usize,
            end: end_v as usize,
            index,
        });
    }
    if ranges.is_empty() {
        return RangeParse::Unsatisfiable;
    }
    ranges.sort_by_key(|r| r.start);
    let mut combined: Vec<ParsedRange> = Vec::new();
    for range in ranges {
        let merge = match combined.last() {
            Some(current) => range.start <= current.end.saturating_add(1),
            None => false,
        };
        if merge {
            if let Some(current) = combined.last_mut() {
                if range.end > current.end {
                    current.end = range.end;
                }
                if range.index < current.index {
                    current.index = range.index;
                }
            }
        } else {
            combined.push(range);
        }
    }
    combined.sort_by_key(|r| r.index);
    if combined.len() == 1 {
        match combined.first() {
            Some(r) => RangeParse::Partial(r.start, r.end),
            None => RangeParse::Full,
        }
    } else {
        RangeParse::Full
    }
}

/// `etag@1.8.1` stat tag: `W/"<size hex>-<mtime ms hex>"`.
pub fn etag_for(size: usize, mtime_ms: f64) -> String {
    let mtime_int = mtime_ms.trunc() as i64;
    format!("W/\"{size:x}-{mtime_int:x}\"")
}

fn token_matches_etag(token: &str, etag: &str) -> bool {
    if token == etag {
        return true;
    }
    if token == format!("W/{etag}") {
        return true;
    }
    etag == format!("W/{token}")
}

fn parse_token_list(header: &str) -> Vec<&str> {
    header
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}

/// send `isPreconditionFailure` If-Match arm.
pub fn if_match_failure(header: &str, etag: Option<&str>) -> bool {
    let etag = match etag {
        Some(e) => e,
        None => return true,
    };
    let trimmed = header.trim();
    if trimmed == "*" {
        return false;
    }
    parse_token_list(trimmed)
        .iter()
        .all(|token| !token_matches_etag(token, etag))
}

/// send `isPreconditionFailure` If-Unmodified-Since arm (returns failure).
pub fn if_unmodified_since_failure(header: &str, last_modified_ms: Option<f64>) -> bool {
    if header.trim().is_empty() {
        return false;
    }
    let unmodified = match parse_http_date_ms(header) {
        Some(v) => v,
        None => return false,
    };
    match last_modified_ms {
        Some(lm) => lm > unmodified,
        None => true,
    }
}

/// `fresh` package semantics (`send` conditional GET).
pub fn is_fresh(req: &Request, etag: Option<&str>, last_modified_ms: Option<f64>) -> bool {
    let inm = req
        .header("if-none-match")
        .map(str::trim)
        .filter(|v| !v.is_empty());
    let ims = req
        .header("if-modified-since")
        .map(str::trim)
        .filter(|v| !v.is_empty());
    if inm.is_none() && ims.is_none() {
        return false;
    }
    if let Some(cc) = req.header("cache-control") {
        if cc
            .split(',')
            .any(|token| token.trim().eq_ignore_ascii_case("no-cache"))
        {
            return false;
        }
    }
    // fresh@ semantics: when If-None-Match is present it exclusively decides
    // freshness (`*` or matching token => true; otherwise false) and
    // If-Modified-Since is not consulted at all.
    if let Some(none_match) = inm {
        if none_match == "*" {
            return true;
        }
        let response_etag = match etag {
            Some(e) => e,
            None => return false,
        };
        return parse_token_list(none_match)
            .iter()
            .any(|token| token_matches_etag(token, response_etag));
    }
    if let Some(modified_since) = ims {
        let since_ms = match parse_http_date_ms(modified_since) {
            Some(v) => v,
            None => return false,
        };
        return match last_modified_ms {
            Some(lm) => lm <= since_ms,
            None => false,
        };
    }
    false
}

/// send `isRangeFresh`: absent/empty If-Range => fresh; ETag substring match
/// for quoted values; otherwise `lastModified <= If-Range date` (NaN => stale).
pub fn is_range_fresh(req: &Request, etag: Option<&str>, last_modified_ms: Option<f64>) -> bool {
    let if_range = match req.header("if-range").map(str::trim) {
        Some(v) if !v.is_empty() => v,
        _ => return true,
    };
    if if_range.contains('"') {
        return match etag {
            Some(e) => if_range.contains(e),
            None => false,
        };
    }
    match (last_modified_ms, parse_http_date_ms(if_range)) {
        (Some(lm), Some(ir)) => lm <= ir,
        _ => false,
    }
}
