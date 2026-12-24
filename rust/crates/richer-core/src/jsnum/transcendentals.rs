//! Bit-exact port of V8 12.9 `src/base/ieee754.cc` fdlibm functions:
//! log / log2 / log10 / exp / pow (+ hardware sqrt).

#[inline]
fn set_high_word(x: f64, hi: u32) -> f64 {
    let bits = (x.to_bits() & 0x0000_0000_FFFF_FFFF) | ((hi as u64) << 32);
    f64::from_bits(bits)
}

#[inline]
fn set_low_word(x: f64, lo: u32) -> f64 {
    let bits = (x.to_bits() & 0xFFFF_FFFF_0000_0000) | (lo as u64);
    f64::from_bits(bits)
}

pub fn sqrt(x: f64) -> f64 {
    x.sqrt()
}

// ─────────────────────────────── log ───────────────────────────────

pub fn log(x: f64) -> f64 {
    const LN2_HI: f64 = 6.93147180369123816490e-01;
    const LN2_LO: f64 = 1.90821492927058770002e-10;
    const TWO54: f64 = 1.80143985094819840000e+16;
    const LG1: f64 = 6.666666666666735130e-01;
    const LG2: f64 = 3.999999999940941908e-01;
    const LG3: f64 = 2.857142874366239149e-01;
    const LG4: f64 = 2.222219843214978396e-01;
    const LG5: f64 = 1.818357216161805012e-01;
    const LG6: f64 = 1.531383769920937332e-01;
    const LG7: f64 = 1.479819860511658591e-01;

    let bits = x.to_bits();
    let mut hx = (bits >> 32) as i32;
    let lx = (bits & 0xffffffff) as u32;
    let mut x = x;
    let mut k: i32 = 0;
    if hx < 0x0010_0000 {
        if (((hx & 0x7fff_ffff) as u32) | lx) == 0 {
            return f64::NEG_INFINITY;
        }
        if hx < 0 {
            return f64::NAN;
        }
        k -= 54;
        x *= TWO54;
        hx = (x.to_bits() >> 32) as i32;
    }
    if hx >= 0x7ff0_0000 {
        return x + x;
    }
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let i = (hx + 0x95f64) & 0x100000;
    x = set_high_word(x, (hx | (i ^ 0x3ff0_0000)) as u32);
    k += i >> 20;
    let f = x - 1.0;
    // Note: V8's binary is compiled with FP contraction (arm64 FMA) on the
    // fdlibm expressions; mul_add reproduces the exact fused operations
    // observed from the clang -O2 LLVM IR (fmuladd sites).
    if (0x000f_ffff & (2 + hx)) < 3 {
        if f == 0.0 {
            if k == 0 {
                return 0.0;
            }
            let dk = k as f64;
            return dk.mul_add(LN2_HI, dk * LN2_LO);
        }
        let r = (f * f) * f.mul_add(-0.33333333333333333, 0.5);
        if k == 0 {
            return f - r;
        }
        let dk = k as f64;
        let t = (-dk).mul_add(LN2_LO, r) - f;
        return dk.mul_add(LN2_HI, -t);
    }
    let s = f / (2.0 + f);
    let dk = k as f64;
    let z = s * s;
    let i2 = hx - 0x6147a;
    let w = z * z;
    let j = 0x6b851 - hx;
    let t1_inner = w.mul_add(LG6, LG4);
    let t1_inner2 = w.mul_add(t1_inner, LG2);
    let t1 = w * t1_inner2;
    let t2_inner = w.mul_add(LG7, LG5);
    let t2_inner2 = w.mul_add(t2_inner, LG3);
    let t2_inner3 = w.mul_add(t2_inner2, LG1);
    let t2 = z * t2_inner3;
    let idx = i2 | j;
    let r = t2 + t1;
    if idx > 0 {
        let hfsq = (f * 0.5) * f;
        let sum = hfsq + r;
        if k == 0 {
            let inner = (-s).mul_add(sum, hfsq);
            return f - inner;
        }
        let inner = s.mul_add(sum, dk * LN2_LO);
        let t = (hfsq - inner) - f;
        return dk.mul_add(LN2_HI, -t);
    }
    let fr = f - r;
    if k == 0 {
        return (-s).mul_add(fr, f);
    }
    let inner = s.mul_add(fr, dk * -LN2_LO);
    let t = inner - f;
    dk.mul_add(LN2_HI, -t)
}

