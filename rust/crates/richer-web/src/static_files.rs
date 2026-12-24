//! `/static` asset serving mirroring `express.static(root, { maxAge: 0,
//! etag: false, lastModified: false, setHeaders })`:
//! - `.js` files get no-store Cache-Control + Pragma + Expires;
//! - other files get `Cache-Control: public, max-age=0`;
//! - no ETag / Last-Modified; `Accept-Ranges: bytes`;
//! - lexical path normalization rejects traversal outside the static root;
//! - mount matching is case-insensitive (`/STATIC/...` works), directory
//!   requests without a trailing slash redirect 301 (serve-static HTML body).

use std::path::Path;

use crate::fs::{FsError, FsKind, WebFs, WebRoots};
use crate::http::{percent_decode, Request, Response};
use crate::send_range::{
    if_match_failure, if_unmodified_since_failure, is_bytes_range, is_fresh, is_range_fresh,
    parse_ranges, RangeParse,
};

#[derive(Debug)]
pub enum StaticOutcome {
    Handled(Response),
    Error(String),
    /// Static-range failure that preserves send's pre-set headers
    /// (Content-Type / cache headers / Accept-Ranges / Content-Range) and is
    /// later serialized by the Express error middleware as 500 JSON.
    HttpError {
        message: String,
        headers: Vec<(String, String)>,
    },
    NotHandled,
}

pub fn handle(req: &Request, roots: &WebRoots, fs: &dyn WebFs) -> StaticOutcome {
    if !(req.method_is("GET") || req.method_is("HEAD")) {
        return StaticOutcome::NotHandled;
    }
    let path = req.path();
    if path.len() < 7 {
        return StaticOutcome::NotHandled;
    }
    let matches_mount = match path.as_bytes().get(..7) {
        Some(prefix) => prefix.eq_ignore_ascii_case(b"/static"),
        None => false,
    };
    if !matches_mount {
        return StaticOutcome::NotHandled;
    }
    if path.len() > 7 && path.as_bytes().get(7) != Some(&b'/') {
        return StaticOutcome::NotHandled;
    }
    // `/static` (exact mount, no slash) -> 301 /static/ (?query preserved)
    if path.len() == 7 {
        let location = dir_redirect_location(path, req.query_string());
        return StaticOutcome::Handled(redirect_response(&location));
    }
    let relative_raw = &path[8..];
    if relative_raw.is_empty() {
        // `/static/` -> no index file -> falls through to router (404)
        return StaticOutcome::NotHandled;
    }
    let decoded = percent_decode(relative_raw, false);
    let components = match normalize_components(&decoded) {
        Some(parts) => parts,
        None => return StaticOutcome::NotHandled,
    };
    if components.is_empty() {
        if path.ends_with('/') {
            return StaticOutcome::NotHandled;
        }
        let location = dir_redirect_location(path, req.query_string());
        return StaticOutcome::Handled(redirect_response(&location));
    }
    let mut full_path = roots.static_root.clone();
    for part in &components {
        full_path.push(part);
    }
    match fs.kind(&full_path) {
        FsKind::Dir => {
            if !path.ends_with('/') {
                let location = dir_redirect_location(path, req.query_string());
                return StaticOutcome::Handled(redirect_response(&location));
            }
            // serve-static default index ['index.html']
            let mut index_path = full_path.clone();
            index_path.push("index.html");
            if fs.kind(&index_path) == FsKind::File {
                return serve_file(req, &index_path, fs);
            }
            StaticOutcome::NotHandled
        }
        FsKind::File => {
            if path.ends_with('/') {
                StaticOutcome::NotHandled
            } else {
                serve_file(req, &full_path, fs)
            }
        }
        FsKind::NotFound => StaticOutcome::NotHandled,
        FsKind::Error(msg) => StaticOutcome::Error(msg),
    }
}

fn serve_file(req: &Request, full_path: &Path, fs: &dyn WebFs) -> StaticOutcome {
    match fs.read(full_path) {
        Ok(data) => file_response(req, full_path, data),
        Err(FsError::NotFound) => StaticOutcome::NotHandled,
        Err(FsError::Io(msg)) => StaticOutcome::Error(msg),
    }
}

fn dir_redirect_location(path: &str, query: &str) -> String {
    if query.is_empty() {
        format!("{path}/")
    } else {
        format!("{path}/?{query}")
    }
}

fn normalize_components(decoded: &str) -> Option<Vec<String>> {
    let mut parts: Vec<String> = Vec::new();
    for segment in decoded.split('/') {
        if segment.is_empty() || segment == "." {
            continue;
        }
        if segment == ".." {
            if parts.pop().is_none() {
                return None;
            }
            continue;
        }
        if segment.contains('\0') || segment.starts_with('.') {
            // send `dotfiles: 'ignore'` default: any dot-file segment falls through
            return None;
        }
        parts.push(segment.to_string());
    }
    Some(parts)
}

