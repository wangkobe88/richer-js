//! Pure-Rust secp256k1 ECDSA + RLP + Ethereum legacy transaction signing
//! (traders-live §2.2 Signer / §4.3 `FastLegacyNonceManager`).
//!
//! - Keccak-256 / EIP-55 helpers are shared with `traders::util`; SHA-256 and
//!   HMAC-SHA-256 are shared with `richer-core::crypto`. No new dependencies.
//! - Deterministic nonces follow RFC6979 (HMAC-SHA256) with low-S
//!   normalization, byte-identical to `ethers@6` `SigningKey.sign` /
//!   `Wallet.signTransaction`.
//! - Legacy transactions are EIP-155 when `chainId != 0`
//!   (`v = chainId*2 + 35 + recoveryParity`) and pre-EIP-155 otherwise
//!   (`v = 27 + recoveryParity`). Typed transactions are out of scope: every
//!   live trader (FourMeme/Flap/PCS) signs legacy `type=0` transactions only.
//! - Every failure is a loud `Err(String)`; no panics, no `unsafe`, no
//!   randomness, no I/O.
//! - Error strings: legal-format range/length failures never echo the
//!   private key; malformed-hex failures follow ethers v6's
//!   `invalid BytesLike value (... value="<input>" ...)` text and therefore
//!   echo the malformed input (documented ethers-parity contract; QA N1).
//! - Not constant-time: modular inverse (branching binary extended GCD),
//!   Jacobian double-and-add scalar multiplication and U256 comparisons are
//!   variable-time. No constant-time guarantee is claimed (QA N7).

use std::cmp::Ordering;

use richer_core::crypto::hmac_sha256;

use crate::traders::uint::U256;
use crate::traders::util::{hex_encode_lower, keccak256, to_checksum_address};

// ───────────────────────────── curve constants ─────────────────────────────

/// secp256k1 field prime p = 2^256 - 2^32 - 977.
const P: U256 = U256([
    0xFFFFFFFEFFFFFC2F,
    0xFFFFFFFFFFFFFFFF,
    0xFFFFFFFFFFFFFFFF,
    0xFFFFFFFFFFFFFFFF,
]);

/// secp256k1 curve order n.
const N: U256 = U256([
    0xBFD25E8CD0364141,
    0xBAAEDCE6AF48A03B,
    0xFFFFFFFFFFFFFFFE,
    0xFFFFFFFFFFFFFFFF,
]);

/// Generator Gx = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798.
const GX: U256 = U256([
    0x59F2815B16F81798,
    0x029BFCDB2DCE28D9,
    0x55A06295CE870B07,
    0x79BE667EF9DCBBAC,
]);

/// Generator Gy = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8.
const GY: U256 = U256([
    0x9C47D08FFB10D4B8,
    0xFD17B448A6855419,
    0x5DA4FBFC0E1108A8,
    0x483ADA7726A3C465,
]);

/// Public curve field modulus p (for boundary tests / callers).
pub const SECP256K1_FIELD_MODULUS: U256 = P;
/// Public curve order n (for boundary tests / callers).
pub const SECP256K1_ORDER: U256 = N;

/// 2^256 - p = 2^32 + 977 (pseudo-Mersenne reduction constant).
const FIELD_C: u64 = 0x1000003D1;

const CURVE_B: u64 = 7;

// ───────────────────────────── 256-bit helpers ─────────────────────────────

fn is_less(a: &U256, b: &U256) -> bool {
    a.cmp_u(b) == Ordering::Less
}

fn is_even(v: &U256) -> bool {
    v.0[0] & 1 == 0
}

fn bit_at(v: &U256, i: usize) -> bool {
    let w = i / 64;
    if w >= 4 {
        false
    } else {
        (v.0[w] >> (i % 64)) & 1 != 0
    }
}

fn shr1(v: &U256) -> U256 {
    let mut out = [0u64; 4];
    let mut carry = 0u64;
    for i in (0..4).rev() {
        let cur = v.0[i];
        out[i] = (cur >> 1) | (carry << 63);
        carry = cur & 1;
    }
    U256(out)
}

fn shr2(v: &U256) -> U256 {
    shr1(&shr1(v))
}

/// Wrapping `a - b` for 256-bit values (caller guarantees the wrapped result
/// is the intended non-negative value, matching 257-bit remainder math).
fn sub_wrapping(a: &U256, b: &U256) -> U256 {
    let mut out = [0u64; 4];
    let mut borrow: u128 = 0;
    for i in 0..4 {
        let av = a.0[i] as u128;
        let bv = b.0[i] as u128 + borrow;
        if av >= bv {
            out[i] = (av - bv) as u64;
            borrow = 0;
        } else {
            out[i] = ((1u128 << 64) + av - bv) as u64;
            borrow = 1;
        }
    }
    U256(out)
}

fn bytes32_to_u256(bytes: &[u8; 32]) -> U256 {
    let mut limbs = [0u64; 4];
    for i in 0..4 {
        let off = i * 8;
        let mut v = 0u64;
        for k in 0..8 {
            v = (v << 8) | bytes[off + k] as u64;
        }
        limbs[3 - i] = v;
    }
    U256(limbs)
}

