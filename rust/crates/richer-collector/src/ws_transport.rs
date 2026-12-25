//! Production WebSocket transport (WSS via system `openssl s_client`, plain
//! `ws://` via `std::net::TcpStream` for loopback/tests).
//!
//! Design:
//! - Pure protocol code lives in [`crate::ws_protocol`] (handshake, Sha-1
//!   accept key, masking, fragmentation, ping/pong/close).
//! - `connect()` spawns a connection thread that performs the HTTP Upgrade
//!   handshake and then pumps frames into an event queue polled by the host
//!   (`WsTransport::poll_event` -> `Collector::pump_ws`).
//! - Secret handling: the endpoint URL (which may contain the ANKR API key in
//!   its path) is sent to `openssl s_client` over **stdin** and never appears
//!   in argv, logs, or error messages. `openssl` argv carries only host/port/
//!   SNI for TLS verification. Subprocess is killed and reaped on close/
//!   terminate/drop; no shell interpolation is used.

use std::collections::VecDeque;
use std::io::{Read, Write};
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::sinks::{WsEvent, WsTransport, WS_CLOSED, WS_CONNECTING, WS_OPEN};
use crate::ws_protocol::{
    accept_key, build_handshake_request, encode_client_frame, encode_close_payload,
    find_header_end, handshake_key, random_mask, validate_handshake_response, FrameReader,
    IncomingEvent, DEFAULT_MAX_MESSAGE_BYTES, OPCODE_CLOSE, OPCODE_PING, OPCODE_PONG,
    OPCODE_TEXT,
};

/// Transport tuning (production defaults; tests may shorten timeouts).
#[derive(Debug, Clone)]
pub struct WsTransportConfig {
    pub connect_timeout_ms: u64,
    pub max_message_bytes: usize,
    pub openssl_program: String,
    /// Optional CA bundle (`openssl s_client -CAfile`) for private/test CAs.
    pub openssl_ca_file: Option<String>,
}

impl Default for WsTransportConfig {
    fn default() -> Self {
        Self {
            connect_timeout_ms: 15_000,
            max_message_bytes: DEFAULT_MAX_MESSAGE_BYTES,
            openssl_program: "openssl".to_string(),
            openssl_ca_file: None,
        }
    }
}

/// Parsed WebSocket endpoint. `path` may contain an API key: never log it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WsUrlParts {
    pub tls: bool,
    pub host: String,
    pub port: u16,
    pub host_header: String,
    pub path: String,
}

impl WsUrlParts {
    pub fn connect_addr(&self) -> String {
        if self.host.contains(':') {
            format!("[{}]:{}", self.host, self.port)
        } else {
            format!("{}:{}", self.host, self.port)
        }
    }
}

/// Parse `ws://` / `wss://` URLs without echoing the URL on errors.
pub fn parse_ws_url(url: &str) -> Result<WsUrlParts, String> {
    if url.is_empty() || url.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("WSS URL 格式非法（含空白或控制字符）".to_string());
    }
    let (tls, rest) = if let Some(r) = url.strip_prefix("wss://") {
        (true, r)
    } else if let Some(r) = url.strip_prefix("ws://") {
        (false, r)
    } else {
        return Err("WSS URL 格式非法（须为 wss://host/path 或 ws://host/path）".to_string());
    };
    let mut split_at = rest.len();
    for (i, ch) in rest.char_indices() {
        if ch == '/' || ch == '?' || ch == '#' {
            split_at = i;
            break;
        }
    }
    let authority = &rest[..split_at];
    let raw_tail = &rest[split_at..];
    // Strip URL fragment (RFC 7230 request-target must not carry `#fragment`).
    let tail = match raw_tail.find('#') {
        Some(i) => &raw_tail[..i],
        None => raw_tail,
    };
    if authority.is_empty() || authority.contains('@') {
        return Err("WSS URL 格式非法（authority 非法）".to_string());
    }
    let (host, port): (String, u16) = if authority.starts_with('[') {
        let close = authority
            .find(']')
            .ok_or_else(|| "WSS URL 格式非法（IPv6 缺少 ]）".to_string())?;
        let h = authority[1..close].to_string();
        let after = &authority[close + 1..];
        let p = if after.is_empty() {
            if tls { 443 } else { 80 }
        } else if let Some(ps) = after.strip_prefix(':') {
            parse_port(ps)?
        } else {
            return Err("WSS URL 格式非法（IPv6 端口段非法）".to_string());
        };
        (h, p)
    } else if let Some((h, ps)) = authority.rsplit_once(':') {
        if h.contains(':') {
            return Err("WSS URL 格式非法（authority 非法）".to_string());
        }
        (h.to_string(), parse_port(ps)?)
    } else {
        (authority.to_string(), if tls { 443 } else { 80 })
    };
    if host.is_empty() {
        return Err("WSS URL 格式非法（host 为空）".to_string());
    }
    let default_port = if tls { 443 } else { 80 };
    let host_display = if host.contains(':') {
        format!("[{}]", host)
    } else {
        host.clone()
    };
    let host_header = if port == default_port {
        host_display
    } else {
        format!("{host_display}:{port}")
    };
    let path = if tail.is_empty() {
        "/".to_string()
    } else if tail.starts_with('/') {
        tail.to_string()
    } else {
        format!("/{tail}")
    };
    Ok(WsUrlParts {
        tls,
        host,
        port,
        host_header,
        path,
    })
}