fn mime_type(path: &Path) -> &'static str {
    let ext = match path.extension().and_then(|e| e.to_str()) {
        Some(e) => e.to_ascii_lowercase(),
        None => String::new(),
    };
    match ext.as_str() {
        "js" | "mjs" => "text/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "json" | "map" => "application/json; charset=utf-8",
        "ico" => "image/x-icon",
        "txt" => "text/plain; charset=utf-8",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "wasm" => "application/wasm",
        _ => "application/octet-stream",
    }
}

fn apply_cache_headers(resp: &mut Response, full_path: &Path) {
    let path_text = full_path.to_string_lossy();
    if path_text.ends_with(".js") {
        resp.set_header(
            "Cache-Control",
            "no-store, no-cache, must-revalidate, proxy-revalidate",
        );
        resp.set_header("Pragma", "no-cache");
        resp.set_header("Expires", "0");
    } else {
        resp.set_header("Cache-Control", "public, max-age=0");
    }
}

fn base_headers(full_path: &Path) -> Vec<(String, String)> {
    let mut resp = Response::new(200, Vec::new());
    apply_cache_headers(&mut resp, full_path);
    resp.set_header("Content-Type", mime_type(full_path));
    resp.set_header("Accept-Ranges", "bytes");
    resp.headers
}

fn file_response(req: &Request, full_path: &Path, data: Vec<u8>) -> StaticOutcome {
    let length = data.len();
    let headers = base_headers(full_path);
    // send conditional GET preconditions (etag + lastModified disabled on
    // serve-static: If-Match and any valid If-Unmodified-Since fail).
    if let Some(if_match) = req
        .header("if-match")
        .map(str::trim)
        .filter(|v| !v.is_empty())
    {
        if if_match_failure(if_match, None) {
            return StaticOutcome::HttpError {
                message: "Precondition Failed".to_string(),
                headers,
            };
        }
    }
    if let Some(if_unmodified) = req.header("if-unmodified-since") {
        if if_unmodified_since_failure(if_unmodified, None) {
            return StaticOutcome::HttpError {
                message: "Precondition Failed".to_string(),
                headers,
            };
        }
    }
    if is_fresh(req, None, None) {
        let mut resp = Response::new(304, Vec::new());
        apply_cache_headers(&mut resp, full_path);
        resp.set_header("Accept-Ranges", "bytes");
        return StaticOutcome::Handled(resp);
    }
    let range_action = match req.header("range") {
        Some(header) if is_bytes_range(header) => {
            if is_range_fresh(req, None, None) {
                parse_ranges(header, length)
            } else {
                RangeParse::Full
            }
        }
        _ => RangeParse::Full,
    };
    match range_action {
        RangeParse::Full => {
            let mut resp = Response::new(200, data);
            for (k, v) in headers {
                resp.set_header(&k, &v);
            }
            StaticOutcome::Handled(resp)
        }
        RangeParse::Partial(start, end) => {
            let slice = match data.get(start..=end) {
                Some(s) => s.to_vec(),
                None => Vec::new(),
            };
            let mut resp = Response::new(206, slice);
            for (k, v) in &headers {
                resp.set_header(k, v);
            }
            resp.set_header("Content-Range", &format!("bytes {start}-{end}/{length}"));
            StaticOutcome::Handled(resp)
        }
        RangeParse::Unsatisfiable => {
            let mut err_headers = headers;
            err_headers.push((
                "Content-Range".to_string(),
                format!("bytes */{length}"),
            ));
            StaticOutcome::HttpError {
                message: "Range Not Satisfiable".to_string(),
                headers: err_headers,
            }
        }
    }
}

fn escape_html(input: &str) -> String {
    let mut out = String::new();
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            other => out.push(other),
        }
    }
    out
}

/// serve-static directory redirect (`send` 301 HTML body + security headers).
pub fn redirect_response(location: &str) -> Response {
    let escaped = escape_html(location);
    let body = format!(
        "<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<title>Redirecting</title>\n</head>\n<body>\n<pre>Redirecting to {escaped}</pre>\n</body>\n</html>\n"
    );
    let mut resp = Response::new(301, body.into_bytes());
    resp.set_header("Content-Type", "text/html; charset=UTF-8");
    resp.set_header("Content-Security-Policy", "default-src 'none'");
    resp.set_header("X-Content-Type-Options", "nosniff");
    resp.set_header("Location", location);
    resp
}
