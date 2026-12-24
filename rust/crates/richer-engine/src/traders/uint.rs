//! Minimal pure-Rust unsigned 256-bit integer + base-unit formatting.
//!
//! O-15 CLOSED ruling: U256/I256 must be self-implemented (no ruint /
//! alloy-primitives). This module carries only what the live traders need:
//! comparisons, checked add/sub, full multiply/divide, decimal/hex parsing,
//! ABI 32-byte word encode/decode and ethers-style `formatUnits`/`parseUnits`.

use std::cmp::Ordering;
use std::fmt;

/// Little-endian 64-bit limbs: value = l0 + l1*2^64 + l2*2^128 + l3*2^192.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Default)]
pub struct U256(pub [u64; 4]);

impl U256 {
    pub const ZERO: U256 = U256([0, 0, 0, 0]);
    pub const ONE: U256 = U256([1, 0, 0, 0]);
    pub const MAX: U256 = U256([u64::MAX, u64::MAX, u64::MAX, u64::MAX]);

    pub fn zero() -> Self {
        Self::ZERO
    }
    pub fn one() -> Self {
        Self::ONE
    }
    pub fn max_value() -> Self {
        Self::MAX
    }
    pub fn from_u64(v: u64) -> Self {
        U256([v, 0, 0, 0])
    }
    pub fn from_u128(v: u128) -> Self {
        U256([v as u64, (v >> 64) as u64, 0, 0])
    }
    pub fn is_zero(&self) -> bool {
        self.0 == [0, 0, 0, 0]
    }
    pub fn is_max(&self) -> bool {
        self.0 == [u64::MAX; 4]
    }

    pub fn as_u64(&self) -> Option<u64> {
        if self.0[1] == 0 && self.0[2] == 0 && self.0[3] == 0 {
            Some(self.0[0])
        } else {
            None
        }
    }

    pub fn cmp_u(&self, other: &U256) -> Ordering {
        for i in (0..4).rev() {
            match self.0.get(i).cmp(&other.0.get(i)) {
                Ordering::Equal => {}
                o => return o,
            }
        }
        Ordering::Equal
    }

    pub fn checked_add(&self, rhs: &U256) -> Option<U256> {
        let mut out = [0u64; 4];
        let mut carry = 0u128;
        for i in 0..4 {
            let a = self.0.get(i).copied().unwrap_or(0) as u128;
            let b = rhs.0.get(i).copied().unwrap_or(0) as u128;
            let s = a + b + carry;
            out[i] = s as u64;
            carry = s >> 64;
        }
        if carry != 0 {
            None
        } else {
            Some(U256(out))
        }
    }

    pub fn checked_sub(&self, rhs: &U256) -> Option<U256> {
        if self.cmp_u(rhs) == Ordering::Less {
            return None;
        }
        let mut out = [0u64; 4];
        let mut borrow = 0i128;
        for i in 0..4 {
            let a = self.0.get(i).copied().unwrap_or(0) as i128;
            let b = rhs.0.get(i).copied().unwrap_or(0) as i128;
            let mut v = a - b - borrow;
            if v < 0 {
                v += 1i128 << 64;
                borrow = 1;
            } else {
                borrow = 0;
            }
            out[i] = v as u64;
        }
        Some(U256(out))
    }

    /// 256x256 -> 512-bit product (little-endian 8 limbs).
    pub fn mul_wide(&self, rhs: &U256) -> [u64; 8] {
        let mut out = [0u128; 8];
        for i in 0..4 {
            let a = self.0.get(i).copied().unwrap_or(0) as u128;
            for j in 0..4 {
                let b = rhs.0.get(j).copied().unwrap_or(0) as u128;
                out[i + j] += a * b;
            }
        }
        let mut res = [0u64; 8];
        let mut carry = 0u128;
        for i in 0..8 {
            let v = out[i] + carry;
            res[i] = v as u64;
            carry = v >> 64;
        }
        res
    }

    pub fn checked_mul(&self, rhs: &U256) -> Option<U256> {
        let w = self.mul_wide(rhs);
        if w[4] != 0 || w[5] != 0 || w[6] != 0 || w[7] != 0 {
            None
        } else {
            Some(U256([w[0], w[1], w[2], w[3]]))
        }
    }

