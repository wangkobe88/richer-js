//! Minimal exact unsigned big integer used by JS numeric parsing/formatting.
//!
//! Little-endian base-2^32 limbs. Only the operations required by
//! `string_to_number`, `parse_int`, `toFixed`/`toPrecision`/`toExponential`
//! and BigInt↔Number comparisons are implemented.

use std::cmp::Ordering;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct BigUint {
    pub limbs: Vec<u32>,
}

impl BigUint {
    pub fn zero() -> Self {
        Self { limbs: Vec::new() }
    }

    pub fn from_u64(v: u64) -> Self {
        let mut b = Self {
            limbs: vec![v as u32, (v >> 32) as u32],
        };
        b.trim();
        b
    }

    pub fn is_zero(&self) -> bool {
        self.limbs.is_empty()
    }

    fn trim(&mut self) {
        while self.limbs.last() == Some(&0) {
            self.limbs.pop();
        }
    }

    pub fn bit_len(&self) -> usize {
        match self.limbs.last() {
            None => 0,
            Some(&top) => (self.limbs.len() - 1) * 32 + (32 - top.leading_zeros() as usize),
        }
    }

    pub fn bit_at(&self, i: usize) -> bool {
        let w = i / 32;
        if w >= self.limbs.len() {
            return false;
        }
        ((self.limbs[w] >> (i % 32)) & 1) != 0
    }

    pub fn set_bit(&mut self, i: usize) {
        let w = i / 32;
        if w >= self.limbs.len() {
            self.limbs.resize(w + 1, 0);
        }
        self.limbs[w] |= 1u32 << (i % 32);
    }

    pub fn cmp(&self, other: &Self) -> Ordering {
        if self.limbs.len() != other.limbs.len() {
            return self.limbs.len().cmp(&other.limbs.len());
        }
        for i in (0..self.limbs.len()).rev() {
            match self.limbs[i].cmp(&other.limbs[i]) {
                Ordering::Equal => {}
                o => return o,
            }
        }
        Ordering::Equal
    }

    pub fn add_small(&mut self, add: u32) {
        let mut carry = add as u64;
        for limb in self.limbs.iter_mut() {
            let s = *limb as u64 + carry;
            *limb = s as u32;
            carry = s >> 32;
            if carry == 0 {
                break;
            }
        }
        if carry != 0 {
            self.limbs.push(carry as u32);
        }
    }

    pub fn mul_add_small(&mut self, mul: u32, add: u32) {
        let mut carry = add as u64;
        let m = mul as u64;
        for limb in self.limbs.iter_mut() {
            let v = (*limb as u64) * m + carry;
            *limb = v as u32;
            carry = v >> 32;
        }
        while carry != 0 {
            self.limbs.push(carry as u32);
            carry >>= 32;
        }
        self.trim();
    }

    pub fn mul_small(&mut self, mul: u32) {
        self.mul_add_small(mul, 0);
    }

    pub fn shl_bits(&self, n: usize) -> Self {
        if self.is_zero() || n == 0 {
            return self.clone();
        }
        let word_shift = n / 32;
        let bit_shift = n % 32;
        let mut out = vec![0u32; self.limbs.len() + word_shift + 1];
        if bit_shift == 0 {
            for (i, &l) in self.limbs.iter().enumerate() {
                out[i + word_shift] = l;
            }
        } else {
            let mut carry = 0u32;
            for (i, &l) in self.limbs.iter().enumerate() {
                out[i + word_shift] = (l << bit_shift) | carry;
                carry = l >> (32 - bit_shift);
            }
            out[self.limbs.len() + word_shift] = carry;
        }
        let mut b = Self { limbs: out };
        b.trim();
        b
    }

    pub fn shl_bits_in_place(&mut self, n: usize) {
        if n == 0 || self.is_zero() {
            return;
        }
        *self = self.shl_bits(n);
    }

    pub fn shr_bits(&self, n: usize) -> Self {
        if n == 0 {
            return self.clone();
        }
        let word_shift = n / 32;
        let bit_shift = n % 32;
        if word_shift >= self.limbs.len() {
            return Self::zero();
        }
        let mut out = Vec::with_capacity(self.limbs.len() - word_shift);
        if bit_shift == 0 {
            out.extend_from_slice(&self.limbs[word_shift..]);
        } else {
            for i in word_shift..self.limbs.len() {
                let lo = self.limbs[i] >> bit_shift;
                let hi = if i + 1 < self.limbs.len() {
                    self.limbs[i + 1] << (32 - bit_shift)
                } else {
                    0
                };
                out.push(lo | hi);
            }
        }
        let mut b = Self { limbs: out };
        b.trim();
        b
    }