fn u256_to_bytes32(v: &U256) -> [u8; 32] {
    v.to_be_bytes_32()
}

/// Reduce an arbitrary 512-bit product modulo `m` via binary long division
/// (same 257-bit-running-remainder shape as `uint::div_wide`).
fn reduce_wide_mod(w: [u64; 8], m: &U256) -> U256 {
    let mut r = U256::ZERO;
    for i in (0..512usize).rev() {
        let bit = (w[i / 64] >> (i % 64)) & 1;
        let mut out = [0u64; 4];
        let mut carry = bit;
        for j in 0..4 {
            let cur = r.0[j];
            out[j] = (cur << 1) | carry;
            carry = cur >> 63;
        }
        let shifted = U256(out);
        if carry != 0 || !is_less(&shifted, m) {
            r = sub_wrapping(&shifted, m);
        } else {
            r = shifted;
        }
    }
    r
}

fn add_mod(a: &U256, b: &U256, m: &U256) -> U256 {
    match a.checked_add(b) {
        Some(s) => {
            if is_less(&s, m) {
                s
            } else {
                match s.checked_sub(m) {
                    Some(d) => d,
                    None => U256::ZERO,
                }
            }
        }
        None => {
            // a + b >= 2^256 and a, b < m: (a + b) - m = a - (m - b).
            let mb = match m.checked_sub(b) {
                Some(v) => v,
                None => return U256::ZERO,
            };
            match a.checked_sub(&mb) {
                Some(v) => v,
                None => U256::ZERO,
            }
        }
    }
}

fn sub_mod(a: &U256, b: &U256, m: &U256) -> U256 {
    if !is_less(a, b) {
        match a.checked_sub(b) {
            Some(v) => v,
            None => U256::ZERO,
        }
    } else {
        let diff = match b.checked_sub(a) {
            Some(v) => v,
            None => return U256::ZERO,
        };
        match m.checked_sub(&diff) {
            Some(v) => v,
            None => U256::ZERO,
        }
    }
}

/// Binary extended-GCD modular inverse for odd modulus `m` (HAC 14.61).
/// Returns `None` when `a == 0`, `m` is zero/even, `a mod m == 0` (which also
/// covers the odd-modulus edge `m == 1`: `gcd` is 1 but there is no inverse
/// residue below 1), or `gcd(a, m) != 1` (including odd composite moduli that
/// share a factor with `a`, e.g. `(3, 9)`). Always terminates for every
/// `(a, m)` input. Not constant-time.
pub fn mod_inverse(a: &U256, m: &U256) -> Option<U256> {
    if a.is_zero() || m.is_zero() || is_even(m) {
        return None;
    }
    let reduced = if is_less(a, m) {
        *a
    } else {
        a.rem(m)?
    };
    if reduced.is_zero() {
        return None;
    }
    let mut u = reduced;
    let mut v = *m;
    let mut x1 = U256::ONE;
    let mut x2 = U256::ZERO;
    while u != U256::ONE && v != U256::ONE {
        while is_even(&u) {
            u = shr1(&u);
            x1 = halve_mod(&x1, m);
        }
        while is_even(&v) {
            v = shr1(&v);
            x2 = halve_mod(&x2, m);
        }
        if u == U256::ONE || v == U256::ONE {
            break;
        }
        // Both u and v are odd and > 1 here. Equal means gcd(a, m) = u > 1:
        // the inverse does not exist, and subtracting would yield 0 and hang
        // the inner halving loop (QA N2).
        if u == v {
            return None;
        }
        if !is_less(&u, &v) {
            u = match u.checked_sub(&v) {
                Some(t) => t,
                None => return None,
            };
            x1 = sub_mod(&x1, &x2, m);
        } else {
            v = match v.checked_sub(&u) {
                Some(t) => t,
                None => return None,
            };
            x2 = sub_mod(&x2, &x1, m);
        }
    }
    if u == U256::ONE {
        Some(x1)
    } else if v == U256::ONE {
        Some(x2)
    } else {
        None
    }
}

/// `x / 2 mod m` for odd `m` (x < m): if x even shift, else `(x + m) / 2`
/// computed as `(x >> 1) + (m >> 1) + 1` (fits in < m, no 257-bit carry).
fn halve_mod(x: &U256, m: &U256) -> U256 {
    if is_even(x) {
        return shr1(x);
    }
    let a = shr1(x);
    let b = shr1(m);
    match a.checked_add(&b) {
        Some(s) => match s.checked_add(&U256::ONE) {
            Some(v) => v,
            None => U256::ZERO,
        },
        None => U256::ZERO,
    }
}

// ───────────────────────────── field arithmetic (mod p) ─────────────────────────────

