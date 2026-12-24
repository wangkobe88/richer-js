//! `_fitFlapP0` / `_loadFlapP0Cache` (spec §3.5.5 / launch-price.md §4).

use std::fs::{self, OpenOptions};
use std::io::Write;

use indexmap::IndexMap;
use richer_core::jsnum::JsValue;
use richer_core::launch_price::{
    fit_flap_p0_bnb_values, flap_p0_fingerprint_text, format_flap_p0_cache_line,
    parse_flap_p0_cache_text,
};

use crate::types::FlapFitTick;
use crate::FaLogger;

/// Self-contained SHA-1 (lowercase 40-hex), matching Node
/// `crypto.createHash('sha1').update(fp).digest('hex')`.
pub fn sha1_hex(data: &[u8]) -> String {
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
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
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
    format!(
        "{:08x}{:08x}{:08x}{:08x}{:08x}",
        h0, h1, h2, h3, h4
    )
}

/// Node `path.posix.dirname` (verbatim algorithm; covers `//a -> //` etc.).
pub fn js_dirname(p: &str) -> String {
    if p.is_empty() {
        return ".".to_string();
    }
    let bytes = p.as_bytes();
    let has_root = bytes[0] == b'/';
    let mut end: Option<usize> = None;
    let mut matched_slash = true;
    let mut i = bytes.len();
    while i > 1 {
        i -= 1;
        if bytes[i] == b'/' {
            if !matched_slash {
                end = Some(i);
                break;
            }
        } else {
            matched_slash = false;
        }
    }
    match end {
        None => {
            if has_root {
                "/".to_string()
            } else {
                ".".to_string()
            }
        }
        Some(1) if has_root => "//".to_string(),
        Some(e) => p[..e].to_string(),
    }
}

/// Pure `_fitFlapP0Bnb(ticks)` on JS-shaped ticks (preserves missing/null/string coercions).
pub fn fit_flap_p0_pure(ticks: &[FlapFitTick]) -> Option<f64> {
    if ticks.len() < 2 {
        return None;
    }
    let vals: Vec<JsValue> = ticks.iter().map(|t| t.to_js_value()).collect();
    match fit_flap_p0_bnb_values(&vals) {
        Ok(p0) => p0,
        Err(_) => None,
    }
}

/// Exact cache-fingerprint text (before SHA-1) using JS Number→String.
pub fn flap_p0_fingerprint_text_ticks(ticks: &[FlapFitTick]) -> String {
    let vals: Vec<JsValue> = ticks.iter().map(|t| t.to_js_value()).collect();
    flap_p0_fingerprint_text(&JsValue::Array(vals))
}

/// SHA-1 hex fingerprint of the typed ticks buffer.
pub fn flap_p0_fingerprint_hex(ticks: &[FlapFitTick]) -> String {
    sha1_hex(flap_p0_fingerprint_text_ticks(ticks).as_bytes())
}

/// `_loadFlapP0Cache()`: mkdir dirname, read/parse lines, ENOENT silent,
/// other read/mkdir failures warn once and continue with empty map.
pub fn load_flap_p0_cache(
    cache_path: &str,
    logger: Option<&dyn FaLogger>,
) -> IndexMap<String, f64> {
    let dir = js_dirname(cache_path);
    if let Err(e) = fs::create_dir_all(&dir) {
        if let Some(l) = logger {
            l.warn(&format!("flap P0 拟合缓存目录创建失败: {}", e));
        }
    }
    match fs::read_to_string(cache_path) {
        Ok(txt) => {
            let mut map = IndexMap::new();
            for (h, v) in parse_flap_p0_cache_text(&txt) {
                map.insert(h, v);
            }
            map
        }
        Err(e) => {
            if e.kind() != std::io::ErrorKind::NotFound {
                if let Some(l) = logger {
                    l.warn(&format!(
                        "flap P0 拟合缓存读取失败（按空缓存继续）: {}",
                        e
                    ));
                }
            }
            IndexMap::new()
        }
    }
}

/// `_fitFlapP0(ticks)` with optional cross-process cache.
pub fn fit_flap_p0_with_cache(
    ticks: &[FlapFitTick],
    cache_path: Option<&str>,
    cache: &mut Option<IndexMap<String, f64>>,
    logger: Option<&dyn FaLogger>,
) -> Option<f64> {
    let path = match cache_path {
        Some(p) if !p.is_empty() => p,
        _ => return fit_flap_p0_pure(ticks),
    };
    if cache.is_none() {
        *cache = Some(load_flap_p0_cache(path, logger));
    }
    let hash = flap_p0_fingerprint_hex(ticks);
    if let Some(map) = cache.as_ref() {
        if let Some(hit) = map.get(&hash) {
            return Some(*hit);
        }
    }
    let p0 = fit_flap_p0_pure(ticks);
    if let Some(val) = p0 {
        if val > 0.0 {
            if let Some(map) = cache.as_mut() {
                map.insert(hash.clone(), val);
            }
            let line = format_flap_p0_cache_line(&hash, val);
            let res = OpenOptions::new()
                .create(true)
                .append(true)
                .open(path)
                .and_then(|mut f| f.write_all(line.as_bytes()));
            if let Err(e) = res {
                if let Some(l) = logger {
                    l.warn(&format!(
                        "flap P0 拟合缓存写入失败（不影响本次结果）: {}",
                        e
                    ));
                }
            }
        }
    }
    p0
}
