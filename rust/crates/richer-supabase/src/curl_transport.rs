//! Production HTTP transport over the system `curl` binary (safe `-K` mode).
//!
//! The workspace has no approved HTTP/TLS cargo dependency in this offline
//! tree, so the production adapters delegate TLS to `curl` exactly like the
//! `richer-web` binary. Secrets (the PostgREST service key, RPC URLs, Telegram
//! bot token URLs) are rendered into a `0600` temp `curl -K` config file and
//! never appear in argv; the file is removed by RAII on every exit path.
//!
//! Shared by `richer-collector` (ANKR HTTP getLogs / JSON-RPC / PostgREST CLI)
//! and `richer-engine` production adapters (M5 `prod::curl_http` re-exports).

use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};

use crate::{HttpRequest, HttpResponse, HttpTransport};

static CONFIG_SEQ: AtomicU64 = AtomicU64::new(0);

/// Full HTTP response including headers (needed for PostgREST `Content-Range`
/// exact counts; `HttpResponse` only carries status + body).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawHttpResponse {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl RawHttpResponse {
    pub fn header(&self, name: &str) -> Option<&str> {
        let needle = name.to_ascii_lowercase();
        self.headers
            .iter()
            .find(|(k, _)| k == &needle)
            .map(|(_, v)| v.as_str())
    }
    pub fn body_string(&self) -> String {
        String::from_utf8_lossy(&self.body).to_string()
    }
}

/// Injected HTTP transport including response headers. `Send` so the
/// transport can live behind `Arc` / `Mutex` on multi-thread callers.
pub trait RawHttpTransport: Send {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String>;
    /// Execute independent requests sequentially, returning one result per
    /// request in input order. The default implementation issues `request`
    /// for each item; the production system-curl transport overrides this to
    /// batch all items into one curl process (one TLS handshake / connection
    /// reused across transfers via `--next`) while keeping per-request HTTP
    /// semantics, timeout, error mapping and result order identical.
    fn request_batch(&mut self, reqs: &[HttpRequest]) -> Vec<Result<RawHttpResponse, String>> {
        reqs.iter().map(|r| self.request(r)).collect()
    }
}

/// Quote a value for a `curl -K` config line; rejects control characters.
pub fn curl_config_quote(s: &str) -> Result<String, String> {
    if s.chars().any(|c| c == '\n' || c == '\r' || c == '\0') {
        return Err("curl config header/value contains control character".to_string());
    }
    let mut out = String::from("\"");
    for ch in s.chars() {
        if ch == '\\' || ch == '"' {
            out.push('\\');
        }
        out.push(ch);
    }
    out.push('"');
    Ok(out)
}

/// Render the `curl -K` config file (URL + headers). This content contains the
/// service key / auth headers and must only ever be written to a `0600` file.
pub fn build_curl_config(req: &HttpRequest) -> Result<String, String> {
    let mut out = String::new();
    out.push_str("url = ");
    out.push_str(&curl_config_quote(&req.url)?);
    out.push('\n');
    for (k, v) in &req.headers {
        out.push_str("header = ");
        out.push_str(&curl_config_quote(&format!("{k}: {v}"))?);
        out.push('\n');
    }
    Ok(out)
}

/// Build curl argv without secrets (URL/headers live in the `-K` config file;
/// the request body is piped on stdin).
pub fn build_curl_args(req: &HttpRequest, timeout_ms: u64, config_path: &str) -> Vec<String> {
    let secs = (timeout_ms as f64 / 1000.0).ceil().max(1.0) as u64;
    let mut args = vec![
        "-sS".to_string(),
        "-L".to_string(),
        "--noproxy".to_string(),
        "*".to_string(),
        "-m".to_string(),
        secs.to_string(),
        "-K".to_string(),
        config_path.to_string(),
        "-i".to_string(),
    ];
    if req.method == "HEAD" {
        args.push("--head".to_string());
    } else {
        args.push("-X".to_string());
        args.push(req.method.clone());
        if req.body.is_some() {
            args.push("--data-binary".to_string());
            args.push("@-".to_string());
        }
    }
    args
}