/// Reduce a 512-bit product modulo p = 2^256 - FIELD_C using two folds:
/// `X = lo + hi*2^256 ≡ lo + hi*FIELD_C (mod p)`.
fn reduce_field_wide(w: [u64; 8]) -> U256 {
    let mut t = [0u64; 5];
    let mut carry: u128 = 0;
    for i in 0..4 {
        let prod = (w[4 + i] as u128) * (FIELD_C as u128) + carry;
        t[i] = prod as u64;
        carry = prod >> 64;
    }
    t[4] = carry as u64;
    let mut carry2: u128 = 0;
    for i in 0..4 {
        let s = t[i] as u128 + w[i] as u128 + carry2;
        t[i] = s as u64;
        carry2 = s >> 64;
    }
    t[4] += carry2 as u64;
    // Second fold: hi = t[4] < 2^33, hi*FIELD_C < 2^66.
    let hi = t[4] as u128;
    let prod = hi * (FIELD_C as u128);
    let low = prod as u64;
    let high = (prod >> 64) as u64;
    let mut r = [t[0], t[1], t[2], t[3]];
    let s0 = r[0] as u128 + low as u128;
    r[0] = s0 as u64;
    let mut c: u128 = s0 >> 64;
    let s1 = r[1] as u128 + high as u128 + c;
    r[1] = s1 as u64;
    c = s1 >> 64;
    let s2 = r[2] as u128 + c;
    r[2] = s2 as u64;
    c = s2 >> 64;
    let s3 = r[3] as u128 + c;
    r[3] = s3 as u64;
    let carry4 = (s3 >> 64) as u64;
    let mut out = U256(r);
    if carry4 != 0 {
        // 2^256 ≡ FIELD_C (mod p); out is small here so no overflow.
        if let Some(v) = out.checked_add(&U256::from_u64(FIELD_C)) {
            out = v;
        }
    }
    if !is_less(&out, &P) {
        if let Some(v) = out.checked_sub(&P) {
            out = v;
        }
    }
    out
}

pub fn field_add(a: &U256, b: &U256) -> U256 {
    add_mod(a, b, &P)
}

pub fn field_sub(a: &U256, b: &U256) -> U256 {
    sub_mod(a, b, &P)
}

pub fn field_mul(a: &U256, b: &U256) -> U256 {
    reduce_field_wide(a.mul_wide(b))
}

pub fn field_square(a: &U256) -> U256 {
    field_mul(a, a)
}

pub fn field_inverse(a: &U256) -> Option<U256> {
    mod_inverse(a, &P)
}

fn scalar_add(a: &U256, b: &U256) -> U256 {
    add_mod(a, b, &N)
}

fn scalar_sub(a: &U256, b: &U256) -> U256 {
    sub_mod(a, b, &N)
}

fn scalar_mul(a: &U256, b: &U256) -> U256 {
    reduce_wide_mod(a.mul_wide(b), &N)
}

fn scalar_inverse(a: &U256) -> Option<U256> {
    mod_inverse(a, &N)
}

fn field_double(a: &U256) -> U256 {
    field_add(a, a)
}

fn field_triple(a: &U256) -> U256 {
    field_add(&field_double(a), a)
}

fn field_pow(base: &U256, exp: &U256) -> U256 {
    let mut result = U256::ONE;
    let b = *base;
    for i in (0..256usize).rev() {
        result = field_square(&result);
        if bit_at(exp, i) {
            result = field_mul(&result, &b);
        }
    }
    result
}

/// `(p + 1) / 4`, the square-root exponent for p ≡ 3 (mod 4).
fn field_sqrt_exp() -> U256 {
    match P.checked_add(&U256::ONE) {
        Some(pp1) => shr2(&pp1),
        None => U256::ZERO,
    }
}

// ───────────────────────────── scalar helpers (mod n) ─────────────────────────────

fn scalar_from_bytes(bytes: &[u8; 32]) -> Option<U256> {
    let v = bytes32_to_u256(bytes);
    if v.is_zero() || !is_less(&v, &N) {
        None
    } else {
        Some(v)
    }
}

fn digest_mod_n(digest: &[u8; 32]) -> U256 {
    let z = bytes32_to_u256(digest);
    if !is_less(&z, &N) {
        match z.checked_sub(&N) {
            Some(v) => v,
            None => z,
        }
    } else {
        z
    }
}

// ───────────────────────────── points (Jacobian internals) ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SecpPoint {
    Infinity,
    Affine { x: U256, y: U256 },
}

#[derive(Clone, Copy)]
struct JacPoint {
    x: U256,
    y: U256,
    z: U256,
}

impl JacPoint {
    fn infinity() -> Self {
        Self {
            x: U256::ZERO,
            y: U256::ONE,
            z: U256::ZERO,
        }
    }
    fn from_point(point: &SecpPoint) -> Self {
        match point {
            SecpPoint::Infinity => Self::infinity(),
            SecpPoint::Affine { x, y } => Self {
                x: *x,
                y: *y,
                z: U256::ONE,
            },
        }
    }
    fn is_infinity(&self) -> bool {
        self.z.is_zero()
    }
}

