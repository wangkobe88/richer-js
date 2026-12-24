//! M5-T9 engine fixture harness (`rust/fixtures/engine/**`,
//! abstract-engine-mechanisms.md §13.3 / §16.2; schema `m5-engine-case/v1`).
//!
//! Scope of this slice: schema validation + index sha256 + coverage consistency
//! + executable replay for the ops implemented here (`initialize`, `start`,
//! `stop`, `emit_factors_updated`, `advance_timers_ms`). Unsupported ops or
//! unmodeled inputs fail loud — this harness never fabricates a pass.
//! JS-oracle recording (`scripts/rust-parity/record-m5-engine-fixtures.cjs`) is
//! still pending; currently only Rust-spec `eng-gate0-*` fixtures are indexed.

mod m5_orchestration_support;

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::PathBuf;

use m5_orchestration_support::*;
use richer_engine::r#abstract::lifecycle::EngineMode;
use serde_json::{json, Value};

// ───────────────────────────── sha256 (test-only) ─────────────────────────────

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];
    let mut msg = data.to_vec();
    let bit_len = (data.len() as u64) * 8;
    msg.push(0x80);
    while msg.len() % 64 != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let mut a = h[0];
        let mut b = h[1];
        let mut c = h[2];
        let mut d = h[3];
        let mut e = h[4];
        let mut f = h[5];
        let mut g = h[6];
        let mut hh = h[7];
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);
            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = String::new();
    for x in h.iter() {
        out.push_str(&format!("{:08x}", x));
    }
    out
}

// ───────────────────────────── fixture loading ─────────────────────────────

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .unwrap_or_else(|_| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../.."))
}

fn engine_fixture_dir() -> PathBuf {
    repo_root().join("rust/fixtures/engine")
}

#[derive(Debug, Clone)]
struct IndexEntry {
    id: String,
    file: String,
    sha256: String,
    areas: Vec<String>,
    coverage: Value,
    tags: Vec<String>,
    oracle: Option<String>,
}

impl IndexEntry {
    fn from_json(v: &Value) -> Result<Self, String> {
        let s = |k: &str| -> Result<String, String> {
            v.get(k)
                .and_then(|x| x.as_str())
                .map(|x| x.to_string())
                .ok_or_else(|| format!("index entry missing string {k}: {v}"))
        };
        let arr = |k: &str| -> Vec<String> {
            v.get(k)
                .and_then(|x| x.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|x| x.as_str().map(|s| s.to_string()))
                        .collect()
                })
                .unwrap_or_default()
        };
        let coverage = v.get("coverage").cloned().unwrap_or_else(|| json!({}));
        Ok(Self {
            id: s("id")?,
            file: s("file")?,
            sha256: s("sha256")?,
            areas: arr("areas"),
            coverage,
            tags: arr("tags"),
            oracle: v.get("oracle").and_then(|x| x.as_str()).map(|x| x.to_string()),
        })
    }
}