    /// `self == 0 || rhs == 0 ? 0 : (self * rhs) / d` with full 512-bit
    /// intermediate precision; returns None on division by zero or quotient
    /// overflow.
    pub fn mul_div_floor(&self, rhs: &U256, d: &U256) -> Option<U256> {
        if d.is_zero() {
            return None;
        }
        if self.is_zero() || rhs.is_zero() {
            return Some(U256::ZERO);
        }
        if *d == U256::ONE {
            return self.checked_mul(rhs);
        }
        let w = self.mul_wide(rhs);
        div_wide(w, d)
    }

    /// 256-bit unsigned division (floor) + remainder.
    pub fn div_rem(&self, d: &U256) -> Option<(U256, U256)> {
        if d.is_zero() {
            return None;
        }
        let mut r = U256::ZERO;
        let mut q = U256::ZERO;
        for i in (0..256usize).rev() {
            // r = (r << 1) | bit(self, i)
            let mut carry = bit_at(self, i) as u64;
            let mut nr = [0u64; 4];
            for j in 0..4 {
                let v = ((r.0.get(j).copied().unwrap_or(0) as u128) << 1) | carry as u128;
                nr[j] = v as u64;
                carry = (v >> 64) as u64;
            }
            r = U256(nr);
            if r.cmp_u(d) != Ordering::Less {
                r = r.checked_sub(d).unwrap_or(U256::ZERO);
                set_bit(&mut q, i);
            }
        }
        Some((q, r))
    }

    pub fn rem(&self, d: &U256) -> Option<U256> {
        self.div_rem(d).map(|(_, r)| r)
    }

    pub fn from_be_bytes_32(bytes: &[u8]) -> Option<U256> {
        if bytes.len() != 32 {
            return None;
        }
        let mut limbs = [0u64; 4];
        for i in 0..4 {
            let off = i * 8;
            let mut v = 0u64;
            for k in 0..8 {
                let b = bytes.get(off + k).copied().unwrap_or(0) as u64;
                v = (v << 8) | b;
            }
            // big-endian: limb 3 is the most significant word
            limbs[3 - i] = v;
        }
        Some(U256(limbs))
    }

    pub fn to_be_bytes_32(&self) -> [u8; 32] {
        let mut out = [0u8; 32];
        for i in 0..4 {
            let v = self.0.get(3 - i).copied().unwrap_or(0);
            let off = i * 8;
            for k in 0..8 {
                out[off + k] = ((v >> (56 - k * 8)) & 0xff) as u8;
            }
        }
        out
    }

    pub fn from_hex_str(s: &str) -> Result<U256, String> {
        let body = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
        if body.is_empty() {
            return Err("invalid hex".to_string());
        }
        let mut v = U256::ZERO;
        for ch in body.chars() {
            let d = ch.to_digit(16).ok_or_else(|| "invalid hex".to_string())?;
            let mut carry = d as u64;
            let mut out = [0u64; 4];
            for i in 0..4 {
                let cur = ((v.0.get(i).copied().unwrap_or(0) as u128) << 4) | carry as u128;
                out[i] = cur as u64;
                carry = (cur >> 64) as u64;
            }
            if carry != 0 {
                return Err("hex overflow".to_string());
            }
            v = U256(out);
        }
        Ok(v)
    }

    pub fn from_dec_str(s: &str) -> Result<U256, String> {
        let body = s.strip_prefix('+').unwrap_or(s);
        if body.is_empty() {
            return Err("invalid decimal".to_string());
        }
        let mut v = U256::ZERO;
        let ten = U256::from_u64(10);
        let mut any = false;
        for ch in body.chars() {
            let d = ch.to_digit(10).ok_or_else(|| "invalid decimal".to_string())?;
            any = true;
            let t = v.checked_mul(&ten).ok_or_else(|| "decimal overflow".to_string())?;
            v = t
                .checked_add(&U256::from_u64(d as u64))
                .ok_or_else(|| "decimal overflow".to_string())?;
        }
        if !any {
            return Err("invalid decimal".to_string());
        }
        Ok(v)
    }

