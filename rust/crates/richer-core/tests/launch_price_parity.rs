//! `launch-price.json` (221 cases) JS↔Rust parity.
//!
//! Cache SHA-1 / file I/O ownership stays in `richer-fa` per spec §4; this
//! test verifies the pure helpers in `richer_core::launch_price` and computes
//! SHA-1 with a self-contained test helper (no new crate dependency in core).

use std::fs;
use std::path::PathBuf;

use richer_core::compare::{compare_json, CompareOptions};
use richer_core::jsnum::{self, bits_be, decode_value, encode_number, encode_value, JsValue};
use richer_core::launch_price::{
    fit_flap_p0_bnb_trace, fit_flap_p0_bnb_value, flap_p0_fingerprint_text,
    floor_launch_price_bnb_value, format_flap_p0_cache_line, p0_bnb_from_max_raising,
    parse_flap_p0_cache_text, resolve_launch_price_bnb_value, Mulberry32, FitTrace,
    FLAP_LAUNCH_PRICE_BNB, FOURMEME_LAUNCH_PRICE_BNB, FOURMEME_P0_MAXRAISING_COEF,
};
use serde_json::{json, Value};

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

fn input_val(case: &Value, key: &str) -> JsValue {
    case["input"]
        .get(key)
        .map(decode_value)
        .unwrap_or(JsValue::Undefined)
}

// ─────────────── self-contained SHA-1 (test helper only) ───────────────

fn sha1_hex(data: &[u8]) -> String {
    let mut h0: u32 = 0x67452301;
    let mut h1: u32 = 0xEFCDAB89;
    let mut h2: u32 = 0x98BADCFE;
    let mut h3: u32 = 0x10325476;
    let mut h4: u32 = 0xC3D2E1F0;
    let ml = (data.len() as u64).wrapping_mul(8);
    let mut msg = data.to_vec();
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&ml.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 80];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..80 {
            w[i] = (w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]).rotate_left(1);
        }
        let (mut a, mut b, mut c, mut d, mut e) = (h0, h1, h2, h3, h4);
        for (i, wi) in w.iter().enumerate() {
            let (f, k) = match i {
                0..=19 => ((b & c) | ((!b) & d), 0x5A827999u32),
                20..=39 => (b ^ c ^ d, 0x6ED9EBA1),
                40..=59 => ((b & c) | (b & d) | (c & d), 0x8F1BBCDC),
                _ => (b ^ c ^ d, 0xCA62C1D6),
            };
            let temp = a
                .rotate_left(5)
                .wrapping_add(f)
                .wrapping_add(e)
                .wrapping_add(k)
                .wrapping_add(*wi);
            e = d;
            d = c;
            c = b.rotate_left(30);
            b = a;
            a = temp;
        }
        h0 = h0.wrapping_add(a);
        h1 = h1.wrapping_add(b);
        h2 = h2.wrapping_add(c);
        h3 = h3.wrapping_add(d);
        h4 = h4.wrapping_add(e);
    }
    format!("{:08x}{:08x}{:08x}{:08x}{:08x}", h0, h1, h2, h3, h4)
}

fn trace_to_expected_json(t: &FitTrace, include_snapshots: bool) -> Value {
    let field = |x: f64| -> Value {
        json!({
            "value": encode_number(x),
            "bits_be": if x.is_nan() { Value::Null } else { Value::String(bits_be(x)) },
        })
    };
    let mut snaps = serde_json::Map::new();
    for s in &t.snapshots {
        let obj = json!({
            "b0": field(s.b[0]),
            "b1": field(s.b[1]),
            "b2": field(s.b[2]),
            "b3": field(s.b[3]),
            "bestL": field(s.best_l),
            "step0": field(s.step[0]),
            "step1": field(s.step[1]),
            "step2": field(s.step[2]),
            "step3": field(s.step[3]),
        });
        snaps.insert(s.iteration.to_string(), obj);
    }
    let mut out = serde_json::Map::new();
    out.insert("p0".into(), encode_number(t.p0));
    out.insert("p0_bits_be".into(), Value::String(bits_be(t.p0)));
    out.insert("seed".into(), json!(t.seed));
    out.insert("seed_str".into(), Value::String(t.seed_str.clone()));
    out.insert("best_l0".into(), encode_number(t.best_l0));
    out.insert(
        "best_l0_bits_be".into(),
        if t.best_l0.is_nan() {
            Value::Null
        } else {
            Value::String(bits_be(t.best_l0))
        },
    );
    out.insert("accepts".into(), json!(t.accepts));
    if include_snapshots && !snaps.is_empty() {
        out.insert("snapshots".into(), Value::Object(snaps));
    }
    Value::Object(out)
}