// ─────────────────────────────── log2 ──────────────────────────────

const LG1: f64 = 6.666666666666735130e-01;
const LG2: f64 = 3.999999999940941908e-01;
const LG3: f64 = 2.857142874366239149e-01;
const LG4: f64 = 2.222219843214978396e-01;
const LG5: f64 = 1.818357216161805012e-01;
const LG6: f64 = 1.531383769920937332e-01;
const LG7: f64 = 1.479819860511658591e-01;

#[inline]
fn k_log1p(f: f64) -> f64 {
    let s = f / (2.0 + f);
    let z = s * s;
    let w = z * z;
    let t1 = w * w.mul_add(w.mul_add(LG6, LG4), LG2);
    let t2 = z * w.mul_add(w.mul_add(w.mul_add(LG7, LG5), LG3), LG1);
    let r = t2 + t1;
    let hfsq = 0.5 * f * f;
    s * (hfsq + r)
}

pub fn log2(x: f64) -> f64 {
    const TWO54: f64 = 1.80143985094819840000e+16;
    const IVLN2HI: f64 = 1.44269504072144627571e+00;
    const IVLN2LO: f64 = 1.67517131648865118353e-10;

    let bits = x.to_bits();
    let mut hx = (bits >> 32) as i32;
    let lx = (bits & 0xffffffff) as u32;
    let mut x = x;
    let mut k: i32 = 0;
    if hx < 0x0010_0000 {
        if (((hx & 0x7fff_ffff) as u32) | lx) == 0 {
            return f64::NEG_INFINITY;
        }
        if hx < 0 {
            return f64::NAN;
        }
        k -= 54;
        x *= TWO54;
        hx = (x.to_bits() >> 32) as i32;
    }
    if hx >= 0x7ff0_0000 {
        return x + x;
    }
    if hx == 0x3ff0_0000 && lx == 0 {
        return 0.0;
    }
    k += (hx >> 20) - 1023;
    hx &= 0x000f_ffff;
    let i = (hx + 0x95f64) & 0x100000;
    x = set_high_word(x, (hx | (i ^ 0x3ff0_0000)) as u32);
    k += i >> 20;
    let y = k as f64;
    let f = x - 1.0;
    let hfsq = 0.5 * f * f;
    let r = k_log1p(f);
    let hi = set_low_word(f - hfsq, 0);
    let lo = (f - hi) - hfsq + r;
    let mut val_hi = hi * IVLN2HI;
    let mut val_lo = (lo + hi).mul_add(IVLN2LO, lo * IVLN2HI);
    let w = y + val_hi;
    val_lo += (y - w) + val_hi;
    val_hi = w;
    val_lo + val_hi
}

// ─────────────────────────────── log10 ─────────────────────────────

pub fn log10(x: f64) -> f64 {
    const TWO54: f64 = 1.80143985094819840000e+16;
    const IVLN10: f64 = 4.34294481903251816668e-01;
    const LOG10_2HI: f64 = 3.01029995663611771306e-01;
    const LOG10_2LO: f64 = 3.69423907715893078616e-13;

    let bits = x.to_bits();
    let mut hx = (bits >> 32) as i32;
    let mut lx = (bits & 0xffffffff) as u32;
    let mut x = x;
    let mut k: i32 = 0;
    if hx < 0x0010_0000 {
        if (((hx & 0x7fff_ffff) as u32) | lx) == 0 {
            return f64::NEG_INFINITY;
        }
        if hx < 0 {
            return f64::NAN;
        }
        k -= 54;
        x *= TWO54;
        let b = x.to_bits();
        hx = (b >> 32) as i32;
        lx = (b & 0xffffffff) as u32;
    }
    if hx >= 0x7ff0_0000 {
        return x + x;
    }
    if hx == 0x3ff0_0000 && lx == 0 {
        return 0.0;
    }
    k += (hx >> 20) - 1023;
    // V8: `i = (k & 0x80000000) >> 31;` — 0x80000000 is unsigned, so the
    // logical shift yields 1 for negative k (not -1).
    let i = if k < 0 { 1 } else { 0 };
    let new_hx = (hx & 0x000f_ffff) | ((0x3ff - i) << 20);
    let y = (k + i) as f64;
    x = set_high_word(x, new_hx as u32);
    x = set_low_word(x, lx);
    let z = y.mul_add(LOG10_2LO, IVLN10 * log(x));
    y.mul_add(LOG10_2HI, z)
}

