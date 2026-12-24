//! W5 unit tests: zero network, in-memory FakeDb; locks wallet/holder/executor/
//! manual/live-wallets/analyze-position semantics, DB call shapes, validation
//! order, encryption fail-fast (OQ-16) and N6 scoring order.

use std::sync::Arc;

use serde_json::{json, Value};

use richer_core::time::FixedClock;
use richer_web::app::{WebApp, WebAppState};
use richer_web::config::WebEnv;
use richer_web::crypto::{CryptoService, DeterministicRandom, WebCrypto, MISSING_KEY_ERROR};
use richer_web::db::FakeDb;
use richer_web::fs::{RealFs, WebRoots};
use richer_web::http::Request;
use richer_web::logger::MemoryLogger;
use richer_web::time_fmt::WebClock;

const NOW_MS: i64 = 1_798_156_800_000; // 2026-12-25T00:00:00.000Z
const NOW_ISO: &str = "2026-12-25T00:00:00.000Z";
const W1: &str = "0x0000000000000000000000000000000000000001";
const W2: &str = "0x0000000000000000000000000000000000000002";
const W3: &str = "0x0000000000000000000000000000000000000003";
const LP1: &str = "0x5c952063c7fc8610ffdb798152d69f0b9550762b";
const TOKEN: &str = "0x00000000000000000000000000000000000000aa";
const EXP: &str = "exp-w5-1";
const PK: &str = "0xabababababababababababababababababababababababababababababababab";
const ENC_KEY: &str = "w5-test-encryption-key";

fn env() -> WebEnv {
    WebEnv::from_pairs([
        ("SUPABASE_URL".to_string(), Some("http://127.0.0.1:9".to_string())),
        ("SUPABASE_SERVICE_KEY".to_string(), Some("svc-key".to_string())),
    ])
}

struct Built {
    app: WebApp,
    db: Arc<FakeDb>,
}

fn build_with(
    state: Value,
    errors: Value,
    responses: Option<Value>,
    enc_key: Option<&str>,
) -> Built {
    let clock: Arc<dyn WebClock> = Arc::new(FixedClock::from_i64(NOW_MS));
    let db = Arc::new(
        FakeDb::from_fixture_full(Some(&state), Some(&errors), responses.as_ref()).expect("fake"),
    );
    let crypto: Arc<dyn CryptoService> = Arc::new(WebCrypto::new(
        enc_key.map(str::to_string),
        Some(Arc::new(DeterministicRandom::new())),
    ));
    let st = WebAppState::new(
        clock,
        env(),
        db.clone(),
        Arc::new(RealFs),
        Arc::new(MemoryLogger::new()),
        WebRoots::default_repo_root(),
    )
    .with_crypto(crypto);
    Built {
        app: WebApp::new(st),
        db,
    }
}

fn build(state: Value, errors: Value) -> Built {
    build_with(state, errors, None, None)
}

fn req(method: &str, target: &str, body: Option<Value>) -> Request {
    let mut r = Request::new(method, target);
    if let Some(b) = body {
        let bytes = serde_json::to_vec(&b).expect("json");
        r.set_header("content-type", "application/json");
        r.declared_len = Some(bytes.len());
        r.body = bytes;
    }
    r
}

fn body_json(resp: &richer_web::Response) -> Value {
    serde_json::from_slice(&resp.body).expect("json body")
}

fn calls(db: &FakeDb) -> Vec<Value> {
    db.calls_json()
}

fn wallet_row(id: &str, address: &str) -> Value {
    json!({
        "id": id, "address": address, "chain": "bsc",
        "name": format!("Name {id}"), "category": "pump_group",
        "created_at": "2026-12-01T00:00:00.000Z",
        "updated_at": "2026-12-01T00:00:00.000Z"
    })
}

