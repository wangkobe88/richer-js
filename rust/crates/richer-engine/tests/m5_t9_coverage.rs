//! M5-T9 coverage gate + harness assets (abstract-engine-mechanisms.md §13.3/§13.4/§16.2).
//!
//! Zero DB / zero network. Complements `fixture_runner.rs` (which re-executes every
//! indexed fixture) by independently computing coverage from fixture files and
//! asserting the 29/7/119/490 diff=0 gate plus recorder/checker asset contracts.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

use serde_json::Value;

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."))
}

fn read_json(rel: &str) -> Value {
    let p = repo_root().join(rel);
    let text = fs::read_to_string(&p).unwrap_or_else(|e| panic!("read {}: {e}", p.display()));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {e}", p.display()))
}

fn sections() -> [&'static str; 4] {
    ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"]
}

#[test]
fn m5_t9_engine_coverage_diff_zero_and_registry_consistent() {
    let matrix = read_json("docs/rust-migration/pointtype-arm-matrix.json");
    let index = read_json("rust/fixtures/engine/index.json");
    let coverage = read_json("rust/fixtures/engine/coverage.json");
    let entries = index.as_array().expect("index must be array");
    assert!(!entries.is_empty(), "engine fixture index must not be empty");

    let mut universe: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    let pts: BTreeSet<String> = matrix["pointTypes"]
        .as_array()
        .expect("pointTypes")
        .iter()
        .filter_map(|x| x["id"].as_str().map(|s| s.to_string()))
        .collect();
    let spts: BTreeSet<String> = matrix["sellPointTypes"]
        .as_array()
        .expect("sellPointTypes")
        .iter()
        .filter_map(|x| x["id"].as_str().map(|s| s.to_string()))
        .collect();
    let arms: BTreeSet<String> = matrix["gateArms"]["codes"]
        .as_array()
        .expect("gateArms.codes")
        .iter()
        .filter_map(|x| x.as_str().map(|s| s.to_string()))
        .collect();
    let keys: BTreeSet<String> = matrix["factorKeys"]["keys"]
        .as_array()
        .expect("factorKeys.keys")
        .iter()
        .filter_map(|x| x.as_str().map(|s| s.to_string()))
        .collect();
    assert_eq!(pts.len(), 29, "pointTypes universe");
    assert_eq!(spts.len(), 7, "sellPointTypes universe");
    assert_eq!(arms.len(), 119, "gateArms universe");
    assert_eq!(keys.len(), 490, "factorKeys universe");
    universe.insert("pointTypes".into(), pts);
    universe.insert("sellPointTypes".into(), spts);
    universe.insert("gateArms".into(), arms);
    universe.insert("factorKeys".into(), keys);

    // Independently merge every indexed fixture's coverage and compare to coverage.json.
    let mut merged: BTreeMap<String, BTreeMap<String, Vec<String>>> = BTreeMap::new();
    let mut covered: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for sec in sections() {
        merged.insert(sec.to_string(), BTreeMap::new());
        covered.insert(sec.to_string(), BTreeSet::new());
    }
    let mut kinds: BTreeMap<String, usize> = BTreeMap::new();
    for entry in entries {
        let id = entry["id"].as_str().expect("index id");
        let file = entry["file"].as_str().expect("index file");
        let path = repo_root().join("rust/fixtures/engine").join(file);
        let doc = read_json(&format!("rust/fixtures/engine/{file}"));
        assert_eq!(doc["schema"], "m5-engine-case/v1", "{id} schema");
        assert_eq!(doc["id"], id, "{id} id");
        let kind = doc["kind"].as_str().unwrap_or("engine").to_string();
        *kinds.entry(kind.clone()).or_default() += 1;
        if doc["areas"].as_array().map(|a| a.iter().any(|x| x == "gate0")).unwrap_or(false) {
            *kinds.entry("gate0".to_string()).or_default() += 1;
        }
        let cov = doc.get("coverage").and_then(|v| v.as_object()).expect("coverage object");
        for sec in sections() {
            let arr = cov.get(sec).and_then(|v| v.as_array()).expect("coverage array");
            for item in arr {
                let s = item.as_str().expect("coverage item string");
                assert!(
                    universe[sec].contains(s),
                    "unknown coverage item {sec}.{s} in {id}"
                );
                merged.get_mut(sec).unwrap().entry(s.to_string()).or_default().push(id.to_string());
                covered.get_mut(sec).unwrap().insert(s.to_string());
            }
        }
        // Every fixture must declare a non-empty expectation contract.
        let expect = doc.get("expect").and_then(|v| v.as_object()).expect("expect object");
        let exit = expect.get("exit").and_then(|v| v.as_str()).unwrap_or("");
        assert!(
            exit == "ok" || exit == "startup_fail_fast",
            "{id} unsupported expect.exit: {exit}"
        );
        if exit == "ok" {
            let outs = expect.get("outputs").and_then(|v| v.as_object());
            assert!(
                outs.map(|m| !m.is_empty()).unwrap_or(false) || kind == "engine",
                "{id} expect.outputs must be non-empty for {kind} fixtures"
            );
        }
        assert!(path.exists(), "{id} file missing: {}", path.display());
    }
    for sec in sections() {
        let got: BTreeMap<String, Vec<String>> =
            serde_json::from_value(coverage[sec].clone()).expect("coverage.json section shape");
        assert_eq!(got, merged[sec], "coverage.json.{sec} must equal merged fixture coverage");
    }

    // Diff gate: every universe item must be covered by an engine fixture (diff=0).
    for sec in sections() {
        let missing: Vec<String> = universe[sec]
            .iter()
            .filter(|x| !covered[sec].contains(*x))
            .cloned()
            .collect();
        assert!(
            missing.is_empty(),
            "coverage diff for {sec} non-empty ({} missing): {:?}",
            missing.len(),
            missing.iter().take(20).collect::<Vec<_>>()
        );
        assert_eq!(
            covered[sec].len(),
            universe[sec].len(),
            "{sec} covered count"
        );
    }
    // Fixture family counts: 29 pt + 7 spt + 119 arms + 1 key fixture (+ gate0/module/scenarios).
    assert_eq!(kinds.get("point_type_classify").copied().unwrap_or(0), 29);
    assert_eq!(kinds.get("sell_point_type_classify").copied().unwrap_or(0), 7);
    assert_eq!(kinds.get("arm_evaluate").copied().unwrap_or(0), 119);
    assert_eq!(kinds.get("gate0").copied().unwrap_or(0), 17, "gate0 fixtures present (2 original + 5 M2 + 10 E2/E2b/E5-E11)");
    assert!(kinds.get("module_contract").copied().unwrap_or(0) >= 20);
    assert!(kinds.get("engine_scenario").copied().unwrap_or(0) >= 10);

    // Recorded check report must be PASS with empty diffs.
    let report = read_json("docs/rust-migration/gates/m5-coverage-report.json");
    assert_eq!(report["pass"], true, "coverage report pass");
    for sec in sections() {
        let d = report["diff"][sec].as_array().expect("report diff array");
        assert!(d.is_empty(), "report diff.{sec} must be empty");
    }
    assert_eq!(
        report["registryCrossCheck"]["pass"], true,
        "registry cross-check (PT333/SPT8/FP183/CF1/AF3/BPF3) must pass"
    );
    assert_eq!(report["m1m3CrossReference"]["coverage"]["factorKeys"]["covered"], 490);
    assert_eq!(report["m1m3CrossReference"]["coverage"]["gateArms"]["covered"], 119);
}

