//! ABI decoding helpers + keccak256 (ethers `id` / `AbiCoder` semantics).

use richer_core::jsnum::bigint::BigUint;

use crate::types::{format_ether_f64, format_ether_str};

// ── keccak256 ──────────────────────────────────────────────────────────

const RC: [u64; 24] = [
    0x0000000000000001,
    0x0000000000008082,
    0x800000000000808a,
    0x8000000080008000,
    0x000000000000808b,
    0x0000000080000001,
    0x8000000080008081,
    0x8000000000008009,
    0x000000000000008a,
    0x0000000000000088,
    0x0000000080008009,
    0x000000008000000a,
    0x000000008000808b,
    0x800000000000008b,
    0x8000000000008089,
    0x8000000000008003,
    0x8000000000008002,
    0x8000000000000080,
    0x000000000000800a,
    0x800000008000000a,
    0x8000000080008081,
    0x8000000000008080,
    0x0000000080000001,
    0x8000000080008008,
];

fn keccak_f(a: &mut [u64; 25]) {
    let mut r = [0u32; 25];
    {
        let mut x = 1usize;
        let mut y = 0usize;
        for t in 0..24usize {
            r[x + 5 * y] = (((t + 1) * (t + 2) / 2) % 64) as u32;
            let nx = y;
            let ny = (2 * x + 3 * y) % 5;
            x = nx;
            y = ny;
        }
    }
    for &rc in RC.iter() {
        let mut c = [0u64; 5];
        for x in 0..5 {
            c[x] = a[x] ^ a[x + 5] ^ a[x + 10] ^ a[x + 15] ^ a[x + 20];
        }
        for x in 0..5 {
            let d = c[(x + 4) % 5] ^ c[(x + 1) % 5].rotate_left(1);
            for y in 0..5 {
                a[x + 5 * y] ^= d;
            }
        }
        let mut b = [0u64; 25];
        for x in 0..5 {
            for y in 0..5 {
                b[y + 5 * ((2 * x + 3 * y) % 5)] = a[x + 5 * y].rotate_left(r[x + 5 * y]);
            }
        }
        for x in 0..5 {
            for y in 0..5 {
                a[x + 5 * y] = b[x + 5 * y] ^ ((!b[(x + 1) % 5 + 5 * y]) & b[(x + 2) % 5 + 5 * y]);
            }
        }
        a[0] ^= rc;
    }
}

pub fn keccak256(data: &[u8]) -> [u8; 32] {
    let rate = 136usize;
    let mut state = [0u64; 25];
    let mut offset = 0usize;
    while offset + rate <= data.len() {
        for (i, chunk) in data[offset..offset + rate].chunks_exact(8).enumerate() {
            let mut lane = [0u8; 8];
            lane.copy_from_slice(chunk);
            state[i] ^= u64::from_le_bytes(lane);
        }
        keccak_f(&mut state);
        offset += rate;
    }
    let mut block = [0u8; 136];
    let rem = data.len() - offset;
    block[..rem].copy_from_slice(&data[offset..]);
    block[rem] ^= 0x01;
    block[rate - 1] ^= 0x80;
    for (i, chunk) in block.chunks_exact(8).enumerate() {
        let mut lane = [0u8; 8];
        lane.copy_from_slice(chunk);
        state[i] ^= u64::from_le_bytes(lane);
    }
    keccak_f(&mut state);
    let mut out = [0u8; 32];
    for i in 0..4 {
        out[i * 8..i * 8 + 8].copy_from_slice(&state[i].to_le_bytes());
    }
    out
}

