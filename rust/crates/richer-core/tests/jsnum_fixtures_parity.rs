//! `js-numeric.json` (4926 cases) JS↔Rust fixture parity + extra gates.

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_core::jsnum::{self, bits_be, decode_value, encode_number, encode_value, JsValue};
use serde_json::{json, Number, Value};

fn fixture_path(file: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/core")
        .join(file)
}

fn load_fixtures(file: &str) -> Vec<Value> {
    let text = fs::read_to_string(fixture_path(file)).expect("read fixture");
    let v: Value = serde_json::from_str(&text).expect("parse fixture");
    v["fixtures"].as_array().cloned().unwrap_or_default()
}

fn err(name: &str, message: impl Into<String>) -> (String, String) {
    (name.to_string(), message.into())
}

fn input_val(case: &Value, key: &str) -> Option<JsValue> {
    case["input"].get(key).map(decode_value)
}

fn input_f64(case: &Value, key: &str) -> f64 {
    // Prefer exact recorded input bits where the fixture provides them for `x`.
    if key == "x" {
        if let Some(b) = case.get("x_bits_be").and_then(|v| v.as_str()) {
            if let Ok(bits) = u64::from_str_radix(b, 16) {
                return f64::from_bits(bits);
            }
        }
    }
    let v = input_val(case, key).unwrap_or(JsValue::Undefined);
    jsnum::to_number_value(&v)
}

type OpResult = Result<(Value, Option<f64>), (String, String)>;

fn ok_num(x: f64) -> OpResult {
    Ok((encode_number(x), Some(x)))
}

fn ok_val(v: JsValue) -> OpResult {
    let f = match &v {
        JsValue::Number(x) => Some(*x),
        _ => None,
    };
    Ok((encode_value(&v), f))
}