fn run_case(case: &Value) -> Value {
    let op = case["op"].as_str().unwrap_or("");
    match op {
        "constants" => {
            let entry = |x: f64| -> Value {
                json!({
                    "value": encode_number(x),
                    "bits_be": bits_be(x),
                    "string": jsnum::number_to_string(x),
                })
            };
            json!({
                "FOURMEME_LAUNCH_PRICE_BNB": entry(FOURMEME_LAUNCH_PRICE_BNB),
                "FLAP_LAUNCH_PRICE_BNB": entry(FLAP_LAUNCH_PRICE_BNB),
                "FOURMEME_P0_MAXRAISING_COEF": entry(FOURMEME_P0_MAXRAISING_COEF),
            })
        }
        "resolve_launch_price_bnb" => {
            let platform = input_val(case, "platform");
            let quote = input_val(case, "quoteToken");
            match resolve_launch_price_bnb_value(&platform, &quote) {
                Some(v) => encode_number(v),
                None => Value::Null,
            }
        }
        "floor_launch_price_bnb" => {
            let a = input_val(case, "launchConstBnb");
            let b = input_val(case, "minRelPriceBnb");
            encode_value(&floor_launch_price_bnb_value(&a, &b))
        }
        "p0_bnb_from_max_raising" => {
            let max = input_val(case, "maxRaisingWei");
            let rate = input_val(case, "quoteBnbRate");
            match p0_bnb_from_max_raising(&max, &rate) {
                Ok(Some(v)) => encode_number(v),
                Ok(None) => Value::Null,
                Err(e) => json!({"$jsThrow": {"name": "TypeError", "message": e.message}}),
            }
        }
        "mulberry32" => {
            let seed = input_val(case, "seed");
            let count = case["input"]["count"].as_u64().unwrap_or(0) as usize;
            let mut rnd = match Mulberry32::from_js_value(&seed) {
                Ok(r) => r,
                Err(e) => {
                    return json!({"$jsThrow": {"name": "TypeError", "message": e.message}});
                }
            };
            let seed_i32 = rnd.seed_i32();
            let mut u32s = Vec::new();
            let mut f64s = Vec::new();
            let mut bits = Vec::new();
            for _ in 0..count {
                let u = rnd.next_u32();
                let f = u as f64 / 4294967296.0;
                u32s.push(json!(u));
                f64s.push(encode_number(f));
                bits.push(Value::String(bits_be(f)));
            }
            json!({
                "seed_i32": seed_i32,
                "u32": u32s,
                "f64": f64s,
                "f64_bits_be": bits,
            })
        }
        "fit_flap_p0_bnb" => {
            let ticks = decode_value(&case["input"]["ticks"]);
            match fit_flap_p0_bnb_trace(&ticks, &[0, 299, 1799]) {
                Ok(Some(trace)) => trace_to_expected_json(
                    &trace,
                    case["expected"].get("snapshots").is_some(),
                ),
                Ok(None) => Value::Null,
                Err(e) => json!({"$jsThrow": {"name": "TypeError", "message": e.message}}),
            }
        }
        "cache_fingerprint" => {
            let ticks = decode_value(&case["input"]["ticks"]);
            let fp = flap_p0_fingerprint_text(&ticks);
            let fp_length = fp.encode_utf16().count();
            let sha1 = sha1_hex(fp.as_bytes());
            json!({"fp": fp, "fp_length": fp_length, "sha1": sha1})
        }
        "cache_line" => {
            let hash = case["input"]["hash"].as_str().unwrap_or("");
            let p0 = jsnum::to_number_value(&decode_value(&case["input"]["p0"]));
            Value::String(format_flap_p0_cache_line(hash, p0))
        }
        "cache_line_parse" => {
            let txt = case["input"]["txt"].as_str().unwrap_or("");
            let entries = parse_flap_p0_cache_text(txt);
            let arr: Vec<Value> = entries
                .into_iter()
                .map(|(hash, value)| {
                    json!({
                        "hash": hash,
                        "value": encode_number(value),
                        "bits_be": bits_be(value),
                        "value_text": jsnum::number_to_string(value),
                    })
                })
                .collect();
            Value::Array(arr)
        }
        "cache_load_missing" => {
            // ENOENT is silent in FA → empty map; pure parser of empty text mirrors it.
            let entries = parse_flap_p0_cache_text("");
            Value::Array(
                entries
                    .into_iter()
                    .map(|(hash, value)| json!({"hash": hash, "value": encode_number(value)}))
                    .collect(),
            )
        }
        other => json!({"$jsThrow": {"name": "TestError", "message": format!("unsupported op {other}")}}),
    }
}