fn parse_port(s: &str) -> Result<u16, String> {
    if s.is_empty() || !s.chars().all(|c| c.is_ascii_digit()) {
        return Err("WSS URL 格式非法（端口非法）".to_string());
    }
    match s.parse::<u16>() {
        Ok(0) | Err(_) => Err("WSS URL 格式非法（端口非法）".to_string()),
        Ok(p) => Ok(p),
    }
}

/// Build `openssl s_client` argv (host/port/SNI only; no URL path/API key).
pub fn openssl_s_client_args(program: &str, host: &str, port: u16) -> Vec<String> {
    openssl_s_client_args_with_ca(program, host, port, None)
}

pub fn openssl_s_client_args_with_ca(
    program: &str,
    host: &str,
    port: u16,
    ca_file: Option<&str>,
) -> Vec<String> {
    let connect = if host.contains(':') {
        format!("[{host}]:{port}")
    } else {
        format!("{host}:{port}")
    };
    let mut args = vec![
        program.to_string(),
        "s_client".to_string(),
        "-quiet".to_string(),
        "-connect".to_string(),
        connect,
        "-servername".to_string(),
        host.to_string(),
        "-verify".to_string(),
        "5".to_string(),
        "-verify_return_error".to_string(),
        "-verify_hostname".to_string(),
        host.to_string(),
    ];
    if let Some(ca) = ca_file {
        args.push("-CAfile".to_string());
        args.push(ca.to_string());
    }
    args
}

/// Startup preflight: verify `openssl` exists and supports the strict
/// verification flags required for production WSS.
pub fn check_openssl_available() -> Result<(), String> {
    check_openssl_available_for("openssl")
}

pub fn check_openssl_available_for(program: &str) -> Result<(), String> {
    let ver = Command::new(program)
        .arg("version")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("无法执行 {program}（生产 WSS 依赖系统 openssl）: {e}"))?;
    if !ver.status.success() {
        return Err(format!("{program} version 返回非零退出码（生产 WSS 依赖系统 openssl）"));
    }
    let help = Command::new(program)
        .args(["s_client", "-help"])
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("无法执行 {program} s_client -help: {e}"))?;
    let mut text = String::from_utf8_lossy(&help.stdout).to_string();
    text.push_str(&String::from_utf8_lossy(&help.stderr));
    if !text.contains("-verify_hostname") || !text.contains("-verify_return_error") {
        return Err(format!(
            "{program} s_client 缺少严格证书校验选项（需要 -verify_hostname / -verify_return_error；请使用 OpenSSL 1.1.1+/3.x）"
        ));
    }
    Ok(())
}

enum WriterHandle {
    Tcp(TcpStream),
    Tls(Arc<Mutex<ChildStdin>>),
}

impl WriterHandle {
    fn write_all(&mut self, data: &[u8]) -> Result<(), String> {
        match self {
            WriterHandle::Tcp(s) => s
                .write_all(data)
                .and_then(|_| s.flush())
                .map_err(|e| format!("WS 写失败: {e}")),
            WriterHandle::Tls(stdin) => {
                let mut guard = match stdin.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard
                    .write_all(data)
                    .and_then(|_| guard.flush())
                    .map_err(|e| format!("WS 写失败: {e}"))
            }
        }
    }
}