fn jac_double(p: &JacPoint) -> JacPoint {
    if p.is_infinity() || p.y.is_zero() {
        return JacPoint::infinity();
    }
    let a = field_square(&p.x); // X^2
    let b = field_square(&p.y); // Y^2
    let c = field_square(&b); // Y^4
    let x_plus_b = field_add(&p.x, &b);
    // D = 2*((X+B)^2 - A - C) = 4*X*Y^2
    let d = field_mul(
        &field_sub(&field_sub(&field_square(&x_plus_b), &a), &c),
        &U256::from_u64(2),
    );
    let e = field_triple(&a); // M = 3*X^2
    let f = field_square(&e);
    let x3 = field_sub(&f, &field_double(&d));
    let eight_c = field_mul(&c, &U256::from_u64(8));
    let y3 = field_sub(&field_mul(&e, &field_sub(&d, &x3)), &eight_c);
    let z3 = field_mul(&field_mul(&p.y, &p.z), &U256::from_u64(2));
    JacPoint {
        x: x3,
        y: y3,
        z: z3,
    }
}

fn jac_add(p: &JacPoint, q: &JacPoint) -> JacPoint {
    if p.is_infinity() {
        return *q;
    }
    if q.is_infinity() {
        return *p;
    }
    let z1z1 = field_square(&p.z);
    let z2z2 = field_square(&q.z);
    let u1 = field_mul(&p.x, &z2z2);
    let u2 = field_mul(&q.x, &z1z1);
    let s1 = field_mul(&p.y, &field_mul(&q.z, &z2z2));
    let s2 = field_mul(&q.y, &field_mul(&p.z, &z1z1));
    if u1 == u2 {
        if s1 == s2 {
            return jac_double(p);
        }
        return JacPoint::infinity();
    }
    let h = field_sub(&u2, &u1);
    let r = field_sub(&s2, &s1);
    let hh = field_square(&h);
    let hhh = field_mul(&h, &hh);
    let u1hh = field_mul(&u1, &hh);
    let two_u1hh = field_double(&u1hh);
    let x3 = field_sub(&field_sub(&field_square(&r), &hhh), &two_u1hh);
    let y3 = field_sub(
        &field_mul(&r, &field_sub(&u1hh, &x3)),
        &field_mul(&s1, &hhh),
    );
    let z3 = field_mul(&field_mul(&h, &p.z), &q.z);
    JacPoint {
        x: x3,
        y: y3,
        z: z3,
    }
}

fn jac_to_affine(p: &JacPoint) -> Option<SecpPoint> {
    if p.is_infinity() {
        return None;
    }
    let zinv = field_inverse(&p.z)?;
    let zinv2 = field_square(&zinv);
    let zinv3 = field_mul(&zinv2, &zinv);
    Some(SecpPoint::Affine {
        x: field_mul(&p.x, &zinv2),
        y: field_mul(&p.y, &zinv3),
    })
}

fn jac_scalar_mul(base: &SecpPoint, scalar: &U256) -> SecpPoint {
    if scalar.is_zero() || *base == SecpPoint::Infinity {
        return SecpPoint::Infinity;
    }
    let addend = JacPoint::from_point(base);
    let mut acc = JacPoint::infinity();
    for i in (0..256usize).rev() {
        acc = jac_double(&acc);
        if bit_at(scalar, i) {
            acc = jac_add(&acc, &addend);
        }
    }
    jac_to_affine(&acc).unwrap_or(SecpPoint::Infinity)
}

impl SecpPoint {
    pub fn generator() -> Self {
        SecpPoint::Affine { x: GX, y: GY }
    }

    /// Validate coordinates are on the curve `y^2 = x^3 + 7 (mod p)`.
    pub fn from_coords(x: U256, y: U256) -> Result<Self, String> {
        if !is_less(&x, &P) || !is_less(&y, &P) {
            return Err("invalid secp256k1 point: coordinate out of field".to_string());
        }
        let lhs = field_square(&y);
        let x3 = field_mul(&field_square(&x), &x);
        let rhs = field_add(&x3, &U256::from_u64(CURVE_B));
        if lhs != rhs {
            return Err("invalid secp256k1 point: not on curve".to_string());
        }
        Ok(SecpPoint::Affine { x, y })
    }

    pub fn add(&self, other: &Self) -> Self {
        let a = JacPoint::from_point(self);
        let b = JacPoint::from_point(other);
        jac_to_affine(&jac_add(&a, &b)).unwrap_or(SecpPoint::Infinity)
    }

    pub fn double(&self) -> Self {
        let a = JacPoint::from_point(self);
        jac_to_affine(&jac_double(&a)).unwrap_or(SecpPoint::Infinity)
    }

    pub fn mul(&self, scalar: &U256) -> Self {
        jac_scalar_mul(self, scalar)
    }