#[test]
fn wallets_crud_quirk_matrix() {
    // 1. list DB error swallowed → 200 data []
    let b = build(
        json!({"wallets": [wallet_row("w1", W1)]}),
        json!({"wallets.select": {"message": "boom"}}),
    );
    let resp = b.app.handle(req("GET", "/api/wallets", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true, "data": []}));

    // 2. create duplicate: insert error → getWalletByAddress succeeds → nested alreadyExists
    let b = build(
        json!({"wallets": [wallet_row("w1", &W1.to_uppercase().replacen("0X", "0x", 1))]}),
        json!({"wallets.insert": {"message": "duplicate key value violates unique constraint", "code": "23505"}}),
    );
    let resp = b.app.handle(req(
        "POST",
        "/api/wallets",
        Some(json!({"address": W1, "name": "N", "category": "cat"})),
    ));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    assert_eq!(j["success"], true);
    assert_eq!(j["data"]["success"], false);
    assert_eq!(j["data"]["alreadyExists"], true);
    assert_eq!(j["data"]["data"]["id"], "w1");
    let cs = calls(&b.db);
    assert_eq!(cs.len(), 2);
    assert_eq!(cs[0]["table"], "wallets");
    assert_eq!(cs[0]["op"], "insert");
    assert_eq!(cs[0]["columns"], "*");
    assert_eq!(cs[0]["single"], "single");
    assert_eq!(cs[0]["body"]["chain"], "bsc");
    assert_eq!(cs[1]["op"], "select");
    assert_eq!(
        cs[1]["filters"],
        json!([["ilike", "address", W1], ["eq", "chain", "bsc"]])
    );

    // 3. create non-duplicate error: route still 200 with nested {success:false,error}
    let b = build(
        json!({"wallets": []}),
        json!({"wallets.insert": {"message": "insert boom"}}),
    );
    let resp = b.app.handle(req(
        "POST",
        "/api/wallets",
        Some(json!({"address": W1, "name": "", "category": 0})),
    ));
    let j = body_json(&resp);
    assert_eq!(resp.status, 200);
    assert_eq!(
        j,
        json!({"success": true, "data": {"success": false, "error": "insert boom"}})
    );
    // name/category falsy → null
    let cs = calls(&b.db);
    assert_eq!(cs[0]["body"]["name"], Value::Null);
    assert_eq!(cs[0]["body"]["category"], Value::Null);

    // 4. update missing body / errors -> 200 data null
    let b = build(
        json!({"wallets": [wallet_row("w1", W1)]}),
        json!({"wallets.update": {"message": "upd boom"}}),
    );
    let resp = b.app.handle(req(
        "PUT",
        "/api/wallets/w1",
        Some(json!({"name": "X", "category": "dev"})),
    ));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true, "data": null}));
    let cs = calls(&b.db);
    assert_eq!(cs[0]["op"], "update");
    assert_eq!(cs[0]["body"], json!({"name": "X", "category": "dev"}));
    assert_eq!(cs[0]["filters"], json!([["eq", "id", "w1"]]));
    // HTTP no-body PUT -> destructure error 500
    let b = build(json!({"wallets": []}), json!({}));
    let resp = b.app.handle(req("PUT", "/api/wallets/w1", None));
    assert_eq!(resp.status, 500);
    assert_eq!(
        body_json(&resp)["error"],
        "Cannot destructure property 'name' of 'req.body' as it is undefined."
    );

    // 5. batch delete: found+deleted, missing=notFound, delete error counted as neither
    let b = build_with(
        json!({"wallets": [wallet_row("w1", W1), wallet_row("w2", W2), wallet_row("w3", W3)]}),
        json!({"wallets.delete": [null, {"message": "delete boom"}]}),
        None,
        None,
    );
    let resp = b.app.handle(req(
        "POST",
        "/api/wallets/batch-delete",
        Some(json!({"addresses": [W1, "0xmissing", W2]})),
    ));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    assert_eq!(j["message"], "已删除 1 个钱包，1 个未找到");
    assert_eq!(j["data"], json!({"deleted": 1, "notFound": 1}));
    // each address: getWalletByAddress select; delete only for found addresses
    let ops: Vec<(String, String)> = calls(&b.db)
        .into_iter()
        .map(|c| (c["op"].as_str().unwrap().to_string(), c["table"].as_str().unwrap().to_string()))
        .collect();
    assert_eq!(
        ops,
        vec![
            ("select".to_string(), "wallets".to_string()),
            ("delete".to_string(), "wallets".to_string()),
            ("select".to_string(), "wallets".to_string()),
            ("select".to_string(), "wallets".to_string()),
            ("delete".to_string(), "wallets".to_string()),
        ]
    );

    // 6. delete by address: select error → 404; found + delete error → 200
    let b = build(
        json!({"wallets": [wallet_row("w1", W1)]}),
        json!({"wallets.select": {"message": "sel boom"}}),
    );
    let resp = b.app.handle(req("DELETE", &format!("/api/wallets/address/{W1}"), None));
    assert_eq!(resp.status, 404);
    assert_eq!(body_json(&resp), json!({"success": false, "error": "钱包不存在"}));

    let b = build(
        json!({"wallets": [wallet_row("w1", W1)]}),
        json!({"wallets.delete": {"message": "del boom"}}),
    );
    let resp = b.app.handle(req("DELETE", &format!("/api/wallets/address/{W1}"), None));
    assert_eq!(resp.status, 200);
    assert_eq!(
        body_json(&resp),
        json!({"success": true, "message": "钱包已从黑名单中删除"})
    );
    let cs = calls(&b.db);
    assert_eq!(cs[1]["op"], "delete");
    // delete by address uses ilike only (no chain filter)
    assert_eq!(cs[1]["filters"], json!([["ilike", "address", W1]]));

    // 7. delete by id: always success:true even on error
    let b = build(
        json!({"wallets": []}),
        json!({"wallets.delete": {"message": "del boom"}}),
    );
    let resp = b.app.handle(req("DELETE", "/api/wallets/w1", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true}));

    // 8. add-single default name/category, existing check ilike, insert body
    let b = build(json!({"wallets": []}), json!({}));
    let resp = b.app.handle(req("POST", "/api/wallets/add-single", Some(json!({"address": W1}))));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    assert_eq!(j["message"], "钱包已添加");
    let cs = calls(&b.db);
    assert_eq!(cs[0]["op"], "select");
    assert_eq!(cs[1]["op"], "insert");
    assert_eq!(cs[1]["body"]["name"], "流水盘钱包");
    assert_eq!(cs[1]["body"]["category"], "pump_group");

    // 9. add-single insert failure fallback message when error empty
    let b = build(
        json!({"wallets": []}),
        json!({"wallets.insert": {"message": ""}}),
    );
    let resp = b.app.handle(req("POST", "/api/wallets/add-single", Some(json!({"address": W1}))));
    assert_eq!(resp.status, 500);
    assert_eq!(
        body_json(&resp),
        json!({"success": false, "error": "创建钱包失败"})
    );

    // 10. wallets detail: exact eq, limit 1, errors 500
    let b = build(
        json!({"wallets": [wallet_row("w1", W1)]}),
        json!({"wallets.select": {"message": "sel boom"}}),
    );
    let resp = b.app.handle(req("GET", &format!("/api/wallets/{W1}"), None));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], "sel boom");
    let b = build(json!({"wallets": [wallet_row("w1", W1)]}), json!({}));
    let resp = b.app.handle(req("GET", &format!("/api/wallets/{W1}"), None));
    assert_eq!(body_json(&resp)["data"]["address"], W1);
    let cs = calls(&b.db);
    assert_eq!(
        cs[0],
        json!({
            "table": "wallets", "op": "select",
            "columns": "address, name, category, chain",
            "filters": [["eq", "address", W1]],
            "limit": 1, "body": null
        })
    );
}

