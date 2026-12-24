//! W1 fixture loader / runner for schema `web-case/v1` and pure SHA-256 helper.

#![allow(dead_code)]

pub mod w4;
pub mod w8;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use richer_core::time::FixedClock;
use richer_web::encode_uri_component;
use serde::Deserialize;
use serde_json::Value;

pub fn sha256_hex(data: &[u8]) -> String {
    let digest = sha256(data);
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn sha256(data: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut message = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_len.to_be_bytes());

    for block in message.chunks(64) {
        let mut w = [0u32; 64];
        for (i, chunk) in block.chunks(4).enumerate() {
            if i < 16 {
                w[i] = u32::from_be_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]);
            }
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let (mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh) =
            (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7]);
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Fixture document schema `web-case/v1` (spec §3.9 / §12.2).
pub type WebCaseV1 = SpecFile;
pub type WebCaseV1Case = CaseSpec;

#[derive(Debug, Deserialize)]
pub struct SpecFile {
    pub schema: String,
    pub id: String,
    pub slice: String,
    pub cases: Vec<CaseSpec>,
}

#[derive(Debug, Deserialize)]
pub struct CaseSpec {
    pub id: String,
    pub request: RequestSpec,
    pub env: BTreeMap<String, Option<String>>,
    pub clock: ClockSpec,
    pub fake_db: FakeDbSpec,
    #[serde(default)]
    pub boot_at_ms: Option<i64>,
    pub expect: ExpectSpec,
    #[serde(default)]
    pub js_baseline: Option<Value>,
    #[serde(default)]
    pub divergence: Option<String>,
    #[serde(default)]
    pub template: Option<String>,
    #[serde(default)]
    pub fake_fs: Option<FakeFsSpec>,
    #[serde(default)]
    pub fake_http: Option<FakeHttpSpec>,
}

#[derive(Debug, Deserialize, Default)]
pub struct FakeHttpSpec {
    #[serde(default)]
    pub stubs: Vec<Value>,
}

#[derive(Debug, Deserialize, Default)]
pub struct FakeFsSpec {
    #[serde(default)]
    pub root: Option<String>,
    #[serde(default)]
    pub dirs: Vec<String>,
    #[serde(default)]
    pub files: BTreeMap<String, FakeFsFile>,
}

#[derive(Debug, Deserialize)]
pub struct FakeFsFile {
    pub content: String,
    #[serde(default)]
    pub mtime_ms: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct RequestSpec {
    pub method: String,
    pub path: String,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub query: BTreeMap<String, QuerySpec>,
    #[serde(default)]
    pub body: Option<Value>,
    #[serde(default)]
    pub body_repeat: Option<RepeatSpec>,
    #[serde(default)]
    pub body_base64: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
pub enum QuerySpec {
    Single(String),
    Multi(Vec<String>),
}

#[derive(Debug, Deserialize)]
pub struct RepeatSpec {
    pub byte: String,
    pub length: usize,
}

#[derive(Debug, Deserialize)]
pub struct ClockSpec {
    pub now_ms: i64,
}

#[derive(Debug, Deserialize)]
pub struct FakeDbSpec {
    #[serde(default)]
    pub state: Value,
    #[serde(default)]
    pub errors: Value,
    #[serde(default)]
    pub responses: Value,
    #[serde(default)]
    pub calls: Vec<Value>,
}

#[derive(Debug, Deserialize)]
pub struct ExpectSpec {
    pub status: u16,
    #[serde(default)]
    pub headers_subset: BTreeMap<String, Value>,
    #[serde(default)]
    pub json: Option<Value>,
    #[serde(default)]
    pub json_absent_keys: Option<Vec<String>>,
    #[serde(default)]
    pub raw_body: Option<String>,
    #[serde(default)]
    pub body_sha256: Option<String>,
    #[serde(default)]
    pub body_length: Option<usize>,
    #[serde(default)]
    pub db_calls: Option<Vec<Value>>,
    #[serde(default)]
    pub db_calls_prefix: Option<Vec<Value>>,
    #[serde(default)]
    pub http_calls: Option<Vec<Value>>,
    #[serde(default)]
    pub http_calls_prefix: Option<Vec<Value>>,
}

pub fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("fixtures")
        .join("web")
        .join("w1")
}

pub fn fixtures_dir_slice(slice: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .join("fixtures")
        .join("web")
        .join(slice)
}

pub fn load_spec(path: &Path) -> SpecFile {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("read fixture {}: {e}", path.display()));
    let spec: SpecFile = serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("parse fixture {}: {e}", path.display()));
    assert_eq!(spec.schema, "web-case/v1", "fixture schema {}", path.display());
    assert!(
        spec.slice == "w1" || spec.slice == "w2" || spec.slice == "w3" || spec.slice == "w4"
            || spec.slice == "w5" || spec.slice == "w6" || spec.slice == "w8",
        "fixture slice {}",
        path.display()
    );
    spec
}