    pub fn to_dec_string(&self) -> String {
        if self.is_zero() {
            return "0".to_string();
        }
        let mut cur = *self;
        let mut chunks: Vec<u32> = Vec::new();
        while !cur.is_zero() {
            let (q, r) = div_rem_small(cur, 1_000_000_000);
            chunks.push(r);
            cur = q;
        }
        let mut s = String::new();
        if let Some(top) = chunks.last() {
            s.push_str(&top.to_string());
        }
        for c in chunks.iter().rev().skip(1) {
            s.push_str(&format!("{:09}", c));
        }
        s
    }

    pub fn to_hex_minimal(&self) -> String {
        if self.is_zero() {
            return "0x0".to_string();
        }
        let bytes = self.to_be_bytes_32();
        let mut first = 0usize;
        while first < 31 && bytes.get(first).copied().unwrap_or(0) == 0 {
            first += 1;
        }
        let mut s = String::from("0x");
        for b in bytes.iter().skip(first) {
            s.push_str(&format!("{:02x}", b));
        }
        s
    }

    /// Lossy f64 conversion (matches JS BigInt -> Number rounding closely
    /// enough for diagnostic comparisons; never used for exact amounts).
    pub fn to_f64_lossy(&self) -> f64 {
        self.to_dec_string().parse::<f64>().unwrap_or(f64::INFINITY)
    }
}

fn bit_at(v: &U256, i: usize) -> bool {
    let w = i / 64;
    if w >= 4 {
        return false;
    }
    ((v.0.get(w).copied().unwrap_or(0) >> (i % 64)) & 1) != 0
}

fn set_bit(v: &mut U256, i: usize) {
    let w = i / 64;
    if w < 4 {
        if let Some(limb) = v.0.get_mut(w) {
            *limb |= 1u64 << (i % 64);
        }
    }
}

fn div_rem_small(v: U256, d: u64) -> (U256, u32) {
    let mut q = [0u64; 4];
    let mut rem: u128 = 0;
    for i in (0..4).rev() {
        let cur = (rem << 64) | v.0.get(i).copied().unwrap_or(0) as u128;
        q[i] = (cur / d as u128) as u64;
        rem = cur % d as u128;
    }
    (U256(q), rem as u32)
}

fn div_wide(num: [u64; 8], d: &U256) -> Option<U256> {
    let mut r = U256::ZERO;
    let mut q = U256::ZERO;
    for i in (0..512usize).rev() {
        let w = i / 64;
        let b = ((num.get(w).copied().unwrap_or(0) >> (i % 64)) & 1) as u64;
        let mut nr = [0u64; 4];
        let mut carry = b;
        for j in 0..4 {
            let v = ((r.0.get(j).copied().unwrap_or(0) as u128) << 1) | carry as u128;
            nr[j] = v as u64;
            carry = (v >> 64) as u64;
        }
        r = U256(nr);
        if r.cmp_u(d) != Ordering::Less {
            r = r.checked_sub(d)?;
            if i >= 256 {
                // Set bit in quotient beyond 256 bits.
                return None;
            }
            set_bit(&mut q, i);
        }
    }
    Some(q)
}

impl PartialOrd for U256 {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp_u(other))
    }
}
impl Ord for U256 {
    fn cmp(&self, other: &Self) -> Ordering {
        self.cmp_u(other)
    }
}

impl fmt::Display for U256 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_dec_string())
    }
}

/// `ethers.formatUnits(value, decimals)`: decimal string, trailing zeros and
/// trailing dot trimmed.
pub fn format_units(value: &U256, decimals: u32) -> String {
    if decimals == 0 {
        return value.to_dec_string();
    }
    let s = value.to_dec_string();
    let d = decimals as usize;
    if s.len() <= d {
        let mut out = String::from("0.");
        for _ in 0..(d - s.len()) {
            out.push('0');
        }
        out.push_str(&s);
        while out.ends_with('0') {
            out.pop();
        }
        if out.ends_with('.') {
            out.pop();
        }
        if out.is_empty() || out == "0" {
            "0".to_string()
        } else {
            out
        }
    } else {
        let split = s.len() - d;
        let int_part = s.get(..split).unwrap_or("0");
        let frac = s.get(split..).unwrap_or("");
        let trimmed = frac.trim_end_matches('0');
        if trimmed.is_empty() {
            int_part.to_string()
        } else {
            format!("{}.{}", int_part, trimmed)
        }
    }
}