fn run_case(case: &Value) -> OpResult {
    let op = case["op"].as_str().unwrap_or("");
    let input = &case["input"];
    match op {
        "number_to_string" => {
            let x = input_f64(case, "x");
            Ok((Value::String(jsnum::number_to_string(x)), None))
        }
        "to_string_value" => {
            let v = input_val(case, "v").unwrap_or(JsValue::Undefined);
            Ok((Value::String(jsnum::to_string_value(&v)), None))
        }
        "to_number_value" => {
            let v = input_val(case, "v").unwrap_or(JsValue::Undefined);
            ok_num(jsnum::to_number_value(&v))
        }
        "string_to_number" => {
            let s = input.get("s").and_then(|v| v.as_str()).unwrap_or("");
            ok_num(jsnum::string_to_number(s))
        }
        "parse_float" => {
            let v = input_val(case, "s").unwrap_or(JsValue::Undefined);
            ok_num(jsnum::parse_float_value(&v))
        }
        "parse_int" => {
            let v = input_val(case, "s").unwrap_or(JsValue::Undefined);
            let radix = input.get("radix").map(decode_value);
            ok_num(jsnum::parse_int_value(&v, radix))
        }
        "to_fixed" => {
            let x = input_f64(case, "x");
            let digits = input.get("digits").map(decode_value);
            let dref = digits.as_ref();
            match jsnum::to_fixed(x, dref) {
                Ok(s) => Ok((Value::String(s), None)),
                Err(e) => Err(err("RangeError", e.message)),
            }
        }
        "to_fixed_to_f64" => {
            let x = input_f64(case, "x");
            let digits = input.get("digits").map(decode_value);
            let dref = digits.as_ref();
            match jsnum::to_fixed_to_f64(x, dref) {
                Ok(v) => ok_num(v),
                Err(e) => Err(err("RangeError", e.message)),
            }
        }
        "to_precision" => {
            let x = input_f64(case, "x");
            let precision = input.get("precision").map(decode_value);
            let pref = precision.as_ref();
            match jsnum::to_precision(x, pref) {
                Ok(s) => Ok((Value::String(s), None)),
                Err(e) => Err(err("RangeError", e.message)),
            }
        }
        "to_exponential" => {
            let x = input_f64(case, "x");
            let fd = input.get("fractionDigits").map(decode_value);
            let fref = fd.as_ref();
            match jsnum::to_exponential(x, fref) {
                Ok(s) => Ok((Value::String(s), None)),
                Err(e) => Err(err("RangeError", e.message)),
            }
        }
        "round" => ok_num(jsnum::round(input_f64(case, "x"))),
        "floor" => ok_num(jsnum::floor(input_f64(case, "x"))),
        "ceil" => ok_num(jsnum::ceil(input_f64(case, "x"))),
        "trunc" => ok_num(jsnum::trunc(input_f64(case, "x"))),
        "abs" => ok_num(jsnum::abs(input_f64(case, "x"))),
        "max" => {
            let args = match decode_value(&input["args"]) {
                JsValue::Array(a) => a,
                _ => Vec::new(),
            };
            ok_num(jsnum::max(&args))
        }
        "min" => {
            let args = match decode_value(&input["args"]) {
                JsValue::Array(a) => a,
                _ => Vec::new(),
            };
            ok_num(jsnum::min(&args))
        }
        "log" => ok_num(jsnum::log(input_f64(case, "x"))),
        "log2" => ok_num(jsnum::log2(input_f64(case, "x"))),
        "log10" => ok_num(jsnum::log10(input_f64(case, "x"))),
        "exp" => ok_num(jsnum::exp(input_f64(case, "x"))),
        "pow" => ok_num(jsnum::pow(input_f64(case, "x"), input_f64(case, "y"))),
        "sqrt" => ok_num(jsnum::sqrt(input_f64(case, "x"))),
        "to_int32" => ok_num(jsnum::to_int32(input_f64(case, "x")) as f64),
        "to_uint32" => ok_num(jsnum::to_uint32(input_f64(case, "x")) as f64),
        "imul" => ok_num(jsnum::imul(input_f64(case, "a"), input_f64(case, "b")) as f64),
        "shr_u" => ok_num(jsnum::shr_u(input_f64(case, "a"), input_f64(case, "shift")) as f64),
        "number_is_finite" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::number_is_finite_value(&v)), None))
        }
        "global_is_finite" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::global_is_finite_value(&v)), None))
        }
        "number_is_nan" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::number_is_nan_value(&v)), None))
        }
        "global_is_nan" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::global_is_nan_value(&v)), None))
        }
        "number_is_integer" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::number_is_integer_value(&v)), None))
        }
        "truthy" => {
            let v = input_val(case, "v").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::truthy(&v)), None))
        }
        "lt" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::lt(&a, &b)), None))
        }
        "le" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::le(&a, &b)), None))
        }
        "gt" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::gt(&a, &b)), None))
        }
        "ge" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::ge(&a, &b)), None))
        }
        "strict_equal" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::strict_equal(&a, &b)), None))
        }
        "loose_equal" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::loose_equal(&a, &b)), None))
        }
        "object_is" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::object_is(&a, &b)), None))
        }
        "same_value_zero" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::same_value_zero(&a, &b)), None))
        }
        "array_includes" => {
            let arr = match decode_value(&input["arr"]) {
                JsValue::Array(a) => a,
                _ => Vec::new(),
            };
            let v = input_val(case, "v").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::array_includes(&arr, &v)), None))
        }
        "array_index_of" => {
            let arr = match decode_value(&input["arr"]) {
                JsValue::Array(a) => a,
                _ => Vec::new(),
            };
            let v = input_val(case, "v").unwrap_or(JsValue::Undefined);
            let idx = jsnum::array_index_of(&arr, &v);
            Ok((
                Value::Number(Number::from(idx)),
                Some(idx as f64),
            ))
        }
        "logical_or" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            ok_val(jsnum::logical_or(&a, &b))
        }
        "logical_and" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            ok_val(jsnum::logical_and(&a, &b))
        }
        "nullish_coalesce" => {
            let a = input_val(case, "a").unwrap_or(JsValue::Undefined);
            let b = input_val(case, "b").unwrap_or(JsValue::Undefined);
            ok_val(jsnum::nullish_coalesce(&a, &b))
        }
        "json_stringify_number" => {
            let x = input_f64(case, "x");
            Ok((Value::String(jsnum::json_stringify_number(x)), None))
        }
        "json_parse_number" => {
            let s = input.get("s").and_then(|v| v.as_str()).unwrap_or("");
            match jsnum::json_parse_value(s) {
                Ok(v) => ok_val(v),
                Err(e) => Err(err("SyntaxError", e.message)),
            }
        }
        "number_constants" => {
            let c = &jsnum::NUMBER_CONSTANTS;
            let nested = |x: f64| json!({"value": encode_number(x), "bits_be": bits_be(x)});
            let out = json!({
                "MAX_SAFE_INTEGER": encode_number(c.max_safe_integer),
                "MIN_SAFE_INTEGER": encode_number(c.min_safe_integer),
                "EPSILON": nested(c.epsilon),
                "MAX_VALUE": nested(c.max_value),
                "MIN_VALUE": nested(c.min_value),
                "POSITIVE_INFINITY": encode_number(c.positive_infinity),
                "NEGATIVE_INFINITY": encode_number(c.negative_infinity),
                "NaN": encode_number(c.nan),
                "PI": nested(c.pi),
                "E": nested(c.e),
            });
            Ok((out, None))
        }
        other => Err(err("TestError", format!("unsupported op {other}"))),
    }
}

