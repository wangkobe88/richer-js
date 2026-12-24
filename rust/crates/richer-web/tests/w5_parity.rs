//! W5 fixture parity (223 cases across 7 recorded HTTP fixture files).
//! Drives the pure `WebApp` pipeline against FakeDb (zero DB / zero network).

mod support;

use std::path::PathBuf;

use serde_json::{json, Value};

fn w5_dir() -> PathBuf {
    support::fixtures_dir_slice("w5")
}

const FILES: &[(&str, usize)] = &[
    ("wallets_routes.json", 47),
    ("token_holders_fake_db.json", 20),
    ("add_pump_good.json", 27),
    ("executors_routes.json", 55),
    ("manual_routes.json", 63),
    ("live_wallets.json", 5),
    ("analyze_wallet.json", 6),
];

#[test]
fn w5_http_fixtures_parity() {
    let dir = w5_dir();
    assert!(dir.is_dir(), "missing W5 fixtures dir {}", dir.display());
    let mut failures = Vec::new();
    let mut total = 0usize;
    for (name, expected_count) in FILES {
        let path = dir.join(name);
        assert!(path.is_file(), "missing {}", path.display());
        let spec = support::load_spec(&path);
        assert_eq!(spec.slice, "w5");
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
            if case.expect.db_calls.is_none() {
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
    assert_eq!(total, 223, "expected 223 W5 HTTP fixture cases");
    assert!(
        failures.is_empty(),
        "W5 parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn w5_fixture_structure_and_anti_examples() {
    let dir = w5_dir();
    let load = |name: &str| -> Value {
        let text = std::fs::read_to_string(dir.join(name)).expect("read");
        serde_json::from_str(&text).expect("parse")
    };
    // wallets: DATA wrapping quirk + duplicate outcome + route precedence
    let wallets = load("wallets_routes.json");
    let find = |doc: &Value, id: &str| -> Value {
        doc["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing case {id}"))
            .clone()
    };
    // Duplicate create is HTTP 200 with success:false nested in data.
    let dup = find(&wallets, "w5-wallets-create-duplicate");
    assert_eq!(dup["expect"]["status"], 200);
    assert_eq!(dup["expect"]["json"]["success"], true);
    assert_eq!(dup["expect"]["json"]["data"]["success"], false);
    assert_eq!(dup["expect"]["json"]["data"]["alreadyExists"], true);
    // DELETE /api/wallets/address/not-an-address resolves to the address route (404 钱包不存在).
    let prec = find(&wallets, "w5-wallets-delete-address-precedence");
    assert_eq!(prec["expect"]["status"], 404);
    assert_eq!(prec["expect"]["json"]["error"], "钱包不存在");

    // token holders: experiments.select error swallowed → experiment_name substring fallback
    let holders = load("token_holders_fake_db.json");
    let sub = find(&holders, "w5-holders-get-exp-fallback-substring");
    assert_eq!(
        sub["expect"]["json"]["data"]["snapshots"][0]["experiment_name"],
        "exp-abc1"
    );
    let map_hit = find(&holders, "w5-holders-get-exp-map-hit");
    assert_eq!(
        map_hit["expect"]["json"]["data"]["snapshots"][0]["experiment_name"],
        "Mapped Experiment"
    );

    // add-pump-group: ratio filter and LP exclusion; invalid date → 500 Invalid time value
    let pump = load("add_pump_good.json");
    let bad_date = find(&pump, "w5-pump-add-invalid-date");
    assert_eq!(bad_date["expect"]["status"], 500);
    assert_eq!(bad_date["expect"]["json"]["error"], "Invalid time value");
    let empty = find(&pump, "w5-pump-add-empty-targets");
    assert_eq!(empty["expect"]["json"]["message"], "没有符合条件的新钱包需要添加");
    assert!(empty["expect"]["json"]["data"].get("walletName").is_none());

    // executors: auth_token never returned; plain private key encrypted; linked delete lists experiments
    let exec = load("executors_routes.json");
    let list = find(&exec, "w5-exec-list-ok");
    for row in list["expect"]["json"]["data"].as_array().expect("data") {
        assert!(row.get("auth_token").is_none(), "auth_token leaked in list");
    }
    let enc = find(&exec, "w5-exec-create-ok-plain-key");
    assert_eq!(enc["expect"]["status"], 201);
    let insert_call = &enc["expect"]["db_calls"][0];
    assert_eq!(insert_call["table"], "executors");
    let stored = insert_call["body"][0]["auth_token"].as_str().expect("encrypted");
    assert_ne!(stored, "0x".to_string() + &"ab".repeat(32));
    assert!(enc["expect"]["json"]["data"].get("auth_token").is_none());
    let linked = find(&exec, "w5-exec-delete-linked");
    assert_eq!(linked["expect"]["status"], 400);
    assert_eq!(linked["expect"]["json"]["linked"].as_array().unwrap().len(), 2);

    // live-wallets: dedupe (case-insensitive) + skip executorId + source
    let live = load("live_wallets.json");
    let dedup = find(&live, "w5-live-wallets-dedup-skip");
    let rows = dedup["expect"]["json"]["data"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["experimentId"], "e-newest");
    assert_eq!(rows[0]["source"], "eoa");
    assert_eq!(rows[1]["experimentName"], "Cfg Name");
    assert_eq!(rows[1]["source"], "baw");
    assert_eq!(rows[2]["experimentName"], "Named Exp");
    assert_eq!(rows[3]["experimentName"], "e-fallback-id");

    // manual trades: cards carrier separation (NULL other column)
    let manual = load("manual_routes.json");
    let cards_buy = find(&manual, "w5-manual-post-buy-cards-ok");
    assert_eq!(cards_buy["expect"]["status"], 201);
    let ins = &cards_buy["expect"]["db_calls"][2];
    assert_eq!(ins["table"], "manual_trade_requests");
    assert!(ins["body"]["amount_bnb"].is_null());
    assert!(ins["body"]["sell_pct"].is_null());
    assert_eq!(ins["body"]["cards"], 3);

    // W5-B1 ToPrimitive TypeError cases: JS 500 same message, zero DB before throw.
    let exec = load("executors_routes.json");
    for id in [
        "w5-exec-create-name-tostring",
        "w5-exec-create-address-tostring",
        "w5-exec-create-reserve-tostring",
        "w5-exec-put-name-tostring",
        "w5-exec-put-address-tostring",
        "w5-exec-put-reserve-tostring",
    ] {
        let c = find(&exec, id);
        assert_eq!(c["expect"]["status"], 500, "{id}");
        assert_eq!(
            c["expect"]["json"]["error"],
            "Cannot convert object to primitive value",
            "{id}"
        );
        assert_eq!(c["expect"]["db_calls"].as_array().unwrap().len(), 0, "{id}");
    }
    let manual = load("manual_routes.json");
    for id in [
        "w5-manual-post-token-tostring",
        "w5-manual-amount-tostring",
        "w5-manual-sell-pct-tostring",
        "w5-manual-sell-lock-token-tostring",
        "w5-manual-buy-lock-token-tostring",
    ] {
        let c = find(&manual, id);
        assert_eq!(c["expect"]["status"], 500, "{id}");
        assert_eq!(c["expect"]["json"]["error"], "Cannot convert object to primitive value", "{id}");
        assert_eq!(c["expect"]["db_calls"].as_array().unwrap().len(), 0, "{id}");
    }
    // manual warning status template throws AFTER insert (3 DB calls recorded).
    let status_throw = find(&manual, "w5-manual-post-exp-status-tostring");
    assert_eq!(status_throw["expect"]["status"], 500);
    assert_eq!(status_throw["expect"]["json"]["error"], "Cannot convert object to primitive value");
    assert_eq!(status_throw["expect"]["db_calls"].as_array().unwrap().len(), 3);

    // W5-B2 ±Infinity holder semantics (raw 1e400 JSON).
    let pump = load("add_pump_good.json");
    let neg_inf = find(&pump, "w5-pump-balance-neg-1e400");
    assert_eq!(neg_inf["expect"]["status"], 200);
    assert_eq!(neg_inf["expect"]["json"]["message"], "没有符合条件的新钱包需要添加");
    assert_eq!(neg_inf["expect"]["db_calls"].as_array().unwrap().len(), 0);
    let inf_no_addr = find(&pump, "w5-pump-balance-inf-no-address");
    assert_eq!(inf_no_addr["expect"]["json"]["message"], "成功添加 0 个钱包，跳过 0 个已存在的钱包");
    assert_eq!(inf_no_addr["expect"]["json"]["data"]["walletName"], "流水盘钱包群-20261203");
    let addr_inf = find(&pump, "w5-pump-holder-address-1e400");
    assert_eq!(addr_inf["expect"]["status"], 500);
    assert_eq!(addr_inf["expect"]["json"]["error"], "h.address?.toLowerCase is not a function");
    for id in ["w5-pump-holder-element-1e400", "w5-pump-holder-element-neg-1e400"] {
        let c = find(&pump, id);
        assert_eq!(c["expect"]["status"], 200, "{id}");
        assert_eq!(c["expect"]["json"]["message"], "没有符合条件的新钱包需要添加", "{id}");
    }
    let date_obj = find(&pump, "w5-pump-date-tostring-object");
    assert_eq!(date_obj["expect"]["status"], 500);
    assert_eq!(date_obj["expect"]["json"]["error"], "Cannot convert object to primitive value");
    let date_inf = find(&pump, "w5-pump-date-1e400");
    assert_eq!(date_inf["expect"]["status"], 500);
    assert_eq!(date_inf["expect"]["json"]["error"], "Invalid time value");

    // batch-delete object-with-own-toString: caught per address → notFound, never 500/delete.
    let obj_match = find(&wallets, "w5-wallets-batch-delete-object-matching");
    assert_eq!(obj_match["expect"]["status"], 200);
    assert_eq!(obj_match["expect"]["json"]["data"], json!({"deleted": 0, "notFound": 1}));
    assert_eq!(obj_match["expect"]["db_calls"][0]["filters"][0], json!(["ilike", "address", {"toString": 1}]));

    // token_holders experiment id number + truthy name (JS short-circuit before substring).
    let holders_num = find(&holders, "w5-holders-get-exp-id-number-name-hit");
    assert_eq!(holders_num["expect"]["status"], 200);
    assert_eq!(
        holders_num["expect"]["json"]["data"]["snapshots"][0]["experiment_name"],
        "NumName"
    );
    let holders_num_miss = find(&holders, "w5-holders-get-exp-id-number-no-map");
    assert_eq!(holders_num_miss["expect"]["status"], 500);
    assert_eq!(holders_num_miss["expect"]["json"]["error"], "snapshot.experiment_id.substring is not a function");

    // analyze wallet: N6 order — wallets select happens after tick/token_profile reads;
    // score computed before merge but profile includes merged tags/category.
    let analyze = load("analyze_wallet.json");
    let ok = find(&analyze, "w5-analyze-ok-profile-score-nature");
    let calls = ok["expect"]["db_calls"].as_array().unwrap();
    let tables: Vec<&str> = calls
        .iter()
        .map(|c| c["table"].as_str().unwrap())
        .collect();
    assert_eq!(tables.first().copied(), Some("wss_price_ticks"));
    assert!(tables.contains(&"token_profiles"));
    assert_eq!(tables.last().copied(), Some("wallets"));
    assert_eq!(ok["expect"]["json"]["data"]["profile"]["category"], "dev");
    assert_eq!(ok["expect"]["json"]["data"]["profile"]["tags"][0], "bad_action_by_human");
    assert_eq!(ok["expect"]["json"]["data"]["incremental"]["source"], "realtime");
    assert!(ok["expect"]["json"]["data"]["offline"].is_null());
}