struct Conn {
    generation: u64,
    writer: Mutex<Option<WriterHandle>>,
    child: Mutex<Option<Child>>,
    tcp_ctrl: Mutex<Option<TcpStream>>,
    stopped: AtomicBool,
    state: AtomicU8,
    opened: AtomicBool,
    timed_out: AtomicBool,
    close_emitted: AtomicBool,
    watchdog_cancel: Mutex<Option<Sender<()>>>,
}

impl Conn {
    fn new(generation: u64) -> Self {
        Self {
            generation,
            writer: Mutex::new(None),
            child: Mutex::new(None),
            tcp_ctrl: Mutex::new(None),
            stopped: AtomicBool::new(false),
            state: AtomicU8::new(WS_CONNECTING),
            opened: AtomicBool::new(false),
            timed_out: AtomicBool::new(false),
            close_emitted: AtomicBool::new(false),
            watchdog_cancel: Mutex::new(None),
        }
    }

    fn abort(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.state.store(WS_CLOSED, Ordering::SeqCst);
        if let Ok(mut w) = self.writer.lock() {
            *w = None;
        }
        if let Ok(mut cancel) = self.watchdog_cancel.lock() {
            if let Some(tx) = cancel.take() {
                let _ = tx.send(());
            }
        }
        if let Ok(mut ctrl) = self.tcp_ctrl.lock() {
            if let Some(sock) = ctrl.take() {
                let _ = sock.shutdown(Shutdown::Both);
            }
        }
        if let Ok(mut child) = self.child.lock() {
            if let Some(mut ch) = child.take() {
                let _ = ch.kill();
                let _ = ch.wait();
            }
        }
    }
}

struct EventQueue {
    items: Mutex<VecDeque<(u64, WsEvent)>>,
}

impl EventQueue {
    fn new() -> Self {
        Self {
            items: Mutex::new(VecDeque::new()),
        }
    }
    fn push(&self, generation: u64, ev: WsEvent) {
        if let Ok(mut g) = self.items.lock() {
            g.push_back((generation, ev));
        }
    }
    fn clear(&self) {
        if let Ok(mut g) = self.items.lock() {
            g.clear();
        }
    }
    fn take_for(&self, generation: u64) -> Option<WsEvent> {
        let mut g = match self.items.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        loop {
            let (gen, ev) = g.pop_front()?;
            if gen == generation {
                return Some(ev);
            }
        }
    }
}

/// Production threaded WebSocket transport implementing
/// `richer_collector::sinks::WsTransport`.
pub struct ThreadedWsTransport {
    cfg: WsTransportConfig,
    generation: u64,
    events: Arc<EventQueue>,
    conn: Option<Arc<Conn>>,
    thread: Option<JoinHandle<()>>,
}

impl ThreadedWsTransport {
    pub fn new() -> Self {
        Self::with_config(WsTransportConfig::default())
    }

    pub fn with_config(cfg: WsTransportConfig) -> Self {
        Self {
            cfg,
            generation: 0,
            events: Arc::new(EventQueue::new()),
            conn: None,
            thread: None,
        }
    }

    pub fn is_open(&self) -> bool {
        self.state() == WS_OPEN
    }

    /// Raw transport state (`WS_CONNECTING` / `WS_OPEN` / `WS_CLOSED`).
    pub fn state(&self) -> u8 {
        match &self.conn {
            Some(c) => c.state.load(Ordering::SeqCst),
            None => WS_CLOSED,
        }
    }

    pub fn generation(&self) -> u64 {
        self.generation
    }

    fn shutdown_current(&mut self) {
        if let Some(conn) = self.conn.take() {
            conn.abort();
        }
        if let Some(h) = self.thread.take() {
            let _ = h.join();
        }
    }

}

impl Default for ThreadedWsTransport {
    fn default() -> Self {
        Self::new()
    }
}

impl Drop for ThreadedWsTransport {
    fn drop(&mut self) {
        self.shutdown_current();
    }
}