#[test]
fn token_holders_merge_and_pagination() {
    let holder_data = json!({"holders": [
        {"address": W1, "holder": W1, "balance_ratio": 0.5, "balance_usd": 10, "main_coin_balance": "2"},
        {"address": W2, "holder": "H2"},
        {"holder": W3}
    ]});
    let b = build(
        json!({
            "token_holders": [
                {"id": 2, "token_address": TOKEN, "experiment_id": "exp-abcdefghij",
                 "holder_data": holder_data, "snapshot_id": "s2",
                 "checked_at": "2026-12-24T02:00:00.000Z", "created_at": "2026-12-24T02:00:00.000Z"},
                {"id": 1, "token_address": TOKEN, "experiment_id": null,
                 "holder_data": {"holders": []}, "snapshot_id": null,
                 "checked_at": "2026-12-24T01:00:00.000Z", "created_at": "2026-12-24T01:00:00.000Z"}
            ],
            "experiment_tokens": [{"token_address": TOKEN, "raw_api_data": "{\"creator_address\":\"0xCREATOR\"}"}],
            "wallets": [
                {"address": W1.to_uppercase().replacen("0X", "0x", 1), "category": "dev", "name": "Dev"},
                {"address": W2, "category": "negative_holder", "name": "Neg"},
            ]
        }),
        json!({"experiments.select": {"message": "column experiments.name does not exist", "code": "42703"}}),
    );
    let resp = b.app.handle(req("GET", &format!("/api/token-holders/{TOKEN}"), None));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    let data = &j["data"];
    assert_eq!(data["token_address"], TOKEN);
    assert_eq!(data["creator_address"], "0xCREATOR");
    assert_eq!(data["stats"]["total_snapshots"], 2);
    assert_eq!(data["stats"]["total_holders"], 3);
    assert_eq!(data["stats"]["blacklisted_holders"], 2);
    let s2 = &data["snapshots"][0];
    assert_eq!(s2["experiment_name"], "exp-abcd");
    assert_eq!(s2["holders_count"], 3);
    assert_eq!(s2["blacklisted_count"], 2);
    assert_eq!(s2["holders"][0]["address"], W1);
    assert_eq!(s2["holders"][0]["category"], "dev");
    assert_eq!(s2["holders"][0]["wallet_name"], "Dev");
    assert_eq!(s2["holders"][1]["balance_ratio"], "");
    assert_eq!(s2["holders"][1]["category"], "negative_holder");
    assert_eq!(s2["holders"][2]["address"], W3);
    assert_eq!(s2["holders"][2]["holder"], W3);
    assert_eq!(s2["holders"][2]["category"], Value::Null);
    assert_eq!(s2["holders"][2]["wallet_name"], "");
    let s1 = &data["snapshots"][1];
    assert_eq!(s1["experiment_name"], "收集阶段");
    // DB call shapes: snapshots, creator, experiments (error swallowed), wallets
    let cs = calls(&b.db);
    assert_eq!(cs[0]["table"], "token_holders");
    assert_eq!(cs[0]["columns"], "id, token_address, experiment_id, holder_data, snapshot_id, checked_at, created_at");
    assert_eq!(cs[0]["filters"], json!([["eq", "token_address", TOKEN], ["order", "checked_at", "desc"]]));
    assert_eq!(cs[1]["table"], "experiment_tokens");
    assert_eq!(cs[1]["columns"], "raw_api_data");
    assert_eq!(cs[1]["single"], "maybeSingle");
    assert_eq!(cs[2]["table"], "experiments");
    assert_eq!(cs[2]["columns"], "id, name");
    assert_eq!(cs[2]["filters"], json!([["in", "id", ["exp-abcdefghij"]]]));
    assert_eq!(cs[3]["table"], "wallets");
    assert_eq!(cs[3]["columns"], "address, category, name");
    assert_eq!(cs[3]["filters"], json!([["in", "address", [W1, W2]]]));

    // Pagination: 1000 first page + 2 second page; dedupe first-seen order.
    let mut rows = Vec::new();
    for i in 0..1002 {
        rows.push(json!({
            "token_address": if i < 1000 { format!("0xt{i:03}") } else if i == 1000 { "0xt000".to_string() } else { "0xt999".to_string() },
            "checked_at": format!("2026-12-24T00:{:02}:{:02}.000Z", i / 60, i % 60),
            "experiment_id": if i % 2 == 0 { "e1" } else { "e2" },
        }));
    }
    let b = build(json!({"token_holders": rows}), json!({}));
    let resp = b.app.handle(req("GET", "/api/token-holders", None));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    assert_eq!(j["data"].as_array().unwrap().len(), 1000);
    let cs = calls(&b.db);
    assert_eq!(cs.len(), 2);
    assert_eq!(cs[0]["range"], json!([0, 999]));
    assert_eq!(cs[1]["range"], json!([1000, 1999]));
    assert_eq!(cs[0]["filters"], json!([["order", "checked_at", "desc"]]));
    // experiment filter
    let b = build(
        json!({"token_holders": [
            {"token_address": "0xaa", "experiment_id": "e1", "checked_at": "2026-12-24T01:00:00.000Z"},
            {"token_address": "0xbb", "experiment_id": "e2", "checked_at": "2026-12-24T02:00:00.000Z"},
        ]}),
        json!({}),
    );
    let resp = b.app.handle(req("GET", "/api/token-holders?experiment=e1", None));
    assert_eq!(body_json(&resp)["data"], json!(["0xaa"]));
    let cs = calls(&b.db);
    assert_eq!(cs[0]["filters"], json!([["eq", "experiment_id", "e1"], ["order", "checked_at", "desc"]]));

    // Snapshot query error → 500 查询快照失败: ...
    let b = build(
        json!({"token_holders": []}),
        json!({"token_holders.select": {"message": "snap boom"}}),
    );
    let resp = b.app.handle(req("GET", &format!("/api/token-holders/{TOKEN}"), None));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], "查询快照失败: snap boom");
}

#[test]
fn add_pump_group_filter_and_bulk_insert() {
    let holders = json!([
        {"address": W1, "balance_ratio": "0.1%"},
        {"address": W2, "balance_ratio": "0.05%"},
        {"address": W3, "balance_ratio": " 2 % "},
        {"address": LP1.to_uppercase(), "balance_ratio": 90},
        {"address": "0x1111111111111111111111111111111111111111", "balance_ratio": null},
        {"address": "0x2222222222222222222222222222222222222222"},
        {"address": "0x3333333333333333333333333333333333333333", "balance_ratio": "abc"},
        {"address": "0x4444444444444444444444444444444444444444", "balance_ratio": "50%%"},
        {"address": "", "balance_ratio": "90%"},
        {"balance_ratio": 0.9},
        {"address": "0x5555555555555555555555555555555555555555", "balance_ratio": -1},
    ]);
    let b = build(json!({"wallets": []}), json!({}));
    let resp = b.app.handle(req(
        "POST",
        "/api/token-holders/add-pump-group",
        Some(json!({"holders": holders, "snapshotDate": "2026-12-01T10:00:00.000Z"})),
    ));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    assert_eq!(j["success"], true);
    assert_eq!(j["message"], "成功添加 5 个钱包，跳过 0 个已存在的钱包");
    assert_eq!(j["data"]["success"], 5);
    assert_eq!(j["data"]["skipped"], 0);
    assert_eq!(j["data"]["walletName"], "流水盘钱包群-20261201");
    assert_eq!(j["data"]["skippedWallets"], json!([]));
    let addrs: Vec<String> = calls(&b.db)
        .into_iter()
        .filter(|c| c["op"] == "insert")
        .map(|c| c["body"]["address"].as_str().unwrap().to_string())
        .collect();
    // kept targetWallets: W1, W3, 0x111..., 0x222..., 0x444... (+ empty address
    // and missing-address entries kept by filter but skipped by bulkCreateWallets).
    assert_eq!(
        addrs,
        vec![
            W1.to_string(),
            W3.to_string(),
            "0x1111111111111111111111111111111111111111".to_string(),
            "0x2222222222222222222222222222222222222222".to_string(),
            "0x4444444444444444444444444444444444444444".to_string(),
        ]
    );
    // bulk insert bodies carry shared wallet name + pump_group category
    let insert_objs: Vec<Value> = calls(&b.db)
        .into_iter()
        .filter(|c| c["op"] == "insert")
        .map(|c| c["body"].clone())
        .collect();
    for body in &insert_objs {
        assert_eq!(body["name"], "流水盘钱包群-20261201");
        assert_eq!(body["category"], "pump_group");
        // bulkCreateWallets sends insert(w) object (columns '*' via .select());
        // chain is not sent by the route (defaults on DB side).
        assert!(body.get("chain").is_none());
    }

    // empty targets → no walletName / skippedWallets
    let b = build(json!({"wallets": []}), json!({}));
    let resp = b.app.handle(req(
        "POST",
        "/api/token-holders/add-pump-group",
        Some(json!({"holders": [{"address": LP1, "balance_ratio": 99}]})),
    ));
    assert_eq!(
        body_json(&resp),
        json!({"success": true, "message": "没有符合条件的新钱包需要添加",
               "data": {"success": 0, "skipped": 0, "wallets": []}})
    );

    // invalid snapshotDate → 500 Invalid time value
    let b = build(json!({"wallets": []}), json!({}));
    let resp = b.app.handle(req(
        "POST",
        "/api/token-holders/add-pump-group",
        Some(json!({"holders": [{"address": W1}], "snapshotDate": "not-a-date"})),
    ));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp), json!({"success": false, "error": "Invalid time value"}));

    // default date from injected clock (falsy snapshotDate 0/empty)
    let b = build(json!({"wallets": []}), json!({}));
    let resp = b.app.handle(req(
        "POST",
        "/api/token-holders/add-pump-group",
        Some(json!({"holders": [{"address": W1}], "snapshotDate": 0})),
    ));
    assert_eq!(body_json(&resp)["data"]["walletName"], "流水盘钱包群-20261225");
    assert_eq!(NOW_ISO, "2026-12-25T00:00:00.000Z");

    // mixed dup / error bulk insert
    let b = build_with(
        json!({"wallets": []}),
        json!({"wallets.insert": [
            null,
            {"message": "duplicate key value violates unique constraint", "code": "23505"},
            {"message": "insert boom"}
        ]}),
        None,
        None,
    );
    let resp = b.app.handle(req(
        "POST",
        "/api/token-holders/add-good-holders",
        Some(json!({"holders": [{"address": W1}, {"address": W2}, {"address": W3}],
                    "snapshotDate": "2026-12-03T05:06:07.000Z"})),
    ));
    let j = body_json(&resp);
    assert_eq!(j["message"], "成功添加 1 个好持有者，跳过 1 个已存在的钱包");
    assert_eq!(j["data"]["success"], 1);
    assert_eq!(j["data"]["skipped"], 1);
    assert_eq!(j["data"]["walletName"], "好持有者-20261203");
    assert_eq!(
        j["data"]["skippedWallets"],
        json!([{"address": W2, "existingCategory": "duplicate"}])
    );
    assert_eq!(j["data"]["wallets"][0]["address"], W1);
}