#[test]
fn js_numeric_fixture_parity() {
    let cases = load_fixtures("js-numeric.json");
    assert!(cases.len() >= 4926, "fixture case count {}", cases.len());
    let mut passed = 0usize;
    let mut diffs: Vec<String> = Vec::new();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        let expected = &case["expected"];
        let expected_throw = expected.get("$jsThrow");
        let actual = match run_case(case) {
            Ok((v, f)) => {
                if let Some(exp_bits) = case.get("expected_bits_be").and_then(|b| b.as_str()) {
                    let got = f
                        .map(bits_be)
                        .unwrap_or_else(|| "<no-number>".to_string());
                    if got != exp_bits {
                        diffs.push(format!(
                            "case={} bits expected={} actual={} value={}",
                            id, exp_bits, got, v
                        ));
                        continue;
                    }
                }
                v
            }
            Err((name, message)) => json!({"$jsThrow": {"name": name, "message": message}}),
        };
        let _ = expected_throw;
        let cmp = compare_json(expected, &actual, &CompareOptions::default());
        if cmp.is_empty() {
            passed += 1;
        } else {
            let d = &cmp[0];
            diffs.push(format!(
                "case={} op={} expected={} actual={} path={} reason={}",
                id,
                case["op"],
                expected,
                actual,
                d.path,
                d.reason
            ));
        }
    }
    println!(
        "[jsnum_fixtures_parity] total={} passed={} failed={}",
        cases.len(),
        passed,
        diffs.len()
    );
    for d in diffs.iter().take(60) {
        println!("  {d}");
    }
    assert!(diffs.is_empty(), "jsnum parity diffs: {}", diffs.len());
}

fn num_bits(bits: u64) -> f64 {
    f64::from_bits(bits)
}

