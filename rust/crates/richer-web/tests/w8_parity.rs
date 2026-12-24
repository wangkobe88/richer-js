//! W8 fixture parity: wallet-analysis HTTP routes + AVE proxy HTTP routes
//! (`web-case/v1` with `fake_http` stubs), AVE client contract fixtures
//! (`ave-client-cases/v1`) and wallet-analysis service scenarios
//! (`w8-service/v1`). Zero DB / zero network / zero host paths.

mod support;

use std::path::PathBuf;

fn w8_dir() -> PathBuf {
    support::fixtures_dir_slice("w8")
}

#[test]
fn w8_wallet_analysis_http_parity() {
    let dir = w8_dir();
    let mut failures = Vec::new();
    for (name, expected_count) in [
        ("wallet_analysis.json", 60usize),
        ("ave_routes.json", 138usize),
        ("w8_auth.json", 6usize),
    ] {
        let path = dir.join(name);
        assert!(path.is_file(), "missing {}", path.display());
        let spec = support::load_spec(&path);
        assert_eq!(spec.slice, "w8");
        assert_eq!(
            spec.cases.len(),
            expected_count,
            "unexpected case count in {name}"
        );
        for case in &spec.cases {
            if case.expect.body_sha256.is_none() || case.expect.body_length.is_none() {
                failures.push(format!("{}: strict body hash/length missing", case.id));
            }
        }
        for case in &spec.cases {
            if case.clock.now_ms <= 0 {
                failures.push(format!("{}: clock missing", case.id));
            }
            if let Err(err) = support::assert_case(case) {
                failures.push(err);
            }
        }
    }
    assert!(
        failures.is_empty(),
        "W8 wallet-analysis parity failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn w8_ave_client_fixtures_parity() {
    let dir = w8_dir().join("ave_client");
    assert!(dir.is_dir(), "missing ave_client dir {}", dir.display());
    let files = [
        ("base_errors.json", 33usize),
        ("token.json", 51usize),
        ("tx.json", 35usize),
        ("kline.json", 25usize),
        ("wallet.json", 37usize),
    ];
    let mut failures = Vec::new();
    let mut total_pass = 0usize;
    let mut total_cases = 0usize;
    for (name, expected_count) in files {
        let path = dir.join(name);
        assert!(path.is_file(), "missing {}", path.display());
        let text = std::fs::read_to_string(&path).expect("read");
        let raw: serde_json::Value = serde_json::from_str(&text).expect("parse");
        let count = raw["cases"].as_array().map(Vec::len).unwrap_or(0);
        assert_eq!(count, expected_count, "unexpected case count in {name}");
        total_cases += count;
        let (passed, mut fails) = support::w8::run_client_doc(&path);
        total_pass += passed;
        failures.append(&mut fails);
    }
    assert!(
        failures.is_empty() && total_pass == total_cases,
        "W8 ave_client parity ({total_pass}/{total_cases}) failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}

#[test]
fn w8_wallet_analysis_service_fixtures_parity() {
    let path = w8_dir().join("wallet_analysis_service.json");
    assert!(path.is_file(), "missing {}", path.display());
    let text = std::fs::read_to_string(&path).expect("read");
    let raw: serde_json::Value = serde_json::from_str(&text).expect("parse");
    let total_cases = raw["cases"].as_array().map(Vec::len).unwrap_or(0);
    assert_eq!(total_cases, 62, "unexpected wallet_analysis_service case count");
    let (passed, failures) = support::w8::run_service_doc(&path);
    assert!(
        failures.is_empty() && passed == total_cases,
        "W8 wallet-analysis service parity ({passed}/{total_cases}) failures ({}):\n{}",
        failures.len(),
        failures.join("\n")
    );
}