    /// Uncompressed SEC1 encoding (65 bytes: `0x04 || X || Y`).
    pub fn to_uncompressed(&self) -> Result<Vec<u8>, String> {
        match self {
            SecpPoint::Infinity => Err("point at infinity has no SEC1 encoding".to_string()),
            SecpPoint::Affine { x, y } => {
                let mut out = Vec::with_capacity(65);
                out.push(0x04);
                out.extend_from_slice(&u256_to_bytes32(x));
                out.extend_from_slice(&u256_to_bytes32(y));
                Ok(out)
            }
        }
    }

    /// Compressed SEC1 encoding (33 bytes: `0x02/0x03 || X`).
    pub fn to_compressed(&self) -> Result<Vec<u8>, String> {
        match self {
            SecpPoint::Infinity => Err("point at infinity has no SEC1 encoding".to_string()),
            SecpPoint::Affine { x, y } => {
                let mut out = Vec::with_capacity(33);
                out.push(if is_even(y) { 0x02 } else { 0x03 });
                out.extend_from_slice(&u256_to_bytes32(x));
                Ok(out)
            }
        }
    }
}

/// Derive the public key point from a 32-byte secret scalar (validated
/// `0 < d < n`).
pub fn public_key_point(secret: &[u8; 32]) -> Result<SecpPoint, String> {
    let d = scalar_from_bytes(secret).ok_or_else(|| invalid_scalar_error())?;
    let point = SecpPoint::generator().mul(&d);
    if point == SecpPoint::Infinity {
        return Err("invalid secp256k1 private key: derived point at infinity".to_string());
    }
    Ok(point)
}

fn invalid_scalar_error() -> String {
    "Expected valid bigint: 0 < bigint < curve.n".to_string()
}

pub fn public_key_uncompressed(secret: &[u8; 32]) -> Result<Vec<u8>, String> {
    public_key_point(secret)?.to_uncompressed()
}

pub fn public_key_compressed(secret: &[u8; 32]) -> Result<Vec<u8>, String> {
    public_key_point(secret)?.to_compressed()
}

/// Keccak-256 address (EIP-55 checksummed) from a 64-byte raw public key or
/// 65-byte uncompressed SEC1 key (`0x04` prefix).
pub fn address_from_public_key(pubkey: &[u8]) -> Result<String, String> {
    let raw: &[u8] = match pubkey.len() {
        65 => {
            if pubkey[0] != 0x04 {
                return Err("invalid uncompressed public key prefix".to_string());
            }
            &pubkey[1..]
        }
        64 => pubkey,
        _ => return Err("invalid public key length".to_string()),
    };
    let hash = keccak256(raw);
    let mut body = [0u8; 20];
    for i in 0..20 {
        body[i] = hash[12 + i];
    }
    Ok(to_checksum_address(&format!("0x{}", hex_encode_lower(&body))))
}

pub fn address_from_private_key(secret: &[u8; 32]) -> Result<String, String> {
    let uncompressed = public_key_uncompressed(secret)?;
    address_from_public_key(&uncompressed)
}

/// Parse a hex private key string. Accepts `0x` + 64 hex and bare 64 hex
/// (matching `PureAddressCodec::parse_private_key`); enforces `0 < d < n`.
/// Error text: wrong length -> fixed `Invalid private key length`; range
/// errors -> fixed curve-order message (no key echo); malformed hex -> ethers
/// v6 `invalid BytesLike value` text, which echoes the input (ethers parity;
/// see `traders::util::validate_private_key_hex`). The decoded byte `Vec` is
/// zeroized on both success and length-error paths.
pub fn parse_private_key_str(s: &str) -> Result<[u8; 32], String> {
    let pk = if let Some(rest) = s.strip_prefix("0x") {
        if rest.len() != 64 {
            return Err("Invalid private key length".to_string());
        }
        s.to_string()
    } else if s.len() == 64 {
        format!("0x{}", s)
    } else {
        return Err("Invalid private key length".to_string());
    };
    crate::traders::util::validate_private_key_hex(&pk)?;
    let body = pk.strip_prefix("0x").unwrap_or("");
    let mut bytes = crate::traders::util::hex_decode(body)
        .map_err(|_| invalid_scalar_error())?;
    if bytes.len() != 32 {
        richer_core::crypto::zeroize(&mut bytes);
        return Err("Invalid private key length".to_string());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&bytes);
    richer_core::crypto::zeroize(&mut bytes);
    Ok(out)
}

/// Validate 32 raw private-key bytes (`0 < d < n`).
/// Note: an invalid 32-byte input is copied into a stack buffer before the
/// range check rejects it and that copy is not zeroized (QA N8; invalid-key
/// material only). Valid keys are returned for the caller to own/zeroize.
pub fn parse_private_key_bytes(bytes: &[u8]) -> Result<[u8; 32], String> {
    if bytes.len() != 32 {
        return Err("Invalid private key length".to_string());
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(bytes);
    if scalar_from_bytes(&out).is_none() {
        return Err(invalid_scalar_error());
    }
    Ok(out)
}

// ───────────────────────────── ECDSA / RFC6979 ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct EcSignature {
    pub r: U256,
    pub s: U256,
    /// Recovery id (0..3; `0/1` for nearly all signatures, `2/3` only when
    /// `R.x >= n`). EIP-155 legacy `v` uses ethers' `recovery != 0` parity.
    pub recovery_id: u8,
}