/// Optional startup preflight check for the system curl dependency.
///
/// Must not be called during CLI `--dry-run` (zero-spawn/zero-I/O contract).
pub fn check_curl_available() -> Result<(), String> {
    let output = Command::new("curl")
        .arg("--version")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .map_err(|e| format!("无法执行 curl（生产 HTTP adapter 依赖系统 curl）: {e}"))?;
    if !output.status.success() {
        return Err("curl --version 返回非零退出码（生产 HTTP adapter 依赖系统 curl）".to_string());
    }
    Ok(())
}

/// RAII handle to a `0600` `curl -K` config file; removes the file on drop.
pub struct CurlConfigFile {
    pub path: PathBuf,
}

impl Drop for CurlConfigFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

/// Write the secret-bearing `curl -K` config to a fresh `0600` temp file.
/// Exposed so tests can verify permissions and cleanup without network I/O.
pub fn write_curl_config_file(req: &HttpRequest) -> Result<CurlConfigFile, String> {
    let content = build_curl_config(req)?;
    let dir = std::env::temp_dir();
    let pid = std::process::id();
    for attempt in 0..100u32 {
        let seq = CONFIG_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = dir.join(format!("richer-curl-{pid}-{seq}-{attempt}.conf"));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        opts.mode(0o600);
        match opts.open(&path) {
            Ok(mut file) => {
                if let Err(err) = file.write_all(content.as_bytes()) {
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("curl config write failed: {err}"));
                }
                let _ = file.flush();
                return Ok(CurlConfigFile { path });
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("curl config create failed: {err}")),
        }
    }
    Err("curl config create failed: exhausted temp file names".to_string())
}

/// Parse `curl -i` stdout (possibly multiple header blocks from `-L`) into
/// `(status, headers, body)`. Pure and unit-tested.
///
/// Matches curl 8.9.1 `-sS -i -L` behavior:
/// - all `1xx` interim blocks (`100`, `102`, `103`, ...) are skipped until the
///   final response block; `101 Switching Protocols` is rejected fail-loud
///   (plain HTTP curl transport does not support protocol upgrades);
/// - followed redirect blocks are skipped. curl 8.9.1 `-L` follows **any**
///   `3xx` (`300..=399`, measured 300..=308 and 399) carrying a non-empty
///   `Location` header, so the parser skips every `3xx` block with a
///   non-empty `Location`; a `3xx` without `Location` (or with an empty /
///   whitespace-only value) is not followed by curl and is returned as the
///   final response. curl's own redirect cap (`--max-redirs`, default 50)
///   exits non-zero before the parser is reached, and a redirect-only stream
///   without a final block is rejected fail-loud below;
/// - after the final block is parsed, remaining bytes are body verbatim (so a
///   body starting with `HTTP/` is never mistaken for another header block);
/// - missing/truncated final header block or malformed status line is an
///   explicit error instead of fabricating status 500.
pub fn parse_curl_stdout(mut data: Vec<u8>) -> Result<(u16, Vec<(String, String)>, Vec<u8>), String> {
    let mut saw_header_block = false;
    loop {
        if !data.starts_with(b"HTTP/") && !data.starts_with(b"http/") {
            break;
        }
        let crlf_pos = data.windows(4).position(|w| w == b"\r\n\r\n");
        let lf_pos = data.windows(2).position(|w| w == b"\n\n");
        let (head_end, sep_len) = match (crlf_pos, lf_pos) {
            (Some(i), _) => (i, 4usize),
            (None, Some(i)) => (i, 2usize),
            (None, None) => return Err("curl 输出响应头不完整（缺少空行终止）".to_string()),
        };
        let head = String::from_utf8_lossy(&data[..head_end]).to_string();
        let lines: Vec<&str> = head.lines().collect();
        let first = lines.first().copied().unwrap_or("");
        let code = first
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .filter(|c| (100..=999).contains(c))
            .ok_or_else(|| "curl 输出 HTTP 状态行非法".to_string())?;
        let mut block_headers: Vec<(String, String)> = Vec::new();
        for line in lines.iter().skip(1) {
            if let Some(idx) = line.find(':') {
                let k = line[..idx].trim().to_ascii_lowercase();
                let v = line[idx + 1..].trim().to_string();
                block_headers.push((k, v));
            }
        }
        data = data[head_end + sep_len..].to_vec();
        saw_header_block = true;

        if code == 101 {
            return Err(
                "HTTP 101 Switching Protocols 不支持（curl 普通 HTTP 传输）".to_string(),
            );
        }
        if (100..=199).contains(&code) {
            // All 1xx (100/102/103/...) are interim responses; curl prints
            // their header blocks before the final response.
            continue;
        }
        if (300..=399).contains(&code) {
            let has_location = block_headers
                .iter()
                .any(|(k, v)| k == "location" && !v.trim().is_empty());
            if has_location {
                // curl 8.9.1 `-L` follows any 3xx with a non-empty Location
                // (measured 300..=308 and 399); the next header block is the
                // response (or another redirect) from the new target.
                continue;
            }
        }
        // Final block: return headers/body verbatim.
        return Ok((code, block_headers, data));
    }
    if saw_header_block {
        Err("curl 输出缺少最终 HTTP 响应块（仅见 1xx/重定向头）".to_string())
    } else {
        Err("curl 输出缺少 HTTP 响应头".to_string())
    }
}