#[test]
fn launch_price_fixture_parity() {
    let cases = load_fixtures("launch-price.json");
    assert!(cases.len() >= 221, "fixture case count {}", cases.len());
    let mut passed = 0usize;
    let mut diffs: Vec<String> = Vec::new();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        let expected = &case["expected"];
        let actual = run_case(case);
        // Hard bit gate for top-level numeric results when expected_bits_be given.
        if let Some(exp_bits) = case.get("expected_bits_be").and_then(|v| v.as_str()) {
            let got = match &actual {
                Value::Number(n) => Some(bits_be(n.as_f64().unwrap_or(f64::NAN))),
                Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
                    // expected_bits_be is recorded for ±Infinity / ±0 as well
                    let s = m.get("$jsNumber").and_then(|x| x.as_str()).unwrap_or("");
                    Some(match s {
                        "Infinity" => bits_be(f64::INFINITY),
                        "-Infinity" => bits_be(f64::NEG_INFINITY),
                        "-0" => bits_be(-0.0),
                        _ => String::new(),
                    })
                }
                _ => None,
            };
            if got.as_deref() != Some(exp_bits) {
                diffs.push(format!(
                    "case={} bits expected={} actual={:?} value={}",
                    id, exp_bits, got, actual
                ));
                continue;
            }
            // Also verify numeric payload itself bits when plain number.
            if let Value::Number(n) = &actual {
                if bits_be(n.as_f64().unwrap()) != exp_bits {
                    diffs.push(format!("case={} number bits mismatch", id));
                    continue;
                }
            }
        }
        let cmp = compare_json(expected, &actual, &CompareOptions::default());
        if cmp.is_empty() {
            passed += 1;
        } else {
            let d = &cmp[0];
            diffs.push(format!(
                "case={} op={} expected={} actual={} path={} reason={}",
                id, case["op"], expected, actual, d.path, d.reason
            ));
        }
    }
    println!(
        "[launch_price_parity] total={} passed={} failed={}",
        cases.len(),
        passed,
        diffs.len()
    );
    for d in diffs.iter().take(80) {
        println!("  {d}");
    }
    assert!(diffs.is_empty(), "launch_price parity diffs: {}", diffs.len());
}

fn tick(
    trade_type: &str,
    bnb_amount: JsValue,
    token_amount: JsValue,
    price_bnb: JsValue,
) -> JsValue {
    JsValue::Object(vec![
        ("trade_type".to_string(), JsValue::Str(trade_type.to_string())),
        ("bnb_amount".to_string(), bnb_amount),
        ("token_amount".to_string(), token_amount),
        ("price_bnb".to_string(), price_bnb),
    ])
}