fn hmac_parts(key: &[u8; 32], parts: &[&[u8]]) -> [u8; 32] {
    let mut data = Vec::new();
    for part in parts {
        data.extend_from_slice(part);
    }
    hmac_sha256(key, &data)
}

fn reseed_empty(k: &mut [u8; 32], v: &mut [u8; 32]) {
    let zero = [0x00u8];
    let new_k = hmac_parts(k, &[v, &zero]);
    *k = new_k;
    let new_v = hmac_parts(k, &[v]);
    *v = new_v;
}

fn drbg_next_k(k: &mut [u8; 32], v: &mut [u8; 32]) -> U256 {
    loop {
        let next_v = hmac_parts(k, &[v]);
        *v = next_v;
        let candidate = bytes32_to_u256(v);
        if !candidate.is_zero() && is_less(&candidate, &N) {
            return candidate;
        }
        reseed_empty(k, v);
    }
}

/// RFC6979 deterministic nonce `k` for `(secret, digest)` (first valid k,
/// matching `@noble/curves`/ethers `lowS: true` pre-normalization path).
pub fn rfc6979_k(secret: &[u8; 32], digest: &[u8; 32]) -> Result<U256, String> {
    let d = scalar_from_bytes(secret).ok_or_else(|| invalid_scalar_error())?;
    let z = digest_mod_n(digest);
    let d_bytes = u256_to_bytes32(&d);
    let z_bytes = u256_to_bytes32(&z);
    let mut seed = Vec::with_capacity(64);
    seed.extend_from_slice(&d_bytes);
    seed.extend_from_slice(&z_bytes);
    let mut k = [0u8; 32];
    let mut v = [0x01u8; 32];
    let zero = [0x00u8];
    let one = [0x01u8];
    let new_k = hmac_parts(&k, &[&v, &zero, &seed]);
    k = new_k;
    let new_v = hmac_parts(&k, &[&v]);
    v = new_v;
    let new_k = hmac_parts(&k, &[&v, &one, &seed]);
    k = new_k;
    let new_v = hmac_parts(&k, &[&v]);
    v = new_v;
    let candidate = drbg_next_k(&mut k, &mut v);
    Ok(candidate)
}

/// Sign a 32-byte digest with deterministic RFC6979 ECDSA and low-S
/// normalization. Errors loudly for invalid keys or degenerate signatures.
pub fn sign_digest(secret: &[u8; 32], digest: &[u8; 32]) -> Result<EcSignature, String> {
    let d = scalar_from_bytes(secret).ok_or_else(|| invalid_scalar_error())?;
    let z = digest_mod_n(digest);
    let d_bytes = u256_to_bytes32(&d);
    let z_bytes = u256_to_bytes32(&z);
    let mut seed = Vec::with_capacity(64);
    seed.extend_from_slice(&d_bytes);
    seed.extend_from_slice(&z_bytes);
    let mut k_state = [0u8; 32];
    let mut v_state = [0x01u8; 32];
    let zero = [0x00u8];
    let one = [0x01u8];
    let new_k = hmac_parts(&k_state, &[&v_state, &zero, &seed]);
    k_state = new_k;
    let new_v = hmac_parts(&k_state, &[&v_state]);
    v_state = new_v;
    let new_k = hmac_parts(&k_state, &[&v_state, &one, &seed]);
    k_state = new_k;
    let new_v = hmac_parts(&k_state, &[&v_state]);
    v_state = new_v;

    let half_n = shr1(&N);
    for attempt in 0..1024usize {
        if attempt > 0 {
            reseed_empty(&mut k_state, &mut v_state);
        }
        let k = drbg_next_k(&mut k_state, &mut v_state);
        let point = SecpPoint::generator().mul(&k);
        let (qx, qy) = match point {
            SecpPoint::Affine { x, y } => (x, y),
            SecpPoint::Infinity => continue,
        };
        let r = if is_less(&qx, &N) {
            qx
        } else {
            match qx.checked_sub(&N) {
                Some(v) => v,
                None => continue,
            }
        };
        if r.is_zero() {
            continue;
        }
        let kinv = match scalar_inverse(&k) {
            Some(v) => v,
            None => continue,
        };
        let rd = scalar_mul(&r, &d);
        let m = scalar_add(&z, &rd);
        let mut s = scalar_mul(&kinv, &m);
        if s.is_zero() {
            continue;
        }
        let mut recovery_id = (if !is_less(&qx, &N) { 2u8 } else { 0u8 })
            | ((qy.0[0] & 1) as u8);
        if !is_less(&s, &half_n) && s != half_n {
            s = match N.checked_sub(&s) {
                Some(v) => v,
                None => continue,
            };
            recovery_id ^= 1;
        }
        return Ok(EcSignature { r, s, recovery_id });
    }
    Err("secp256k1: failed to produce a valid signature".to_string())
}