impl WsTransport for ThreadedWsTransport {
    fn connect(&mut self, url: &str) {
        self.shutdown_current();
        self.generation = self.generation.wrapping_add(1);
        let generation = self.generation;
        self.events.clear();
        let parts = match parse_ws_url(url) {
            Ok(p) => p,
            Err(msg) => {
                self.events.push(generation, WsEvent::Error(msg.clone()));
                self.events.push(
                    generation,
                    WsEvent::Close {
                        code: 1006,
                        reason: msg,
                    },
                );
                return;
            }
        };
        let key = match handshake_key() {
            Ok(k) => k,
            Err(msg) => {
                self.events.push(generation, WsEvent::Error(msg.clone()));
                self.events.push(
                    generation,
                    WsEvent::Close {
                        code: 1006,
                        reason: msg,
                    },
                );
                return;
            }
        };
        let conn = Arc::new(Conn::new(generation));
        let events = self.events.clone();
        let cfg = self.cfg.clone();
        // Watchdog cancels itself via channel on open/abort; enforces the
        // handshake timeout for TLS subprocess reads (pipe has no timeout).
        let (tx, rx) = mpsc::channel::<()>();
        match conn.watchdog_cancel.lock() {
            Ok(mut g) => *g = Some(tx),
            Err(p) => *p.into_inner() = Some(tx),
        }
        let conn_wd = conn.clone();
        let timeout_ms = cfg.connect_timeout_ms;
        let _watchdog = thread::spawn(move || {
            if let Err(RecvTimeoutError::Timeout) =
                rx.recv_timeout(Duration::from_millis(timeout_ms))
            {
                if !conn_wd.opened.load(Ordering::SeqCst)
                    && !conn_wd.stopped.load(Ordering::SeqCst)
                {
                    conn_wd.timed_out.store(true, Ordering::SeqCst);
                    conn_wd.abort();
                }
            }
        });
        let conn_thread = conn.clone();
        let ev_thread = events.clone();
        let handle = thread::spawn(move || {
            run_connection(&parts, &key, &conn_thread, &ev_thread, generation, &cfg);
        });
        self.conn = Some(conn);
        self.thread = Some(handle);
    }

    fn send_text(&mut self, text: &str) {
        if let Some(conn) = &self.conn {
            send_opcode(conn, &self.events, OPCODE_TEXT, text.as_bytes());
        }
    }

    fn ping(&mut self) {
        if let Some(conn) = &self.conn {
            send_opcode(conn, &self.events, OPCODE_PING, b"");
        }
    }

    fn close(&mut self) {
        if let Some(conn) = &self.conn {
            let payload = encode_close_payload(1000, "");
            let _ = write_frame(conn, OPCODE_CLOSE, &payload);
            conn.abort();
        }
    }

    fn terminate(&mut self) {
        if let Some(conn) = &self.conn {
            conn.abort();
        }
    }

    fn poll_event(&mut self) -> Option<WsEvent> {
        self.events.take_for(self.generation)
    }
}

fn write_frame(conn: &Conn, opcode: u8, payload: &[u8]) -> Result<(), String> {
    let mask = random_mask()?;
    let frame = encode_client_frame(opcode, payload, mask);
    let mut guard = match conn.writer.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    };
    match guard.as_mut() {
        Some(w) => w.write_all(&frame),
        None => Err("WS 未连接".to_string()),
    }
}

fn send_opcode(conn: &Arc<Conn>, events: &Arc<EventQueue>, opcode: u8, payload: &[u8]) {
    if conn.stopped.load(Ordering::SeqCst) {
        return;
    }
    if conn.state.load(Ordering::SeqCst) != WS_OPEN {
        return;
    }
    if let Err(msg) = write_frame(conn, opcode, payload) {
        report_failure(conn, events, &msg);
    }
}

fn report_failure(conn: &Arc<Conn>, events: &Arc<EventQueue>, msg: &str) {
    events.push(conn.generation, WsEvent::Error(msg.to_string()));
    emit_close_once(conn, events, 1006, msg);
    conn.abort();
}

fn emit_close_once(conn: &Conn, events: &Arc<EventQueue>, code: i64, reason: &str) {
    if !conn.close_emitted.swap(true, Ordering::SeqCst) {
        events.push(
            conn.generation,
            WsEvent::Close {
                code,
                reason: reason.to_string(),
            },
        );
    }
}

