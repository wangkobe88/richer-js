//! Differential oracle tests for the V8 TimSort priority permutation.
//!
//! `tests/fixtures/priority_sort_oracle.json` was generated with Node v23.4.0
//! (V8 `Array.prototype.sort`) on 64/100/500 mixed + NaN arrays, gallop-path
//! shapes (ascending/descending/equal/two-value/NaN blocks) and seeded random
//! fuzz cases (zero DB / zero network).

use richer_strategy::strategy::sort_permutation_by_priority;
use richer_strategy::JsVal;

#[test]
fn priority_sort_matches_v8_oracle() {
    let text = include_str!("fixtures/priority_sort_oracle.json");
    let json: serde_json::Value = serde_json::from_str(text).expect("oracle json parse");
    let cases = json["cases"].as_array().expect("cases array");
    assert!(cases.len() >= 400, "oracle case count {}", cases.len());
    let mut failures = Vec::new();
    for case in cases {
        let name = case["name"].as_str().unwrap();
        let input: JsVal =
            serde_json::from_value(case["input"].clone()).expect("decode input");
        let expected: Vec<usize> = case["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_u64().unwrap() as usize)
            .collect();
        let actual = sort_permutation_by_priority(input.as_array().unwrap());
        if actual != expected {
            failures.push(format!(
                "{name}: expected {:?}, actual {:?}",
                &expected[..expected.len().min(20)],
                &actual[..actual.len().min(20)]
            ));
            if failures.len() >= 5 {
                break;
            }
        }
    }
    assert!(failures.is_empty(), "priority sort mismatches:\n{}", failures.join("\n"));
}

#[test]
fn priority_sort_qa_minimal_counterexample() {
    // 64 legs: s0=1, s33=NaN, rest 0 -> JS order s1..s63,s0.
    let mut values: Vec<JsVal> = vec![JsVal::Number(0.0); 64];
    values[0] = JsVal::Number(1.0);
    values[33] = JsVal::Number(f64::NAN);
    let perm = sort_permutation_by_priority(&values);
    let expected: Vec<usize> = (1..64).chain(std::iter::once(0)).collect();
    assert_eq!(perm, expected);
    assert_eq!(perm.len(), 64);
}
