//! M1-T3 core modules JS↔Rust fixture parity (零 DB 零网络).
//!
//! Reads `rust/fixtures/core/{block-clock,buy-signal-throttle,fp-retry-tracker,
//! platforms,replay-yield,sell-confirm-debouncer,sell-debounce,tick-debouncer}.json`
//! (schemaVersion 1, encoded with `$jsNumber`/`$jsUndefined`/`$jsSet`/`$jsThrow`),
//! executes the Rust APIs and compares against the recorded JS oracle via
//! `richer_core::compare` (float abs/rel 1e-9; encoded markers exact).

use std::fs;
use std::path::PathBuf;

use richer_core::block_clock::{BlockClock, DEFAULT_BLOCK_INTERVAL_MS};
use richer_core::buy_signal_throttle::BuySignalThrottle;
use richer_core::compare::{compare_json, CompareOptions};
use richer_core::error::RicherError;
use richer_core::fp_retry_tracker::{FpRegisterInput, FpRetryTracker, FpRecordResult, FpTickCheck};
use richer_core::js::{self, JsNum};
use richer_core::platforms::{resolve_platforms_value, DUAL_PLATFORM};
use richer_core::replay_yield::{
    format_yield_log, PendingYield, ReplayYieldStats, ReplayYielder, REPLAY_YIELD_SLICE_MS,
};
use richer_core::sell_confirm_debouncer::{
    SellConfirmDebouncer, SellLegOpts,
};
use richer_core::sell_debounce::{
    max_sell_debounce_ms, resolve_sell_leg_debounce, retired_sell_debounce_keys,
    sell_debounce_bypass_trace, sell_debounce_fire_trace, sell_debouncer_ctor_params,
    sell_leg_debounce_by_type, summarize_sell_leg_debounce, FireInfo,
    RETIRED_WS_SELL_DEBOUNCE_KEYS,
};
use richer_core::tick_debouncer::TickDebouncer;
use richer_core::timer::{FakeScheduler, FiredTimer};
use serde_json::{json, Map, Value};

const FIXTURE_DIR_REL: &str = "../../fixtures/core";

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join(FIXTURE_DIR_REL)
}

fn load_fixture(file: &str) -> Value {
    let path = fixture_dir().join(file);
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("无法读取 fixture {}: {e}", path.display()));
    serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("fixture JSON 解析失败 {}: {e}", path.display()))
}

struct Report {
    name: &'static str,
    total: usize,
    compared: usize,
    passed: usize,
    skipped: usize,
    diffs: Vec<String>,
}

impl Report {
    fn new(name: &'static str) -> Self {
        Self {
            name,
            total: 0,
            compared: 0,
            passed: 0,
            skipped: 0,
            diffs: Vec::new(),
        }
    }

    fn check(&mut self, id: &str, expected: &Value, actual: &Value) {
        self.compared += 1;
        let diffs = compare_json(expected, actual, &CompareOptions::default());
        if diffs.is_empty() {
            self.passed += 1;
        } else {
            for d in diffs.into_iter().take(3) {
                self.diffs.push(format!(
                    "case={} path={} reason={} expected={} actual={}",
                    id,
                    d.path,
                    d.reason,
                    d.js.unwrap_or_else(|| "<missing>".into()),
                    d.rust.unwrap_or_else(|| "<missing>".into())
                ));
            }
        }
    }

    fn finish(self) {
        if !self.diffs.is_empty() {
            println!(
                "[core_fixtures_parity] {} DIFFS: {}",
                self.name,
                self.diffs.len()
            );
            for d in self.diffs.iter().take(120) {
                println!("  {d}");
            }
        }
        println!(
            "[core_fixtures_parity] {}: total={} compared={} passed={} skipped_jsOnly={} diffs={}",
            self.name,
            self.total,
            self.compared,
            self.passed,
            self.skipped,
            self.diffs.len()
        );
        assert!(
            self.diffs.is_empty(),
            "{}: {} parity diff(s)",
            self.name,
            self.diffs.len()
        );
    }
}

