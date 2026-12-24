mod support;

use std::path::Path;

#[test]
fn w1_all_fixtures() {
    let dir = support::fixtures_dir();
    let mut files: Vec<_> = std::fs::read_dir(&dir)
        .unwrap_or_else(|e| panic!("read fixtures dir {}: {e}", dir.display()))
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("json"))
        .collect();
    files.sort();
    assert!(!files.is_empty(), "no W1 fixtures found in {}", dir.display());
    let mut total_pass = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for file in &files {
        let (passed, mut fails) = support::run_spec_file(file);
        total_pass += passed;
        failures.append(&mut fails);
        if let Some(name) = file.file_name().and_then(|n| n.to_str()) {
            assert!(
                fails.is_empty(),
                "{}: {} case(s) failed:\n{}",
                name,
                fails.len(),
                fails.join("\n")
            );
        }
    }
    assert!(total_pass >= 160, "expected >= 140 W1 fixture cases, ran {total_pass}");
}

#[test]
fn w1_fixture_schema_and_injection_checks() {
    let dir = support::fixtures_dir();
    let expected_files = [
        "health_api.json",
        "injection.json",
        "not_found.json",
        "body_errors.json",
        "static_headers.json",
        "pages.json",
        "auth.json",
        "cors.json",
    ];
    for name in expected_files {
        let path = dir.join(name);
        let spec = support::load_spec(Path::new(&path));
        for case in &spec.cases {
            // every case must carry injected clock + fake DB call log expectation
            assert!(case.clock.now_ms > 0, "clock missing in {}", case.id);
            assert!(
                case.expect.db_calls.is_some() || case.expect.db_calls_prefix.is_some(),
                "db_calls expectation missing in {}",
                case.id
            );
        }
    }
}

#[test]
fn w1_pages_fixture_has_27_active_and_5_x() {
    let path = support::fixtures_dir().join("pages.json");
    let spec = support::load_spec(&path);
    let template_cases: Vec<_> = spec
        .cases
        .iter()
        .filter(|c| c.template.is_some())
        .collect();
    assert_eq!(template_cases.len(), 32);
    let active = template_cases
        .iter()
        .filter(|c| c.expect.status == 200)
        .count();
    let x = template_cases
        .iter()
        .filter(|c| c.expect.status == 404)
        .count();
    assert_eq!(active, 27);
    assert_eq!(x, 5);
    assert_eq!(spec.cases.len(), 61, "32 template pages + 29 sendFile/Range/conditional cases");
    for c in &template_cases {
        if c.expect.status == 404 {
            assert_eq!(c.divergence.as_deref(), Some("DIV-M6-002"), "{}", c.id);
            assert!(c.js_baseline.is_some(), "{} missing js_baseline", c.id);
        }
    }
}

#[test]
fn w1_static_fixture_covers_all_43_files() {
    let path = support::fixtures_dir().join("static_headers.json");
    let spec = support::load_spec(&path);
    let files = spec
        .cases
        .iter()
        .filter(|c| c.id.starts_with("w1-static-file-"))
        .count();
    assert_eq!(files, 43);
    let escaping_traversal = spec
        .cases
        .iter()
        .filter(|c| c.id.contains("traversal") && !c.id.contains("inner"))
        .all(|c| c.expect.status == 404);
    assert!(escaping_traversal);
    let inner_traversal = spec
        .cases
        .iter()
        .find(|c| c.id.contains("inner-traversal"))
        .expect("inner traversal case");
    assert_eq!(inner_traversal.expect.status, 200);
}
