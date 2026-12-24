//! Fixture-driven regression for M2-T2/T3/T4 small fixtures and shared
//! `eng-gate0-*` fixtures (zero DB/network).

use std::path::{Path, PathBuf};

use richer_backtest::data_sources::*;
use richer_backtest::gate0::{check_gate0_config, json_value_to_js_val, Gate0Input};
use richer_backtest::js_json::{self, JsonValue};
use richer_backtest::logging::RecordingLogger;
use richer_backtest::runtime::RecordingSleeper;
use richer_backtest::tick_cache::codec::TickCacheError;
use richer_backtest::tick_cache::sidecar::{GradRow, GraduationSource};
use richer_engine::r#abstract::strategy_pack::{
    assemble_backtest_strategy_array, resolve_strategy_pack_with_gate0, Gate0ConfigInput,
};
use richer_engine::traits::{RepoResult, StrategyPackRepo};
use richer_strategy::strategy::value::JsVal;
use serde_json::Value;

fn fixtures_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures")
}

fn parse(path: &Path) -> Value {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("read {}: {}", path.display(), e));
    serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", path.display(), e))
}

struct RowRepo {
    rows: Vec<Value>,
}
impl StrategyPackRepo for RowRepo {
    fn find_by_id(&self, id: &str) -> RepoResult<Option<Value>> {
        Ok(self
            .rows
            .iter()
            .find(|r| r.get("id").and_then(|v| v.as_str()) == Some(id))
            .cloned())
    }
}

fn jsv(v: &Value) -> JsVal {
    JsVal::from_json_value(v)
}

#[test]
fn shared_eng_gate0_fixtures_all_pass() {
    let dir = fixtures_root().join("engine/fixtures");
    let mut count = 0usize;
    for entry in std::fs::read_dir(&dir).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().to_string();
        if !name.starts_with("eng-gate0-") || !name.ends_with(".json") {
            continue;
        }
        count += 1;
        let fx = parse(&path);
        let cfg_v = &fx["input"]["engine"]["experiment"]["config"];
        let exp_id = fx["input"]["engine"]["experiment"]["id"].as_str().unwrap();
        let cfg = jsv(cfg_v);
        let rows = fx["input"]["db"]["strategy_library"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        let repo = RowRepo { rows };
        let input = Gate0ConfigInput {
            experiment_config: &cfg,
            resolved_platforms: None,
            token_meta_platforms: &[],
        };
        let result = resolve_strategy_pack_with_gate0(
            &cfg,
            &JsVal::String(exp_id.to_string()),
            "2026-12-01T00:00:00.000Z",
            &repo,
            &input,
        );
        let exit = fx["expect"]["exit"].as_str().unwrap();
        if exit == "ok" {
            assert!(
                result.is_ok(),
                "{}: expected ok, got {:?}",
                name,
                result.err().map(|e| e.message().to_string())
            );
        } else {
            let err = result.err().unwrap_or_else(|| panic!("{}: expected fail-fast", name));
            assert_eq!(
                err.code(),
                Some(fx["expect"]["error_code"].as_str().unwrap()),
                "{}: code",
                name
            );
            let msg = err.message().to_string();
            let mut last = 0usize;
            for needle in fx["expect"]["error_contains"].as_array().unwrap() {
                let needle = needle.as_str().unwrap();
                let pos = msg[last..]
                    .find(needle)
                    .unwrap_or_else(|| panic!("{}: message missing {:?}: {}", name, needle, msg));
                last += pos + needle.len();
            }
        }
    }
    assert!(count >= 5, "expected eng-gate0 fixtures, got {}", count);
}

