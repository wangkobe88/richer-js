//! W6 fixture parity (78 cases across 9 recorded HTTP fixture files).
//! Drives the pure `WebApp` pipeline against FakeDb / MemoryFs (zero DB /
//! zero network / zero host paths).

mod support;

use std::path::PathBuf;

use serde_json::Value;

const TOKEN_A: &str = "0x00000000000000000000000000000000000000aa";

fn w6_dir() -> PathBuf {
    support::fixtures_dir_slice("w6")
}

const FILES: &[(&str, usize)] = &[
    ("ticks_holder_price.json", 19),
    ("series_guard_order.json", 5),
    ("token_profiles.json", 10),
    ("rosters_famous.json", 7),
    ("rosters_smart_money.json", 5),
    ("rosters_arb_bot.json", 4),
    ("buy_point_sets.json", 16),
    ("trader_trades.json", 8),
    ("gmgn_profiles.json", 4),
];

#[test]
fn w6_http_fixtures_parity() {
    let dir = w6_dir();
    assert!(dir.is_dir(), "missing W6 fixtures dir {}", dir.display());
    let mut failures = Vec::new();
    let mut total = 0usize;
    for (name, expected_count) in FILES {
        let path = dir.join(name);
        assert!(path.is_file(), "missing {}", path.display());
        let spec = support::load_spec(&path);
        assert_eq!(spec.slice, "w6");
        assert_eq!(
            spec.cases.len(),
            *expected_count,
            "unexpected case count in {name}"
        );
        total += spec.cases.len();
        for case in &spec.cases {
            if case.clock.now_ms <= 0 {
                failures.push(format!("{}: clock missing", case.id));
            }
            if case.expect.db_calls.is_none() && case.expect.db_calls_prefix.is_none() {
                failures.push(format!("{}: db_calls missing", case.id));
            }
            if case.expect.body_sha256.is_none() || case.expect.body_length.is_none() {
                failures.push(format!("{}: strict body hash/length missing", case.id));
            }
            if let Err(err) = support::assert_case(case) {
                failures.push(err);
            }
        }
    }
    assert_eq!(total, 78, "expected 78 W6 HTTP fixture cases");
    assert!(
        failures.is_empty(),
        "W6 parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn w6_fixture_structure_and_anti_examples() {
    let dir = w6_dir();
    let load = |name: &str| -> Value {
        let text = std::fs::read_to_string(dir.join(name)).expect("read");
        serde_json::from_str(&text).expect("parse")
    };
    let find = |doc: &Value, id: &str| -> Value {
        doc["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing case {id}"))
            .clone()
    };

    // Guard order (N4): 505000 > guard before total, exact total breaks first.
    let guard = load("series_guard_order.json");
    let over = find(&guard, "w6-guard-over-500k");
    assert_eq!(over["expect"]["status"], 400);
    assert_eq!(
        over["expect"]["json"]["error"],
        "token ticks 行数超护栏 500000（已拉 505000），拒绝重建"
    );
    assert_eq!(
        over["expect"]["db_calls_prefix"].as_array().unwrap().len(),
        2
    );
    let exact = find(&guard, "w6-guard-reach-total-exact");
    assert_eq!(exact["expect"]["status"], 200);
    assert_eq!(
        exact["expect"]["json"]["meta"],
        serde_json::json!({"totalRows": 500001, "holders": 0})
    );
    let null_count = find(&guard, "w6-guard-count-null");
    assert_eq!(null_count["expect"]["status"], 400);
    let empty = find(&guard, "w6-guard-empty-page");
    assert_eq!(empty["expect"]["status"], 200);
    assert_eq!(empty["expect"]["json"]["meta"]["totalRows"], 0);

    // ticks: withinSeconds issues firstTick query then lte window bound.
    let t = load("ticks_holder_price.json");
    let win = find(&t, "w6-ticks-within-seconds");
    let calls = win["expect"]["db_calls"].as_array().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0]["columns"], "block_time");
    assert_eq!(calls[0]["limit"], 1);
    assert_eq!(win["expect"]["json"]["pagination"]["total"], 3);
    let bad_date = find(&t, "w6-ticks-within-seconds-invalid-date");
    assert_eq!(bad_date["expect"]["status"], 500);
    assert_eq!(bad_date["expect"]["json"]["error"], "Invalid time value");
    assert_eq!(bad_date["expect"]["db_calls"].as_array().unwrap().len(), 1);
    let first_err = find(&t, "w6-ticks-within-seconds-first-error");
    assert_eq!(first_err["expect"]["status"], 200);
    assert_eq!(first_err["expect"]["db_calls"].as_array().unwrap().len(), 2);
    // holder series: tie order stable, dust threshold inclusive, COALESCE, no price filter.
    let holder = find(&t, "w6-holder-series-ok");
    let holders = holder["expect"]["json"]["meta"]["holders"].as_i64().unwrap();
    let points = holder["expect"]["json"]["data"].as_array().unwrap();
    assert_eq!(holders, points.last().unwrap()["holders"].as_i64().unwrap());
    assert!(holder["expect"]["json"]["meta"]["totalRows"].as_i64().unwrap() > 10);
    // price series: '' skipped but counted in totalRows; p=0 kept; no sorting.
    let price = find(&t, "w6-price-series-ok");
    assert_eq!(price["expect"]["json"]["meta"]["totalRows"], 7);
    let ps = price["expect"]["json"]["data"].as_array().unwrap();
    assert_eq!(ps.len(), 4);
    assert_eq!(ps[2]["p"], 0);
    assert_eq!(ps[3]["p"], 0);

    // token profiles: dedupe BEFORE trim + 200 batch.
    let tp = load("token_profiles.json");
    let ok = find(&tp, "w6-profiles-ok");
    assert_eq!(ok["expect"]["json"]["count"], 2);
    let in_filter = &ok["expect"]["db_calls"][0]["filters"][0];
    assert_eq!(in_filter[0], "in");
    let list = in_filter[2].as_array().unwrap();
    assert_eq!(list.len(), 3, "raw dedupe then trim keeps A twice + B");
    assert_eq!(list[0], list[1]);
    let batch = find(&tp, "w6-profiles-batch-200");
    let batch_calls = batch["expect"]["db_calls"].as_array().unwrap();
    assert_eq!(batch_calls.len(), 2);
    assert_eq!(batch_calls[0]["filters"][0][2].as_array().unwrap().len(), 200);
    assert_eq!(batch_calls[1]["filters"][0][2].as_array().unwrap().len(), 1);

    // rosters: synthetic path in missing error; smart-money missing; arb fail-open.
    let famous = load("rosters_famous.json");
    let missing = find(&famous, "w6-famous-missing-roster");
    assert_eq!(missing["expect"]["status"], 500);
    assert_eq!(
        missing["expect"]["json"]["error"],
        "ENOENT: no such file or directory, stat '/fixture-w6/config/rosters/famous-copy-wallets.json'"
    );
    let smart = load("rosters_smart_money.json");
    let sm_missing = find(&smart, "w6-smart-missing");
    assert_eq!(
        sm_missing["expect"]["json"]["data"]["meta"],
        serde_json::json!({"reason": "file_missing"})
    );
    let arb = load("rosters_arb_bot.json");
    let fail_open = find(&arb, "w6-arb-db-error");
    assert_eq!(fail_open["expect"]["status"], 200);
    assert_eq!(
        fail_open["expect"]["json"]["data"]["meta"],
        serde_json::json!({"reason": "load_failed"})
    );
    let paged = find(&arb, "w6-arb-pagination");
    let paged_calls = paged["expect"]["db_calls"].as_array().unwrap();
    assert_eq!(paged_calls.len(), 2);
    assert!(paged_calls[1]["filters"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f[0] == "gt" && f[1] == "address" && f[2] == "a"));

    // buy point sets: companion skip, sort desc, traversal guard, signals merge.
    let bps = load("buy_point_sets.json");
    let list = find(&bps, "w6-bps-list-ok");
    let names: Vec<&str> = list["expect"]["json"]["data"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, vec!["bar-signals", "foo", "b", "a", "c", "corrupt"]);
    let corrupt = &list["expect"]["json"]["data"][5];
    assert_eq!(
        corrupt["error"],
        "解析失败: Unexpected token 'o', \"not-json\" is not valid JSON"
    );
    let traversal = find(&bps, "w6-bps-get-bad-name-traversal");
    assert_eq!(traversal["expect"]["status"], 400);
    assert_eq!(traversal["expect"]["json"]["error"], "set 名非法: ../evil");
    let sig = find(&bps, "w6-bps-get-ok-token-signals");
    assert_eq!(
        sig["expect"]["json"]["data"]["signals"],
        serde_json::json!([{"anchor": "t1"}])
    );
    let no_tok = find(&bps, "w6-bps-get-no-token");
    assert!(no_tok["expect"]["json"]["data"].get("signals").is_none());
    let newline = find(&bps, "w6-bps-get-newline-name");
    assert_eq!(newline["expect"]["status"], 400);

    // trader trades: OQ-5 inline legacy (no EVM validation; block_time desc; 200 batches).
    let tt = load("trader_trades.json");
    let ok = find(&tt, "w6-trader-ok");
    let main_call = &ok["expect"]["db_calls"][0];
    assert_eq!(main_call["table"], "wss_price_ticks");
    let filters = main_call["filters"].as_array().unwrap();
    assert!(filters
        .iter()
        .any(|f| f[0] == "eq" && f[1] == "trader_address" && f[2] == "0x0000000000000000000000000000000000000001"));
    assert!(filters.iter().any(|f| f[0] == "eq" && f[1] == "price_outlier" && f[2] == false));
    assert!(filters
        .iter()
        .any(|f| f[0] == "order" && f[1] == "block_time" && f[2] == "desc"));
    assert_eq!(ok["expect"]["json"]["total"], 4);
    assert_eq!(ok["expect"]["json"]["truncated"], false);
    assert_eq!(ok["expect"]["json"]["tokenSymbols"][TOKEN_A], "AAA");
    assert_eq!(
        ok["expect"]["json"]["tokenClassifications"][TOKEN_A]["maxMcap"],
        "555"
    );
    let no_evm = find(&tt, "w6-trader-no-evm-validation");
    assert_eq!(no_evm["expect"]["status"], 200);
    assert_eq!(no_evm["expect"]["json"]["traderAddress"], "not-an-address");
    let decoded = find(&tt, "w6-trader-encoded-address");
    assert_eq!(decoded["expect"]["json"]["traderAddress"], "0xAB/CD");

    // gmgn U read-only: lowercase filter + db error wrapper.
    let gmgn = load("gmgn_profiles.json");
    let g_ok = find(&gmgn, "w6-gmgn-ok");
    let g_keys: Vec<&str> = g_ok["expect"]["json"]["data"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(g_keys.len(), 2);
    let g_err = find(&gmgn, "w6-gmgn-db-error");
    assert_eq!(g_err["expect"]["status"], 500);
    assert_eq!(
        g_err["expect"]["json"]["error"],
        "画像查询失败: gmgn boom"
    );
}