/// Recover the uncompressed public key (`0x04 || X || Y`, 65 bytes) from a
/// digest and signature (supports recovery ids 0..3).
pub fn recover_public_key(digest: &[u8; 32], sig: &EcSignature) -> Result<Vec<u8>, String> {
    if sig.recovery_id > 3 {
        return Err("invalid signature recovery id".to_string());
    }
    if sig.r.is_zero() || !is_less(&sig.r, &N) || sig.s.is_zero() || !is_less(&sig.s, &N) {
        return Err("invalid signature scalar range".to_string());
    }
    let x = if sig.recovery_id >= 2 {
        match sig.r.checked_add(&N) {
            Some(v) => v,
            None => return Err("invalid signature recovery point".to_string()),
        }
    } else {
        sig.r
    };
    if !is_less(&x, &P) {
        return Err("invalid signature recovery point".to_string());
    }
    let x2 = field_square(&x);
    let x3 = field_mul(&x2, &x);
    let rhs = field_add(&x3, &U256::from_u64(CURVE_B));
    let y_cand = field_pow(&rhs, &field_sqrt_exp());
    if field_square(&y_cand) != rhs {
        return Err("invalid signature: recovery point not on curve".to_string());
    }
    let want_odd = sig.recovery_id & 1 == 1;
    let y = if (y_cand.0[0] & 1 != 0) == want_odd {
        y_cand
    } else {
        field_sub(&U256::ZERO, &y_cand)
    };
    let r_point = SecpPoint::from_coords(x, y)
        .map_err(|e| format!("invalid signature recovery point: {}", e))?;
    let z = digest_mod_n(digest);
    let r_inv = scalar_inverse(&sig.r)
        .ok_or_else(|| "invalid signature: r not invertible".to_string())?;
    let u1 = scalar_mul(&z, &r_inv);
    let u2 = scalar_mul(&sig.s, &r_inv);
    let neg_u1 = if u1.is_zero() { U256::ZERO } else { scalar_sub(&U256::ZERO, &u1) };
    let q1 = SecpPoint::generator().mul(&neg_u1);
    let q2 = r_point.mul(&u2);
    let q = q1.add(&q2);
    q.to_uncompressed()
}

/// Recover the EIP-55 checksummed signer address from a digest and signature.
pub fn recover_address(digest: &[u8; 32], sig: &EcSignature) -> Result<String, String> {
    let pubkey = recover_public_key(digest, sig)?;
    address_from_public_key(&pubkey)
}

// ───────────────────────────── RLP ─────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RlpItem {
    Bytes(Vec<u8>),
    List(Vec<RlpItem>),
}

fn rlp_length_prefix(payload_len: usize, short_base: u8, long_base: u8) -> Vec<u8> {
    if payload_len <= 55 {
        return vec![short_base + payload_len as u8];
    }
    let len_bytes = minimal_be_usize(payload_len);
    let mut out = Vec::with_capacity(1 + len_bytes.len());
    out.push(long_base + len_bytes.len() as u8);
    out.extend_from_slice(&len_bytes);
    out
}

fn minimal_be_usize(v: usize) -> Vec<u8> {
    if v == 0 {
        return Vec::new();
    }
    let mut buf = Vec::new();
    let mut cur = v;
    while cur > 0 {
        buf.push((cur & 0xff) as u8);
        cur >>= 8;
    }
    buf.reverse();
    buf
}

pub fn rlp_encode_bytes(data: &[u8]) -> Vec<u8> {
    if data.len() == 1 && data[0] < 0x80 {
        return vec![data[0]];
    }
    let mut out = rlp_length_prefix(data.len(), 0x80, 0xb7);
    out.extend_from_slice(data);
    out
}

pub fn rlp_encode_list_payload(payload: &[u8]) -> Vec<u8> {
    let mut out = rlp_length_prefix(payload.len(), 0xc0, 0xf7);
    out.extend_from_slice(payload);
    out
}

pub fn rlp_encode_list(items: &[RlpItem]) -> Vec<u8> {
    let mut payload = Vec::new();
    for item in items {
        payload.extend_from_slice(&item.encode());
    }
    rlp_encode_list_payload(&payload)
}

impl RlpItem {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            RlpItem::Bytes(data) => rlp_encode_bytes(data),
            RlpItem::List(items) => rlp_encode_list(items),
        }
    }
}

/// Minimal big-endian byte representation of an unsigned integer
/// (`0` → empty bytes; no leading zeros).
pub fn minimal_be_u256(v: &U256) -> Vec<u8> {
    if v.is_zero() {
        return Vec::new();
    }
    let bytes = v.to_be_bytes_32();
    let mut start = 0usize;
    while start < 32 && bytes[start] == 0 {
        start += 1;
    }
    bytes[start..].to_vec()
}

pub fn minimal_be_u64(v: u64) -> Vec<u8> {
    if v == 0 {
        return Vec::new();
    }
    let bytes = v.to_be_bytes();
    let mut start = 0usize;
    while start < 8 && bytes[start] == 0 {
        start += 1;
    }
    bytes[start..].to_vec()
}