pub fn build_request(spec: &RequestSpec) -> richer_web::Request {
    let mut pairs: Vec<(String, String)> = Vec::new();
    for (k, v) in &spec.query {
        match v {
            QuerySpec::Single(s) => pairs.push((k.clone(), s.clone())),
            QuerySpec::Multi(list) => {
                for item in list {
                    pairs.push((k.clone(), item.clone()));
                }
            }
        }
    }
    let qs = if pairs.is_empty() {
        String::new()
    } else {
        let mut out = String::new();
        for (i, (k, v)) in pairs.iter().enumerate() {
            if i > 0 {
                out.push('&');
            }
            out.push_str(&encode_uri_component(k));
            out.push('=');
            out.push_str(&encode_uri_component(v));
        }
        out
    };
    let target = if qs.is_empty() {
        spec.path.clone()
    } else {
        format!("{}?{}", spec.path, qs)
    };
    let mut req = richer_web::Request::new(spec.method.to_ascii_uppercase(), target);
    for (k, v) in &spec.headers {
        req.set_header(k, v.clone());
    }
    let (body, declared_len): (Vec<u8>, Option<usize>) = if let Some(repeat) = &spec.body_repeat {
        let byte = repeat.byte.as_bytes().first().copied().unwrap_or(0);
        let data = vec![byte; repeat.length];
        let len = data.len();
        (data, Some(len))
    } else if let Some(b64) = &spec.body_base64 {
        let data = decode_base64(b64).unwrap_or_default();
        let len = data.len();
        (data, Some(len))
    } else if let Some(value) = &spec.body {
        let bytes = match value {
            Value::String(s) => s.clone().into_bytes(),
            other => other.to_string().into_bytes(),
        };
        let len = bytes.len();
        (bytes, Some(len))
    } else {
        (Vec::new(), None)
    };
    req.body = body;
    req.declared_len = declared_len;
    req
}


/// Standard base64 decoder for fixture binary bodies (`body_base64`).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut values: Vec<u8> = Vec::new();
    for ch in input.bytes() {
        if ch == b'=' || ch.is_ascii_whitespace() {
            continue;
        }
        let val = match ch {
            b'A'..=b'Z' => ch - b'A',
            b'a'..=b'z' => ch - b'a' + 26,
            b'0'..=b'9' => ch - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return Err(format!("invalid base64 byte: {ch}")),
        };
        values.push(val);
    }
    let mut out = Vec::with_capacity(values.len() * 3 / 4);
    let mut i = 0;
    while i + 3 < values.len() {
        let n = ((values[i] as u32) << 18)
            | ((values[i + 1] as u32) << 12)
            | ((values[i + 2] as u32) << 6)
            | values[i + 3] as u32;
        out.push((n >> 16) as u8);
        out.push((n >> 8) as u8);
        out.push(n as u8);
        i += 4;
    }
    let rem = values.len() - i;
    if rem == 2 {
        let n = ((values[i] as u32) << 18) | ((values[i + 1] as u32) << 12);
        out.push((n >> 16) as u8);
    } else if rem == 3 {
        let n = ((values[i] as u32) << 18)
            | ((values[i + 1] as u32) << 12)
            | ((values[i + 2] as u32) << 6);
        out.push((n >> 16) as u8);
        out.push((n >> 8) as u8);
    }
    Ok(out)
}

pub fn json_equal_ignore_object_order(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Object(ma), Value::Object(mb)) => {
            if ma.len() != mb.len() {
                return false;
            }
            for (k, va) in ma {
                match mb.get(k) {
                    Some(vb) => {
                        if !json_equal_ignore_object_order(va, vb) {
                            return false;
                        }
                    }
                    None => return false,
                }
            }
            true
        }
        (Value::Array(la), Value::Array(lb)) => {
            if la.len() != lb.len() {
                return false;
            }
            la.iter()
                .zip(lb.iter())
                .all(|(x, y)| json_equal_ignore_object_order(x, y))
        }
        (Value::Number(na), Value::Number(nb)) => {
            // Strict serde_json representation equality: response bodies are
            // compared byte-level via body_sha256, and DB call bodies are
            // canonicalized through JS JSON.stringify before recording/compare
            // (so 2 vs 2.0 cannot silently pass fixture matching).
            na == nb
        }
        _ => a == b,
    }
}


