mod support;

use std::path::Path;

#[test]
fn w2_all_fixtures() {
    let dir = support::fixtures_dir_slice("w2");
    if !dir.is_dir() {
        panic!("missing W2 fixtures dir {}", dir.display());
    }
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("read fixtures dir {}: {e}", dir.display()))
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no W2 fixtures found in {}", dir.display());
    let mut total_pass = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for file in &files {
        let spec = support::load_spec(file);
        for case in &spec.cases {
            if case.clock.now_ms <= 0 {
                failures.push(format!("{}: clock missing", case.id));
            }
            if case.expect.db_calls.is_none() && case.expect.db_calls_prefix.is_none() {
                failures.push(format!("{}: db_calls expectation missing", case.id));
            }
        }
        let (passed, mut fails) = support::run_spec_file(file);
        total_pass += passed;
        failures.append(&mut fails);
        if let Some(name) = file.file_name().and_then(|n| n.to_str()) {
            if !fails.is_empty() {
                failures.push(format!("--- {name} failures above ---"));
            }
        }
    }
    assert!(
        failures.is_empty(),
        "W2 parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
    assert!(
        total_pass >= 255,
        "expected >= 240 W2 fixture cases, ran {total_pass}"
    );
}

#[test]
fn w2_fixture_structure_and_divergence_assertions() {
    let dir = support::fixtures_dir_slice("w2");
    let expected = [
        "create_experiment_validation.json",
        "data_read.json",
        "delete_guard.json",
        "experiment_crud.json",
        "kline_refresh.json",
        "position_analysis.json",
    ];
    let mut total = 0usize;
    let mut ids = std::collections::BTreeSet::new();
    let mut divergence_count = 0usize;
    for name in expected {
        let path = dir.join(name);
        assert!(path.is_file(), "missing fixture {}", path.display());
        let spec = support::load_spec(&path);
        assert_eq!(spec.slice, "w2");
        for case in &spec.cases {
            total += 1;
            assert!(ids.insert(case.id.clone()), "duplicate id {}", case.id);
            assert!(case.clock.now_ms > 0, "clock missing {}", case.id);
            assert!(
                case.expect.db_calls.is_some(),
                "db_calls missing {}",
                case.id
            );
            if case.divergence.is_some() {
                divergence_count += 1;
                assert!(
                    case.js_baseline.is_some(),
                    "{} divergence lacks js_baseline",
                    case.id
                );
            }
            if name == "delete_guard.json" {
                let calls = case.expect.db_calls.as_ref().expect("calls");
                let deletes = calls
                    .iter()
                    .filter(|c| {
                        c.get("table").and_then(|v| v.as_str()) == Some("experiments")
                            && c.get("op").and_then(|v| v.as_str()) == Some("delete")
                    })
                    .count();
                if case.expect.status == 409 || case.expect.status == 500 {
                    let allowed = if case.id == "w2-clear-all-delete-fail-abort" {
                        1
                    } else {
                        0
                    };
                    assert_eq!(
                        deletes, allowed,
                        "DIV-M6-001 rejected case {} delete count",
                        case.id
                    );
                    assert_eq!(
                        case.divergence.as_deref(),
                        Some("DIV-M6-001"),
                        "{}",
                        case.id
                    );
                } else {
                    assert_eq!(case.expect.status, 200, "{} unexpected", case.id);
                    assert!(deletes <= 1, "{} delete count {deletes}", case.id);
                }
            }
            if case.id == "w2-create-platform-gang" {
                assert_eq!(case.expect.status, 400);
                assert_eq!(case.expect.db_calls.as_ref().map(Vec::len), Some(0));
                assert_eq!(case.divergence.as_deref(), Some("DIV-M6-003"));
            }
            if case.id == "w2-trades-b3-four-keys-omitted" {
                let json = case.expect.json.as_ref().expect("json");
                let row = &json["data"][0];
                for k in ["error_message", "tx_hash", "gas_used", "gas_price"] {
                    assert!(row.get(k).is_none(), "B3 key {k} present in fixture");
                }
                assert!(row.get("status").is_some());
                assert!(row.get("direction").is_some());
            }
        }
    }
    assert_eq!(total, 255, "W2 fixture case total drifted");
    assert!(divergence_count >= 15, "expected divergence cases, got {divergence_count}");
    let _ = Path::new(".");
}
