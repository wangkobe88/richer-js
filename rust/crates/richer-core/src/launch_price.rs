//! Port of `src/market-analysis/launch-price.js` (baseline 093732b3).
//!
//! Pure functions only: launch-price constants, resolve/floor, p0 closed form,
//! mulberry32, `fitFlapP0Bnb` and cache text/line helpers (no file I/O, no
//! SHA-1 dependency — cache fingerprint SHA-1 and file handling belong to
//! `richer-fa` per spec §4).

use crate::jsnum::{
    self, get_property, gt, lt, number_to_string, string_to_number, to_int32, to_number_value,
    to_string_value, JsTypeError, JsValue,
};

pub const FOURMEME_LAUNCH_PRICE_BNB: f64 = f64::from_bits(0x3e334f98528da557);
pub const FLAP_LAUNCH_PRICE_BNB: f64 = 6.14_f64 / (107036752.0_f64 + 1e9_f64);
pub const FOURMEME_P0_MAXRAISING_COEF: f64 = f64::from_bits(0x3df5e9cbd963978f);

pub fn resolve_launch_price_bnb(platform: Option<&str>, _quote_token: Option<&str>) -> Option<f64> {
    match platform {
        Some("fourmeme") => Some(FOURMEME_LAUNCH_PRICE_BNB),
        Some("flap") => Some(FLAP_LAUNCH_PRICE_BNB),
        _ => None,
    }
}

pub fn resolve_launch_price_bnb_value(platform: &JsValue, _quote_token: &JsValue) -> Option<f64> {
    match platform {
        JsValue::Str(s) => resolve_launch_price_bnb(Some(s.as_str()), None),
        _ => None,
    }
}

pub fn floor_launch_price_bnb(
    launch_const_bnb: Option<f64>,
    min_rel_price_bnb: Option<f64>,
) -> Option<f64> {
    let launch = launch_const_bnb?;
    if !(launch > 0.0) {
        return None;
    }
    if let Some(min_rel) = min_rel_price_bnb {
        if min_rel > 0.0 && min_rel < launch {
            return Some(min_rel);
        }
    }
    Some(launch)
}

/// Strict JS-quirk adapter: preserves original value type (`string`/`bool` etc.).
pub fn floor_launch_price_bnb_value(launch_const_bnb: &JsValue, min_rel_price_bnb: &JsValue) -> JsValue {
    if launch_const_bnb.is_strict_null() || !gt(launch_const_bnb, &JsValue::Number(0.0)) {
        return JsValue::Null;
    }
    if !min_rel_price_bnb.is_nullish()
        && gt(min_rel_price_bnb, &JsValue::Number(0.0))
        && lt(min_rel_price_bnb, launch_const_bnb)
    {
        return min_rel_price_bnb.clone();
    }
    launch_const_bnb.clone()
}

pub fn p0_bnb_from_max_raising(
    max_raising_wei: &JsValue,
    quote_bnb_rate: &JsValue,
) -> Result<Option<f64>, JsTypeError> {
    if max_raising_wei.is_nullish() {
        return Ok(None);
    }
    let max_num = to_number_value(max_raising_wei);
    if !(max_num > 0.0) {
        return Ok(None);
    }
    if quote_bnb_rate.is_nullish() {
        return Ok(None);
    }
    if !gt(quote_bnb_rate, &JsValue::Number(0.0)) {
        return Ok(None);
    }
    // `Number(maxRaisingWei) * coef / 1e18 * quoteBnbRate` mixes Number with
    // the raw quoteBnbRate operand: a BigInt there throws in JS.
    if matches!(quote_bnb_rate, JsValue::BigInt(_)) {
        return Err(JsTypeError {
            message: "Cannot mix BigInt and other types, use explicit conversions".to_string(),
        });
    }
    let rate_num = to_number_value(quote_bnb_rate);
    // Strict left-associative order, no FMA.
    Ok(Some(((max_num * FOURMEME_P0_MAXRAISING_COEF) / 1e18) * rate_num))
}

