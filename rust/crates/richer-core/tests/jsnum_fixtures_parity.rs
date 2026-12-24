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

fn input_math_f64(case: &Value, key: &str) -> Result<f64, (String, String)> {
    let v = input_val(case, key).unwrap_or(JsValue::Undefined);
    match jsnum::to_number_implicit(&v) {
        Ok(_) => Ok(input_f64(case, key)),
        Err(e) => Err(err("TypeError", e.message)),
    }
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
            match jsnum::parse_int_value(&v, radix) {
                Ok(x) => ok_num(x),
                Err(e) => Err(err("TypeError", e.message)),
            }
        }
        "to_fixed" => {
            let x = input_f64(case, "x");
            let digits = input.get("digits").map(decode_value);
            let dref = digits.as_ref();
            match jsnum::to_fixed(x, dref) {
                Ok(s) => Ok((Value::String(s), None)),
                Err(e) => Err(err(e.name(), e.message().to_string())),
            }
        }
        "to_fixed_to_f64" => {
            let x = input_f64(case, "x");
            let digits = input.get("digits").map(decode_value);
            let dref = digits.as_ref();
            match jsnum::to_fixed_to_f64(x, dref) {
                Ok(v) => ok_num(v),
                Err(e) => Err(err(e.name(), e.message().to_string())),
            }
        }
        "to_precision" => {
            let x = input_f64(case, "x");
            let precision = input.get("precision").map(decode_value);
            let pref = precision.as_ref();
            match jsnum::to_precision(x, pref) {
                Ok(s) => Ok((Value::String(s), None)),
                Err(e) => Err(err(e.name(), e.message().to_string())),
            }
        }
        "to_exponential" => {
            let x = input_f64(case, "x");
            let fd = input.get("fractionDigits").map(decode_value);
            let fref = fd.as_ref();
            match jsnum::to_exponential(x, fref) {
                Ok(s) => Ok((Value::String(s), None)),
                Err(e) => Err(err(e.name(), e.message().to_string())),
            }
        }
        "round" => ok_num(jsnum::round(input_math_f64(case, "x")?)),
        "floor" => ok_num(jsnum::floor(input_math_f64(case, "x")?)),
        "ceil" => ok_num(jsnum::ceil(input_math_f64(case, "x")?)),
        "trunc" => ok_num(jsnum::trunc(input_math_f64(case, "x")?)),
        "abs" => ok_num(jsnum::abs(input_math_f64(case, "x")?)),
        "max" => {
            let args = match decode_value(&input["args"]) {
                JsValue::Array(a) => a,
                _ => Vec::new(),
            };
            match jsnum::max(&args) {
                Ok(x) => ok_num(x),
                Err(e) => Err(err("TypeError", e.message)),
            }
        }
        "min" => {
            let args = match decode_value(&input["args"]) {
                JsValue::Array(a) => a,
                _ => Vec::new(),
            };
            match jsnum::min(&args) {
                Ok(x) => ok_num(x),
                Err(e) => Err(err("TypeError", e.message)),
            }
        }
        "log" => ok_num(jsnum::log(input_math_f64(case, "x")?)),
        "log2" => ok_num(jsnum::log2(input_math_f64(case, "x")?)),
        "log10" => ok_num(jsnum::log10(input_math_f64(case, "x")?)),
        "exp" => ok_num(jsnum::exp(input_math_f64(case, "x")?)),
        "pow" => ok_num(jsnum::pow(
            input_math_f64(case, "x")?,
            input_math_f64(case, "y")?,
        )),
        "sqrt" => ok_num(jsnum::sqrt(input_math_f64(case, "x")?)),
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
            match jsnum::global_is_finite_value(&v) {
                Ok(b) => Ok((Value::Bool(b), None)),
                Err(e) => Err(err("TypeError", e.message)),
            }
        }
        "number_is_nan" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            Ok((Value::Bool(jsnum::number_is_nan_value(&v)), None))
        }
        "global_is_nan" => {
            let v = input_val(case, "x").unwrap_or(JsValue::Undefined);
            match jsnum::global_is_nan_value(&v) {
                Ok(b) => Ok((Value::Bool(b), None)),
                Err(e) => Err(err("TypeError", e.message)),
            }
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
    assert!(jsnum::parse_int_value(&JsValue::Str("\u{0085}1".into()), None).unwrap().is_nan());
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
    let z2 = jsnum::parse_int_value(&JsValue::Str("-0".into()), Some(JsValue::Number(16.0))).unwrap();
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

    // ── BigInt comparisons / parseInt V8-semantics differential samples ──
    let mut bigint_samples: Vec<String> = Vec::new();
    for fixed in [
        "0", "1", "-1", "9007199254740991", "9007199254740992", "9007199254740993",
        "9007199254740994", "-9007199254740993", "14100000000000000000",
        "18446744073709551615", "18446744073709551616",
    ] {
        bigint_samples.push(fixed.to_string());
    }
    for k in 0..80 {
        let v = (1u64 << (k % 63)) - 1;
        bigint_samples.push(v.to_string());
    }
    for _ in 0..1500 {
        let len = 1 + (rng.next_u64() % 40) as usize;
        let mut s = String::new();
        for j in 0..len {
            let d = if j == 0 {
                1 + (rng.next_u64() % 9)
            } else {
                rng.next_u64() % 10
            };
            s.push((b'0' + d as u8) as char);
        }
        if rng.next_u64() & 1 == 1 {
            s.insert(0, '-');
        }
        bigint_samples.push(s);
    }

    let mut num_cmp_cases: Vec<u64> = Vec::new();
    for b in [
        0u64, 0x8000000000000000, 0x3ff0000000000000, 0xbff0000000000000,
        0x7ff0000000000000, 0xfff0000000000000, 0x7ff8000000000000,
        0x3f1a36e2eb1c432d, // 0.0001
        0x0000000000000001, 0x000fffffffffffff, 0x0010000000000000,
        0x3f50000000000000, // 2^-11
        0x3f40000000000000, // 2^-12
        0x3fe0000000000000, // 0.5
        0x4340000000000000, 0x4340000000000001,
    ] {
        num_cmp_cases.push(b);
    }
    for _ in 0..3000 {
        if rng.next_u64() & 1 == 0 {
            // small magnitudes (incl. < 2^-11)
            let exp = (rng.next_u64() % 1030) as u64;
            let frac = rng.next_u64() & ((1u64 << 52) - 1);
            let sign = (rng.next_u64() & 1) << 63;
            num_cmp_cases.push(sign | (exp << 52) | frac);
        } else {
            let sign = (rng.next_u64() & 1) << 63;
            let exp = 1 + (rng.next_u64() % 2046);
            let frac = rng.next_u64() & ((1u64 << 52) - 1);
            num_cmp_cases.push(sign | (exp << 52) | frac);
        }
    }
    for xb in &num_cmp_cases {
        let bstr = &bigint_samples[(rng.next_u64() as usize) % bigint_samples.len()];
        let bv = JsValue::BigInt(bstr.clone());
        let xv = JsValue::Number(f64::from_bits(*xb));
        let flags: Vec<char> = [
            jsnum::lt(&bv, &xv),
            jsnum::le(&bv, &xv),
            jsnum::gt(&bv, &xv),
            jsnum::ge(&bv, &xv),
            jsnum::loose_equal(&bv, &xv),
            jsnum::lt(&xv, &bv),
            jsnum::le(&xv, &bv),
            jsnum::gt(&xv, &bv),
            jsnum::ge(&xv, &bv),
            jsnum::loose_equal(&xv, &bv),
        ]
        .iter()
        .map(|b| if *b { '1' } else { '0' })
        .collect();
        out.push_str(&format!(
            "cmpn {} {:016x} {}\n",
            bstr,
            xb,
            flags.into_iter().collect::<String>()
        ));
    }

    let mut str_cmp_samples: Vec<String> = vec![
        "".into(), " ".into(), " 10 ".into(), "+10".into(), "-10".into(), "016".into(),
        "0x10".into(), "0X10".into(), "0b10".into(), "0o10".into(), "+0x10".into(),
        "-0x10".into(), "12.5".into(), "1e3".into(), "Infinity".into(), "-0".into(),
        "9007199254740993".into(), "9007199254740992".into(), "10n".into(), "1_0".into(),
        "\u{00A0}16\u{00A0}".into(), "\u{FEFF}16".into(), "\u{0085}16".into(),
        "0x".into(), "0b2".into(), "  -0x1f  ".into(), "  +123  ".into(),
    ];
    for _ in 0..1500 {
        let base = &bigint_samples[(rng.next_u64() as usize) % bigint_samples.len()];
        match rng.next_u64() % 8 {
            0 => str_cmp_samples.push(base.clone()),
            1 => str_cmp_samples.push(format!("  {}  ", base)),
            2 => {
                let hex = format!("{:x}", rng.next_u64());
                str_cmp_samples.push(format!("0x{}", hex));
            }
            3 => {
                let hex = format!("{:X}", rng.next_u64());
                str_cmp_samples.push(format!("0x{}", hex));
            }
            4 => {
                let bin: String = (0..(1 + rng.next_u64() % 60))
                    .map(|_| if rng.next_u64() & 1 == 0 { '0' } else { '1' })
                    .collect();
                str_cmp_samples.push(format!("0b{}", bin));
            }
            5 => {
                let s = format!(
                    "{}{}.{}e{}",
                    if rng.next_u64() & 1 == 0 { "" } else { "-" },
                    rng.next_u64() % 1000,
                    rng.next_u64() % 1000,
                    (rng.next_u64() % 20) as i32 - 10
                );
                str_cmp_samples.push(s);
            }
            6 => str_cmp_samples.push(format!("{}{}", base, ["x", "n", "_", ".5"][(rng.next_u64() % 4) as usize])),
            _ => str_cmp_samples.push(format!("{:+}", base.parse::<i128>().unwrap_or(0))),
        }
    }
    for i in 0..str_cmp_samples.len() {
        let sstr = &str_cmp_samples[i];
        let bstr = &bigint_samples[(rng.next_u64() as usize) % bigint_samples.len()];
        let bv = JsValue::BigInt(bstr.clone());
        let sv = JsValue::Str(sstr.clone());
        let flags: Vec<char> = [
            jsnum::lt(&bv, &sv),
            jsnum::le(&bv, &sv),
            jsnum::gt(&bv, &sv),
            jsnum::ge(&bv, &sv),
            jsnum::loose_equal(&bv, &sv),
            jsnum::lt(&sv, &bv),
            jsnum::le(&sv, &bv),
            jsnum::gt(&sv, &bv),
            jsnum::ge(&sv, &bv),
            jsnum::loose_equal(&sv, &bv),
        ]
        .iter()
        .map(|b| if *b { '1' } else { '0' })
        .collect();
        out.push_str(&format!(
            "cmps {} {} {}\n",
            bstr,
            hex_string(sstr),
            flags.into_iter().collect::<String>()
        ));
    }

    let mut parse_cases: Vec<(i32, String)> = Vec::new();
    for radix in [0i32, 2, 3, 4, 5, 7, 8, 10, 16, 32, 36, 1, 37, -1, 100] {
        parse_cases.push((radix, "".to_string()));
        parse_cases.push((radix, "0".to_string()));
        parse_cases.push((radix, "-0".to_string()));
        parse_cases.push((radix, "000".to_string()));
        parse_cases.push((radix, "10".to_string()));
        parse_cases.push((radix, "z".repeat(17)));
        parse_cases.push((radix, "z".repeat(65)));
        parse_cases.push((radix, "0x10".to_string()));
        parse_cases.push((radix, "  -0x1f  ".to_string()));
        parse_cases.push((radix, "+0b101".to_string()));
    }
    let alpha = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";
    for _ in 0..5000 {
        let radix_choices = [0i32, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 16, 20, 24, 32, 33, 36];
        let radix = radix_choices[(rng.next_u64() as usize) % radix_choices.len()];
        let len = (rng.next_u64() % 90) as usize;
        let effective = if radix == 0 { 36 } else { radix as usize };
        let mut s = String::new();
        if rng.next_u64() % 3 == 0 {
            s.push('0');
        }
        if rng.next_u64() & 1 == 0 && radix == 0 {
            s.push_str(if rng.next_u64() & 1 == 0 { "0x" } else { "0X" });
        }
        for _ in 0..len {
            let idx = (rng.next_u64() as usize) % effective.min(36);
            s.push(alpha[idx] as char);
        }
        if rng.next_u64() % 5 == 0 {
            s.push_str(&["px", "junk", " ", ".5"][(rng.next_u64() % 4) as usize]);
        }
        if rng.next_u64() % 6 == 0 {
            s.insert(0, '-');
        } else if rng.next_u64() % 6 == 0 {
            s.insert(0, '+');
        }
        if rng.next_u64() % 7 == 0 {
            s.insert_str(0, "  ");
        }
        parse_cases.push((radix, s));
    }
    for (radix, s) in &parse_cases {
        let v = jsnum::parse_int(s, Some(*radix as f64));
        let bits = if v.is_nan() {
            "nan".to_string()
        } else {
            format!("{:016x}", v.to_bits())
        };
        out.push_str(&format!("parseint {} {} {}\n", radix, hex_string(s), bits));
    }

    fs::write(&path, out).expect("write fuzz dump");
    println!(
        "dumped str={} pos={} (log/log2/log10 each) exp={} pow={} cmpn={} cmps={} parseint={} -> {}",
        str_bits.len(),
        pos.len(),
        exp_x.len(),
        pow_pairs.len(),
        num_cmp_cases.len(),
        str_cmp_samples.len(),
        parse_cases.len(),
        path
    );
}