#[test]
fn executors_routes_matrix() {
    // 1. OQ-16: missing ENCRYPTION_KEY fails fast on plain private key (zero DB write)
    let b = build(json!({"executors": []}), json!({}));
    let resp = b.app.handle(req(
        "POST",
        "/api/executors",
        Some(json!({"name": "N", "address": W1, "auth_token": PK})),
    ));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], MISSING_KEY_ERROR);
    assert!(calls(&b.db).is_empty(), "encrypt failure must precede insert");

    // Ciphertext passthrough works without key; SAFE_COLUMNS; default reserve 0.01
    let b = build(json!({"executors": []}), json!({}));
    let resp = b.app.handle(req(
        "POST",
        "/api/executors",
        Some(json!({"name": "  Named  ", "address": W1, "auth_token": "cipher-v1"})),
    ));
    assert_eq!(resp.status, 201);
    let j = body_json(&resp);
    assert!(j["data"].get("auth_token").is_none());
    assert_eq!(j["data"]["name"], "Named");
    let cs = calls(&b.db);
    assert_eq!(cs[0]["columns"], "id, name, address, blockchain, reserve_native, created_at, updated_at");
    assert_eq!(cs[0]["single"], "single");
    assert_eq!(cs[0]["body"][0]["reserve_native"], 0.01);
    assert_eq!(cs[0]["body"][0]["blockchain"], "bsc");
    assert_eq!(cs[0]["body"][0]["auth_token"], "cipher-v1");

    // 2. Deterministic encryption round-trip with fixed key
    let crypto = WebCrypto::new(
        Some(ENC_KEY.to_string()),
        Some(Arc::new(DeterministicRandom::new())),
    );
    let b = build_with(json!({"executors": []}), json!({}), None, Some(ENC_KEY));
    let resp = b.app.handle(req(
        "POST",
        "/api/executors",
        Some(json!({"name": "N", "address": W1, "auth_token": PK})),
    ));
    assert_eq!(resp.status, 201);
    let stored = calls(&b.db)[0]["body"][0]["auth_token"].as_str().unwrap().to_string();
    assert_ne!(stored, PK);
    assert_eq!(crypto.decrypt(&stored).unwrap(), PK);

    // 3. Validation order: name → address → auth_token → reserve_native
    let b = build(json!({"executors": []}), json!({}));
    let resp = b.app.handle(req("POST", "/api/executors", Some(json!({"address": "bad", "auth_token": 1, "reserve_native": -1}))));
    assert_eq!(body_json(&resp)["error"], "name 必填");
    assert_eq!(resp.status, 400);
    let resp = b.app.handle(req("POST", "/api/executors", Some(json!({"name": "N", "address": format!("0x{}", "g".repeat(40)), "auth_token": 1, "reserve_native": -1}))));
    assert_eq!(body_json(&resp)["error"], "address 必须是 EVM 地址（0x + 40 hex）");
    let resp = b.app.handle(req("POST", "/api/executors", Some(json!({"name": "N", "address": W1, "auth_token": 1, "reserve_native": -1}))));
    assert_eq!(body_json(&resp)["error"], "auth_token 必填（明文私钥或密文）");
    let resp = b.app.handle(req("POST", "/api/executors", Some(json!({"name": "N", "address": W1, "auth_token": "c", "reserve_native": "abc"}))));
    assert_eq!(body_json(&resp)["error"], "reserve_native 必须为非负数（BNB）");
    assert!(calls(&b.db).is_empty());

    // 4. PUT: auth_token empty/null ignored; explicit name ''/null semantics; updated_at
    let b = build_with(
        json!({"executors": [{
            "id": "ex1", "name": "Main", "address": W1, "auth_token": "old", "blockchain": "bsc",
            "reserve_native": 0.01, "created_at": "2026-12-01T00:00:00.000Z", "updated_at": "2026-12-01T00:00:00.000Z"
        }]}),
        json!({}),
        None,
        Some(ENC_KEY),
    );
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"name": "Renamed", "auth_token": ""}))));
    assert_eq!(resp.status, 200);
    let cs = calls(&b.db);
    assert_eq!(cs[0]["body"], json!({"name": "Renamed", "updated_at": NOW_ISO}));
    // empty patch → 400
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"name": null, "auth_token": ""}))));
    assert_eq!(resp.status, 400);
    assert_eq!(body_json(&resp)["error"], "无可更新字段");
    // empty name string is still provided (patch name "")
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"name": "   "}))));
    assert_eq!(resp.status, 200);
    let cs = calls(&b.db);
    let last = cs.last().unwrap();
    assert_eq!(last["body"], json!({"name": "", "updated_at": NOW_ISO}));
    // auth_token plain key encrypted; missing key fails before update
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"auth_token": PK}))));
    assert_eq!(resp.status, 200);
    let cs = calls(&b.db);
    let stored = cs.last().unwrap()["body"]["auth_token"].as_str().unwrap().to_string();
    let crypto = WebCrypto::new(Some(ENC_KEY.to_string()), Some(Arc::new(DeterministicRandom::new())));
    // deterministic random resets per request in Rust? Same WebCrypto instance inside app keeps counter,
    // so just assert decrypt round-trip.
    assert_eq!(crypto.decrypt(&stored).unwrap(), PK);

    let b = build_with(json!({"executors": []}), json!({}), None, None);
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"auth_token": PK}))));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], MISSING_KEY_ERROR);
    assert!(calls(&b.db).is_empty());

    // invalid address / reserve checks & 23505 / 404 / 500
    let b = build(json!({"executors": []}), json!({}));
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"address": " 0x1"}))));
    assert_eq!(resp.status, 400);
    assert_eq!(body_json(&resp)["error"], "address 必须是 EVM 地址（0x + 40 hex）");
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"reserve_native": -1}))));
    assert_eq!(body_json(&resp)["error"], "reserve_native 必须为非负数（BNB）");

    let b = build(
        json!({"executors": []}),
        json!({"executors.update": {"message": "dup", "code": "23505"}}),
    );
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"address": W2}))));
    assert_eq!(resp.status, 400);
    assert_eq!(body_json(&resp)["error"], format!("该地址已存在执行器: {W2}"));
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"name": "x"}))));
    assert_eq!(body_json(&resp)["error"], "该地址已存在执行器: undefined");

    let b = build(json!({"executors": []}), json!({}));
    let resp = b.app.handle(req("PUT", "/api/executors/missing", Some(json!({"name": "x"}))));
    assert_eq!(resp.status, 404);
    assert_eq!(body_json(&resp)["error"], "执行器不存在: missing");

    let b = build(
        json!({"executors": []}),
        json!({"executors.update": {"message": "upd boom"}}),
    );
    let resp = b.app.handle(req("PUT", "/api/executors/ex1", Some(json!({"name": "x"}))));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], "upd boom");

    // 5. DELETE: linked (strict ===) blocks delete and returns linked; non-linked deletes
    let b = build(
        json!({"experiments": [
            {"id": "e1", "experiment_name": "Live One", "trading_mode": "live", "config": {"wallet": {"executorId": "ex1"}}},
            {"id": "e2", "experiment_name": null, "trading_mode": "live", "config": {"wallet": {"executorId": "ex1"}}},
            {"id": "e3", "experiment_name": "V", "trading_mode": "virtual", "config": {"wallet": {"executorId": "ex1"}}},
            {"id": "e4", "experiment_name": "N", "trading_mode": "live", "config": {"wallet": {"executorId": 1}}},
            {"id": "e5", "experiment_name": "NullCfg", "trading_mode": "live", "config": null},
            {"id": "e6", "experiment_name": "StrCfg", "trading_mode": "live", "config": "x"}
        ], "executors": []}),
        json!({}),
    );
    let resp = b.app.handle(req("DELETE", "/api/executors/ex1", None));
    assert_eq!(resp.status, 400);
    let j = body_json(&resp);
    assert_eq!(
        j["error"],
        "该执行器关联了 2 个 live 实验，请先解除关联（实验: Live One, e2）"
    );
    assert_eq!(
        j["linked"],
        json!([{"id": "e1", "name": "Live One"}, {"id": "e2", "name": null}])
    );
    let cs = calls(&b.db);
    assert_eq!(cs.len(), 1, "linked remove must not issue delete");
    assert_eq!(cs[0]["columns"], "id, experiment_name, config");
    assert_eq!(cs[0]["filters"], json!([["eq", "trading_mode", "live"]]));

    let b = build(json!({"experiments": [], "executors": []}), json!({}));
    let resp = b.app.handle(req("DELETE", "/api/executors/ex1", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true}));
    let cs = calls(&b.db);
    assert_eq!(cs[1]["op"], "delete");
    assert_eq!(cs[1]["filters"], json!([["eq", "id", "ex1"]]));

    // 6. GET list/get
    let b = build(
        json!({"executors": [{"id": "ex1", "name": "A", "address": W1, "auth_token": "secret", "blockchain": "bsc",
                              "reserve_native": 0.01, "created_at": "2026-12-01T00:00:00.000Z",
                              "updated_at": "2026-12-01T00:00:00.000Z"}]}),
        json!({}),
    );
    let resp = b.app.handle(req("GET", "/api/executors", None));
    assert_eq!(resp.status, 200);
    assert!(body_json(&resp)["data"][0].get("auth_token").is_none());
    let resp = b.app.handle(req("GET", "/api/executors/nope", None));
    assert_eq!(resp.status, 404);
    assert_eq!(body_json(&resp), json!({"success": false, "error": "执行器不存在"}));
}