#[test]
fn launch_price_tie_and_string_coercion_supplemental() {
    // §6.3 lp-fit-tie-001: token_amount double bits 42d6eaac64f9c128
    let tie_tok = f64::from_bits(0x42d6eaac64f9c128);
    let ticks = JsValue::Array(vec![
        tick(
            "buy",
            JsValue::Number(0.1),
            JsValue::Number(tie_tok),
            JsValue::Number(5.5e-9),
        ),
        tick(
            "buy",
            JsValue::Number(0.2),
            JsValue::Number(18000000.0),
            JsValue::Number(5.8e-9),
        ),
    ]);
    let tr = fit_flap_p0_bnb_trace(&ticks, &[0, 299, 1799])
        .unwrap()
        .unwrap();
    assert_eq!(tr.seed_str, "5.5e-9|100788681828100.62");
    assert_eq!(tr.seed, 644647);
    assert_eq!(bits_be(tr.p0), "3d76db6b2709ae62");

    // §6.3 lp-fit-str-001: token_amount string "1e7"
    let ticks_str = JsValue::Array(vec![
        tick(
            "buy",
            JsValue::Number(0.1),
            JsValue::Str("1e7".to_string()),
            JsValue::Number(5.5e-9),
        ),
        tick(
            "buy",
            JsValue::Number(0.2),
            JsValue::Number(18000000.0),
            JsValue::Number(5.8e-9),
        ),
    ]);
    let tr_s = fit_flap_p0_bnb_trace(&ticks_str, &[0, 299, 1799])
        .unwrap()
        .unwrap();
    assert_eq!(tr_s.seed_str, "5.5e-9|1e7");
    assert_eq!(tr_s.seed, 121003);
    assert_eq!(bits_be(tr_s.p0), "3e377cf0ecedaa96");
    // Value entry point agrees with trace wrapper.
    let p0 = fit_flap_p0_bnb_value(&ticks_str).unwrap().unwrap();
    assert_eq!(bits_be(p0), "3e377cf0ecedaa96");
}

#[test]
fn launch_price_constants_bits() {
    assert_eq!(bits_be(FOURMEME_LAUNCH_PRICE_BNB), "3e334f98528da557");
    assert_eq!(bits_be(FLAP_LAUNCH_PRICE_BNB), "3e37d2435bacbcee");
    assert_eq!(bits_be(FOURMEME_P0_MAXRAISING_COEF), "3df5e9cbd963978f");
}