pub fn keccak256_hex(data: &[u8]) -> String {
    let h = keccak256(data);
    let mut s = String::with_capacity(66);
    s.push_str("0x");
    for b in h.iter() {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

// ── ABI decode ─────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AbiType {
    Address,
    Uint256,
    String,
    Bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AbiValue {
    Address(String),
    Uint(String),
    String(String),
    Bool(bool),
}

impl AbiValue {
    pub fn as_address(&self) -> Option<&str> {
        match self {
            AbiValue::Address(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_uint_dec(&self) -> Option<&str> {
        match self {
            AbiValue::Uint(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_string(&self) -> Option<&str> {
        match self {
            AbiValue::String(s) => Some(s),
            _ => None,
        }
    }
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            AbiValue::Bool(b) => Some(*b),
            _ => None,
        }
    }
}

fn decode_hex(data: &str) -> Result<Vec<u8>, String> {
    let t = data
        .strip_prefix("0x")
        .or_else(|| data.strip_prefix("0X"))
        .ok_or_else(|| "invalid BytesLike value".to_string())?;
    if t.len() % 2 != 0 {
        return Err("invalid BytesLike value (odd length)".to_string());
    }
    let mut out = Vec::with_capacity(t.len() / 2);
    let bytes = t.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let hi = hex_val(bytes[i]).ok_or_else(|| "invalid BytesLike value".to_string())?;
        let lo = hex_val(bytes[i + 1]).ok_or_else(|| "invalid BytesLike value".to_string())?;
        out.push((hi << 4) | lo);
        i += 2;
    }
    Ok(out)
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

pub fn hex_encode(bytes: &[u8]) -> String {
    let mut s = String::with_capacity(bytes.len() * 2 + 2);
    s.push_str("0x");
    for b in bytes {
        s.push_str(&format!("{:02x}", b));
    }
    s
}

fn word_slice(bytes: &[u8], index: usize) -> Result<&[u8], String> {
    let start = index
        .checked_mul(32)
        .ok_or_else(|| "offset out of range".to_string())?;
    let end = start
        .checked_add(32)
        .ok_or_else(|| "offset out of range".to_string())?;
    if end > bytes.len() {
        return Err(format!(
            "data out-of-bounds (len={} need {})",
            bytes.len(),
            end
        ));
    }
    Ok(&bytes[start..end])
}

fn word_to_usize(word: &[u8]) -> Result<usize, String> {
    let mut val: u128 = 0;
    for &b in word {
        if val > (u128::MAX >> 8) {
            return Err("offset too large".to_string());
        }
        val = (val << 8) | b as u128;
    }
    if val > usize::MAX as u128 {
        return Err("offset too large".to_string());
    }
    Ok(val as usize)
}

pub fn word_to_decimal(word: &[u8]) -> String {
    let mut hex = String::with_capacity(64);
    for b in word {
        hex.push_str(&format!("{:02x}", b));
    }
    match BigUint::from_radix_digits(&hex, 16) {
        Some(b) => b.to_decimal_string(),
        None => "0".to_string(),
    }
}

/// `AbiCoder.decode(types, data)`.
///
/// Parity note: for static types (e.g. `Uint256`), trailing whole words are
/// ignored and only the leading words required by `types` are decoded — same
/// as ethers v6 `AbiCoder.decode` with default (`allowLoose=false`) settings.
/// Exact word-count strictness (e.g. rejecting a 2-word `balanceOf` static
/// result, or trailing garbage in `uint[]` / `slot0` / `observations`) lives
/// in the RPC result decoders (`rpc.rs`: `require_abi_words`, `bytes.len()`
/// checks, `decode_uint_array` exact end match), not in this bare codec.
pub fn abi_decode(types: &[AbiType], data: &str) -> Result<Vec<AbiValue>, String> {
    let bytes = decode_hex(data)?;
    if bytes.len() % 32 != 0 {
        let hex_norm: String = data
            .trim()
            .trim_start_matches("0x")
            .trim_start_matches("0X")
            .to_lowercase();
        let len = bytes.len();
        return Err(format!(
            "data out-of-bounds (buffer=0x{}, length={}, offset={}, code=BUFFER_OVERRUN, version=6.16.0)",
            hex_norm,
            len,
            if len < 32 { 32 } else { (len / 32 + 1) * 32 }
        ));
    }
    let mut out = Vec::with_capacity(types.len());
    for (i, ty) in types.iter().enumerate() {
        let w = word_slice(&bytes, i)?;
        match ty {
            AbiType::Address => {
                // ethers `getAddress(toBeHex(value, 20))` rejects words whose
                // high 12 bytes are non-zero (value out-of-bounds).
                if w[..12].iter().any(|&b| b != 0) {
                    return Err("invalid address word padding".to_string());
                }
                let mut hex = String::with_capacity(42);
                hex.push_str("0x");
                for b in &w[12..32] {
                    hex.push_str(&format!("{:02x}", b));
                }
                out.push(AbiValue::Address(hex));
            }
            AbiType::Uint256 => {
                out.push(AbiValue::Uint(word_to_decimal(w)));
            }
            AbiType::Bool => {
                let dec = word_to_decimal(w);
                match dec.as_str() {
                    "0" => out.push(AbiValue::Bool(false)),
                    "1" => out.push(AbiValue::Bool(true)),
                    _ => return Err("invalid boolean value".to_string()),
                }
            }
            AbiType::String => {
                let off = word_to_usize(w)?;
                let len_word_start = off
                    .checked_add(32)
                    .ok_or_else(|| "offset out of range".to_string())?;
                if len_word_start > bytes.len() {
                    return Err("data out-of-bounds (string offset)".to_string());
                }
                let len_word = &bytes[off..len_word_start];
                let len = word_to_usize(len_word)?;
                let data_start = len_word_start;
                let data_end = data_start
                    .checked_add(len)
                    .ok_or_else(|| "string length overflow".to_string())?;
                if data_end > bytes.len() {
                    return Err("data out-of-bounds (string data)".to_string());
                }
                let slice = &bytes[data_start..data_end];
                let s = String::from_utf8(slice.to_vec())
                    .map_err(|_| "invalid utf8 byte sequence".to_string())?;
                out.push(AbiValue::String(s));
            }
        }
    }
    Ok(out)
}

/// `formatEther(AbiValue::Uint)` → f64.
pub fn uint_format_ether(v: &AbiValue) -> Option<f64> {
    v.as_uint_dec().map(format_ether_f64)
}

pub fn uint_format_ether_str(v: &AbiValue) -> Option<String> {
    v.as_uint_dec().map(format_ether_str)
}

/// `_isAddressShapedWord` (router-events data word shape gate).
pub fn is_address_shaped_word(word: &str) -> bool {
    let units: Vec<u16> = word.encode_utf16().collect();
    is_address_shaped_word_utf16(&units)
}

/// JS `_isAddressShapedWord(word)` over UTF-16 code units (safe for non-ASCII
/// / malformed words: never indexes raw UTF-8 byte offsets).
pub fn is_address_shaped_word_utf16(units: &[u16]) -> bool {
    if units.len() != 64 {
        return false;
    }
    if !units[..24].iter().all(|&c| c == b'0' as u16) {
        return false;
    }
    let tail = &units[24..];
    let all_zero = tail.iter().all(|&c| c == b'0' as u16);
    let all_e = tail
        .iter()
        .all(|&c| c == b'e' as u16 || c == b'E' as u16);
    !all_zero && !all_e
}

/// Utility: decimal string → f64 via JS Number() semantics.
pub fn dec_to_number(s: &str) -> f64 {
    richer_core::jsnum::string_to_number(s)
}

/// Utility: big-endian hex / decimal string → BigUint.
pub fn parse_biguint(s: &str) -> Option<BigUint> {
    let t = s.trim();
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        BigUint::from_radix_digits(hex, 16)
    } else {
        BigUint::from_radix_digits(t, 10)
    }
}