#[test]
fn manual_trades_routes_matrix() {
    let exp = json!({"id": EXP, "experiment_name": "Manual Exp", "trading_mode": "virtual", "status": "running"});
    let et = json!({"id": "et1", "experiment_id": EXP, "token_address": TOKEN,
                    "manual_sell_locked": false, "manual_buy_locked": false});
    let state = json!({
        "experiments": [exp],
        "experiment_tokens": [et],
        "manual_trade_requests": []
    });

    // 1. Validation ordering & coercion
    let b = build(state.clone(), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"), Some(json!({"direction": "buy"}))));
    assert_eq!(body_json(&resp)["error"], "tokenAddress 必须是 EVM 地址（0x + 40 hex）");
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"), Some(json!({"tokenAddress": TOKEN, "direction": "x"}))));
    assert_eq!(body_json(&resp)["error"], "direction 必须是 'buy' 或 'sell'");
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"), Some(json!({"tokenAddress": TOKEN, "direction": "buy", "cards": 1.5}))));
    assert_eq!(body_json(&resp)["error"], "cards 必须是 [1, 1000] 整数（按卡张数）");
    assert!(calls(&b.db).is_empty(), "validation failures must not touch DB");

    // buy amount coercion (string / true)
    let b = build(state.clone(), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": "0.75"}))));
    assert_eq!(resp.status, 201);
    let cs = calls(&b.db);
    assert_eq!(cs[2]["table"], "manual_trade_requests");
    assert_eq!(cs[2]["body"], json!({
        "experiment_id": EXP, "token_address": TOKEN, "direction": "buy",
        "amount_bnb": 0.75, "sell_pct": null, "cards": null, "status": "pending"
    }));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": true}))));
    assert_eq!(resp.status, 201);
    let cs = calls(&b.db);
    assert_eq!(cs.last().unwrap()["body"]["amount_bnb"], 1);

    // sell defaults: full (sell_pct = 1, amount_bnb null)
    let b = build(state.clone(), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "sell"}))));
    assert_eq!(resp.status, 201);
    let cs = calls(&b.db);
    assert_eq!(cs[2]["body"], json!({
        "experiment_id": EXP, "token_address": TOKEN, "direction": "sell",
        "amount_bnb": null, "sell_pct": 1, "cards": null, "status": "pending"
    }));

    // cards sell: sell_pct null; cards buy: amount_bnb null
    let b = build(state.clone(), json!({}));
    let _ = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "sell", "cards": 2}))));
    let cs = calls(&b.db);
    assert_eq!(cs[2]["body"]["sell_pct"], Value::Null);
    assert_eq!(cs[2]["body"]["cards"], 2);
    let b = build(state.clone(), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "cards": 2}))));
    assert_eq!(resp.status, 201);
    let cs = calls(&b.db);
    assert_eq!(cs[2]["body"]["amount_bnb"], Value::Null);
    assert_eq!(cs[2]["body"]["cards"], 2);
    assert_eq!(cs[2]["columns"], "id, status, requested_at, cards");
    assert_eq!(cs[2]["single"], "single");
    // warning null when running
    assert_eq!(body_json(&resp)["warning"], Value::Null);

    // warning for non-running
    let b = build(json!({"experiments": [json!({"id": EXP, "trading_mode": "virtual", "status": "stopped"})],
                         "experiment_tokens": [et], "manual_trade_requests": []}), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "sell"}))));
    assert_eq!(
        body_json(&resp)["warning"],
        "实验当前状态 stopped（非 running）：命令将滞留 pending，实验启动后 10min 内消费或过期"
    );
    // status null warning renders "null"
    let b = build(json!({"experiments": [json!({"id": EXP, "trading_mode": "virtual", "status": null})],
                         "experiment_tokens": [et], "manual_trade_requests": []}), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "sell"}))));
    assert!(body_json(&resp)["warning"].as_str().unwrap().contains("实验当前状态 null（非 running）"));

    // backtest reject / missing experiment 404 (including query error) / token not in pool / count error / insert error
    let b = build(json!({"experiments": [json!({"id": EXP, "trading_mode": "backtest", "status": "stopped"})]}), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 1}))));
    assert_eq!(resp.status, 400);
    assert_eq!(body_json(&resp)["error"], "手工交易不支持 backtest 实验（当前 backtest）——无实验进程消费者，命令将永久滞留");
    let b = build(json!({"experiments": []}), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 1}))));
    assert_eq!(resp.status, 404);
    assert_eq!(body_json(&resp)["error"], "实验不存在");
    let b = build(json!({"experiments": []}), json!({"experiments.select": {"message": "boom"}}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 1}))));
    assert_eq!(resp.status, 404);
    let b = build(json!({"experiments": [exp], "experiment_tokens": []}), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 1}))));
    assert_eq!(resp.status, 400);
    assert_eq!(body_json(&resp)["error"], "token 不在本实验代币池（引擎未发现过该票），拒绝落命令");
    let b = build(json!({"experiments": [exp], "experiment_tokens": [et]}),
        json!({"experiment_tokens.count_head": {"message": "cnt boom"}}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 1}))));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], "cnt boom");
    let b = build(json!({"experiments": [exp], "experiment_tokens": [et]}),
        json!({"manual_trade_requests.insert": {"message": "ins boom"}}));
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade"),
        Some(json!({"tokenAddress": TOKEN, "direction": "buy", "amountBnb": 1}))));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], "ins boom");

    // 2. GET manual-trades query shape
    let b = build(json!({"manual_trade_requests": []}), json!({}));
    let resp = b.app.handle(req("GET", &format!("/api/experiment/{EXP}/manual-trades"), None));
    assert_eq!(resp.status, 200);
    let cs = calls(&b.db);
    assert_eq!(cs[0]["columns"], "id, token_address, direction, amount_bnb, sell_pct, cards, status, requested_by, requested_at, executed_at, result, error");
    assert_eq!(cs[0]["filters"], json!([["eq", "experiment_id", EXP], ["order", "requested_at", "desc"]]));
    assert_eq!(cs[0]["limit"], 50);

    // 3. locks: buy/sell messages, update column, select columns
    for (suffix, col, msg_true, msg_false) in [
        ("sell", "manual_sell_locked",
         // messages differ only on wrong type (we test wrong-type message below)
         "", ""),
        ("buy", "manual_buy_locked", "", ""),
    ] {
        let b = build(state.clone(), json!({}));
        let resp = b.app.handle(req("PUT", &format!("/api/experiment/{EXP}/manual-{suffix}-lock"),
            Some(json!({"tokenAddress": TOKEN, "locked": "true"}))));
        assert_eq!(resp.status, 400);
        let expected = if suffix == "sell" {
            "locked 必须是 boolean（true=停止卖出 / false=恢复卖出）"
        } else {
            "locked 必须是 boolean（true=禁止买入 / false=恢复买入）"
        };
        assert_eq!(body_json(&resp)["error"], expected);
        let _ = (col, msg_true, msg_false);
        let resp = b.app.handle(req("PUT", &format!("/api/experiment/{EXP}/manual-{suffix}-lock"),
            Some(json!({"tokenAddress": TOKEN, "locked": true}))));
        assert_eq!(resp.status, 200);
        let j = body_json(&resp);
        assert_eq!(j["data"][col], true);
        let cs = calls(&b.db);
        assert_eq!(cs[0]["op"], "count_head");
        assert_eq!(cs[0]["columns"], "id");
        assert_eq!(cs[0]["filters"], json!([["eq", "experiment_id", EXP], ["eq", "token_address", TOKEN]]));
        assert_eq!(cs[1]["op"], "update");
        assert_eq!(cs[1]["body"], json!({col: true}));
        assert_eq!(cs[1]["columns"], format!("token_address, {col}"));
        assert_eq!(cs[1]["single"], "single");
        // not in pool
        let b = build(json!({"experiment_tokens": []}), json!({}));
        let resp = b.app.handle(req("PUT", &format!("/api/experiment/{EXP}/manual-{suffix}-lock"),
            Some(json!({"tokenAddress": TOKEN, "locked": false}))));
        assert_eq!(resp.status, 400);
        assert_eq!(body_json(&resp)["error"], "token 不在本实验代币池，拒绝写锁");
        // update error
        let b = build(state.clone(), json!({"experiment_tokens.update": {"message": "upd boom"}}));
        let resp = b.app.handle(req("PUT", &format!("/api/experiment/{EXP}/manual-{suffix}-lock"),
            Some(json!({"tokenAddress": TOKEN, "locked": false}))));
        assert_eq!(resp.status, 500);
        assert_eq!(body_json(&resp)["error"], "upd boom");
    }
}