#[derive(Debug, Clone, Copy)]
pub struct Mulberry32 {
    a: i32,
}

impl Mulberry32 {
    pub fn new_i32(seed_i32: i32) -> Self {
        Self { a: seed_i32 }
    }

    pub fn from_js_value(seed: &JsValue) -> Result<Self, JsTypeError> {
        if matches!(seed, JsValue::BigInt(_)) {
            return Err(JsTypeError {
                message: "Cannot mix BigInt and other types, use explicit conversions".to_string(),
            });
        }
        Ok(Self {
            a: to_int32(to_number_value(seed)),
        })
    }

    pub fn seed_i32(&self) -> i32 {
        self.a
    }

    pub fn next_u32(&mut self) -> u32 {
        self.a = self.a.wrapping_add(0x6D2B_79F5u32 as i32);
        let a = self.a;
        let t0 = (a ^ ((a as u32 >> 15) as i32)).wrapping_mul(1 | a);
        let t1 = t0.wrapping_add((t0 ^ ((t0 as u32 >> 7) as i32)).wrapping_mul(61 | t0));
        let t = t1 ^ t0;
        (t ^ ((t as u32 >> 14) as i32)) as u32
    }

    pub fn next_f64(&mut self) -> f64 {
        self.next_u32() as f64 / 4294967296.0
    }
}

/// JS-value tick shape accepted by `fitFlapP0Bnb` (fields are coerced lazily:
/// seed uses `to_string_value`; loss arithmetic uses implicit ToNumber, where a
/// direct BigInt field throws `Cannot mix BigInt and other types` only if that
/// field is actually reached during loss evaluation).
#[derive(Debug, Clone)]
pub struct FitTickValue {
    pub trade_type: JsValue,
    pub bnb_amount: JsValue,
    pub token_amount: JsValue,
    pub price_bnb: JsValue,
}

impl FitTickValue {
    pub fn into_js_value(self) -> JsValue {
        JsValue::Object(vec![
            ("trade_type".to_string(), self.trade_type),
            ("bnb_amount".to_string(), self.bnb_amount),
            ("token_amount".to_string(), self.token_amount),
            ("price_bnb".to_string(), self.price_bnb),
        ])
    }
}

#[derive(Debug, Clone, Copy)]
pub struct FitTickF64 {
    pub is_buy: bool,
    pub bnb_amount: f64,
    pub token_amount: f64,
    pub price_bnb: f64,
}

#[derive(Debug, Clone, Copy)]
pub struct FitSnapshot {
    pub iteration: usize,
    pub b: [f64; 4],
    pub best_l: f64,
    pub step: [f64; 4],
}

#[derive(Debug, Clone)]
pub struct FitTrace {
    pub p0: f64,
    pub seed: i64,
    pub seed_str: String,
    pub best_l0: f64,
    pub accepts: u32,
    pub snapshots: Vec<FitSnapshot>,
}

fn loss(scalars: &[FitTickF64], r: f64, h: f64, lb: f64, ls: f64, cutoff: f64) -> f64 {
    if !(r > 0.0 && h > -1e9 && lb > 0.5 && lb < 1.5 && ls > 0.5 && ls < 1.5) {
        return 1e18;
    }
    let n0 = 1e9 + h;
    let k = n0 * r;
    let mut eth = 0.0f64;
    let mut n = n0;
    let mut s = 0.0f64;
    let len = scalars.len();
    for (i, t) in scalars.iter().enumerate() {
        let is_buy = t.is_buy;
        let g = t.bnb_amount;
        let de = if is_buy { lb * g } else { ls * g };
        eth += if is_buy { de } else { -de };
        let n2 = k / (eth + r);
        let ds = if is_buy { n - n2 } else { n2 - n };
        let post = k / (n2 * n2);
        let e1 = jsnum::log(ds / t.token_amount);
        let e2 = jsnum::log(post / t.price_bnb);
        s += e1 * e1 + e2 * e2 * 4.0;
        n = n2;
        if i < len - 1 && s >= cutoff {
            return s;
        }
    }
    s
}