#[test]
fn m2_fixture_index_and_cross_slice_fixtures() {
    let root = fixtures_root().join("backtest");
    let index = parse(&root.join("fixture-index.json"));
    let fixtures = index["fixtures"].as_array().unwrap();
    assert!(fixtures.len() >= 7);
    for e in fixtures {
        let file = root.join(e["file"].as_str().unwrap());
        assert!(file.exists(), "missing fixture {}", file.display());
        let fx = parse(&file);
        let fid = e["id"].as_str().unwrap();
        let slice = fx["slice"].as_str().unwrap();
        assert!(fid.starts_with(&format!("bt-")));
        assert_eq!(e["slice"].as_str().unwrap(), slice);
        assert!(fx.get("versions").is_some(), "{} missing versions", fid);
        assert!(fx.get("coverage").is_some(), "{} missing coverage", fid);
        assert_eq!(fx["expectMode"], "exact");
    }

    // M2-T2 source meta fixture
    let fx = parse(&root.join("M2-T2/bt-t2-source-meta-001.json"));
    struct OnePage {
        rows: Vec<JsonValue>,
    }
    impl MetadataQueryClient for OnePage {
        fn source_experiment_tokens_page(
            &mut self,
            _: &str,
            _: usize,
            _: usize,
        ) -> Result<Vec<JsonValue>, TickCacheError> {
            Ok(self.rows.clone())
        }
        fn case_collection(&mut self, _: &str) -> Result<Option<JsonValue>, TickCacheError> {
            Ok(None)
        }
        fn case_member_precheck(
            &mut self,
            _: &str,
            _: usize,
        ) -> Result<Vec<JsonValue>, TickCacheError> {
            Ok(vec![])
        }
        fn case_member_count(&mut self, _: &str) -> Result<Option<f64>, TickCacheError> {
            Ok(None)
        }
        fn case_member_page(
            &mut self,
            _: &str,
            _: usize,
            _: usize,
        ) -> Result<Vec<JsonValue>, TickCacheError> {
            Ok(vec![])
        }
    }
    let mut rows = Vec::new();
    for r in fx["input"]["rows"].as_array().unwrap() {
        rows.push(js_json::parse_json(&r.to_string()).unwrap());
    }
    let ignore = fx["input"]["ignoreLaunchPriceBnb"].as_bool().unwrap();
    let map =
        load_token_metadata_from_source_experiment(&mut OnePage { rows }, "src-1", ignore).unwrap();
    let expected = fx["expected"].as_object().unwrap();
    for (addr, exp) in expected {
        let got = map.get(addr).unwrap();
        for (k, v) in exp.as_object().unwrap() {
            let g = got.get(k).unwrap();
            if let Some(n) = v.as_f64() {
                assert!((g.as_f64().unwrap() - n).abs() < 1e-12, "{}.{}", addr, k);
            } else if let Some(s) = v.as_str() {
                assert_eq!(g.as_str(), Some(s), "{}.{}", addr, k);
            }
        }
    }

    // M2-T2 grad tie fixture
    let fx = parse(&root.join("M2-T2/bt-quirk-grad-tie.json"));
    struct GradRows(Vec<GradRow>);
    impl GraduationSource for GradRows {
        fn fetch_batch(
            &mut self,
            _: Option<&str>,
            _: &[String],
        ) -> Result<Vec<GradRow>, TickCacheError> {
            Ok(self.0.clone())
        }
    }
    let rows: Vec<GradRow> = fx["input"]["batches"][0]["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| GradRow {
            token_address: js_json::parse_json(&r["token_address"].to_string()).unwrap(),
            payload: js_json::parse_json(&r["payload"].to_string()).unwrap(),
            block_time: js_json::parse_json(&r["block_time"].to_string()).unwrap(),
        })
        .collect();
    let addrs: Vec<String> = fx["input"]["addresses"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    let logger = RecordingLogger::new();
    let sleeper = RecordingSleeper::new();
    struct Fixed;
    impl richer_backtest::determinism::Clock for Fixed {
        fn now_ms(&self, _: richer_backtest::determinism::ClockSite) -> Result<i64, richer_backtest::determinism::ClockError> {
            Ok(0)
        }
    }
    let fixed = Fixed;
    let cfg = GraduationLoadConfig {
        addresses: &addrs,
        platforms: &[],
        scope_key: None,
        tick_cache_available: false,
        frozen: false,
        start_ms: fx["input"]["window"]["startMs"].as_f64(),
        end_ms: fx["input"]["window"]["endMs"].as_f64(),
        case_collection_id: None,
        cache_dir: Path::new("."),
        experiment_id: None,
        clock: &fixed,
        logger: &logger,
        sleeper: &sleeper,
    };
    let events = load_graduation_events(&mut GradRows(rows), &cfg, &mut GraduationTrace::default()).unwrap();
    let exp_events = fx["expected"]["sortedEvents"].as_array().unwrap();
    assert_eq!(events.len(), exp_events.len());
    for (i, e) in exp_events.iter().enumerate() {
        assert_eq!(events[i].token, e["token"].as_str().unwrap());
        assert_eq!(events[i].ts_ms, e["tsMs"].as_f64().unwrap());
    }

    // M2-T2 Q-CASE-2 fixture
    let fx = parse(&root.join("M2-T2/bt-quirk-case-count-null.json"));
    struct NullCount;
    impl MetadataQueryClient for NullCount {
        fn source_experiment_tokens_page(&mut self, _: &str, _: usize, _: usize) -> Result<Vec<JsonValue>, TickCacheError> { Ok(vec![]) }
        fn case_collection(&mut self, _: &str) -> Result<Option<JsonValue>, TickCacheError> { Ok(None) }
        fn case_member_precheck(&mut self, _: &str, _: usize) -> Result<Vec<JsonValue>, TickCacheError> { Ok(vec![]) }
        fn case_member_count(&mut self, _: &str) -> Result<Option<f64>, TickCacheError> { Ok(None) }
        fn case_member_page(&mut self, _: &str, _: usize, _: usize) -> Result<Vec<JsonValue>, TickCacheError> { Ok(vec![]) }
    }
    let logger = RecordingLogger::new();
    let map = load_token_metadata_from_case_set(
        &mut NullCount,
        fx["input"]["collectionId"].as_str().unwrap(),
        fx["input"]["caseName"].as_str().unwrap(),
        false,
        &logger,
        None,
    )
    .unwrap();
    assert_eq!(map.len(), fx["expected"]["tokenMetaSize"].as_u64().unwrap() as usize);
    assert_eq!(
        logger.messages().last().unwrap().1,
        fx["expected"]["lastLog"].as_str().unwrap()
    );

    // M2-T3 assembly fixture
    let fx = parse(&root.join("M2-T3/bt-t3-strategy-assembly-001.json"));
    let sc = js_json::parse_json(&fx["input"]["strategiesConfig"].to_string()).unwrap();
    let arr = assemble_backtest_strategy_array(&json_value_to_js_val(&sc));
    assert_eq!(arr.len(), fx["expected"]["arrayLen"].as_u64().unwrap() as usize);
    let keys: Vec<String> = arr[0].keys().into_iter().map(|s| s.to_string()).collect();
    let exp_keys: Vec<String> = fx["expected"]["buyKeys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_str().unwrap().to_string())
        .collect();
    assert_eq!(keys, exp_keys);
    assert_eq!(
        arr[0].prop("id").as_str(),
        Some(fx["expected"]["buyId"].as_str().unwrap())
    );
    assert_eq!(
        arr[1].prop("id").as_str(),
        Some(fx["expected"]["sellId"].as_str().unwrap())
    );
    assert_eq!(arr[0].prop("stalledScanAfterSec"), JsVal::Undefined);
    assert_eq!(arr[0].prop("pointType"), JsVal::Undefined);

    // M2-T3 M2-only gate0 fail-fast fixture (backtest.knownFactorShortCircuit)
    let fx = parse(&root.join("M2-T3/bt-t1-gate0-failfast-001.json"));
    let cfg_js = js_json::parse_json(&fx["config"]["experiment"]["config"].to_string()).unwrap();
    let cfg_v = json_value_to_js_val(&cfg_js);
    let input = Gate0Input {
        experiment_config: &cfg_v,
        pack: None,
        platforms: None,
        has_gang_token_meta: false,
    };
    let err = check_gate0_config(&input).unwrap_err();
    assert_eq!(err.code, fx["expect"]["error_code"].as_str().unwrap());
    for needle in fx["expect"]["error_contains"].as_array().unwrap() {
        assert!(err.message.contains(needle.as_str().unwrap()), "{}", err.message);
    }

    // M2-T4 loop fixture sanity (full behavior covered in m2_t4_replay)
    let fx = parse(&root.join("M2-T4/bt-t4-loop-001.json"));
    assert_eq!(fx["expected"]["dustTicksSkipped"], 1);
    assert!(fx["expected"]["stageOrder"].as_array().unwrap().len() >= 10);
}
