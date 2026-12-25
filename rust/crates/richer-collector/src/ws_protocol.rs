//! Pure WebSocket (RFC 6455) protocol helpers for the production WSS transport.
//!
//! No I/O and no external crates: HTTP Upgrade handshake request/validation,
//! SHA-1 + base64 accept-key check, client-masked frame encoding, server frame
//! decoding (extended lengths, masking, fragmentation, ping/pong/close).
//!
//! Security: the handshake request (which carries the endpoint path / API key)
//! is returned as an in-memory string and must never be put into argv or
//! logged. Errors never echo the request bytes.

use richer_core::crypto::base64_encode;

pub const WS_GUID: &str = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
pub const DEFAULT_MAX_MESSAGE_BYTES: usize = 16 * 1024 * 1024;
const MAX_CONTROL_PAYLOAD: usize = 125;

pub const OPCODE_CONTINUATION: u8 = 0x0;
pub const OPCODE_TEXT: u8 = 0x1;
pub const OPCODE_BINARY: u8 = 0x2;
pub const OPCODE_CLOSE: u8 = 0x8;
pub const OPCODE_PING: u8 = 0x9;
pub const OPCODE_PONG: u8 = 0xA;

/// Self-contained SHA-1 (RFC 3174).
pub fn sha1(data: &[u8]) -> [u8; 20] {
    let mut h0: u32 = 0x6745_2301;
    let mut h1: u32 = 0xEFCD_AB89;
    let mut h2: u32 = 0x98BA_DCFE;
    let mut h3: u32 = 0x1032_5476;
    let mut h4: u32 = 0xC3D2_E1F0;
    let ml = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&ml.to_be_bytes());
    for chunk in msg.chunks(64) {
        if chunk.len() != 64 {
            break;
        }
        let mut w = [0u32; 80];
        for i in 0..16 {
            let base = i * 4;
            w[i] = u32::from_be_bytes([
                chunk[base],
                chunk[base + 1],
                chunk[base + 2],
                chunk[base + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A82_7999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9_EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1B_BCDC),
                _ => (b ^ c ^ d, 0xCA62_C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    let mut out = [0u8; 20];
    out[0..4].copy_from_slice(&h0.to_be_bytes());
    out[4..8].copy_from_slice(&h1.to_be_bytes());
    out[8..12].copy_from_slice(&h2.to_be_bytes());
    out[12..16].copy_from_slice(&h3.to_be_bytes());
    out[16..20].copy_from_slice(&h4.to_be_bytes());
    out
}

/// `Sec-WebSocket-Accept = base64(sha1(key + GUID))`.
pub fn accept_key(sec_websocket_key: &str) -> String {
    let mut input = Vec::with_capacity(sec_websocket_key.len() + WS_GUID.len());
    input.extend_from_slice(sec_websocket_key.as_bytes());
    input.extend_from_slice(WS_GUID.as_bytes());
    base64_encode(&sha1(&input))
}

/// Build the HTTP/1.1 Upgrade request. The caller must send it over a private
/// channel (stdin / TCP/TLS socket), never argv or logs.
pub fn build_handshake_request(
    host_header: &str,
    path_and_query: &str,
    sec_websocket_key: &str,
) -> String {
    let path = if path_and_query.starts_with('/') {
        path_and_query.to_string()
    } else {
        format!("/{path_and_query}")
    };
    format!(
        "GET {path} HTTP/1.1\r\nHost: {host_header}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {sec_websocket_key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
}

/// Find end of HTTP header block (`\r\n\r\n` or `\n\n`), returning
/// `(head_end, separator_len)`.
pub fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
        return Some((pos, 4));
    }
    buf.windows(2)
        .position(|w| w == b"\n\n")
        .map(|pos| (pos, 2))
}

/// Validate the HTTP Upgrade response head against the expected accept key.
/// Returns `(status_code, headers_lowercase)`.
pub fn validate_handshake_response(
    head: &[u8],
    expected_accept: &str,
) -> Result<(u16, Vec<(String, String)>), String> {
    let text = std::str::from_utf8(head)
        .map_err(|_| "WebSocket 握手响应不是合法 UTF-8".to_string())?;
    let mut lines = text.split('\n').map(|l| l.trim_end_matches('\r'));
    let status_line = lines.next().unwrap_or("");
    let mut parts = status_line.split_whitespace();
    let version = parts.next().unwrap_or("");
    if !version.starts_with("HTTP/") {
        return Err("WebSocket 握手响应缺少 HTTP 状态行".to_string());
    }
    let code = parts
        .next()
        .and_then(|s| s.parse::<u16>().ok())
        .ok_or_else(|| "WebSocket 握手状态码非法".to_string())?;
    if code != 101 {
        return Err(format!("WebSocket 握手失败: HTTP {code}"));
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        if line.is_empty() {
            continue;
        }
        if let Some(idx) = line.find(':') {
            let k = line[..idx].trim().to_ascii_lowercase();
            let v = line[idx + 1..].trim().to_string();
            headers.push((k, v));
        }
    }
    let get = |name: &str| -> Option<&str> {
        headers
            .iter()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.as_str())
    };
    let upgrade = get("upgrade").unwrap_or("").to_ascii_lowercase();
    if upgrade != "websocket" {
        return Err("WebSocket 握手响应缺少 Upgrade: websocket".to_string());
    }
    let conn = get("connection").unwrap_or("").to_ascii_lowercase();
    if !conn.split(',').any(|p| p.trim() == "upgrade") {
        return Err("WebSocket 握手响应缺少 Connection: Upgrade".to_string());
    }
    let accept = get("sec-websocket-accept").unwrap_or("");
    if accept != expected_accept {
        return Err("WebSocket 握手 Sec-WebSocket-Accept 校验失败".to_string());
    }
    Ok((code, headers))
}

/// Read cryptographically strong bytes from `/dev/urandom` (no fallback —
/// fail-closed if unavailable).
pub fn random_bytes(len: usize) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let mut f = std::fs::File::open("/dev/urandom")
        .map_err(|e| format!("打开 /dev/urandom 失败: {e}"))?;
    let mut out = vec![0u8; len];
    f.read_exact(&mut out)
        .map_err(|e| format!("读取 /dev/urandom 失败: {e}"))?;
    Ok(out)
}

pub fn handshake_key() -> Result<String, String> {
    let bytes = random_bytes(16)?;
    Ok(base64_encode(&bytes))
}

pub fn random_mask() -> Result<[u8; 4], String> {
    let bytes = random_bytes(4)?;
    let mut out = [0u8; 4];
    for (i, b) in bytes.iter().enumerate().take(4) {
        out[i] = *b;
    }
    Ok(out)
}

fn apply_mask(payload: &mut [u8], mask: [u8; 4]) {
    for (i, b) in payload.iter_mut().enumerate() {
        *b ^= mask[i % 4];
    }
}

/// Encode one client frame. Client-to-server frames MUST be masked.
pub fn encode_client_frame(opcode: u8, payload: &[u8], mask: [u8; 4]) -> Vec<u8> {
    let len = payload.len();
    let mut out = Vec::with_capacity(len + 14);
    out.push(0x80 | (opcode & 0x0f));
    if len <= 125 {
        out.push(0x80 | len as u8);
    } else if len <= 0xffff {
        out.push(0x80 | 126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(0x80 | 127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(&mask);
    let start = out.len();
    out.extend_from_slice(payload);
    apply_mask(&mut out[start..], mask);
    out
}

/// Encode an unmasked server frame (test harness helper).
pub fn encode_server_frame(fin: bool, opcode: u8, payload: &[u8]) -> Vec<u8> {
    let len = payload.len();
    let mut out = Vec::with_capacity(len + 10);
    out.push(if fin { 0x80 | (opcode & 0x0f) } else { opcode & 0x0f });
    if len <= 125 {
        out.push(len as u8);
    } else if len <= 0xffff {
        out.push(126);
        out.extend_from_slice(&(len as u16).to_be_bytes());
    } else {
        out.push(127);
        out.extend_from_slice(&(len as u64).to_be_bytes());
    }
    out.extend_from_slice(payload);
    out
}

pub fn encode_close_payload(code: u16, reason: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(2 + reason.len());
    out.extend_from_slice(&code.to_be_bytes());
    out.extend_from_slice(reason.as_bytes());
    out
}

/// Event produced by decoding incoming frames (control frames surface
/// immediately; fragmented data is assembled before emitting Text/Binary).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IncomingEvent {
    Text(String),
    Binary(Vec<u8>),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close { code: Option<u16>, reason: String },
}

/// Incremental frame decoder + message assembler.
pub struct FrameReader {
    buf: Vec<u8>,
    max_message_bytes: usize,
    fragment_opcode: Option<u8>,
    fragment_data: Vec<u8>,
    /// `true`: decoding server→client frames (RFC 6455 §5.1: masked frames
    /// MUST fail). `false`: test/server-side decoding of client→server frames
    /// (masked expected/allowed).
    reject_masked: bool,
}

impl FrameReader {
    /// Client-side decoder for server→client frames (rejects masked frames).
    pub fn new(max_message_bytes: usize) -> Self {
        Self {
            buf: Vec::new(),
            max_message_bytes,
            fragment_opcode: None,
            fragment_data: Vec::new(),
            reject_masked: true,
        }
    }

    /// Decoder for client→server frames (used by loopback test servers):
    /// accepts masked/unmasked frames and strips the mask.
    pub fn new_for_client_frames(max_message_bytes: usize) -> Self {
        Self {
            buf: Vec::new(),
            max_message_bytes,
            fragment_opcode: None,
            fragment_data: Vec::new(),
            reject_masked: false,
        }
    }

    pub fn push(&mut self, chunk: &[u8]) {
        self.buf.extend_from_slice(chunk);
    }

    pub fn buffered_len(&self) -> usize {
        self.buf.len()
    }

    /// Parse and return the next complete event, or `Ok(None)` if more bytes
    /// are needed. Malformed frames return `Err` (caller must close).
    pub fn next_event(&mut self) -> Result<Option<IncomingEvent>, String> {
        loop {
            let frame = match self.take_frame()? {
                Some(f) => f,
                None => return Ok(None),
            };
            match frame {
                RawFrame::Control { opcode, payload } => {
                    return match opcode {
                        OPCODE_PING => Ok(Some(IncomingEvent::Ping(payload))),
                        OPCODE_PONG => Ok(Some(IncomingEvent::Pong(payload))),
                        OPCODE_CLOSE => {
                            let (code, reason) = parse_close_payload(&payload)?;
                            Ok(Some(IncomingEvent::Close { code, reason }))
                        }
                        _ => Err("未知控制帧 opcode".to_string()),
                    };
                }
                RawFrame::Data { fin, opcode, payload } => match opcode {
                    OPCODE_CONTINUATION => {
                        let expect = match self.fragment_opcode {
                            Some(o) => o,
                            None => return Err("收到无起始帧的 continuation 帧".to_string()),
                        };
                        if self.fragment_data.len() + payload.len() > self.max_message_bytes {
                            return Err("WebSocket 消息超过最大长度限制".to_string());
                        }
                        self.fragment_data.extend_from_slice(&payload);
                        if fin {
                            let data = std::mem::take(&mut self.fragment_data);
                            self.fragment_opcode = None;
                            if let Some(ev) = finish_data_message(expect, data)? {
                                return Ok(Some(ev));
                            }
                        }
                    }
                    OPCODE_TEXT | OPCODE_BINARY => {
                        if self.fragment_opcode.is_some() {
                            return Err("上一分片消息未结束即收到新数据帧".to_string());
                        }
                        if payload.len() > self.max_message_bytes {
                            return Err("WebSocket 消息超过最大长度限制".to_string());
                        }
                        if fin {
                            if let Some(ev) = finish_data_message(opcode, payload)? {
                                return Ok(Some(ev));
                            }
                        } else {
                            self.fragment_opcode = Some(opcode);
                            self.fragment_data = payload;
                        }
                    }
                    _ => return Err("未知数据帧 opcode".to_string()),
                },
            }
        }
    }

    fn take_frame(&mut self) -> Result<Option<RawFrame>, String> {
        if self.buf.len() < 2 {
            return Ok(None);
        }
        let b0 = self.buf[0];
        let b1 = self.buf[1];
        if b0 & 0x70 != 0 {
            return Err("WebSocket 帧 RSV 位非零（未协商扩展）".to_string());
        }
        let fin = b0 & 0x80 != 0;
        let opcode = b0 & 0x0f;
        let masked = b1 & 0x80 != 0;
        if masked && self.reject_masked {
            return Err("服务端帧不得掩码（RFC 6455 §5.1）".to_string());
        }
        let len7 = (b1 & 0x7f) as usize;
        let mut offset = 2usize;
        let payload_len: usize = if len7 <= 125 {
            len7
        } else if len7 == 126 {
            if self.buf.len() < offset + 2 {
                return Ok(None);
            }
            let n = u16::from_be_bytes([self.buf[offset], self.buf[offset + 1]]) as usize;
            offset += 2;
            if n < 126 {
                return Err("WebSocket 帧长度非最小编码".to_string());
            }
            n
        } else {
            if self.buf.len() < offset + 8 {
                return Ok(None);
            }
            let mut b = [0u8; 8];
            b.copy_from_slice(&self.buf[offset..offset + 8]);
            offset += 8;
            let n = u64::from_be_bytes(b);
            if n & (1u64 << 63) != 0 {
                return Err("WebSocket 帧长度最高位非法".to_string());
            }
            if n <= 0xffff {
                return Err("WebSocket 帧长度非最小编码".to_string());
            }
            if n > usize::MAX as u64 {
                return Err("WebSocket 帧长度溢出".to_string());
            }
            n as usize
        };
        let is_control = opcode & 0x08 != 0;
        if is_control {
            if !fin {
                return Err("控制帧不得分片".to_string());
            }
            if payload_len > MAX_CONTROL_PAYLOAD {
                return Err("控制帧负载超过 125 字节".to_string());
            }
        }
        if payload_len > self.max_message_bytes.max(MAX_CONTROL_PAYLOAD) {
            return Err("WebSocket 帧超过最大长度限制".to_string());
        }
        let mask_bytes = if masked {
            if self.buf.len() < offset + 4 {
                return Ok(None);
            }
            let mut m = [0u8; 4];
            m.copy_from_slice(&self.buf[offset..offset + 4]);
            offset += 4;
            Some(m)
        } else {
            None
        };
        let total = offset
            .checked_add(payload_len)
            .ok_or_else(|| "WebSocket 帧长度溢出".to_string())?;
        if self.buf.len() < total {
            return Ok(None);
        }
        let mut payload = self.buf[offset..total].to_vec();
        if let Some(m) = mask_bytes {
            apply_mask(&mut payload, m);
        }
        self.buf.drain(..total);
        if is_control {
            Ok(Some(RawFrame::Control { opcode, payload }))
        } else {
            Ok(Some(RawFrame::Data { fin, opcode, payload }))
        }
    }
}

enum RawFrame {
    Data {
        fin: bool,
        opcode: u8,
        payload: Vec<u8>,
    },
    Control {
        opcode: u8,
        payload: Vec<u8>,
    },
}

fn finish_data_message(opcode: u8, data: Vec<u8>) -> Result<Option<IncomingEvent>, String> {
    match opcode {
        OPCODE_TEXT => match String::from_utf8(data) {
            Ok(s) => Ok(Some(IncomingEvent::Text(s))),
            Err(_) => Err("WebSocket 文本帧不是合法 UTF-8".to_string()),
        },
        OPCODE_BINARY => Ok(Some(IncomingEvent::Binary(data))),
        _ => Err("不支持的 WebSocket 数据 opcode".to_string()),
    }
}

fn parse_close_payload(payload: &[u8]) -> Result<(Option<u16>, String), String> {
    if payload.is_empty() {
        return Ok((None, String::new()));
    }
    if payload.len() == 1 {
        return Err("WebSocket close 帧负载非法（1 字节）".to_string());
    }
    if payload.len() > MAX_CONTROL_PAYLOAD {
        return Err("WebSocket close 帧负载过长".to_string());
    }
    let code = u16::from_be_bytes([payload[0], payload[1]]);
    let valid_code = matches!(code, 1000..=1003 | 1007..=1014 | 3000..=4999);
    if !valid_code {
        return Err(format!("WebSocket close 帧 code 非法: {code}"));
    }
    let reason = String::from_utf8(payload[2..].to_vec())
        .map_err(|_| "WebSocket close 帧 reason 不是合法 UTF-8".to_string())?;
    Ok((Some(code), reason))
}

