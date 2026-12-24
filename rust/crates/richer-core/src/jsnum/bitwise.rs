//! ECMAScript 32-bit integer conversions and bitwise helpers.

pub fn to_uint32(x: f64) -> u32 {
    if !x.is_finite() || x == 0.0 {
        return 0;
    }
    let t = x.trunc();
    let m = t.rem_euclid(4294967296.0);
    m as u32
}

pub fn to_int32(x: f64) -> i32 {
    to_uint32(x) as i32
}

pub fn imul(a: f64, b: f64) -> i32 {
    (to_uint32(a).wrapping_mul(to_uint32(b))) as i32
}

pub fn shr_u(a: f64, shift: f64) -> u32 {
    (to_uint32(a)) >> (to_uint32(shift) & 31)
}
