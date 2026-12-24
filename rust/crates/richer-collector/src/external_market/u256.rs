//! Self-contained 256-bit unsigned / signed integer helpers for external-market
//! decoding (no external big-integer crates).

use std::cmp::Ordering;
use std::fmt;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct U256 {
    /// Little-endian 64-bit limbs.
    limbs: [u64; 4],
}

impl U256 {
    pub const fn zero() -> Self {
        Self { limbs: [0; 4] }
    }

    pub const fn one() -> Self {
        Self {
            limbs: [1, 0, 0, 0],
        }
    }

    pub const fn from_u64(v: u64) -> Self {
        Self {
            limbs: [v, 0, 0, 0],
        }
    }

    pub fn from_u128(v: u128) -> Self {
        Self {
            limbs: [v as u64, (v >> 64) as u64, 0, 0],
        }
    }

    pub fn is_zero(&self) -> bool {
        self.limbs == [0, 0, 0, 0]
    }

    pub fn is_negative_int256(&self) -> bool {
        (self.limbs[3] >> 63) != 0
    }

    pub fn limbs(&self) -> [u64; 4] {
        self.limbs
    }

    pub fn bit(&self, i: usize) -> bool {
        if i >= 256 {
            return false;
        }
        let w = i / 64;
        let b = i % 64;
        ((self.limbs[w] >> b) & 1) != 0
    }

    pub fn cmp_u(&self, other: &U256) -> Ordering {
        for i in (0..4).rev() {
            match self.limbs[i].cmp(&other.limbs[i]) {
                Ordering::Equal => {}
                o => return o,
            }
        }
        Ordering::Equal
    }

    /// Adds `v`; returns `None` on overflow past 256 bits.
    pub fn checked_add(&self, other: &U256) -> Option<U256> {
        let mut out = [0u64; 4];
        let mut carry = false;
        for i in 0..4 {
            let (s1, c1) = self.limbs[i].overflowing_add(other.limbs[i]);
            let (s2, c2) = s1.overflowing_add(if carry { 1 } else { 0 });
            out[i] = s2;
            carry = c1 || c2;
        }
        if carry {
            None
        } else {
            Some(U256 { limbs: out })
        }
    }

    /// Subtracts `other` (requires self >= other); returns `None` otherwise.
    pub fn checked_sub(&self, other: &U256) -> Option<U256> {
        if self.cmp_u(other) == Ordering::Less {
            return None;
        }
        let mut out = [0u64; 4];
        let mut borrow = false;
        for i in 0..4 {
            let (d1, b1) = self.limbs[i].overflowing_sub(other.limbs[i]);
            let (d2, b2) = d1.overflowing_sub(if borrow { 1 } else { 0 });
            out[i] = d2;
            borrow = b1 || b2;
        }
        Some(U256 { limbs: out })
    }

    /// Multiply by 10 and add a digit; returns `None` on overflow.
    pub fn mul10_add(&self, digit: u8) -> Option<U256> {
        let mut out = [0u64; 4];
        let mut carry: u128 = digit as u128;
        for i in 0..4 {
            let v = (self.limbs[i] as u128) * 10 + carry;
            out[i] = v as u64;
            carry = v >> 64;
        }
        if carry != 0 {
            None
        } else {
            Some(U256 { limbs: out })
        }
    }

    /// Multiply by 16 and add a hex digit; returns `None` on overflow.
    pub fn mul16_add(&self, digit: u8) -> Option<U256> {
        let mut out = [0u64; 4];
        let mut carry: u128 = digit as u128;
        for i in 0..4 {
            let v = (self.limbs[i] as u128) * 16 + carry;
            out[i] = v as u64;
            carry = v >> 64;
        }
        if carry != 0 {
            None
        } else {
            Some(U256 { limbs: out })
        }
    }

    pub fn from_dec_str(s: &str) -> Option<U256> {
        if s.is_empty() {
            return None;
        }
        let mut v = U256::zero();
        let bytes = s.as_bytes();
        let mut i = 0;
        if bytes[0] == b'+' {
            i = 1;
        }
        if i >= bytes.len() {
            return None;
        }
        for &b in &bytes[i..] {
            if !b.is_ascii_digit() {
                return None;
            }
            v = v.mul10_add(b - b'0')?;
        }
        Some(v)
    }