fn fit_scalars(
    scalars: &[FitTickF64],
    seed: i64,
    seed_str: String,
    capture: bool,
) -> FitTrace {
    let mut rnd = Mulberry32::new_i32(seed as i32);
    let mut b = [6.14f64, 107036752.0f64, 0.99f64, 1.01f64];
    let best_l0 = loss(scalars, b[0], b[1], b[2], b[3], f64::INFINITY);
    let mut best_l = best_l0;
    let mut step = [1.0f64, 2e7f64, 0.02f64, 0.02f64];
    let mut accepts: u32 = 0;
    let mut snapshots: Vec<FitSnapshot> = Vec::new();
    for it in 0..1800usize {
        for j in 0..4usize {
            for di in 0..2usize {
                let d = if di == 0 { 1.0f64 } else { -1.0f64 };
                let sj = step[j];
                let r = rnd.next_f64();
                let delta = d * sj * (0.3 + r);
                let mut c = b;
                c[j] += delta;
                let l = loss(scalars, c[0], c[1], c[2], c[3], best_l);
                if l < best_l {
                    b = c;
                    best_l = l;
                    accepts += 1;
                }
            }
        }
        if it % 300 == 299 {
            step[0] *= 0.5;
            step[1] *= 0.5;
            step[2] *= 0.5;
            step[3] *= 0.5;
        }
        if capture && (it == 0 || it == 299 || it == 1799) {
            snapshots.push(FitSnapshot {
                iteration: it,
                b,
                best_l,
                step,
            });
        }
    }
    let p0 = b[0] / (1e9 + b[1]);
    FitTrace {
        p0,
        seed,
        seed_str,
        best_l0,
        accepts,
        snapshots,
    }
}

fn mix_bigint_error() -> JsTypeError {
    JsTypeError {
        message: "Cannot mix BigInt and other types, use explicit conversions".to_string(),
    }
}

/// Implicit arithmetic ToNumber for fit fields: direct BigInt throws mix.
fn implicit_fit_number(v: &JsValue) -> Result<f64, JsTypeError> {
    match v {
        JsValue::BigInt(_) => Err(mix_bigint_error()),
        _ => Ok(to_number_value(v)),
    }
}

fn loss_raw(
    buy: &[bool],
    g_raw: &[JsValue],
    tok_raw: &[JsValue],
    px_raw: &[JsValue],
    r: f64,
    h: f64,
    lb: f64,
    ls: f64,
    cutoff: f64,
) -> Result<f64, JsTypeError> {
    if !(r > 0.0 && h > -1e9 && lb > 0.5 && lb < 1.5 && ls > 0.5 && ls < 1.5) {
        return Ok(1e18);
    }
    let n0 = 1e9 + h;
    let k = n0 * r;
    let mut eth = 0.0f64;
    let mut n = n0;
    let mut s = 0.0f64;
    let len = buy.len();
    for i in 0..len {
        let is_buy = buy[i];
        let g = implicit_fit_number(&g_raw[i])?;
        let de = if is_buy { lb * g } else { ls * g };
        eth += if is_buy { de } else { -de };
        let n2 = k / (eth + r);
        let ds = if is_buy { n - n2 } else { n2 - n };
        let post = k / (n2 * n2);
        let tok = implicit_fit_number(&tok_raw[i])?;
        let e1 = jsnum::log(ds / tok);
        let px = implicit_fit_number(&px_raw[i])?;
        let e2 = jsnum::log(post / px);
        s += e1 * e1 + e2 * e2 * 4.0;
        n = n2;
        if i < len - 1 && s >= cutoff {
            return Ok(s);
        }
    }
    Ok(s)
}

