mod support;

use std::collections::BTreeSet;
use std::path::PathBuf;

use serde_json::Value;

fn w4_dir() -> PathBuf {
    support::fixtures_dir_slice("w4")
}

#[test]
fn w4_http_fixtures_parity() {
    let dir = w4_dir();
    assert!(dir.is_dir(), "missing W4 fixtures dir {}", dir.display());
    let path = dir.join("case_routes_http.json");
    assert!(path.is_file(), "missing {}", path.display());
    let spec = support::load_spec(&path);
    assert_eq!(spec.slice, "w4");
    assert_eq!(spec.cases.len(), 114, "expected 114 W4 HTTP cases");
    let mut failures = Vec::new();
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
    assert!(
        failures.is_empty(),
        "W4 HTTP parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn w4_service_fixtures_parity() {
    let dir = w4_dir();
    let mut total_pass = 0usize;
    let mut failures: Vec<String> = Vec::new();
    let mut file_counts = Vec::new();
    for name in ["case_service_fake_db.json", "case_sync_serial.json"] {
        let path = dir.join(name);
        assert!(path.is_file(), "missing {}", path.display());
        let text = std::fs::read_to_string(&path).expect("read fixture");
        let raw: Value = serde_json::from_str(&text).expect("parse fixture");
        let count = raw["cases"].as_array().map(Vec::len).unwrap_or(0);
        file_counts.push((name, count));
        let (passed, mut fails) = support::w4::run_service_doc(&path);
        total_pass += passed;
        failures.append(&mut fails);
        if let Some(id) = raw["id"].as_str() {
            failures.retain(|f| !f.starts_with(&format!("{id}: ")));
        }
    }
    assert_eq!(file_counts, vec![
        ("case_service_fake_db.json", 144usize),
        ("case_sync_serial.json", 6usize),
    ]);
    assert!(
        failures.is_empty(),
        "W4 service parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
    assert_eq!(total_pass, 150, "expected 150 W4 service fixture cases");
}

#[test]
fn w4_fixture_structure_and_anti_examples() {
    let dir = w4_dir();
    let http_path = dir.join("case_routes_http.json");
    let http_text = std::fs::read_to_string(&http_path).expect("read http");
    let http: Value = serde_json::from_str(&http_text).expect("parse http");
    let mut ids = BTreeSet::new();
    for c in http["cases"].as_array().expect("cases") {
        let id = c["id"].as_str().expect("id").to_string();
        assert!(ids.insert(id.clone()), "duplicate id {id}");
    }
    // All 18 API endpoints + route precedence/method misses covered.
    let path_set: BTreeSet<String> = http["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|c| {
            let is_root = c["request"]["path"].as_str() == Some("/api/case-collections")
                || c["request"]["path"].as_str() == Some("/api/case-collections/")
                || c["request"]["path"].as_str() == Some("/api/CASE-COLLECTIONS");
            format!(
                "{} {} {}",
                c["request"]["method"].as_str().unwrap_or(""),
                c["request"]["path"].as_str().unwrap_or(""),
                is_root
            )
        })
        .collect();
    assert!(path_set.iter().any(|p| p == "GET /api/case-collections true"));
    assert!(path_set.iter().any(|p| p.starts_with("HEAD /api/case-collections ")));

    // Route ordering: `/tags/tags` resolves to GET /tags/:tag (findTokensByTag), not /:id/tags.
    let tags_tags = http["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"].as_str() == Some("w4-http-tag-find-precedence-tags-tags"))
        .expect("precedence case");
    assert_eq!(tags_tags["expect"]["status"], 200);
    let j = &tags_tags["expect"]["json"]["data"];
    assert_eq!(j["tag"], "tags");
    assert_eq!(j["tokens"][0]["tokenAddress"], "0x0000000000000000000000000000000000000002");

    // tokens/tags resolves to /:id/tags (collection id "tokens").
    let as_id = http["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .find(|c| c["id"].as_str() == Some("w4-http-tokens-tags-resolves-id-tags"))
        .expect("tokens/tags case");
    assert_eq!(as_id["expect"]["status"], 200);
    assert_eq!(as_id["expect"]["json"]["data"]["tags"][0]["tag"], "x");

    // Validation route guards happen before service (zero DB calls).
    for id in [
        "w4-http-create-missing-name",
        "w4-http-create-no-body",
        "w4-http-create-null-body",
        "w4-http-create-array-body",
        "w4-http-add-token-missing",
        "w4-http-add-token-zero",
        "w4-http-add-token-null-body",
        "w4-http-token-tag-post-missing",
        "w4-http-token-tag-post-null-body",
        "w4-http-token-tag-post-zero",
        "w4-http-method-patch",
        "w4-http-put-root",
        "w4-http-deep-unknown",
    ] {
        let c = http["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing {id}"));
        assert_eq!(c["expect"]["db_calls"].as_array().map(Vec::len), Some(0), "{id}");
    }

    // Error/status coverage: 201/400/404/409/500 all present.
    for status in [201, 400, 404, 409, 500] {
        assert!(
            http["cases"]
                .as_array()
                .expect("cases")
                .iter()
                .any(|c| c["expect"]["status"].as_u64() == Some(status)),
            "missing status {status}"
        );
    }
    // Duplicate token 409 + missing token_create 400 + platform abnormal 500.
    let by_id = |id: &str| {
        http["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing {id}"))
    };
    assert_eq!(by_id("w4-http-add-token-dup")["expect"]["status"], 409);
    assert_eq!(by_id("w4-http-add-token-no-create")["expect"]["status"], 400);
    assert_eq!(by_id("w4-http-add-token-platform-bad")["expect"]["status"], 500);
    let platform_err = by_id("w4-http-add-token-platform-bad")["expect"]["json"]["error"]
        .as_str()
        .expect("error");
    assert!(platform_err.ends_with("（0x0000000000000000000000000000000000000001）"));

    // B5: user objects shaped like legacy internal markers are preserved
    // verbatim (responses, DB inserts, String() coercion in W4 paths).
    assert_eq!(
        by_id("w4-http-list-marker-row")["expect"]["json"]["data"][0]["description"],
        serde_json::json!({"$jsNonFiniteNumber": "Infinity"})
    );
    assert_eq!(
        by_id("w4-http-list-marker-undef-row")["expect"]["json"]["data"][0]["description"],
        serde_json::json!({"$jsUndefined": true})
    );
    for id in ["w4-http-create-desc-marker-inf", "w4-http-create-desc-marker-undef"] {
        let c = by_id(id);
        assert_eq!(c["expect"]["status"], 201, "{id}");
        assert_eq!(c["expect"]["db_calls"][0]["body"]["description"], "[object Object]", "{id}");
    }
    assert_eq!(
        by_id("w4-http-add-token-note-marker")["expect"]["json"]["data"]["note"],
        "[object Object]"
    );
    assert_eq!(
        by_id("w4-http-note-marker-undef")["expect"]["json"]["data"]["note"],
        "[object Object]"
    );
    // B5: genuine JSON 1e400 (`Infinity`) keeps JS coercion semantics.
    assert_eq!(by_id("w4-http-create-desc-inf")["expect"]["json"]["data"]["description"], "Infinity");
    assert_eq!(by_id("w4-http-create-name-inf")["expect"]["json"]["error"], "name 必填（非空字符串）");
    assert_eq!(
        by_id("w4-http-add-token-addr-inf")["expect"]["json"]["error"],
        "tokenAddress 形状非法（须 0x + 40 位 hex）: Infinity"
    );
    assert_eq!(by_id("w4-http-note-inf")["expect"]["json"]["data"]["note"], "Infinity");
    assert_eq!(
        by_id("w4-http-token-tag-post-inf")["expect"]["json"]["error"],
        "tag 必填（字符串）"
    );
    let addr_marker = by_id("w4-http-add-token-addr-marker-object");
    assert_eq!(addr_marker["expect"]["status"], 400);
    assert_eq!(
        addr_marker["expect"]["json"]["error"],
        "tokenAddress 形状非法（须 0x + 40 位 hex）: [object Object]"
    );

    // Service fixtures anti-examples.
    let svc_text = std::fs::read_to_string(dir.join("case_service_fake_db.json")).expect("read");
    let svc: Value = serde_json::from_str(&svc_text).expect("parse");
    let find = |doc: &Value, id: &str| {
        doc["cases"]
            .as_array()
            .expect("cases")
            .iter()
            .find(|c| c["id"].as_str() == Some(id))
            .unwrap_or_else(|| panic!("missing {id}"))
            .clone()
    };
    let trunc = find(&svc, "w4-svc-list-guard-truncated-5598");
    assert_eq!(trunc["expect"]["results"][0]["status"], 500);
    let msg = trunc["expect"]["results"][0]["message"].as_str().unwrap();
    assert!(msg.contains("取回 2 行 < count 5598"));
    let early = find(&svc, "w4-svc-add-ok-tags-autosync");
    assert_eq!(
        early["expect"]["results"][0]["data"]["token_meta"]["sourceEventId"],
        11
    );
    let tie = find(&svc, "w4-svc-add-tie-keeps-first-platform");
    assert_eq!(tie["expect"]["results"][0]["data"]["platform"], "flap");
    // B5: pure/service entry points also treat marker-shaped objects as plain objects.
    let pdesc = find(&svc, "w4-pure-validate-desc-marker-inf");
    assert_eq!(pdesc["expect"]["value"]["description"], "[object Object]");
    let pdesc_u = find(&svc, "w4-pure-validate-desc-marker-undef");
    assert_eq!(pdesc_u["expect"]["value"]["description"], "[object Object]");
    let paddr = find(&svc, "w4-pure-addr-marker-undef");
    assert_eq!(
        paddr["expect"]["message"],
        "tokenAddress 形状非法（须 0x + 40 位 hex）: [object Object]"
    );
    let svc_marker = find(&svc, "w4-svc-create-desc-marker-inf");
    assert_eq!(
        svc_marker["expect"]["db_calls"][0]["body"]["description"],
        "[object Object]"
    );
    let paging = find(&svc, "w4-svc-list-keyset-paging-1001");
    let calls = paging["expect"]["db_calls"].as_array().unwrap();
    let gt = calls
        .iter()
        .filter(|c| c["table"] == "case_collection_tokens" && c["op"] == "select")
        .nth(1)
        .expect("second page");
    assert!(gt["filters"]
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f[0] == "gt" && f[1] == "id" && f[2] == 1000));

    let serial_text =
        std::fs::read_to_string(dir.join("case_sync_serial.json")).expect("read serial");
    let serial: Value = serde_json::from_str(&serial_text).expect("parse serial");
    let dedupe = find(&serial, "w4-sync-dedupe-same-key");
    let items = dedupe["expect"]["results"][0]["data"]["results"].as_array().unwrap();
    assert_eq!(items[0]["queued"], true);
    assert_eq!(items[1]["queued"], true);
    assert_eq!(items[2]["queued"], false);
    assert_eq!(items[3]["queued"], true);
    let guard = find(&svc, "w4-sync-guard-200k-rows");
    assert_eq!(guard["expect"]["db_calls_count"], 1204);
    let lease = find(&svc, "w4-sync-lease-conflict");
    assert_eq!(
        lease["expect"]["db_calls"].as_array().map(Vec::len),
        Some(1),
        "lease conflict must only read member row"
    );
    let future = find(&svc, "w4-sync-lease-future-takeover");
    assert!(
        future["expect"]["db_calls"]
            .as_array()
            .unwrap()
            .iter()
            .any(|c| c["table"] == "case_collection_tokens" && c["op"] == "update"),
        "future sync_started_at must be taken over"
    );
    let sweep = find(&svc, "w4-sync-sweep-on-boot");
    assert_eq!(
        sweep["expect"]["final_state"]["case_collection_tokens"][0]["sync_state"],
        "failed"
    );
    assert_eq!(
        sweep["expect"]["final_state"]["case_collection_tokens"][1]["sync_state"],
        "syncing"
    );
    let sweep_calls = sweep["expect"]["db_calls"].as_array().unwrap();
    let sweep_updates = sweep_calls
        .iter()
        .filter(|c| {
            c["table"] == "case_collection_tokens"
                && c["op"] == "update"
                && c["filters"]
                    .as_array()
                    .map(|f| f.iter().any(|x| x[0] == "eq" && x[1] == "sync_state" && x[2] == "syncing"))
                    .unwrap_or(false)
        })
        .count();
    assert_eq!(sweep_updates, 1, "sweep must run once");
    let watermark = find(&svc, "w4-sync-watermark-resume");
    assert_eq!(
        watermark["expect"]["final_state"]["case_ticks"][0]["source_tick_id"],
        2
    );
    let chain = find(&serial, "w4-sync-failure-chain-continues");
    let status = &chain["expect"]["final_state"]["case_collection_tokens"];
    assert_eq!(status[0]["sync_state"], "failed");
    assert_eq!(status[0]["sync_error"], "ticks 拉取失败: tick-boom");
    assert_eq!(status[1]["sync_state"], "synced");
}