fn load_index() -> Result<Vec<IndexEntry>, String> {
    let path = engine_fixture_dir().join("index.json");
    let text = fs::read_to_string(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let v: Value = serde_json::from_str(&text).map_err(|e| format!("parse index: {e}"))?;
    let arr = match &v {
        Value::Array(a) => a.clone(),
        Value::Object(m) => m
            .get("cases")
            .and_then(|c| c.as_array())
            .cloned()
            .ok_or_else(|| "index.json must be array or object with cases".to_string())?,
        _ => return Err("index.json must be array or object".to_string()),
    };
    arr.iter().map(IndexEntry::from_json).collect()
}

fn load_case(entry: &IndexEntry) -> Result<Value, String> {
    let path = engine_fixture_dir().join(&entry.file);
    let bytes = fs::read(&path).map_err(|e| format!("read {}: {e}", path.display()))?;
    let actual = sha256_hex(&bytes);
    if actual != entry.sha256 {
        return Err(format!(
            "fixture {} sha256 mismatch: index={} actual={}",
            entry.id, entry.sha256, actual
        ));
    }
    let text = String::from_utf8(bytes).map_err(|e| format!("utf8: {e}"))?;
    serde_json::from_str(&text).map_err(|e| format!("parse {}: {e}", entry.id))
}

// ───────────────────────────── replay harness ─────────────────────────────

struct RunResult {
    init_error: Option<String>,
    ops_error: Option<String>,
    world: Option<World>,
}

fn check_unmodeled_inputs(input: &Value) -> Result<(), String> {
    // Inputs that the harness does not apply must be absent/empty, never ignored.
    if let Some(db) = input.get("db").and_then(|v| v.as_object()) {
        for (k, v) in db {
            if k == "strategy_library" {
                continue;
            }
            let empty = match v {
                Value::Array(a) => a.is_empty(),
                Value::Object(m) => m.is_empty(),
                Value::Null => true,
                _ => false,
            };
            if !empty {
                return Err(format!("unsupported db seed: {k}"));
            }
        }
    }
    for k in [
        "gate_responses",
        "trader_script",
        "chain_rpc_script",
        "collector_script",
        "external_watcher_script",
        "async_completion_order",
        "ids",
        "fa",
    ] {
        if let Some(v) = input.get(k) {
            let empty = match v {
                Value::Null => true,
                Value::Array(a) => a.is_empty(),
                Value::Object(m) => m.is_empty(),
                _ => false,
            };
            if !empty {
                return Err(format!("unsupported input section: {k}"));
            }
        }
    }
    if let Some(env) = input.get("env") {
        if !matches!(env, Value::Null) {
            return Err("unsupported input section: env".to_string());
        }
    }
    Ok(())
}

fn supported_call_counts(world: Option<&World>) -> BTreeMap<String, i64> {
    let mut out = BTreeMap::new();
    let mut set = |k: &str, v: i64| {
        out.insert(k.to_string(), v);
    };
    if let Some(w) = world {
        let hub = w.live.lock().unwrap();
        let buys = hub
            .calls
            .iter()
            .filter(|c| matches!(c, LiveCall::Buy { .. }))
            .count() as i64;
        let sells = hub
            .calls
            .iter()
            .filter(|c| matches!(c, LiveCall::Sell { .. }))
            .count() as i64;
        drop(hub);
        set("trader.buyToken", buys);
        set("trader.sellToken", sells);
        let gate = w.gate.0.borrow();
        set(
            "gate.prepare",
            gate.calls.iter().filter(|c| c.as_str() == "prepare").count() as i64,
        );
        set(
            "gate.fp",
            gate.calls.iter().filter(|c| c.as_str() == "fp").count() as i64,
        );
        set("preBuyCheck", 0);
        set("gmgn", 0);
        set("narrative", 0);
        set("opb", 0);
        set("corpus", 0);
    } else {
        for k in [
            "trader.buyToken",
            "trader.sellToken",
            "gate.prepare",
            "gate.fp",
            "preBuyCheck",
            "gmgn",
            "narrative",
            "opb",
            "corpus",
        ] {
            set(k, 0);
        }
    }
    out
}

fn run_fixture(case: &Value) -> Result<RunResult, String> {
    if case.get("schema").and_then(|v| v.as_str()) != Some("m5-engine-case/v1") {
        return Err("schema must be m5-engine-case/v1".to_string());
    }
    let input = case.get("input").ok_or("missing input")?;
    check_unmodeled_inputs(input)?;
    let eng = input.get("engine").ok_or("missing input.engine")?;
    let class = eng.get("class").and_then(|v| v.as_str()).unwrap_or("");
    if class != "fourmeme" && class != "flap" {
        return Err(format!("unsupported engine class: {class}"));
    }
    let trading_mode = eng.get("trading_mode").and_then(|v| v.as_str()).unwrap_or("virtual");
    let mode = match trading_mode {
        "virtual" => EngineMode::Virtual,
        "live" => EngineMode::Live,
        other => return Err(format!("unsupported trading_mode: {other}")),
    };
    let experiment = eng.get("experiment").ok_or("missing input.engine.experiment")?;
    let exp_id = experiment.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if exp_id != "exp-1" {
        return Err(format!("unsupported experiment id (harness World assumes exp-1): {exp_id}"));
    }
    let config = experiment.get("config").cloned().unwrap_or_else(|| json!({}));
    let strategy_id = config.get("strategyId").and_then(|v| v.as_str()).unwrap_or("");
    let pack = input
        .get("db")
        .and_then(|d| d.get("strategy_library"))
        .and_then(|v| v.as_array())
        .and_then(|arr| {
            arr.iter()
                .find(|p| p.get("id").and_then(|v| v.as_str()) == Some(strategy_id))
                .or_else(|| arr.first())
        })
        .cloned()
        .ok_or_else(|| "missing strategy pack in input.db.strategy_library".to_string())?;
    let base_config = eng.get("base_config").cloned().unwrap_or_else(|| json!({}));
    let start_ms = input
        .get("clock")
        .and_then(|c| c.get("start_ms"))
        .and_then(|v| v.as_f64())
        .unwrap_or(1_700_000_000_000.0);

    let mut world: Option<World> = None;
    let mut init_error: Option<String> = None;
    let mut ops_error: Option<String> = None;
    let script = case
        .get("script")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for op_val in script {
        let op = op_val.get("op").and_then(|v| v.as_str()).unwrap_or("");
        match op {
            "initialize" => {
                let mut w = World::new(WorldOpts {
                    mode,
                    start_ms,
                    ..WorldOpts::default()
                });
                w.inject_live_wallet = false;
                w.engine.ports.base_root = base_config.clone();
                if let Some(ib) = eng
                    .get("engine_config")
                    .and_then(|c| c.get("initialBalance"))
                    .and_then(|v| v.as_f64())
                {
                    w.engine.initial_balance = Some(ib);
                }
                match w.init(pack.clone(), config.clone()) {
                    Ok(()) => world = Some(w),
                    Err(e) => {
                        init_error = Some(e);
                        break;
                    }
                }
            }
            "start" => match world.as_mut() {
                Some(w) => {
                    if let Err(e) = w.engine.start() {
                        ops_error = Some(format!("start: {}", e.message()));
                        break;
                    }
                }
                None => return Err("start before initialize".to_string()),
            },
            "stop" => match world.as_mut() {
                Some(w) => w.engine.stop(),
                None => return Err("stop before initialize".to_string()),
            },
            "emit_factors_updated" => {
                let w = world.as_mut().ok_or("emit_factors_updated before initialize")?;
                let token = op_val
                    .get("token")
                    .and_then(|v| v.as_str())
                    .ok_or("emit_factors_updated.token required")?;
                let factors_key = op_val
                    .get("factors_key")
                    .and_then(|v| v.as_str())
                    .unwrap_or(token);
                let entry = input
                    .get("fa")
                    .and_then(|f| f.get("build_factor_results"))
                    .and_then(|m| m.get(factors_key))
                    .ok_or_else(|| format!("fa.build_factor_results missing key {factors_key}"))?;
                let factors = entry.get("factors").cloned().unwrap_or_else(|| entry.clone());
                let tick = op_val.get("tick").cloned();
                let factors_js = jsv(factors);
                w.engine
                    .on_factors_updated(token, &factors_js, tick.as_ref());
            }
            "advance_timers_ms" => {
                let w = world.as_mut().ok_or("advance_timers_ms before initialize")?;
                let ms = op_val.get("ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                w.advance_and_fire(ms);
            }
            other => {
                return Err(format!("unsupported op: {other}"));
            }
        }
    }
    Ok(RunResult {
        init_error,
        ops_error,
        world,
    })
}

fn verify_expect(case: &Value, run: &RunResult) -> Result<(), String> {
    let expect = case.get("expect").ok_or("missing expect")?;
    let exit = expect.get("exit").and_then(|v| v.as_str()).unwrap_or("");
    match exit {
        "startup_fail_fast" => {
            let err = match &run.init_error {
                Some(e) => e,
                None => return Err("expected startup_fail_fast but initialize succeeded".to_string()),
            };
            if let Some(code) = expect.get("error_code").and_then(|v| v.as_str()) {
                if !err.contains(code) {
                    return Err(format!("error_code {code} not in error message: {err}"));
                }
            }
            if let Some(contains) = expect.get("error_contains").and_then(|v| v.as_array()) {
                let mut pos = 0usize;
                for item in contains {
                    let needle = item.as_str().ok_or("error_contains must be strings")?;
                    match err[pos..].find(needle) {
                        Some(idx) => pos += idx + needle.len(),
                        None => {
                            return Err(format!(
                                "error_contains missing/out-of-order: {needle}\nin: {err}"
                            ))
                        }
                    }
                }
            }
            if run.world.is_some() {
                return Err("startup_fail_fast must not produce an initialized engine".to_string());
            }
        }
        "ok" => {
            if let Some(e) = &run.init_error {
                return Err(format!("unexpected initialize error: {e}"));
            }
            if let Some(e) = &run.ops_error {
                return Err(format!("unexpected ops error: {e}"));
            }
            if run.world.is_none() {
                return Err("expected ok but no engine initialized".to_string());
            }
        }
        other => return Err(format!("unsupported expect.exit: {other}")),
    }
    if let Some(counts) = expect.get("call_counts").and_then(|v| v.as_object()) {
        let actual = supported_call_counts(run.world.as_ref());
        for (k, v) in counts {
            let want = v.as_i64().ok_or_else(|| format!("call_counts.{k} must be integer"))?;
            match actual.get(k) {
                Some(got) => {
                    if *got != want {
                        return Err(format!("call_counts.{k}: expected {want}, got {got}"));
                    }
                }
                None => return Err(format!("unsupported call_counts key: {k}")),
            }
        }
    }
    if let Some(de) = expect.get("db_effects") {
        let non_empty = de.as_object().map(|m| {
            m.iter().any(|(_, v)| match v {
                Value::Array(a) => !a.is_empty(),
                Value::Object(o) => !o.is_empty(),
                Value::Null => false,
                _ => true,
            })
        }).unwrap_or(false);
        if non_empty {
            return Err("db_effects assertions not implemented in this harness".to_string());
        }
    }
    if let Some(obs) = expect.get("observation_exclude") {
        if !obs.is_array() {
            return Err("observation_exclude must be array".to_string());
        }
    }
    Ok(())
}

// ───────────────────────────── tests ─────────────────────────────

#[test]
fn fixture_index_hashes_schema_and_coverage_are_consistent() {
    let entries = load_index().expect("index load");
    assert!(!entries.is_empty(), "engine fixture index must not be empty");
    let mut ids = BTreeSet::new();
    for entry in &entries {
        assert!(ids.insert(entry.id.clone()), "duplicate fixture id {}", entry.id);
        let case = load_case(entry).unwrap_or_else(|e| panic!("{}", e));
        assert_eq!(case["schema"], "m5-engine-case/v1");
        assert_eq!(case["id"], entry.id.as_str());
        assert_eq!(
            case.get("areas").cloned().unwrap_or_else(|| json!([])),
            json!(entry.areas)
        );
        assert_eq!(
            case.get("coverage").cloned().unwrap_or_else(|| json!({})),
            entry.coverage
        );
        assert_eq!(
            case.get("oracle").and_then(|v| v.as_str()).map(|s| s.to_string()),
            entry.oracle
        );
        assert!(entry.tags.iter().all(|t| !t.is_empty()));
    }

    // coverage.json: section maps item -> [fixtureId]
    let cov_path = engine_fixture_dir().join("coverage.json");
    let cov_text = fs::read_to_string(&cov_path).expect("coverage.json");
    let cov: Value = serde_json::from_str(&cov_text).expect("parse coverage.json");
    let obj = cov.as_object().expect("coverage object");
    for required in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
        assert!(obj.get(required).map(|v| v.is_object()).unwrap_or(false), "coverage.{required} must be object");
    }
    // build merged coverage from fixtures
    let mut expected: BTreeMap<String, BTreeMap<String, Vec<String>>> = BTreeMap::new();
    for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
        expected.insert(sec.to_string(), BTreeMap::new());
    }
    for entry in &entries {
        let case = load_case(entry).expect("case reload");
        let c = case.get("coverage").and_then(|v| v.as_object()).expect("coverage object");
        for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
            let arr = c.get(sec).and_then(|v| v.as_array()).expect("coverage array");
            let dst = expected.get_mut(sec).expect("section");
            for item in arr {
                let s = item.as_str().expect("coverage item string");
                dst.entry(s.to_string()).or_default().push(entry.id.clone());
            }
        }
    }
    for sec in ["pointTypes", "sellPointTypes", "gateArms", "factorKeys"] {
        let got: BTreeMap<String, Vec<String>> = serde_json::from_value(cov[sec].clone())
            .unwrap_or_else(|e| panic!("coverage.{sec} shape: {e}"));
        let exp = expected.get(sec).cloned().unwrap_or_default();
        assert_eq!(got, exp, "coverage.json.{sec} must equal merged fixture coverage");
    }

    // every covered item must exist in the matrix universe; un-covered items are
    // reported by the coverage gate separately (M5-T9 JS recording pending).
    let matrix_path = repo_root().join("docs/rust-migration/pointtype-arm-matrix.json");
    if matrix_path.exists() {
        let matrix: Value =
            serde_json::from_str(&fs::read_to_string(&matrix_path).expect("matrix")).expect("matrix json");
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
        for (sec, universe) in [
            ("pointTypes", &pts),
            ("sellPointTypes", &spts),
            ("gateArms", &arms),
            ("factorKeys", &keys),
        ] {
            for item in expected.get(sec).map(|m| m.keys().cloned().collect::<Vec<_>>()).unwrap_or_default() {
                assert!(universe.contains(&item), "coverage.{sec} unknown item {item}");
            }
        }
        assert_eq!(pts.len(), 29);
        assert_eq!(spts.len(), 7);
        assert_eq!(arms.len(), 119);
        assert_eq!(keys.len(), 490);
    }
}