/// Map a curl non-zero exit to a fixed diagnostic message using only the exit
/// code (never echoes raw stderr, which can contain the full URL/API key on
/// malformed URLs or proxy/TLS errors). `stderr` is accepted for callers to
/// pass captured output explicitly but is deliberately never included.
pub fn curl_failure_message(exit_code: Option<i32>, timeout_ms: u64, stderr: &str) -> String {
    let _ = stderr;
    match exit_code {
        Some(28) => format!(
            "请求超时（超过 {} 秒）",
            richer_core::jsnum::number_to_string(timeout_ms as f64 / 1000.0)
        ),
        Some(3) => "curl URL 格式非法（请求未发出, exit 3）".to_string(),
        Some(2) => "curl 参数或初始化失败（exit 2）".to_string(),
        Some(5) => "curl 代理解析失败（exit 5）".to_string(),
        Some(6) => "curl 域名解析失败（exit 6）".to_string(),
        Some(7) => "curl 连接失败（exit 7）".to_string(),
        Some(code)
            if matches!(
                code,
                35 | 51 | 53 | 54 | 58 | 59 | 60 | 64 | 66 | 77 | 80 | 82 | 83 | 90 | 91
            ) =>
        {
            format!("curl TLS/证书校验失败（exit {code}）")
        }
        Some(code) if matches!(code, 52 | 55 | 56 | 92) => {
            format!("curl 传输中断（exit {code}）")
        }
        Some(code) => format!("curl 请求失败（exit {code}）"),
        None => "curl 请求失败（被信号终止）".to_string(),
    }
}

/// Run `curl` with the safe config file. `timeout_ms == 0` falls back to 72s.
pub fn run_curl_raw(req: &HttpRequest, timeout_ms: u64) -> Result<RawHttpResponse, String> {
    let effective_timeout = if timeout_ms == 0 { 72_000 } else { timeout_ms };
    let config = write_curl_config_file(req)?;
    let config_path = config.path.to_string_lossy().to_string();
    let args = build_curl_args(req, effective_timeout, &config_path);
    let mut cmd = Command::new("curl");
    cmd.args(&args);
    let has_body = req.body.is_some() && req.method != "HEAD";
    cmd.stdin(if has_body { Stdio::piped() } else { Stdio::null() });
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("curl spawn failed: {e}"))?;
    if has_body {
        if let Some(body) = &req.body {
            if let Some(mut stdin) = child.stdin.take() {
                if let Err(err) = stdin.write_all(body.as_bytes()) {
                    let _ = child.wait();
                    return Err(format!("curl stdin write failed: {err}"));
                }
            }
        }
    }
    let out = child
        .wait_with_output()
        .map_err(|e| format!("curl wait failed: {e}"))?;
    drop(config);
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(curl_failure_message(
            out.status.code(),
            effective_timeout,
            &stderr,
        ));
    }
    let (status, headers, body) = parse_curl_stdout(out.stdout)?;
    Ok(RawHttpResponse {
        status,
        headers,
        body,
    })
}

/// RAII handle to a per-batch `0700` temp directory holding `0600` curl
/// configs, request bodies and response files; removed on every exit path.
struct CurlBatchDir {
    path: PathBuf,
}