fn run_connection(
    parts: &WsUrlParts,
    key: &str,
    conn: &Arc<Conn>,
    events: &Arc<EventQueue>,
    generation: u64,
    cfg: &WsTransportConfig,
) {
    // ── establish byte stream ──────────────────────────────────────────
    let (mut reader, mut writer): (Box<dyn Read + Send>, WriterHandle) = if parts.tls {
        let args = openssl_s_client_args_with_ca(
            &cfg.openssl_program,
            &parts.host,
            parts.port,
            cfg.openssl_ca_file.as_deref(),
        );
        let mut cmd = Command::new(&args[0]);
        cmd.args(&args[1..]);
        cmd.stdin(Stdio::piped());
        cmd.stdout(Stdio::piped());
        cmd.stderr(Stdio::null());
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                report_failure(conn, events, &format!("openssl 启动失败: {e}"));
                return;
            }
        };
        let stdin = match child.stdin.take() {
            Some(s) => s,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                report_failure(conn, events, "openssl 缺少 stdin 管道");
                return;
            }
        };
        let stdout = match child.stdout.take() {
            Some(s) => s,
            None => {
                let _ = child.kill();
                let _ = child.wait();
                report_failure(conn, events, "openssl 缺少 stdout 管道");
                return;
            }
        };
        match conn.child.lock() {
            Ok(mut g) => *g = Some(child),
            Err(p) => *p.into_inner() = Some(child),
        }
        let stdin = Arc::new(Mutex::new(stdin));
        (Box::new(stdout), WriterHandle::Tls(stdin))
    } else {
        let timeout = Duration::from_millis(cfg.connect_timeout_ms.min(60_000));
        let addrs = match parts.connect_addr().to_socket_addrs() {
            Ok(a) => a,
            Err(e) => {
                report_failure(conn, events, &format!("WSS 域名解析失败: {e}"));
                return;
            }
        };
        let mut stream: Option<TcpStream> = None;
        let mut last_err = String::new();
        for addr in addrs {
            match TcpStream::connect_timeout(&addr, timeout) {
                Ok(s) => {
                    stream = Some(s);
                    break;
                }
                Err(e) => last_err = e.to_string(),
            }
        }
        let stream = match stream {
            Some(s) => s,
            None => {
                report_failure(
                    conn,
                    events,
                    &format!("WSS TCP 连接失败: {last_err}"),
                );
                return;
            }
        };
        let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
        let writer_stream = match stream.try_clone() {
            Ok(s) => s,
            Err(e) => {
                report_failure(conn, events, &format!("WSS socket clone 失败: {e}"));
                return;
            }
        };
        let ctrl_stream = match stream.try_clone() {
            Ok(s) => s,
            Err(e) => {
                report_failure(conn, events, &format!("WSS socket clone 失败: {e}"));
                return;
            }
        };
        match conn.tcp_ctrl.lock() {
            Ok(mut g) => *g = Some(ctrl_stream),
            Err(p) => *p.into_inner() = Some(ctrl_stream),
        }
        (Box::new(stream), WriterHandle::Tcp(writer_stream))
    };

    // ── HTTP Upgrade handshake (request carries endpoint path on stdin /
    // socket only; never argv or logs) ────────────────────────────────
    let req = build_handshake_request(&parts.host_header, &parts.path, key);
    if let Err(msg) = writer.write_all(req.as_bytes()) {
        report_failure(conn, events, &msg);
        return;
    }
    drop(req);
    let expected = accept_key(key);
    let mut buf: Vec<u8> = Vec::new();
    let mut chunk = [0u8; 4096];
    let deadline = Instant::now() + Duration::from_millis(cfg.connect_timeout_ms);
    let head_info = loop {
        match reader.read(&mut chunk) {
            Ok(0) => {
                let msg = if conn.timed_out.load(Ordering::SeqCst) {
                    "WSS 连接超时"
                } else {
                    "WSS 握手期间连接被关闭"
                };
                report_failure(conn, events, msg);
                return;
            }
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some((head_end, sep)) = find_header_end(&buf) {
                    let head = buf[..head_end].to_vec();
                    let leftover = buf[head_end + sep..].to_vec();
                    break (head, leftover);
                }
                if buf.len() > 64 * 1024 {
                    report_failure(conn, events, "WSS 握手响应头过大");
                    return;
                }
            }
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut
                    || e.kind() == std::io::ErrorKind::Interrupted =>
            {
                if conn.stopped.load(Ordering::SeqCst) {
                    conn.abort();
                    return;
                }
                if !parts.tls && Instant::now() >= deadline {
                    report_failure(conn, events, "WSS 连接超时");
                    return;
                }
                if parts.tls && conn.timed_out.load(Ordering::SeqCst) {
                    report_failure(conn, events, "WSS 连接超时");
                    return;
                }
            }
            Err(e) => {
                report_failure(conn, events, &format!("WSS 握手读取失败: {e}"));
                return;
            }
        }
    };
    let (head, leftover) = head_info;
    if let Err(msg) = validate_handshake_response(&head, &expected) {
        report_failure(conn, events, &msg);
        return;
    }
    // Handshake succeeded: publish writer and emit Open.
    if conn.stopped.load(Ordering::SeqCst) {
        conn.abort();
        return;
    }
    match conn.writer.lock() {
        Ok(mut g) => *g = Some(writer),
        Err(p) => *p.into_inner() = Some(writer),
    }
    conn.state.store(WS_OPEN, Ordering::SeqCst);
    conn.opened.store(true, Ordering::SeqCst);
    if let Ok(mut cancel) = conn.watchdog_cancel.lock() {
        if let Some(tx) = cancel.take() {
            let _ = tx.send(());
        }
    }
    events.push(generation, WsEvent::Open);

    // ── frame pump ────────────────────────────────────────────────────
    let mut frames = FrameReader::new(cfg.max_message_bytes);
    if !leftover.is_empty() {
        frames.push(&leftover);
    }
    loop {
        process_frames(conn, events, &mut frames, &mut reader);
        if conn.stopped.load(Ordering::SeqCst) {
            break;
        }
        match reader.read(&mut chunk) {
            Ok(0) => {
                if conn.stopped.load(Ordering::SeqCst) {
                    break;
                }
                report_failure(conn, events, "WSS 连接关闭(EOF)");
                break;
            }
            Ok(n) => frames.push(&chunk[..n]),
            Err(e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut
                    || e.kind() == std::io::ErrorKind::Interrupted =>
            {
                if conn.timed_out.load(Ordering::SeqCst) && !conn.opened.load(Ordering::SeqCst) {
                    report_failure(conn, events, "WSS 连接超时");
                    break;
                }
                continue;
            }
            Err(e) => {
                if conn.stopped.load(Ordering::SeqCst) {
                    break;
                }
                report_failure(conn, events, &format!("WSS 读取失败: {e}"));
                break;
            }
        }
    }
    conn.abort();
}