#[test]
fn qa_blocking_b1_b2_bigint_comparisons() {
    use jsnum::{ge, gt, le, loose_equal, lt};
    let bi = |s: &str| JsValue::BigInt(s.to_string());
    let num = JsValue::Number;
    let st = |s: &str| JsValue::Str(s.to_string());

    // B1: BigInt vs tiny/fractional Number
    for x in [0.0001, 1e-300, 2f64.powi(-11), 2f64.powi(-12), 0.5] {
        assert!(lt(&bi("0"), &num(x)), "0n < {x}");
        assert!(le(&bi("0"), &num(x)), "0n <= {x}");
        assert!(!gt(&bi("0"), &num(x)), "0n > {x}");
        assert!(!ge(&bi("0"), &num(x)), "0n >= {x}");
        assert!(!loose_equal(&bi("0"), &num(x)), "0n == {x}");
        assert!(!loose_equal(&num(x), &bi("0")), "{x} == 0n");
        assert!(lt(&num(x), &bi("1")), "{x} < 1n");
        assert!(gt(&bi("1"), &num(x)), "1n > {x}");
    }
    assert!(gt(&bi("0"), &num(-0.5)));
    assert!(ge(&bi("0"), &num(-0.5)));
    assert!(lt(&bi("-1"), &num(0.5)));
    assert!(le(&bi("-1"), &num(0.5)));
    assert!(loose_equal(&bi("0"), &num(0.0)));
    assert!(loose_equal(&bi("0"), &num(-0.0)));
    let big = 9007199254740993i64;
    assert!(!lt(&bi(&big.to_string()), &num(9007199254740992.0)));
    assert!(gt(&bi(&big.to_string()), &num(9007199254740992.0)));
    assert!(ge(&bi(&big.to_string()), &num(9007199254740992.0)));

    // B2: BigInt ↔ String relational / loose equality (StringToBigInt)
    assert!(!gt(&st("12.5"), &bi("0")));
    assert!(!ge(&st("12.5"), &bi("0")));
    assert!(!lt(&st("-1.5"), &bi("0")));
    assert!(!gt(&st("1e3"), &bi("0")));
    assert!(!gt(&st("Infinity"), &bi("-1")));
    assert!(!gt(&st("12.5"), &bi("0")));
    assert!(!gt(&bi("9007199254740993"), &st("9007199254740993")));
    assert!(loose_equal(&bi("9007199254740993"), &st("9007199254740993")));
    assert!(gt(&bi("9007199254740993"), &st("9007199254740992")));
    assert!(lt(&bi("9007199254740992"), &st("9007199254740993")));
    // Valid StringToBigInt forms
    assert!(gt(&st("0x10"), &bi("15")));
    assert!(gt(&st("10"), &bi("9")));
    assert!(gt(&st(" 10 "), &bi("9")));
    assert!(gt(&st("016"), &bi("15")));
    assert!(gt(&st("+10"), &bi("9")));
    assert!(gt(&st("-10"), &bi("-11")));
    assert!(le(&st("-0"), &bi("0")));
    assert!(loose_equal(&st(" 0x10 "), &bi("16")));
    assert!(loose_equal(&st(""), &bi("0")));
    assert!(loose_equal(&st(" "), &bi("0")));
    assert!(!loose_equal(&st("10n"), &bi("10")));
    assert!(!loose_equal(&st("1_0"), &bi("10")));
    assert!(!loose_equal(&st("+0x10"), &bi("16")));
    assert!(!loose_equal(&st("-0x10"), &bi("-16")));
    // Bool / null / array coercion with BigInt
    assert!(lt(&JsValue::Bool(true), &bi("2")));
    assert!(gt(&JsValue::Bool(true), &bi("0")));
    assert!(loose_equal(&JsValue::Bool(true), &bi("1")));
    assert!(loose_equal(&JsValue::Bool(false), &bi("0")));
    assert!(lt(&JsValue::Null, &bi("1")));
    assert!(!loose_equal(&JsValue::Null, &bi("0")));
    assert!(loose_equal(
        &JsValue::Array(vec![bi("1")]),
        &bi("1")
    ));
    assert!(lt(&JsValue::Array(vec![bi("1")]), &bi("2")));
    assert!(!loose_equal(&st("1n"), &bi("1")));
    // failure forms are incomparable for all four relational ops
    for bad in ["12.5", "1e3", "Infinity", "+0x10", "-0x10", "10n", "1_0", "0b2", "0x"] {
        assert!(!lt(&st(bad), &bi("0")), "lt {bad}");
        assert!(!le(&st(bad), &bi("0")), "le {bad}");
        assert!(!gt(&st(bad), &bi("0")), "gt {bad}");
        assert!(!ge(&st(bad), &bi("0")), "ge {bad}");
        assert!(!lt(&bi("0"), &st(bad)), "lt0 {bad}");
        assert!(!le(&bi("0"), &st(bad)), "le0 {bad}");
        assert!(!gt(&bi("0"), &st(bad)), "gt0 {bad}");
        assert!(!ge(&bi("0"), &st(bad)), "ge0 {bad}");
    }
}

