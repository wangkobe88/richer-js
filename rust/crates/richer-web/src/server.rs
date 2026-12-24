//! Minimal HTTP/1.1 adapter over `std::net::TcpListener` (no external crates;
//! O-15 production adapter layer — the only module in `richer-web` that touches
//! sockets). Request handling is delegated to the pure `WebApp::handle` pipeline.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use crate::app::WebApp;
use crate::http::{reason_phrase, Request, Response};
use crate::time_fmt::{clock_now_ms, http_date_from_ms};

const MAX_HEADER_BYTES: usize = 64 * 1024;
const IO_TIMEOUT_SECS: u64 = 60;

pub struct Server {
    listener: TcpListener,
    local_addr: SocketAddr,
    app: Arc<WebApp>,
}

impl Server {
    pub fn bind(host: &str, port: u16, app: Arc<WebApp>) -> io::Result<Self> {
        let listener = TcpListener::bind((host, port))?;
        let local_addr = listener.local_addr()?;
        Ok(Self {
            listener,
            local_addr,
            app,
        })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    /// Blocking accept loop (one thread per connection; keep-alive supported).
    pub fn serve(self) -> io::Result<()> {
        let stop = Arc::new(AtomicBool::new(false));
        self.serve_until(stop)
    }

    /// Accept loop with a cooperative stop flag (used by tests / graceful exits).
    pub fn serve_until(self, stop: Arc<AtomicBool>) -> io::Result<()> {
        self.listener.set_nonblocking(true)?;
        loop {
            if stop.load(Ordering::SeqCst) {
                break;
            }
            match self.listener.accept() {
                Ok((stream, _peer)) => {
                    let app = self.app.clone();
                    let _ = stream.set_nonblocking(false);
                    let _ = stream.set_read_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)));
                    let _ = stream.set_write_timeout(Some(Duration::from_secs(IO_TIMEOUT_SECS)));
                    let _ = thread::Builder::new()
                        .name("richer-web-conn".to_string())
                        .spawn(move || {
                            let _ = handle_connection(stream, app);
                        });
                }
                Err(err) if err.kind() == io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(2));
                }
                Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }
}

fn handle_connection(stream: TcpStream, app: Arc<WebApp>) -> io::Result<()> {
    let writer_stream = stream.try_clone()?;
    let mut writer = writer_stream;
    let mut reader = BufReader::new(stream);
    loop {
        let request_line = match read_line_limited(&mut reader, MAX_HEADER_BYTES)? {
            None => break,
            Some(line) => line,
        };
        if request_line.is_empty() {
            continue;
        }
        let parts: Vec<&str> = request_line.split_whitespace().collect();
        if parts.len() < 3 {
            write_bad_request(&mut writer)?;
            break;
        }
        let method = parts[0].to_ascii_uppercase();
        let target = parts[1].to_string();
        let version = parts[2].to_string();

        let mut headers: Vec<(String, String)> = Vec::new();
        let mut header_bytes = 0usize;
        loop {
            let line = match read_line_limited(&mut reader, MAX_HEADER_BYTES)? {
                None => return Ok(()),
                Some(l) => l,
            };
            if line.is_empty() {
                break;
            }
            header_bytes += line.len();
            if header_bytes > MAX_HEADER_BYTES {
                write_bad_request(&mut writer)?;
                return Ok(());
            }
            if let Some(idx) = line.find(':') {
                let name = line[..idx].trim().to_ascii_lowercase();
                let value = line[idx + 1..].trim().to_string();
                if !name.is_empty() {
                    headers.push((name, value));
                }
            }
        }

        let mut req = Request::new(method.clone(), target);
        for (name, value) in &headers {
            req.append_header(name, value);
        }

        let keep_alive = decide_keep_alive(&req, &version);
        if let Some(expect) = req.header("expect") {
            if expect.eq_ignore_ascii_case("100-continue") {
                let _ = writer.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
                let _ = writer.flush();
            }
        }
        let limit = app.body_limit_bytes();
        if let Some(cl) = req.header("content-length") {
            match cl.trim().parse::<usize>() {
                Ok(n) => {
                    req.declared_len = Some(n);
                    if n > limit {
                        req.body_overflow = true;
                        let (received, _) = drain_bytes(&mut reader, n)?;
                        if received < n {
                            req.body_size_mismatch = true;
                        }
                        req.body = Vec::new();
                    } else {
                        let (data, complete) = read_n_bytes(&mut reader, n)?;
                        req.body = data;
                        if !complete {
                            req.body_size_mismatch = true;
                        }
                    }
                }
                Err(_) => {
                    write_bad_request(&mut writer)?;
                    break;
                }
            }
        } else if match req.header("transfer-encoding") {
            Some(v) => v.to_ascii_lowercase().contains("chunked"),
            None => false,
        } {
            let (data, total, complete) = read_chunked_body(&mut reader, limit)?;
            req.body = data;
            if total > limit {
                req.declared_len = Some(total);
                req.body_overflow = true;
            } else {
                req.declared_len = Some(total);
            }
            if !complete {
                req.body_size_mismatch = true;
            }
        }

        let resp = app.handle(req);

        write_response(&mut writer, &resp, &method, keep_alive, &app)?;
        if !keep_alive {
            break;
        }
    }
    Ok(())
}