// ─────────────────────────────── exp ───────────────────────────────

pub fn exp(x: f64) -> f64 {
    const ONE: f64 = 1.0;
    const HALF: [f64; 2] = [0.5, -0.5];
    const O_THRESHOLD: f64 = 7.09782712893383973096e+02;
    const U_THRESHOLD: f64 = -7.45133219101941108420e+02;
    const LN2HI: [f64; 2] = [6.93147180369123816490e-01, -6.93147180369123816490e-01];
    const LN2LO: [f64; 2] = [1.90821492927058770002e-10, -1.90821492927058770002e-10];
    const INVLN2: f64 = 1.44269504088896338700e+00;
    const P1: f64 = 1.66666666666666019037e-01;
    const P2: f64 = -2.77777777770155933842e-03;
    const P3: f64 = 6.61375632143793436117e-05;
    const P4: f64 = -1.65339022054652515390e-06;
    const P5: f64 = 4.13813679705723846039e-08;
    const E: f64 = 2.718281828459045;
    const HUGE: f64 = 1.0e+300;
    const TWOM1000: f64 = 9.33263618503218878990e-302;
    const TWO1023: f64 = 8.988465674311579539e307;

    let bits = x.to_bits();
    let mut hx = (bits >> 32) as u32;
    let lx = (bits & 0xffffffff) as u32;
    let xsb = (hx >> 31) & 1;
    hx &= 0x7fff_ffff;
    if hx >= 0x4086_2e42 {
        if hx >= 0x7ff0_0000 {
            if ((hx & 0xfffff) | lx) != 0 {
                return x + x;
            }
            return if xsb == 0 { x } else { 0.0 };
        }
        if x > O_THRESHOLD {
            return HUGE * HUGE;
        }
        if x < U_THRESHOLD {
            return TWOM1000 * TWOM1000;
        }
    }
    let mut x = x;
    let mut k: i32 = 0;
    let mut hi = 0.0f64;
    let mut lo = 0.0f64;
    if hx > 0x3fd6_2e42 {
        if hx < 0x3ff0_a2b2 {
            if x == 1.0 {
                return E;
            }
            hi = x - LN2HI[xsb as usize];
            lo = LN2LO[xsb as usize];
            k = 1 - xsb as i32 - xsb as i32;
        } else {
            k = x.mul_add(INVLN2, HALF[xsb as usize]) as i32;
            let t = k as f64;
            hi = (-t).mul_add(LN2HI[0], x);
            lo = t * LN2LO[0];
        }
        x = hi - lo;
    } else if hx < 0x3e30_0000 {
        if HUGE + x > ONE {
            return ONE + x;
        }
    } else {
        k = 0;
    }
    let t = x * x;
    let twopk_bits: u32 = if k >= -1021 {
        0x3ff0_0000u32.wrapping_add((k as u32) << 20)
    } else {
        0x3ff0_0000u32.wrapping_add(((k + 1000) as u32) << 20)
    };
    let twopk = f64::from_bits((twopk_bits as u64) << 32);
    let p = t.mul_add(t.mul_add(t.mul_add(t.mul_add(P5, P4), P3), P2), P1);
    let c = (-t).mul_add(p, x);
    if k == 0 {
        return ONE - ((x * c) / (c - 2.0) - x);
    }
    let y = ONE - ((lo - (x * c) / (2.0 - c)) - hi);
    if k >= -1021 {
        if k == 1024 {
            return y * 2.0 * TWO1023;
        }
        return y * twopk;
    }
    y * twopk * TWOM1000
}

// ─────────────────────────────── pow ───────────────────────────────