pub fn minimal_be_u128(v: u128) -> Vec<u8> {
    if v == 0 {
        return Vec::new();
    }
    let bytes = v.to_be_bytes();
    let mut start = 0usize;
    while start < 16 && bytes[start] == 0 {
        start += 1;
    }
    bytes[start..].to_vec()
}

pub fn rlp_encode_u64(v: u64) -> Vec<u8> {
    rlp_encode_bytes(&minimal_be_u64(v))
}

pub fn rlp_encode_u128(v: u128) -> Vec<u8> {
    rlp_encode_bytes(&minimal_be_u128(v))
}

pub fn rlp_encode_u256(v: &U256) -> Vec<u8> {
    rlp_encode_bytes(&minimal_be_u256(v))
}

// ───────────────────────────── legacy Ethereum transactions ─────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LegacyTxData {
    pub chain_id: u64,
    pub nonce: u64,
    pub gas_price: U256,
    pub gas_limit: U256,
    /// `None` encodes an empty `to` field (contract creation).
    pub to: Option<[u8; 20]>,
    pub value: U256,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedLegacyTx {
    pub raw: Vec<u8>,
    pub hash: [u8; 32],
    pub signature: EcSignature,
}

fn legacy_base_fields(tx: &LegacyTxData) -> Vec<RlpItem> {
    let to_bytes = match &tx.to {
        Some(addr) => addr.to_vec(),
        None => Vec::new(),
    };
    vec![
        RlpItem::Bytes(minimal_be_u64(tx.nonce)),
        RlpItem::Bytes(minimal_be_u256(&tx.gas_price)),
        RlpItem::Bytes(minimal_be_u256(&tx.gas_limit)),
        RlpItem::Bytes(to_bytes),
        RlpItem::Bytes(minimal_be_u256(&tx.value)),
        RlpItem::Bytes(tx.data.clone()),
    ]
}

/// Legacy unsigned transaction pre-image: 6 fields for `chainId == 0`
/// (pre-EIP-155) or 9 fields `[..., chainId, 0, 0]` for EIP-155.
pub fn encode_unsigned_legacy(tx: &LegacyTxData) -> Vec<u8> {
    let mut fields = legacy_base_fields(tx);
    if tx.chain_id != 0 {
        fields.push(RlpItem::Bytes(minimal_be_u64(tx.chain_id)));
        fields.push(RlpItem::Bytes(Vec::new()));
        fields.push(RlpItem::Bytes(Vec::new()));
    }
    RlpItem::List(fields).encode()
}

/// EIP-155 `v` (or pre-EIP-155 `27/28` when `chainId == 0`). Uses ethers'
/// `recovery != 0` parity semantics (`recovery ? 0x1c : 0x1b`), NOT the low
/// bit `recovery_id & 1`: for the unreachable `recovery_id ∈ {2, 3}` case
/// (`R.x >= n`, probability `(p - n)/p ≈ 2^-128`) both Rust and ethers emit
/// an odd parity bit (`+1`). Intentional ethers-parity alignment (QA N6).
pub fn legacy_v(chain_id: u64, recovery_id: u8) -> u128 {
    let parity: u128 = if recovery_id != 0 { 1 } else { 0 };
    if chain_id == 0 {
        27 + parity
    } else {
        (chain_id as u128) * 2 + 35 + parity
    }
}

pub fn encode_signed_legacy(tx: &LegacyTxData, sig: &EcSignature) -> Vec<u8> {
    let mut fields = legacy_base_fields(tx);
    fields.push(RlpItem::Bytes(minimal_be_u128(legacy_v(
        tx.chain_id,
        sig.recovery_id,
    ))));
    fields.push(RlpItem::Bytes(minimal_be_u256(&sig.r)));
    fields.push(RlpItem::Bytes(minimal_be_u256(&sig.s)));
    RlpItem::List(fields).encode()
}

/// Sign a legacy transaction with deterministic RFC6979 + low-S. Returns raw
/// RLP bytes (ready for `eth_sendRawTransaction`), keccak256 tx hash, and the
/// canonical signature.
pub fn sign_legacy_tx(
    secret: &[u8; 32],
    tx: &LegacyTxData,
) -> Result<SignedLegacyTx, String> {
    let unsigned = encode_unsigned_legacy(tx);
    let digest = keccak256(&unsigned);
    let signature = sign_digest(secret, &digest)?;
    let raw = encode_signed_legacy(tx, &signature);
    let hash = keccak256(&raw);
    Ok(SignedLegacyTx {
        raw,
        hash,
        signature,
    })
}

/// Keccak-256 hash of raw signed transaction bytes.
pub fn transaction_hash(raw: &[u8]) -> [u8; 32] {
    keccak256(raw)
}

/// Raw legacy transaction hash as `0x`-prefixed lowercase hex.
pub fn bytes_to_0x_hex(bytes: &[u8]) -> String {
    format!("0x{}", hex_encode_lower(bytes))
}