#[test]
fn qa_blocking_b2_n3_launch_price_value_semantics() {
    let bi = |s: &str| JsValue::BigInt(s.to_string());
    let st = |s: &str| JsValue::Str(s.to_string());

    // B2 propagation: floorLaunchPriceBnb(1n, "2e-9") -> 1n
    let out = floor_launch_price_bnb_value(&bi("1"), &st("2e-9"));
    assert_eq!(out, JsValue::BigInt("1".to_string()));
    let out = floor_launch_price_bnb_value(&bi("16"), &st("0x10"));
    assert_eq!(out, JsValue::BigInt("16".to_string()));
    let out = floor_launch_price_bnb_value(&bi("100"), &st("10"));
    assert_eq!(out, st("10"));
    assert_eq!(floor_launch_price_bnb_value(&bi("16"), &st(" 10 ")), st(" 10 "));
    assert_eq!(floor_launch_price_bnb_value(&bi("100"), &st("0x10")), st("0x10"));
    assert_eq!(
        floor_launch_price_bnb_value(&bi("16"), &st("\u{00A0}2\u{00A0}")),
        st("\u{00A0}2\u{00A0}")
    );
    assert_eq!(
        floor_launch_price_bnb_value(&bi("16"), &st("\u{0085}2")),
        bi("16")
    );
    assert_eq!(floor_launch_price_bnb_value(&bi("1"), &st("12.5")), bi("1"));
    assert_eq!(floor_launch_price_bnb_value(&bi("1"), &st("Infinity")), bi("1"));
    let out = floor_launch_price_bnb_value(&bi("1"), &JsValue::Number(0.5));
    assert_eq!(out, JsValue::Number(0.5));
    let out = floor_launch_price_bnb_value(&bi("100"), &JsValue::Number(2.0));
    assert_eq!(out, JsValue::Number(2.0));

    // N3: quoteBnbRate BigInt positive -> mixed multiplication TypeError
    let err = p0_bnb_from_max_raising(&JsValue::Number(2e-9), &bi("10"))
        .unwrap_err();
    assert_eq!(
        err.message,
        "Cannot mix BigInt and other types, use explicit conversions"
    );
    assert!(p0_bnb_from_max_raising(&JsValue::Number(2e-9), &bi("10")).is_err());
    // BigInt rate <= 0 or nullish short-circuits to null before multiplication
    assert_eq!(
        p0_bnb_from_max_raising(&JsValue::Number(1.0), &bi("0")).unwrap(),
        None
    );
    assert_eq!(
        p0_bnb_from_max_raising(&JsValue::Number(1.0), &bi("-1")).unwrap(),
        None
    );
    assert_eq!(
        p0_bnb_from_max_raising(&JsValue::Null, &bi("10")).unwrap(),
        None
    );
    assert_eq!(
        p0_bnb_from_max_raising(&bi("0"), &bi("10")).unwrap(),
        None
    );
    // explicit Number(maxRaisingWei) accepts BigInt; non-mixed rate computes
    let v = p0_bnb_from_max_raising(&bi("14100000000000000000"), &JsValue::Number(1.0))
        .unwrap()
        .unwrap();
    assert_eq!(bits_be(v), "3e334fa20ac62a5d");
    let v = p0_bnb_from_max_raising(&JsValue::Number(1.0), &JsValue::Number(2.0))
        .unwrap()
        .unwrap();
    assert_eq!(bits_be(v), "3a4943a79f4bbfb5");

    // fitFlapP0Bnb numeric BigInt fields throw mixed TypeError in loss arithmetic
    let mut ticks = vec![
        tick("buy", JsValue::Number(0.1), JsValue::Number(1e7), JsValue::Number(5.5e-9)),
        tick("buy", JsValue::Number(0.2), JsValue::Number(1.8e7), JsValue::Number(5.8e-9)),
    ];
    ticks[1] = tick("buy", bi("1"), JsValue::Number(1e7), JsValue::Number(5.5e-9));
    let err = fit_flap_p0_bnb_value(&JsValue::Array(ticks)).unwrap_err();
    assert_eq!(
        err.message,
        "Cannot mix BigInt and other types, use explicit conversions"
    );
    // mulberry32 seed BigInt: `a |= 0` throws mixed TypeError
    let err = Mulberry32::from_js_value(&bi("1")).unwrap_err();
    assert_eq!(
        err.message,
        "Cannot mix BigInt and other types, use explicit conversions"
    );
    assert_eq!(Mulberry32::from_js_value(&JsValue::Number(4294967296.0)).unwrap().seed_i32(), 0);
    assert_eq!(Mulberry32::from_js_value(&JsValue::Null).unwrap().seed_i32(), 0);
    // early cutoff Infinity before reaching a later BigInt field must not throw (lazy JS eval)
    let ticks_early = vec![
        tick("buy", JsValue::Number(0.1), JsValue::Number(0.0), JsValue::Number(5.5e-9)),
        tick("buy", bi("1"), JsValue::Number(1e7), JsValue::Number(5.5e-9)),
    ];
    let p0 = fit_flap_p0_bnb_value(&JsValue::Array(ticks_early)).unwrap().unwrap();
    assert_eq!(bits_be(p0), bits_be(FLAP_LAUNCH_PRICE_BNB));
    // trade_type BigInt is not coerced (strict !== 'buy'), no throw
    let ticks = vec![
        tick("buy", JsValue::Number(0.1), JsValue::Number(1e7), JsValue::Number(5.5e-9)),
        JsValue::Object(vec![
            ("trade_type".to_string(), bi("1")),
            ("bnb_amount".to_string(), JsValue::Number(0.2)),
            ("token_amount".to_string(), JsValue::Number(1.8e7)),
            ("price_bnb".to_string(), JsValue::Number(5.8e-9)),
        ]),
    ];
    assert!(fit_flap_p0_bnb_value(&JsValue::Array(ticks)).is_ok());
}
