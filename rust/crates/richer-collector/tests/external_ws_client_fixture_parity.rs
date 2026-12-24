//! Ankr WS client fixture parity (35 cases; 1 jsOnly counted explicitly).

mod external_support;

use external_support::ws::run_ws_scenario;
use external_support::*;
use serde_json::Value;

#[test]
fn ws_client_fixture_parity() {
    let fixture = load_fixture("external-market-ws-client.json");
    let cases = fixture.get("cases").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let js_only: Vec<String> = fixture
        .get("jsOnlyExpectIds")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    assert_eq!(cases.len(), 35);
    assert_eq!(js_only, vec!["wsclient.parse_error_js_only".to_string()]);
    let mut js_only_seen = 0u32;
    for case in cases {
        let id = case.get("id").and_then(|v| v.as_str()).unwrap_or("");
        let input = case.get("input").cloned().unwrap_or(Value::Null);
        let actual = run_ws_scenario(&input);
        if js_only.contains(&id.to_string()) {
            js_only_seen += 1;
            // Only Node's JSON.parse error message is jsOnly; assert everything
            // else strictly (stats parseErrors/error event name/other frames).
            let mut case_adj = case.clone();
            let mut actual_adj = actual.clone();
            normalize_js_only_parse_message(&mut case_adj);
            if let Ok(ref mut a) = actual_adj {
                normalize_js_only_parse_message_in_value(a);
            }
            assert_fixture_case(&case_adj, actual_adj, id);
            // Explicit strong assertions on the jsOnly portion:
            let final_res = actual.unwrap_or(Value::Null);
            assert_eq!(
                final_res.pointer("/final/stats/parseErrors").and_then(|v| v.as_u64()),
                Some(1)
            );
            let events = final_res
                .pointer("/final/events")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default();
            let has_syntax = events.iter().any(|e| {
                e.get("event").and_then(|x| x.as_str()) == Some("error")
                    && e.pointer("/args/0/name").and_then(|x| x.as_str()) == Some("SyntaxError")
            });
            assert!(has_syntax);
        } else {
            assert_fixture_case(&case, actual, id);
        }
    }
    assert_eq!(js_only_seen, 1, "explicit jsOnly case count");
}

fn normalize_js_only_parse_message(v: &mut Value) {
    match v {
        Value::Array(a) => {
            for x in a {
                normalize_js_only_parse_message(x);
            }
        }
        Value::Object(m) => {
            if m.get("event").and_then(|x| x.as_str()) == Some("error") {
                if let Some(args) = m.get_mut("args").and_then(|x| x.as_array_mut()) {
                    if let Some(first) = args.get_mut(0).and_then(|x| x.as_object_mut()) {
                        first.insert(
                            "message".to_string(),
                            Value::String("__JS_ONLY_PARSE_MESSAGE__".to_string()),
                        );
                    }
                }
            }
            for (_, val) in m.iter_mut() {
                normalize_js_only_parse_message(val);
            }
        }
        _ => {}
    }
}

fn normalize_js_only_parse_message_in_value(v: &mut Value) {
    normalize_js_only_parse_message(v);
}