pub struct CaseOutcome {
    pub response: richer_web::Response,
    pub db_calls: Vec<Value>,
    pub http_calls: Vec<Value>,
}

/// Execute one fixture case through the pure `WebApp` pipeline (zero network).
pub fn run_case(case: &CaseSpec) -> CaseOutcome {
    let env = richer_web::WebEnv::from_pairs(
        case.env
            .iter()
            .map(|(k, v)| (k.clone(), v.clone())),
    );
    let clock = Arc::new(FixedClock::from_i64(case.clock.now_ms));
    let db = Arc::new(
        richer_web::FakeDb::from_fixture_full(
            Some(&case.fake_db.state),
            Some(&case.fake_db.errors),
            Some(&case.fake_db.responses),
        )
        .expect("fake db"),
    );
    let logger = Arc::new(richer_web::MemoryLogger::new());
    let (fs, roots): (Arc<dyn richer_web::fs::WebFs>, richer_web::WebRoots) =
        match &case.fake_fs {
            Some(spec) => {
                let root = std::path::PathBuf::from(
                    spec.root
                        .clone()
                        .unwrap_or_else(|| "/fixture-w6".to_string()),
                );
                let mut mem = richer_web::fs::MemoryFs::new();
                for dir in &spec.dirs {
                    mem.insert_dir(root.join(dir));
                }
                for (rel, file) in &spec.files {
                    let full = root.join(rel);
                    mem.insert_file(full.clone(), file.content.clone().into_bytes());
                    if let Some(ms) = file.mtime_ms {
                        mem.insert_mtime(full, ms);
                    }
                }
                (
                    Arc::new(mem),
                    richer_web::WebRoots::from_repo_root(root),
                )
            }
            None => (
                Arc::new(richer_web::RealFs),
                richer_web::WebRoots::default_repo_root(),
            ),
        };
    let default_config = env
        .load_default_config(&roots.repo_root)
        .unwrap_or(serde_json::Value::Null);
    let enc_key = case
        .env
        .get("ENCRYPTION_KEY")
        .and_then(|v| v.as_ref())
        .filter(|s| !s.is_empty())
        .cloned();
    let crypto = Arc::new(richer_web::crypto::WebCrypto::new(
        enc_key,
        Some(Arc::new(richer_web::crypto::DeterministicRandom::new())),
    ));
    let ids = Arc::new(richer_web::ids::CounterIds::new());
    let mut state = richer_web::WebAppState::new(
        clock,
        env,
        db.clone(),
        fs,
        logger,
        roots,
    )
    .with_default_config(default_config)
    .with_crypto(crypto)
    .with_ids(ids);
    let fake_http = match &case.fake_http {
        Some(spec) => Some(Arc::new(
            richer_web::services::ave_client::FakeAveHttp::new(spec.stubs.clone())
                .expect("fake_http stubs"),
        )),
        None => None,
    };
    if let Some(http) = &fake_http {
        state = state.with_ave_http(http.clone());
    }
    if let Some(boot_ms) = case.boot_at_ms {
        let iso = richer_web::time_fmt::iso_from_ms(boot_ms as f64)
            .unwrap_or_else(|_| "1970-01-01T00:00:00.000Z".to_string());
        state = state.with_case_boot_at(iso);
    }
    let wait_state = state.clone();
    let app = richer_web::WebApp::new(state);
    let req = build_request(&case.request);
    let response = app.handle(req);
    richer_web::w4::sync::wait_idle(&wait_state.case_collections);
    let db_calls = db.calls_json();
    let http_calls = fake_http
        .as_ref()
        .map(|h| h.calls_json())
        .unwrap_or_default();
    CaseOutcome {
        response,
        db_calls,
        http_calls,
    }
}