impl Drop for CurlBatchDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn create_curl_batch_dir() -> Result<CurlBatchDir, String> {
    let dir = std::env::temp_dir();
    let pid = std::process::id();
    for attempt in 0..100u32 {
        let seq = CONFIG_SEQ.fetch_add(1, Ordering::Relaxed);
        let path = dir.join(format!("richer-curl-batch-{pid}-{seq}-{attempt}"));
        let mut builder = std::fs::DirBuilder::new();
        #[cfg(unix)]
        builder.mode(0o700);
        match builder.create(&path) {
            Ok(()) => return Ok(CurlBatchDir { path }),
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(err) => return Err(format!("curl batch temp dir create failed: {err}")),
        }
    }
    Err("curl batch temp dir create failed: exhausted temp names".to_string())
}

fn write_private_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    opts.mode(0o600);
    let mut file = opts
        .open(path)
        .map_err(|e| format!("curl batch temp file create failed: {e}"))?;
    file.write_all(bytes)
        .map_err(|e| format!("curl batch temp file write failed: {e}"))?;
    file.flush()
        .map_err(|e| format!("curl batch temp file flush failed: {e}"))?;
    Ok(())
}

/// Run multiple independent HTTP requests through ONE `curl` process.
///
/// Each item keeps the exact semantics of [`run_curl_raw`]: per-request
/// `0600` config (URL + headers, never argv), per-request body bytes, own
/// `--max-time`, redirects (`-L`), `-i` header+body output parsed by
/// [`parse_curl_stdout`], and per-request curl exit-code mapping through
/// [`curl_failure_message`]. Items are executed sequentially by curl in
/// input order; libcurl keeps its connection cache across the `--next`
/// operations, so repeated requests to the same origin reuse one TLS
/// connection instead of spawning a new process + handshake per request.
/// Transfer failures are isolated per item (curl continues to later items).
/// `timeout_ms == 0` falls back to 72s per request, like `run_curl_raw`.
///
/// Returns one result per item, in input order (empty input -> empty output).
pub fn run_curl_batch(items: &[(&HttpRequest, u64)]) -> Vec<Result<RawHttpResponse, String>> {
    if items.is_empty() {
        return Vec::new();
    }
    if items.len() == 1 {
        return vec![run_curl_raw(items[0].0, items[0].1)];
    }
    let dir = match create_curl_batch_dir() {
        Ok(d) => d,
        Err(e) => return (0..items.len()).map(|_| Err(e.clone())).collect(),
    };
    let mut args: Vec<String> = Vec::with_capacity(items.len() * 22);
    let mut ops: Vec<(usize, PathBuf, u64)> = Vec::with_capacity(items.len());
    let mut pre_errors: Vec<Option<String>> = vec![None; items.len()];
    for (i, (req, timeout_ms)) in items.iter().enumerate() {
        let effective_timeout = if *timeout_ms == 0 { 72_000 } else { *timeout_ms };
        let secs = (effective_timeout as f64 / 1000.0).ceil().max(1.0) as u64;
        let config_content = match build_curl_config(req) {
            Ok(c) => c,
            Err(e) => {
                pre_errors[i] = Some(e);
                continue;
            }
        };
        let config_path = dir.path.join(format!("cfg-{i}.conf"));
        if let Err(e) = write_private_bytes(&config_path, config_content.as_bytes()) {
            pre_errors[i] = Some(e);
            continue;
        }
        let out_path = dir.path.join(format!("out-{i}"));
        let mut body_path: Option<PathBuf> = None;
        if req.method != "HEAD" {
            if let Some(body) = &req.body {
                let p = dir.path.join(format!("body-{i}"));
                if let Err(e) = write_private_bytes(&p, body.as_bytes()) {
                    pre_errors[i] = Some(e);
                    continue;
                }
                body_path = Some(p);
            }
        }
        if !ops.is_empty() {
            args.push("--next".to_string());
        }
        args.push("-sS".to_string());
        args.push("-L".to_string());
        args.push("--noproxy".to_string());
        args.push("*".to_string());
        args.push("-m".to_string());
        args.push(secs.to_string());
        args.push("-K".to_string());
        args.push(config_path.to_string_lossy().to_string());
        args.push("-i".to_string());
        args.push("-o".to_string());
        args.push(out_path.to_string_lossy().to_string());
        if req.method == "HEAD" {
            args.push("--head".to_string());
        } else {
            args.push("-X".to_string());
            args.push(req.method.clone());
            if let Some(p) = &body_path {
                args.push("--data-binary".to_string());
                args.push(format!("@{}", p.to_string_lossy()));
            }
        }
        args.push("-w".to_string());
        args.push(format!("\n__RICHER_CURL_SEQ_{i}__%{{exitcode}}\n"));
        ops.push((i, out_path, effective_timeout));
    }
    let mut results: Vec<Result<RawHttpResponse, String>> =
        (0..items.len()).map(|_| Err(String::new())).collect();
    for (i, pre) in pre_errors.into_iter().enumerate() {
        if let Some(e) = pre {
            results[i] = Err(e);
        }
    }
    if ops.is_empty() {
        return results;
    }
    let mut cmd = Command::new("curl");
    cmd.args(&args);
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    let child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            let msg = format!("curl spawn failed: {e}");
            for (i, _, _) in &ops {
                results[*i] = Err(msg.clone());
            }
            return results;
        }
    };
    let out = match child.wait_with_output() {
        Ok(o) => o,
        Err(e) => {
            let msg = format!("curl wait failed: {e}");
            for (i, _, _) in &ops {
                results[*i] = Err(msg.clone());
            }
            return results;
        }
    };
    let stdout = String::from_utf8_lossy(&out.stdout);
    let mut exits: Vec<Option<i32>> = vec![None; items.len()];
    for line in stdout.split('\n') {
        let Some(rest) = line.strip_prefix("__RICHER_CURL_SEQ_") else {
            continue;
        };
        let Some((idx_s, code_s)) = rest.split_once("__") else {
            continue;
        };
        let Ok(idx) = idx_s.parse::<usize>() else {
            continue;
        };
        if idx < exits.len() {
            if let Ok(code) = code_s.trim().parse::<i32>() {
                exits[idx] = Some(code);
            }
        }
    }
    for (i, out_path, effective_timeout) in ops {
        results[i] = match exits[i] {
            None => Err(format!(
                "curl batch 输出缺少请求 #{} 退出码",
                i
            )),
            Some(0) => match std::fs::read(&out_path) {
                Ok(bytes) => parse_curl_stdout(bytes).map(|(status, headers, body)| {
                    RawHttpResponse {
                        status,
                        headers,
                        body,
                    }
                }),
                Err(e) => Err(format!("curl batch 响应读取失败: {e}")),
            },
            Some(code) => Err(curl_failure_message(
                Some(code),
                effective_timeout,
                "",
            )),
        };
    }
    drop(dir);
    results
}