#[test]
fn m5_t9_fixture_families_and_outputs_registered() {
    let index = read_json("rust/fixtures/engine/index.json");
    let entries = index.as_array().expect("index");
    let ids: BTreeSet<String> = entries
        .iter()
        .filter_map(|e| e["id"].as_str().map(|s| s.to_string()))
        .collect();

    let required = [
        "eng-gate0-gang-platform",
        "eng-gate0-legacy-leg-field",
        "eng-gate0-u1-missing-module",
        "eng-gate0-u2-signal-gate-only",
        "eng-gate0-e4-prefetch-sell-leg",
        "eng-gate0-e7-online-profile",
        "eng-gate0-positive-u3-observation-signals",
        "eng-key-trend-factors-001",
        "eng-live-pre-trade-check-001",
        "eng-live-gas-bid-001",
        "eng-live-flap-tax-quote-001",
        "eng-live-pcs-route-001",
        "eng-live-fourmeme-abi-001",
        "eng-live-decimal-parity-001",
        "eng-live-observation-001",
        "eng-live-crypto-vectors-001",
        "eng-live-record-trade-clamp-001",
        "eng-live-record-trade-clamp-002",
        "eng-live-record-trade-clamp-003",
        "eng-live-record-trade-clamp-004",
        "eng-live-record-trade-clamp-005",
        "eng-live-manual-queue-001",
        "eng-virtual-execution-001",
        "eng-virtual-execution-002",
        "eng-recover-virtual-001",
        "eng-recover-virtual-002",
        "eng-recover-virtual-003",
        "eng-live-dust-close-001",
        "eng-live-dust-close-002",
        "eng-gate0-e2-module-non-v2",
        "eng-gate0-e2b-missing-factorcheck",
        "eng-gate0-e2b-signalgate-no-gates",
        "eng-gate0-e5-experiment-prebuy",
        "eng-gate0-e5-base-prebuy-ok",
        "eng-gate0-e6-permanent-block",
        "eng-gate0-e8-default-off-services",
        "eng-gate0-e8-observation-exception-ok",
        "eng-gate0-e10-corpus-enrich-ok",
        "eng-gate0-e11-backtest-key-ignored-ok",
        "eng-e9-retired-stall-close",
        "eng-live-telegram-events-001",
        "eng-live-telegram-events-002",
        "eng-live-telegram-events-003",
        "eng-live-nonce-recovery-001",
        "eng-manual-trades-routes-001",
        "eng-manual-executors-routes-001",
        "eng-live-wallet-matrix-001",
        "eng-live-default-projection-zero-call-001",
        "eng-live-default-projection-zero-call-002",
        "eng-live-flap-conversion-001",
        "eng-live-buy-execution-001",
        "eng-live-sell-execution-001",
    ];
    for id in required {
        assert!(ids.contains(id), "required fixture missing: {id}");
    }
    for id in ids.iter().filter(|x| x.starts_with("eng-pt-")) {
        assert_eq!(id.rsplit('-').next(), Some("001"), "{id} suffix");
    }

    // Family-specific output contract checks (the oracle values come from real JS).
    let load = |id: &str| read_json(&format!("rust/fixtures/engine/fixtures/{id}.json"));
    let clamp1 = load("eng-live-record-trade-clamp-001");
    assert_eq!(clamp1["expect"]["outputs"]["lr"]["booked"], true);
    assert_eq!(clamp1["expect"]["outputs"]["lr"]["warnHasClamp"], true);
    assert_eq!(clamp1["expect"]["outputs"]["lr"]["errorHasInsufficient"], false);
    let clamp2 = load("eng-live-record-trade-clamp-002");
    assert_eq!(clamp2["expect"]["outputs"]["lr"]["booked"], false);
    assert_eq!(clamp2["expect"]["outputs"]["lr"]["positionAmount"], "100");
    assert_eq!(clamp2["expect"]["outputs"]["lr"]["errorHasInsufficient"], true);

    let manual = load("eng-live-manual-queue-001");
    let rows = manual["expect"]["outputs"]["manual"].as_array().expect("manual rows");
    let by_id: BTreeMap<&str, &Value> = rows
        .iter()
        .map(|r| (r["id"].as_str().unwrap(), r))
        .collect();
    assert_eq!(by_id["r-pending-stale"]["status"], "expired");
    assert_eq!(by_id["r-pending-stale"]["error"], "排队超时未执行（>10min）");
    assert_eq!(by_id["r-exec-stale"]["status"], "failed");
    assert_eq!(by_id["r-exec-stale"]["error"], "执行中断（引擎进程崩溃残留）");
    assert_eq!(by_id["r-exec-fresh"]["status"], "executing");

    let virt1 = load("eng-virtual-execution-001");
    assert_eq!(virt1["expect"]["outputs"]["buy"]["cash"], "99.8995");
    assert_eq!(virt1["expect"]["outputs"]["buy"]["cards"], 2);
    assert_eq!(virt1["expect"]["outputs"]["sell"]["positionAmount"], Value::Null);
    assert_eq!(virt1["expect"]["outputs"]["sell"]["cash"], "100.0985");
    let virt2 = load("eng-virtual-execution-002");
    assert_eq!(virt2["expect"]["outputs"]["sell"]["positionAmount"], "0.025");

    let rec1 = load("eng-recover-virtual-001");
    assert_eq!(rec1["expect"]["outputs"]["rec"]["positions"], serde_json::json!({}));
    assert_eq!(rec1["expect"]["outputs"]["rec"]["errorLogCount"], 0);
    let rec2 = load("eng-recover-virtual-002");
    assert_eq!(rec2["expect"]["outputs"]["rec"]["positions"]["0xaaa"], "60");
    assert_eq!(rec2["expect"]["outputs"]["rec"]["tokenCards"]["0xbbb"], 3);
    let rec3 = load("eng-recover-virtual-003");
    assert_eq!(rec3["expect"]["outputs"]["rec"]["positions"]["0xaaa"], "100");
    assert_eq!(rec3["expect"]["outputs"]["rec"]["errorLogCount"], 1);

    let dust1 = load("eng-live-dust-close-001");
    assert_eq!(dust1["expect"]["outputs"]["sell"]["dustClose"], true);
    assert_eq!(dust1["expect"]["outputs"]["sell"]["sellCalls"], 0);
    assert_eq!(dust1["expect"]["outputs"]["sell"]["tradeRow"]["metadataDustClose"], true);
    assert_eq!(dust1["expect"]["outputs"]["sell"]["tradeRow"]["input_amount"], "3e-11");
    let dust2 = load("eng-live-dust-close-002");
    assert_eq!(dust2["expect"]["outputs"]["sell"]["dustClose"], false);
    assert_eq!(dust2["expect"]["outputs"]["sell"]["sellCalls"], 1);
    assert_eq!(dust2["expect"]["outputs"]["sell"]["tradeRow"]["output_amount"], "0.0029");

    let keyfx = load("eng-key-trend-factors-001");
    let tf = keyfx["expect"]["outputs"]["tf"].as_object().expect("trendFactors object");
    let coverage_keys = keyfx["coverage"]["factorKeys"].as_array().expect("factorKeys coverage");
    assert_eq!(coverage_keys.len(), 490);
    for k in coverage_keys {
        let ks = k.as_str().expect("key string");
        assert!(tf.contains_key(ks), "trendFactors output missing key {ks}");
    }
    assert_eq!(keyfx["coverage"]["factorKeys"].as_array().unwrap().len(), 490);
}