/// Drain complete frames from the reader; returns true if a close frame ended
/// the connection.
fn process_frames(
    conn: &Arc<Conn>,
    events: &Arc<EventQueue>,
    frames: &mut FrameReader,
    _reader: &mut Box<dyn Read + Send>,
) {
    loop {
        match frames.next_event() {
            Ok(None) => return,
            Ok(Some(ev)) => match ev {
                IncomingEvent::Ping(payload) => {
                    if let Err(msg) = write_frame(conn, OPCODE_PONG, &payload) {
                        report_failure(conn, events, &msg);
                        return;
                    }
                }
                IncomingEvent::Pong(_) => {}
                IncomingEvent::Text(text) => {
                    events.push(conn.generation, WsEvent::Text(text));
                }
                IncomingEvent::Binary(_) => {
                    // Collector/ANKR protocol is JSON text; ignore binary.
                }
                IncomingEvent::Close { code, reason } => {
                    let close_code = code.unwrap_or(1000);
                    let _ = write_frame(
                        conn,
                        OPCODE_CLOSE,
                        &encode_close_payload(close_code, ""),
                    );
                    emit_close_once(conn, events, close_code as i64, &reason);
                    conn.stopped.store(true, Ordering::SeqCst);
                    conn.abort();
                    return;
                }
            },
            Err(msg) => {
                let _ = write_frame(conn, OPCODE_CLOSE, &encode_close_payload(1002, ""));
                report_failure(conn, events, &msg);
                return;
            }
        }
    }
}

// Keep timeout helper exported for host-level startup checks.
pub fn ws_transport_config_default() -> WsTransportConfig {
    WsTransportConfig::default()
}

