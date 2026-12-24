//! Production HTTP transport over the system `curl` binary (safe `-K` mode).
//!
//! The workspace has no approved HTTP/TLS cargo dependency in this offline
//! tree, so the production adapters delegate TLS to `curl` exactly like the
//! `richer-web` binary. Secrets (the PostgREST service key, RPC URLs, Telegram
//! bot token URLs) are rendered into a `0600` temp `curl -K` config file and
//! never appear in argv; the file is removed by RAII on every exit path.

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};

#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;

use richer_supabase::{HttpRequest, HttpResponse, HttpTransport};

static CONFIG_SEQ: AtomicU64 = AtomicU64::new(0);

/// Full HTTP response including headers (needed for PostgREST `Content-Range`
/// exact counts; `richer_supabase::HttpResponse` only carries status + body).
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

/// Injected HTTP transport for production PostgREST/Telegram/RPC adapters.
/// `Send` so the store can live behind `Arc` / `Mutex` on multi-thread callers.
pub trait RawHttpTransport: Send {
    fn request(&mut self, req: &HttpRequest) -> Result<RawHttpResponse, String>;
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
/// Not called during CLI `--dry-run` (must stay zero-spawn/zero-I/O). The
/// production non-dry-run path currently fails loud earlier with
/// `WSS_TRANSPORT_UNAVAILABLE`; when the real collector transport lands, call
/// this once during non-dry-run startup before issuing HTTP requests.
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

/// RAII handle to a `0600` `curl -K` config file; removing the file on drop.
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
        let path = dir.join(format!("richer-engine-curl-{pid}-{seq}-{attempt}.conf"));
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
pub fn parse_curl_stdout(mut data: Vec<u8>) -> (u16, Vec<(String, String)>, Vec<u8>) {
    let mut all_headers: Vec<(String, String)> = Vec::new();
    let mut status: u16 = 500;
    loop {
        if !data.starts_with(b"HTTP/") && !data.starts_with(b"http/") {
            break;
        }
        let crlf_pos = data.windows(4).position(|w| w == b"\r\n\r\n");
        let lf_pos = data.windows(2).position(|w| w == b"\n\n");
        let (head_end, sep_len) = match (crlf_pos, lf_pos) {
            (Some(i), _) => (i, 4usize),
            (None, Some(i)) => (i, 2usize),
            (None, None) => break,
        };
        let head = String::from_utf8_lossy(&data[..head_end]).to_string();
        let lines: Vec<&str> = head.lines().collect();
        let first = lines.first().copied().unwrap_or("");
        let code = first
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse::<u16>().ok())
            .unwrap_or(500);
        data = data[head_end + sep_len..].to_vec();
        if code == 100 {
            continue;
        }
        status = code;
        all_headers.clear();
        for line in lines.iter().skip(1) {
            if let Some(idx) = line.find(':') {
                let k = line[..idx].trim().to_ascii_lowercase();
                let v = line[idx + 1..].trim().to_string();
                all_headers.push((k, v));
            }
        }
    }
    (status, all_headers, data)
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
        if out.status.code() == Some(28) {
            return Err(format!(
                "请求超时（超过 {} 秒）",
                richer_core::jsnum::number_to_string(effective_timeout as f64 / 1000.0)
            ));
        }
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "请求超时或失败".to_string()
        } else {
            stderr
        });
    }
    let (status, headers, body) = parse_curl_stdout(out.stdout);
    Ok(RawHttpResponse {
        status,
        headers,
        body,
    })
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