fn fit_scalars_raw(
    buy: &[bool],
    g_raw: &[JsValue],
    tok_raw: &[JsValue],
    px_raw: &[JsValue],
    seed: i64,
    seed_str: String,
    capture: bool,
) -> Result<FitTrace, JsTypeError> {
    let mut rnd = Mulberry32::new_i32(seed as i32);
    let mut b = [6.14f64, 107036752.0f64, 0.99f64, 1.01f64];
    let best_l0 = loss_raw(
        buy, g_raw, tok_raw, px_raw, b[0], b[1], b[2], b[3], f64::INFINITY,
    )?;
    let mut best_l = best_l0;
    let mut step = [1.0f64, 2e7f64, 0.02f64, 0.02f64];
    let mut accepts: u32 = 0;
    let mut snapshots: Vec<FitSnapshot> = Vec::new();
    for it in 0..1800usize {
        for j in 0..4usize {
            for di in 0..2usize {
                let d = if di == 0 { 1.0f64 } else { -1.0f64 };
                let sj = step[j];
                let r = rnd.next_f64();
                let delta = d * sj * (0.3 + r);
                let mut c = b;
                c[j] += delta;
                let l = loss_raw(buy, g_raw, tok_raw, px_raw, c[0], c[1], c[2], c[3], best_l)?;
                if l < best_l {
                    b = c;
                    best_l = l;
                    accepts += 1;
                }
            }
        }
        if it % 300 == 299 {
            step[0] *= 0.5;
            step[1] *= 0.5;
            step[2] *= 0.5;
            step[3] *= 0.5;
        }
        if capture && (it == 0 || it == 299 || it == 1799) {
            snapshots.push(FitSnapshot {
                iteration: it,
                b,
                best_l,
                step,
            });
        }
    }
    let p0 = b[0] / (1e9 + b[1]);
    Ok(FitTrace {
        p0,
        seed,
        seed_str,
        best_l0,
        accepts,
        snapshots,
    })
}

fn fit_slice(ticks: &[JsValue], capture: bool) -> Result<Option<FitTrace>, JsTypeError> {
    if ticks.len() < 2 {
        return Ok(None);
    }
    let n = ticks.len();
    let mut buy = Vec::with_capacity(n);
    let mut g_raw = Vec::with_capacity(n);
    let mut tok_raw = Vec::with_capacity(n);
    let mut px_raw = Vec::with_capacity(n);
    for t in ticks {
        let trade_type = get_property(t, "trade_type")?;
        buy.push(matches!(trade_type, JsValue::Str(ref s) if s == "buy"));
        g_raw.push(get_property(t, "bnb_amount")?);
        tok_raw.push(get_property(t, "token_amount")?);
        px_raw.push(get_property(t, "price_bnb")?);
    }
    let seed_str = format!(
        "{}|{}",
        to_string_value(&px_raw[0]),
        to_string_value(&tok_raw[0])
    );
    let mut seed: i64 = 0;
    for ch in seed_str.chars() {
        let mut buf = [0u16; 2];
        let unit = ch.encode_utf16(&mut buf)[0] as i64;
        seed = (seed * 31 + unit) % 1000003;
    }
    let has_bigint = g_raw
        .iter()
        .chain(tok_raw.iter())
        .chain(px_raw.iter())
        .any(|v| matches!(v, JsValue::BigInt(_)));
    if has_bigint {
        return Ok(Some(fit_scalars_raw(
            &buy, &g_raw, &tok_raw, &px_raw, seed, seed_str, capture,
        )?));
    }
    let mut scalars = Vec::with_capacity(n);
    for i in 0..n {
        scalars.push(FitTickF64 {
            is_buy: buy[i],
            bnb_amount: to_number_value(&g_raw[i]),
            token_amount: to_number_value(&tok_raw[i]),
            price_bnb: to_number_value(&px_raw[i]),
        });
    }
    Ok(Some(fit_scalars(&scalars, seed, seed_str, capture)))
}