/// Correctly rounded `z * 2^n` (for finite z and bounded n), matching IEC 60559
/// `scalbn` including subnormal rounding ties-to-even.
fn scalbn(z: f64, n: i32) -> f64 {
    if z == 0.0 || !z.is_finite() {
        return z;
    }
    let bits = z.to_bits();
    let sign = bits >> 63;
    let exp_raw = ((bits >> 52) & 0x7ff) as i32;
    let frac = bits & ((1u64 << 52) - 1);
    let (m, e) = if exp_raw == 0 {
        (frac, -1074i32)
    } else {
        ((1u64 << 52) | frac, exp_raw - 1075i32)
    };
    let new_e = e + n;
    let top_exp = new_e + (63 - m.leading_zeros() as i32);
    let out_bits: u64;
    if top_exp > 1023 {
        out_bits = (sign << 63) | (0x7ffu64 << 52);
    } else if top_exp >= -1022 {
        let hb = 63 - m.leading_zeros() as i32;
        let mant53 = m << (52 - hb) as u32;
        let biased = (top_exp + 1023) as u64;
        out_bits = (sign << 63) | (biased << 52) | (mant53 & ((1u64 << 52) - 1));
    } else {
        // subnormal (or underflow to zero): value in units of 2^-1074
        let shift_q = new_e + 1074;
        let mut q: u64;
        if shift_q >= 0 {
            q = m << (shift_q as u32);
        } else {
            let sh = (-shift_q) as u32;
            q = if sh >= 64 { 0 } else { m >> sh };
            // round to nearest even: compare 2*rem with 2^sh
            if sh < 128 {
                let rem = if sh >= 64 { m } else { m & ((1u64 << sh) - 1) };
                let threshold = 1u128 << sh;
                let twice_rem = (rem as u128) * 2;
                if twice_rem > threshold || (twice_rem == threshold && (q & 1) == 1) {
                    q += 1;
                }
            }
        }
        if q >= (1u64 << 52) {
            out_bits = (sign << 63) | (1u64 << 52);
        } else {
            out_bits = (sign << 63) | q;
        }
    }
    f64::from_bits(out_bits)
}