    /// Top bits when the value has `bit_len() <= 64` or generally the low 64
    /// bits of `self >> n`.
    fn shr_bits_to_u64(&self, n: usize) -> u64 {
        let mut out = 0u64;
        for k in 0..53 {
            if self.bit_at(n + k) {
                out |= 1u64 << k;
            }
        }
        out
    }

    /// `floor(self / 2^q)` with half-up rounding (ties away from zero).
    pub fn shr_round_half_up(&self, q: usize) -> Self {
        let mut r = self.shr_bits(q);
        if q > 0 && self.bit_at(q - 1) {
            r.add_small(1);
        }
        r
    }

    pub fn sub(&self, other: &Self) -> Self {
        debug_assert!(self.cmp(other) != Ordering::Less);
        let mut out = Vec::with_capacity(self.limbs.len());
        let mut borrow: i64 = 0;
        for i in 0..self.limbs.len() {
            let a = self.limbs[i] as i64;
            let b = if i < other.limbs.len() {
                other.limbs[i] as i64
            } else {
                0
            };
            let mut v = a - b - borrow;
            if v < 0 {
                v += 1i64 << 32;
                borrow = 1;
            } else {
                borrow = 0;
            }
            out.push(v as u32);
        }
        let mut r = Self { limbs: out };
        r.trim();
        r
    }

    pub fn div_rem_small(&self, d: u32) -> (Self, u32) {
        let mut q = vec![0u32; self.limbs.len()];
        let mut rem: u64 = 0;
        for i in (0..self.limbs.len()).rev() {
            let cur = (rem << 32) | self.limbs[i] as u64;
            q[i] = (cur / d as u64) as u32;
            rem = cur % d as u64;
        }
        let mut qb = Self { limbs: q };
        qb.trim();
        (qb, rem as u32)
    }

    pub fn div_rem(&self, d: &Self) -> (Self, Self) {
        assert!(!d.is_zero(), "division by zero");
        if self.cmp(d) == Ordering::Less {
            return (Self::zero(), self.clone());
        }
        let nb = self.bit_len();
        let db = d.bit_len();
        let mut q = Self::zero();
        let mut r = self.clone();
        let mut shift = nb - db;
        loop {
            let shifted = d.shl_bits(shift);
            if r.cmp(&shifted) != Ordering::Less {
                r = r.sub(&shifted);
                q.set_bit(shift);
            }
            if shift == 0 {
                break;
            }
            shift -= 1;
        }
        (q, r)
    }

    pub fn mul_pow5(&mut self, exp: u32) {
        // 5^13 = 1_220_703_125 fits in u32.
        const FIVE_13: u32 = 1_220_703_125;
        let mut e = exp;
        while e >= 13 {
            self.mul_small(FIVE_13);
            e -= 13;
        }
        if e > 0 {
            let mut f = 1u32;
            for _ in 0..e {
                f *= 5;
            }
            self.mul_small(f);
        }
    }

    pub fn to_decimal_string(&self) -> String {
        if self.is_zero() {
            return "0".to_string();
        }
        let mut cur = self.clone();
        let mut chunks: Vec<u32> = Vec::new();
        while !cur.is_zero() {
            let (q, r) = cur.div_rem_small(1_000_000_000);
            chunks.push(r);
            cur = q;
        }
        let mut s = String::new();
        if let Some(&top) = chunks.last() {
            s.push_str(&top.to_string());
        }
        for &c in chunks.iter().rev().skip(1) {
            s.push_str(&format!("{:09}", c));
        }
        s
    }

    /// Parse a non-empty digit string in `radix` (2..=36). Returns `None` if
    /// any character is not a digit below `radix`.
    pub fn from_radix_digits(digits: &str, radix: u32) -> Option<Self> {
        if digits.is_empty() {
            return None;
        }
        let mut v = Self::zero();
        for c in digits.chars() {
            let d = c.to_digit(36)?;
            if d >= radix {
                return None;
            }
            v.mul_add_small(radix, d);
        }
        Some(v)
    }