#[test]
fn fixture_runner_replays_indexed_cases() {
    let args: Vec<String> = std::env::args().collect();
    let only_case = args
        .windows(2)
        .find(|w| w[0] == "--case")
        .map(|w| w[1].clone());
    let entries = load_index().expect("index load");
    let mut ran = 0usize;
    for entry in &entries {
        if let Some(only) = &only_case {
            if only != &entry.id {
                continue;
            }
        }
        let case = load_case(entry).unwrap_or_else(|e| panic!("{}", e));
        let run = run_fixture(&case).unwrap_or_else(|e| panic!("{}: harness error: {e}", entry.id));
        verify_expect(&case, &run).unwrap_or_else(|e| panic!("{}: {e}", entry.id));
        ran += 1;
    }
    if let Some(only) = only_case {
        assert!(ran == 1, "case {only} not found in index");
    } else {
        assert!(ran >= 2);
    }
}

#[test]
fn fixture_runner_refuses_unmodeled_inputs_and_unsupported_ops() {
    let mut case = json!({
        "schema": "m5-engine-case/v1",
        "id": "probe",
        "input": {
            "engine": {
                "class": "fourmeme",
                "trading_mode": "virtual",
                "experiment": {"id": "exp-1", "config": {"strategyId": "p"}}
            },
            "db": {"strategy_library": [{"id": "p", "definition": {"buyLegs": [{"condition": "tokenAgeSec >= 3"}], "sellLegs": [{"condition": "profitPercent >= 20", "cards": 1, "bypassDebounce": true}]}}], "trades": [{"x": 1}]}
        },
        "script": [{"op": "initialize"}],
        "expect": {"exit": "ok"}
    });
    let err = match run_fixture(&case) {
        Err(e) => e,
        Ok(_) => panic!("expected unsupported db seed error"),
    };
    assert!(err.contains("unsupported db seed: trades"), "{err}");
    case["input"]["db"]["trades"] = json!([]);
    case["script"] = json!([{"op": "initialize"}, {"op": "emit_external_price"}]);
    let err = match run_fixture(&case) {
        Err(e) => e,
        Ok(_) => panic!("expected unsupported op error"),
    };
    assert!(err.contains("unsupported op: emit_external_price"), "{err}");
}