#[test]
fn live_wallets_dedup_and_fallback() {
    let mk = |id: &str, created: &str, over: Value| -> Value {
        let mut base = json!({
            "id": id, "experiment_name": null, "status": "stopped", "trading_mode": "live",
            "config": {}, "created_at": created, "updated_at": created
        });
        for (k, v) in over.as_object().unwrap() {
            base[k] = v.clone();
        }
        base
    };
    let b = build(
        json!({"experiments": [
            mk("e1", "2026-12-10T00:00:00.000Z", json!({
                "experiment_name": "Newest",
                "config": {"wallet": {"address": "0xAbCdEf0123456789abcdef0123456789AbCdEf01", "privateKey": "enc"}}
            })),
            mk("e2", "2026-12-09T00:00:00.000Z", json!({
                "experiment_name": "Dup",
                "config": {"name": "cfg", "wallet": {"address": "0xabcdef0123456789abcdef0123456789abcdef01", "privateKey": "enc"}}
            })),
            mk("e3", "2026-12-08T00:00:00.000Z", json!({
                "config": {"name": "Cfg Name", "wallet": {"address": W1, "executorId": ""}}
            })),
            mk("e4", "2026-12-07T00:00:00.000Z", json!({
                "config": {"wallet": {"address": W2, "executorId": "ex1"}}
            })),
            mk("e5", "2026-12-06T00:00:00.000Z", json!({
                "config": {"wallet": "not-obj"}
            })),
            mk("e6", "2026-12-05T00:00:00.000Z", json!({
                "experiment_name": "Named", "config": {"name": "lower", "wallet": {"address": W3, "privateKey": "pk"}}
            })),
            mk("e7", "2026-12-04T00:00:00.000Z", json!({
                "experiment_name": "", "config": {"wallet": {"address": "0x1234567890abcdef1234567890abcdef12345678"}}
            })),
            mk("e8", "2026-12-03T00:00:00.000Z", json!({
                "trading_mode": "virtual",
                "config": {"wallet": {"address": "0x9999999999999999999999999999999999999999"}}
            }))
        ]}),
        json!({}),
    );
    let resp = b.app.handle(req("GET", "/api/live-wallets", None));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    let rows = j["data"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0], json!({"experimentId": "e1", "experimentName": "Newest",
        "address": "0xAbCdEf0123456789abcdef0123456789AbCdEf01", "source": "eoa"}));
    assert_eq!(rows[1], json!({"experimentId": "e3", "experimentName": "Cfg Name",
        "address": W1, "source": "baw"}));
    assert_eq!(rows[2]["experimentName"], "Named");
    assert_eq!(rows[2]["source"], "eoa");
    assert_eq!(rows[3]["experimentName"], "e7");
    assert_eq!(rows[3]["source"], "baw");
    let cs = calls(&b.db);
    assert_eq!(cs[0]["table"], "experiments");
    assert_eq!(cs[0]["op"], "select");
    assert_eq!(cs[0]["columns"], "*");
    assert_eq!(cs[0]["filters"], json!([
        ["order", "created_at", "desc"],
        ["order", "id", "asc"],
        ["eq", "trading_mode", "live"]
    ]));
    assert_eq!(cs[0]["limit"], 200);

    // DB error → [] (ExperimentFactory.list catch)
    let b = build(json!({"experiments": []}), json!({"experiments.select": {"message": "boom"}}));
    let resp = b.app.handle(req("GET", "/api/live-wallets", None));
    assert_eq!(body_json(&resp), json!({"success": true, "data": []}));

    // non-string address → 500 TypeError
    let b = build(
        json!({"experiments": [mk("e1", "2026-12-10T00:00:00.000Z", json!({"config": {"wallet": {"address": 5}}}))]}),
        json!({}),
    );
    let resp = b.app.handle(req("GET", "/api/live-wallets", None));
    assert_eq!(resp.status, 500);
    assert_eq!(body_json(&resp)["error"], "wallet.address.toLowerCase is not a function");
}

