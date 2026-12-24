//! M3 analysis-tools: `tmp-noconv-tokens` JS-oracle parity + error/wide-match
//! units (widened buy-signal matching, FIFO reconcile EPS). Zero DB/network.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;

use richer_analysis::jsutil::{decode_fixture, prop};
use richer_cli::noconv_tokens::{run_noconv_tokens, NoconvEnv, NoconvGateway};
use richer_strategy::JsVal;
use serde_json::Value;

fn tools_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/tools")
}

fn cmp_vals(a: &JsVal, b: &JsVal) -> std::cmp::Ordering {
    if let (JsVal::Number(x), JsVal::Number(y)) = (a, b) {
        return x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal);
    }
    let sa = a.js_to_string();
    let sb = b.js_to_string();
    sa.encode_utf16().cmp(sb.encode_utf16())
}

struct FakeNoconvGw {
    tables: HashMap<String, Vec<JsVal>>,
}

impl FakeNoconvGw {
    fn new(tables: &Value) -> Self {
        let mut map = HashMap::new();
        if let Some(obj) = tables.as_object() {
            for (k, rows) in obj {
                let arr = rows.as_array().cloned().unwrap_or_default();
                map.insert(
                    k.clone(),
                    arr.iter().map(|r| decode_fixture(r).unwrap()).collect(),
                );
            }
        }
        Self { tables: map }
    }
    fn page(
        &self,
        table: &str,
        filters: &[(&str, JsVal)],
        select: Option<&[&str]>,
        off: usize,
    ) -> Result<Vec<JsVal>, String> {
        let mut rows: Vec<JsVal> = self.tables.get(table).cloned().unwrap_or_default();
        rows.retain(|r| {
            filters
                .iter()
                .all(|(c, v)| prop(r, c).js_strict_eq(v))
        });
        let order = |a: &JsVal, b: &JsVal| -> std::cmp::Ordering {
            let c1 = cmp_vals(&prop(a, "created_at"), &prop(b, "created_at"));
            if c1 != std::cmp::Ordering::Equal {
                return c1;
            }
            cmp_vals(&prop(a, "id"), &prop(b, "id"))
        };
        richer_analysis::v8_sort::v8_sort_by(&mut rows, order);
        let end = std::cmp::min(off + 1000, rows.len());
        let mut slice: Vec<JsVal> = if off >= rows.len() {
            Vec::new()
        } else {
            rows[off..end].to_vec()
        };
        if let Some(cols) = select {
            slice = slice
                .into_iter()
                .map(|r| {
                    let mut entries = Vec::new();
                    for c in cols {
                        let mut v = prop(&r, c);
                        if matches!(v, JsVal::Undefined) {
                            v = JsVal::Null;
                        }
                        entries.push((c.to_string(), v));
                    }
                    JsVal::object_from(entries)
                })
                .collect();
        }
        Ok(slice)
    }
}

impl NoconvGateway for FakeNoconvGw {
    fn trades_page(&mut self, exp_id: &str, off: usize) -> Result<Vec<JsVal>, String> {
        self.page(
            "trades",
            &[("experiment_id", JsVal::str(exp_id))],
            None,
            off,
        )
    }
    fn signals_page(&mut self, exp_id: &str, off: usize) -> Result<Vec<JsVal>, String> {
        self.page(
            "strategy_signals",
            &[
                ("experiment_id", JsVal::str(exp_id)),
                ("action", JsVal::str("buy")),
                ("executed", JsVal::Bool(true)),
            ],
            Some(&["token_address", "token_symbol", "created_at", "metadata"]),
            off,
        )
    }
}

#[test]
fn noconv_tokens_js_oracle_parity() {
    let text = fs::read_to_string(tools_dir().join("noconv_tokens.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let cases = doc["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 4);
    for c in cases {
        let id = c["id"].as_str().unwrap();
        let args: Vec<String> = c["args"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_str().unwrap().to_string())
            .collect();
        let gw = FakeNoconvGw::new(&c["tables"]);
        let mut env = NoconvEnv {
            gateway: Box::new(gw),
            logs: Vec::new(),
            stderr: Vec::new(),
            match_ms: c["matchMs"].as_f64().unwrap_or(120000.0),
        };
        let code = run_noconv_tokens(&args, &mut env);
        let expect = &c["expect"];
        assert_eq!(
            code,
            expect["exitCode"].as_i64().unwrap() as i32,
            "{id} exit stderr={:?}",
            env.stderr
        );
        let stdout: String = env.logs.iter().map(|l| format!("{l}\n")).collect();
        let stderr: String = env.stderr.iter().map(|l| format!("{l}\n")).collect();
        assert_eq!(stdout, expect["stdout"].as_str().unwrap(), "{id} stdout");
        if expect["stderrTruncated"].as_bool() == Some(true) {
            // JS stack lines are not reproduced; first line must match exactly.
            let first = stderr.lines().next().unwrap_or("");
            assert_eq!(first, expect["stderr"].as_str().unwrap(), "{id} stderr first line");
            assert!(stderr.starts_with(expect["stderr"].as_str().unwrap()), "{id} stderr prefix");
        } else {
            assert_eq!(stderr, expect["stderr"].as_str().unwrap(), "{id} stderr");
        }
    }
}

#[test]
fn noconv_match_ms_and_unmatched_error() {
    let text = fs::read_to_string(tools_dir().join("noconv_tokens.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let e1 = &doc["cases"][0];
    // MATCH_MS=1000: TA buy7 matched signal at d=5650 → unmatched error.
    let gw = FakeNoconvGw::new(&e1["tables"]);
    let mut env = NoconvEnv {
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
        match_ms: 1000.0,
    };
    let code = run_noconv_tokens(&["exp-11111111".to_string()], &mut env);
    assert_eq!(code, 1);
    assert!(
        env.stderr[0].starts_with("TOKENS_FATAL Error: 买信号未匹配：0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2026-01-01T00:00:20.000Z"),
        "{:?}",
        env.stderr
    );
    // MATCH_MS=6000: matches (wideMatched 1).
    let gw2 = FakeNoconvGw::new(&e1["tables"]);
    let mut env2 = NoconvEnv {
        gateway: Box::new(gw2),
        logs: Vec::new(),
        stderr: Vec::new(),
        match_ms: 6000.0,
    };
    let code2 = run_noconv_tokens(&["exp-11111111".to_string()], &mut env2);
    assert_eq!(code2, 0);
    assert!(env2.logs[0].contains("\"wideMatched\":1"), "{:?}", env2.logs);
}


#[test]
fn noconv_two_unmatched_reports_first_buy_and_error_prefix() {
    let text = fs::read_to_string(tools_dir().join("noconv_tokens.json")).unwrap();
    let doc: Value = serde_json::from_str(&text).unwrap();
    let c = doc["cases"].as_array().unwrap().iter()
        .find(|c| c["id"] == "noconv_two_unmatched_first").unwrap();
    let gw = FakeNoconvGw::new(&c["tables"]);
    let mut env = NoconvEnv {
        gateway: Box::new(gw),
        logs: Vec::new(),
        stderr: Vec::new(),
        match_ms: 1000.0,
    };
    let code = run_noconv_tokens(&["exp-11111111".to_string()], &mut env);
    assert_eq!(code, 1);
    assert_eq!(env.logs.len(), 0);
    assert_eq!(env.stderr.len(), 1);
    assert_eq!(
        env.stderr[0],
        "TOKENS_FATAL Error: 买信号未匹配：0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2026-01-01T00:00:00.000Z（该票已执行 BUY 信号 无）"
    );
}