#[test]
fn qa_blocking_n1_parse_int_v8_semantics() {
    let bits = |v: f64| format!("{:016x}", v.to_bits());
    let pi = |s: &str, r: Option<f64>| jsnum::parse_int(s, r);
    assert_eq!(bits(pi("718419035430997600", Some(36.0))), "459a0c2ed4a618ce");
    assert_eq!(bits(pi("zzzzzzzzzzzzzzzzz", Some(36.0))), "456d9fe779881945");
    assert_eq!(bits(pi("zzzzzzzzzzzzzzzz", Some(36.0))), "451a553f8878fa04");
    assert_eq!(bits(pi("hello", Some(36.0))), "417be15dc0000000");
    assert_eq!(bits(pi("parseint", Some(36.0))), "427cd99521df9000");
    assert_eq!(bits(pi(&"2".repeat(48), Some(3.0))), "44b0e425c56daffb");
    assert_eq!(bits(pi("-0x10", Some(10.0))), "8000000000000000");
    assert_eq!(bits(pi("00x10", None)), "0000000000000000");
    assert_eq!(bits(pi("000z", Some(36.0))), "4041800000000000");
    assert_eq!(bits(pi("-0000", Some(36.0))), "8000000000000000");
    assert_eq!(bits(pi(&"1".repeat(60), Some(2.0))), "43b0000000000000");
    assert_eq!(bits(pi("ffffffffffffffffffff", Some(16.0))), "44f0000000000000");
    // power-of-two radix 4 / 32
    assert_eq!(pi("10", Some(4.0)), 4.0);
    assert_eq!(bits(pi("vvvvvvvvvvvvvvvvvvvv", Some(32.0))), "4630000000000000");
    assert_eq!(bits(pi("333333333333333333333333333333333333", Some(4.0))), "4470000000000000");
    // radix 10 base-10 V8 Strtod buffer limits (310 digits -> Infinity)
    assert_eq!(bits(pi(&format!("1{}", "0".repeat(308)), Some(10.0))), "7fe1ccf385ebc8a0");
    assert_eq!(bits(pi(&format!("1{}", "0".repeat(309)), Some(10.0))), "7ff0000000000000");
    assert_eq!(bits(pi(&"9".repeat(309), Some(10.0))), "7ff0000000000000");
    assert_eq!(bits(pi(&format!("-{}", "9".repeat(310)), Some(10.0))), "fff0000000000000");
    assert_eq!(bits(pi(&"f".repeat(260), Some(16.0))), "7ff0000000000000");
    assert_eq!(bits(pi(&"7777".repeat(80), Some(8.0))), "7bf0000000000000");
}

