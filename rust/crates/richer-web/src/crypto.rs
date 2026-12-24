//! `CryptoUtils` (traders-live §4.10.2) — Node `crypto.scryptSync` (N=16384,
//! r=8, p=1) + AES-256-CBC, new format `base64(saltHex:ivHex:ctHex)` and old
//! format `base64(ivHex:ctHex)` with fixed salt `"salt"`.
//!
//! Pure Rust implementation (no third-party crypto crates; O-15 allows them
//! in adapter/support but offline registry lacks them; zero new dependencies).
//! External error is ALWAYS `数据解密失败` / `数据加密失败`; inner reason is kept
//! in the internal log buffer. Secret key buffers are zeroized after use and
//! on drop.

use std::cell::RefCell;
use std::sync::Arc;

use serde_json::Value;


pub trait RandomSource: Send + Sync {
    fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String>;
}

pub fn zeroize(buf: &mut [u8]) {
    for b in buf.iter_mut() {
        *b = 0;
    }
}

pub fn is_evm_plain_private_key(token: Option<&str>) -> bool {
    match token {
        Some(s) => s.starts_with("0x") && s.chars().count() == 66,
        None => false,
    }
}

// ───────────────────────────── hex / base64 ─────────────────────────────

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

/// Lenient Node `Buffer.from(s, 'hex')`: decode pairs until invalid char;
/// odd trailing nibble ignored.
pub fn hex_decode_lenient(s: &str) -> Vec<u8> {
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0usize;
    while i + 1 < bytes.len() {
        let hi = (bytes[i] as char).to_digit(16);
        let lo = (bytes[i + 1] as char).to_digit(16);
        match (hi, lo) {
            (Some(h), Some(l)) => {
                out.push(((h << 4) | l) as u8);
                i += 2;
            }
            _ => break,
        }
    }
    out
}

const B64_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

pub fn base64_encode(bytes: &[u8]) -> String {
    let mut out = String::new();
    let mut i = 0usize;
    while i + 3 <= bytes.len() {
        let b0 = bytes[i] as u32;
        let b1 = bytes[i + 1] as u32;
        let b2 = bytes[i + 2] as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 6) & 63) as usize] as char);
        out.push(B64_ALPHABET[(n & 63) as usize] as char);
        i += 3;
    }
    let rem = bytes.len() - i;
    if rem == 1 {
        let b0 = bytes[i] as u32;
        let n = b0 << 16;
        out.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push('=');
        out.push('=');
    } else if rem == 2 {
        let b0 = bytes[i] as u32;
        let b1 = bytes[i + 1] as u32;
        let n = (b0 << 16) | (b1 << 8);
        out.push(B64_ALPHABET[((n >> 18) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 12) & 63) as usize] as char);
        out.push(B64_ALPHABET[((n >> 6) & 63) as usize] as char);
        out.push('=');
    }
    out
}

fn b64_val(c: u8) -> Option<u32> {
    match c {
        b'A'..=b'Z' => Some((c - b'A') as u32),
        b'a'..=b'z' => Some((c - b'a' + 26) as u32),
        b'0'..=b'9' => Some((c - b'0' + 52) as u32),
        b'+' => Some(62),
        b'/' => Some(63),
        _ => None,
    }
}

/// Lenient `Buffer.from(s, 'base64')`: skips non-alphabet chars; stops at '='.
pub fn base64_decode(s: &str) -> Vec<u8> {
    let mut vals: Vec<u32> = Vec::new();
    for &c in s.as_bytes() {
        if c == b'=' {
            break;
        }
        if let Some(v) = b64_val(c) {
            vals.push(v);
        }
    }
    let mut out = Vec::with_capacity(vals.len() * 3 / 4);
    let mut i = 0usize;
    while i + 4 <= vals.len() {
        let n = (vals[i] << 18) | (vals[i + 1] << 12) | (vals[i + 2] << 6) | vals[i + 3];
        out.push(((n >> 16) & 0xff) as u8);
        out.push(((n >> 8) & 0xff) as u8);
        out.push((n & 0xff) as u8);
        i += 4;
    }
    let rem = vals.len() - i;
    if rem == 2 {
        let n = (vals[i] << 18) | (vals[i + 1] << 12);
        out.push(((n >> 16) & 0xff) as u8);
    } else if rem == 3 {
        let n = (vals[i] << 18) | (vals[i + 1] << 12) | (vals[i + 2] << 6);
        out.push(((n >> 16) & 0xff) as u8);
        out.push(((n >> 8) & 0xff) as u8);
    }
    out
}