/// Assert one fixture case; returns Err(description) on mismatch.
pub fn assert_case(case: &CaseSpec) -> Result<(), String> {
    let outcome = run_case(case);
    let resp = &outcome.response;
    if resp.status != case.expect.status {
        return Err(format!(
            "[{}] status {} != expected {}; body={}",
            case.id,
            resp.status,
            case.expect.status,
            String::from_utf8_lossy(&resp.body)
        ));
    }
    for (name, expected) in &case.expect.headers_subset {
        let actual: Vec<String> = resp
            .header_values(name)
            .into_iter()
            .map(str::to_string)
            .collect();
        match expected {
            Value::Array(items) => {
                let want: Vec<String> = items
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect();
                if actual != want {
                    return Err(format!(
                        "[{}] header {name} array {actual:?} != expected {want:?}",
                        case.id
                    ));
                }
            }
            Value::String(want) => {
                if actual.len() != 1 || actual.first().map(String::as_str) != Some(want.as_str()) {
                    return Err(format!(
                        "[{}] header {name} {actual:?} != expected {want:?}",
                        case.id
                    ));
                }
            }
            other => {
                return Err(format!(
                    "[{}] unsupported expected header type for {name}: {other}",
                    case.id
                ));
            }
        }
    }
    if let Some(raw) = &case.expect.raw_body {
        if resp.body.as_slice() != raw.as_bytes() {
            return Err(format!(
                "[{}] raw_body mismatch: got {:?} expected {:?}",
                case.id,
                String::from_utf8_lossy(&resp.body),
                raw
            ));
        }
    }
    if let Some(sha) = &case.expect.body_sha256 {
        let got = sha256_hex(&resp.body);
        if &got != sha {
            return Err(format!(
                "[{}] body sha256 {got} != expected {sha} (len {})",
                case.id,
                resp.body.len()
            ));
        }
    }
    if let Some(len) = case.expect.body_length {
        if resp.body.len() != len {
            return Err(format!(
                "[{}] body length {} != expected {len}",
                case.id,
                resp.body.len()
            ));
        }
    }
    if case.expect.json.is_some() || case.expect.json_absent_keys.is_some() {
        let parsed: Value = serde_json::from_slice(&resp.body)
            .map_err(|e| format!("[{}] response is not JSON: {e}", case.id))?;
        if let Some(expected) = &case.expect.json {
            // Ordinary JSON comparison: response values are preserved verbatim,
            // including objects shaped like legacy `$jsUndefined`/marker keys.
            if !json_equal_ignore_object_order(&parsed, expected) {
                return Err(format!(
                    "[{}] json mismatch: got {parsed} expected {expected}",
                    case.id
                ));
            }
        }
        if let Some(absent) = &case.expect.json_absent_keys {
            if let Value::Object(map) = &parsed {
                for key in absent {
                    if map.contains_key(key) {
                        return Err(format!(
                            "[{}] json key {key} should be absent, got {parsed}",
                            case.id
                        ));
                    }
                }
            } else {
                return Err(format!(
                    "[{}] json_absent_keys expects object, got {parsed}",
                    case.id
                ));
            }
        }
    }
    if let Some(expected_calls) = &case.expect.db_calls {
        let got = Value::Array(outcome.db_calls.clone());
        let want = Value::Array(expected_calls.clone());
        if !json_equal_ignore_object_order(&got, &want) {
            return Err(format!(
                "[{}] db_calls {got} != expected {want}",
                case.id
            ));
        }
    }
    if let Some(expected_http) = &case.expect.http_calls {
        let got = Value::Array(outcome.http_calls.clone());
        let want = Value::Array(expected_http.clone());
        if !json_equal_ignore_object_order(&got, &want) {
            return Err(format!(
                "[{}] http_calls {got} != expected {want}",
                case.id
            ));
        }
    }
    if let Some(prefix) = &case.expect.http_calls_prefix {
        if outcome.http_calls.len() < prefix.len() {
            return Err(format!(
                "[{}] http_calls prefix expected {} calls, got {}",
                case.id,
                prefix.len(),
                outcome.http_calls.len()
            ));
        }
        for (i, want) in prefix.iter().enumerate() {
            if !json_equal_ignore_object_order(&outcome.http_calls[i], want) {
                return Err(format!(
                    "[{}] http_calls[{i}] {} != expected {}",
                    case.id, outcome.http_calls[i], want
                ));
            }
        }
    }
    if let Some(prefix) = &case.expect.db_calls_prefix {
        if outcome.db_calls.len() < prefix.len() {
            return Err(format!(
                "[{}] db_calls prefix expected {} calls, got {}",
                case.id,
                prefix.len(),
                outcome.db_calls.len()
            ));
        }
        for (i, want) in prefix.iter().enumerate() {
            if !json_equal_ignore_object_order(&outcome.db_calls[i], want) {
                return Err(format!(
                    "[{}] db_calls[{i}] {} != expected {}",
                    case.id, outcome.db_calls[i], want
                ));
            }
        }
    }
    Ok(())
}

pub fn run_spec_file(path: &Path) -> (usize, Vec<String>) {
    let spec = load_spec(path);
    let mut failures = Vec::new();
    let mut passed = 0usize;
    for case in &spec.cases {
        match assert_case(case) {
            Ok(()) => passed += 1,
            Err(err) => failures.push(format!("{}: {err}", spec.id)),
        }
    }
    (passed, failures)
}