#[test]
fn m5_t9_recorder_and_coverage_scripts_contract() {
    let root = repo_root();
    let recorder = root.join("scripts/rust-parity/record-m5-engine-fixtures.cjs");
    let checker = root.join("scripts/rust-parity/check-m5-coverage.cjs");
    let rec_src = fs::read_to_string(&recorder).expect("recorder script");
    let chk_src = fs::read_to_string(&checker).expect("checker script");

    // Recorder contract: deterministic / zero-DB stub / index+coverage output / --check/--only/--out.
    for needle in [
        "--check",
        "--only",
        "--out",
        "m5-engine-case/v1",
        "index.json",
        "coverage.json",
        "withFrozenDate",
        "unexpected DB access",
    ] {
        assert!(rec_src.contains(needle), "recorder missing {needle}");
    }
    // No host-specific absolute paths in the recorder source (zero host paths).
    assert!(!rec_src.contains("/Users/"), "recorder must not embed host paths");
    assert!(!rec_src.contains("/private/tmp"), "recorder must not embed temp host paths");
    // Recorder must not import DB/network clients directly (dbManager is only stubbed).
    for banned in ["supabase.createClient", "https.request", "http.request", "fetch("] {
        assert!(!rec_src.contains(banned), "recorder must stay zero-network: found {banned}");
    }

    // Checker contract: matrix + registries + report path + sections.
    for needle in [
        "pointtype-arm-matrix.json",
        "pointTypes",
        "sellPointTypes",
        "gateArms",
        "factorKeys",
        "m5-coverage-report.json",
        "getFactorKeys",
        "classify_point_truth.json",
        "classify_sell_truth.json",
        "fa-t4e-keys-001.json",
    ] {
        assert!(chk_src.contains(needle), "checker missing {needle}");
    }
    // Report exists and records the three version families PTS/SPT/FP plus arms/keys.
    let report = read_json("docs/rust-migration/gates/m5-coverage-report.json");
    assert_eq!(report["pass"], true);
    assert_eq!(report["expectedCounts"]["pointTypes"], 29);
    assert_eq!(report["expectedCounts"]["sellPointTypes"], 7);
    assert_eq!(report["expectedCounts"]["gateArms"], 119);
    assert_eq!(report["expectedCounts"]["factorKeys"], 490);
    assert_eq!(report["engineFixtures"]["indexCount"], 207);
    assert_eq!(report["registryCrossCheck"]["versions"]["POINT_TYPE_VERSION"]["registry"], "PT333");
    assert_eq!(report["registryCrossCheck"]["versions"]["SELL_POINT_TYPE_VERSION"]["registry"], "SPT8");
    assert_eq!(report["registryCrossCheck"]["versions"]["FACTOR_PREBUY_VERSION"]["registry"], "FP183");
}