fn is_js_only(case: &Value) -> bool {
    match case.get("jsOnly") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => false,
        Some(Value::Bool(true)) => true,
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

fn val_to_f64(v: &Value) -> f64 {
    js::js_number_parse(v)
}

fn throw_from_error(err: &RicherError) -> Value {
    json!({"$jsThrow": {"name": err.js_name(), "message": err.to_string()}})
}

fn single_result<T, F>(f: F) -> Value
where
    F: FnOnce() -> Result<T, RicherError>,
    T: serde::Serialize,
{
    match f() {
        Ok(v) => serde_json::to_value(v).unwrap(),
        Err(e) => throw_from_error(&e),
    }
}

fn single_with_closure() -> Value {
    Value::Null
}

// ───────────────────────── block-clock ─────────────────────────

fn mulberry32(seed: u32) -> impl FnMut() -> f64 {
    let mut a = seed;
    move || {
        a = a.wrapping_add(0x6D2B_79F5);
        let mut t = a;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        ((t ^ (t >> 14)) as f64) / 4_294_967_296.0
    }
}

fn block_clock_ctor_value(case: &Value) -> Result<BlockClock, RicherError> {
    if let Some(ctor) = case.get("ctor") {
        BlockClock::from_value(Some(ctor))
    } else {
        BlockClock::new(None)
    }
}

fn run_random_streams(input: &Value) -> Value {
    let seed = input["seed"].as_u64().unwrap() as u32;
    let runs = input["runs"].as_u64().unwrap() as usize;
    let blocks = input["blocks"].as_u64().unwrap() as usize;
    let first_bn = input["firstBlockNumber"].as_f64().unwrap();
    let interval_ms = input["intervalMs"].as_f64().unwrap();
    let jitter_ms = input["jitterMs"].as_f64().unwrap();
    let start_ts = input["startTs"].as_f64().unwrap();
    let min_gap_bound = input["minGapBoundMs"].as_f64().unwrap();
    let converge_after = input["convergeAfterBlocks"].as_u64().unwrap() as usize;
    let converge_tol = input["convergeTolMs"].as_f64().unwrap();
    let mut rand = mulberry32(seed);
    let mut all_sec_ok = true;
    let mut mono = true;
    let mut gap_ok = true;
    let mut converge_ok = true;
    let mut min_gap = f64::INFINITY;
    let mut max_off_after20 = 0.0f64;
    for _run in 0..runs {
        let mut c = BlockClock::default();
        let p0 = rand() * 1000.0;
        let mut truth = start_ts + p0;
        let mut prev_vt = f64::NEG_INFINITY;
        let mut offs: Vec<f64> = Vec::with_capacity(blocks);
        for k in 0..blocks {
            let vt = c.time_of(
                Some(first_bn + k as f64),
                (truth / 1000.0).floor() * 1000.0,
            );
            if (vt / 1000.0).floor() != (truth / 1000.0).floor() {
                all_sec_ok = false;
            }
            if vt < prev_vt {
                mono = false;
            }
            if k > 0 {
                let g = vt - prev_vt;
                if g < min_gap_bound {
                    gap_ok = false;
                }
                if g < min_gap {
                    min_gap = g;
                }
            }
            offs.push((truth - vt).abs());
            prev_vt = vt;
            truth += interval_ms + (rand() - 0.5) * 2.0 * jitter_ms;
        }
        let after = &offs[converge_after.min(offs.len())..];
        if !after.is_empty() {
            for o in after {
                if *o > max_off_after20 {
                    max_off_after20 = *o;
                }
            }
            if after.iter().any(|o| *o >= converge_tol) {
                converge_ok = false;
            }
        }
    }
    json!({
        "allSecOk": all_sec_ok,
        "mono": mono,
        "gapOk": gap_ok,
        "convergeOk": converge_ok,
        "maxOffAfter20": js::encode_number_value(max_off_after20),
        "minGap": js::encode_number_value(min_gap),
    })
}

fn run_stall_stream(input: &Value) -> Value {
    let n = input["N"].as_u64().unwrap() as usize;
    let stall_every = input["stallEvery"].as_u64().unwrap() as usize;
    let first_bn = input["firstBlockNumber"].as_f64().unwrap();
    let start_ms = input["startMs"].as_f64().unwrap();
    let interval_ms = input["intervalMs"].as_f64().unwrap();
    let stall_extra = input["stallExtraMs"].as_f64().unwrap();
    let mut arr: Vec<(f64, f64)> = Vec::with_capacity(n);
    let mut t = start_ms;
    let mut extra = 0.0f64;
    for b in 0..n {
        arr.push((
            first_bn + b as f64,
            ((t + extra) / 1000.0).floor() * 1000.0,
        ));
        t += interval_ms;
        if (b + 1) % stall_every == 0 {
            extra += stall_extra;
        }
    }
    let run_stream = |interval: Option<f64>| -> Value {
        let mut c = match interval {
            None => BlockClock::default(),
            Some(v) => BlockClock::new(Some(v)).unwrap(),
        };
        let mut prev: Option<f64> = None;
        let mut min_gap = f64::INFINITY;
        for (bn, ts) in &arr {
            let vt = c.time_of(Some(*bn), *ts);
            if let Some(p) = prev {
                min_gap = min_gap.min(vt - p);
            }
            prev = Some(vt);
        }
        json!({
            "blockIntervalMs": js::encode_number_value(c.block_interval_ms()),
            "stats": serde_json::to_value(c.stats()).unwrap(),
            "cadence": serde_json::to_value(c.check_cadence()).unwrap(),
            "minGap": js::encode_number_value(min_gap),
        })
    };
    let last = arr[arr.len() - 1];
    let first = arr[0];
    let avg_interval = (last.1 - first.1) / (last.0 - first.0);
    json!({
        "avgInterval": js::encode_number_value(avg_interval),
        "proto": run_stream(None),
        "avgRun": run_stream(Some(avg_interval)),
    })
}

fn run_fast_stream(input: &Value) -> Value {
    let n = input["N"].as_u64().unwrap() as usize;
    let first_bn = input["firstBlockNumber"].as_f64().unwrap();
    let start_ms = input["startMs"].as_f64().unwrap();
    let interval_ms = input["intervalMs"].as_f64().unwrap();
    let override_interval = input["overrideIntervalMs"].as_f64().unwrap();
    let mut arr: Vec<(f64, f64)> = Vec::with_capacity(n);
    let mut t = start_ms;
    for b in 0..n {
        arr.push((first_bn + b as f64, (t / 1000.0).floor() * 1000.0));
        t += interval_ms;
    }
    let run_stream = |interval: Option<f64>| -> Value {
        let mut c = match interval {
            None => BlockClock::default(),
            Some(v) => BlockClock::new(Some(v)).unwrap(),
        };
        let mut prev: Option<f64> = None;
        let mut min_gap = f64::INFINITY;
        for (bn, ts) in &arr {
            let vt = c.time_of(Some(*bn), *ts);
            if let Some(p) = prev {
                min_gap = min_gap.min(vt - p);
            }
            prev = Some(vt);
        }
        json!({
            "blockIntervalMs": js::encode_number_value(c.block_interval_ms()),
            "stats": serde_json::to_value(c.stats()).unwrap(),
            "cadence": serde_json::to_value(c.check_cadence()).unwrap(),
            "minGap": js::encode_number_value(min_gap),
        })
    };
    json!({
        "run450": run_stream(None),
        "run440": run_stream(Some(override_interval)),
    })
}

fn run_block_clock_single(case: &Value) -> Value {
    let op = case.get("op").and_then(Value::as_str).unwrap_or("");
    match op {
        "DEFAULT_BLOCK_INTERVAL_MS" => {
            json!(js::encode_number_value(DEFAULT_BLOCK_INTERVAL_MS))
        }
        "ctor" => match block_clock_ctor_value(case) {
            Ok(c) => json!({"blockIntervalMs": js::encode_number_value(c.block_interval_ms())}),
            Err(e) => throw_from_error(&e),
        },
        "annotate" => {
            let mut clock = match block_clock_ctor_value(case) {
                Ok(c) => c,
                Err(e) => return throw_from_error(&e),
            };
            let input = case.get("input").cloned().unwrap_or(json!({}));
            let ticks_val = input.get("ticks").cloned().unwrap_or(json!([]));
            let repeat = input
                .get("repeat")
                .and_then(Value::as_u64)
                .unwrap_or(1) as usize;
            let mut ticks: Vec<Value> = match ticks_val {
                Value::Array(a) => a,
                other => vec![other],
            };
            let mut counts = Vec::new();
            for _ in 0..repeat {
                counts.push(clock.annotate(&mut ticks));
            }
            json!({
                "counts": counts,
                "ticks": Value::Array(ticks),
                "stats": serde_json::to_value(clock.stats()).unwrap(),
            })
        }
        "randomStreams" => run_random_streams(case.get("input").unwrap()),
        "stallStream" => run_stall_stream(case.get("input").unwrap()),
        "fastStream440" => run_fast_stream(case.get("input").unwrap()),
        other => panic!("unknown block-clock op {other}"),
    }
}

fn run_block_clock_state(case: &Value) -> Value {
    let mut clock = match block_clock_ctor_value(case) {
        Ok(c) => c,
        Err(e) => return throw_from_error(&e),
    };
    let mut transcript = Vec::new();
    for step in case["steps"].as_array().unwrap() {
        let op = step["op"].as_str().unwrap();
        let mut entry = Map::new();
        let ret_res: Result<Value, RicherError> = match op {
            "timeOf" => {
                let bn = step.get("blockNumber");
                let bt = val_to_f64(step.get("blockTimeMs").unwrap());
                let vt = clock.time_of_value(bn, bt);
                Ok(json!(js::encode_number_value(vt)))
            }
            "annotate" => {
                let mut ticks = step["ticks"].as_array().cloned().unwrap_or_default();
                Ok(json!(clock.annotate(&mut ticks)))
            }
            "checkCadence" => Ok(serde_json::to_value(clock.check_cadence()).unwrap()),
            "stats" => Ok(serde_json::to_value(clock.stats()).unwrap()),
            other => panic!("unknown block-clock step op {other}"),
        };
        match ret_res {
            Ok(v) => {
                entry.insert("returns".into(), v);
            }
            Err(e) => {
                entry.insert(
                    "throw".into(),
                    json!({"name": e.js_name(), "message": e.to_string()}),
                );
            }
        }
        if let Some(cap) = step.get("capture").and_then(Value::as_str) {
            match cap {
                "stats" => {
                    entry.insert(
                        "snapshot".into(),
                        serde_json::to_value(clock.stats()).unwrap(),
                    );
                }
                other => panic!("unknown block-clock capture {other}"),
            }
        }
        transcript.push(Value::Object(entry));
    }
    json!({
        "transcript": Value::Array(transcript),
        "final": {"stats": serde_json::to_value(clock.stats()).unwrap()},
    })
}

// ───────────────────────── sell-debounce ─────────────────────────

fn run_sell_debounce_single(case: &Value) -> Value {
    let op = case.get("op").and_then(Value::as_str).unwrap_or("");
    let input = case.get("input").cloned().unwrap_or(json!({}));
    match op {
        "RETIRED_WS_SELL_DEBOUNCE_KEYS" => json!(RETIRED_WS_SELL_DEBOUNCE_KEYS),
        "retiredSellDebounceKeys" => {
            let ws = input.get("wsSection");
            json!(retired_sell_debounce_keys(ws))
        }
        "sellDebouncerCtorParams" => {
            let mode = input.get("mode").and_then(Value::as_str).unwrap_or("");
            let cp = sell_debouncer_ctor_params(mode, single_with_closure());
            json!({
                "debounceMs": js::encode_number_value(cp.debounce_ms),
                "minTicks": js::encode_number_value(cp.min_ticks),
                "maxWaitMs": js::encode_number_value(cp.max_wait_ms),
                "mode": cp.mode,
            })
        }
        "sellLegDebounceByType" => {
            let strategy = input.get("strategy");
            match sell_leg_debounce_by_type(strategy) {
                Some(v) => v.clone(),
                None => Value::Null,
            }
        }
        "resolveSellLegDebounce" => {
            let strategy = input.get("strategy");
            let type_key: Option<&str> = match input.get("typeKey") {
                None => None,
                Some(Value::String(s)) => Some(s.as_str()),
                Some(Value::Null) => None,
                Some(v) if js::is_js_undefined(v) => None,
                Some(_) => {
                    // Q9 numeric/boolean typeKey quirk is jsOnly (skipped).
                    return throw_from_error(&RicherError::Config(
                        "unsupported non-string typeKey".into(),
                    ));
                }
            };
            single_result(|| resolve_sell_leg_debounce(strategy, type_key))
        }
        "sellDebounceBypassTrace" => {
            serde_json::to_value(sell_debounce_bypass_trace()).unwrap()
        }
        "sellDebounceFireTrace" => {
            let info_v = input.get("info").cloned().unwrap_or(Value::Null);
            let info = FireInfo::from_value(&info_v);
            let fire_ts = val_to_f64(input.get("fireTs").unwrap_or(&Value::Null));
            serde_json::to_value(sell_debounce_fire_trace(&info, fire_ts)).unwrap()
        }
        "summarizeSellLegDebounce" => {
            let strategies = match input.get("strategies") {
                None => None,
                Some(Value::Null) => None,
                Some(v) if js::is_js_undefined(v) => None,
                Some(Value::Array(a)) => Some(a.as_slice()),
                Some(_) => {
                    return throw_from_error(&RicherError::Config(
                        "strategies 非数组".into(),
                    ))
                }
            };
            single_result(|| summarize_sell_leg_debounce(strategies))
        }
        "maxSellDebounceMs" => {
            let strategies = match input.get("strategies") {
                None => None,
                Some(Value::Null) => None,
                Some(v) if js::is_js_undefined(v) => None,
                Some(Value::Array(a)) => Some(a.as_slice()),
                Some(_) => {
                    return throw_from_error(&RicherError::Config(
                        "strategies 非数组".into(),
                    ))
                }
            };
            match max_sell_debounce_ms(strategies) {
                Ok(v) => json!(js::encode_number_value(v)),
                Err(e) => throw_from_error(&e),
            }
        }
        other => panic!("unknown sell-debounce op {other}"),
    }
}

// ───────────────────────── replay-yield ─────────────────────────

fn replay_ctor_value(case: &Value) -> Result<ReplayYielder, RicherError> {
    if let Some(ctor) = case.get("ctor") {
        if js::is_js_undefined(ctor) {
            return ReplayYielder::new(None);
        }
        ReplayYielder::from_value(Some(ctor))
    } else {
        ReplayYielder::new(None)
    }
}

fn run_decision_neutral(input: &Value) -> Value {
    let count = input["count"].as_u64().unwrap() as usize;
    let start_ts = input["startTs"].as_f64().unwrap();
    let step_ms = input["stepMs"].as_f64().unwrap();
    let slice_ms = input["sliceMs"].as_f64().unwrap();
    let eval_mod = input["evalMod"].as_f64().unwrap();
    let eval_residue = input["evalResidue"].as_f64().unwrap();
    let run_sim = |with_yield: bool| -> (Vec<String>, ReplayYieldStats) {
        let mut y = ReplayYielder::new(Some(slice_ms)).unwrap();
        let mut log: Vec<String> = Vec::new();
        for i in 0..count {
            let ts = start_ts + (i as f64) * step_ms;
            let p = y.tick(ts);
            if with_yield {
                if let Some(p) = p {
                    y.complete(p, ts);
                }
            }
            if ts % eval_mod == eval_residue {
                log.push(format!("eval@{}", js::js_number_to_string(ts)));
            }
            log.push(format!("tick@{}", js::js_number_to_string(ts)));
        }
        (log, y.stats())
    };
    let (log_off, off_stats) = run_sim(false);
    let (log_on, on_stats) = run_sim(true);
    let last_virtual = start_ts + ((count as f64) - 1.0) * step_ms;
    json!({
        "neutral": log_off == log_on,
        "logLength": log_off.len(),
        "evalCount": log_off.iter().filter(|x| x.starts_with("eval@")).count(),
        "firstLog": match log_off.first() { Some(x) => Value::String(x.clone()), None => Value::Null },
        "lastLog": match log_off.last() { Some(x) => Value::String(x.clone()), None => Value::Null },
        "lastVirtualNow": js::encode_number_value(last_virtual),
        "offStats": serde_json::to_value(off_stats).unwrap(),
        "onStats": serde_json::to_value(on_stats).unwrap(),
    })
}

fn run_replay_yield_single(case: &Value) -> Value {
    let op = case.get("op").and_then(Value::as_str).unwrap_or("");
    let input = case.get("input").cloned().unwrap_or(json!({}));
    match op {
        "REPLAY_YIELD_SLICE_MS" => json!(js::encode_number_value(REPLAY_YIELD_SLICE_MS)),
        "createReplayYielder" => match replay_ctor_value(case) {
            Ok(y) => serde_json::to_value(y.stats()).unwrap(),
            Err(e) => throw_from_error(&e),
        },
        "statsFresh" => {
            let slice = val_to_f64(input.get("sliceMs").unwrap_or(&json!(8)));
            let y = ReplayYielder::new(Some(slice)).unwrap();
            let mut s1 = y.stats();
            s1.yields = 999;
            s1.max_gap_ms = 999.0;
            s1.slice_ms = 999.0;
            assert_eq!(s1.yields, 999);
            let s2 = y.stats();
            json!({
                "fresh": s2.yields == 0 && s2.max_gap_ms == 0.0,
                "stats": serde_json::to_value(s2).unwrap(),
            })
        }
        "logFormat" => {
            let yields = input["yields"].as_u64().unwrap_or(0);
            let max_gap = input["maxGapMs"].as_f64().unwrap_or(0.0);
            Value::String(format_yield_log(&ReplayYieldStats {
                slice_ms: 8.0,
                yields,
                max_gap_ms: max_gap,
            }))
        }
        "decisionNeutralC2" => run_decision_neutral(&input),
        other => panic!("unknown replay-yield op {other}"),
    }
}

fn run_replay_yield_state(case: &Value) -> Value {
    let mut y = match replay_ctor_value(case) {
        Ok(y) => y,
        Err(e) => return throw_from_error(&e),
    };
    let mut transcript = Vec::new();
    let mut pending: Option<PendingYield> = None;
    for step in case["steps"].as_array().unwrap() {
        let op = step["op"].as_str().unwrap();
        let mut entry = Map::new();
        let res: Result<Value, (String, String)> = match op {
            "tick" => {
                if pending.is_some() {
                    Err((
                        "Error".into(),
                        "replay-yield: 上一 tick 尚未 complete".into(),
                    ))
                } else {
                    let now_ms = val_to_f64(step.get("nowMs").unwrap());
                    match y.tick(now_ms) {
                        None => Ok(json!({"pending": false})),
                        Some(p) => {
                            pending = Some(p);
                            Ok(json!({
                                "pending": true,
                                "gapMs": js::encode_number_value(p.gap_ms),
                            }))
                        }
                    }
                }
            }
            "complete" => {
                if let Some(p) = pending.take() {
                    let gap = val_to_f64(step.get("gapMs").unwrap_or(&Value::Null));
                    if !(p.gap_ms == gap || (p.gap_ms.is_nan() && gap.is_nan())) {
                        // preserve JS harness guard semantics
                        println!("  [warn] replay-yield complete gap mismatch case={}", case["id"]);
                    }
                    let completion = val_to_f64(step.get("completionNowMs").unwrap());
                    y.complete(p, completion);
                    Ok(js::js_undefined_encoded())
                } else {
                    Err((
                        "Error".into(),
                        "replay-yield: complete 时无 pending".into(),
                    ))
                }
            }
            "stats" => Ok(serde_json::to_value(y.stats()).unwrap()),
            other => panic!("unknown replay-yield step op {other}"),
        };
        match res {
            Ok(v) => {
                entry.insert("returns".into(), v);
            }
            Err((name, message)) => {
                entry.insert("throw".into(), json!({"name": name, "message": message}));
            }
        }
        if let Some(cap) = step.get("capture").and_then(Value::as_str) {
            if cap == "stats" {
                entry.insert(
                    "snapshot".into(),
                    serde_json::to_value(y.stats()).unwrap(),
                );
            }
        }
        transcript.push(Value::Object(entry));
    }
    json!({
        "transcript": Value::Array(transcript),
        "final": {"stats": serde_json::to_value(y.stats()).unwrap()},
    })
}

// ───────────────────────── platforms ─────────────────────────

fn run_platforms_single(case: &Value) -> Value {
    let op = case.get("op").and_then(Value::as_str).unwrap_or("");
    let input = case.get("input").cloned().unwrap_or(json!({}));
    match op {
        "DUAL_PLATFORM" => Value::String(DUAL_PLATFORM.to_string()),
        "resolvePlatforms" => {
            let v = input.get("platform");
            json!(resolve_platforms_value(v))
        }
        "resolvePlatformsRaw" => {
            let v = input.get("value");
            json!(resolve_platforms_value(v))
        }
        "resolvePlatformsNewArray" => {
            let platform = input.get("platform").cloned().unwrap_or(Value::Null);
            let mut a = resolve_platforms_value(Some(&platform));
            let b = resolve_platforms_value(Some(&platform));
            // Both Vecs live simultaneously; distinct allocations cannot share base ptr.
            let distinct = a.as_ptr() != b.as_ptr();
            a.push("MUTATED");
            let c = resolve_platforms_value(Some(&platform));
            json!({"distinct": distinct, "afterMutate": c})
        }
        other => panic!("unknown platforms op {other}"),
    }
}

// ───────────────────────── buy-signal-throttle ─────────────────────────

fn throttle_ctor_value(case: &Value) -> BuySignalThrottle {
    let ctor = case.get("ctor").cloned().unwrap_or(json!({}));
    BuySignalThrottle::from_values(
        ctor.get("cooldownMs"),
        ctor.get("maxPerToken"),
        ctor.get("cooldownTicks"),
    )
}

fn throttle_stats_json(t: &BuySignalThrottle) -> Value {
    json!({
        "cooldownMs": js::encode_number_value(t.cooldown_ms()),
        "maxPerToken": js::encode_number_value(t.max_per_token()),
        "cooldownTicks": js::encode_number_value(t.cooldown_ticks()),
        "size": t.size(),
        "cooldownDropped": t.cooldown_dropped,
        "tickDropped": t.tick_dropped,
        "capDropped": t.cap_dropped,
    })
}

fn tick_count_option(v: Option<&Value>) -> Option<f64> {
    match v? {
        Value::Number(n) => n.as_f64(),
        Value::Object(m) if m.len() == 1 && m.contains_key("$jsNumber") => {
            js::decode_js_number_encoding(v.unwrap())
        }
        _ => None,
    }
}

fn run_buy_throttle_single(case: &Value) -> Value {
    let op = case.get("op").and_then(Value::as_str).unwrap_or("");
    if op == "ctor" {
        let t = throttle_ctor_value(case);
        throttle_stats_json(&t)
    } else {
        panic!("unknown buy-signal-throttle op {op}");
    }
}

fn run_buy_throttle_state(case: &Value) -> Value {
    let mut t = throttle_ctor_value(case);
    let mut transcript = Vec::new();
    for step in case["steps"].as_array().unwrap() {
        let op = step["op"].as_str().unwrap();
        let mut entry = Map::new();
        match op {
            "admit" => {
                let token = step["token"].as_str().unwrap();
                let now = val_to_f64(step.get("now").unwrap());
                let tc = match step.get("tickCount") {
                    None => None,
                    Some(v) => tick_count_option(Some(v)),
                };
                let r = t.admit(token, now, tc);
                entry.insert("returns".into(), serde_json::to_value(r).unwrap());
            }
            "unanchor" => {
                let token = step["token"].as_str().unwrap();
                let emission = step.get("emissionMs").cloned().unwrap_or(Value::Null);
                entry.insert("returns".into(), json!(t.unanchor_value(token, &emission)));
            }
            "clear" => {
                t.clear();
                entry.insert("returns".into(), js::js_undefined_encoded());
            }
            "size" => {
                entry.insert("returns".into(), json!(t.size()));
            }
            "stats" => {
                entry.insert("returns".into(), throttle_stats_json(&t));
            }
            other => panic!("unknown buy-signal-throttle step op {other}"),
        }
        if let Some(cap) = step.get("capture").and_then(Value::as_str) {
            match cap {
                "stats" => {
                    entry.insert("snapshot".into(), throttle_stats_json(&t));
                }
                "size" => {
                    entry.insert("snapshot".into(), json!(t.size()));
                }
                other => panic!("unknown buy-signal-throttle capture {other}"),
            }
        }
        transcript.push(Value::Object(entry));
    }
    json!({
        "transcript": Value::Array(transcript),
        "final": {"stats": throttle_stats_json(&t)},
    })
}

// ───────────────────────── fp-retry-tracker ─────────────────────────

fn fpr_ctor_value(case: &Value) -> Result<FpRetryTracker, RicherError> {
    if let Some(ctor) = case.get("ctor") {
        if js::is_js_undefined(ctor) {
            return FpRetryTracker::from_opts_value(None);
        }
        FpRetryTracker::from_opts_value(Some(ctor))
    } else {
        FpRetryTracker::from_opts_value(None)
    }
}

fn run_fp_retry_single(case: &Value) -> Value {
    let op = case.get("op").and_then(Value::as_str).unwrap_or("");
    if op != "ctor" {
        panic!("unknown fp-retry-tracker op {op}");
    }
    let tk = match fpr_ctor_value(case) {
        Ok(tk) => tk,
        Err(e) => return throw_from_error(&e),
    };
    json!({
        "spacingMs": tk.spacing_ms_value().to_json_value(),
        "horizonMs": tk.horizon_ms_value().to_json_value(),
    })
}

fn fpr_pending_json(p: Option<richer_core::fp_retry_tracker::FpPending>) -> Value {
    match p {
        Some(p) => serde_json::to_value(p).unwrap(),
        None => Value::Null,
    }
}

fn run_fp_retry_state(case: &Value) -> Value {
    let mut tk = match fpr_ctor_value(case) {
        Ok(tk) => tk,
        Err(e) => return throw_from_error(&e),
    };
    fn pending_snapshot(tk: &FpRetryTracker) -> Value {
        let mut out = Vec::new();
        for tok in tk.pending_tokens() {
            if let Some(p) = tk.pending_of(&tok) {
                out.push(json!({"token": tok, "entry": serde_json::to_value(p).unwrap()}));
            }
        }
        Value::Array(out)
    }
    let mut transcript = Vec::new();
    let steps = case["steps"].as_array().unwrap();
    for step in steps {
        let op = step["op"].as_str().unwrap();
        let mut entry = Map::new();
        match op {
            "register" => {
                let token = step["token"].as_str().unwrap();
                let payload = step.get("payload").cloned().unwrap_or(json!({}));
                let input = FpRegisterInput::from_value(&payload);
                let p = tk.register(token, input);
                entry.insert("returns".into(), fpr_pending_json(p));
            }
            "pendingOf" => {
                let token = step["token"].as_str().unwrap();
                entry.insert("returns".into(), fpr_pending_json(tk.pending_of(token)));
            }
            "noteSkip" => {
                let token = step["token"].as_str().unwrap();
                tk.note_skip(token);
                entry.insert("returns".into(), js::js_undefined_encoded());
            }
            "tickCheck" => {
                let token = step["token"].as_str().unwrap();
                let now = val_to_f64(step.get("nowMs").unwrap());
                let r: Option<FpTickCheck> = tk.tick_check(token, now);
                entry.insert(
                    "returns".into(),
                    match r {
                        Some(v) => serde_json::to_value(v).unwrap(),
                        None => Value::Null,
                    },
                );
            }
            "recordResult" => {
                let token = step["token"].as_str().unwrap();
                let pass = step.get("pass").cloned().unwrap_or(js::js_undefined_encoded());
                let reason = step.get("reason").cloned().unwrap_or(js::js_undefined_encoded());
                let now = val_to_f64(step.get("nowMs").unwrap());
                let r: Option<FpRecordResult> = tk.record_result(token, &pass, &reason, now);
                entry.insert(
                    "returns".into(),
                    match r {
                        Some(v) => serde_json::to_value(v).unwrap(),
                        None => Value::Null,
                    },
                );
            }
            "clear" => {
                let token = step["token"].as_str().unwrap();
                tk.clear(token);
                entry.insert("returns".into(), js::js_undefined_encoded());
            }
            "clearAll" => {
                tk.clear_all();
                entry.insert("returns".into(), js::js_undefined_encoded());
            }
            "size" => {
                entry.insert("returns".into(), json!(tk.size()));
            }
            "stats" => {
                entry.insert("returns".into(), json!({"size": tk.size()}));
            }
            other => panic!("unknown fp-retry step op {other}"),
        }
        if let Some(cap) = step.get("capture").and_then(Value::as_str) {
            match cap {
                "pending" => {
                    entry.insert("snapshot".into(), pending_snapshot(&tk));
                }
                "stats" => {
                    entry.insert("snapshot".into(), json!({"size": tk.size()}));
                }
                "size" => {
                    entry.insert("snapshot".into(), json!(tk.size()));
                }
                other => panic!("unknown fp-retry capture {other}"),
            }
        }
        transcript.push(Value::Object(entry));
    }
    json!({
        "transcript": Value::Array(transcript),
        "final": {"size": tk.size()},
    })
}

// ───────────────────────── sell-confirm-debouncer / tick-debouncer ─────────────────────────

#[derive(PartialEq)]
enum StateModule {
    SellConfirm,
    Tick,
}

struct StateDriver {
    module: StateModule,
    real: bool,
    scheduler: FakeScheduler,
    trace_prev: (usize, usize, usize),
    scd: Option<SellConfirmDebouncer>,
    td: Option<TickDebouncer>,
}

impl StateDriver {
    fn new(module: StateModule, case: &Value) -> Result<Self, RicherError> {
        // JS harness: `const ctor = hasOwn(caseDef,'ctor') ? decode(caseDef.ctor) : {}`
        let ctor = case.get("ctor").cloned().unwrap_or(json!({}));
        let mode = ctor
            .get("mode")
            .and_then(Value::as_str)
            .map(|s| s.to_string())
            .unwrap_or_else(|| "real".to_string());
        let real = mode != "virtual";
        let (scd, td) = match module {
            StateModule::SellConfirm => {
                let d = if js::is_js_undefined(&ctor) {
                    SellConfirmDebouncer::from_opts_value(None)?
                } else {
                    SellConfirmDebouncer::from_opts_value(Some(&ctor))?
                };
                (Some(d), None)
            }
            StateModule::Tick => {
                let d = if js::is_js_undefined(&ctor) {
                    TickDebouncer::from_opts_value(None)?
                } else {
                    TickDebouncer::from_opts_value(Some(&ctor))?
                };
                (None, Some(d))
            }
        };
        Ok(Self {
            module,
            real,
            scheduler: FakeScheduler::at(0.0),
            trace_prev: (0, 0, 0),
            scd,
            td,
        })
    }

    fn drain_trace(&mut self) -> Value {
        let s = &self.scheduler;
        let (ps, pc, pf) = self.trace_prev;
        let scheduled = serde_json::to_value(&s.scheduled()[ps..]).unwrap();
        let cleared = serde_json::to_value(&s.cleared()[pc..]).unwrap();
        let fired = serde_json::to_value(&s.fired()[pf..]).unwrap();
        self.trace_prev = (s.scheduled().len(), s.cleared().len(), s.fired().len());
        json!({"scheduled": scheduled, "cleared": cleared, "fired": fired})
    }

    fn run_timer_callback(&mut self, fired: &FiredTimer, events: &mut Vec<Value>) {
        match self.module {
            StateModule::SellConfirm => {
                if let Some(d) = self.scd.as_mut() {
                    if let Some(ev) = d.on_timer_fired(&mut self.scheduler, fired) {
                        events.push(serde_json::to_value(&ev).unwrap());
                    }
                }
            }
            StateModule::Tick => {
                if let Some(d) = self.td.as_mut() {
                    if let Some(ev) = d.on_timer_fired(&mut self.scheduler, fired) {
                        events.push(serde_json::to_value(&ev).unwrap());
                    }
                }
            }
        }
    }

    fn pending_snapshot(&self) -> Value {
        match self.module {
            StateModule::SellConfirm => {
                let d = self.scd.as_ref().unwrap();
                let arr: Vec<Value> = d
                    .pending_snapshot()
                    .into_iter()
                    .map(|(tok, entry)| {
                        json!({"token": tok, "entry": serde_json::to_value(entry).unwrap()})
                    })
                    .collect();
                Value::Array(arr)
            }
            StateModule::Tick => {
                let d = self.td.as_ref().unwrap();
                let arr: Vec<Value> = d
                    .pending_snapshot()
                    .into_iter()
                    .map(|(tok, entry)| {
                        json!({"token": tok, "entry": serde_json::to_value(entry).unwrap()})
                    })
                    .collect();
                Value::Array(arr)
            }
        }
    }

    fn size(&self) -> usize {
        match self.module {
            StateModule::SellConfirm => self.scd.as_ref().unwrap().size(),
            StateModule::Tick => self.td.as_ref().unwrap().size(),
        }
    }

    fn stats_json(&self) -> Value {
        match self.module {
            StateModule::SellConfirm => {
                serde_json::to_value(self.scd.as_ref().unwrap().stats()).unwrap()
            }
            StateModule::Tick => serde_json::to_value(self.td.as_ref().unwrap().stats()).unwrap(),
        }
    }

    fn run_state_case(&mut self, case: &Value) -> Value {
        let throw_on_fire = case.get("onFireThrows").and_then(Value::as_bool) == Some(true);
        let mut transcript = Vec::new();
        for step in case["steps"].as_array().unwrap() {
            let op = step["op"].as_str().unwrap();
            let mut entry = Map::new();
            let mut events: Vec<Value> = Vec::new();
            let mut returns: Option<Value> = None;
            let mut thrown: Option<(String, String)> = None;
            match op {
                "touch" => {
                    let token = step["token"].as_str().unwrap();
                    let tick_owned = step
                        .get("tick")
                        .cloned()
                        .unwrap_or_else(js::js_undefined_encoded);
                    let tick = Some(&tick_owned);
                    let leg_opts_val = step.get("legOpts");
                    let leg_opts = leg_opts_val.map(|v| SellLegOpts::from_value(Some(v)));
                    match self.module {
                        StateModule::SellConfirm => {
                            let d = self.scd.as_mut().unwrap();
                            if self.real {
                                let now = self.scheduler.now();
                                events.extend(
                                    d.touch_real(
                                        &mut self.scheduler,
                                        token,
                                        tick,
                                        leg_opts.as_ref(),
                                        now,
                                    )
                                    .into_iter()
                                    .map(|ev| serde_json::to_value(&ev).unwrap()),
                                );
                                returns = Some(js::js_undefined_encoded());
                            } else {
                                match d.touch_virtual(token, tick, leg_opts.as_ref()) {
                                    Ok(evs) => {
                                        events.extend(
                                            evs.into_iter()
                                                .map(|ev| serde_json::to_value(&ev).unwrap()),
                                        );
                                        returns = Some(js::js_undefined_encoded());
                                    }
                                    Err(e) => {
                                        thrown = Some((e.js_name().into(), e.to_string()));
                                    }
                                }
                            }
                        }
                        StateModule::Tick => {
                            let d = self.td.as_mut().unwrap();
                            if self.real {
                                let now = self.scheduler.now();
                                events.extend(
                                    d.touch_real(&mut self.scheduler, token, tick, now)
                                        .into_iter()
                                        .map(|ev| serde_json::to_value(&ev).unwrap()),
                                );
                                returns = Some(js::js_undefined_encoded());
                            } else {
                                let touch_ts: Option<JsNum> = step.get("touchTs").map(|v| {
                                    if js::is_js_undefined(v) {
                                        JsNum::Undefined
                                    } else {
                                        JsNum::from_value(v)
                                    }
                                });
                                match d.touch_virtual(token, tick, touch_ts.as_ref()) {
                                    Ok(evs) => {
                                        events.extend(
                                            evs.into_iter()
                                                .map(|ev| serde_json::to_value(&ev).unwrap()),
                                        );
                                        returns = Some(js::js_undefined_encoded());
                                    }
                                    Err(e) => {
                                        thrown = Some((e.js_name().into(), e.to_string()));
                                    }
                                }
                            }
                        }
                    }
                }
                "advance" => {
                    let now = val_to_f64(step.get("nowTs").unwrap());
                    match self.module {
                        StateModule::SellConfirm => {
                            events.extend(
                                self.scd
                                    .as_mut()
                                    .unwrap()
                                    .advance(now)
                                    .into_iter()
                                    .map(|ev| serde_json::to_value(&ev).unwrap()),
                            );
                        }
                        StateModule::Tick => {
                            events.extend(
                                self.td
                                    .as_mut()
                                    .unwrap()
                                    .advance(now)
                                    .into_iter()
                                    .map(|ev| serde_json::to_value(&ev).unwrap()),
                            );
                        }
                    }
                    returns = Some(js::js_undefined_encoded());
                }
                "clear" => {
                    let token = step["token"].as_str().unwrap();
                    match self.module {
                        StateModule::SellConfirm => {
                            self.scd
                                .as_mut()
                                .unwrap()
                                .clear_with_scheduler(&mut self.scheduler, token);
                        }
                        StateModule::Tick => {
                            self.td
                                .as_mut()
                                .unwrap()
                                .clear_with_scheduler(&mut self.scheduler, token);
                        }
                    }
                    returns = Some(js::js_undefined_encoded());
                }
                "clearAll" => {
                    match self.module {
                        StateModule::SellConfirm => {
                            self.scd
                                .as_mut()
                                .unwrap()
                                .clear_all_with_scheduler(&mut self.scheduler);
                        }
                        StateModule::Tick => {
                            self.td
                                .as_mut()
                                .unwrap()
                                .clear_all_with_scheduler(&mut self.scheduler);
                        }
                    }
                    returns = Some(js::js_undefined_encoded());
                }
                "size" => {
                    returns = Some(json!(self.size()));
                }
                "stats" => {
                    returns = Some(self.stats_json());
                }
                "advanceClock" => {
                    let to = val_to_f64(step.get("toMs").unwrap());
                    if to >= self.scheduler.now() {
                        self.scheduler.advance_clock(to);
                    } else {
                        self.scheduler.set_clock_regress(to);
                    }
                    returns = Some(js::js_undefined_encoded());
                }
                "fireNextDue" => {
                    if let Some(fired) = self.scheduler.fire_next_due() {
                        let ret = serde_json::to_value(&fired).unwrap();
                        self.run_timer_callback(&fired, &mut events);
                        returns = Some(ret);
                    } else {
                        returns = Some(Value::Null);
                    }
                }
                "runUntilIdle" => {
                    let max_steps = step
                        .get("maxSteps")
                        .and_then(Value::as_u64)
                        .unwrap_or(1000) as usize;
                    let mut n = 0usize;
                    let mut err: Option<(String, String)> = None;
                    while self.scheduler.has_due() {
                        if n >= max_steps {
                            err = Some((
                                "Error".into(),
                                format!("runUntilIdle 超出 maxSteps={max_steps}"),
                            ));
                            break;
                        }
                        let fired = self.scheduler.fire_next_due().unwrap();
                        n += 1;
                        self.run_timer_callback(&fired, &mut events);
                    }
                    match err {
                        Some(e) => thrown = Some(e),
                        None => returns = Some(json!(n)),
                    }
                }
                other => panic!("unknown debouncer step op {other}"),
            }
            if throw_on_fire && !events.is_empty() {
                returns = None;
                thrown = Some(("Error".into(), "onFire boom".into()));
            }
            if let Some((name, message)) = thrown {
                entry.insert("throw".into(), json!({"name": name, "message": message}));
            } else if let Some(r) = returns {
                entry.insert("returns".into(), r);
            }
            if !events.is_empty() {
                entry.insert("events".into(), Value::Array(events));
            }
            if self.real {
                entry.insert("scheduler".into(), self.drain_trace());
            }
            if let Some(cap) = step.get("capture").and_then(Value::as_str) {
                let snap = match cap {
                    "pending" => self.pending_snapshot(),
                    "stats" => self.stats_json(),
                    "size" => json!(self.size()),
                    other => panic!("unknown debouncer capture {other}"),
                };
                entry.insert("snapshot".into(), snap);
            }
            transcript.push(Value::Object(entry));
        }
        let final_obj = json!({
            "size": self.size(),
            "stats": self.stats_json(),
            "pending": self.pending_snapshot(),
        });
        json!({
            "transcript": Value::Array(transcript),
            "final": final_obj,
        })
    }
}

// ───────────────────────── driver ─────────────────────────

fn load_cases(file: &str) -> Vec<Value> {
    let data = load_fixture(file);
    data["fixtures"].as_array().cloned().unwrap_or_default()
}

fn report_single(file: &str, name: &'static str, run: fn(&Value) -> Value) {
    let cases = load_cases(file);
    let mut r = Report::new(name);
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = run(case);
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}

#[test]
fn block_clock_fixture_parity() {
    let cases = load_cases("block-clock.json");
    let mut r = Report::new("block-clock");
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = if case.get("steps").is_some() {
            run_block_clock_state(case)
        } else {
            run_block_clock_single(case)
        };
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}

#[test]
fn sell_debounce_fixture_parity() {
    report_single("sell-debounce.json", "sell-debounce", run_sell_debounce_single);
}

#[test]
fn replay_yield_fixture_parity() {
    let cases = load_cases("replay-yield.json");
    let mut r = Report::new("replay-yield");
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = if case.get("steps").is_some() {
            run_replay_yield_state(case)
        } else {
            run_replay_yield_single(case)
        };
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}

#[test]
fn platforms_fixture_parity() {
    report_single("platforms.json", "platforms", run_platforms_single);
}

#[test]
fn buy_signal_throttle_fixture_parity() {
    let cases = load_cases("buy-signal-throttle.json");
    let mut r = Report::new("buy-signal-throttle");
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = if case.get("steps").is_some() {
            run_buy_throttle_state(case)
        } else {
            run_buy_throttle_single(case)
        };
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}

#[test]
fn fp_retry_tracker_fixture_parity() {
    let cases = load_cases("fp-retry-tracker.json");
    let mut r = Report::new("fp-retry-tracker");
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = if case.get("steps").is_some() {
            run_fp_retry_state(case)
        } else {
            run_fp_retry_single(case)
        };
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}

#[test]
fn sell_confirm_debouncer_fixture_parity() {
    let cases = load_cases("sell-confirm-debouncer.json");
    let mut r = Report::new("sell-confirm-debouncer");
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = match StateDriver::new(StateModule::SellConfirm, case) {
            Ok(mut d) => d.run_state_case(case),
            Err(e) => throw_from_error(&e),
        };
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}

#[test]
fn tick_debouncer_fixture_parity() {
    let cases = load_cases("tick-debouncer.json");
    let mut r = Report::new("tick-debouncer");
    r.total = cases.len();
    for case in &cases {
        let id = case["id"].as_str().unwrap_or("?");
        if is_js_only(case) {
            r.skipped += 1;
            continue;
        }
        let actual = match StateDriver::new(StateModule::Tick, case) {
            Ok(mut d) => d.run_state_case(case),
            Err(e) => throw_from_error(&e),
        };
        r.check(id, &case["expected"], &actual);
    }
    r.finish();
}