    /// Round-to-nearest ties-even conversion to `f64` (nonnegative integers).
    pub fn to_f64(&self) -> f64 {
        let b = self.bit_len();
        if b == 0 {
            return 0.0;
        }
        if b <= 53 {
            let mut v = 0u64;
            for limb in self.limbs.iter().rev() {
                v = (v << 32) | *limb as u64;
            }
            return v as f64;
        }
        let mut s = b - 53;
        let mut q = self.shr_bits_to_u64(s);
        if self.bit_at(s - 1) {
            let mut sticky = false;
            for i in 0..s - 1 {
                if self.bit_at(i) {
                    sticky = true;
                    break;
                }
            }
            if sticky || (q & 1) == 1 {
                q += 1;
            }
        }
        if q == (1u64 << 53) {
            q >>= 1;
            s += 1;
        }
        let biased = s + 1075;
        if biased >= 2047 {
            return f64::INFINITY;
        }
        let bits = ((biased as u64) << 52) | (q & ((1u64 << 52) - 1));
        f64::from_bits(bits)
    }
}

/// Signed big integer (decimal magnitude + sign).
#[derive(Clone, Debug)]
pub struct BigInt {
    pub neg: bool,
    pub mag: BigUint,
}

impl BigInt {
    pub fn zero() -> Self {
        Self {
            neg: false,
            mag: BigUint::zero(),
        }
    }

    /// Parse a BigInt literal per `$jsBigInt` (`^-?\d+$`), trimming leading
    /// zeros and normalising `-0` to positive zero.
    pub fn from_decimal_str(s: &str) -> Option<Self> {
        let (neg, digits) = if let Some(rest) = s.strip_prefix('-') {
            (true, rest)
        } else if let Some(rest) = s.strip_prefix('+') {
            (false, rest)
        } else {
            (false, s)
        };
        if digits.is_empty() || !digits.chars().all(|c| c.is_ascii_digit()) {
            return None;
        }
        let mag = BigUint::from_radix_digits(digits, 10)?;
        let neg = neg && !mag.is_zero();
        Some(Self { neg, mag })
    }

    pub fn cmp_mag(&self, other: &Self) -> Ordering {
        self.mag.cmp(&other.mag)
    }

    /// Exact signed BigInt comparison.
    pub fn cmp_signed(&self, other: &Self) -> Ordering {
        use Ordering::*;
        match (self.neg, other.neg) {
            (false, false) => self.mag.cmp(&other.mag),
            (true, true) => other.mag.cmp(&self.mag),
            (true, false) => Less,
            (false, true) => Greater,
        }
    }

    pub fn to_number(&self) -> f64 {
        let f = self.mag.to_f64();
        if self.neg {
            -f
        } else {
            f
        }
    }
}

/// Compare a nonnegative BigUint with a finite/non-finite nonnegative f64.
pub fn cmp_biguint_f64(mag: &BigUint, x: f64) -> Option<Ordering> {
    use Ordering::*;
    if x.is_nan() {
        return None;
    }
    if x == f64::INFINITY {
        return Some(Less);
    }
    if x < 0.0 {
        return Some(Greater);
    }
    if x == 0.0 {
        return Some(mag.cmp(&BigUint::zero()));
    }
    debug_assert!(x > 0.0 && x.is_finite());
    let bits = x.to_bits();
    let exp_raw = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    if exp_raw == 0 {
        // subnormal: 0 < x < 1
        return Some(if mag.is_zero() { Less } else { Greater });
    }
    let mant = (1u64 << 52) | frac;
    let e = exp_raw - 1075;
    let floor = if e >= 0 {
        BigUint::from_u64(mant).shl_bits(e as usize)
    } else {
        let sh = (-e) as usize;
        if sh >= 64 {
            BigUint::zero()
        } else {
            BigUint::from_u64(mant >> sh)
        }
    };
    match mag.cmp(&floor) {
        Less => Some(Less),
        Greater => Some(Greater),
        Equal => {
            let is_int = if e >= 0 {
                true
            } else {
                let sh = (-e) as usize;
                // mant is a non-zero 53-bit integer: for sh >= 64 the value is
                // strictly between 0 and 1 (never an integer).
                sh < 64 && (mant & ((1u64 << sh) - 1)) == 0
            };
            if is_int {
                Some(Equal)
            } else {
                Some(Less)
            }
        }
    }
}