#[test]
fn qa_blocking_n3_bigint_implicit_tonumber_throws() {
    let bi = |s: &str| JsValue::BigInt(s.to_string());
    let msg = "Cannot convert a BigInt value to a number";
    assert_eq!(jsnum::global_is_finite_value(&bi("1")).unwrap_err().message, msg);
    assert_eq!(jsnum::global_is_nan_value(&bi("1")).unwrap_err().message, msg);
    assert_eq!(jsnum::max(&[bi("1"), JsValue::Number(2.0)]).unwrap_err().message, msg);
    assert_eq!(jsnum::max(&[JsValue::Number(f64::NAN), bi("1")]).unwrap_err().message, msg);
    assert_eq!(jsnum::min(&[bi("1")]).unwrap_err().message, msg);
    assert!(jsnum::max(&[JsValue::Array(vec![bi("1")]), JsValue::Number(2.0)]).is_ok());
    // Number.isFinite/isNaN/isInteger do not coerce and never throw
    assert!(!jsnum::number_is_finite_value(&bi("1")));
    assert!(!jsnum::number_is_nan_value(&bi("1")));
    assert!(!jsnum::number_is_integer_value(&bi("1")));
    // formatting parameter ToIntegerOrInfinity throws TypeError before range/nonfinite
    for (res, name) in [
        (jsnum::to_fixed(1.2, Some(&bi("2"))).map(|_| ()), "TypeError"),
        (jsnum::to_fixed(f64::NAN, Some(&bi("2"))).map(|_| ()), "TypeError"),
        (jsnum::to_fixed_to_f64(1.2, Some(&bi("2"))).map(|_| ()), "TypeError"),
        (jsnum::to_precision(1.2, Some(&bi("3"))).map(|_| ()), "TypeError"),
        (jsnum::to_precision(f64::NAN, Some(&bi("3"))).map(|_| ()), "TypeError"),
        (jsnum::to_exponential(1.2, Some(&bi("2"))).map(|_| ()), "TypeError"),
        (jsnum::to_exponential(f64::NAN, Some(&bi("2"))).map(|_| ()), "TypeError"),
    ] {
        let e = res.unwrap_err();
        assert_eq!(e.name(), name);
        assert_eq!(e.message(), msg);
    }
    // explicit Number(BigInt) / ToString(BigInt) still allowed
    assert_eq!(jsnum::to_number_value(&bi("14100000000000000000")), 14100000000000000000.0);
    assert_eq!(jsnum::parse_float_value(&bi("1")), 1.0);
    assert_eq!(jsnum::parse_int_value(&bi("10"), None).unwrap(), 10.0);
    let pe = jsnum::parse_int_value(&JsValue::Str("10".into()), Some(bi("2"))).unwrap_err();
    assert_eq!(pe.message, msg);
    // Number.prototype.toPrecision(undefined) short-circuits before coercion
    assert_eq!(jsnum::to_precision(1.2, Some(&JsValue::Undefined)).unwrap(), "1.2");
    // non-BigInt range error still preserved
    let re = jsnum::to_fixed(1.2, Some(&JsValue::Number(-1.0))).unwrap_err();
    assert_eq!(re.name(), "RangeError");
    assert_eq!(re.message(), "toFixed() digits argument must be between 0 and 100");
}
