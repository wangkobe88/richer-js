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

#[derive(Debug)]
pub enum StaticOutcome {
    Handled(Response),
    Error(String),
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
        Ok(data) => StaticOutcome::Handled(file_response(req, full_path, data)),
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

fn file_response(req: &Request, full_path: &Path, data: Vec<u8>) -> Response {
    // If-None-Match: * with etag disabled still yields 304 (send/fresh behavior).
    if let Some(inm) = req.header("if-none-match") {
        if inm.trim() == "*" {
            let mut resp = Response::new(304, Vec::new());
            apply_cache_headers(&mut resp, full_path);
            resp.set_header("Accept-Ranges", "bytes");
            return resp;
        }
    }
    let length = data.len();
    let mut resp = if let Some(range_header) = req.header("range") {
        match parse_single_range(range_header, length) {
            RangeParse::Satisfiable(start, end) => {
                let slice = match data.get(start..=end) {
                    Some(s) => s.to_vec(),
                    None => Vec::new(),
                };
                let mut r = Response::new(206, slice);
                r.set_header(
                    "Content-Range",
                    &format!("bytes {start}-{end}/{length}"),
                );
                r
            }
            RangeParse::Unsatisfiable => {
                let mut r = Response::new(416, Vec::new());
                r.set_header("Content-Range", &format!("bytes */{length}"));
                r
            }
            RangeParse::Ignore => Response::new(200, data.clone()),
        }
    } else {
        Response::new(200, data.clone())
    };
    resp.set_header("Content-Type", mime_type(full_path));
    apply_cache_headers(&mut resp, full_path);
    resp.set_header("Accept-Ranges", "bytes");
    resp
}

enum RangeParse {
    Satisfiable(usize, usize),
    Unsatisfiable,
    Ignore,
}

fn parse_single_range(header: &str, length: usize) -> RangeParse {
    let trimmed = header.trim();
    let spec = match trimmed.strip_prefix("bytes=") {
        Some(s) => s.trim(),
        None => return RangeParse::Ignore,
    };
    if spec.contains(',') {
        return RangeParse::Ignore;
    }
    let (start_s, end_s) = match spec.split_once('-') {
        Some(pair) => pair,
        None => return RangeParse::Ignore,
    };
    if start_s.is_empty() {
        let suffix = match end_s.parse::<usize>() {
            Ok(v) if v > 0 => v,
            _ => return RangeParse::Ignore,
        };
        if length == 0 {
            return RangeParse::Unsatisfiable;
        }
        let start = length.saturating_sub(suffix);
        return RangeParse::Satisfiable(start, length - 1);
    }
    let start = match start_s.parse::<usize>() {
        Ok(v) => v,
        Err(_) => return RangeParse::Ignore,
    };
    if start >= length {
        return RangeParse::Unsatisfiable;
    }
    let end = if end_s.is_empty() {
        length - 1
    } else {
        match end_s.parse::<usize>() {
            Ok(v) => std::cmp::min(v, length - 1),
            Err(_) => return RangeParse::Ignore,
        }
    };
    if end < start {
        return RangeParse::Unsatisfiable;
    }
    RangeParse::Satisfiable(start, end)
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