pub fn pow(x: f64, y: f64) -> f64 {
    const BP: [f64; 2] = [1.0, 1.5];
    const DP_H: [f64; 2] = [0.0, 5.84962487220764160156e-01];
    const DP_L: [f64; 2] = [0.0, 1.35003920212974897128e-08];
    const TWO53: f64 = 9007199254740992.0;
    const HUGE: f64 = 1.0e300;
    const TINY: f64 = 1.0e-300;
    const L1: f64 = 5.99999999999994648725e-01;
    const L2: f64 = 4.28571428578550184252e-01;
    const L3: f64 = 3.33333329818377432918e-01;
    const L4: f64 = 2.72728123808534006489e-01;
    const L5: f64 = 2.30660745775561754067e-01;
    const L6: f64 = 2.06975017800338417784e-01;
    const P1: f64 = 1.66666666666666019037e-01;
    const P2: f64 = -2.77777777770155933842e-03;
    const P3: f64 = 6.61375632143793436117e-05;
    const P4: f64 = -1.65339022054652515390e-06;
    const P5: f64 = 4.13813679705723846039e-08;
    const LG2: f64 = 6.93147180559945286227e-01;
    const LG2_H: f64 = 6.93147182464599609375e-01;
    const LG2_L: f64 = -1.90465429995776804525e-09;
    const OVT: f64 = 8.0085662595372944372e-0017;
    const CP: f64 = 9.61796693925975554329e-01;
    const CP_H: f64 = 9.61796700954437255859e-01;
    const CP_L: f64 = -7.02846165095275826516e-09;
    const IVLN2: f64 = 1.44269504088896338700e+00;
    const IVLN2_H: f64 = 1.44269502162933349609e+00;
    const IVLN2_L: f64 = 1.92596299112661746887e-08;

    let xb = x.to_bits();
    let yb = y.to_bits();
    let hx = (xb >> 32) as i32;
    let lx = (xb & 0xffffffff) as u32;
    let hy = (yb >> 32) as i32;
    let ly = (yb & 0xffffffff) as u32;
    let ix = hx & 0x7fffffff;
    let iy = hy & 0x7fffffff;

    if ((iy as u32) | ly) == 0 {
        return 1.0;
    }
    if ix > 0x7ff0_0000
        || (ix == 0x7ff0_0000 && lx != 0)
        || iy > 0x7ff0_0000
        || (iy == 0x7ff0_0000 && ly != 0)
    {
        return x + y;
    }

    let mut yisint: i32 = 0;
    if hx < 0 {
        if iy >= 0x4340_0000 {
            yisint = 2;
        } else if iy >= 0x3ff0_0000 {
            let k = (iy >> 20) - 0x3ff;
            if k > 20 {
                let shift = (52 - k) as u32;
                let j = ly >> shift;
                if (j << shift) == ly {
                    yisint = 2 - (j & 1) as i32;
                }
            } else if ly == 0 {
                let shift = (20 - k) as u32;
                let j = (iy >> shift) as u32;
                if (j << shift) == iy as u32 {
                    yisint = 2 - (j & 1) as i32;
                }
            }
        }
    }

    if ly == 0 {
        if iy == 0x7ff0_0000 {
            if ((ix - 0x3ff0_0000) | lx as i32) == 0 {
                return y - y;
            } else if ix >= 0x3ff0_0000 {
                return if hy >= 0 { y } else { 0.0 };
            } else {
                return if hy < 0 { -y } else { 0.0 };
            }
        }
        if iy == 0x3ff0_0000 {
            if hy < 0 {
                return 1.0 / x;
            }
            return x;
        }
        if hy == 0x4000_0000 {
            return x * x;
        }
        if hy == 0x3fe0_0000 && hx >= 0 {
            return sqrt(x);
        }
    }

    let mut ax = x.abs();
    if lx == 0 && (ix == 0x7ff0_0000 || ix == 0 || ix == 0x3ff0_0000) {
        let mut z = ax;
        if hy < 0 {
            z = 1.0 / z;
        }
        if hx < 0 {
            if ((ix - 0x3ff0_0000) | yisint) == 0 {
                z = f64::NAN;
            } else if yisint == 1 {
                z = -z;
            }
        }
        return z;
    }

    let mut n: i32 = if hx < 0 { 0 } else { 1 };
    if (n | yisint) == 0 {
        return f64::NAN;
    }
    let mut s = 1.0f64;
    if (n | (yisint - 1)) == 0 {
        s = -1.0;
    }

    let mut t1: f64;
    let t2: f64;
    if iy > 0x41e0_0000 {
        if iy > 0x43f0_0000 {
            if ix <= 0x3fef_ffff {
                return if hy < 0 { HUGE * HUGE } else { TINY * TINY };
            }
            if ix >= 0x3ff0_0000 {
                return if hy > 0 { HUGE * HUGE } else { TINY * TINY };
            }
        }
        if ix < 0x3fef_ffff {
            return if hy < 0 { s * HUGE * HUGE } else { s * TINY * TINY };
        }
        if ix > 0x3ff0_0000 {
            return if hy > 0 { s * HUGE * HUGE } else { s * TINY * TINY };
        }
        let t = ax - 1.0;
        let nt = -t;
        let w = (t * t)
            * nt.mul_add(
                nt.mul_add(0.25, 0.3333333333333333333333),
                0.5,
            );
        let u = IVLN2_H * t;
        let v = t.mul_add(IVLN2_L, w * (-IVLN2));
        t1 = u + v;
        t1 = set_low_word(t1, 0);
        t2 = v - (t1 - u);
    } else {
        n = 0;
        let mut ix_mut = ix;
        if ix_mut < 0x0010_0000 {
            ax *= TWO53;
            n -= 53;
            ix_mut = (ax.to_bits() >> 32) as i32;
        }
        n += (ix_mut >> 20) - 0x3ff;
        let j = ix_mut & 0x000f_ffff;
        ix_mut = j | 0x3ff0_0000;
        let k: usize;
        if j <= 0x3988E {
            k = 0;
        } else if j < 0xBB67A {
            k = 1;
        } else {
            k = 0;
            n += 1;
            ix_mut -= 0x0010_0000;
        }
        ax = set_high_word(ax, ix_mut as u32);
        let u = ax - BP[k];
        let v = 1.0 / (ax + BP[k]);
        let ss = u * v;
        let s_h = set_low_word(ss, 0);
        let high_bits = (((ix_mut >> 1) | 0x2000_0000) + 0x0008_0000 + ((k as i32) << 18)) as u32;
        let t_h = f64::from_bits((high_bits as u64) << 32);
        let t_l = ax - (t_h - BP[k]);
        let ns_h = -s_h;
        let inner1 = ns_h.mul_add(t_h, u);
        let inner2 = ns_h.mul_add(t_l, inner1);
        let s_l = v * inner2;
        let mut s2 = ss * ss;
        let poly = s2.mul_add(
            s2.mul_add(
                s2.mul_add(
                    s2.mul_add(s2.mul_add(L6, L5), L4),
                    L3,
                ),
                L2,
            ),
            L1,
        );
        let mut r = (s2 * s2) * poly;
        r = s_l.mul_add(s_h + ss, r);
        s2 = s_h * s_h;
        let t_h2 = set_low_word(3.0 + s2 + r, 0);
        let t_l2 = r - ((t_h2 - 3.0) - s2);
        let u2 = s_h * t_h2;
        let v2 = s_l.mul_add(t_h2, t_l2 * ss);
        let p_h = set_low_word(u2 + v2, 0);
        let p_l = v2 - (p_h - u2);
        let z_h = CP_H * p_h;
        let z_l = p_h.mul_add(CP_L, p_l * CP) + DP_L[k];
        let t = n as f64;
        t1 = set_low_word(((z_h + z_l) + DP_H[k]) + t, 0);
        t2 = z_l - (((t1 - t) - DP_H[k]) - z_h);
    }

    let y1 = set_low_word(y, 0);
    let p_l = (y - y1).mul_add(t1, y * t2);
    let mut p_h = y1 * t1;
    let mut z = p_l + p_h;
    let zb = z.to_bits();
    let mut j_u = (zb >> 32) as u32;
    let i_u = (zb & 0xffffffff) as u32;
    let j_i = j_u as i32;
    if j_i >= 0x4090_0000 {
        if ((j_u.wrapping_sub(0x4090_0000)) | i_u) != 0 {
            return s * HUGE * HUGE;
        } else if p_l + OVT > z - p_h {
            return s * HUGE * HUGE;
        }
    } else if ((j_i & 0x7fff_ffff) as u32) >= 0x4090_cc00 {
        if ((j_u.wrapping_sub(0xc090_cc00)) | i_u) != 0 {
            return s * TINY * TINY;
        } else if p_l <= z - p_h {
            return s * TINY * TINY;
        }
    }

    let i2 = j_i & 0x7fff_ffff;
    let mut k2 = (i2 >> 20) - 0x3ff;
    let mut n2: i32 = 0;
    if i2 > 0x3fe0_0000 {
        n2 = j_i.wrapping_add(0x0010_0000 >> (k2 + 1));
        k2 = ((n2 & 0x7fff_ffff) >> 20) - 0x3ff;
        let t = f64::from_bits(((n2 & !(0x000f_ffff >> k2)) as u32 as u64) << 32);
        n2 = ((n2 & 0x000f_ffff) | 0x0010_0000) >> (20 - k2);
        if j_i < 0 {
            n2 = -n2;
        }
        p_h -= t;
    }
    let mut t = set_low_word(p_l + p_h, 0);
    let u = t * LG2_H;
    let v = (p_l - (t - p_h)).mul_add(LG2, t * LG2_L);
    z = u + v;
    let w = v - (z - u);
    t = z * z;
    let poly = t.mul_add(t.mul_add(t.mul_add(t.mul_add(P5, P4), P3), P2), P1);
    let tt = (-t).mul_add(poly, z);
    let denom = (tt - 2.0) - z.mul_add(w, w);
    let r = (z * tt) / denom;
    z = 1.0 - (r - z);
    j_u = (z.to_bits() >> 32) as u32;
    j_u = j_u.wrapping_add((n2 as u32) << 20);
    let j2 = j_u as i32;
    if (j2 >> 20) <= 0 {
        z = scalbn(z, n2);
    } else {
        let tmp = (z.to_bits() >> 32) as u32;
        z = set_high_word(z, tmp.wrapping_add((n2 as u32) << 20));
    }
    s * z
}
