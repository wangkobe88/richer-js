//! M2-T1 guards (r4): pure helpers, deterministic Clock/IdGenerator, config
//! parsing/三通道, Gate 0 (U1/U2/U3 + seven leg fields + config paths + base
//! non-trigger), preBuyCheckResult S4 metadata, coverage schema/diff gate and
//! minimal legal legs, engine startup/load seam (+ unimplemented main loop).

use richer_backtest::config::{parse_backtest_config, TokenChannel};
use richer_backtest::coverage::{
    check_coverage, check_coverage_with_baseline, generate_minimal_point_type_legs, generate_minimal_point_type_pack,
    validate_fixture_expect_schema, validate_minimal_legs, Coverage, CoverageError,
    FixtureCoverageEntry, Universe, EXPECT_EXIT_OK, EXPECT_EXIT_STARTUP_FAIL_FAST,
};
use richer_backtest::determinism::{
    Clock, ClockSite, IdGenerator, IdKind, ScriptedClock, ScriptedIdGenerator, SystemIdGenerator,
};
use richer_backtest::engine::{
    BacktestEngine, BacktestEngineOptions, EngineError, BACKTEST_UNIMPLEMENTED_CODE,
    BACKTEST_UNIMPLEMENTED_EXIT_CODE,
};
use richer_backtest::gate0::{
    check_gate0, check_gate0_jsons, json_value_to_js_val, parse_js_val, Gate0Input,
    Gate0PackInput, Gate0ViolationKind, GATE0_AGGREGATE_HEADER, GATE0_ERROR_CODE,
    GATE0_LEG_FIELDS,
};
use richer_backtest::js_json::{parse_json, JsonValue};
use richer_backtest::prebuy::{
    build_pre_buy_check_factor_values, default_pre_buy_check_metadata, default_pre_buy_check_projection,
    failed_pre_buy_check_metadata, pass_pre_buy_check_metadata, pre_buy_check_projection,
    pre_buy_check_result_reason, PREBUY_PASSED_REASON, PREBUY_SKIP_CHECK_REASON,
};
use richer_backtest::pure;
use richer_backtest::sha::sha1_hex_str;
use richer_backtest::tick_cache::codec::TickRow;
use richer_backtest::tick_source::{
    CountFetchPage, CountFetchQuery, KeysetQuery, ProbeQuery, TickQueryClient,
};
use richer_backtest::runtime::{NoopSleeper, RecordingSleeper};
use richer_backtest::logging::NullLogger;
use richer_strategy::JsVal;
use serde_json::{json, Value};
use std::sync::Arc;

fn jv(text: &str) -> JsonValue {
    parse_json(text).unwrap_or_else(|e| panic!("bad json {text}: {e}"))
}

fn gate(values: Value) -> Result<(), richer_backtest::gate0::Gate0Error> {
    let cfg = parse_js_val(&values.to_string()).unwrap_or_else(|e| panic!("cfg: {e}"));
    let input = Gate0Input::new(&cfg, None);
    check_gate0(&input)
}

fn gate_with_pack(cfg: Value, pack: Value) -> Result<(), richer_backtest::gate0::Gate0Error> {
    let cfg_v = parse_js_val(&cfg.to_string()).walk_err();
    let pack_v = parse_js_val(&pack.to_string()).walk_err();
    let pack_input = Gate0PackInput::from_definition(Some(&pack_v));
    let input = Gate0Input::new(&cfg_v, Some(&pack_input));
    check_gate0(&input)
}

trait UnwrapErr<T> {
    fn walk_err(self) -> T;
}
impl<T> UnwrapErr<T> for Result<T, String> {
    fn walk_err(self) -> T {
        match self {
            Ok(v) => v,
            Err(e) => panic!("json parse failed: {e}"),
        }
    }
}

fn pack_legs_ok() -> Value {
    json!({
        "id": "pack-u3",
        "modules": {},
        "buyLegs": [{"id": "b1", "priority": 1, "condition": "tokenAgeSec >= 5"}],
        "sellLegs": [{"id": "s1", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true}],
    })
}

fn pack_u1() -> Value {
    json!({
        "modules": {
            "cheatCheck": "v2",
            "actFrontGate": "v2",
            "buyPointCheck": "v2",
            "factorCheck": "v1",
            "pointType": "v1",
        },
        "buyLegs": [{"id": "b1", "priority": 1, "condition": "tokenAgeSec >= 5", "signalGate": {"maxTriggers": 1}}],
        "sellLegs": [{"id": "s1", "priority": 1, "condition": "profitPercent > 100", "bypassDebounce": true}],
    })
}

// ────────────────────────────── pure helpers ──────────────────────────────