    /// Unsigned hex/decimal integer parse as used for ABI decimal strings and
    /// hex word parsing. Accepts 0x/0X prefix.
    pub fn from_hex_str(s: &str) -> Option<U256> {
        let t = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
        if t.is_empty() {
            return None;
        }
        let mut v = U256::zero();
        for c in t.chars() {
            let d = match c {
                '0'..='9' => c as u8 - b'0',
                'a'..='f' => c as u8 - b'a' + 10,
                'A'..='F' => c as u8 - b'A' + 10,
                _ => return None,
            };
            v = v.mul16_add(d)?;
        }
        Some(v)
    }

    pub fn div_rem_u64(&self, d: u64) -> (U256, u64) {
        if d == 0 {
            return (U256::zero(), 0);
        }
        let mut q = [0u64; 4];
        let mut rem: u128 = 0;
        for i in (0..4).rev() {
            let cur = (rem << 64) | self.limbs[i] as u128;
            q[i] = (cur / d as u128) as u64;
            rem = cur % d as u128;
        }
        (U256 { limbs: q }, rem as u64)
    }

    pub fn to_dec_string(&self) -> String {
        if self.is_zero() {
            return "0".to_string();
        }
        let mut v = *self;
        let mut chunks: Vec<u64> = Vec::new();
        while !v.is_zero() {
            let (q, r) = v.div_rem_u64(1_000_000_000);
            chunks.push(r);
            v = q;
        }
        let mut out = String::new();
        if let Some(last) = chunks.pop() {
            out.push_str(&last.to_string());
        }
        while let Some(c) = chunks.pop() {
            out.push_str(&format!("{:09}", c));
        }
        out
    }

    pub fn to_f64(&self) -> f64 {
        richer_core::jsnum::string_to_number(&self.to_dec_string())
    }

    pub fn pow2(bits: usize) -> U256 {
        if bits >= 256 {
            return U256::zero();
        }
        let mut limbs = [0u64; 4];
        limbs[bits / 64] = 1u64 << (bits % 64);
        U256 { limbs }
    }

    /// `2^256 - self` (two's complement magnitude of negative int256).
    pub fn twos_complement(&self) -> U256 {
        let mut out = [0u64; 4];
        let mut carry = true;
        for i in 0..4 {
            let (v, c1) = (!self.limbs[i]).overflowing_add(if carry { 1 } else { 0 });
            out[i] = v;
            carry = c1;
        }
        U256 { limbs: out }
    }

    /// `2^256 - 1` max value.
    pub fn max() -> U256 {
        U256 {
            limbs: [u64::MAX; 4],
        }
    }
}

impl Ord for U256 {
    fn cmp(&self, other: &Self) -> Ordering {
        self.cmp_u(other)
    }
}

impl PartialOrd for U256 {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp_u(other))
    }
}

impl fmt::Display for U256 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_dec_string())
    }
}

/// Signed 256-bit integer in sign+magnitude form.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct I256 {
    neg: bool,
    mag: U256,
}

impl I256 {
    pub fn zero() -> Self {
        Self {
            neg: false,
            mag: U256::zero(),
        }
    }

    pub fn from_u256_twos_complement(v: U256) -> Self {
        if v.is_negative_int256() {
            let mag = v.twos_complement();
            Self { neg: !mag.is_zero(), mag }
        } else {
            Self { neg: false, mag: v }
        }
    }

    pub fn from_i64(v: i64) -> Self {
        if v < 0 {
            let mag = U256::from_u128(v.unsigned_abs() as u128);
            Self { neg: true, mag }
        } else {
            Self {
                neg: false,
                mag: U256::from_u64(v as u64),
            }
        }
    }

    pub fn from_parts(neg: bool, mag: U256) -> Self {
        Self {
            neg: neg && !mag.is_zero(),
            mag,
        }
    }

    pub fn is_negative(&self) -> bool {
        self.neg && !self.mag.is_zero()
    }

    pub fn is_zero(&self) -> bool {
        self.mag.is_zero()
    }

    pub fn magnitude(&self) -> U256 {
        self.mag
    }

    pub fn positive_magnitude(&self) -> U256 {
        if self.neg {
            U256::zero()
        } else {
            self.mag
        }
    }

    pub fn negative_magnitude(&self) -> U256 {
        if self.neg {
            self.mag
        } else {
            U256::zero()
        }
    }

    pub fn to_dec_string(&self) -> String {
        if self.mag.is_zero() {
            "0".to_string()
        } else if self.neg {
            format!("-{}", self.mag.to_dec_string())
        } else {
            self.mag.to_dec_string()
        }
    }

    pub fn to_f64(&self) -> f64 {
        if self.mag.is_zero() {
            0.0
        } else {
            let s = self.to_dec_string();
            richer_core::jsnum::string_to_number(&s)
        }
    }
}

impl fmt::Display for I256 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.to_dec_string())
    }
}