/// `ethers.formatEther(value)` = formatUnits 18.
pub fn format_ether(value: &U256) -> String {
    format_units(value, 18)
}

fn parse_decimal_parts(input: &str) -> Result<(bool, String, String, i32), String> {
    // Returns (neg, int_digits, frac_digits, exponent_adjust)
    let s = input.trim();
    if s.is_empty() {
        return Err("invalid decimal value".to_string());
    }
    let (neg, rest) = if let Some(r) = s.strip_prefix('-') {
        (true, r)
    } else if let Some(r) = s.strip_prefix('+') {
        (false, r)
    } else {
        (false, s)
    };
    let (mantissa, exp) = match rest.find(['e', 'E']) {
        Some(pos) => {
            let m = rest.get(..pos).unwrap_or("");
            let e = rest.get(pos + 1..).unwrap_or("");
            let ev = e
                .parse::<i32>()
                .map_err(|_| "invalid exponent".to_string())?;
            (m, ev)
        }
        None => (rest, 0i32),
    };
    let mut split = mantissa.split('.');
    let int_part = split.next().unwrap_or("");
    let frac_part = split.next().unwrap_or("");
    if split.next().is_some() {
        return Err("invalid decimal value".to_string());
    }
    if int_part.is_empty() && frac_part.is_empty() {
        return Err("invalid decimal value".to_string());
    }
    for ch in int_part.chars().chain(frac_part.chars()) {
        if !ch.is_ascii_digit() {
            return Err("invalid decimal value".to_string());
        }
    }
    Ok((
        neg,
        int_part.to_string(),
        frac_part.to_string(),
        exp - frac_part.len() as i32,
    ))
}

/// `ethers.parseUnits(value, decimals)` for non-negative decimal strings.
/// ethers v6 rejects scientific notation (`1e-7` / `1e+21`) — parity here.
pub fn parse_units(input: &str, decimals: u32) -> Result<U256, String> {
    if input.contains('e') || input.contains('E') {
        return Err(format!(
            "invalid FixedNumber string value (argument=\"value\", value=\"{}\", code=INVALID_ARGUMENT, version=6.16.0)",
            input
        ));
    }
    let (neg, int_part, frac_part, exp_adj) = parse_decimal_parts(input)?;
    if neg {
        return Err("negative value not supported".to_string());
    }
    let mut digits = String::new();
    digits.push_str(&int_part);
    digits.push_str(&frac_part);
    // value = digits * 10^(exp_adj) ; we want units = value * 10^decimals
    let mut shift = exp_adj + decimals as i32;
    // strip leading zeros
    let mut d: Vec<u8> = digits.bytes().map(|b| b - b'0').collect();
    while d.len() > 1 && d.first().copied().unwrap_or(0) == 0 {
        d.remove(0);
    }
    if d.len() == 1 && d.first().copied().unwrap_or(0) == 0 {
        return Ok(U256::ZERO);
    }
    if shift < 0 {
        let drop = (-shift) as usize;
        if drop > d.len() {
            return Err("fractional component exceeds decimals".to_string());
        }
        // Check dropped digits are all zero (ethers rejects non-zero excess).
        let split = d.len() - drop;
        if d.iter().skip(split).any(|&x| x != 0) {
            return Err("fractional component exceeds decimals".to_string());
        }
        d.truncate(split);
        if d.is_empty() {
            return Ok(U256::ZERO);
        }
        shift = 0;
    }
    let mut v = U256::ZERO;
    let ten = U256::from_u64(10);
    for x in d {
        let t = v
            .checked_mul(&ten)
            .ok_or_else(|| "value overflow".to_string())?;
        v = t
            .checked_add(&U256::from_u64(x as u64))
            .ok_or_else(|| "value overflow".to_string())?;
    }
    for _ in 0..shift {
        v = v
            .checked_mul(&ten)
            .ok_or_else(|| "value overflow".to_string())?;
    }
    Ok(v)
}

pub fn parse_ether(input: &str) -> Result<U256, String> {
    parse_units(input, 18)
}