#[test]
fn pure_chain_order_and_token_filters() {
    let a = jv(r#"{"block_number":2,"log_index":0,"id":9}"#);
    let b = jv(r#"{"block_number":1,"log_index":99,"id":1}"#);
    assert_eq!(pure::compare_by_chain_order(&a, &b), 1.0);
    let c = jv(r#"{"block_number":1,"log_index":2,"id":5}"#);
    let d = jv(r#"{"block_number":1,"log_index":1,"id":500}"#);
    assert_eq!(pure::compare_by_chain_order(&c, &d), 1.0);
    let e = jv(r#"{"block_number":1,"log_index":2,"id":3}"#);
    let f = jv(r#"{"block_number":1,"log_index":2,"id":7}"#);
    assert_eq!(pure::compare_by_chain_order(&e, &f), -4.0);
    // JS Number(null) = 0, missing -> NaN falls through.
    let n = jv(r#"{"block_number":null,"log_index":0,"id":1}"#);
    let one = jv(r#"{"block_number":1,"log_index":0,"id":1}"#);
    assert_eq!(pure::compare_by_chain_order(&n, &one), -1.0);
    // UTF-16 code-unit order: surrogate pair (D83D) sorts before U+E000.
    assert_eq!(
        pure::js_string_cmp("\u{1F600}", "\u{E000}"),
        std::cmp::Ordering::Less
    );

    let mut meta: Vec<(String, JsonValue)> = vec![
        ("0xaaa".into(), jv("1")),
        ("0xbbb".into(), jv("2")),
        ("0xCCC".into(), jv("3")),
        ("0xddd".into(), jv("4")),
    ];
    let want: Vec<JsonValue> = ["0xDDD", "0xaaa", "0xzzz", "0xY"]
        .iter()
        .map(|s| JsonValue::String(s.to_string()))
        .collect();
    let out = pure::filter_token_meta_by_addresses(&mut meta, Some(&want));
    assert_eq!(out.before, 4);
    assert_eq!(out.kept, 2);
    assert_eq!(out.removed, 2);
    assert_eq!(out.missing, vec!["0xy".to_string(), "0xzzz".to_string()]);
    assert_eq!(meta.iter().map(|(k, _)| k.as_str()).collect::<Vec<_>>(), vec!["0xaaa", "0xddd"]);

    let rows = vec![
        jv(r#"{"token_address":"0xAAA","id":1}"#),
        jv(r#"{"token_address":"0xBBB","id":2}"#),
    ];
    assert_eq!(pure::filter_tick_rows_by_token_set(rows.clone(), None).len(), 2);
    assert_eq!(pure::filter_tick_rows_by_token_set(rows.clone(), Some(&[])).len(), 2);
    let f = vec![JsonValue::String("0xaaa".to_string())];
    let kept = pure::filter_tick_rows_by_token_set(rows, Some(&f));
    assert_eq!(kept.len(), 1);
    assert_eq!(kept[0].get("id").map(|v| v.js_to_number()), Some(1.0));
}

#[test]
fn pure_scope_keys_and_block_time_backfill() {
    let ws = pure::build_window_cache_scope_key(1797234600000.0, 1797407400000.0).unwrap();
    assert_eq!(ws, "win-20261214t075000000z_20261216t075000000z");
    assert_eq!(
        pure::build_case_cache_scope_key("B052EA7E-7659-4600-967A-A69FAA899E63"),
        "case-b052ea7e-7659-4600-967a-a69faa899e63"
    );
    assert_eq!(pure::sha1_hex(b"abc").len(), 40);

    let ticks = vec![
        jv(r#"{"id":1,"timestamp":0}"#),
        jv(r#"{"id":2,"timestamp":"2026-10-04T22:18:20Z"}"#),
        jv(r#"{"id":3,"timestamp":"x"}"#),
        jv(r#"{"id":4,"block_time":"2026-01-01T00:00:00.000Z","timestamp":5}"#),
        jv(r#"{"id":5}"#),
    ];
    let err = pure::ensure_ticks_block_time(&mut ticks.clone()).unwrap_err();
    assert_eq!(err, "Invalid time value");
    let mut ok = vec![
        jv(r#"{"id":1,"timestamp":0}"#),
        jv(r#"{"id":2,"timestamp":"2026-10-04T22:18:20Z"}"#),
        jv(r#"{"id":4,"block_time":"2026-01-01T00:00:00.000Z","timestamp":5}"#),
        jv(r#"{"id":5}"#),
    ];
    let n = pure::ensure_ticks_block_time(&mut ok).unwrap();
    assert_eq!(n, 2);
    assert_eq!(ok[0].get("block_time").map(|v| v.js_to_string()), Some("1970-01-01T00:00:00.000Z".to_string()));
    assert_eq!(ok[2].get("block_time").map(|v| v.js_to_string()), Some("2026-01-01T00:00:00.000Z".to_string()));
    assert!(ok[3].get("block_time").is_none());
}

#[test]
fn pure_mem_pull_ticks_cap_head_tail_and_vt() {
    let mut rows = Vec::new();
    for i in 1..=5000 {
        let ts = 1_700_000_000_000i64 + i;
        let line = format!(r#"{{"id":{i},"vt":{ts},"block_number":{i},"log_index":0,"timestamp":{ts}}}"#);
        rows.push(jv(&line));
    }
    let mut idx = vec![("0xtoken".to_string(), rows)];
    let out = pure::mem_pull_ticks_from_index(
        Some(&mut idx),
        Some(&JsonValue::String("0xTOKEN".to_string())),
        None,
    )
    .unwrap();
    assert!(out.capped);
    assert_eq!(out.rows.len(), 3300);
    assert_eq!(out.anchor_tick_count, 3000);
    assert_eq!(out.rows[0].get("id").map(|v| v.js_to_number()), Some(1.0));
    // head_only = 300 + tail 3000 (no dedup overlap on 5000 rows) => first head id 1, then tail starts id 2001.
    assert_eq!(out.rows[300].get("id").map(|v| v.js_to_number()), Some(2001.0));
    // B1: capped head rows carry patched block_time just like tail rows, and
    // the shared input index rows were patched in place (T148d JS semantics).
    assert_eq!(
        out.rows[0].get("block_time").map(|v| v.js_to_string()),
        Some("2023-11-14T22:13:20.001Z".to_string())
    );
    assert_eq!(
        out.rows[300].get("block_time").map(|v| v.js_to_string()),
        Some("2023-11-14T22:13:22.001Z".to_string())
    );
    assert_eq!(
        idx[0].1[0].get("block_time").map(|v| v.js_to_string()),
        Some("2023-11-14T22:13:20.001Z".to_string())
    );
    assert_eq!(
        idx[0].1[299].get("block_time").map(|v| v.js_to_string()),
        Some("2023-11-14T22:13:20.300Z".to_string())
    );

    let anchor = 1_700_000_001_000i64 as f64;
    let out2 = pure::mem_pull_ticks_from_index(
        Some(&mut idx),
        Some(&JsonValue::String("0xtoken".to_string())),
        Some(anchor),
    )
    .unwrap();
    assert!(!out2.capped);
    assert_eq!(out2.rows.len(), 1000);
    assert_eq!(out2.anchor_tick_count, 1000);
    assert_eq!(
        out2.rows[0].get("block_time").map(|v| v.js_to_string()),
        Some("2023-11-14T22:13:20.001Z".to_string())
    );
    // anchor-cut: fresh index, rows beyond cut are NOT patched (JS slice(0,cut) mutation only)
    let mut rows_cut = Vec::new();
    for i in 1..=3500 {
        let ts = 1_700_000_000_000i64 + i;
        let line = format!(r#"{{"id":{i},"block_number":{i},"log_index":0,"timestamp":{ts}}}"#);
        rows_cut.push(jv(&line));
    }
    let mut idx_cut = vec![("0xtoken".to_string(), rows_cut)];
    let out_cut = pure::mem_pull_ticks_from_index(
        Some(&mut idx_cut),
        Some(&JsonValue::String("0xtoken".to_string())),
        Some(1_700_000_001_000.0),
    )
    .unwrap();
    assert!(!out_cut.capped);
    assert_eq!(out_cut.rows.len(), 1000);
    assert_eq!(
        out_cut.rows[0].get("block_time").map(|v| v.js_to_string()),
        Some("2023-11-14T22:13:20.001Z".to_string())
    );
    assert!(idx_cut[0].1[999].get("block_time").is_some());
    assert!(idx_cut[0].1[1000].get("block_time").is_none());
    // NaN fallback parity: all-NaN comparison returns last term NaN (JS `||` final operand)
    let empty_a = jv("{}");
    let empty_b = jv("{}");
    assert!(pure::compare_by_chain_order(&empty_a, &empty_b).is_nan());
    // NaN||0||NaN -> JS returns last operand NaN (falsy fallthrough returns c)
    let nan_zero_nan_a = jv(r#"{"block_number":null,"log_index":0,"id":"x"}"#);
    let nan_zero_nan_b = jv(r#"{"block_number":0,"log_index":0,"id":0}"#);
    assert!(pure::compare_by_chain_order(&nan_zero_nan_a, &nan_zero_nan_b).is_nan());
}

#[test]
fn pure_mem_pull_capped_block_time_fixture_b1() {
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/backtest");
    let text = std::fs::read_to_string(root.join("mem-pull/mem_pull_capped_block_time.json")).unwrap();
    let fixture: Value = serde_json::from_str(&text).unwrap();
    let fx = &fixture["fixtures"][0];
    let input = &fx["input"];
    let expected = &fx["expected"];
    let row_count = input["rowCount"].as_u64().unwrap() as usize;
    let base = input["timestampBaseMs"].as_i64().unwrap();
    let step = input["stepMs"].as_i64().unwrap();
    let mut rows = Vec::with_capacity(row_count);
    for i in 1..=row_count {
        let ts = base + (i as i64) * step;
        rows.push(jv(&format!(
            r#"{{"id":{i},"vt":{ts},"block_number":{i},"log_index":0,"timestamp":{ts}}}"#
        )));
    }
    let mut idx = vec![(input["indexToken"].as_str().unwrap().to_string(), rows)];
    let anchor = input["anchorMs"].as_f64();
    let out = pure::mem_pull_ticks_from_index(
        Some(&mut idx),
        Some(&JsonValue::String(input["tokenAddress"].as_str().unwrap().to_string())),
        anchor,
    )
    .unwrap();
    assert_eq!(out.capped, expected["capped"].as_bool().unwrap());
    assert_eq!(out.rows.len(), expected["rows"].as_u64().unwrap() as usize);
    assert_eq!(out.anchor_tick_count, expected["anchorTickCount"].as_u64().unwrap() as usize);
    assert_eq!(out.rows[0].get("id").map(|v| v.js_to_number()), Some(expected["firstId"].as_f64().unwrap()));
    assert_eq!(out.rows[300].get("id").map(|v| v.js_to_number()), Some(expected["tailFirstId"].as_f64().unwrap()));
    assert_eq!(
        out.rows[0].get("block_time").map(|v| v.js_to_string()),
        Some(expected["headFirstBlockTime"].as_str().unwrap().to_string())
    );
    assert_eq!(
        out.rows[300].get("block_time").map(|v| v.js_to_string()),
        Some(expected["tailFirstBlockTime"].as_str().unwrap().to_string())
    );
    assert_eq!(
        idx[0].1[0].get("block_time").map(|v| v.js_to_string()),
        Some(expected["indexRow0BlockTime"].as_str().unwrap().to_string())
    );
    assert_eq!(
        idx[0].1[299].get("block_time").map(|v| v.js_to_string()),
        Some(expected["indexRow299BlockTime"].as_str().unwrap().to_string())
    );
}

#[test]
fn pure_stop_loss_buy_amount_and_tpa_probe() {
    let cfg = pure::StopLossConfig { price_pct: Some(-30.0), time_sec: Some(600.0) };
    assert!(pure::stop_loss_hit(&cfg, Some(-30.0), Some(100.0)).unwrap().kind == pure::StopLossKind::Price);
    let time = pure::stop_loss_hit(&cfg, Some(0.0), Some(601.0)).unwrap();
    assert_eq!(time.kind, pure::StopLossKind::Time);
    assert_eq!(time.hold_duration, Some(601.0));
    assert!(pure::stop_loss_hit(&cfg, Some(-30.0), Some(601.0)).unwrap().kind == pure::StopLossKind::Price);
    assert!(pure::stop_loss_hit(&cfg, Some(0.0), Some(600.0)).is_none());
    assert!(pure::stop_loss_hit(&cfg, None, Some(601.0)).is_none());
    let off = pure::StopLossConfig { price_pct: None, time_sec: None };
    assert!(pure::stop_loss_hit(&off, Some(-99.0), Some(9999.0)).is_none());

    let non_card = pure::BuyAmountParams {
        cards_enabled: false,
        per_card_bnb: None,
        trade_amount: 0.1,
        balance: 1.0,
        card_quota_ratio: 1.0,
    };
    assert!((pure::calculate_buy_amount(&non_card, None) - 0.1).abs() < 1e-12);
    let poor = pure::BuyAmountParams { balance: 0.05, ..non_card.clone() };
    assert_eq!(pure::calculate_buy_amount(&poor, None), 0.0);
    let card = pure::BuyAmountParams {
        cards_enabled: true,
        per_card_bnb: Some(0.05),
        trade_amount: 0.1,
        balance: 1.0,
        card_quota_ratio: 1.0,
    };
    assert!((pure::calculate_buy_amount(&card, Some(4.0)) - 0.2).abs() < 1e-12);
    assert!((pure::calculate_buy_amount(&card, None) - 0.05).abs() < 1e-12);
    let quota = pure::BuyAmountParams { card_quota_ratio: 0.5, ..card.clone() };
    assert!((pure::calculate_buy_amount(&quota, Some(4.0)) - 0.1).abs() < 1e-12);
    let exact = pure::BuyAmountParams { balance: 0.2, ..card.clone() };
    assert!((pure::calculate_buy_amount(&exact, Some(4.0)) - 0.2).abs() < 1e-12);

    let registry = richer_strategy::strategy::parse_point_types_registry(
        richer_strategy::strategy::constants::POINT_TYPES_BASELINE_JSON,
    )
    .unwrap();
    assert!(!pure::is_tpa_gate_active_for_load(false, None, &registry));
    let all_off: Vec<(String, bool)> = registry.iter().map(|e| (e.id.clone(), false)).collect();
    assert!(!pure::is_tpa_gate_active_for_load(true, Some(&all_off), &registry));
}

// ────────────────────────────── determinism ──────────────────────────────

#[test]
fn scripted_clock_and_ids_exhaustion_and_assert_consumed() {
    let clock = ScriptedClock::new()
        .with_site(ClockSite::TradeExecutedAt, vec![1000, 2000])
        .with_observation_wildcard(42);
    assert_eq!(clock.now_ms(ClockSite::TradeExecutedAt).unwrap(), 1000);
    assert_eq!(clock.now_ms(ClockSite::TradeExecutedAt).unwrap(), 2000);
    assert!(clock.now_ms(ClockSite::TradeExecutedAt).is_err());
    assert_eq!(clock.now_ms(ClockSite::ObservationOnly).unwrap(), 42);
    assert!(clock.now_ms(ClockSite::PmInitNow).is_err());

    let clock2 = ScriptedClock::new().with_site(ClockSite::StrategyResolvedAt, vec![5]);
    assert!(clock2.assert_consumed(&[]).is_err());
    assert_eq!(clock2.now_ms(ClockSite::StrategyResolvedAt).unwrap(), 5);
    clock2.assert_consumed(&[]).unwrap();

    let ids = ScriptedIdGenerator::new()
        .with_ids(IdKind::Signal, vec!["s1".into()])
        .with_u64s(IdKind::PortfolioSeq, vec![7]);
    assert_eq!(ids.next_id(IdKind::Signal).unwrap(), "s1");
    assert!(ids.next_id(IdKind::Signal).is_err());
    assert_eq!(ids.next_u64(IdKind::PortfolioSeq).unwrap(), 7);
    ids.assert_consumed().unwrap();
    let ids2 = ScriptedIdGenerator::new().with_ids(IdKind::Trade, vec!["t1".into()]);
    assert!(ids2.assert_consumed().is_err());

    let sys = SystemIdGenerator;
    let sig = sys.next_id(IdKind::Signal).unwrap();
    assert_eq!(sig.len(), 36);
    assert_eq!(&sig[14..15], "4");
    let eng = sys.next_id(IdKind::EngineFallback).unwrap();
    assert!(eng.starts_with("backtest_"));
    let it = sys.next_id(IdKind::InternalTrade).unwrap();
    assert!(it.starts_with("trade_"));
}

// ────────────────────────────── prebuy S4 ──────────────────────────────

#[test]
fn prebuy_reason_s4_and_projection() {
    assert_eq!(PREBUY_SKIP_CHECK_REASON, "跳过购买前检查");
    assert_eq!(PREBUY_PASSED_REASON, "passed");
    assert_eq!(pre_buy_check_result_reason(None), "passed");
    assert_eq!(pre_buy_check_result_reason(Some("")), "passed");
    assert_eq!(pre_buy_check_result_reason(Some("ok")), "ok");
    assert_eq!(
        pre_buy_check_result_reason(Some(PREBUY_SKIP_CHECK_REASON)),
        "跳过购买前检查"
    );

    let skip = default_pre_buy_check_projection();
    assert!(skip.can_buy);
    assert_eq!(skip.check_reason, "跳过购买前检查");
    assert_eq!(skip.reason, "跳过购买前检查");
    assert_eq!(
        skip.to_json().stringify(),
        r#"{"canBuy":true,"checkReason":"跳过购买前检查"}"#
    );
    assert_eq!(
        skip.to_metadata_json().stringify(),
        r#"{"canBuy":true,"reason":"跳过购买前检查"}"#
    );
    let pass_plain = pre_buy_check_projection(true, None);
    assert_eq!(pass_plain.reason, "passed");
    assert_eq!(pass_plain.check_reason, "");

    let meta_skip = default_pre_buy_check_metadata();
    assert_eq!(
        meta_skip.to_json().stringify(),
        r#"{"canBuy":true,"reason":"跳过购买前检查"}"#
    );
    let meta_pass = pass_pre_buy_check_metadata(None);
    assert_eq!(meta_pass.to_json().stringify(), r#"{"canBuy":true,"reason":"passed"}"#);
    assert_eq!(pass_pre_buy_check_metadata(Some("")).reason, "passed");
    assert_eq!(pass_pre_buy_check_metadata(Some("custom")).reason, "custom");
    let failed = failed_pre_buy_check_metadata("购买前检查失败");
    assert_eq!(
        failed.to_json().stringify(),
        r#"{"canBuy":false,"reason":"购买前检查失败"}"#
    );
}

#[test]
fn prebuy_factor_projection_table_defaults() {
    // None / falsy input -> {} (JS `if (!preBuyCheckResult) return {}`).
    assert_eq!(build_pre_buy_check_factor_values(None).stringify(), "{}");
    let null_v = JsonValue::Null;
    assert_eq!(build_pre_buy_check_factor_values(Some(&null_v)).stringify(), "{}");
    // `{}` is JS-truthy -> full default projection (key order matches JS literal).
    let empty = jv("{}");
    let proj = build_pre_buy_check_factor_values(Some(&empty));
    let obj = proj.as_object().unwrap();
    assert!(obj.len() > 80);
    assert_eq!(proj.get("earlyTraderBlacklistCount").map(|v| v.js_to_number()), Some(0.0));
    assert!(matches!(proj.get("earlyTraderCanBuy"), Some(JsonValue::Null)));
    assert!(matches!(proj.get("earlyTradesNetBuyRatio"), Some(JsonValue::Null)));
    assert!(matches!(proj.get("cheapUnused"), None));
    assert_eq!(proj.get("buyRound").map(|v| v.js_to_number()), Some(1.0));
    assert_eq!(proj.get("narrativeRating").map(|v| v.js_to_number()), Some(9.0));
    assert_eq!(proj.get("earlyTradesRateCalcWindow").map(|v| v.js_to_number()), Some(1.0));
    assert_eq!(proj.get("platform").map(|v| v.is_nullish()), Some(true));
    // truthy vs nullish fallbacks on supplied input
    let supplied = jv(r#"{"earlyTraderBlacklistCount":0,"earlyTraderCanBuy":false,"buyRound":0,"platform":"fourmeme"}"#);
    let p2 = build_pre_buy_check_factor_values(Some(&supplied));
    assert_eq!(p2.get("earlyTraderBlacklistCount").map(|v| v.js_to_number()), Some(0.0));
    // `||` fallback turns false/0 into null/1; `??` keeps false/0.
    assert!(matches!(p2.get("earlyTraderCanBuy"), Some(JsonValue::Bool(false))));
    assert_eq!(p2.get("buyRound").map(|v| v.js_to_number()), Some(0.0));
    assert_eq!(p2.get("platform").map(|v| v.js_to_string()), Some("fourmeme".to_string()));
}

// ────────────────────────────── config parse ──────────────────────────────

fn base_cfg() -> JsonValue {
    jv(r#"{
      "preBuyCheck": {"knownFactorShortCircuit": true},
      "fourmemeWs": {
        "signalDebounceMs": 200,
        "signalDebounceMaxWaitMs": 1000,
        "minTickBnb": 0.002,
        "corpusEnrich": {"enabled": true},
        "onlineProfile": {"enabled": false},
        "gmgnWalletStats": {"enabled": false},
        "sellDebounceMs": 99
      },
      "flapWs": {"signalDebounceMs": 100}
    }"#)
}

#[test]
fn config_defaults_base_merge_and_live_keys() {
    let exp = jv(r#"{
      "platform": "both",
      "tradeAmount": 0.2,
      "backtest": {
        "startTime": "2026-12-05T03:19:14Z",
        "endTime": "2026-12-07T00:00:00Z",
        "signalGateReal": true,
        "writeNormalSignals": true,
        "ignoreLaunchPriceBnb": true,
        "faPreFilter": false,
        "tickBuildSkip": false,
        "dustTickGate": false,
        "stripSenderAddress": true,
        "writeBufferEnabled": false
      },
      "positionManagement": {"perCardBNB": "0.05"},
      "tpaGate": {"enabled": true, "foo": 1},
      "stopLoss": {"timeStopMinutes": 30, "priceStopPercent": -30, "scanIntervalSec": 30},
      "fourmemeWs": {"signalDebounceMs": 300, "factorSellFilter": {"enabled": true}}
    }"#);
    let base = base_cfg();
    let c = parse_backtest_config(&exp, Some(&base), false).unwrap();
    assert_eq!(c.platform, "both");
    assert_eq!(c.platforms, vec!["fourmeme", "flap"]);
    assert_eq!(c.ws_section, "fourmemeWs");
    assert_eq!(c.ws_config.get("signalDebounceMs").map(|v| v.js_to_number()), Some(300.0));
    assert_eq!(c.ws_config.get("signalDebounceMaxWaitMs").map(|v| v.js_to_number()), Some(1000.0));
    assert_eq!(c.ws_config.get("maxTrackedTokens").map(|v| v.js_to_number()), Some(100000.0));
    assert_eq!(c.min_tick_bnb, 0.002);
    assert_eq!(c.trade_amount, 0.2);
    assert_eq!(c.signal_debounce_ms, 300.0);
    assert_eq!(c.signal_debounce_max_wait_ms, 1000.0);
    assert!(c.signal_gate_real && c.write_normal_signals && c.ignore_launch_price_bnb);
    assert!(!c.fa_pre_filter && !c.tick_build_skip && !c.dust_tick_gate);
    assert!(c.strip_sender_address && !c.write_buffer_enabled);
    assert_eq!(c.per_card_bnb, Some(0.05));
    assert_eq!(c.stop_loss.time_sec, Some(1800.0));
    assert_eq!(c.stop_loss.price_pct, Some(-30.0));
    assert_eq!(c.stop_loss.scan_interval_ms, Some(30000.0));
    assert!(c.stop_loss.enabled());
    assert_eq!(c.tpa_gate.get("foo").map(|v| v.js_to_number()), Some(1.0));
    assert!(c.factor_sell_filter.is_some());
    assert_eq!(c.signal_debounce_ms, 300.0);
    // Base-only retired key is NOT reported (experiment-owned key only).
    assert!(c.retired_sell_debounce_keys.is_empty());
    assert_eq!(c.initial_balance.js_to_number(), 100.0);
    assert_eq!(c.max_tick_rows, 1_000_000.0);
    assert_eq!(c.fa_prune_max_age_ms, 1_800_000.0);
    assert_eq!(c.fa_prune_interval_ms, 300_000.0);
    assert!(c.block_clock && c.block_interval_ms.is_none());
    assert_eq!(c.buy_signal_cooldown_ms, 3000.0);
    assert_eq!(c.buy_signal_max_per_token, 5.0);
    assert_eq!(c.buy_signal_cooldown_ticks, 0.0);
    assert!(c.sell_hard_exits_enabled);
    assert!(c.cache_enabled);
    assert_eq!(c.source_experiment_id, None);
    assert_eq!(c.case_collection_id, None);
    match c.token_channel() {
        Some(TokenChannel::Window { start_ms, end_ms }) => {
            assert!(start_ms < end_ms);
            assert_eq!(start_ms, 1796440754000.0);
            assert_eq!(end_ms, 1796601600000.0);
        }
        other => panic!("unexpected channel {other:?}"),
    }
    let scope = c.tick_cache_scope_key.clone().unwrap();
    assert!(scope.starts_with("win-"));
    // base untouched
    assert_eq!(base.get("fourmemeWs").and_then(|w| w.get("signalDebounceMs")).map(|v| v.js_to_number()), Some(200.0));
}

#[test]
fn config_channels_truthy_boundaries_and_fail_fast() {
    // source + case mutex exact text
    let both = jv(r#"{"backtest":{"sourceExperimentId":"s1","caseCollectionId":"c1"}}"#);
    let e = parse_backtest_config(&both, None, false).unwrap_err();
    assert_eq!(
        e.0,
        "backtest.caseCollectionId 与 sourceExperimentId 互斥（Case 集合通道 vs 源实验通道，同时配置=口径歧义）"
    );
    // no channel
    let none = jv(r#"{"backtest":{}}"#);
    assert!(parse_backtest_config(&none, None, false)
        .unwrap_err()
        .0
        .contains("回测实验缺少 token 集口径"));
    // unknown/missing platform falls back fourmeme
    let unk = jv(r#"{"platform":"BOTH","backtest":{"sourceExperimentId":"s1"}}"#);
    let cu = parse_backtest_config(&unk, None, false).unwrap();
    assert_eq!(cu.platform, "BOTH");
    assert_eq!(cu.platforms, vec!["fourmeme"]);
    assert_eq!(cu.ws_section, "fourmemeWs");
    assert_eq!(cu.tick_cache_scope_key, None);
    // flap platform uses flapWs and base merge
    let flap = jv(r#"{"platform":"flap","backtest":{"caseCollectionId":"CASE-UUID"}}"#);
    let cf = parse_backtest_config(&flap, Some(&base_cfg()), false).unwrap();
    assert_eq!(cf.ws_section, "flapWs");
    assert_eq!(cf.platforms, vec!["flap"]);
    assert_eq!(cf.signal_debounce_ms, 100.0);
    assert_eq!(cf.tick_cache_scope_key.as_deref(), Some("case-case-uuid"));
    assert!(cf.token_channel() == Some(TokenChannel::CaseCollection("CASE-UUID".to_string())));
    // start >= end exact text
    let bad_win = jv(r#"{"backtest":{"startTime":"2026-12-07T00:00:00Z","endTime":"2026-12-05T00:00:00Z"}}"#);
    let e = parse_backtest_config(&bad_win, None, false).unwrap_err();
    assert_eq!(
        e.0,
        "backtest.startTime 必须早于 endTime: 2026-12-07T00:00:00Z >= 2026-12-05T00:00:00Z"
    );
    // tokenAddresses empty array
    let empty_addrs = jv(r#"{"backtest":{"sourceExperimentId":"s1","tokenAddresses":[]}}"#);
    assert_eq!(
        parse_backtest_config(&empty_addrs, None, false).unwrap_err().0,
        "backtest.tokenAddresses 显式配置但为空——单票限定地址缺失，拒绝启动（防全量误跑）"
    );
    let addrs = jv(r#"{"backtest":{"sourceExperimentId":"s1","tokenAddresses":["0xAA","","0xBb"]}}"#);
    let ca = parse_backtest_config(&addrs, None, false).unwrap();
    assert_eq!(ca.token_address_filter, Some(vec!["0xaa".into(), "0xbb".into()]));
    let non_arr = jv(r#"{"backtest":{"sourceExperimentId":"s1","tokenAddresses":"0xaa"}}"#);
    assert_eq!(parse_backtest_config(&non_arr, None, false).unwrap().token_address_filter, None);

    // cache/frozen mutex
    let f1 = jv(r#"{"backtest":{"sourceExperimentId":"s1","frozenTickCache":true,"cacheEnabled":false}}"#);
    assert_eq!(
        parse_backtest_config(&f1, None, false).unwrap_err().0,
        "backtest.frozenTickCache 与 backtest.cacheEnabled=false 互斥（冻结只读模式需要 tick 缓存）"
    );
    let f2 = jv(r#"{"backtest":{"sourceExperimentId":"s1","frozenTickCache":true,"forceRefreshCache":true}}"#);
    assert_eq!(
        parse_backtest_config(&f2, None, false).unwrap_err().0,
        "backtest.frozenTickCache 与 backtest.forceRefreshCache 互斥（冻结只读模式不能重建缓存）"
    );
    let f3 = jv(r#"{"backtest":{"sourceExperimentId":"s1","cacheEnabled":false}}"#);
    assert!(parse_backtest_config(&f3, None, true).is_err());
    let f4 = jv(r#"{"backtest":{"sourceExperimentId":"s1"}}"#);
    let c4 = parse_backtest_config(&f4, None, true).unwrap();
    assert!(c4.frozen_tick_cache && c4.env_frozen && c4.cache_enabled);

    // truthy boundaries
    let bound = jv(r#"{
      "tradeAmount": 0,
      "positionManagement": {"perCardBNB": 0},
      "stopLoss": {"timeStopMinutes": 0, "priceStopPercent": 1, "scanIntervalSec": 0},
      "fourmemeWs": {"sellDebounceMs": 1, "sellDebounceMinTicks": 2, "sellDebounceMaxWaitMs": 3, "buySignalCooldownMs": null, "sellHardExitsEnabled": false},
      "backtest": {"sourceExperimentId":"s1","initialBalance":0,"maxTickRows":0,"maxTrackedTokens":null,"faPruneMaxAgeSec":null,"blockClock":false,"blockIntervalMs":"x","perCardBNB":1}
    }"#);
    let cb = parse_backtest_config(&bound, Some(&base_cfg()), false).unwrap();
    assert_eq!(cb.trade_amount, 0.1);
    assert_eq!(cb.per_card_bnb, None);
    assert!(!cb.stop_loss.enabled());
    assert_eq!(cb.initial_balance.js_to_number(), 100.0);
    assert_eq!(cb.max_tick_rows, 1_000_000.0);
    assert_eq!(cb.max_tracked_tokens.js_to_number(), 100_000.0);
    assert_eq!(cb.fa_prune_max_age_ms, 1_800_000.0);
    // blockClock=false: invalid blockIntervalMs is NOT validated (JS only constructs when on)
    assert!(!cb.block_clock);
    assert_eq!(cb.block_interval_ms, None);
    assert_eq!(cb.retired_sell_debounce_keys, vec!["sellDebounceMs", "sellDebounceMinTicks", "sellDebounceMaxWaitMs"]);
    // nullish fallback for cooldown uses base/default -> 3000 (null is nullish)
    assert_eq!(cb.buy_signal_cooldown_ms, 3000.0);
    assert!(!cb.sell_hard_exits_enabled);

    let init_str = jv(r#"{"backtest":{"sourceExperimentId":"s1","initialBalance":"50","maxTickRows":-5}}"#);
    let cs = parse_backtest_config(&init_str, None, false).unwrap();
    assert_eq!(cs.initial_balance.js_to_string(), "50");
    assert_eq!(cs.max_tick_rows, -5.0);
    // JS coercion: truthy non-numeric string -> NaN (guard comparison false, no throw);
    // numeric string -> Number; [] -> 0 (truthy in JS).
    let non_num = jv(r#"{"backtest":{"sourceExperimentId":"s1","maxTickRows":"abc"}}"#);
    let c_nan = parse_backtest_config(&non_num, None, false).unwrap();
    assert!(c_nan.max_tick_rows.is_nan());
    assert!(richer_backtest::tick_source::guard_max_rows(0, 10_000_000, c_nan.max_tick_rows).is_ok());
    let num_str = jv(r#"{"backtest":{"sourceExperimentId":"s1","maxTickRows":"100"}}"#);
    let c_str = parse_backtest_config(&num_str, None, false).unwrap();
    assert_eq!(c_str.max_tick_rows, 100.0);
    assert!(richer_backtest::tick_source::guard_max_rows(0, 101, c_str.max_tick_rows).is_err());
    let empty_arr = jv(r#"{"backtest":{"sourceExperimentId":"s1","maxTickRows":[]}}"#);
    let c_arr = parse_backtest_config(&empty_arr, None, false).unwrap();
    assert_eq!(c_arr.max_tick_rows, 0.0);
    assert!(richer_backtest::tick_source::guard_max_rows(0, 1, c_arr.max_tick_rows).is_err());
}

#[test]
fn config_block_clock_validation_messages() {
    for raw in ["\"250\"", "450"] {
        let c = jv(&format!(r#"{{"backtest":{{"sourceExperimentId":"s1","blockIntervalMs":{raw}}}}}"#));
        let p = parse_backtest_config(&c, None, false).unwrap();
        assert!(p.block_clock);
        let expected = if raw == "\"250\"" { 250.0 } else { 450.0 };
        assert_eq!(p.block_interval_ms, Some(expected));
    }
    for (raw, shown) in [("\"0\"", "0"), ("\"x\"", "x"), ("null", "null"), ("1000", "1000"), ("false", "false")] {
        let c = jv(&format!(r#"{{"backtest":{{"sourceExperimentId":"s1","blockIntervalMs":{raw}}}}}"#));
        let e = parse_backtest_config(&c, None, false).unwrap_err();
        assert_eq!(
            e.0,
            format!("BlockClock: blockIntervalMs 须在 (0, 1000) 内，实际 {shown}")
        );
    }
    // nullish/absent -> default interval not stored as override
    let absent = jv(r#"{"backtest":{"sourceExperimentId":"s1"}}"#);
    assert_eq!(parse_backtest_config(&absent, None, false).unwrap().block_interval_ms, None);
}

// ────────────────────────────── Gate 0 ──────────────────────────────

#[test]
fn gate0_positive_u1_u3_and_base_not_triggered() {
    assert!(gate_with_pack(json!({}), pack_legs_ok()).is_ok());
    // U3 without modules key
    let no_modules = json!({"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]});
    assert!(gate_with_pack(json!({}), no_modules).is_ok());
    // U1 complete unified v2
    assert!(gate_with_pack(json!({}), pack_u1()).is_ok());
    // signalGateReal=false does not relax module checks
    assert!(gate_with_pack(
        json!({"backtest":{"signalGateReal":false,"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}),
        pack_u1()
    )
    .is_ok());
    // explicit null / whitespace legacy leg fields allowed
    let clean_legs = json!({
        "modules": {},
        "buyLegs": [{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","preBuyCheckCondition":null,"narrativePrefetchCondition":"   "}],
        "sellLegs": [{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true,"gmgnCheckCondition":""}],
    });
    assert!(gate_with_pack(json!({}), clean_legs).is_ok());
    // base root preBuyCheck + base corpusEnrich.enabled:true do not trigger Gate0
    let base = base_cfg();
    let exp = jv(r#"{"platform":"fourmeme","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#);
    parse_backtest_config(&exp, Some(&base), false).unwrap();
    let cfg_js = json_value_to_js_val(&exp);
    let pack_js = JsVal::object();
    let _ = pack_js;
    assert!(check_gate0(&Gate0Input::new(&cfg_js, None)).is_ok());
    // experiment-level corpusEnrich / externalMarket are not in E7/E8 service set
    assert!(gate(json!({
        "fourmemeWs": {
            "corpusEnrich": {"enabled": true},
            "externalMarket": {"enabled": true},
            "onlineProfile": {"enabled": false},
            "gmgnWalletStats": {"enabled": "true"},
        },
        "onlineProfile": null,
        "preBuyCheck": null,
        "strategiesConfig": {"permanentBlockCondition": "   "},
        "backtest": {"knownFactorShortCircuit": null}
    }))
    .is_ok());
}

#[test]
fn gate0_seven_leg_fields_buy_and_sell_exact_messages() {
    assert_eq!(GATE0_LEG_FIELDS.len(), 7);
    let fields: Vec<&str> = GATE0_LEG_FIELDS.iter().map(|(f, _)| *f).collect();
    assert_eq!(
        fields,
        vec![
            "preBuyCheckCondition",
            "repeatBuyCheckCondition",
            "gmgnCheckCondition",
            "cheatCheckCondition",
            "narrativeCallCondition",
            "narrativeTriggerCondition",
            "narrativePrefetchCondition",
        ]
    );
    for field in &fields {
        for leg_kind in ["buy", "sell"] {
            let mut buy = vec![json!({"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"})];
            let mut sell = vec![json!({"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true})];
            let mut leg = json!({"id": format!("{leg_kind}0"), "priority": 1, "condition": "tokenAgeSec >= 5"});
            leg[*field] = json!("foo > 1");
            if leg_kind == "buy" { buy[0] = leg; } else { sell[0] = leg; }
            let pack = json!({"modules": {}, "buyLegs": buy, "sellLegs": sell});
            let err = gate_with_pack(json!({}), pack).unwrap_err();
            assert_eq!(err.code, GATE0_ERROR_CODE);
            let v = &err.violations[0];
            assert_eq!(v.kind, Gate0ViolationKind::LegField);
            assert_eq!(v.field.as_deref(), Some(*field));
            assert_eq!(v.leg_kind.as_deref(), Some(leg_kind));
            assert_eq!(v.leg_index, Some(0));
            assert_eq!(v.leg_id.as_deref(), Some(format!("{leg_kind}0").as_str()));
            assert_eq!(v.value.as_deref(), Some("\"foo > 1\""));
            let suffix = if fields.iter().position(|x| x == field).unwrap() < 4 {
                "legacy preBuy/GMGN 旧条件/cheat 旧条件不迁移"
            } else {
                "legacy 叙事直调/触发/预触发不迁移"
            };
            assert_eq!(
                v.message,
                format!(
                    "策略腿字段 {field}（{leg_kind}[0] id={leg_kind}0）=\"foo > 1\" —— {suffix}"
                )
            );
        }
    }
    // non-string object value uses JS String(...) ({} -> "[object Object]") => violation
    let pack = json!({
        "modules": {},
        "buyLegs": [{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","narrativePrefetchCondition":{}}],
        "sellLegs": [{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}],
    });
    let err = gate_with_pack(json!({}), pack).unwrap_err();
    assert_eq!(err.violations.len(), 1);
    assert_eq!(err.violations[0].field.as_deref(), Some("narrativePrefetchCondition"));
    assert_eq!(err.violations[0].value.as_deref(), Some("{}"));
    // buy + sell order: all buy legs first, then sell
    let pack2 = json!({
        "modules": {},
        "buyLegs": [
            {"id":"b1","priority":1,"condition":"x","preBuyCheckCondition":"a"},
            {"id":"b2","priority":2,"condition":"x","narrativeCallCondition":"b"},
        ],
        "sellLegs": [{"id":"s1","priority":1,"condition":"x","bypassDebounce":true,"cheatCheckCondition":"c"}],
    });
    let err = gate_with_pack(json!({}), pack2).unwrap_err();
    let order: Vec<(Option<&str>, Option<&str>)> = err
        .violations
        .iter()
        .map(|v| (v.leg_kind.as_deref(), v.field.as_deref()))
        .collect();
    assert_eq!(
        order,
        vec![
            (Some("buy"), Some("preBuyCheckCondition")),
            (Some("buy"), Some("narrativeCallCondition")),
            (Some("sell"), Some("cheatCheckCondition")),
        ]
    );
}

#[test]
fn gate0_config_paths_exact_messages_and_order() {
    let err = gate(json!({
        "platform": "gang",
        "preBuyCheck": {"knownFactorShortCircuit": true},
        "strategiesConfig": {"permanentBlockCondition": "x > 1"},
        "onlineProfile": {"enabled": true},
        "fourmemeWs": {"gmgnPreBuy": {"enabled": true}, "onlineProfile": {"enabled": true}},
        "backtest": {"knownFactorShortCircuit": true}
    }))
    .unwrap_err();
    assert_eq!(err.code, GATE0_ERROR_CODE);
    let paths: Vec<&str> = err.violations.iter().filter_map(|v| v.path.as_deref()).collect();
    // r4 order: E1 gang -> E5 (preBuyCheck/known/backtest.known) -> E6 -> E7 -> E8
    assert_eq!(paths[0], "config.preBuyCheck");
    assert!(err.violations[0].kind == Gate0ViolationKind::Gang);
    assert_eq!(
        paths,
        vec![
            "config.preBuyCheck",
            "config.preBuyCheck.knownFactorShortCircuit",
            "config.backtest.knownFactorShortCircuit",
            "config.strategiesConfig.permanentBlockCondition",
            "config.onlineProfile.enabled",
            "config.fourmemeWs.onlineProfile.enabled",
            "config.fourmemeWs.gmgnPreBuy.enabled",
        ]
    );
    assert_eq!(err.violations[0].message, "平台 gang 不迁移（来源=config.platform）");
    assert_eq!(
        err.violations[1].message,
        "实验配置 config.preBuyCheck 在场（={\"knownFactorShortCircuit\":true}）—— legacy preBuy 链不迁移"
    );
    assert_eq!(
        err.violations[3].message,
        "实验配置 config.backtest.knownFactorShortCircuit 在场（=true）—— legacy preBuy 链不迁移"
    );
    assert_eq!(
        err.violations[4].message,
        "实验配置 config.strategiesConfig.permanentBlockCondition 在场（=\"x > 1\"）—— legacy 永久阻断链不迁移"
    );
    assert_eq!(
        err.violations[5].message,
        "实验配置 config.onlineProfile.enabled=true（onlineProfile 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移"
    );
    assert_eq!(
        err.violations[7].message,
        "实验配置 config.fourmemeWs.gmgnPreBuy.enabled=true（gmgnPreBuy 默认关服务不迁移；仅实验级覆盖触发，base 默认不触发）—— Gate 0 停用服务不迁移"
    );
    // aggregate header + entries joined by "\n  - "
    assert!(err.message.starts_with(&format!("{GATE0_AGGREGATE_HEADER}\n  - ")));
    let json = err.to_json();
    assert_eq!(json["code"], GATE0_ERROR_CODE);
    assert_eq!(json["violations"].as_array().unwrap().len(), 8);

    // E8 service set includes gmgnWalletStats; both platform checks both ws sections, root too.
    for svc in [
        "gmgnPreBuy",
        "gmgnWalletStats",
        "accountHealthCheck",
        "gmgnEntryCheck",
    ] {
        let text = format!(
            r#"{{"platform":"both","fourmemeWs":{{"{svc}":{{"enabled":true}}}},"flapWs":{{"{svc}":{{"enabled":true}}}},"{svc}":{{"enabled":true}}}}"#
        );
        let v = serde_json::from_str::<Value>(&text).unwrap();
        let e = gate(v).unwrap_err();
        let paths: Vec<&str> = e.violations.iter().filter_map(|v| v.path.as_deref()).collect();
        assert_eq!(
            paths,
            vec![
                format!("config.fourmemeWs.{svc}.enabled"),
                format!("config.flapWs.{svc}.enabled"),
                format!("config.{svc}.enabled"),
            ]
            .iter()
            .map(|s| s.as_str())
            .collect::<Vec<_>>()
        );
    }
    // abstract r5 Lead B3: observationSignals is NOT in E8 — explicit
    // experiment enabled:true must NOT fail Gate0 (Backtest zero wiring; no
    // OBSERVE rows/services). Never any violation entry for observationSignals.
    for cfg in [
        json!({"platform":"fourmeme","fourmemeWs":{"observationSignals":{"enabled":true}}}),
        json!({"platform":"flap","flapWs":{"observationSignals":{"enabled":true}}}),
        json!({"platform":"both","fourmemeWs":{"observationSignals":{"enabled":true}},"flapWs":{"observationSignals":{"enabled":true}},"observationSignals":{"enabled":true}}),
    ] {
        assert!(gate(cfg).is_ok());
    }
    // single platform: only corresponding ws section (plus root)
    let e = gate(json!({
        "platform": "fourmeme",
        "fourmemeWs": {"gmgnPreBuy": {"enabled": true}},
        "flapWs": {"gmgnPreBuy": {"enabled": true}},
    }))
    .unwrap_err();
    assert_eq!(
        e.violations.iter().filter_map(|v| v.path.as_deref()).collect::<Vec<_>>(),
        vec!["config.fourmemeWs.gmgnPreBuy.enabled"]
    );
    // onlineProfile E7 checks both ws sections regardless of platform
    let e = gate(json!({
        "platform": "fourmeme",
        "flapWs": {"onlineProfile": {"enabled": true}},
    }))
    .unwrap_err();
    assert_eq!(
        e.violations[0].path.as_deref(),
        Some("config.flapWs.onlineProfile.enabled")
    );
    // gang sources
    let e2 = check_gate0(&Gate0Input {
        experiment_config: &JsVal::object(),
        pack: None,
        platforms: Some(&["fourmeme".to_string(), "gang".to_string()]),
        has_gang_token_meta: true,
    })
    .unwrap_err();
    let msgs: Vec<&str> = e2.violations.iter().map(|v| v.message.as_str()).collect();
    assert_eq!(
        msgs,
        vec![
            "平台 gang 不迁移（来源=resolved platforms）",
            "平台 gang 不迁移（来源=token meta）",
        ]
    );
}

#[test]
fn gate0_modules_u1_u2_u3_and_shared_helper_message() {
    let sell = json!([{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]);
    // E2 each gate key non-v2 values
    for m in ["cheatCheck", "actFrontGate", "buyPointCheck"] {
        for bad in [json!("v1"), json!("v3"), Value::Null, json!(1)] {
            let mut modules = serde_json::Map::new();
            modules.insert(m.to_string(), bad.clone());
            let pack = json!({"modules": modules, "buyLegs": [], "sellLegs": sell});
            let err = gate_with_pack(json!({}), pack).unwrap_err();
            assert_eq!(err.violations[0].kind, Gate0ViolationKind::JevModule);
            assert_eq!(err.violations[0].module.as_deref(), Some(m));
            assert_eq!(
                err.violations[0].message,
                format!(
                    "策略包 modules.{m}={} 为 Jev 代（非因子代 \"v2\"）—— Jev v1 不迁移",
                    bad
                )
            );
        }
    }
    // E2-only error equals M3 shared helper message byte-for-byte (same key order).
    // factorCheck present so E2b adds no extra violation.
    let pack = json!({
        "modules": {"cheatCheck":"v1","actFrontGate":"v1","buyPointCheck":"v1","factorCheck":"v1"},
        "buyLegs": [],
        "sellLegs": sell
    });
    let err = gate_with_pack(json!({}), pack).unwrap_err();
    let modules_text =
        "{\"cheatCheck\":\"v1\",\"actFrontGate\":\"v1\",\"buyPointCheck\":\"v1\",\"factorCheck\":\"v1\"}";
    let helper = richer_strategy::strategy::gate0::assert_gate0_jev_modules_allowed(
        &parse_js_val(modules_text).unwrap(),
    )
    .unwrap_err();
    assert_eq!(err.message, helper.message());
    // Aggregate header equals shared helper header line.
    let helper_empty = richer_strategy::strategy::gate0::gate0_jev_module_error_message(&[]);
    assert!(helper_empty.starts_with(&format!("{GATE0_AGGREGATE_HEADER}\n  - ")));

    // U1 missing each module (all others present v2)
    for missing in ["cheatCheck", "actFrontGate", "buyPointCheck"] {
        let mut modules = serde_json::Map::new();
        for m in ["cheatCheck", "actFrontGate", "buyPointCheck"] {
            if m != missing {
                modules.insert(m.to_string(), json!("v2"));
            }
        }
        modules.insert("factorCheck".into(), json!("v1"));
        let pack = json!({"modules": modules, "buyLegs": [], "sellLegs": sell});
        let err = gate_with_pack(json!({}), pack).unwrap_err();
        assert_eq!(err.violations.len(), 1);
        assert_eq!(err.violations[0].kind, Gate0ViolationKind::UnifiedModule);
        assert_eq!(
            err.violations[0].message,
            format!("策略包 modules.{missing} 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）")
        );
    }
    // U1 missing factorCheck
    let pack = json!({"modules": {"cheatCheck":"v2","actFrontGate":"v2","buyPointCheck":"v2"}, "buyLegs": [], "sellLegs": sell});
    let err = gate_with_pack(json!({}), pack).unwrap_err();
    assert_eq!(
        err.violations[0].message,
        "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）"
    );
    // U2: only factorCheck => three missing gate modules, in GATE0_JEV_MODULES order
    let pack = json!({"modules": {"factorCheck":"v1"}, "buyLegs": [], "sellLegs": sell});
    let err = gate_with_pack(json!({}), pack).unwrap_err();
    let msgs: Vec<&str> = err.violations.iter().map(|v| v.message.as_str()).collect();
    assert_eq!(
        msgs,
        vec![
            "策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.actFrontGate 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
            "策略包 modules.buyPointCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）",
        ]
    );
    // U2: only signalGate leg (no modules key) => 3 missing + factorCheck missing + signalGate reason
    let pack = json!({
        "buyLegs": [{"id":"b1","priority":1,"condition":"x","signalGate":{"maxTriggers":1}}],
        "sellLegs": sell,
    });
    let err = gate_with_pack(json!({}), pack.clone()).unwrap_err();
    assert_eq!(err.violations.len(), 5);
    assert_eq!(
        err.violations[3].message,
        "策略包 modules.factorCheck 缺席（unified v2 门层需 factorCheck 启用）"
    );
    assert_eq!(
        err.violations[4].message,
        "策略包含 signalGate 买腿但 modules 未启用 unified v2 门层（cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\" 且 factorCheck 在场）"
    );
    // U2 fails even with signalGateReal=false
    let cfg = json!({"backtest":{"signalGateReal":false,"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}});
    assert!(gate_with_pack(cfg, pack).is_err());
    // modules aggregate order E2 (module own-key order) then E2b missing
    let pack = json!({"modules": {"buyPointCheck":"v1","cheatCheck":"v2"}, "buyLegs": [], "sellLegs": sell});
    let err = gate_with_pack(json!({}), pack).unwrap_err();
    assert_eq!(err.violations[0].kind, Gate0ViolationKind::JevModule);
    assert_eq!(err.violations[0].module.as_deref(), Some("buyPointCheck"));
    assert_eq!(err.violations[1].kind, Gate0ViolationKind::UnifiedModule);
    assert_eq!(err.violations[1].module.as_deref(), Some("actFrontGate"));
}

#[test]
fn gate0_jsons_entry_and_full_scan_order() {
    assert!(check_gate0_jsons(r#"{"platform":"fourmeme"}"#, None, None, false).is_ok());
    assert!(check_gate0_jsons(r#"{"platform":"gang"}"#, None, None, false).is_err());
    let pack = json!({
        "modules": {"factorCheck":"v1"},
        "buyLegs": [{"id":"b1","priority":1,"condition":"x","storyCondition":"x","preBuyCheckCondition":"x"}],
        "sellLegs": [{"id":"s1","priority":1,"condition":"x","bypassDebounce":true,"narrativePrefetchCondition":"x"}],
    });
    let err = gate_with_pack(
        json!({"platform":"gang","preBuyCheck":{},"onlineProfile":{"enabled":true}}),
        pack,
    )
    .unwrap_err();
    let kinds: Vec<Gate0ViolationKind> = err.violations.iter().map(|v| v.kind.clone()).collect();
    assert_eq!(
        kinds,
        vec![
            Gate0ViolationKind::Gang,
            Gate0ViolationKind::Config,
            Gate0ViolationKind::ServiceEnabled,
            Gate0ViolationKind::UnifiedModule,
            Gate0ViolationKind::UnifiedModule,
            Gate0ViolationKind::UnifiedModule,
            Gate0ViolationKind::LegField,
            Gate0ViolationKind::LegField,
        ]
    );
}

// ────────────────────────────── coverage ──────────────────────────────

#[test]
fn validate_startup_mixed_invalid_pack_flows_modules_standard_then_legs() {
    let clock = Arc::new(ScriptedClock::new());
    let ids = Arc::new(ScriptedIdGenerator::new());
    let engine = BacktestEngine::new(BacktestEngineOptions {
        clock,
        ids,
        base_config: Some(base_cfg()),
        env_frozen: false,
        cache_dir: std::path::PathBuf::from("/tmp/richer-m2t1-unused"),
    });
    let cfg = jv(r#"{"strategyId":"p","platform":"fourmeme","backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#);
    let mixed = parse_js_val(
        r#"{"modules":{"bogus":"v1"},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","preBuyCheckCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#,
    )
    .unwrap();
    // Unknown module + legacy leg -> standard resolver error wins over E3/E4.
    let e = engine.validate_startup(&cfg, Some(&mixed), None, false).unwrap_err();
    assert_eq!(e.code(), "BACKTEST_STRATEGY_PACK_INVALID");
    assert!(e.message().contains("未知模块名 \"bogus\""), "{}", e.message());
    assert!(!e.message().contains("preBuyCheckCondition"));

    // E2 non-v2 still precedes standard validation and legs.
    let e2_pack = parse_js_val(
        r#"{"modules":{"bogus":"v1","cheatCheck":"v1"},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","preBuyCheckCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#,
    )
    .unwrap();
    let e2 = engine.validate_startup(&cfg, Some(&e2_pack), None, false).unwrap_err();
    assert!(matches!(e2, EngineError::Gate0(_)));
    assert!(e2.message().contains("modules.cheatCheck"));
    assert!(!e2.message().contains("preBuyCheckCondition"));

    // Valid modules + legacy leg -> Gate0 E3/E4 after standard validation.
    let leg_pack = parse_js_val(
        r#"{"modules":{},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5","narrativePrefetchCondition":"x > 1"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#,
    )
    .unwrap();
    let e3 = engine.validate_startup(&cfg, Some(&leg_pack), None, false).unwrap_err();
    assert!(matches!(e3, EngineError::Gate0(_)));
    assert!(e3.message().contains("narrativePrefetchCondition"));

    // observationSignals explicit enabled passes Gate0.
    let obs = jv(r#"{"platform":"fourmeme","fourmemeWs":{"observationSignals":{"enabled":true}},"backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-06T00:00:00Z"}}"#);
    let pack_ok = parse_js_val(
        r#"{"modules":{},"buyLegs":[{"id":"b1","priority":1,"condition":"tokenAgeSec >= 5"}],"sellLegs":[{"id":"s1","priority":1,"condition":"profitPercent > 100","bypassDebounce":true}]}"#,
    )
    .unwrap();
    assert!(engine.validate_startup(&obs, Some(&pack_ok), None, false).is_ok());
}

#[test]
fn coverage_universe_matrix_counts_and_registry_crosscheck() {
    let root = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..");
    let path = root.join("docs/rust-migration/pointtype-arm-matrix.json");
    let text = std::fs::read_to_string(&path).unwrap();
    let matrix: Value = serde_json::from_str(&text).unwrap();
    let u = Universe::from_matrix_json(&matrix).unwrap();
    assert!(u.matches_baseline_counts(), "counts {:?}", u.counts());
    assert_eq!(u.counts(), (29, 7, 119, 490));
    assert_eq!(u.policy_missing_arms.len(), 8);
    assert!(u.cross_check_builtin().is_empty(), "{:?}", u.cross_check_builtin());
}

#[test]
fn coverage_validator_schema_and_diff_gate() {
    assert_eq!(Coverage::from_json(&json!({})).unwrap_err().0, "coverage 缺字段 pointTypes");
    let c = Coverage::from_json(&json!({
        "pointTypes": {"a": ["f1"]},
        "sellPointTypes": {},
        "gateArms": {},
        "factorKeys": {},
    }))
    .unwrap();
    assert_eq!(c.point_types["a"], vec!["f1"]);
    assert!(Coverage::from_json(&json!({
        "pointTypes": {"a": [""]}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {}
    }))
    .is_err());

    // M5 expect.coverage arrays normalized to item -> [fixtureId]
    let m5 = Coverage::from_item_arrays(
        &json!({"pointTypes": ["a"], "sellPointTypes": [], "gateArms": ["x"], "factorKeys": []}),
        "eng-1",
    )
    .unwrap();
    assert_eq!(m5.point_types["a"], vec!["eng-1"]);
    assert_eq!(m5.gate_arms["x"], vec!["eng-1"]);

    // startup fail-fast schema (r4)
    let fail_fast = json!({
        "fixtureId": "bt-t1-gate0-failfast-001",
        "slice": "M2-T1",
        "coverage": {"pointTypes": {}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {}},
        "clockScript": {},
        "idScript": {},
        "settleScript": [],
        "expectMode": "exact",
        "expect": {
            "exit": "startup_fail_fast",
            "error_code": "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY",
            "error_contains": [
                GATE0_AGGREGATE_HEADER,
                "实验配置 config.backtest.knownFactorShortCircuit 在场（=true）—— legacy preBuy 链不迁移"
            ],
            "calls": [],
            "call_counts": {"preBuyCheck": 0, "gmgn": 0, "narrative": 0, "opb": 0, "corpus": 0}
        }
    });
    let schema = validate_fixture_expect_schema(&fail_fast).unwrap();
    assert_eq!(schema.exit, EXPECT_EXIT_STARTUP_FAIL_FAST);
    assert!(schema.gate0_failfast);
    assert_eq!(schema.call_counts.len(), 5);

    let mut bad = fail_fast.clone();
    bad["expect"]["exit"] = json!("bogus");
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["expect"]["error_contains"][0] = json!("wrong header");
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["expect"]["call_counts"]["gmgn"] = json!(1);
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["expect"]["calls"] = json!([{"target":"x"}]);
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["expect"]["ticksCount"] = json!(0);
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["clockScript"] = json!({"PmInitNow": [1]});
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["expect"]["error_code"] = json!(null);
    assert!(validate_fixture_expect_schema(&bad).is_err());
    let mut bad = fail_fast.clone();
    bad["expectMode"] = json!("observation");
    assert!(validate_fixture_expect_schema(&bad).is_err());

    let ok_fixture = json!({
        "fixtureId": "bt-ok-001",
        "slice": "M2-T1",
        "coverage": {"pointTypes": {"a": ["bt-ok-001"]}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {}},
        "clockScript": {"PmInitNow": [1]},
        "idScript": {"Signal": ["s1"]},
        "expectMode": "exact",
        "expect": {"exit": "ok", "error_code": null, "error_contains": [], "calls": [], "call_counts": {}}
    });
    assert_eq!(validate_fixture_expect_schema(&ok_fixture).unwrap().exit, EXPECT_EXIT_OK);
    let mut bad_ok = ok_fixture.clone();
    bad_ok["expect"]["error_code"] = json!("X");
    assert!(validate_fixture_expect_schema(&bad_ok).is_err());

    // Tightened validator: eng-gate0-* positive fixture also requires schema,
    // startup_fail_fast requires settleScript=[] present (missing rejected).
    let eng_ok_no_schema = json!({
        "fixtureId": "eng-gate0-pos-no-schema",
        "slice": "M5",
        "coverage": {"pointTypes": ["a"], "sellPointTypes": [], "gateArms": [], "factorKeys": []},
        "clockScript": {}, "idScript": {},
        "expectMode": "exact",
        "expect": {"exit": "ok", "error_code": null, "error_contains": [], "calls": [], "call_counts": {}}
    });
    let errs = validate_fixture_expect_schema(&eng_ok_no_schema).unwrap_err();
    assert!(errs.iter().any(|e| e.contains("eng-gate0-* fixture 须 schema=")), "{:?}", errs);
    let mut eng_ok_with_schema = eng_ok_no_schema.clone();
    eng_ok_with_schema["schema"] = json!("m5-engine-case/v1");
    assert!(validate_fixture_expect_schema(&eng_ok_with_schema).is_ok());
    let mut no_settle = fail_fast.clone();
    no_settle.as_object_mut().unwrap().remove("settleScript");
    let errs = validate_fixture_expect_schema(&no_settle).unwrap_err();
    assert!(errs.iter().any(|e| e.contains("settleScript=[]")), "{:?}", errs);
    // check_coverage enforces baseline matrix scale by default.
    let mini = Universe {
        point_types: vec!["a".into()], sell_point_types: vec![],
        gate_arms: vec![], factor_keys: vec![], policy_missing_arms: vec![],
    };
    let rep = check_coverage(&mini, &[]);
    assert!(!rep.ok);
    assert!(!rep.universe_errors.is_empty());

    // Differential gate on a mini universe
    let universe = Universe {
        point_types: vec!["a".into(), "b".into()],
        sell_point_types: vec!["s".into()],
        gate_arms: vec!["arm".into()],
        factor_keys: vec!["k".into()],
        policy_missing_arms: vec![],
    };
    let full = json!({
        "fixtureId": "f1",
        "slice": "M2-T1",
        "coverage": {
            "pointTypes": {"a": ["f1"], "b": ["f1"]},
            "sellPointTypes": {"s": ["f1"]},
            "gateArms": {"arm": ["f1"]},
            "factorKeys": {"k": ["f1"]}
        },
        "clockScript": {"PmInitNow": [1]},
        "idScript": {"Signal": ["s1"]},
        "expectMode": "exact",
        "expect": {"exit": "ok", "error_code": null, "error_contains": [], "calls": [], "call_counts": {}}
    });
    let entry = FixtureCoverageEntry::from_fixture_json(&full, true, true).unwrap();
    let report = check_coverage_with_baseline(&universe, &[entry], false);
    assert!(report.ok, "{:?}", report.to_json());
    assert_eq!(report.covered_counts, (2, 1, 1, 1));
    assert_eq!(report.missing_total(), 0);

    let entry_missing = FixtureCoverageEntry::from_fixture_json(
        &json!({
            "fixtureId": "f1", "slice": "M2-T1",
            "coverage": {"pointTypes": {"a": ["f1"]}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {}},
            "clockScript": {}, "idScript": {}, "expectMode": "exact",
            "expect": {"exit": "ok", "error_code": null, "error_contains": [], "calls": [], "call_counts": {}}
        }),
        true,
        true,
    )
    .unwrap();
    let rep = check_coverage_with_baseline(&universe, &[entry_missing], false);
    assert!(!rep.ok);
    assert_eq!(rep.missing_point_types, vec!["b"]);
    assert_eq!(rep.missing_sell_point_types, vec!["s"]);
    assert_eq!(rep.missing_gate_arms, vec!["arm"]);
    assert_eq!(rep.missing_factor_keys, vec!["k"]);

    // referenced unknown fixture / invalid fixture / unknown item fail the gate
    let unknown_ref = FixtureCoverageEntry::from_fixture_json(
        &json!({
            "fixtureId": "f2", "slice": "M2-T1",
            "coverage": {"pointTypes": {"a": ["nope"]}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {}},
            "clockScript": {}, "idScript": {}, "expectMode": "exact",
            "expect": {"exit": "ok", "error_code": null, "error_contains": [], "calls": [], "call_counts": {}}
        }),
        true,
        true,
    )
    .unwrap();
    let rep = check_coverage_with_baseline(&universe, &[unknown_ref], false);
    assert!(!rep.ok);
    let invalid = FixtureCoverageEntry::from_fixture_json(&full, true, false).unwrap();
    let rep = check_coverage_with_baseline(&universe, &[invalid], false);
    assert!(!rep.ok);
    let bad_schema = FixtureCoverageEntry::from_fixture_json(
        &json!({
            "fixtureId": "f3", "slice": "M2-T1",
            "coverage": {"pointTypes": {"a": ["f3"]}, "sellPointTypes": {}, "gateArms": {}, "factorKeys": {}},
            "clockScript": {}, "idScript": {}, "expectMode": "exact",
            "expect": {"exit": "startup_fail_fast"}
        }),
        true,
        true,
    )
    .unwrap();
    assert!(!bad_schema.schema_errors.is_empty());
    assert!(!check_coverage_with_baseline(&universe, &[bad_schema], false).ok);

    // M5 shared fixture parsing via `id` + `expect.coverage`
    let m5_fixture = json!({
        "schema": "m5-engine-case/v1",
        "id": "eng-gate0-u1-missing-module-001",
        "clockScript": {},
        "idScript": {},
        "settleScript": [],
        "expectMode": "exact",
        "expect": {
            "exit": "startup_fail_fast",
            "error_code": "BACKTEST_GATE0_UNSUPPORTED_DEPENDENCY",
            "error_contains": [
                GATE0_AGGREGATE_HEADER,
                "策略包 modules.cheatCheck 缺席（M5 仅迁 unified v2 门层：cheatCheck/actFrontGate/buyPointCheck 须全为 \"v2\"）"
            ],
            "calls": [],
            "call_counts": {"preBuyCheck": 0, "gmgn": 0, "narrative": 0, "opb": 0, "corpus": 0},
            "coverage": {"pointTypes": ["a"], "sellPointTypes": [], "gateArms": [], "factorKeys": []}
        }
    });
    let e = FixtureCoverageEntry::from_fixture_json(&m5_fixture, true, true).unwrap();
    assert_eq!(e.fixture_id, "eng-gate0-u1-missing-module-001");
    assert!(e.schema_errors.is_empty(), "{:?}", e.schema_errors);
    assert_eq!(e.coverage.point_types["a"], vec!["eng-gate0-u1-missing-module-001"]);
}

#[test]
fn coverage_minimal_legal_legs_and_pack() {
    let legs = generate_minimal_point_type_legs().unwrap();
    assert_eq!(legs.len(), 29);
    validate_minimal_legs(&legs).unwrap();
    let normal = legs.iter().find(|l| l.point_type.is_none()).unwrap();
    assert_eq!(normal.condition, "tokenAgeSec >= 0");
    assert_eq!(legs.iter().filter(|l| l.point_type.is_some()).count(), 28);
    let mut seen = std::collections::BTreeSet::new();
    for l in &legs {
        assert!(seen.insert(l.id.clone()));
        assert!(!l.condition.trim().is_empty());
    }
    let pack = generate_minimal_point_type_pack().unwrap();
    assert_eq!(pack["buyLegs"].as_array().unwrap().len(), 29);
    assert_eq!(pack["sellLegs"].as_array().unwrap().len(), 1);
    let cfg = JsVal::object();
    let pack_js = parse_js_val(&pack.to_string()).unwrap();
    let p = Gate0PackInput::from_definition(Some(&pack_js));
    assert!(check_gate0(&Gate0Input::new(&cfg, Some(&p))).is_ok());
    // The minimal pack is also accepted by the shared pure resolver.
    let deps = richer_strategy::PackResolveDeps {
        pack_row: Some(richer_strategy::PackRow {
            id: JsVal::String("p".into()),
            name: JsVal::String("minimal".into()),
            version: JsVal::Number(1.0),
            definition: pack_js.clone(),
        }),
        pack_error: None,
        module_versions: richer_strategy::strategy::ModuleVersionProvider::baseline(),
        fa_keys: richer_strategy::FactorKeySets::baseline().fa,
        resolved_at: "2026-12-24T00:00:00.000Z".into(),
    };
    let cfg_js = parse_js_val(r#"{"strategyId":"p"}"#).unwrap();
    let resolved = richer_strategy::resolve_strategy_pack_strict(
        &cfg_js,
        &JsVal::String("exp".into()),
        &deps,
    )
    .unwrap();
    assert!(!resolved.early_return);

    // invalid minimal pack helper rejects duplicates / normal binding
    let mut bad = legs.clone();
    bad[1].id = bad[0].id.clone();
    assert!(validate_minimal_legs(&bad).is_err());
    assert_eq!(
        richer_backtest::coverage::suggested_fixture_prefix("pointTypes", "x").unwrap(),
        "bt-pt-x-"
    );
    assert_eq!(
        richer_backtest::coverage::suggested_fixture_prefix("gateArms", "x").unwrap(),
        "bt-arm-x-"
    );
    let _ = CoverageError("x".to_string()).0;
}

// ────────────────────────────── engine seam ──────────────────────────────

#[test]
fn engine_validate_startup_load_seam_and_unimplemented_main_loop() {
    let clock = Arc::new(ScriptedClock::new());
    let ids = Arc::new(ScriptedIdGenerator::new());
    let engine = BacktestEngine::new(BacktestEngineOptions {
        clock,
        ids,
        base_config: Some(base_cfg()),
        env_frozen: false,
        cache_dir: std::path::PathBuf::from("/tmp/richer-m2t1-unused"),
    });
    assert_eq!(engine.id, "backtest_0"); // scripted exhaustion fallback label

    // Gate0 precedes config parse
    let bad_cfg = jv(r#"{"preBuyCheck":{"x":1},"backtest":{"sourceExperimentId":"s1"}}"#);
    let e = engine.validate_startup(&bad_cfg, None, None, false).unwrap_err();
    assert!(matches!(e, EngineError::Gate0(_)));
    assert_eq!(e.code(), GATE0_ERROR_CODE);
    assert_eq!(e.exit_code(), 1);

    // Gate0 pass => config error surfaced
    let no_chan = jv(r#"{"backtest":{}}"#);
    let e = engine.validate_startup(&no_chan, None, None, false).unwrap_err();
    assert!(matches!(e, EngineError::Config(_)));
    assert!(e.message().contains("缺少 token 集口径"));

    // Success stores config
    let cfg = jv(r#"{
      "platform":"fourmeme",
      "backtest":{"startTime":"2026-12-05T00:00:00Z","endTime":"2026-12-07T00:00:00Z","cacheEnabled":false,"stripSenderAddress":true,"maxTickRows":100}
    }"#);
    let parsed = engine.validate_startup(&cfg, None, None, false).unwrap();
    assert_eq!(parsed.ws_config.get("signalDebounceMs").map(|v| v.js_to_number()), Some(200.0));
    assert!(engine.config().is_some());

    // First-batch loading seam: build_load_config + load_ticks over fake client
    struct FakeClient {
        rows: Vec<TickRow>,
        calls: usize,
    }
    impl TickQueryClient for FakeClient {
        fn head_id(&mut self, _c: Option<&str>) -> Result<Option<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
            Ok(Some(2.0))
        }
        fn probe_chunk(&mut self, _c: Option<&str>, _p: &str, _q: &ProbeQuery) -> Result<Vec<f64>, richer_backtest::tick_cache::codec::TickCacheError> {
            Ok(vec![])
        }
        fn anchor_exists(&mut self, _c: Option<&str>, _id: f64) -> Result<bool, richer_backtest::tick_cache::codec::TickCacheError> {
            Ok(true)
        }
        fn count_fetch_chunk(&mut self, _c: Option<&str>, _q: &CountFetchQuery) -> Result<CountFetchPage, richer_backtest::tick_cache::codec::TickCacheError> {
            self.calls += 1;
            Ok(CountFetchPage { count: Some(self.rows.len() as f64), data: self.rows.clone() })
        }
        fn keyset_page(&mut self, _c: Option<&str>, _q: &KeysetQuery) -> Result<Vec<TickRow>, richer_backtest::tick_cache::codec::TickCacheError> {
            Ok(vec![])
        }
    }
    let rows = vec![
        TickRow::from_raw(r#"{"id":2,"token_address":"0xTok","trade_type":"sell","trader_address":"0xt","sender_address":"0xs","price_bnb":2e-9,"price_usd":null,"bnb_amount":0.2,"token_amount":100,"block_number":10,"log_index":1,"block_time":"2026-12-05T01:00:00.000Z","tx_hash":"0x2","log_index":1,"price_outlier":false,"platform":"fourmeme","quote_token":null}"#).unwrap(),
        TickRow::from_raw(r#"{"id":1,"token_address":"0xTok","trade_type":"buy","trader_address":"0xt","sender_address":"0xs","price_bnb":1e-9,"price_usd":null,"bnb_amount":0.1,"token_amount":100,"block_number":9,"log_index":0,"block_time":"2026-12-05T00:59:59.000Z","tx_hash":"0x1","log_index":0,"price_outlier":false,"platform":"fourmeme","quote_token":null}"#).unwrap(),
    ];
    let load_cfg = engine.build_load_config(&parsed, vec!["0xTok".into()], Some("exp1".into()));
    assert_eq!(load_cfg.platforms, vec!["fourmeme"]);
    assert_eq!(load_cfg.addresses, vec!["0xTok"]);
    assert_eq!(load_cfg.max_tick_rows.as_ref().map(|v| v.js_to_number()), Some(100.0));
    assert!(load_cfg.strip_sender_address);
    let mut client = FakeClient { rows, calls: 0 };
    let sleeper = RecordingSleeper::new();
    let out = engine
        .load_ticks(&mut client, &load_cfg, &NullLogger, &sleeper, 1_798_101_460_316.0)
        .unwrap();
    assert_eq!(out.ticks.len(), 2);
    assert_eq!(out.ticks[0].price_bnb, 1e-9);
    assert_eq!(out.ticks[1].price_bnb, 2e-9);
    assert!(out.ticks[0].sender_address.is_none()); // stripSenderAddress
    assert!(sleeper.recorded().is_empty());
    assert_eq!(client.calls, 1);
    // load uses `block_time` -> timestamp; tx_hash preserved
    assert!(out.ticks[0].timestamp < out.ticks[1].timestamp);

    // Frozen missing cache fails loudly through the same seam (zero client calls).
    let mut frozen_cfg = parsed.clone();
    frozen_cfg.frozen_tick_cache = true;
    frozen_cfg.cache_enabled = true;
    let tmp = temp_cache_dir("frozen-missing");
    let frozen_engine = BacktestEngine::new(BacktestEngineOptions {
        clock: Arc::new(ScriptedClock::new()),
        ids: Arc::new(ScriptedIdGenerator::new()),
        base_config: Some(base_cfg()),
        env_frozen: false,
        cache_dir: tmp.clone(),
    });
    let load_cfg2 = frozen_engine.build_load_config(&frozen_cfg, vec!["0xTok".into()], Some("exp1".into()));
    let e = frozen_engine
        .load_ticks(&mut client, &load_cfg2, &NullLogger, &NoopSleeper, 1_798_101_460_316.0)
        .unwrap_err();
    assert_eq!(e.code(), "BACKTEST_LOAD_FAILED");
    assert!(e.message().contains("frozen tick cache 不可用"));
    let _ = std::fs::remove_dir_all(&tmp);

    // Unimplemented main loop error carries stable code + exit 1
    let e = engine.run_main_loop().unwrap_err();
    assert!(matches!(e, EngineError::UnimplementedMainLoop));
    assert_eq!(e.code(), BACKTEST_UNIMPLEMENTED_CODE);
    assert_eq!(e.exit_code(), BACKTEST_UNIMPLEMENTED_EXIT_CODE);
    assert_eq!(BACKTEST_UNIMPLEMENTED_EXIT_CODE, 1);
    let _ = richer_backtest::tick_cache::codec::DEFAULT_REL_CACHE_DIR;
    let _ = sha1_hex_str("x");
}

fn temp_cache_dir(tag: &str) -> std::path::PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "richer-backtest-m2t1-{}-{}",
        std::process::id(),
        tag
    ));
    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::create_dir_all(&dir);
    dir
}