// ───────────────────────────── SHA-256 / HMAC / PBKDF2 ─────────────────────────────

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(data: &[u8]) -> [u8; 32] {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64).wrapping_mul(8);
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks(64) {
        if chunk.len() < 64 {
            continue;
        }
        let mut w = [0u32; 64];
        for i in 0..16 {
            let j = i * 4;
            w[i] = ((chunk[j] as u32) << 24)
                | ((chunk[j + 1] as u32) << 16)
                | ((chunk[j + 2] as u32) << 8)
                | chunk[j + 3] as u32;
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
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
    for i in 0..8 {
        let bytes = h[i].to_be_bytes();
        out[i * 4..i * 4 + 4].copy_from_slice(&bytes);
    }
    out
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    let mut k = [0u8; 64];
    if key.len() > 64 {
        let kh = sha256(key);
        k[..32].copy_from_slice(&kh);
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; 64];
    let mut opad = [0x5cu8; 64];
    for i in 0..64 {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let mut inner = Vec::with_capacity(64 + data.len());
    inner.extend_from_slice(&ipad);
    inner.extend_from_slice(data);
    let ih = sha256(&inner);
    let mut outer = Vec::with_capacity(64 + 32);
    outer.extend_from_slice(&opad);
    outer.extend_from_slice(&ih);
    sha256(&outer)
}

fn pbkdf2_hmac_sha256(password: &[u8], salt: &[u8], iterations: u32, dk_len: usize) -> Vec<u8> {
    let mut out = Vec::with_capacity(dk_len);
    let mut block_index: u32 = 1;
    while out.len() < dk_len {
        let mut salt_block = salt.to_vec();
        salt_block.extend_from_slice(&block_index.to_be_bytes());
        let mut u = hmac_sha256(password, &salt_block);
        let mut t = u;
        for _ in 1..iterations {
            u = hmac_sha256(password, &u);
            for i in 0..32 {
                t[i] ^= u[i];
            }
        }
        out.extend_from_slice(&t);
        block_index = block_index.saturating_add(1);
    }
    out.truncate(dk_len);
    out
}

// ───────────────────────────── scrypt (N=16384, r=8, p=1) ─────────────────────────────

fn salsa20_8_core(input: &[u32; 16]) -> [u32; 16] {
    let mut x = *input;
    for _ in 0..4 {
        // column round
        x[4] ^= x[0].wrapping_add(x[12]).rotate_left(7);
        x[8] ^= x[4].wrapping_add(x[0]).rotate_left(9);
        x[12] ^= x[8].wrapping_add(x[4]).rotate_left(13);
        x[0] ^= x[12].wrapping_add(x[8]).rotate_left(18);
        x[9] ^= x[5].wrapping_add(x[1]).rotate_left(7);
        x[13] ^= x[9].wrapping_add(x[5]).rotate_left(9);
        x[1] ^= x[13].wrapping_add(x[9]).rotate_left(13);
        x[5] ^= x[1].wrapping_add(x[13]).rotate_left(18);
        x[14] ^= x[10].wrapping_add(x[6]).rotate_left(7);
        x[2] ^= x[14].wrapping_add(x[10]).rotate_left(9);
        x[6] ^= x[2].wrapping_add(x[14]).rotate_left(13);
        x[10] ^= x[6].wrapping_add(x[2]).rotate_left(18);
        x[3] ^= x[15].wrapping_add(x[11]).rotate_left(7);
        x[7] ^= x[3].wrapping_add(x[15]).rotate_left(9);
        x[11] ^= x[7].wrapping_add(x[3]).rotate_left(13);
        x[15] ^= x[11].wrapping_add(x[7]).rotate_left(18);
        // row round
        x[1] ^= x[0].wrapping_add(x[3]).rotate_left(7);
        x[2] ^= x[1].wrapping_add(x[0]).rotate_left(9);
        x[3] ^= x[2].wrapping_add(x[1]).rotate_left(13);
        x[0] ^= x[3].wrapping_add(x[2]).rotate_left(18);
        x[6] ^= x[5].wrapping_add(x[4]).rotate_left(7);
        x[7] ^= x[6].wrapping_add(x[5]).rotate_left(9);
        x[4] ^= x[7].wrapping_add(x[6]).rotate_left(13);
        x[5] ^= x[4].wrapping_add(x[7]).rotate_left(18);
        x[11] ^= x[10].wrapping_add(x[9]).rotate_left(7);
        x[8] ^= x[11].wrapping_add(x[10]).rotate_left(9);
        x[9] ^= x[8].wrapping_add(x[11]).rotate_left(13);
        x[10] ^= x[9].wrapping_add(x[8]).rotate_left(18);
        x[12] ^= x[15].wrapping_add(x[14]).rotate_left(7);
        x[13] ^= x[12].wrapping_add(x[15]).rotate_left(9);
        x[14] ^= x[13].wrapping_add(x[12]).rotate_left(13);
        x[15] ^= x[14].wrapping_add(x[13]).rotate_left(18);
    }
    let mut out = [0u32; 16];
    for i in 0..16 {
        out[i] = x[i].wrapping_add(input[i]);
    }
    out
}

fn block_mix(input: &[u8], r: usize) -> Vec<u8> {
    let block_bytes = 64usize;
    let blocks = 2 * r;
    let mut x = [0u32; 16];
    let last_off = (blocks - 1) * block_bytes;
    for i in 0..16 {
        let o = last_off + i * 4;
        x[i] = u32::from_le_bytes([
            input[o],
            input[o + 1],
            input[o + 2],
            input[o + 3],
        ]);
    }
    let mut y = vec![0u8; blocks * block_bytes];
    for b in 0..blocks {
        let off = b * block_bytes;
        let mut block = [0u32; 16];
        for i in 0..16 {
            let o = off + i * 4;
            let bv = u32::from_le_bytes([
                input[o],
                input[o + 1],
                input[o + 2],
                input[o + 3],
            ]);
            block[i] = x[i] ^ bv;
        }
        x = salsa20_8_core(&block);
        let dest_block = if b % 2 == 0 { b / 2 } else { r + b / 2 };
        let doff = dest_block * block_bytes;
        for i in 0..16 {
            let bytes = x[i].to_le_bytes();
            let o = doff + i * 4;
            y[o] = bytes[0];
            y[o + 1] = bytes[1];
            y[o + 2] = bytes[2];
            y[o + 3] = bytes[3];
        }
    }
    y
}

fn integerify(x: &[u8], r: usize) -> u64 {
    let block_bytes = 64usize;
    let off = (2 * r - 1) * block_bytes;
    let mut v = 0u64;
    for i in 0..8 {
        v |= (x.get(off + i).copied().unwrap_or(0) as u64) << (8 * i);
    }
    v
}

fn ro_mix(block: Vec<u8>, n: usize, r: usize) -> Vec<u8> {
    let block_size = 128 * r;
    let mut v = vec![0u8; n * block_size];
    let mut x = block;
    for i in 0..n {
        let off = i * block_size;
        v[off..off + block_size].copy_from_slice(&x);
        x = block_mix(&x, r);
    }
    for _ in 0..n {
        let j = (integerify(&x, r) as usize) % n;
        let off = j * block_size;
        for k in 0..block_size {
            x[k] ^= v[off + k];
        }
        x = block_mix(&x, r);
    }
    x
}

pub fn scrypt_n_r_p(password: &[u8], salt: &[u8], n: usize, r: usize, p: usize, dk_len: usize) -> Vec<u8> {
    let mut b = pbkdf2_hmac_sha256(password, salt, 1, p * 128 * r);
    let block_size = 128 * r;
    for i in 0..p {
        let off = i * block_size;
        let chunk = b[off..off + block_size].to_vec();
        let mixed = ro_mix(chunk, n, r);
        b[off..off + block_size].copy_from_slice(&mixed);
    }
    pbkdf2_hmac_sha256(password, &b, 1, dk_len)
}

/// Node `crypto.scryptSync(password, salt, 32)` defaults.
pub fn scrypt_sync_32(password: &[u8], salt: &[u8]) -> Vec<u8> {
    scrypt_n_r_p(password, salt, 16384, 8, 1, 32)
}

// ───────────────────────────── AES-256-CBC ─────────────────────────────

const AES_SBOX: [u8; 256] = [
    0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
    0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
    0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
    0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
    0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
    0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
    0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
    0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
    0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
    0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
    0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
    0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
    0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
    0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
    0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
    0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16,
];

const AES_INV_SBOX: [u8; 256] = [
    0x52, 0x09, 0x6a, 0xd5, 0x30, 0x36, 0xa5, 0x38, 0xbf, 0x40, 0xa3, 0x9e, 0x81, 0xf3, 0xd7, 0xfb,
    0x7c, 0xe3, 0x39, 0x82, 0x9b, 0x2f, 0xff, 0x87, 0x34, 0x8e, 0x43, 0x44, 0xc4, 0xde, 0xe9, 0xcb,
    0x54, 0x7b, 0x94, 0x32, 0xa6, 0xc2, 0x23, 0x3d, 0xee, 0x4c, 0x95, 0x0b, 0x42, 0xfa, 0xc3, 0x4e,
    0x08, 0x2e, 0xa1, 0x66, 0x28, 0xd9, 0x24, 0xb2, 0x76, 0x5b, 0xa2, 0x49, 0x6d, 0x8b, 0xd1, 0x25,
    0x72, 0xf8, 0xf6, 0x64, 0x86, 0x68, 0x98, 0x16, 0xd4, 0xa4, 0x5c, 0xcc, 0x5d, 0x65, 0xb6, 0x92,
    0x6c, 0x70, 0x48, 0x50, 0xfd, 0xed, 0xb9, 0xda, 0x5e, 0x15, 0x46, 0x57, 0xa7, 0x8d, 0x9d, 0x84,
    0x90, 0xd8, 0xab, 0x00, 0x8c, 0xbc, 0xd3, 0x0a, 0xf7, 0xe4, 0x58, 0x05, 0xb8, 0xb3, 0x45, 0x06,
    0xd0, 0x2c, 0x1e, 0x8f, 0xca, 0x3f, 0x0f, 0x02, 0xc1, 0xaf, 0xbd, 0x03, 0x01, 0x13, 0x8a, 0x6b,
    0x3a, 0x91, 0x11, 0x41, 0x4f, 0x67, 0xdc, 0xea, 0x97, 0xf2, 0xcf, 0xce, 0xf0, 0xb4, 0xe6, 0x73,
    0x96, 0xac, 0x74, 0x22, 0xe7, 0xad, 0x35, 0x85, 0xe2, 0xf9, 0x37, 0xe8, 0x1c, 0x75, 0xdf, 0x6e,
    0x47, 0xf1, 0x1a, 0x71, 0x1d, 0x29, 0xc5, 0x89, 0x6f, 0xb7, 0x62, 0x0e, 0xaa, 0x18, 0xbe, 0x1b,
    0xfc, 0x56, 0x3e, 0x4b, 0xc6, 0xd2, 0x79, 0x20, 0x9a, 0xdb, 0xc0, 0xfe, 0x78, 0xcd, 0x5a, 0xf4,
    0x1f, 0xdd, 0xa8, 0x33, 0x88, 0x07, 0xc7, 0x31, 0xb1, 0x12, 0x10, 0x59, 0x27, 0x80, 0xec, 0x5f,
    0x60, 0x51, 0x7f, 0xa9, 0x19, 0xb5, 0x4a, 0x0d, 0x2d, 0xe5, 0x7a, 0x9f, 0x93, 0xc9, 0x9c, 0xef,
    0xa0, 0xe0, 0x3b, 0x4d, 0xae, 0x2a, 0xf5, 0xb0, 0xc8, 0xeb, 0xbb, 0x3c, 0x83, 0x53, 0x99, 0x61,
    0x17, 0x2b, 0x04, 0x7e, 0xba, 0x77, 0xd6, 0x26, 0xe1, 0x69, 0x14, 0x63, 0x55, 0x21, 0x0c, 0x7d,
];

fn xtime(x: u8) -> u8 {
    let v = (x as u16) << 1;
    if v & 0x100 != 0 {
        ((v ^ 0x11b) & 0xff) as u8
    } else {
        v as u8
    }
}

fn gmul(a: u8, b: u8) -> u8 {
    let mut p = 0u8;
    let mut aa = a;
    let mut bb = b;
    for _ in 0..8 {
        if bb & 1 != 0 {
            p ^= aa;
        }
        aa = xtime(aa);
        bb >>= 1;
    }
    p
}

fn aes256_key_schedule(key: &[u8; 32]) -> [u32; 60] {
    const RCON: [u32; 7] = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40];
    let mut w = [0u32; 60];
    for i in 0..8 {
        w[i] = u32::from_be_bytes([key[i * 4], key[i * 4 + 1], key[i * 4 + 2], key[i * 4 + 3]]);
    }
    for i in 8..60 {
        let mut temp = w[i - 1];
        if i % 8 == 0 {
            temp = temp.rotate_left(8);
            let b = temp.to_be_bytes();
            let sub = u32::from_be_bytes([
                AES_SBOX[b[0] as usize],
                AES_SBOX[b[1] as usize],
                AES_SBOX[b[2] as usize],
                AES_SBOX[b[3] as usize],
            ]);
            temp = sub ^ (RCON[(i / 8 - 1).min(RCON.len() - 1)] << 24);
        } else if i % 8 == 4 {
            let b = temp.to_be_bytes();
            temp = u32::from_be_bytes([
                AES_SBOX[b[0] as usize],
                AES_SBOX[b[1] as usize],
                AES_SBOX[b[2] as usize],
                AES_SBOX[b[3] as usize],
            ]);
        }
        w[i] = w[i - 8] ^ temp;
    }
    w
}

fn add_round_key(state: &mut [u8; 16], w: &[u32; 60], round: usize) {
    for c in 0..4 {
        let word = w[round * 4 + c];
        let bytes = word.to_be_bytes();
        for r in 0..4 {
            state[c * 4 + r] ^= bytes[r];
        }
    }
}

fn aes256_encrypt_block(block: &[u8; 16], schedule: &[u32; 60]) -> [u8; 16] {
    let mut s = *block;
    add_round_key(&mut s, schedule, 0);
    for round in 1..14 {
        for i in 0..16 {
            s[i] = AES_SBOX[s[i] as usize];
        }
        // ShiftRows (column-major state: s[col*4 + row])
        let tmp = s;
        for col in 0..4 {
            for row in 0..4 {
                s[col * 4 + row] = tmp[((col + row) % 4) * 4 + row];
            }
        }
        // MixColumns
        for col in 0..4 {
            let a0 = s[col * 4];
            let a1 = s[col * 4 + 1];
            let a2 = s[col * 4 + 2];
            let a3 = s[col * 4 + 3];
            s[col * 4] = gmul(a0, 2) ^ gmul(a1, 3) ^ a2 ^ a3;
            s[col * 4 + 1] = a0 ^ gmul(a1, 2) ^ gmul(a2, 3) ^ a3;
            s[col * 4 + 2] = a0 ^ a1 ^ gmul(a2, 2) ^ gmul(a3, 3);
            s[col * 4 + 3] = gmul(a0, 3) ^ a1 ^ a2 ^ gmul(a3, 2);
        }
        add_round_key(&mut s, schedule, round);
    }
    for i in 0..16 {
        s[i] = AES_SBOX[s[i] as usize];
    }
    let tmp = s;
    for col in 0..4 {
        for row in 0..4 {
            s[col * 4 + row] = tmp[((col + row) % 4) * 4 + row];
        }
    }
    add_round_key(&mut s, schedule, 14);
    s
}

fn aes256_decrypt_block(block: &[u8; 16], schedule: &[u32; 60]) -> [u8; 16] {
    let mut s = *block;
    add_round_key(&mut s, schedule, 14);
    for round in (1..14).rev() {
        // InvShiftRows
        let tmp = s;
        for col in 0..4 {
            for row in 0..4 {
                s[col * 4 + row] = tmp[((col + 4 - row) % 4) * 4 + row];
            }
        }
        for i in 0..16 {
            s[i] = AES_INV_SBOX[s[i] as usize];
        }
        add_round_key(&mut s, schedule, round);
        // InvMixColumns
        for col in 0..4 {
            let a0 = s[col * 4];
            let a1 = s[col * 4 + 1];
            let a2 = s[col * 4 + 2];
            let a3 = s[col * 4 + 3];
            s[col * 4] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
            s[col * 4 + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
            s[col * 4 + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
            s[col * 4 + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
        }
    }
    let tmp = s;
    for col in 0..4 {
        for row in 0..4 {
            s[col * 4 + row] = tmp[((col + 4 - row) % 4) * 4 + row];
        }
    }
    for i in 0..16 {
        s[i] = AES_INV_SBOX[s[i] as usize];
    }
    add_round_key(&mut s, schedule, 0);
    s
}

fn aes256_cbc_encrypt(key: &[u8; 32], iv: &[u8; 16], plaintext: &[u8]) -> Vec<u8> {
    let schedule = aes256_key_schedule(key);
    let pad = 16 - (plaintext.len() % 16);
    let mut data = plaintext.to_vec();
    for _ in 0..pad {
        data.push(pad as u8);
    }
    let mut out = Vec::with_capacity(data.len());
    let mut prev = *iv;
    for chunk in data.chunks(16) {
        if chunk.len() < 16 {
            continue;
        }
        let mut block = [0u8; 16];
        for i in 0..16 {
            block[i] = chunk[i] ^ prev[i];
        }
        let enc = aes256_encrypt_block(&block, &schedule);
        out.extend_from_slice(&enc);
        prev = enc;
    }
    out
}

fn aes256_cbc_decrypt(key: &[u8; 32], iv: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    if iv.len() != 16 {
        return Err("Invalid initialization vector".to_string());
    }
    if ciphertext.is_empty() || ciphertext.len() % 16 != 0 {
        return Err("error:1C800064:Provider routines::bad decrypt".to_string());
    }
    let mut iv_arr = [0u8; 16];
    iv_arr.copy_from_slice(iv);
    let schedule = aes256_key_schedule(key);
    let mut out = Vec::with_capacity(ciphertext.len());
    let mut prev = iv_arr;
    for chunk in ciphertext.chunks(16) {
        if chunk.len() < 16 {
            return Err("error:1C800064:Provider routines::bad decrypt".to_string());
        }
        let mut block = [0u8; 16];
        block.copy_from_slice(chunk);
        let dec = aes256_decrypt_block(&block, &schedule);
        for i in 0..16 {
            out.push(dec[i] ^ prev[i]);
        }
        prev = block;
    }
    // PKCS7 unpad (validated)
    let pad = match out.last() {
        Some(&p) => p as usize,
        None => return Err("error:1C800064:Provider routines::bad decrypt".to_string()),
    };
    if pad == 0 || pad > 16 || pad > out.len() {
        return Err("error:1C800064:Provider routines::bad decrypt".to_string());
    }
    for i in 0..pad {
        let idx = out.len() - 1 - i;
        if out[idx] as usize != pad {
            return Err("error:1C800064:Provider routines::bad decrypt".to_string());
        }
    }
    out.truncate(out.len() - pad);
    Ok(out)
}

// ───────────────────────────── CryptoUtils ─────────────────────────────

pub struct CryptoUtils {
    encryption_key: Option<String>,
    random: Option<Arc<dyn RandomSource>>,
    pub algorithm: &'static str,
    pub iv_length: usize,
    pub salt_length: usize,
    logs: RefCell<Vec<String>>,
}

impl Drop for CryptoUtils {
    fn drop(&mut self) {
        if let Some(k) = self.encryption_key.as_mut() {
            let mut bytes = std::mem::take(k).into_bytes();
            zeroize(&mut bytes);
        }
    }
}

impl CryptoUtils {
    pub fn with_key(key: impl Into<String>, random: Option<Arc<dyn RandomSource>>) -> Self {
        let key_str: String = key.into();
        let encryption_key = if key_str.is_empty() {
            None
        } else {
            Some(key_str)
        };
        Self {
            encryption_key,
            random,
            algorithm: "aes-256-cbc",
            iv_length: 16,
            salt_length: 16,
            logs: RefCell::new(Vec::new()),
        }
    }

    pub fn with_key_only(key: impl Into<String>) -> Self {
        Self::with_key(key, None)
    }

    pub fn without_key(random: Option<Arc<dyn RandomSource>>) -> Self {
        Self {
            encryption_key: None,
            random,
            algorithm: "aes-256-cbc",
            iv_length: 16,
            salt_length: 16,
            logs: RefCell::new(Vec::new()),
        }
    }

    pub fn has_key(&self) -> bool {
        self.encryption_key.is_some()
    }

    pub fn logs(&self) -> Vec<String> {
        self.logs.borrow().clone()
    }

    pub fn take_logs(&self) -> Vec<String> {
        let mut g = self.logs.borrow_mut();
        let out = g.clone();
        g.clear();
        out
    }

    fn log_error(&self, msg: &str) {
        self.logs.borrow_mut().push(msg.to_string());
    }

    fn derive_key(&self, salt: &[u8]) -> Option<[u8; 32]> {
        let key = self.encryption_key.as_ref()?;
        let derived = scrypt_sync_32(key.as_bytes(), salt);
        let mut arr = [0u8; 32];
        for i in 0..32 {
            arr[i] = derived.get(i).copied().unwrap_or(0);
        }
        let mut d = derived;
        zeroize(&mut d);
        Some(arr)
    }

    /// Deterministic encrypt (vectors / tests): salt(16) + iv(16) injected.
    pub fn encrypt_with_salt_iv(&self, text: &str, salt: &[u8], iv: &[u8]) -> Result<String, String> {
        if text.is_empty() {
            return Ok(text.to_string());
        }
        if self.encryption_key.is_none() {
            self.log_error("加密失败: 缺少 ENCRYPTION_KEY");
            return Err("数据加密失败".to_string());
        }
        if salt.len() != 16 || iv.len() != 16 {
            self.log_error("加密失败: salt/iv 长度非法");
            return Err("数据加密失败".to_string());
        }
        let mut key = match self.derive_key(salt) {
            Some(k) => k,
            None => {
                self.log_error("加密失败: 密钥派生失败");
                return Err("数据加密失败".to_string());
            }
        };
        let mut iv_arr = [0u8; 16];
        iv_arr.copy_from_slice(iv);
        let ct = aes256_cbc_encrypt(&key, &iv_arr, text.as_bytes());
        zeroize(&mut key);
        let combined = format!("{}:{}:{}", hex_encode(salt), hex_encode(iv), hex_encode(&ct));
        Ok(base64_encode(combined.as_bytes()))
    }

    pub fn encrypt(&self, text: &str) -> Result<String, String> {
        if text.is_empty() {
            return Ok(text.to_string());
        }
        let random = match self.random.as_ref() {
            Some(r) => r,
            None => {
                self.log_error("加密失败: 缺少随机源");
                return Err("数据加密失败".to_string());
            }
        };
        let salt = match random.random_bytes(self.salt_length) {
            Ok(v) if v.len() == self.salt_length => v,
            _ => {
                self.log_error("加密失败: 随机源失败");
                return Err("数据加密失败".to_string());
            }
        };
        let iv = match random.random_bytes(self.iv_length) {
            Ok(v) if v.len() == self.iv_length => v,
            _ => {
                self.log_error("加密失败: 随机源失败");
                return Err("数据加密失败".to_string());
            }
        };
        self.encrypt_with_salt_iv(text, &salt, &iv)
    }

    pub fn decrypt(&self, encrypted_text: &str) -> Result<String, String> {
        if encrypted_text.is_empty() {
            return Ok(encrypted_text.to_string());
        }
        let res = self.decrypt_inner(encrypted_text);
        match res {
            Ok(v) => Ok(v),
            Err(inner) => {
                self.log_error(&format!("解密失败: {}", inner));
                Err("数据解密失败".to_string())
            }
        }
    }

    fn decrypt_inner(&self, encrypted_text: &str) -> Result<String, String> {
        if self.encryption_key.is_none() {
            return Err("缺少 ENCRYPTION_KEY".to_string());
        }
        let combined_bytes = base64_decode(encrypted_text);
        let combined = String::from_utf8_lossy(&combined_bytes).into_owned();
        let parts: Vec<&str> = combined.split(':').collect();
        let salt_bytes: Vec<u8>;
        let iv_hex: &str;
        let encrypted_hex: &str;
        match parts.len() {
            3 => {
                let salt_hex = parts.first().copied().unwrap_or("");
                iv_hex = parts.get(1).copied().unwrap_or("");
                encrypted_hex = parts.get(2).copied().unwrap_or("");
                salt_bytes = hex_decode_lenient(salt_hex);
            }
            2 => {
                iv_hex = parts.first().copied().unwrap_or("");
                encrypted_hex = parts.get(1).copied().unwrap_or("");
                salt_bytes = b"salt".to_vec();
            }
            _ => return Err("无效的加密数据格式".to_string()),
        }
        let iv_bytes = hex_decode_lenient(iv_hex);
        let ct_bytes = hex_decode_lenient(encrypted_hex);
        let mut key = match self.derive_key(&salt_bytes) {
            Some(k) => k,
            None => return Err("密钥派生失败".to_string()),
        };
        let plain = aes256_cbc_decrypt(&key, &iv_bytes, &ct_bytes);
        zeroize(&mut key);
        let plain = plain?;
        String::from_utf8(plain).map_err(|e| e.to_string())
    }

    /// `encryptConfig(config)`: wallet.privateKey encrypted + flag set.
    pub fn encrypt_config(&self, config: &Value) -> Result<Value, String> {
        if !config.is_object() {
            return Ok(config.clone());
        }
        let mut cloned = config.clone();
        if let Some(wallet) = cloned.get_mut("wallet").and_then(|w| w.as_object_mut()) {
            let pk_val = wallet.get("privateKey").cloned();
            let truthy = pk_val
                .as_ref()
                .map(crate::js::truthy)
                .unwrap_or(false);
            if truthy {
                let pk = match pk_val {
                    Some(Value::String(s)) => s,
                    Some(other) => crate::js::to_string_js(&other),
                    None => String::new(),
                };
                let enc = self.encrypt(&pk)?;
                wallet.insert("privateKey".to_string(), Value::String(enc));
                wallet.insert("privateKeyEncrypted".to_string(), Value::Bool(true));
            }
        }
        Ok(cloned)
    }

    /// `decryptConfig(config)`: decrypt when privateKeyEncrypted && privateKey.
    pub fn decrypt_config(&self, config: &Value) -> Result<Value, String> {
        if !config.is_object() {
            return Ok(config.clone());
        }
        let mut cloned = config.clone();
        let needs = cloned
            .get("wallet")
            .and_then(|w| w.as_object())
            .map(|w| {
                let flag = w
                    .get("privateKeyEncrypted")
                    .map(crate::js::truthy)
                    .unwrap_or(false);
                let pk = w
                    .get("privateKey")
                    .map(crate::js::truthy)
                    .unwrap_or(false);
                flag && pk
            })
            .unwrap_or(false);
        if needs {
            let encrypted = cloned
                .get("wallet")
                .and_then(|w| w.get("privateKey"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let decrypted = match self.decrypt(&encrypted) {
                Ok(v) => v,
                Err(e) => {
                    self.log_error(&format!("私钥解密失败: {}", e));
                    return Err("私钥解密失败，请检查ENCRYPTION_KEY配置".to_string());
                }
            };
            if let Some(wallet) = cloned.get_mut("wallet").and_then(|w| w.as_object_mut()) {
                wallet.insert("privateKey".to_string(), Value::String(decrypted));
                wallet.remove("privateKeyEncrypted");
            }
        }
        Ok(cloned)
    }
}

// ───────────────────────────── Web crypto seam ─────────────────────────────

/// Injected encrypt/decrypt surface for W2 routes (create live wallet).
pub trait CryptoService: Send + Sync {
    fn encrypt(&self, text: &str) -> Result<String, String>;
    fn decrypt(&self, text: &str) -> Result<String, String>;
}

/// Production-style wrapper over `CryptoUtils` driven by `ENCRYPTION_KEY`.
/// Missing key fails fast (OQ-16; no temporary key fallback).
pub struct WebCrypto {
    inner: Option<std::sync::Mutex<CryptoUtils>>,
}

impl WebCrypto {
    pub fn new(key: Option<String>, random: Option<Arc<dyn RandomSource>>) -> Self {
        let inner = match key {
            Some(k) if !k.is_empty() => {
                Some(std::sync::Mutex::new(CryptoUtils::with_key(k, random)))
            }
            _ => None,
        };
        Self { inner }
    }

    pub fn from_env_value(key: Option<&str>, random: Option<Arc<dyn RandomSource>>) -> Self {
        Self::new(key.map(str::to_string), random)
    }

    /// Deterministic salt/iv helper for tests needing exact ciphertext.
    pub fn encrypt_with_salt_iv(&self, text: &str, salt: &[u8], iv: &[u8]) -> Result<String, String> {
        match &self.inner {
            Some(c) => {
                let guard = match c.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.encrypt_with_salt_iv(text, salt, iv)
            }
            None => Err(MISSING_KEY_ERROR.to_string()),
        }
    }
}

pub const MISSING_KEY_ERROR: &str =
    "未设置 ENCRYPTION_KEY，无法加密敏感数据（请在 config/.env 配置固定密钥）";

impl CryptoService for WebCrypto {
    fn encrypt(&self, text: &str) -> Result<String, String> {
        if text.is_empty() {
            return Ok(text.to_string());
        }
        match &self.inner {
            Some(c) => {
                let guard = match c.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.encrypt(text)
            }
            None => Err(MISSING_KEY_ERROR.to_string()),
        }
    }

    fn decrypt(&self, text: &str) -> Result<String, String> {
        match &self.inner {
            Some(c) => {
                let guard = match c.lock() {
                    Ok(g) => g,
                    Err(p) => p.into_inner(),
                };
                guard.decrypt(text)
            }
            None => Err("数据解密失败".to_string()),
        }
    }
}

/// Fixture deterministic byte stream: each call yields `(counter & 0xff)` and
/// increments the shared counter. Mirrors the recorder's `crypto.randomBytes`
/// stub so JS-produced Node ciphertext matches Rust byte-for-byte.
pub struct DeterministicRandom {
    counter: std::sync::Mutex<u64>,
}

impl DeterministicRandom {
    pub fn new() -> Self {
        Self {
            counter: std::sync::Mutex::new(0),
        }
    }
}

impl Default for DeterministicRandom {
    fn default() -> Self {
        Self::new()
    }
}

impl RandomSource for DeterministicRandom {
    fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String> {
        let mut guard = match self.counter.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        let mut out = Vec::with_capacity(len);
        for _ in 0..len {
            out.push((*guard & 0xff) as u8);
            *guard = guard.wrapping_add(1);
        }
        Ok(out)
    }
}

/// OS randomness via `/dev/urandom` (Unix local deployment; no crypto crate).
pub struct OsRandom;

impl RandomSource for OsRandom {
    fn random_bytes(&self, len: usize) -> Result<Vec<u8>, String> {
        use std::io::Read;
        let mut buf = vec![0u8; len];
        let mut file = std::fs::File::open("/dev/urandom")
            .map_err(|e| format!("打开 /dev/urandom 失败: {e}"))?;
        file.read_exact(&mut buf)
            .map_err(|e| format!("读取 /dev/urandom 失败: {e}"))?;
        Ok(buf)
    }
}