fn decide_keep_alive(req: &Request, version: &str) -> bool {
    let conn = match req.header("connection") {
        Some(v) => v,
        None => "",
    };
    let has_close = conn
        .split(',')
        .any(|token| token.trim().eq_ignore_ascii_case("close"));
    let has_keep_alive = conn
        .split(',')
        .any(|token| token.trim().eq_ignore_ascii_case("keep-alive"));
    if version.eq_ignore_ascii_case("HTTP/1.0") {
        has_keep_alive && !has_close
    } else {
        !has_close
    }
}

fn write_bad_request(writer: &mut TcpStream) -> io::Result<()> {
    let body = b"Bad Request";
    let head = format!(
        "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    writer.write_all(head.as_bytes())?;
    writer.write_all(body)?;
    writer.flush()
}

fn write_response(
    writer: &mut TcpStream,
    resp: &Response,
    method: &str,
    keep_alive: bool,
    app: &WebApp,
) -> io::Result<()> {
    let mut head = String::new();
    head.push_str(&format!(
        "HTTP/1.1 {} {}\r\n",
        resp.status,
        reason_phrase(resp.status)
    ));
    let mut has_date = false;
    let mut has_connection = false;
    for (name, value) in &resp.headers {
        if name.eq_ignore_ascii_case("date") {
            has_date = true;
        }
        if name.eq_ignore_ascii_case("connection") {
            has_connection = true;
        }
        head.push_str(name);
        head.push_str(": ");
        head.push_str(value);
        head.push_str("\r\n");
    }
    if !has_date {
        if let Ok(now) = clock_now_ms(app.state().clock.as_ref()) {
            if let Ok(date) = http_date_from_ms(now) {
                head.push_str("Date: ");
                head.push_str(&date);
                head.push_str("\r\n");
            }
        }
    }
    if !has_connection {
        head.push_str(if keep_alive {
            "Connection: keep-alive\r\n"
        } else {
            "Connection: close\r\n"
        });
    }
    head.push_str("\r\n");
    writer.write_all(head.as_bytes())?;
    let suppress_body = method.eq_ignore_ascii_case("HEAD")
        || resp.status == 204
        || resp.status == 304;
    if !suppress_body && !resp.body.is_empty() {
        writer.write_all(&resp.body)?;
    }
    writer.flush()
}

fn read_line_limited<R: BufRead>(reader: &mut R, max_len: usize) -> io::Result<Option<String>> {
    let mut buf: Vec<u8> = Vec::new();
    loop {
        let available = match reader.fill_buf() {
            Ok(data) => data,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if available.is_empty() {
            if buf.is_empty() {
                return Ok(None);
            }
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            buf.extend_from_slice(&available[..pos]);
            reader.consume(pos + 1);
            break;
        }
        let len = available.len();
        buf.extend_from_slice(available);
        reader.consume(len);
        if buf.len() > max_len {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "header line too long",
            ));
        }
    }
    if buf.ends_with(&[b'\r']) {
        buf.pop();
    }
    Ok(Some(String::from_utf8_lossy(&buf).into_owned()))
}

fn read_n_bytes<R: Read>(reader: &mut R, n: usize) -> io::Result<(Vec<u8>, bool)> {
    let mut data = Vec::with_capacity(n);
    let mut remaining = n;
    let mut chunk = [0u8; 8192];
    while remaining > 0 {
        let want = std::cmp::min(remaining, chunk.len());
        match reader.read(&mut chunk[..want]) {
            Ok(0) => return Ok((data, false)),
            Ok(read) => {
                data.extend_from_slice(&chunk[..read]);
                remaining -= read;
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
    Ok((data, true))
}

fn drain_bytes<R: Read>(reader: &mut R, n: usize) -> io::Result<(usize, bool)> {
    let mut remaining = n;
    let mut received = 0usize;
    let mut chunk = [0u8; 8192];
    while remaining > 0 {
        let want = std::cmp::min(remaining, chunk.len());
        match reader.read(&mut chunk[..want]) {
            Ok(0) => return Ok((received, false)),
            Ok(read) => {
                received += read;
                remaining -= read;
            }
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        }
    }
    Ok((received, true))
}

fn read_chunked_body<R: BufRead>(
    reader: &mut R,
    limit: usize,
) -> io::Result<(Vec<u8>, usize, bool)> {
    let mut data: Vec<u8> = Vec::new();
    let mut total = 0usize;
    let mut complete = true;
    loop {
        let line = match read_line_limited(reader, MAX_HEADER_BYTES)? {
            None => {
                complete = false;
                break;
            }
            Some(l) => l,
        };
        let size_part = match line.find(';') {
            Some(idx) => &line[..idx],
            None => &line[..line.len()],
        };
        let size = match usize::from_str_radix(size_part.trim(), 16) {
            Ok(v) => v,
            Err(_) => {
                complete = false;
                break;
            }
        };
        if size == 0 {
            loop {
                match read_line_limited(reader, MAX_HEADER_BYTES)? {
                    None => break,
                    Some(l) if l.is_empty() => break,
                    Some(_) => continue,
                }
            }
            break;
        }
        if total.saturating_add(size) <= limit {
            let (chunk, ok) = read_n_bytes(reader, size)?;
            if !ok {
                complete = false;
                break;
            }
            data.extend_from_slice(&chunk);
            total += size;
        } else {
            let (received, ok) = drain_bytes(reader, size)?;
            total = total.saturating_add(received);
            if !ok {
                complete = false;
                break;
            }
        }
        // trailing CRLF after chunk data
        let _ = read_line_limited(reader, 8)?;
    }
    Ok((data, total, complete))
}