#[test]
fn analyze_wallet_wrap_n6_order_and_pagination() {
    let wallet = "0xabcdef0123456789abcdef0123456789abcdef01";
    let t1 = "2026-12-24T23:00:00.000Z";
    let t2 = "2026-12-24T22:00:00.000Z";
    let tick = |id: i64, token: &str, sender: &str| -> Value {
        json!({
            "id": id, "token_address": token, "bnb_amount": "0.5", "price_usd": "0.001",
            "trade_type": "buy", "block_time": t1, "block_number": 1000 + id,
            "sender_address": sender, "trader_address": "0xrouter"
        })
    };
    let token_profile = json!({
        "token_address": TOKEN, "category": "good",
        "profile": {"first_tick_time": t2, "flash_crash_period": null},
        "classified_at": t2, "category_visible_at": null
    });

    // 1. N6: score computed BEFORE wallets merge; profile includes merged tags/category.
    let state_with_wallet = json!({
        "wss_price_ticks": [tick(1, TOKEN, wallet)],
        "token_profiles": [token_profile.clone()],
        "wallets": [{"address": wallet, "category": "dev", "tags": ["bad_action_by_human"]}]
    });
    let state_without_wallet = json!({
        "wss_price_ticks": [tick(1, TOKEN, wallet)],
        "token_profiles": [token_profile.clone()],
        "wallets": []
    });
    let b = build(state_with_wallet.clone(), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/trader/{wallet}/analyze-position"), None));
    assert_eq!(resp.status, 200);
    let j = body_json(&resp);
    let data = &j["data"];
    assert_eq!(data["address"], wallet);
    assert_eq!(data["analyzedAt"], NOW_ISO);
    assert_eq!(data["offline"], Value::Null);
    assert_eq!(data["incremental"]["source"], "realtime");
    assert_eq!(data["profile"]["category"], "dev");
    assert_eq!(data["profile"]["tags"], json!(["bad_action_by_human"]));
    assert!(data["score"].is_object());
    assert!(data["nature"]["bucket"].is_string());
    // DB call order: ticks → token_profiles → wallets
    let cs = calls(&b.db);
    let tables: Vec<&str> = cs.iter().map(|c| c["table"].as_str().unwrap()).collect();
    assert_eq!(tables, vec!["wss_price_ticks", "token_profiles", "wallets"]);
    assert_eq!(cs[0]["columns"], "id,token_address,bnb_amount,price_usd,trade_type,block_time,block_number");
    assert_eq!(
        cs[0]["filters"],
        json!([
            ["or", "", format!("and(sender_address.is.null,trader_address.eq.{wallet}),sender_address.eq.{wallet}")],
            ["gt", "block_time", "2026-12-11T00:00:00.000Z"],
            ["lt", "block_time", NOW_ISO],
            ["gt", "id", 0],
            ["order", "id", "asc"]
        ])
    );
    assert_eq!(cs[0]["limit"], 1000);
    assert_eq!(cs[1]["columns"], "token_address,category,profile,classified_at,category_visible_at");
    assert_eq!(cs[1]["filters"], json!([["in", "token_address", [TOKEN]]]));
    assert_eq!(cs[2]["columns"], "category,tags");
    assert_eq!(cs[2]["filters"], json!([["eq", "address", wallet]]));
    assert_eq!(cs[2]["limit"], 1);

    // Score identical whether wallet row exists or not (DB merge happens after score).
    let b2 = build(state_without_wallet, json!({}));
    let resp2 = b2.app.handle(req("POST", &format!("/api/trader/{wallet}/analyze-position"), None));
    let j2 = body_json(&resp2);
    assert_eq!(j2["data"]["profile"].get("category"), None);
    assert_eq!(j2["data"]["profile"].get("tags"), None);
    assert_eq!(j["data"]["score"], j2["data"]["score"]);
    assert_eq!(j["data"]["nature"], j2["data"]["nature"]);

    // 2. wallet select error swallowed (profile keeps no tags/category, 200)
    let b = build(
        state_with_wallet.clone(),
        json!({"wallets.select": {"message": "wallet boom"}}),
    );
    let resp = b.app.handle(req("POST", &format!("/api/trader/{wallet}/analyze-position"), None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp)["data"]["profile"].get("category"), None);

    // 3. ticks error → 500 fetchWalletTicks 失败 <10 chars>: msg
    let b = build(
        json!({"wss_price_ticks": [tick(1, TOKEN, wallet)]}),
        json!({"wss_price_ticks.select": {"message": "ticks boom"}}),
    );
    let resp = b.app.handle(req("POST", &format!("/api/trader/{wallet}/analyze-position"), None));
    assert_eq!(resp.status, 500);
    assert_eq!(
        body_json(&resp),
        json!({"success": false, "error": format!("fetchWalletTicks 失败 {}: ticks boom", &wallet[..10])})
    );

    // 4. token_profiles error swallowed; profile still built with null profile
    let b = build(
        json!({"wss_price_ticks": [tick(1, TOKEN, wallet)], "wallets": []}),
        json!({"token_profiles.select": {"message": "profiles boom"}}),
    );
    let resp = b.app.handle(req("POST", &format!("/api/trader/{wallet}/analyze-position"), None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp)["data"]["profile"]["tokenCount"], 1);

    // 5. tick pagination: 1000 rows first page then 1 row second page with gt id 1000
    let mut rows = Vec::new();
    for i in 1..=1000i64 {
        rows.push(tick(i, TOKEN, wallet));
    }
    rows.push(tick(1001, TOKEN, wallet));
    let b = build(json!({"wss_price_ticks": rows, "wallets": []}), json!({}));
    let resp = b.app.handle(req("POST", &format!("/api/trader/{wallet}/analyze-position"), None));
    assert_eq!(resp.status, 200);
    let cs = calls(&b.db);
    let tick_calls: Vec<&Value> = cs.iter().filter(|c| c["table"] == "wss_price_ticks").collect();
    assert_eq!(tick_calls.len(), 2);
    assert_eq!(tick_calls[0]["filters"][3], json!(["gt", "id", 0]));
    assert_eq!(tick_calls[1]["filters"][3], json!(["gt", "id", 1000]));
    assert_eq!(body_json(&resp)["data"]["profile"]["tickCount"], 1001);
}

#[test]
fn w5_route_dispatch_edges_and_pages() {
    // Method miss on known path → 404 Not found
    let b = build(json!({}), json!({}));
    let resp = b.app.handle(req("PATCH", "/api/wallets", None));
    assert_eq!(resp.status, 404);
    assert_eq!(body_json(&resp), json!({"success": false, "error": "Not found"}));
    let resp = b.app.handle(req("GET", "/api/executors/ex1/extra", None));
    assert_eq!(resp.status, 404);
    let resp = b.app.handle(req("POST", &format!("/api/experiment/{EXP}/manual-trade/extra"), Some(json!({}))));
    assert_eq!(resp.status, 404);
    // GET /api/token-holders/add-pump-group matches /:tokenAddress precedence
    let resp = b.app.handle(req("GET", "/api/token-holders/add-pump-group", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp)["data"]["token_address"], "add-pump-group");
    // Trailing slash on W5 API
    let resp = b.app.handle(req("GET", "/api/live-wallets/", None));
    assert_eq!(resp.status, 200);
    assert_eq!(body_json(&resp), json!({"success": true, "data": []}));

    // Shared page routes: Express decodes captured `:param` segments; malformed
    // percent → 500 `Failed to decode param '<raw>'` zero DB (all W1-W8 pages).
    let b = build(json!({"wallets": []}), json!({}));
    for (path, raw) in [
        ("/experiment/%ZZ/manual", "%ZZ"),
        ("/experiment/%E0%A4%A/manual", "%E0%A4%A"),
        ("/experiment/%ZZ", "%ZZ"),
        ("/experiment/%ZZ/signals", "%ZZ"),
        ("/trader/%ZZ", "%ZZ"),
    ] {
        let resp = b.app.handle(req("GET", path, None));
        assert_eq!(resp.status, 500, "path {path}");
        assert_eq!(
            body_json(&resp),
            json!({"success": false, "error": format!("Failed to decode param '{raw}'")}),
            "path {path}"
        );
    }
    assert!(calls(&b.db).is_empty(), "page decode errors must not touch DB");
    // Valid percent-encoded params decode fine and still serve the template.
    let resp = b.app.handle(req("GET", "/experiment/%61bc/manual", None));
    assert_eq!(resp.status, 200);
    assert_eq!(resp.header("content-type"), Some("text/html; charset=utf-8"));
    let resp = b.app.handle(req("GET", "/trader/%61bc", None));
    assert_eq!(resp.status, 200);
    // Malformed percent on a static literal page does not match/decode → 404.
    let resp = b.app.handle(req("GET", "/wallets%ZZ", None));
    assert_eq!(resp.status, 404);

    // Pages (W5): served via W1 template mechanism; bytes equal template file.
    let repo_root = WebRoots::default_repo_root().repo_root;
    for (path, template) in [
        ("/wallets", "wallets.html"),
        ("/token-holders", "token-holders.html"),
        ("/executors", "executors.html"),
        ("/experiment/abc/manual", "experiment_manual.html"),
    ] {
        let resp = b.app.handle(req("GET", path, None));
        assert_eq!(resp.status, 200, "page {path}");
        assert_eq!(
            resp.header("content-type"),
            Some("text/html; charset=utf-8")
        );
        let expected = std::fs::read(repo_root.join("src/web/templates").join(template)).expect("template");
        assert_eq!(resp.body, expected, "page {path} bytes");
    }
}