/// Full JS-value entry point: accepts any JS value; non-array (or length < 2)
/// returns `Ok(None)`, null/undefined elements raise the exact Node TypeError.
pub fn fit_flap_p0_bnb_value(ticks: &JsValue) -> Result<Option<f64>, JsTypeError> {
    match ticks {
        JsValue::Array(a) => Ok(fit_flap_p0_bnb_values(a)?),
        _ => Ok(None),
    }
}

/// Slice entry point (spec §7.2); also returns trace metadata for tests.
pub fn fit_flap_p0_bnb_values(ticks: &[JsValue]) -> Result<Option<f64>, JsTypeError> {
    Ok(fit_slice(ticks, false)?.map(|t| t.p0))
}

pub fn fit_flap_p0_bnb_trace(
    ticks: &JsValue,
    _snapshot_iters: &[usize],
) -> Result<Option<FitTrace>, JsTypeError> {
    match ticks {
        JsValue::Array(a) => fit_slice(a, true),
        _ => Ok(None),
    }
}

pub fn fit_flap_p0_bnb_typed(ticks: &[FitTickF64]) -> Option<f64> {
    if ticks.len() < 2 {
        return None;
    }
    // Seed uses JS String(f64) shortest round-trip for numeric fields.
    let seed_str = format!(
        "{}|{}",
        number_to_string(ticks[0].price_bnb),
        number_to_string(ticks[0].token_amount)
    );
    let mut seed: i64 = 0;
    for ch in seed_str.chars() {
        let mut buf = [0u16; 2];
        let unit = ch.encode_utf16(&mut buf)[0] as i64;
        seed = (seed * 31 + unit) % 1000003;
    }
    Some(fit_scalars(ticks, seed, seed_str, false).p0)
}

// ───────────────────────── cache pure helpers ─────────────────────────

/// Fingerprint input text used by FA `_fitFlapP0`:
/// `"flap-fit-v1|" + len + "|" + each "type,bnb,token,price|"`.
pub fn flap_p0_fingerprint_text(ticks: &JsValue) -> String {
    let arr = match ticks {
        JsValue::Array(a) => a,
        _ => return String::new(),
    };
    let mut out = format!("flap-fit-v1|{}|", arr.len());
    for t in arr {
        let keys = ["trade_type", "bnb_amount", "token_amount", "price_bnb"];
        for (idx, key) in keys.iter().enumerate() {
            let val = get_property(t, key).unwrap_or(JsValue::Undefined);
            out.push_str(&to_string_value(&val));
            if idx + 1 < keys.len() {
                out.push(',');
            }
        }
        out.push('|');
    }
    out
}

pub fn format_flap_p0_cache_line(hash: &str, p0: f64) -> String {
    format!("{} {}\n", hash, number_to_string(p0))
}

/// Parse `_loadFlapP0Cache` file text (`\n` split, `len<43 || line[40]!=' '`
/// skip, Number(slice(41)), finite & >0, duplicate hash overwrites keeping
/// first insertion position).
pub fn parse_flap_p0_cache_text(txt: &str) -> Vec<(String, f64)> {
    let mut entries: Vec<(String, f64)> = Vec::new();
    for line in txt.split('\n') {
        let units: Vec<u16> = line.encode_utf16().collect();
        if units.len() < 43 || units[40] != b' ' as u16 {
            continue;
        }
        let hash = String::from_utf16_lossy(&units[..40]);
        let value_text = String::from_utf16_lossy(&units[41..]);
        let v = string_to_number(&value_text);
        if v.is_finite() && v > 0.0 {
            if let Some(pos) = entries.iter().position(|(h, _)| *h == hash) {
                entries[pos].1 = v;
            } else {
                entries.push((hash, v));
            }
        }
    }
    entries
}