/// Production transport (safe `curl -K` config, `0600`, RAII cleanup).
pub struct SafeCurlTransport {
    pub timeout_ms: u64,
}

impl SafeCurlTransport {
    pub fn new() -> Self {
        Self { timeout_ms: 72_000 }
    }
    pub fn with_timeout_ms(mut self, timeout_ms: u64) -> Self {
        self.timeout_ms = timeout_ms;
        self
    }
}

impl Default for SafeCurlTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl RawHttpTransport for SafeCurlTransport {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String> {
        let timeout = if req.timeout_ms == 0 {
            self.timeout_ms
        } else {
            req.timeout_ms
        };
        run_curl_raw(req, timeout)
    }

    fn request_batch(&mut self, reqs: &[HttpRequest]) -> Vec<Result<RawHttpResponse, String>> {
        let default_timeout = self.timeout_ms;
        let items: Vec<(&HttpRequest, u64)> = reqs
            .iter()
            .map(|req| {
                let timeout = if req.timeout_ms == 0 {
                    default_timeout
                } else {
                    req.timeout_ms
                };
                (req, timeout)
            })
            .collect();
        run_curl_batch(&items)
    }
}

impl HttpTransport for SafeCurlTransport {
    fn request(&mut self, req: HttpRequest) -> Result<HttpResponse, String> {
        let raw = RawHttpTransport::request(self, &req)?;
        Ok(HttpResponse {
            status: raw.status,
            body: raw.body_string(),
        })
    }
}