#[test]
fn jsnum_tie_whitespace_bigradix_gates() {
    // QA tie counterexamples (§3.1.1).
    assert_eq!(
        jsnum::number_to_string(num_bits(0x4311a9745977b851)),
        "1242847946599956.2"
    );
    assert_eq!(
        jsnum::number_to_string(num_bits(0x42b9639a44af5290)),
        "27915580649298.562"
    );
    assert_eq!(
        jsnum::number_to_string(num_bits(0x42d6eaac64f9c128)),
        "100788681828100.62"
    );

    // Explicit JS whitespace set: U+0085 rejected; U+FEFF/U+00A0 accepted.
    assert!(jsnum::string_to_number("\u{0085}1").is_nan());
    assert!(jsnum::string_to_number("\u{0085}").is_nan());
    assert!(jsnum::parse_float("\u{0085}1").is_nan());
    assert!(jsnum::parse_int_value(&JsValue::Str("\u{0085}1".into()), None).is_nan());
    assert_eq!(jsnum::string_to_number("\u{FEFF}2"), 2.0);
    assert_eq!(jsnum::string_to_number("\u{00A0}1\u{00A0}"), 1.0);
    assert_eq!(jsnum::string_to_number("\u{200B}1").is_nan(), true);
    assert_eq!(jsnum::string_to_number("\u{180E}1").is_nan(), true);
    assert_eq!(jsnum::string_to_number("\u{000B}1\u{000C}"), 1.0);

    // Big radix exact rounding counterexample.
    let v = jsnum::string_to_number("0x3e1766e34ad651b9d890ca7");
    assert_eq!(bits_be(v), "458f0bb371a56b29");

    // parseInt("-0") preserves -0.
    let z = jsnum::parse_int("-0", None);
    assert_eq!(z.to_bits(), (-0.0f64).to_bits());
    let z2 = jsnum::parse_int_value(&JsValue::Str("-0".into()), Some(JsValue::Number(16.0)));
    assert_eq!(z2.to_bits(), (-0.0f64).to_bits());
}

// ───────────── deterministic large-scale differential dump (ignored) ─────────────
//
// Run with:
//   JSNUM_FUZZ_DUMP=/tmp/rust_jsnum_fuzz.txt cargo test -p richer-core \
//     --test jsnum_fixtures_parity dump_fuzz_samples -- --ignored --nocapture
//
// The emitted lines are validated against Node/V8 by an external oracle script
// (zero network / zero DB in the Rust test itself).

struct Rng64(u64);
impl Rng64 {
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545F4914F6CDD1D)
    }
    fn unit(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + self.unit() * (hi - lo)
    }
    fn bits_finite_pos(&mut self) -> u64 {
        let exp = 1 + (self.next_u64() % 2046) as u64;
        let frac = self.next_u64() & ((1u64 << 52) - 1);
        (exp << 52) | frac
    }
}

fn hex_string(s: &str) -> String {
    let mut out = String::with_capacity(s.len() * 2);
    for b in s.as_bytes() {
        out.push_str(&format!("{:02x}", b));
    }
    out
}

fn push_unique(v: &mut Vec<u64>, seen: &mut std::collections::HashSet<u64>, bits: u64) {
    if seen.insert(bits) {
        v.push(bits);
    }
}

#[test]
#[ignore]
fn dump_fuzz_samples() {
    let path = match std::env::var("JSNUM_FUZZ_DUMP") {
        Ok(p) => p,
        Err(_) => return,
    };
    let mut rng = Rng64(0x9E3779B97F4A7C15);
    let mut out = String::new();

    // ── Number → String (≥100k) ──
    let mut str_bits: Vec<u64> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for b in [
        0u64,
        0x8000000000000000,
        1,
        0x8000000000000001,
        0x000fffffffffffff,
        0x0010000000000000,
        0x7fefffffffffffff,
        0x7ff0000000000000,
        0xfff0000000000000,
        0x7ff8000000000000,
        0x4311a9745977b851,
        0x42b9639a44af5290,
        0x42d6eaac64f9c128,
        0x3ff0000000000001,
        0x3e37d2435bacbcee,
        0x43abc16d674ec801,
    ] {
        push_unique(&mut str_bits, &mut seen, b);
    }
    // random finite bit patterns
    for _ in 0..40000 {
        let exp = 1 + (rng.next_u64() % 2046);
        let frac = rng.next_u64() & ((1u64 << 52) - 1);
        let sign = (rng.next_u64() & 1) << 63;
        push_unique(&mut str_bits, &mut seen, sign | (exp << 52) | frac);
    }
    // token_amount ~1e14 range
    for _ in 0..25000 {
        let base = 1.0e13 + rng.unit() * 9.9e14;
        let bits = base.to_bits();
        let off = (rng.next_u64() % 7) as i64 - 3;
        let b = (bits as i64).wrapping_add(off) as u64;
        push_unique(&mut str_bits, &mut seen, b);
    }
    // subnormals
    for _ in 0..10000 {
        let frac = 1 + (rng.next_u64() % ((1u64 << 52) - 1));
        let sign = (rng.next_u64() & 1) << 63;
        push_unique(&mut str_bits, &mut seen, sign | frac);
    }
    // 10^k and 2^k neighbourhoods (± ulps)
    for k in -308i32..=308 {
        let v: f64 = format!("1e{}", k).parse().unwrap();
        let b = v.to_bits();
        for off in -4i64..=4 {
            push_unique(&mut str_bits, &mut seen, (b as i64).wrapping_add(off) as u64);
        }
    }
    for e in -1074i32..=1023 {
        let b = if e >= -1022 {
            ((e + 1023) as u64) << 52
        } else {
            1u64 << (e + 1074)
        };
        for off in -2i64..=2 {
            if b != 0 {
                push_unique(&mut str_bits, &mut seen, (b as i64).wrapping_add(off) as u64);
            }
        }
    }
    // random exponent/mantissa in decimal threshold bands
    for _ in 0..10000 {
        let e = (rng.next_u64() % 1024) as u64; // exponent -1022..1
        let frac = rng.next_u64() & ((1u64 << 52) - 1);
        let bits = ((e + 1) << 52) | frac;
        push_unique(&mut str_bits, &mut seen, bits);
    }
    // tie-prone half-integers around 2^51..2^53
    for _ in 0..10000 {
        let frac = rng.next_u64() & ((1u64 << 52) - 1);
        let bits = (1075u64 << 52) | frac; // 2^52..2^53
        push_unique(&mut str_bits, &mut seen, bits);
    }
    for bits in &str_bits {
        let x = f64::from_bits(*bits);
        let s = jsnum::number_to_string(x);
        out.push_str(&format!("str {:016x} {}\n", bits, hex_string(&s)));
    }

    // ── positive-domain samples for log / log2 / log10 (≥100k) ──
    let mut pos: Vec<u64> = Vec::new();
    let mut seenp = std::collections::HashSet::new();
    for b in [
        0u64,
        0x8000000000000000,
        1,
        0x000fffffffffffff,
        0x0010000000000000,
        0x3fe0000000000000,
        0x3ff0000000000000,
        0x3ff0000000000001,
        0x4000000000000000,
        0x4024000000000000,
        0x7fefffffffffffff,
        0x7ff0000000000000,
        0x7ff8000000000000,
        0xbff0000000000000,
        0xfff0000000000000,
        0x3e112e0be826d695, // 1e-9
        0x3e37d2435bacbcee,
        0x3e45798ee2308c3a,
    ] {
        push_unique(&mut pos, &mut seenp, b);
    }
    for _ in 0..30000 {
        push_unique(&mut pos, &mut seenp, rng.bits_finite_pos());
    }
    for _ in 0..10000 {
        let frac = 1 + (rng.next_u64() % ((1u64 << 52) - 1));
        push_unique(&mut pos, &mut seenp, frac);
    }
    for _ in 0..20000 {
        let x = rng.range(0.5, 2.0);
        push_unique(&mut pos, &mut seenp, x.to_bits());
    }
    for _ in 0..10000 {
        let x = rng.range(0.9, 1.1);
        push_unique(&mut pos, &mut seenp, x.to_bits());
    }
    for _ in 0..5000 {
        let off = (rng.next_u64() % (1 << 20)) as i64 - (1 << 19);
        let b = (0x3ff0000000000000u64 as i64).wrapping_add(off) as u64;
        push_unique(&mut pos, &mut seenp, b);
    }
    for _ in 0..10000 {
        let x = rng.range(1e-9, 1e-8);
        push_unique(&mut pos, &mut seenp, x.to_bits());
    }
    for _ in 0..10000 {
        let e = -1074i32 + (rng.next_u64() % 2097) as i32;
        let b = if e >= -1022 {
            (((e + 1023) as u64) << 52) | (rng.next_u64() & ((1u64 << 52) - 1))
        } else {
            1 + (rng.next_u64() % ((1u64 << 52) - 1))
        };
        push_unique(&mut pos, &mut seenp, b);
    }
    for _ in 0..5000 {
        // negative infinity/NaN/finite specials
        let b = (rng.next_u64() & 0x7fffffffffffffff) | 0x8000000000000000;
        push_unique(&mut pos, &mut seenp, b);
    }
    for &bits in &pos {
        let x = f64::from_bits(bits);
        out.push_str(&format!(
            "num log {:016x} {:016x}\n",
            bits,
            jsnum::log(x).to_bits()
        ));
        out.push_str(&format!(
            "num log2 {:016x} {:016x}\n",
            bits,
            jsnum::log2(x).to_bits()
        ));
        out.push_str(&format!(
            "num log10 {:016x} {:016x}\n",
            bits,
            jsnum::log10(x).to_bits()
        ));
    }

    // ── exp (≥100k) ──
    let mut exp_x: Vec<u64> = Vec::new();
    let mut seenx = std::collections::HashSet::new();
    for x in [
        0.0f64,
        -0.0,
        1.0,
        -1.0,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NAN,
        709.782712893384,
        709.7827128933841,
        710.0,
        -745.1332191019411,
        -745.2,
        -746.0,
        0.5f64.ln(),
        -0.5f64.ln(),
        1.5f64.ln(),
        2.0f64.ln(),
        1e-300,
        -1e-300,
    ] {
        push_unique(&mut exp_x, &mut seenx, x.to_bits());
    }
    for _ in 0..30000 {
        push_unique(&mut exp_x, &mut seenx, rng.range(-745.0, 709.0).to_bits());
    }
    for _ in 0..20000 {
        push_unique(&mut exp_x, &mut seenx, rng.range(-1.0, 1.0).to_bits());
    }
    for _ in 0..10000 {
        let s = if rng.next_u64() & 1 == 0 { 1.0 } else { -1.0 };
        push_unique(
            &mut exp_x,
            &mut seenx,
            (s * rng.unit() * 1e-15).to_bits(),
        );
    }
    for _ in 0..20000 {
        push_unique(&mut exp_x, &mut seenx, rng.range(0.5, 21.0).to_bits());
    }
    for _ in 0..30000 {
        let sign = (rng.next_u64() & 1) << 63;
        let exp = rng.next_u64() % 2046;
        let frac = rng.next_u64() & ((1u64 << 52) - 1);
        push_unique(&mut exp_x, &mut seenx, sign | (exp << 52) | frac);
    }
    for _ in 0..10000 {
        let k = (rng.next_u64() % 1400) as i32 - 1000;
        let base = (k as f64) * std::f64::consts::LN_2;
        let off = (rng.unit() - 0.5) * 1e-10;
        let x = base + off;
        push_unique(&mut exp_x, &mut seenx, x.to_bits());
    }
    for bits in &exp_x {
        let x = f64::from_bits(*bits);
        out.push_str(&format!(
            "num exp {:016x} {:016x}\n",
            bits,
            jsnum::exp(x).to_bits()
        ));
    }

    // ── pow (≥100k pairs) ──
    let mut pow_pairs: Vec<(u64, u64)> = Vec::new();
    let special_x = [0.0f64, -0.0, 1.0, -1.0, 2.0, -2.0, 0.5, -0.5, f64::INFINITY, f64::NEG_INFINITY, f64::NAN, 10.0, -10.0, 4.0, -4.0, 1e-9, 1e9];
    let special_y = [0.0f64, -0.0, 1.0, -1.0, 2.0, -2.0, 0.5, -0.5, 3.0, -3.0, 0.0, f64::INFINITY, f64::NEG_INFINITY, f64::NAN, 31.0, 32.0, -1074.0, 1074.0, 0.25, 1e-9];
    for &x in &special_x {
        for &y in &special_y {
            pow_pairs.push((x.to_bits(), y.to_bits()));
        }
    }
    // random positive x with y uniform [-100,100]
    for _ in 0..30000 {
        let xb = rng.bits_finite_pos();
        let y = rng.range(-100.0, 100.0);
        pow_pairs.push((xb, y.to_bits()));
    }
    for _ in 0..20000 {
        let x = rng.range(1e-6, 1.0);
        let y = rng.range(-50.0, 50.0);
        pow_pairs.push((x.to_bits(), y.to_bits()));
    }
    for _ in 0..15000 {
        let x = 1.0 + (rng.unit() - 0.5) * 2e-6;
        let y = if rng.next_u64() & 1 == 0 {
            rng.range(-1000.0, 1000.0)
        } else {
            (rng.unit() - 0.5) * 1e12
        };
        pow_pairs.push((x.to_bits(), y.to_bits()));
    }
    for _ in 0..10000 {
        let e = (rng.next_u64() % 600) as i32 - 300;
        let x = 2f64.powi(e);
        let y = rng.range(-20.0, 20.0);
        pow_pairs.push((x.to_bits(), y.to_bits()));
    }
    for _ in 0..15000 {
        let x = if rng.next_u64() & 1 == 0 {
            rng.range(1e-9, 1e-8)
        } else {
            rng.range(10.0, 1e10)
        };
        let y = rng.range(-30.0, 30.0);
        pow_pairs.push((x.to_bits(), y.to_bits()));
    }
    for _ in 0..10000 {
        let x = -rng.range(0.1, 100.0);
        let y = if rng.next_u64() & 1 == 0 {
            (rng.next_u64() % 2001) as f64 - 1000.0
        } else {
            rng.range(-10.0, 10.0)
        };
        pow_pairs.push((x.to_bits(), y.to_bits()));
    }
    for _ in 0..20000 {
        let sign = (rng.next_u64() & 1) << 63;
        let xb = sign | rng.bits_finite_pos() & 0x7fffffffffffffff;
        let ysign = (rng.next_u64() & 1) << 63;
        let yb = ysign | rng.bits_finite_pos() & 0x7fffffffffffffff;
        pow_pairs.push((xb, yb));
    }
    for _ in 0..5000 {
        let x = 1.0 + (rng.unit() - 0.5) * 2e-9;
        let y = if rng.next_u64() & 1 == 0 {
            rng.range(-1e12, 1e12)
        } else {
            rng.range(-1e22, 1e22)
        };
        pow_pairs.push((x.to_bits(), y.to_bits()));
    }
    for (xb, yb) in &pow_pairs {
        let x = f64::from_bits(*xb);
        let y = f64::from_bits(*yb);
        out.push_str(&format!(
            "pow {:016x} {:016x} {:016x}\n",
            xb,
            yb,
            jsnum::pow(x, y).to_bits()
        ));
    }

    fs::write(&path, out).expect("write fuzz dump");
    println!(
        "dumped str={} pos={} (log/log2/log10 each) exp={} pow={} -> {}",
        str_bits.len(),
        pos.len(),
        exp_x.len(),
        pow_pairs.len(),
        path
    );
}
