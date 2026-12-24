#![allow(clippy::too_many_arguments)]

use std::cell::RefCell;
use std::rc::Rc;

use richer_analysis::engine_contract::{
    build_blocked_signal_shape, engine_factor_sell_filter_evaluate,
    engine_init_factor_sell_filter, JsThrowError,
};
use richer_analysis::factor_sell_filter::{
    judge_factor_sell_filter, normalize_factor_sell_filter_config,
    normalize_factor_sell_filter_config_value, MM_LOSS_BROKEN_GAP64_PCT,
    MM_LOSS_BROKEN_IDLE_SEC,
};
use richer_analysis::jsutil::*;
use richer_analysis::sell_gate_layer::{
    build_sell_gate_layer_section_from_jsval, decide_sell_gate_layer,
    evaluate_sell_gate_arms, judge_sell_gate_layer, resolve_sell_gate_activation,
    sell_gate_def, summarize_sell_gate_layer_value, DOWNTREND_LEG_SIGNATURE_FACTOR,
    PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES, SELL_GATE_CHAIN, SELL_GATE_EXEMPT_LABELS,
    SELL_GATE_LAYER_VERSION, SELL_GATE_OFFBY_LABELS, WEAK_ZHUANG_HEAT_MIN_ACT30_BNB,
};
use richer_analysis::sell_point_classifier::{
    classify_sell_point_type, classify_sell_point_type_core,
};
use richer_analysis::sell_side::dip_bounce_exit::{
    dip_bounce_exit_sell_leg_json, is_dip_bounce_exit_leg_condition, DIP_BOUNCE_EXIT_BUY_TYPE,
    DIP_BOUNCE_EXIT_CONDITION, DIP_BOUNCE_EXIT_MAX_HOLD_SEC, DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT,
};
use richer_analysis::sell_side::high_profit_no_backing_exit::{
    high_profit_no_backing_exit_json, high_profit_no_backing_exit_sell_leg_json,
    is_high_profit_no_backing_exit_condition_value, HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
};
use richer_analysis::sell_side::participant_profile::{
    aggregate_participant_profile, select_top_buyers,
};
use richer_analysis::sell_side::premise_fail_exit::{
    premise_fail_exit_sell_leg_json, PREMISE_FAIL_EXIT_CONDITION, PREMISE_FAIL_FACTOR,
};
use richer_analysis::sell_side::profit_lock_exit::{
    build_profit_lock_condition_default,
    build_profit_lock_condition_value, is_profit_lock_exit_condition_value,
    profit_lock_mcap_tiers_json, profit_lock_sell_legs_json, profit_lock_tier_basis_value,
    tier_clause, PROFIT_LOCK_DRAWDOWN_KEY, PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC,
    PROFIT_LOCK_HIGH_TIER_MIN_MCAP, PROFIT_LOCK_LEGACY_TIER_MCAP_KEY, PROFIT_LOCK_MCAP_TIERS,
    PROFIT_LOCK_TIER_MCAP_KEY,
};
use richer_analysis::sell_side::stall_restart::{
    evaluate_stall_restart_val, SR_ATH_MAX_PCT, SR_EARLY_WALLETS_MIN, SR_EXIT_MAX_SEC,
    SR_EXIT_MIN_BNB, SR_HOLDER_DUST_BNB, SR_HOLDERS_MIN, SR_RETENTION_MIN, SR_STALL_MIN_SEC,
    SR_VOL_MAX_BNB,
};
use richer_analysis::tpa_conviction::{
    aggregate_wallet_history_quality, compute_conviction, compute_wallet_history_quality_with,
    evaluate_conviction_gate, resolve_conviction_config, ConvictionConfig, DEFAULT_CONVICTION_LINES,
    TPA_CONVICTION_MODEL, TPA_CONVICTION_VERSION,
};
use richer_analysis::tpa_gate::{
    build_tpa_factors_snapshot, build_tpa_gate_row, default_config_jsval, default_lines_jsval,
    evaluate_tpa_gate, merge_config, resolve_tpa_lines,
};
use richer_analysis::tpa_gate_layer::{
    tpa_decide_gate_layer_projection, tpa_gate_activation_value, tpa_gate_layer_rows_value,
};
use richer_analysis::tpa_service::{FaStateView, TpaGateService, TrimResult};
use richer_core::fa_pure_monitors::{
    MM_SHAPE_BROKEN_MIN_SEC, MM_SHAPE_EXEMPT_BUY_TYPES, MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
    MM_SHAPE_LOOSE_KEYS, MM_SHAPE_LOOSE_LINES, MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
    MM_SHAPE_STRICT_LINES,
};
use richer_core::fa_shared_constants::{
    is_entry_small_sell_bundle_exit_condition, is_market_maker_buy_type, ACT_STAGE_HOT_MIN_ATH_VS_PCT,
    MARKET_MAKER_BUY_TYPES, SELL_PASS_GATE_IDS,
};
use richer_core::fa_pure_monitors::is_mm_downside_exit_leg;
use richer_strategy::condition_evaluator::ConditionEvaluator;
use richer_strategy::{FactorResults, JsVal};
use serde_json::{json, Value};

use super::fake_db::FakeDb;
use super::sha256::sha256_hex;
use super::{OpErr, SharedClock, SharedLogger, StubBuilder};
use richer_analysis::wallet::tpa_adapter::{RealWalletProfileBuilder, RealWalletScorer};
use super::js;

fn prop_or(v: &JsVal, k: &str, d: JsVal) -> JsVal {
    let x = prop(v, k);
    if matches!(x, JsVal::Undefined) { d } else { x }
}

fn jnum_v(x: f64) -> Value {
    jnum(x)
}

fn to_err(e: String) -> OpErr {
    OpErr::from_string(e)
}

fn err_from_string(e: String) -> OpErr {
    if e.starts_with("TypeError: ") {
        OpErr::TypeError(e["TypeError: ".len()..].to_string())
    } else if e.contains("is not iterable")
        || e.starts_with("Cannot read properties of")
        || e.contains("is not a function")
    {
        OpErr::TypeError(e)
    } else {
        OpErr::Error(e)
    }
}

fn jsval_to_str(v: &JsVal) -> String {
    str_of(v)
}

// ───────────────────────── main dispatch ─────────────────────────

pub fn run_op(op: &str, input_raw: &Value) -> Result<Value, OpErr> {
    if let Some(r) = super::buy_point_ops::run_bp_op(op, input_raw) {
        return r;
    }
    if let Some(r) = super::wallet_ops::run_wallet_op(op, input_raw) {
        return r;
    }
    let i = js(input_raw.clone());
    match op {
        // ── conviction ──
        "conviction.constants" => {
            let lines = JsVal::object_pairs([
                ("zhuangStrengthThr", JsVal::Number(DEFAULT_CONVICTION_LINES.zhuang_strength_thr)),
                ("retailWillingnessThr", JsVal::Number(DEFAULT_CONVICTION_LINES.retail_willingness_thr)),
                ("convictionThr", JsVal::Number(DEFAULT_CONVICTION_LINES.conviction_thr)),
                ("zhuangDumpLine", JsVal::Number(DEFAULT_CONVICTION_LINES.zhuang_dump_line)),
            ]);
            let wh = JsVal::object_pairs([
                ("enabled", JsVal::Bool(true)),
                (
                    "excludeCategories",
                    JsVal::array(vec![
                        JsVal::str("wash"),
                        JsVal::str("high_mcap_wash"),
                        JsVal::str("pump_dump"),
                    ]),
                ),
            ]);
            let cfg = JsVal::object_pairs([
                ("enabled", JsVal::Bool(true)),
                ("zhuangTopN", JsVal::Number(3.0)),
                ("bigSharePct", JsVal::Number(5.0)),
                ("retailCountRef", JsVal::Number(15.0)),
                ("top3BuyBnbRef", JsVal::Number(2.0)),
                ("recentWindowSec", JsVal::Number(30.0)),
                ("minTickBnb", JsVal::Number(0.001)),
                ("lines", lines.clone()),
                ("walletHistory", wh.clone()),
            ]);
            let out = JsVal::object_pairs([
                ("TPA_CONVICTION_VERSION", JsVal::str(TPA_CONVICTION_VERSION)),
                ("TPA_CONVICTION_MODEL", JsVal::str(TPA_CONVICTION_MODEL)),
                ("DEFAULT_CONVICTION_LINES", lines),
                ("DEFAULT_CONVICTION_CONFIG", cfg),
                ("DEFAULT_WALLET_HISTORY_CONFIG", wh),
            ]);
            Ok(jval(&out))
        }
        "conviction.resolveConfig" => {
            let cfg = prop_or(&i, "cfg", JsVal::Undefined);
            let c = resolve_conviction_config(&cfg).map_err(OpErr::Error)?;
            Ok(conviction_config_json(&c))
        }
        "conviction.compute" => {
            compute_conviction(&i).map_err(OpErr::Error)
        }
        "conviction.walletHistory" => run_conviction_wallet_history(&i),
        "conviction.aggregateHistory" => {
            let items = prop_or(&i, "items", JsVal::Undefined);
            Ok(aggregate_wallet_history_quality(&items))
        }
        "conviction.gate" => {
            let conviction = prop_or(&i, "conviction", JsVal::Undefined);
            let lines = prop_or(&i, "lines", JsVal::Undefined);
            evaluate_conviction_gate(&conviction, &lines).map_err(OpErr::Error)
        }

        // ── tpaGate pure ──
        "tpaGate.constants" => Ok(jobj(vec![
            ("DEFAULT_LINES", jval(&default_lines_jsval())),
            ("DEFAULT_CONFIG", jval(&default_config_jsval())),
            ("TPA_CONVICTION_MODEL", Value::String(TPA_CONVICTION_MODEL.to_string())),
        ])),
        "tpaGate.resolveLines" => {
            let cfg = prop_or(&i, "cfg", JsVal::Undefined);
            let l = resolve_tpa_lines(&cfg).map_err(OpErr::Error)?;
            Ok(jobj(vec![
                ("scoreThr", jnum(l.score_thr)),
                ("ratioThr", jnum(l.ratio_thr)),
            ]))
        }
        "tpaGate.evaluate" => {
            let inp = prop_or(&i, "input", JsVal::Undefined);
            if inp.is_nullish() {
                return Err(OpErr::TypeError(format!(
                    "Cannot read properties of {} (reading 'lines')",
                    str_of(&inp)
                )));
            }
            evaluate_tpa_gate(&inp).map_err(OpErr::Error)
        }
        "tpaGate.buildRow" => {
            let activation = prop_or(&i, "activation", JsVal::Undefined);
            let tpa = prop_or(&i, "tpa", JsVal::Undefined);
            build_tpa_gate_row(&activation, &tpa).map_err(err_from_string)
        }
        "tpaGate.factorsSnapshot" => {
            let tpa = prop_or(&i, "tpa", JsVal::Undefined);
            Ok(build_tpa_factors_snapshot(&tpa))
        }
        "tpaGate.mergeConfig" => {
            let exp = prop_or(&i, "exp", JsVal::Undefined);
            Ok(merge_config(&exp))
        }
        "tpaGate.service" => run_tpa_service_op(&i),
        "tpaGate.alignStub" => run_align_stub(&i),
        "tpaGate.cacheEviction" => run_cache_eviction(&i),
        "tpaGate.engineInit" => run_engine_init(&i),
        "tpaGate.engineEvaluateScript" => run_engine_evaluate_script(&i),
        "tpaGate.persistSignal" => run_persist_signal(&i),
        "tpaGate.gateActivation" => {
            let policy = prop_or(&i, "policy", JsVal::Null);
            Ok(tpa_gate_activation_value(&policy))
        }
        "tpaGate.decideGateLayerTpa" => Ok(tpa_decide_gate_layer_projection(&i)),
        "tpaGate.gateLayerRows" => Ok(tpa_gate_layer_rows_value(&i)),

        // ── factor-sell-filter ──
        "fsf.constants" => Ok(jobj(vec![
            (
                "FACTOR_SELL_FILTER_DEFAULTS",
                jobj(vec![
                    ("minProfitPct", jnum(50.0)),
                    ("almostLaunchPct", jnum(10.0)),
                    ("cheapExitBuyBnb", jnum(0.2)),
                    ("maxSinceBuySec", jnum(180.0)),
                    ("sellReleaseBnb", jnum(0.4)),
                    ("releaseNoBuySec", jnum(180.0)),
                ]),
            ),
            (
                "SMART_HOLD_DEFAULTS",
                jobj(vec![
                    ("maxSinceBuySec", jnum(180.0)),
                    ("sellReleaseBnb", jnum(0.4)),
                    ("releaseNoBuySec", jnum(180.0)),
                    ("unwoundReleasePct", jnum(20.0)),
                ]),
            ),
            (
                "MACHINE_HOLD_DEFAULTS",
                jobj(vec![
                    ("minNetBuyBnb", jnum(0.2)),
                    ("maxChg30Pct", jnum(0.0)),
                ]),
            ),
            (
                "RECOVERY_HOLD_DEFAULTS",
                jobj(vec![
                    ("minPeakProfitPct", jnum(80.0)),
                    ("maxLaunchPct", jnum(40.0)),
                    ("minChg5Pct", jnum(0.0)),
                ]),
            ),
            ("DOWNTREND_CONFIRM_SEC", jnum(15.0)),
            ("DOWNTREND_CONFIRM_DEPTH_PCT", jnum(15.0)),
        ])),
        "fsf.normalize" => {
            let raw = prop_or(&i, "raw", JsVal::Undefined);
            Ok(normalize_factor_sell_filter_config_value(&raw))
        }
        "fsf.judge" => {
            let cfg = prop_or(&i, "config", JsVal::Undefined);
            let factors = prop_or(&i, "factors", JsVal::Undefined);
            let leg = prop_or(&i, "leg", JsVal::Undefined);
            let r = judge_factor_sell_filter(&cfg, &factors, Some(&leg));
            Ok(r.to_value())
        }
        "fsf.judgeCompact" => {
            let cfg = prop_or(&i, "config", JsVal::Undefined);
            let factors = prop_or(&i, "factors", JsVal::Undefined);
            let leg = prop_or(&i, "leg", JsVal::Undefined);
            let r = judge_factor_sell_filter(&cfg, &factors, Some(&leg));
            let info_is_null = r.info.is_nullish()
                || matches!(&r.info, JsVal::Null);
            let (cnt, keys) = if info_is_null {
                (Value::Null, Value::Null)
            } else {
                let ks: Vec<Value> = match &r.info {
                    JsVal::Object(entries) => entries
                        .iter()
                        .map(|(k, _)| Value::String(k.clone()))
                        .collect(),
                    _ => Vec::new(),
                };
                (jnum(ks.len() as f64), Value::Array(ks))
            };
            Ok(jobj(vec![
                ("blocked", Value::Bool(r.blocked)),
                (
                    "rule",
                    match r.rule {
                        Some(x) => Value::String(x.to_string()),
                        None => Value::Null,
                    },
                ),
                ("infoIsNull", Value::Bool(info_is_null)),
                ("infoKeyCount", cnt),
                ("infoKeys", keys),
            ]))
        }

        // ── sell-gate-layer ──
        "sgl.constants" => Ok(sgl_constants_json()),
        "sgl.activation" => {
            let policy = prop_or(&i, "policy", JsVal::Null);
            let act = resolve_sell_gate_activation(Some(&policy));
            let keys = vec![
                "famousHold",
                "smartHold",
                "machineHold",
                "recoveryHold",
                "stallQuietHold",
                "activityHold",
            ];
            Ok(jobj(vec![
                ("value", jval(&act.to_jsval())),
                (
                    "keys",
                    Value::Array(keys.into_iter().map(|s| Value::String(s.to_string())).collect()),
                ),
            ]))
        }
        "sgl.arms" => {
            let cfg = prop_or(&i, "cfg", JsVal::Undefined);
            let factors = prop_or(&i, "factors", JsVal::Undefined);
            let leg = prop_or(&i, "leg", JsVal::Undefined);
            let policy = prop_or(&i, "policy", JsVal::Undefined);
            let arms =
                evaluate_sell_gate_arms(Some(&cfg), Some(&factors), Some(&leg), Some(&policy));
            Ok(jval(&arms.to_jsval()))
        }
        "sgl.decide" => {
            let cfg = prop_or(&i, "cfg", JsVal::Undefined);
            let factors = prop_or(&i, "factors", JsVal::Undefined);
            let leg = prop_or(&i, "leg", JsVal::Undefined);
            let policy = prop_or(&i, "policy", JsVal::Undefined);
            let dec = decide_sell_gate_layer(
                Some(&cfg),
                Some(&factors),
                Some(&leg),
                Some(&policy),
            );
            Ok(jval(&dec.to_jsval()))
        }
        "sgl.summarize" => {
            let rows = prop_or(&i, "rows", JsVal::Undefined);
            Ok(jval(&summarize_sell_gate_layer_value(&rows)))
        }
        "sgl.buildSection" => {
            let dec = prop_or(&i, "dec", JsVal::Undefined);
            let pt = prop_or(&i, "pointType", JsVal::Undefined);
            Ok(jval(&build_sell_gate_layer_section_from_jsval(&dec, &pt)))
        }
        "sgl.judge" => {
            let r = run_judge_from_input(&i);
            Ok(r.to_value())
        }
        "sgl.judgeSummary" => {
            let r = run_judge_from_input(&i);
            Ok(judge_summary_json(&r))
        }
        "sgl.classify" => {
            let factors = prop_or(&i, "factors", JsVal::object());
            let opts = prop_or(&i, "opts", JsVal::object());
            let eff_opts = if opts.js_truthy() {
                opts
            } else {
                JsVal::object()
            };
            classify_sell_point_type(&factors, &eff_opts).map_err(OpErr::Error)
        }
        "sgl.spikeRegex" => {
            let strings = prop_or(&i, "strings", JsVal::array(vec![]));
            let results: Vec<Value> = match &strings {
                JsVal::Array(a) => a
                    .iter()
                    .map(|s| Value::Bool(spike_leg_signature(&str_of(s))))
                    .collect(),
                _ => Vec::new(),
            };
            Ok(jobj(vec![
                ("source", Value::String("\\bchg5Pct\\s*>=".into())),
                ("flags", Value::String("".into())),
                ("results", Value::Array(results)),
            ]))
        }
        "sgl.typeMatrix" => run_type_matrix(&i),
        "sgl.legacyParity" => run_legacy_parity(&i, input_raw),
        "sgl.decideInvariants" => run_decide_invariants(&i, input_raw),

        // ── sell side ──
        "profitLock.constants" => Ok(profit_lock_constants_json()),
        "profitLock.buildCondition" => {
            let has = i.has_own("tiers");
            let tiers = prop_or(&i, "tiers", JsVal::Undefined);
            let s = if has {
                build_profit_lock_condition_value(Some(&tiers)).map_err(|e| {
                    if e.starts_with("Cannot read") {
                        OpErr::TypeError(e)
                    } else {
                        OpErr::Error(e)
                    }
                })?
            } else {
                build_profit_lock_condition_value(None).map_err(OpErr::Error)?
            };
            Ok(Value::String(s))
        }
        "profitLock.signature" => {
            let texts = prop_or(&i, "condTexts", JsVal::array(vec![]));
            let mut out = Vec::new();
            if let JsVal::Array(arr) = &texts {
                for t in arr.iter() {
                    let is_pl = is_profit_lock_exit_condition_value(t).map_err(err_from_string)?;
                    let basis = profit_lock_tier_basis_value(t).map_err(err_from_string)?;
                    out.push(jobj(vec![
                        ("text", jval(t)),
                        ("isProfitLockExitCondition", Value::Bool(is_pl)),
                        ("profitLockTierBasis", jval(&basis)),
                    ]));
                }
            }
            Ok(Value::Array(out))
        }
        "profitLock.evalFrames" => run_profit_lock_eval_frames(&i, input_raw),
        "sellSide.constants" => Ok(sell_side_constants_json()),
        "sellSide.signature" => run_sell_side_signature(&i),
        "sellSide.evalFrames" => run_sell_side_eval_frames(input_raw),
        "stallRestart.constants" => Ok(jobj(vec![
            ("SR_STALL_MIN_SEC", jnum(SR_STALL_MIN_SEC)),
            ("SR_EXIT_MIN_BNB", jnum(SR_EXIT_MIN_BNB)),
            ("SR_EXIT_MAX_SEC", jnum(SR_EXIT_MAX_SEC)),
            ("SR_EARLY_WALLETS_MIN", jnum(SR_EARLY_WALLETS_MIN)),
            ("SR_HOLDER_DUST_BNB", jnum(SR_HOLDER_DUST_BNB)),
            ("SR_HOLDERS_MIN", jnum(SR_HOLDERS_MIN)),
            ("SR_RETENTION_MIN", jnum(SR_RETENTION_MIN)),
            ("SR_ATH_MAX_PCT", jnum(SR_ATH_MAX_PCT)),
            ("SR_VOL_MAX_BNB", jnum(SR_VOL_MAX_BNB)),
            ("ACT_STAGE_HOT_MIN_ATH_VS_PCT", jnum(ACT_STAGE_HOT_MIN_ATH_VS_PCT)),
        ])),
        "stallRestart.evaluate" => {
            let d = prop_or(&i, "d", JsVal::Undefined);
            let (hit, legs, fail) = evaluate_stall_restart_val(&d);
            let leg_keys: Vec<Value> = legs
                .iter()
                .map(|(k, _)| Value::String(k.clone()))
                .collect();
            let legs_obj = jval(&JsVal::object_from(legs));
            Ok(jobj(vec![
                ("hit", Value::Bool(hit)),
                ("legs", legs_obj),
                ("legKeys", Value::Array(leg_keys)),
                (
                    "fail",
                    Value::Array(fail.into_iter().map(Value::String).collect()),
                ),
            ]))
        }
        "pp.constants" => Ok(jobj(vec![
            ("PARTICIPANT_PROFILE_VERSION", Value::String("PP1".into())),
            (
                "BOT_TAGS",
                Value::Array(
                    ["gmgn", "gmgn_go", "arbitrager"]
                        .iter()
                        .map(|s| Value::String((*s).into()))
                        .collect(),
                ),
            ),
            (
                "DEFAULTS",
                jobj(vec![("topN", jnum(10.0)), ("minBuyBnb", jnum(0.01))]),
            ),
            ("SMALL_LOSER_MIN_USD", jnum(-2000.0)),
            ("YOUNG_MAX_AGE_DAYS", jnum(30.0)),
        ])),
        "pp.selectTopBuyers" => {
            let rows = prop_or(&i, "rows", JsVal::Undefined);
            let opts = prop_or(&i, "opts", JsVal::Undefined);
            let top = select_top_buyers(&rows, &opts).map_err(err_from_string)?;
            Ok(Value::Array(
                top.into_iter()
                    .map(|(w, bnb)| {
                        jobj(vec![
                            ("wallet", Value::String(w)),
                            ("bnb", jnum(bnb)),
                        ])
                    })
                    .collect(),
            ))
        }
        "pp.aggregate" => {
            let top = prop_or(&i, "topBuyers", JsVal::Undefined);
            let profiles = prop_or(&i, "profiles", JsVal::Undefined);
            let opts = prop_or(&i, "opts", JsVal::Undefined);
            aggregate_participant_profile(&top, &profiles, &opts).map_err(err_from_string)
        }
        other => Err(OpErr::Error(format!("harness: 未知 op \"{}\"", other))),
    }
}

fn conviction_config_json(c: &ConvictionConfig) -> Value {
    jobj(vec![
        ("enabled", Value::Bool(c.enabled)),
        ("zhuangTopN", jnum(c.zhuang_top_n)),
        ("bigSharePct", jnum(c.big_share_pct)),
        ("retailCountRef", jnum(c.retail_count_ref)),
        ("top3BuyBnbRef", jnum(c.top3_buy_bnb_ref)),
        ("recentWindowSec", jnum(c.recent_window_sec)),
        ("minTickBnb", jnum(c.min_tick_bnb)),
        (
            "lines",
            jobj(vec![
                ("zhuangStrengthThr", jnum(c.lines.zhuang_strength_thr)),
                ("retailWillingnessThr", jnum(c.lines.retail_willingness_thr)),
                ("convictionThr", jnum(c.lines.conviction_thr)),
                ("zhuangDumpLine", jnum(c.lines.zhuang_dump_line)),
            ]),
        ),
        (
            "walletHistory",
            jobj(vec![
                ("enabled", Value::Bool(c.wallet_history.enabled)),
                (
                    "excludeCategories",
                    Value::Array(
                        c.wallet_history
                            .exclude_categories
                            .iter()
                            .cloned()
                            .map(Value::String)
                            .collect(),
                    ),
                ),
            ]),
        ),
    ])
}

fn run_conviction_wallet_history(i: &JsVal) -> Result<Value, OpErr> {
    let wallet_ticks = prop_or(i, "walletTicks", JsVal::Undefined);
    let tokens = prop_or(i, "tokens", JsVal::object());
    let cats = prop_or(i, "categories", JsVal::object());
    let throw_tokens: Vec<String> = match prop_or(i, "throwTokens", JsVal::array(vec![])) {
        JsVal::Array(a) => a.iter().map(|x| x.js_to_string()).collect(),
        _ => Vec::new(),
    };
    let throw_cats: Vec<String> = match prop_or(i, "throwCategories", JsVal::array(vec![])) {
        JsVal::Array(a) => a.iter().map(|x| x.js_to_string()).collect(),
        _ => Vec::new(),
    };
    let tt_mode = prop_or(i, "getTokenTicksMode", JsVal::Undefined);
    let cat_mode = prop_or(i, "getTokenCategoryMode", JsVal::Undefined);
    let as_of = prop_or(i, "asOfMs", JsVal::Undefined);
    let current = prop_or(i, "currentTokenAddress", JsVal::Undefined);
    let config = prop_or(i, "config", JsVal::Undefined);

    let no_tt_accessor = matches!(&tt_mode, JsVal::String(s) if s == "missing" || s == "nonfunction");
    let no_cat_accessor = matches!(&cat_mode, JsVal::String(s) if s == "missing" || s == "nonfunction");
    let get_ticks = move |tok: &str| -> Result<Option<Vec<JsVal>>, String> {
        if throw_tokens.iter().any(|x| x == tok) {
            return Err(format!("tokenTicks boom {}", tok));
        }
        if !tokens.has_own(tok) {
            return Ok(None);
        }
        match prop(&tokens, tok) {
            JsVal::Array(a) => Ok(Some(a.to_vec())),
            _ => Ok(None),
        }
    };
    let get_cat = move |tok: &str| -> Result<Option<String>, String> {
        if throw_cats.iter().any(|x| x == tok) {
            return Err(format!("category boom {}", tok));
        }
        if !cats.has_own(tok) {
            return Ok(None);
        }
        match prop(&cats, tok) {
            JsVal::String(s) => Ok(Some(s)),
            _ => Ok(None),
        }
    };
    let tt_fn: Option<&dyn Fn(&str) -> Result<Option<Vec<JsVal>>, String>> =
        if no_tt_accessor { None } else { Some(&get_ticks) };
    let cat_fn: Option<&dyn Fn(&str) -> Result<Option<String>, String>> =
        if no_cat_accessor { None } else { Some(&get_cat) };
    compute_wallet_history_quality_with(
        &wallet_ticks,
        tt_fn,
        cat_fn,
        &as_of,
        Some(&current),
        &config,
    )
    .map_err(OpErr::Error)
}

fn run_judge_from_input(i: &JsVal) -> richer_analysis::sell_gate_layer::JudgeSellGateLayerResult {
    let cfg = prop_or(i, "cfg", JsVal::Undefined);
    let factors = prop_or(i, "factors", JsVal::Undefined);
    let leg = prop_or(i, "leg", JsVal::Undefined);
    let has_active = i.has_own("activeById");
    let has_policy = i.has_own("policyById");
    // Mirror JS harness positional push: policyById always binds to the 5th
    // parameter; when activeById is absent we pass explicit null for the 4th arg
    // so policyById is never mis-bound to activeById (QA B3).
    let mut active = JsVal::Null;
    let mut policy = JsVal::Null;
    if has_policy {
        if has_active {
            active = prop(i, "activeById");
        }
        policy = prop(i, "policyById");
    } else if has_active {
        active = prop(i, "activeById");
    }
    judge_sell_gate_layer(
        Some(&cfg),
        Some(&factors),
        Some(&leg),
        Some(&active),
        Some(&policy),
    )
}

fn judge_summary_json(r: &richer_analysis::sell_gate_layer::JudgeSellGateLayerResult) -> Value {
    let info_is_null = r.info.is_nullish();
    let info_key_count = if info_is_null {
        Value::Null
    } else {
        match &r.info {
            JsVal::Object(entries) => jnum(entries.len() as f64),
            JsVal::Array(a) => jnum(a.len() as f64),
            _ => jnum(0.0),
        }
    };
    let pt = if r.point_type.js_truthy() {
        let p = &r.point_type;
        jval(&JsVal::object_pairs([
            ("type", prop(p, "type")),
            ("label", prop(p, "label")),
            ("version", prop(p, "version")),
            ("snapshot", prop(p, "snapshot")),
            ("policy", prop(p, "policy")),
            ("note", prop(p, "note")),
        ]))
    } else {
        jval(&r.point_type)
    };
    let gl = if r.gate_layer.js_truthy() {
        let g = &r.gate_layer;
        let rows_proj = match prop(g, "rows") {
            JsVal::Array(rows) => JsVal::array(
                rows.iter()
                    .map(|row| {
                        JsVal::object_pairs([
                            ("id", prop(row, "id")),
                            ("label", prop(row, "label")),
                            ("group", prop(row, "group")),
                            ("source", prop(row, "source")),
                            ("kind", prop(row, "kind")),
                            ("hit", prop(row, "hit")),
                            ("activated", prop(row, "activated")),
                            ("blocked", prop(row, "blocked")),
                            ("offBy", prop(row, "offBy")),
                            ("exempt", prop(row, "exempt")),
                            ("triggerRule", prop(row, "triggerRule")),
                            ("code", prop(row, "code")),
                        ])
                    })
                    .collect(),
            ),
            other => other,
        };
        jval(&JsVal::object_pairs([
            ("v", prop(g, "v")),
            ("pass", prop(g, "pass")),
            ("sellPointType", prop(g, "sellPointType")),
            ("activation", prop(g, "activation")),
            ("summary", prop(g, "summary")),
            ("primary", prop(g, "primary")),
            ("rows", rows_proj),
        ]))
    } else {
        jval(&JsVal::Null)
    };
    jobj(vec![
        (
            "topKeys",
            Value::Array(
                ["blocked", "rule", "info", "pointType", "gateLayer"]
                    .iter()
                    .map(|s| Value::String((*s).to_string()))
                    .collect(),
            ),
        ),
        ("blocked", Value::Bool(r.blocked)),
        (
            "rule",
            match r.rule {
                Some(x) => Value::String(x.to_string()),
                None => Value::Null,
            },
        ),
        ("infoIsNull", Value::Bool(info_is_null)),
        ("infoKeyCount", info_key_count),
        ("pointType", pt),
        ("gateLayer", gl),
    ])
}

fn sgl_constants_json() -> Value {
    let mut gates = Vec::new();
    for id in SELL_GATE_CHAIN.iter() {
        let def = sell_gate_def(id).expect("known sell gate");
        let mut entries = vec![("label", Value::String(def.label.into()))];
        entries.push((
            "policyKey",
            match def.policy_key {
                Some(k) => Value::String(k.into()),
                None => Value::Null,
            },
        ));
        if id == &"weak_zhuang" {
            entries.push(("kind", Value::String(def.kind.into())));
        }
        gates.push(((*id).to_string(), jobj(entries)));
    }
    let exempt_v = Value::Object(
        SELL_GATE_EXEMPT_LABELS
            .iter()
            .map(|(k, v)| ((*k).to_string(), Value::String((*v).into())))
            .collect(),
    );
    let offby_v = Value::Object(
        SELL_GATE_OFFBY_LABELS
            .iter()
            .map(|(k, v)| ((*k).to_string(), Value::String((*v).into())))
            .collect(),
    );
    jobj(vec![
        ("SELL_GATE_LAYER_VERSION", Value::String(SELL_GATE_LAYER_VERSION.into())),
        (
            "SELL_GATE_CHAIN",
            Value::Array(
                SELL_GATE_CHAIN
                    .iter()
                    .map(|s| Value::String((*s).into()))
                    .collect(),
            ),
        ),
        ("SELL_GATES", Value::Object(gates.into_iter().collect())),
        ("SELL_GATE_EXEMPT_LABELS", exempt_v),
        ("SELL_GATE_OFFBY_LABELS", offby_v),
        (
            "SELL_PASS_GATE_IDS",
            Value::Array(
                SELL_PASS_GATE_IDS
                    .iter()
                    .map(|s| Value::String((*s).into()))
                    .collect(),
            ),
        ),
        (
            "DOWNTREND_LEG_SIGNATURE_FACTOR",
            Value::String(DOWNTREND_LEG_SIGNATURE_FACTOR.into()),
        ),
        (
            "PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES",
            Value::Array(
                PROFIT_LOCK_FAMOUS_SMART_ENFORCED_BUY_TYPES
                    .iter()
                    .map(|s| Value::String((*s).into()))
                    .collect(),
            ),
        ),
        ("WEAK_ZHUANG_HEAT_MIN_ACT30_BNB", jnum(WEAK_ZHUANG_HEAT_MIN_ACT30_BNB)),
        (
            "SPIKE_LEG_SIGNATURE_RE",
            jobj(vec![
                ("source", Value::String("\\bchg5Pct\\s*>=".into())),
                ("flags", Value::String("".into())),
            ]),
        ),
        (
            "STALL_QUIET_HOLD_DEFAULTS",
            jobj(vec![
                (
                    "lowActBnb30s",
                    jnum(richer_core::fa_shared_constants::STALL_QUIET_HOLD_DEFAULTS.low_act_bnb30s),
                ),
                (
                    "maxDrawdownPct",
                    jnum(richer_core::fa_shared_constants::STALL_QUIET_HOLD_DEFAULTS.max_drawdown_pct),
                ),
                (
                    "mode",
                    Value::String(
                        richer_core::fa_shared_constants::STALL_QUIET_HOLD_DEFAULTS
                            .mode
                            .into(),
                    ),
                ),
                (
                    "extendIdleSec",
                    jnum(richer_core::fa_shared_constants::STALL_QUIET_HOLD_DEFAULTS.extend_idle_sec),
                ),
            ]),
        ),
        (
            "ACTIVITY_HOLD_DEFAULTS",
            jobj(vec![
                (
                    "minActBnb30s",
                    jnum(richer_core::fa_shared_constants::ACTIVITY_HOLD_DEFAULTS.min_act_bnb30s),
                ),
                (
                    "maxLossPct",
                    jnum(richer_core::fa_shared_constants::ACTIVITY_HOLD_DEFAULTS.max_loss_pct),
                ),
            ]),
        ),
        ("MM_LOSS_BROKEN_GAP64_PCT", jnum(MM_LOSS_BROKEN_GAP64_PCT)),
        ("MM_LOSS_BROKEN_IDLE_SEC", jnum(MM_LOSS_BROKEN_IDLE_SEC)),
    ])
}

fn run_type_matrix(i: &JsVal) -> Result<Value, OpErr> {
    let cfg = prop_or(i, "cfg", JsVal::Undefined);
    let cases = prop_or(i, "cases", JsVal::array(vec![]));
    let mut results = Vec::new();
    if let JsVal::Array(arr) = &cases {
        for c in arr.iter() {
            let factors = prop_or(c, "factors", JsVal::Undefined);
            let leg_raw = prop_or(c, "leg", JsVal::Undefined);
            let leg = if leg_raw.is_nullish() {
                JsVal::Null
            } else {
                leg_raw
            };
            let active_raw = prop(c, "activeById");
            let policy_raw = prop(c, "policyById");
            let has_a = c.has_own("activeById") && !matches!(active_raw, JsVal::Undefined);
            let has_p = c.has_own("policyById") && !matches!(policy_raw, JsVal::Undefined);
            // JS 5-param positional binding: activeById is always the 4th arg,
            // policyById always the 5th (explicit null when absent).
            let mut active = JsVal::Null;
            let mut policy = JsVal::Null;
            if has_a {
                active = active_raw;
            }
            if has_p {
                policy = policy_raw;
            }
            let r = judge_sell_gate_layer(
                Some(&cfg),
                Some(&factors),
                Some(&leg),
                Some(&active),
                Some(&policy),
            );
            let pt_type = if r.point_type.js_truthy() {
                jval(&prop(&r.point_type, "type"))
            } else {
                Value::Null
            };
            let info_key_count = if r.info.is_nullish() {
                Value::Null
            } else {
                match &r.info {
                    JsVal::Object(entries) => jnum(entries.len() as f64),
                    _ => jnum(0.0),
                }
            };
            let gl = &r.gate_layer;
            let has_gl = gl.js_truthy();
            let summary = if has_gl {
                jval(&prop(gl, "summary"))
            } else {
                Value::Null
            };
            let rows = if has_gl {
                match prop(gl, "rows") {
                    JsVal::Array(rows) => Value::Array(
                        rows.iter()
                            .map(|row| {
                                jobj(vec![
                                    ("id", jval(&prop(row, "id"))),
                                    ("kind", jval(&prop(row, "kind"))),
                                    ("hit", jval(&prop(row, "hit"))),
                                    ("activated", jval(&prop(row, "activated"))),
                                    ("blocked", jval(&prop(row, "blocked"))),
                                    ("offBy", jval(&prop(row, "offBy"))),
                                    ("exempt", jval(&prop(row, "exempt"))),
                                    ("triggerRule", jval(&prop(row, "triggerRule"))),
                                    ("code", jval(&prop(row, "code"))),
                                ])
                            })
                            .collect(),
                    ),
                    _ => Value::Null,
                }
            } else {
                Value::Null
            };
            results.push(jobj(vec![
                ("pointType", pt_type),
                ("blocked", Value::Bool(r.blocked)),
                (
                    "rule",
                    match r.rule {
                        Some(x) => Value::String(x.to_string()),
                        None => Value::Null,
                    },
                ),
                ("infoKeyCount", info_key_count),
                ("summary", summary),
                ("rows", rows),
            ]));
        }
    }
    Ok(Value::Array(results))
}

// ───────────────────────── TpaGateService script ─────────────────────────

fn mk_fa_state_from_step(step: &JsVal) -> FaStateView {
    let mut fa = vec![];
    if step.has_own("_walletNetTokens") {
        fa.push(("_walletNetTokens".to_string(), prop(step, "_walletNetTokens")));
    } else if step.has_own("walletNetTokens") {
        let v = prop(step, "walletNetTokens");
        let mapped = if v.is_nullish() {
            v
        } else {
            // new Map(array) or Map marker: leave as-is (FaStateView handles array/marker)
            v
        };
        fa.push(("_walletNetTokens".to_string(), mapped));
    }
    if step.has_own("_walletRoutedBuyBnb") {
        fa.push(("_walletRoutedBuyBnb".to_string(), prop(step, "_walletRoutedBuyBnb")));
    } else if step.has_own("walletRoutedBuyBnb") {
        fa.push(("_walletRoutedBuyBnb".to_string(), prop(step, "walletRoutedBuyBnb")));
    }
    for k in [
        "creatorAddress",
        "totalSupply",
        "totalBuyTokens",
        "totalSellTokens",
    ] {
        if step.has_own(k) {
            fa.push((k.to_string(), prop(step, k)));
        }
    }
    let fv = JsVal::object_from(fa);
    FaStateView::from_jsval(&fv)
}

fn map_to_fixture(m: &indexmap::IndexMap<String, Vec<JsVal>>) -> Value {
    let entries: Vec<(String, Value)> = m
        .iter()
        .map(|(k, v)| {
            (
                k.clone(),
                Value::Array(v.iter().map(|t| jval(t)).collect()),
            )
        })
        .collect();
    super::encode_map(entries)
}

fn state_of_key(svc: &TpaGateService, key: &str) -> Value {
    match key {
        "_walletTicksPreloaded" => match &svc.wallet_ticks_preloaded {
            Some(m) => map_to_fixture(m),
            None => Value::Null,
        },
        "_tokenTicksPreloaded" => match &svc.token_ticks_preloaded {
            Some(m) => map_to_fixture(m),
            None => Value::Null,
        },
        "_liveTicksBufferStartMs" => match svc.live_ticks_buffer_start_ms {
            Some(v) => jnum(v),
            None => Value::Null,
        },
        "_liveTicksTrimmedRows" => jnum(svc.live_ticks_trimmed_rows),
        "_fetchTicksPreBufferN" => jnum(svc.fetch_ticks_pre_buffer_n),
        "_tokenProfileCache" => {
            let entries: Vec<(String, Value)> = svc
                .token_profile_cache
                .iter()
                .map(|(k, v)| (k.clone(), jval(v)))
                .collect();
            super::encode_map(entries)
        }
        "_walletProfileCache" => {
            let entries: Vec<(String, Value)> = svc
                .wallet_profile_cache
                .iter()
                .map(|(k, (ts, p))| {
                    (
                        k.clone(),
                        jobj(vec![
                            ("ts", jnum(*ts)),
                            ("profile", jval(p)),
                        ]),
                    )
                })
                .collect();
            super::encode_map(entries)
        }
        _ => Value::Null,
    }
}

fn map_arr_summary(m: &Option<indexmap::IndexMap<String, Vec<JsVal>>>) -> Value {
    match m {
        None => Value::Null,
        Some(map) => {
            let mut entries: Vec<(String, Value)> = map
                .iter()
                .map(|(k, arr)| {
                    let n = arr.len();
                    let first = arr.first();
                    let last = arr.last();
                    let first_id = match first {
                        Some(t) if t.js_truthy() => {
                            let id = prop(t, "id");
                            if matches!(id, JsVal::Undefined) { Value::Null } else { jval(&id) }
                        }
                        _ => Value::Null,
                    };
                    let last_id = match last {
                        Some(t) if t.js_truthy() => {
                            let id = prop(t, "id");
                            if matches!(id, JsVal::Undefined) { Value::Null } else { jval(&id) }
                        }
                        _ => Value::Null,
                    };
                    let first_time = match first {
                        Some(t) if t.js_truthy() => {
                            let bt = prop(t, "block_time");
                            if matches!(bt, JsVal::Undefined) { Value::Null } else { jval(&bt) }
                        }
                        _ => Value::Null,
                    };
                    let last_time = match last {
                        Some(t) if t.js_truthy() => {
                            let bt = prop(t, "block_time");
                            if matches!(bt, JsVal::Undefined) { Value::Null } else { jval(&bt) }
                        }
                        _ => Value::Null,
                    };
                    (
                        k.clone(),
                        jobj(vec![
                            ("key", Value::String(k.clone())),
                            ("n", jnum(n as f64)),
                            ("firstId", first_id),
                            ("lastId", last_id),
                            ("firstTime", first_time),
                            ("lastTime", last_time),
                        ]),
                    )
                })
                .collect();
            entries.sort_by(|a, b| a.0.cmp(&b.0));
            jobj(vec![
                ("size", jnum(map.len() as f64)),
                (
                    "entries",
                    Value::Array(entries.into_iter().map(|(_, v)| v).collect()),
                ),
            ])
        }
    }
}

fn state_summary(svc: &TpaGateService) -> Value {
    let tok_keys_sorted: Vec<String> = {
        let mut k: Vec<String> = svc.token_profile_cache.keys().cloned().collect();
        k.sort();
        k
    };
    let tok_null_count = tok_keys_sorted
        .iter()
        .filter(|k| matches!(svc.token_profile_cache.get(k.as_str()), Some(JsVal::Null)))
        .count();
    let mut tok_cats: Vec<(String, f64)> = Vec::new();
    for k in &tok_keys_sorted {
        let v = svc.token_profile_cache.get(k.as_str()).cloned().unwrap_or(JsVal::Undefined);
        let c = if v.js_truthy() {
            let cat = prop(&v, "category");
            if cat.is_nullish() { "__null__".to_string() } else { str_of(&cat) }
        } else {
            "__null__".to_string()
        };
        if let Some(p) = tok_cats.iter_mut().find(|(kk, _)| *kk == c) {
            p.1 += 1.0;
        } else {
            tok_cats.push((c, 1.0));
        }
    }
    let tok_keys_out: Vec<Value> = if tok_keys_sorted.len() <= 300 {
        tok_keys_sorted.iter().cloned().map(Value::String).collect()
    } else {
        let mut v: Vec<String> = tok_keys_sorted.iter().take(5).cloned().collect();
        v.push("...".to_string());
        v.extend(tok_keys_sorted.iter().rev().take(5).rev().cloned());
        v.into_iter().map(Value::String).collect()
    };
    let w_keys_sorted: Vec<String> = {
        let mut k: Vec<String> = svc.wallet_profile_cache.keys().cloned().collect();
        k.sort();
        k
    };
    let w_keys_out: Vec<Value> = if w_keys_sorted.len() <= 20 {
        w_keys_sorted.iter().cloned().map(Value::String).collect()
    } else {
        let mut v: Vec<String> = w_keys_sorted.iter().take(5).cloned().collect();
        v.push("...".to_string());
        v.extend(w_keys_sorted.iter().rev().take(5).rev().cloned());
        v.into_iter().map(Value::String).collect()
    };
    jobj(vec![
        (
            "liveTicksBufferStartMs",
            match svc.live_ticks_buffer_start_ms {
                Some(v) => jnum(v),
                None => Value::Null,
            },
        ),
        ("fetchTicksPreBufferN", jnum(svc.fetch_ticks_pre_buffer_n)),
        ("liveTicksTrimmedRows", jnum(svc.live_ticks_trimmed_rows)),
        ("walletTicks", map_arr_summary(&svc.wallet_ticks_preloaded)),
        ("tokenTicks", map_arr_summary(&svc.token_ticks_preloaded)),
        (
            "walletProfileCache",
            jobj(vec![
                ("size", jnum(w_keys_sorted.len() as f64)),
                ("keys", Value::Array(w_keys_out)),
            ]),
        ),
        (
            "tokenProfileCache",
            jobj(vec![
                ("size", jnum(tok_keys_sorted.len() as f64)),
                ("keys", Value::Array(tok_keys_out)),
                ("nullCount", jnum(tok_null_count as f64)),
                (
                    "categories",
                    Value::Object(tok_cats.into_iter().map(|(k, v)| (k, jnum(v))).collect()),
                ),
            ]),
        ),
    ])
}

fn run_tpa_service_op(i: &JsVal) -> Result<Value, OpErr> {
    let clock_raw = prop(i, "clock");
    let clock = SharedClock::new(&if matches!(clock_raw, JsVal::Undefined) {
        json!({"mode":"fixed","value":1760000000000.0})
    } else {
        jval(&clock_raw)
    });
    let logger = SharedLogger::new();
    let deps = prop_or(i, "deps", JsVal::Undefined);
    let align = prop(&deps, "alignClassifiedAsOf").js_truthy();
    let config = prop_or(i, "config", JsVal::Undefined);
    let tpa_deps = richer_analysis::tpa_io::TpaDeps {
        clock: Box::new(clock.clone()),
        logger: Box::new(logger.clone()),
        profile_builder: Box::new(RealWalletProfileBuilder),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: align,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let mut svc = TpaGateService::new(&config, tpa_deps).map_err(OpErr::Error)?;
    let mut steps_out: Vec<Value> = Vec::new();
    let steps = prop_or(i, "steps", JsVal::array(vec![]));
    if let JsVal::Array(arr) = &steps {
        for step in arr.iter() {
            let op = str_of(&prop(step, "op"));
            let res: Value = match op.as_str() {
                "setNow" => {
                    let v = to_num(&prop(step, "value"));
                    clock.set_now(v);
                    jobj(vec![("now", jnum(clock.now()))])
                }
                "setWalletTicksIndex" => {
                    let ticks = prop_or(step, "ticks", JsVal::Undefined);
                    let n = svc.set_wallet_ticks_index(&ticks);
                    jnum(n as f64)
                }
                "initWalletTicksBuffer" => {
                    svc.init_wallet_ticks_buffer();
                    jundef()
                }
                "ingestWalletTick" => {
                    let tick = prop_or(step, "tick", JsVal::Undefined);
                    svc.ingest_wallet_tick(&tick);
                    jundef()
                }
                "trimWalletTicksBuffer" => {
                    let r = if step.has_own("nowMs") {
                        svc.trim_wallet_ticks_buffer(Some(to_num(&prop(step, "nowMs"))))
                    } else {
                        svc.trim_wallet_ticks_buffer(None)
                    };
                    match r {
                        Some(TrimResult { rows, wallets }) => jobj(vec![
                            ("rows", jnum(rows)),
                            ("wallets", jnum(wallets)),
                        ]),
                        None => Value::Null,
                    }
                }
                "evaluate" => {
                    let token = str_of(&prop(step, "tokenAddress"));
                    let fa = mk_fa_state_from_step(&prop(step, "faState"));
                    let as_of = match prop(step, "asOfMs") {
                        JsVal::Number(n) if n.is_finite() && n > 0.0 => Some(n),
                        _ => None,
                    };
                    svc.evaluate_memory(&token, &fa, as_of)
                }
                "destroy" => {
                    svc.destroy();
                    jundef()
                }
                "setLiveStart" => {
                    let ms = prop_or(step, "ms", JsVal::Null);
                    if ms.is_nullish() {
                        svc.live_ticks_buffer_start_ms = None;
                    } else {
                        svc.live_ticks_buffer_start_ms = Some(to_num(&ms));
                    }
                    jval(&ms)
                }
                "presetCache" => {
                    if let JsVal::Array(entries) = prop_or(step, "walletProfiles", JsVal::array(vec![])) {
                        for e in entries.iter() {
                            if let JsVal::Array(pair) = e {
                                if pair.len() >= 2 {
                                    let addr = str_of(&pair[0]);
                                    let entry = &pair[1];
                                    let ts = to_num(&prop(entry, "ts"));
                                    let profile = prop(entry, "profile");
                                    svc.wallet_profile_cache.insert(addr, (ts, profile));
                                }
                            }
                        }
                    }
                    if let JsVal::Array(entries) = prop_or(step, "tokenProfiles", JsVal::array(vec![])) {
                        for e in entries.iter() {
                            if let JsVal::Array(pair) = e {
                                if pair.len() >= 2 {
                                    let tok = str_of(&pair[0]);
                                    svc.token_profile_cache.insert(tok, pair[1].clone());
                                }
                            }
                        }
                    }
                    jobj(vec![
                        ("walletCache", jnum(svc.wallet_profile_cache.len() as f64)),
                        ("tokenCache", jnum(svc.token_profile_cache.len() as f64)),
                    ])
                }
                "fillWalletCache" => {
                    let n = to_num(&prop(step, "count")) as usize;
                    let profile_raw = prop_or(step, "profile", JsVal::Undefined);
                    let profile = if profile_raw.js_truthy() {
                        profile_raw
                    } else {
                        JsVal::object()
                    };
                    let ts = if step.has_own("ts") {
                        to_num(&prop(step, "ts"))
                    } else {
                        0.0
                    };
                    for k in 0..n {
                        svc.wallet_profile_cache
                            .insert(format!("0xfill{}", k), (ts, profile.clone()));
                    }
                    jobj(vec![(
                        "size",
                        jnum(svc.wallet_profile_cache.len() as f64),
                    )])
                }
                "call" => {
                    let method = str_of(&prop(step, "method"));
                    let args = match prop_or(step, "args", JsVal::array(vec![])) {
                        JsVal::Array(a) => a.to_vec(),
                        _ => Vec::new(),
                    };
                    let arg = |idx: usize| -> JsVal {
                        args.get(idx).cloned().unwrap_or(JsVal::Undefined)
                    };
                    match method.as_str() {
                        "_packProfile" => {
                            let built = arg(0);
                            let runtime = arg(1);
                            jval(&TpaGateService::pack_profile_with_runtime(&built, &runtime).map_err(OpErr::Error)?)
                        }
                        "_normalizeTokenProfile" => {
                            jval(&TpaGateService::normalize_token_profile(&arg(0)))
                        }
                        "_buildHoldingFactors" => {
                            let st = FaStateView::from_jsval(&arg(0));
                            jval(&TpaGateService::build_holding_factors(&st))
                        }
                        "_gmgnShareStats" => {
                            let st = FaStateView::from_jsval(&arg(0));
                            match TpaGateService::gmgn_share_stats(&st) {
                                Some(v) => jval(&v),
                                None => Value::Null,
                            }
                        }
                        "_collectTopHolders" => {
                            let st = FaStateView::from_jsval(&arg(0));
                            let holders = svc.collect_top_holders(&st);
                            Value::Array(
                                holders
                                    .into_iter()
                                    .map(|(addr, net)| {
                                        jobj(vec![
                                            ("address", Value::String(addr)),
                                            ("net", jval(&net)),
                                        ])
                                    })
                                    .collect(),
                            )
                        }
                        "_computeFloatStats" => {
                            let arr = arg(0);
                            let mut acc = JsVal::Number(0.0);
                            if let JsVal::Array(items) = &arr {
                                for h in items.iter() {
                                    let net = prop(h, "net");
                                    acc = js_add(&acc, &net);
                                }
                            }
                            jval(&acc)
                        }
                        "_isGmgnUser" => {
                            let st = FaStateView::from_jsval(&arg(0));
                            let addr = str_of(&arg(1));
                            Value::Bool(svc.is_gmgn_user(&st, &addr))
                        }
                        other => {
                            return Err(OpErr::Error(format!(
                                "harness: 未知 service 方法 {}",
                                other
                            )))
                        }
                    }
                }
                "preloadRecentWalletTicks" => {
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let r = svc
                        .preload_recent_wallet_ticks(&mut fake)
                        .map_err(OpErr::Error)?;
                    let val = match r {
                        Some(v) => v,
                        None => Value::Null,
                    };
                    let cap = step_cap(step);
                    jobj(vec![("value", val), ("db", fake.stats(cap))])
                }
                "preloadTokenProfiles" => {
                    let addrs: Vec<String> = match prop_or(step, "tokenAddrs", JsVal::array(vec![])) {
                        JsVal::Array(a) => a.iter().map(|x| str_of(x)).collect(),
                        _ => Vec::new(),
                    };
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let n = svc.preload_token_profiles(&addrs, &mut fake);
                    let cap = step_cap(step);
                    jobj(vec![
                        ("value", jnum(n as f64)),
                        ("db", fake.stats(cap)),
                    ])
                }
                "prewarmTokenProfiles" => {
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let r = svc.prewarm_token_profiles(&mut fake).map_err(OpErr::Error)?;
                    let cap = step_cap(step);
                    let val = match r {
                        Some(v) => v,
                        None => Value::Null,
                    };
                    jobj(vec![("value", val), ("db", fake.stats(cap))])
                }
                "_fetchWalletTicks" => {
                    let address = str_of(&prop(step, "address"));
                    let since = str_of(&prop(step, "sinceIso"));
                    let asof = str_of(&prop(step, "asOfIso"));
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let rows = svc
                        .fetch_wallet_ticks(&mut fake, &address, &since, &asof)
                        .map_err(OpErr::Error)?;
                    let cap = step_cap(step);
                    jobj(vec![
                        (
                            "value",
                            Value::Array(rows.iter().map(|r| jval(r)).collect()),
                        ),
                        ("db", fake.stats(cap)),
                    ])
                }
                "_fetchWalletTicksBatch" => {
                    let addrs: Vec<String> = match prop_or(step, "addresses", JsVal::array(vec![])) {
                        JsVal::Array(a) => a.iter().map(|x| str_of(x)).collect(),
                        _ => Vec::new(),
                    };
                    let since = str_of(&prop(step, "sinceIso"));
                    let asof = str_of(&prop(step, "asOfIso"));
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let map = svc
                        .fetch_wallet_ticks_batch(Some(&mut fake), &addrs, &since, &asof)
                        .map_err(OpErr::Error)?;
                    let entries: Vec<(String, Value)> = map
                        .into_iter()
                        .map(|(k, rows)| {
                            (
                                k,
                                Value::Array(rows.iter().map(|r| jval(r)).collect()),
                            )
                        })
                        .collect();
                    let cap = step_cap(step);
                    jobj(vec![
                        ("value", super::encode_map(entries)),
                        ("db", fake.stats(cap)),
                    ])
                }
                "_queryTokenProfileChunk" => {
                    let batch: Vec<String> = match prop_or(step, "batch", JsVal::array(vec![])) {
                        JsVal::Array(a) => a.iter().map(|x| str_of(x)).collect(),
                        _ => Vec::new(),
                    };
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let r = svc.query_token_profile_chunk(&batch, &mut fake);
                    let val = match r {
                        Some(map) => {
                            let entries: Vec<(String, Value)> = map
                                .into_iter()
                                .map(|(k, v)| (k, jval(&v)))
                                .collect();
                            super::encode_map(entries)
                        }
                        None => Value::Null,
                    };
                    let cap = step_cap(step);
                    jobj(vec![("value", val), ("db", fake.stats(cap))])
                }
                "_fetchTokenProfiles" => {
                    let addrs: Vec<String> = match prop_or(step, "tokenAddrs", JsVal::array(vec![])) {
                        JsVal::Array(a) => a.iter().map(|x| str_of(x)).collect(),
                        _ => Vec::new(),
                    };
                    let db_val = jval(&prop_or(step, "db", JsVal::Object(std::sync::Arc::new(vec![]))));
                    let mut fake = FakeDb::new(&db_val);
                    let map = svc.fetch_token_profiles(&addrs, &mut fake);
                    let entries: Vec<(String, Value)> = map
                        .into_iter()
                        .map(|(k, v)| (k, jval(&v)))
                        .collect();
                    let cap = step_cap(step);
                    jobj(vec![
                        ("value", super::encode_map(entries)),
                        ("db", fake.stats(cap)),
                    ])
                }
                "state" => {
                    let keys = prop_or(step, "keys", JsVal::array(vec![]));
                    let mut entries = Vec::new();
                    if let JsVal::Array(ks) = keys {
                        for k in ks.iter() {
                            let ks = str_of(&k);
                            entries.push((ks.clone(), state_of_key(&svc, &ks)));
                        }
                    }
                    Value::Object(entries.into_iter().collect())
                }
                "stateSummary" => state_summary(&svc),
                other => {
                    return Err(OpErr::Error(format!("harness: 未知 service step {}", other)))
                }
            };
            steps_out.push(res);
        }
    }
    Ok(jobj(vec![
        ("steps", Value::Array(steps_out)),
        ("logs", Value::Array(logger.logs())),
    ]))
}

fn step_cap(step: &JsVal) -> Option<usize> {
    if step.has_own("maxQueries") {
        let v = prop(step, "maxQueries");
        if !v.is_nullish() {
            return Some(to_num(&v) as usize);
        }
    }
    None
}

fn run_align_stub(i: &JsVal) -> Result<Value, OpErr> {
    let calls = Rc::new(RefCell::new(Vec::new()));
    let align = prop_or(i, "align", JsVal::Bool(false)).js_truthy();
    let config = prop_or(i, "config", JsVal::Undefined);
    let tpa_deps = richer_analysis::tpa_io::TpaDeps {
        clock: Box::new(SharedClock::new(&json!({"mode":"fixed","value":0.0}))),
        logger: Box::new(SharedLogger::new()),
        profile_builder: Box::new(StubBuilder {
            calls: calls.clone(),
            marker: true,
        }),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: align,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let mut svc = TpaGateService::new(&config, tpa_deps).map_err(OpErr::Error)?;
    if let JsVal::Array(pairs) = prop_or(i, "tokenProfileCache", JsVal::array(vec![])) {
        for p in pairs.iter() {
            if let JsVal::Array(kv) = p {
                if kv.len() >= 2 {
                    svc.token_profile_cache
                        .insert(str_of(&kv[0]), kv[1].clone());
                }
            }
        }
    }
    let ticks_arr = match prop_or(i, "ticks", JsVal::array(vec![])) {
        JsVal::Array(a) => a.to_vec(),
        _ => Vec::new(),
    };
    let as_of = to_num(&prop_or(i, "asOfMs", JsVal::Undefined));
    let result = svc
        .build_profile_from_ticks(&ticks_arr, as_of, true, None)
        .map_err(OpErr::Error)?;
    let calls_json: Vec<Value> = calls
        .borrow()
        .iter()
        .map(|c| {
            let tp_entries: Vec<(String, Value)> = c
                .token_profiles
                .iter()
                .map(|(k, v)| (k.clone(), jval(v)))
                .collect();
            jobj(vec![
                (
                    "ticks",
                    Value::Array(c.ticks.iter().map(|t| jval(t)).collect()),
                ),
                ("tokenProfiles", super::encode_map(tp_entries)),
                (
                    "opts",
                    jobj(vec![
                        ("largeTradeBnb", jnum(c.large_trade_bnb)),
                        ("asOfMs", jnum(c.as_of_ms)),
                    ]),
                ),
            ])
        })
        .collect();
    Ok(jobj(vec![
        ("result", jval(&result)),
        ("calls", Value::Array(calls_json)),
    ]))
}

fn run_cache_eviction(i: &JsVal) -> Result<Value, OpErr> {
    let calls = Rc::new(RefCell::new(Vec::new()));
    let config = prop_or(i, "config", JsVal::Undefined);
    let tpa_deps = richer_analysis::tpa_io::TpaDeps {
        clock: Box::new(SharedClock::new(&json!({"mode":"fixed","value":0.0}))),
        logger: Box::new(SharedLogger::new()),
        profile_builder: Box::new(StubBuilder {
            calls: calls.clone(),
            marker: false,
        }),
        scorer: Box::new(RealWalletScorer::default()),
        align_classified_as_of: false,
        client_provider: Some(Box::new(richer_analysis::tpa_io::ZeroDbClientProvider)),
    };
    let mut svc = TpaGateService::new(&config, tpa_deps).map_err(OpErr::Error)?;
    svc.wallet_ticks_preloaded = Some(indexmap::IndexMap::new());
    svc.token_ticks_preloaded = Some(indexmap::IndexMap::new());
    let prefill_raw = prop_or(i, "prefill", JsVal::Undefined);
    let n = if prefill_raw.is_nullish() {
        200001usize
    } else {
        to_num(&prefill_raw) as usize
    };
    let profile = JsVal::object_pairs([
        ("rawTotal", JsVal::Number(1.0)),
        ("tokenCount", JsVal::Number(1.0)),
    ]);
    for k in 0..n {
        svc.wallet_profile_cache
            .insert(format!("0xprefill{}", k), (0.0, profile.clone()));
    }
    let before = svc.wallet_profile_cache.len();
    let as_of_raw = prop_or(i, "asOfMs", JsVal::Undefined);
    let as_of = if as_of_raw.is_nullish() {
        1760000000000.0
    } else {
        to_num(&as_of_raw)
    };
    let res = svc
        .compute_wallet_profiles_batch_for_fixture(
            &[("0xnewholder".to_string(), JsVal::Number(100.0))],
            as_of,
        )
        .map_err(OpErr::Error)?;
    let after_size = svc.wallet_profile_cache.len();
    let keys: Vec<String> = svc.wallet_profile_cache.keys().cloned().collect();
    let has_new = keys.iter().any(|k| k == "0xnewholder");
    let has_first = keys.iter().any(|k| k == "0xprefill0");
    let sample_keys: Vec<Value> = if keys.len() <= 10 {
        keys.iter().cloned().map(Value::String).collect()
    } else {
        let mut v: Vec<String> = keys.iter().take(3).cloned().collect();
        v.push("...".into());
        v.extend(keys.iter().rev().take(3).rev().cloned());
        v.into_iter().map(Value::String).collect()
    };
    Ok(jobj(vec![
        ("before", jnum(before as f64)),
        ("afterSize", jnum(after_size as f64)),
        ("hasNewHolder", Value::Bool(has_new)),
        ("hasFirstPrefill", Value::Bool(has_first)),
        ("sampleKeys", Value::Array(sample_keys)),
        (
            "result",
            Value::Array(res.iter().map(|p| jval(p)).collect()),
        ),
    ]))
}

fn err_from_throw(e: JsThrowError) -> OpErr {
    if e.name == "TypeError" {
        OpErr::TypeError(e.message)
    } else {
        OpErr::Error(e.message)
    }
}

fn run_engine_init(i: &JsVal) -> Result<Value, OpErr> {
    let raw = prop_or(i, "rawCfg", JsVal::Undefined);
    let exp_raw = prop_or(i, "experimentId", JsVal::Undefined);
    let exp_id = if exp_raw.js_truthy() {
        str_of(&exp_raw)
    } else {
        "exp-test".to_string()
    };
    let policy = prop_or(i, "policyById", JsVal::Null);
    let outcome = engine_init_factor_sell_filter(Some(&raw), &exp_id, &policy)
        .map_err(err_from_throw)?;
    let logs = outcome.logs;
    let has_spt8 = logs.iter().any(|l| l.contains("卖出点位类型 SPT8"));
    let has_sg8 = logs.iter().any(|l| l.contains("过滤门层 SG8"));
    let has_factor = logs.iter().any(|l| l.contains("因子卖出过滤门启用"));
    let first_len = logs
        .first()
        .map(|l| l.encode_utf16().count() as f64)
        .unwrap_or(0.0);
    Ok(jobj(vec![
        ("cfg", jval(&outcome.cfg)),
        ("logCount", jnum(logs.len() as f64)),
        (
            "logSummary",
            jobj(vec![
                ("hasSPT8", Value::Bool(has_spt8)),
                ("hasSG8", Value::Bool(has_sg8)),
                ("hasFactorGateEnabled", Value::Bool(has_factor)),
                ("firstMsgLength", jnum(first_len)),
            ]),
        ),
    ]))
}

fn own_key_count_val(v: &JsVal) -> Option<usize> {
    if matches!(v, JsVal::Null) {
        return None;
    }
    match v {
        JsVal::Object(entries) => Some(entries.len()),
        JsVal::Array(a) => Some(a.len()),
        JsVal::String(s) => Some(s.encode_utf16().count()),
        _ => Some(0),
    }
}

fn log_seen_from_input(i: &JsVal) -> (Option<indexmap::IndexMap<String, String>>, bool) {
    if !i.has_own("logSeen") {
        return (None, false);
    }
    let v = prop(i, "logSeen");
    if !v.js_truthy() {
        return (None, false);
    }
    let mut m = indexmap::IndexMap::new();
    match &v {
        JsVal::Object(entries) => {
            for (k, val) in entries.iter() {
                m.insert(k.clone(), str_of(val));
            }
        }
        JsVal::Array(items) => {
            for (idx, val) in items.iter().enumerate() {
                m.insert(idx.to_string(), str_of(val));
            }
        }
        _ => {}
    }
    (Some(m), true)
}

fn run_engine_evaluate_script(i: &JsVal) -> Result<Value, OpErr> {
    let cfg = prop_or(i, "config", JsVal::Null);
    let active = prop_or(i, "activeById", JsVal::Undefined);
    let policy = prop_or(i, "policyById", JsVal::Undefined);
    let token = prop_or(i, "token", JsVal::Undefined);
    let exp_raw = prop_or(i, "experimentId", JsVal::Undefined);
    let exp_id = if exp_raw.js_truthy() {
        str_of(&exp_raw)
    } else {
        "exp-test".to_string()
    };
    let (mut log_map_opt, mut exists) = log_seen_from_input(i);
    let mut log_map = log_map_opt.take().unwrap_or_default();
    let mut calls_out: Vec<Value> = Vec::new();
    let mut logs_all: Vec<Value> = Vec::new();
    let mut persisted_out: Vec<Value> = Vec::new();
    if let JsVal::Array(calls) = prop_or(i, "calls", JsVal::array(vec![])) {
        for c in calls.iter() {
            let strategy = prop_or(c, "strategy", JsVal::Undefined);
            let factors = prop_or(c, "factors", JsVal::Undefined);
            let now_ts = to_num(&prop_or(c, "nowTs", JsVal::Undefined));
            let include_result = prop_or(c, "includeResult", JsVal::Bool(false)).js_truthy();
            let outcome = engine_factor_sell_filter_evaluate(
                Some(&cfg),
                Some(&active),
                Some(&policy),
                &token,
                &strategy,
                &factors,
                now_ts,
                &exp_id,
                &mut log_map,
            );
            if outcome.persisted.is_some() {
                exists = true;
            }
            let res = &outcome.result;
            let mut keys: Vec<String> = match res {
                JsVal::Object(entries) => entries.iter().map(|(k, _)| k.clone()).collect(),
                _ => Vec::new(),
            };
            keys.sort();
            let blocked = matches!(prop(res, "blocked"), JsVal::Bool(true));
            let rule_v = prop(res, "rule");
            let info_v = prop(res, "info");
            let info_is_null = matches!(info_v, JsVal::Null);
            let info_json = if info_is_null {
                Value::Null
            } else {
                jobj(vec![
                    ("isObject", Value::Bool(true)),
                    (
                        "keyCount",
                        jnum(own_key_count_val(&info_v).unwrap_or(0) as f64),
                    ),
                ])
            };
            let pt = prop(res, "pointType");
            let pt_type = if pt.js_truthy() {
                jval(&prop(&pt, "type"))
            } else {
                Value::Null
            };
            let gl = prop(res, "gateLayer");
            let gl_json = if gl.js_truthy() {
                let rows = prop(&gl, "rows");
                let (row_ids, row_blocked) = match &rows {
                    JsVal::Array(arr) => {
                        let ids: Vec<Value> =
                            arr.iter().map(|r| jval(&prop(r, "id"))).collect();
                        let bl: Vec<Value> = arr
                            .iter()
                            .filter(|r| matches!(prop(r, "blocked"), JsVal::Bool(true)))
                            .map(|r| jval(&prop(r, "id")))
                            .collect();
                        (Value::Array(ids), Value::Array(bl))
                    }
                    _ => (Value::Array(vec![]), Value::Array(vec![])),
                };
                let spt = prop(&gl, "sellPointType");
                let spt_type = if spt.js_truthy() {
                    jval(&prop(&spt, "type"))
                } else {
                    Value::Null
                };
                jobj(vec![
                    ("v", jval(&prop(&gl, "v"))),
                    ("pass", jval(&prop(&gl, "pass"))),
                    ("primary", jval(&prop(&gl, "primary"))),
                    ("summary", jval(&prop(&gl, "summary"))),
                    ("sellPointTypeType", spt_type),
                    ("rowIds", row_ids),
                    ("rowBlocked", row_blocked),
                ])
            } else {
                Value::Null
            };
            let mut entries = vec![
                (
                    "keys",
                    Value::Array(keys.into_iter().map(|s| Value::String(s.to_string())).collect()),
                ),
                ("blocked", Value::Bool(blocked)),
                ("rule", jval(&rule_v)),
                ("info", info_json),
                ("pointTypeType", pt_type),
                ("gateLayer", gl_json),
            ];
            if include_result {
                entries.push(("result", jval(res)));
            }
            calls_out.push(jobj(entries));
            for l in outcome.logs {
                logs_all.push(Value::String(l));
            }
            if let Some(p) = outcome.persisted {
                persisted_out.push(jobj(vec![
                    ("token", jval(&p.token)),
                    ("leg", jval(&p.leg)),
                    ("rule", jval(&p.rule)),
                    ("nowTs", jnum(p.now_ts)),
                    ("hasGateLayer", Value::Bool(p.has_gate_layer)),
                    ("hasPointType", Value::Bool(p.has_point_type)),
                    (
                        "infoKeyCount",
                        match p.info_key_count {
                            Some(n) => jnum(n as f64),
                            None => Value::Null,
                        },
                    ),
                ]));
            }
        }
    }
    let log_seen_json = if exists {
        let arr: Vec<Value> = log_map
            .iter()
            .map(|(k, v)| {
                Value::Array(vec![Value::String(k.clone()), Value::String(v.clone())])
            })
            .collect();
        Value::Array(arr)
    } else {
        Value::Null
    };
    Ok(jobj(vec![
        ("calls", Value::Array(calls_out)),
        ("logCount", jnum(logs_all.len() as f64)),
        ("logs", Value::Array(logs_all)),
        (
            "persistedCount",
            jnum(persisted_out.len() as f64),
        ),
        ("persisted", Value::Array(persisted_out)),
        ("logSeen", log_seen_json),
    ]))
}

fn run_persist_signal(i: &JsVal) -> Result<Value, OpErr> {
    let clock_spec = jval(&prop_or(i, "clock", JsVal::Undefined));
    let clock = SharedClock::new(&clock_spec);
    let token = prop_or(i, "token", JsVal::Undefined);
    let strategy = prop_or(i, "strategy", JsVal::Undefined);
    let factors = prop_or(i, "factors", JsVal::Undefined);
    let res = prop_or(i, "res", JsVal::Undefined);
    let now_ts = prop_or(i, "nowTs", JsVal::Undefined);
    let exp_raw = prop_or(i, "experimentId", JsVal::Undefined);
    let exp_id = if exp_raw.js_truthy() {
        str_of(&exp_raw)
    } else {
        "exp-persist".to_string()
    };
    let fallback = match &now_ts {
        JsVal::Number(n) if n.is_finite() => 0.0,
        _ => clock.now(),
    };
    let shape = build_blocked_signal_shape(
        &JsVal::String(exp_id),
        &token,
        &strategy,
        &factors,
        &res,
        &now_ts,
        fallback,
    );
    shape.to_fixture_projection().map_err(|e| OpErr::Error(e.message))
}

fn profit_lock_constants_json() -> Value {
    let tiers = profit_lock_mcap_tiers_json();
    let legs = profit_lock_sell_legs_json();
    let clauses: Vec<Value> = PROFIT_LOCK_MCAP_TIERS
        .iter()
        .map(|t| Value::String(tier_clause(t)))
        .collect();
    let leg_keys = vec![
        "id", "name", "action", "cards", "priority", "condition", "bypassDebounce",
        "sellDebounce", "cooldownSec", "maxExecutions", "description",
    ];
    let tier_keys = vec![
        "id", "key", "minMcap", "maxMcap", "drawdownPct", "label", "nameLabel",
    ];
    let leg_names: Vec<Value> = PROFIT_LOCK_MCAP_TIERS
        .iter()
        .map(|t| Value::String(format!("高点回撤锁利-{}-即刻全清", t.name_label)))
        .collect();
    let leg_keys_v = || {
        Value::Array(
            leg_keys
                .iter()
                .map(|s| Value::String((*s).to_string()))
                .collect(),
        )
    };
    jobj(vec![
        ("PROFIT_LOCK_HIGH_TIER_MIN_MCAP", jnum(PROFIT_LOCK_HIGH_TIER_MIN_MCAP)),
        (
            "PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC",
            jnum(PROFIT_LOCK_HIGH_TIER_EXEMPT_MAX_AGE_SEC),
        ),
        ("PROFIT_LOCK_TIER_MCAP_KEY", Value::String(PROFIT_LOCK_TIER_MCAP_KEY.into())),
        (
            "PROFIT_LOCK_LEGACY_TIER_MCAP_KEY",
            Value::String(PROFIT_LOCK_LEGACY_TIER_MCAP_KEY.into()),
        ),
        (
            "PROFIT_LOCK_DRAWDOWN_KEY",
            Value::String(PROFIT_LOCK_DRAWDOWN_KEY.into()),
        ),
        ("PROFIT_LOCK_MCAP_TIERS", tiers),
        ("PROFIT_LOCK_SELL_LEGS", legs),
        ("buildProfitLockCondition", Value::String(build_profit_lock_condition_default())),
        ("tierClauses", Value::Array(clauses)),
        (
            "legKeys",
            Value::Array((0..5).map(|_| leg_keys_v()).collect()),
        ),
        (
            "tierKeys",
            Value::Array(
                (0..5)
                    .map(|_| {
                        Value::Array(
                            tier_keys
                                .iter()
                                .map(|s| Value::String((*s).to_string()))
                                .collect(),
                        )
                    })
                    .collect(),
            ),
        ),
        ("legNames", Value::Array(leg_names)),
    ])
}

fn tier_clause_generic(t: &JsVal) -> String {
    let mut parts: Vec<String> = Vec::new();
    let min = prop(t, "minMcap");
    if !min.is_nullish() {
        parts.push(format!("{} >= {}", PROFIT_LOCK_TIER_MCAP_KEY, str_of(&min)));
    }
    let max = prop(t, "maxMcap");
    if !max.is_nullish() {
        parts.push(format!("{} < {}", PROFIT_LOCK_TIER_MCAP_KEY, str_of(&max)));
    }
    let dd = prop(t, "drawdownPct");
    parts.push(format!(
        "{} <= {}",
        PROFIT_LOCK_DRAWDOWN_KEY,
        str_of(&dd)
    ));
    parts.join(" AND ")
}

fn run_profit_lock_eval_frames(i: &JsVal, input_raw: &Value) -> Result<Value, OpErr> {
    let has_tiers = i.has_own("tiers");
    let tiers_val = prop_or(i, "tiers", JsVal::Undefined);
    let union_cond = if has_tiers && !matches!(tiers_val, JsVal::Undefined) {
        build_profit_lock_condition_value(Some(&tiers_val)).map_err(|e| {
            if e.starts_with("Cannot read") {
                OpErr::TypeError(e)
            } else {
                OpErr::Error(e)
            }
        })?
    } else {
        build_profit_lock_condition_default()
    };
    let leg_conditions: Vec<String> = if tiers_val.js_truthy() {
        match &tiers_val {
            JsVal::Array(a) => a.iter().map(tier_clause_generic).collect(),
            _ => Vec::new(),
        }
    } else {
        PROFIT_LOCK_MCAP_TIERS.iter().map(tier_clause).collect()
    };
    let evaluator = ConditionEvaluator::new();
    let frames = input_raw
        .get("frames")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut results: Vec<Value> = Vec::new();
    for fr in frames.iter() {
        let fr_results = FactorResults::from_fixture_json(fr).map_err(OpErr::Error)?;
        let union = match evaluator.evaluate_str(&union_cond, &fr_results) {
            Ok(b) => Value::Bool(b),
            Err(_) => Value::Null,
        };
        let mut leg_res: Vec<Value> = Vec::new();
        let mut any = false;
        for c in leg_conditions.iter() {
            match evaluator.evaluate_str(c, &fr_results) {
                Ok(b) => {
                    if b {
                        any = true;
                    }
                    leg_res.push(Value::Bool(b));
                }
                Err(_) => leg_res.push(Value::Null),
            }
        }
        results.push(jobj(vec![
            ("union", union),
            ("legs", Value::Array(leg_res)),
            ("anyLeg", Value::Bool(any)),
        ]));
    }
    Ok(jobj(vec![
        ("unionCondition", Value::String(union_cond)),
        (
            "legConditions",
            Value::Array(leg_conditions.into_iter().map(Value::String).collect()),
        ),
        ("results", Value::Array(results)),
    ]))
}

fn sell_side_constants_json() -> Value {
    let db_leg = dip_bounce_exit_sell_leg_json();
    let pf_leg = premise_fail_exit_sell_leg_json();
    let hp_leg = high_profit_no_backing_exit_sell_leg_json();
    let entry_leg_keys = [
        "id", "name", "action", "cards", "priority", "condition", "bypassDebounce",
        "cooldownSec", "maxExecutions", "description",
    ];
    let el = &richer_core::fa_shared_constants::ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG;
    let entry_leg = jobj(vec![
        ("id", Value::String(el.id.into())),
        ("name", Value::String(el.name.into())),
        ("action", Value::String(el.action.into())),
        ("cards", Value::String(el.cards.into())),
        ("priority", jnum(el.priority as f64)),
        ("condition", Value::String(el.condition.into())),
        ("bypassDebounce", Value::Bool(el.bypass_debounce)),
        ("cooldownSec", jnum(el.cooldown_sec as f64)),
        ("maxExecutions", Value::Null),
        ("description", Value::String(el.description.into())),
    ]);
    let esb = &richer_core::fa_shared_constants::ENTRY_SMALL_SELL_BUNDLE;
    let esb_json = jobj(vec![
        ("SIGNATURE_FACTOR", Value::String(esb.signature_factor.into())),
        ("WALLETS_FACTOR", Value::String(esb.wallets_factor.into())),
        ("MIN_WALLETS", jnum(esb.min_wallets)),
        ("MIN_WALLET_BNB", jnum(esb.min_wallet_bnb)),
        ("MAX_WALLET_BNB", jnum(esb.max_wallet_bnb)),
        ("MAX_PRIOR_BUY_SHARE", jnum(esb.max_prior_buy_share)),
        ("WINDOW_SEC", jnum(esb.window_sec)),
        ("DRAWDOWN_PCT", jnum(esb.drawdown_pct)),
    ]);
    let el05 = &richer_core::fa_shared_constants::ENTRY_SMALL_SELL_BUNDLE_LOOSE05;
    let esb05 = jobj(vec![
        ("MIN_WALLETS", jnum(el05.min_wallets)),
        ("MAX_MEDIAN_BNB", jnum(el05.max_median_bnb)),
        ("MIN_NO_PRIOR_BUY_SHARE", jnum(el05.min_no_prior_buy_share)),
    ]);
    let lines_obj = |lines: &[(&str, f64)]| -> Value {
        jobj(lines.iter().map(|(k, v)| (*k, jnum(*v))).collect())
    };
    let keys_v = |ks: &[&str]| -> Value {
        Value::Array(ks.iter().map(|s| Value::String((*s).into())).collect())
    };
    jobj(vec![
        (
            "dipBounce",
            jobj(vec![
                ("DIP_BOUNCE_EXIT_BUY_TYPE", Value::String(DIP_BOUNCE_EXIT_BUY_TYPE.into())),
                (
                    "DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT",
                    jnum(DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT),
                ),
                ("DIP_BOUNCE_EXIT_MAX_HOLD_SEC", jnum(DIP_BOUNCE_EXIT_MAX_HOLD_SEC)),
                ("DIP_BOUNCE_EXIT_CONDITION", Value::String(DIP_BOUNCE_EXIT_CONDITION.into())),
                ("DIP_BOUNCE_EXIT_SELL_LEG", db_leg),
                ("legKeys", keys_v(&entry_leg_keys)),
            ]),
        ),
        (
            "premiseFail",
            jobj(vec![
                ("PREMISE_FAIL_EXIT_CONDITION", Value::String(PREMISE_FAIL_EXIT_CONDITION.into())),
                ("PREMISE_FAIL_EXIT_SELL_LEG", pf_leg),
                ("PREMISE_FAIL_FACTOR", Value::String(PREMISE_FAIL_FACTOR.into())),
                ("legKeys", keys_v(&entry_leg_keys)),
            ]),
        ),
        (
            "highProfit",
            jobj(vec![
                ("HIGH_PROFIT_NO_BACKING_EXIT", high_profit_no_backing_exit_json()),
                (
                    "HIGH_PROFIT_NO_BACKING_EXIT_CONDITION",
                    Value::String(HIGH_PROFIT_NO_BACKING_EXIT_CONDITION.into()),
                ),
                ("HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG", hp_leg),
                ("legKeys", keys_v(&entry_leg_keys)),
            ]),
        ),
        (
            "entrySmall",
            jobj(vec![
                ("ENTRY_SMALL_SELL_BUNDLE", esb_json),
                ("ENTRY_SMALL_SELL_BUNDLE_LOOSE05", esb05),
                (
                    "ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION",
                    Value::String(
                        richer_core::fa_shared_constants::ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION.into(),
                    ),
                ),
                ("ENTRY_SMALL_SELL_BUNDLE_EXIT_SELL_LEG", entry_leg),
                (
                    "isEntrySmallSellBundleExitCondition",
                    Value::Bool(is_entry_small_sell_bundle_exit_condition(
                        richer_core::fa_shared_constants::ENTRY_SMALL_SELL_BUNDLE_EXIT_CONDITION,
                    )),
                ),
            ]),
        ),
        (
            "mmShape",
            jobj(vec![
                ("MM_SHAPE_BROKEN_MIN_SEC", jnum(MM_SHAPE_BROKEN_MIN_SEC)),
                (
                    "MM_SHAPE_EXEMPT_BUY_TYPES",
                    Value::Array(
                        MM_SHAPE_EXEMPT_BUY_TYPES
                            .iter()
                            .map(|s| Value::String((*s).into()))
                            .collect(),
                    ),
                ),
                ("MM_SHAPE_LOOSE_LINES", lines_obj(&MM_SHAPE_LOOSE_LINES)),
                (
                    "MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT",
                    jnum(MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT),
                ),
                ("MM_SHAPE_LOOSE_KEYS", keys_v(&MM_SHAPE_LOOSE_KEYS)),
                ("MM_SHAPE_STRICT_LINES", lines_obj(&MM_SHAPE_STRICT_LINES)),
                (
                    "MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT",
                    jnum(MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT),
                ),
            ]),
        ),
        (
            "marketMaker",
            jobj(vec![(
                "MARKET_MAKER_BUY_TYPES",
                Value::Array(
                    MARKET_MAKER_BUY_TYPES
                        .iter()
                        .map(|s| Value::String((*s).into()))
                        .collect(),
                ),
            )]),
        ),
    ])
}

fn run_sell_side_signature(i: &JsVal) -> Result<Value, OpErr> {
    let kind = str_of(&prop_or(i, "kind", JsVal::Undefined));
    let texts = prop_or(i, "condTexts", JsVal::array(vec![]));
    let arr = match &texts {
        JsVal::Array(a) => a.to_vec(),
        _ => Vec::new(),
    };
    let mut out: Vec<Value> = Vec::new();
    match kind.as_str() {
        "highProfit" => {
            for t in arr.iter() {
                out.push(Value::Bool(is_high_profit_no_backing_exit_condition_value(t)));
            }
        }
        "premiseFail" => {
            for t in arr.iter() {
                let b = match t {
                    JsVal::String(s) => s.contains(PREMISE_FAIL_FACTOR),
                    _ => false,
                };
                out.push(Value::Bool(b));
            }
        }
        "smallBundle" => {
            for t in arr.iter() {
                let b = match t {
                    JsVal::String(s) => is_entry_small_sell_bundle_exit_condition(s),
                    _ => false,
                };
                out.push(Value::Bool(b));
            }
        }
        "mmDownside" => {
            for t in arr.iter() {
                let cond_v = json!({"condition": jval(t)});
                let ast_v = json!({"condition": {}, "conditionText": jval(t)});
                let b_str = is_mm_downside_exit_leg(Some(&cond_v));
                let b_ast = is_mm_downside_exit_leg(Some(&ast_v));
                out.push(jobj(vec![
                    ("str", Value::Bool(b_str)),
                    ("ast", Value::Bool(b_ast)),
                ]));
            }
        }
        "mmShapeExemptType" => {
            for t in arr.iter() {
                let b = match t {
                    JsVal::String(s) => {
                        richer_core::fa_pure_monitors::is_mm_shape_exempt_buy_type(Some(s))
                    }
                    _ => false,
                };
                out.push(Value::Bool(b));
            }
        }
        "isMarketMakerType" => {
            for t in arr.iter() {
                let b = match t {
                    JsVal::String(s) => is_market_maker_buy_type(s),
                    _ => false,
                };
                out.push(Value::Bool(b));
            }
        }
        "dipBounce" => {
            for t in arr.iter() {
                let b = if !t.js_truthy() {
                    false
                } else if let JsVal::String(s) = t {
                    is_dip_bounce_exit_leg_condition(s)
                } else {
                    return Err(OpErr::TypeError(format!(
                        "{} is not a function",
                        str_of(t)
                    )));
                };
                out.push(Value::Bool(b));
            }
        }
        other => return Err(OpErr::Error(format!("harness: 未知 signature kind {}", other))),
    }
    Ok(Value::Array(out))
}

fn run_sell_side_eval_frames(input_raw: &Value) -> Result<Value, OpErr> {
    let condition = input_raw
        .get("condition")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let evaluator = ConditionEvaluator::new();
    let frames = input_raw
        .get("frames")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for fr in frames.iter() {
        let fr_results = FactorResults::from_fixture_json(fr).map_err(OpErr::Error)?;
        match evaluator.evaluate_str(&condition, &fr_results) {
            Ok(b) => out.push(Value::Bool(b)),
            Err(_) => out.push(Value::Null),
        }
    }
    Ok(Value::Array(out))
}

// ───────────────────────── legacy parity / invariants ─────────────────────────

const STALL_TXT: &str =
    "idleSecSinceLastSubstantialTick >= 55 AND (currentVsLaunchPct > 10 OR currentVsLaunchPct IS NULL)";
const FALL_TXT: &str =
    "boughtByPointType == 'steady_trend_climb' AND fallLegSec >= 15 AND fallLegDepthPct >= 12";

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn normalize_ok(raw: JsVal) -> JsVal {
    match normalize_factor_sell_filter_config(&raw) {
        Ok(Some(v)) => v,
        Ok(None) => JsVal::Null,
        Err(_) => JsVal::Null,
    }
}

fn parity_configs() -> indexmap::IndexMap<String, JsVal> {
    let mut m = indexmap::IndexMap::new();
    m.insert("null".into(), JsVal::Null);
    m.insert("undefined".into(), JsVal::Undefined);
    m.insert("empty".into(), JsVal::object());
    let fh_defaults = obj(vec![
        ("minProfitPct", JsVal::Number(50.0)),
        ("almostLaunchPct", JsVal::Number(10.0)),
        ("cheapExitBuyBnb", JsVal::Number(0.2)),
        ("maxSinceBuySec", JsVal::Number(180.0)),
        ("sellReleaseBnb", JsVal::Number(0.4)),
        ("releaseNoBuySec", JsVal::Number(180.0)),
    ]);
    m.insert(
        "famousDefault".into(),
        obj(vec![("famousHold", fh_defaults)]),
    );
    m.insert(
        "defOn".into(),
        normalize_ok(obj(vec![("enabled", JsVal::Bool(true))])),
    );
    m.insert(
        "minPp100".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("famousHold", obj(vec![("minProfitPct", JsVal::Number(100.0))])),
        ])),
    );
    m.insert(
        "almost0".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("famousHold", obj(vec![("almostLaunchPct", JsVal::Number(0.0))])),
        ])),
    );
    m.insert(
        "almost40".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("famousHold", obj(vec![("almostLaunchPct", JsVal::Number(40.0))])),
        ])),
    );
    m.insert(
        "release0".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("famousHold", obj(vec![("releaseNoBuySec", JsVal::Number(0.0))])),
        ])),
    );
    m.insert(
        "cheap0".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("famousHold", obj(vec![("cheapExitBuyBnb", JsVal::Number(0.0))])),
        ])),
    );
    m.insert(
        "wide".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            (
                "famousHold",
                obj(vec![
                    ("maxSinceBuySec", JsVal::Number(300.0)),
                    ("sellReleaseBnb", JsVal::Number(0.2)),
                ]),
            ),
        ])),
    );
    m.insert(
        "smartOff".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("smartHold", obj(vec![("enabled", JsVal::Bool(false))])),
        ])),
    );
    m.insert(
        "machineOff".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("machineHold", obj(vec![("enabled", JsVal::Bool(false))])),
        ])),
    );
    m.insert(
        "recoveryOff".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("recoveryHold", obj(vec![("enabled", JsVal::Bool(false))])),
        ])),
    );
    m.insert(
        "allOff".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            ("smartHold", obj(vec![("enabled", JsVal::Bool(false))])),
            ("machineHold", obj(vec![("enabled", JsVal::Bool(false))])),
            ("recoveryHold", obj(vec![("enabled", JsVal::Bool(false))])),
        ])),
    );
    m.insert(
        "custom".into(),
        normalize_ok(obj(vec![
            ("enabled", JsVal::Bool(true)),
            (
                "recoveryHold",
                obj(vec![
                    ("minPeakProfitPct", JsVal::Number(20.0)),
                    ("maxLaunchPct", JsVal::Number(60.0)),
                    ("minChg5Pct", JsVal::Number(-1.0)),
                ]),
            ),
            (
                "machineHold",
                obj(vec![
                    ("minNetBuyBnb", JsVal::Number(0.05)),
                    ("maxChg30Pct", JsVal::Number(0.5)),
                ]),
            ),
            (
                "smartHold",
                obj(vec![
                    ("maxSinceBuySec", JsVal::Number(60.0)),
                    ("sellReleaseBnb", JsVal::Number(0.2)),
                    ("releaseNoBuySec", JsVal::Number(60.0)),
                ]),
            ),
        ])),
    );
    m.insert(
        "disabled".into(),
        normalize_ok(obj(vec![("enabled", JsVal::Bool(false))])),
    );
    m
}

fn parity_legs() -> indexmap::IndexMap<String, JsVal> {
    let mut m = indexmap::IndexMap::new();
    m.insert("null".into(), JsVal::Null);
    m.insert("undefined".into(), JsVal::Undefined);
    m.insert(
        "p7".into(),
        obj(vec![
            ("id", JsVal::str("p7")),
            ("condition", JsVal::str("profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0")),
        ]),
    );
    m.insert(
        "astPlain".into(),
        obj(vec![
            ("id", JsVal::str("ast-plain")),
            ("condition", obj(vec![("type", JsVal::str("and"))])),
            (
                "conditionText",
                JsVal::str("peakProfitPct >= 10 AND drawdownFromHighestSinceLastBuy <= -25"),
            ),
        ]),
    );
    m.insert(
        "stallStr".into(),
        obj(vec![
            ("id", JsVal::str("stall-str")),
            ("condition", JsVal::str(STALL_TXT)),
        ]),
    );
    m.insert(
        "stallAst".into(),
        obj(vec![
            ("id", JsVal::str("stall-ast")),
            ("condition", JsVal::object()),
            ("conditionText", JsVal::str(STALL_TXT)),
        ]),
    );
    m.insert(
        "fallStr".into(),
        obj(vec![
            ("id", JsVal::str("fall-str")),
            ("condition", JsVal::str(FALL_TXT)),
        ]),
    );
    m.insert(
        "fallAst".into(),
        obj(vec![
            ("id", JsVal::str("fall-ast")),
            ("condition", JsVal::object()),
            ("conditionText", JsVal::str(FALL_TXT)),
        ]),
    );
    m.insert(
        "stop".into(),
        obj(vec![
            ("id", JsVal::str("stop")),
            ("condition", JsVal::str("profitPercent <= -30")),
        ]),
    );
    m.insert(
        "wzStr".into(),
        obj(vec![
            ("id", JsVal::str("wz-str")),
            (
                "condition",
                JsVal::str("entryWeakZhuangShape == 1 AND realHoldDuration >= 60"),
            ),
        ]),
    );
    m.insert(
        "wzAst".into(),
        obj(vec![
            ("id", JsVal::str("wz-ast")),
            ("condition", JsVal::object()),
            (
                "conditionText",
                JsVal::str("entryWeakZhuangShape == 1 AND profitPercent >= 50"),
            ),
        ]),
    );
    m
}

fn is_num_v(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

fn legacy_policy(cfg: &JsVal, factors: &JsVal) -> JsVal {
    let fh_raw = prop(cfg, "famousHold");
    let fh = if cfg.js_truthy() { fh_raw } else { JsVal::Undefined };
    if !fh.js_truthy() {
        return JsVal::Null;
    }
    let f_ok = factors.js_truthy();
    let pp = if f_ok {
        prop(factors, "profitPercent")
    } else {
        JsVal::Undefined
    };
    let cur = if f_ok {
        prop(factors, "currentVsLaunchPct")
    } else {
        JsVal::Undefined
    };
    let governed = (is_num_v(&pp).is_some() && js_gte(&pp, &prop(&fh, "minProfitPct")))
        || (is_num_v(&cur).is_some() && js_gte(&cur, &prop(&fh, "almostLaunchPct")));
    if governed {
        obj(vec![
            ("stallQuietHold", JsVal::str("skip")),
            ("activityHold", JsVal::str("skip")),
        ])
    } else {
        obj(vec![
            ("famousHold", JsVal::str("skip")),
            ("smartHold", JsVal::str("skip")),
            ("machineHold", JsVal::str("skip")),
            ("stallQuietHold", JsVal::str("skip")),
            ("activityHold", JsVal::str("skip")),
        ])
    }
}

struct ParityResult {
    legacy_blocked: bool,
    legacy_rule: Option<&'static str>,
    pass: bool,
    rule: Option<&'static str>,
    invariant: bool,
    same: bool,
}

fn parity_same(cfg: &JsVal, factors: &JsVal, leg: &JsVal) -> ParityResult {
    let l = judge_factor_sell_filter(cfg, factors, Some(leg));
    let policy = legacy_policy(cfg, factors);
    let n = decide_sell_gate_layer(
        Some(cfg),
        Some(factors),
        Some(leg),
        Some(&policy),
    );
    let invariant = n.pass == !n.rows.iter().any(|r| r.blocked);
    let same = (l.blocked != n.pass)
        && l.rule == n.rule
        && invariant
        && (!l.blocked
            || n.rows
                .iter()
                .any(|r| r.blocked && Some(r.id) == l.rule));
    ParityResult {
        legacy_blocked: l.blocked,
        legacy_rule: l.rule,
        pass: n.pass,
        rule: n.rule,
        invariant,
        same,
    }
}

fn json_rule(r: Option<&str>) -> String {
    match r {
        Some(s) => format!("\"{}\"", s),
        None => "null".to_string(),
    }
}

fn frame_item_json(r: &ParityResult) -> String {
    format!(
        "{{\"legacyBlocked\":{},\"legacyRule\":{},\"pass\":{},\"rule\":{},\"invariant\":{},\"same\":{}}}",
        r.legacy_blocked,
        json_rule(r.legacy_rule),
        r.pass,
        json_rule(r.rule),
        r.invariant,
        r.same
    )
}

fn rules_seen_output(rules: &[String]) -> Value {
    let mut v = rules.to_vec();
    v.sort();
    Value::Array(v.into_iter().map(Value::String).collect())
}

fn mulberry32(seed: u32) -> impl FnMut() -> f64 {
    let mut a = seed;
    move || {
        a = a.wrapping_add(0x6D2B79F5);
        let mut t = (a ^ (a >> 15)).wrapping_mul(1 | a);
        t = t.wrapping_add((t ^ (t >> 7)).wrapping_mul(61 | t)) ^ t;
        ((t ^ (t >> 14)) as f64) / 4294967296.0
    }
}

#[derive(Clone, Copy)]
enum PV {
    Undef,
    Num(f64),
    Str(&'static str),
}

const PARITY_POOLS: [(&str, &[PV]); 25] = [
    ("profitPercent", &[PV::Undef, PV::Num(-30.0), PV::Num(-0.01), PV::Num(0.0), PV::Num(0.01), PV::Num(20.0), PV::Num(49.9), PV::Num(50.0), PV::Num(50.01), PV::Num(92.8)]),
    ("currentVsLaunchPct", &[PV::Undef, PV::Num(5.0), PV::Num(9.9), PV::Num(10.0), PV::Num(15.0), PV::Num(40.0), PV::Num(40.1), PV::Num(71.0)]),
    ("peakProfitPct", &[PV::Undef, PV::Num(20.0), PV::Num(79.0), PV::Num(80.0), PV::Num(118.0)]),
    ("chg5Pct", &[PV::Undef, PV::Num(-0.5), PV::Num(0.0), PV::Num(0.5), PV::Num(3.0)]),
    ("chg30Pct", &[PV::Undef, PV::Num(-1.0), PV::Num(0.0), PV::Num(1.0)]),
    ("sinceLastFamousBigBuySec", &[PV::Undef, PV::Num(1.0), PV::Num(180.0), PV::Num(180.1)]),
    ("recentFamousSellBnb", &[PV::Undef, PV::Num(0.0), PV::Num(0.39), PV::Num(0.4)]),
    ("famousCopyWalletCircPct", &[PV::Undef, PV::Num(0.0), PV::Num(2.5)]),
    ("sinceLastFamousAnyBuySec", &[PV::Undef, PV::Num(10.0), PV::Num(180.0), PV::Num(200.0)]),
    ("sinceEntryFamousNearLaunchBuyBnb", &[PV::Undef, PV::Num(0.1), PV::Num(0.25)]),
    ("sinceLastSmartBigBuySec", &[PV::Undef, PV::Num(2.0), PV::Num(200.0)]),
    ("recentSmartSellBnb", &[PV::Undef, PV::Num(0.0), PV::Num(0.4)]),
    ("smartCopyWalletCircPct", &[PV::Undef, PV::Num(0.0), PV::Num(1.2)]),
    ("sinceLastSmartAnyBuySec", &[PV::Undef, PV::Num(5.0), PV::Num(190.0)]),
    ("machineNetBuy180", &[PV::Undef, PV::Num(0.0), PV::Num(0.2), PV::Num(1.0)]),
    ("boughtByPointType", &[PV::Undef, PV::Str("market_maker_rhythm_pit"), PV::Str("steady_trend_climb")]),
    ("blockGapLe1Pct64", &[PV::Undef, PV::Num(60.0), PV::Num(74.99), PV::Num(75.0), PV::Num(84.0)]),
    ("idleSecSinceLastSubstantialTick", &[PV::Undef, PV::Num(30.0), PV::Num(54.99), PV::Num(55.0), PV::Num(60.0), PV::Num(119.99), PV::Num(120.0)]),
    ("fallLegSecAfterEntry", &[PV::Undef, PV::Num(4.99), PV::Num(5.0), PV::Num(9.0), PV::Num(14.99), PV::Num(15.0), PV::Num(29.99), PV::Num(30.0), PV::Num(45.0)]),
    ("fallLegDepthPctAfterEntry", &[PV::Undef, PV::Num(9.99), PV::Num(10.0), PV::Num(11.0), PV::Num(12.0), PV::Num(14.99), PV::Num(15.0), PV::Num(19.99), PV::Num(20.0), PV::Num(25.0), PV::Num(29.99), PV::Num(30.0), PV::Num(35.0)]),
    ("entryActTotalBnb30s", &[PV::Undef, PV::Num(0.0), PV::Num(0.3), PV::Num(0.4899), PV::Num(0.49), PV::Num(1.0)]),
    ("entryWeakZhuangShape", &[PV::Undef, PV::Num(0.0), PV::Num(1.0)]),
    ("drawdownFromHighestSinceLastBuy", &[PV::Undef, PV::Num(0.0), PV::Num(-2.99), PV::Num(-3.0), PV::Num(-5.0), PV::Num(-20.0)]),
    ("actBuyBnb", &[PV::Undef, PV::Num(0.0), PV::Num(0.1), PV::Num(0.5)]),
    ("actSellBnb", &[PV::Undef, PV::Num(0.0), PV::Num(0.1), PV::Num(0.5)]),
];

fn parity_random_frame(rnd: &mut impl FnMut() -> f64) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    for (k, pool) in PARITY_POOLS.iter() {
        let idx = (rnd() * pool.len() as f64).floor() as usize;
        match pool[idx] {
            PV::Undef => {}
            PV::Num(n) => entries.push((k.to_string(), JsVal::Number(n))),
            PV::Str(s) => entries.push((k.to_string(), JsVal::str(s))),
        }
    }
    JsVal::object_from(entries)
}

fn run_legacy_parity(i: &JsVal, _input_raw: &Value) -> Result<Value, OpErr> {
    let mode = str_of(&prop_or(i, "mode", JsVal::Undefined));
    let cfgs = parity_configs();
    let legs = parity_legs();
    match mode.as_str() {
        "frames" => {
            let frames = match prop_or(i, "frames", JsVal::array(vec![])) {
                JsVal::Array(a) => a.to_vec(),
                _ => Vec::new(),
            };
            let mut results: Vec<Value> = Vec::new();
            let mut parts: Vec<String> = Vec::new();
            for fr in frames.iter() {
                let cfg_raw = prop(fr, "cfg");
                let cfg = match &cfg_raw {
                    JsVal::String(name) => cfgs
                        .get(name.as_str())
                        .cloned()
                        .unwrap_or_else(|| cfg_raw.clone()),
                    _ => cfg_raw.clone(),
                };
                let leg_raw = prop(fr, "leg");
                let leg = match &leg_raw {
                    JsVal::String(name) => legs
                        .get(name.as_str())
                        .cloned()
                        .unwrap_or_else(|| leg_raw.clone()),
                    _ => leg_raw.clone(),
                };
                let factors_raw = prop_or(fr, "factors", JsVal::object());
                let factors = if factors_raw.js_truthy() {
                    factors_raw
                } else {
                    JsVal::object()
                };
                let r = parity_same(&cfg, &factors, &leg);
                results.push(jobj(vec![
                    ("legacyBlocked", Value::Bool(r.legacy_blocked)),
                    (
                        "legacyRule",
                        match r.legacy_rule {
                            Some(s) => Value::String(s.to_string()),
                            None => Value::Null,
                        },
                    ),
                    ("pass", Value::Bool(r.pass)),
                    (
                        "rule",
                        match r.rule {
                            Some(s) => Value::String(s.to_string()),
                            None => Value::Null,
                        },
                    ),
                    ("invariant", Value::Bool(r.invariant)),
                    ("same", Value::Bool(r.same)),
                ]));
                parts.push(frame_item_json(&r));
            }
            Ok(jobj(vec![
                ("mode", Value::String("frames".into())),
                ("frames", jnum(results.len() as f64)),
                ("results", Value::Array(results)),
                (
                    "digest",
                    Value::String(sha256_hex(parts.join("\n").as_bytes())),
                ),
            ]))
        }
        "grid" => {
            let pps = [-30.0, 0.0, 20.0, 49.9, 50.0, 92.8];
            let curs: [Option<f64>; 7] = [None, Some(5.0), Some(9.9), Some(10.0), Some(40.0), Some(40.1), Some(71.0)];
            let since: [Option<f64>; 4] = [None, Some(1.0), Some(180.0), Some(180.1)];
            let sells: [Option<f64>; 4] = [None, Some(0.0), Some(0.39), Some(0.4)];
            let circs: [Option<f64>; 3] = [None, Some(0.0), Some(2.5)];
            let anys: [Option<f64>; 4] = [None, Some(10.0), Some(180.0), Some(200.0)];
            let peaks: [Option<f64>; 5] = [None, Some(20.0), Some(79.0), Some(80.0), Some(118.0)];
            let chg5s: [Option<f64>; 5] = [None, Some(-0.5), Some(0.0), Some(0.5), Some(3.0)];
            let cfg = normalize_ok(obj(vec![
                ("enabled", JsVal::Bool(true)),
                ("machineHold", obj(vec![("enabled", JsVal::Bool(true))])),
            ]));
            let mut frames = 0usize;
            let mut mismatches = 0usize;
            let mut blocked = 0usize;
            let mut rules_seen: Vec<String> = Vec::new();
            let mut parts: Vec<String> = Vec::new();
            for pp in pps.iter() {
                for cur in curs.iter() {
                    for s in since.iter() {
                        for sel in sells.iter() {
                            for circ in circs.iter() {
                                for any in anys.iter() {
                                    for peak in peaks.iter() {
                                        for c5 in chg5s.iter() {
                                            let mut entries: Vec<(String, JsVal)> = vec![
                                                ("profitPercent".into(), JsVal::Number(*pp)),
                                            ];
                                            if let Some(v) = cur {
                                                entries.push(("currentVsLaunchPct".into(), JsVal::Number(*v)));
                                            }
                                            if let Some(v) = s {
                                                entries.push(("sinceLastFamousBigBuySec".into(), JsVal::Number(*v)));
                                            }
                                            if let Some(v) = sel {
                                                entries.push(("recentFamousSellBnb".into(), JsVal::Number(*v)));
                                            }
                                            if let Some(v) = circ {
                                                entries.push(("famousCopyWalletCircPct".into(), JsVal::Number(*v)));
                                            }
                                            if let Some(v) = any {
                                                entries.push(("sinceLastFamousAnyBuySec".into(), JsVal::Number(*v)));
                                            }
                                            if let Some(v) = peak {
                                                entries.push(("peakProfitPct".into(), JsVal::Number(*v)));
                                            }
                                            if let Some(v) = c5 {
                                                entries.push(("chg5Pct".into(), JsVal::Number(*v)));
                                            }
                                            let f = JsVal::object_from(entries);
                                            let r = parity_same(&cfg, &f, &JsVal::Null);
                                            frames += 1;
                                            if !r.same {
                                                mismatches += 1;
                                            }
                                            if r.legacy_blocked {
                                                blocked += 1;
                                                if let Some(rule) = r.legacy_rule {
                                                    let s = rule.to_string();
                                                    if !rules_seen.contains(&s) {
                                                        rules_seen.push(s);
                                                    }
                                                }
                                            }
                                            parts.push(format!(
                                                "{}:{}:{}:{}",
                                                if r.legacy_blocked { 1 } else { 0 },
                                                r.legacy_rule.unwrap_or(""),
                                                if r.pass { 1 } else { 0 },
                                                r.rule.unwrap_or("")
                                            ));
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(jobj(vec![
                ("mode", Value::String("grid".into())),
                ("frames", jnum(frames as f64)),
                ("mismatches", jnum(mismatches as f64)),
                ("blockedCount", jnum(blocked as f64)),
                ("rulesSeen", rules_seen_output(&rules_seen)),
                (
                    "digest",
                    Value::String(sha256_hex(parts.join("\n").as_bytes())),
                ),
                (
                    "config",
                    Value::String("enabled+explicit machineHold enabled (normalized)".into()),
                ),
            ]))
        }
        "fuzz" => {
            let seed = prop_or(i, "seed", JsVal::Number(20261129.0));
            let seed_n = to_num(&seed) as u32;
            let n_raw = prop_or(i, "n", JsVal::Number(400000.0));
            let n = to_num(&n_raw) as usize;
            let mut rnd = mulberry32(seed_n);
            let cfgs_list: Vec<JsVal> = cfgs.values().cloned().collect();
            let legs_list: Vec<JsVal> = legs.values().cloned().collect();
            let mut mismatches = 0usize;
            let mut blocked = 0usize;
            let mut rules_seen: Vec<String> = Vec::new();
            let mut parts: Vec<String> = Vec::with_capacity(n);
            for _ in 0..n {
                let ci = (rnd() * cfgs_list.len() as f64).floor() as usize;
                let li = (rnd() * legs_list.len() as f64).floor() as usize;
                let cfg = &cfgs_list[ci];
                let leg = &legs_list[li];
                let f = parity_random_frame(&mut rnd);
                let r = parity_same(cfg, &f, leg);
                if !r.same {
                    mismatches += 1;
                }
                if r.legacy_blocked {
                    blocked += 1;
                    if let Some(rule) = r.legacy_rule {
                        let s = rule.to_string();
                        if !rules_seen.contains(&s) {
                            rules_seen.push(s);
                        }
                    }
                }
                parts.push(format!(
                    "{}:{}:{}:{}",
                    if r.legacy_blocked { 1 } else { 0 },
                    r.legacy_rule.unwrap_or(""),
                    if r.pass { 1 } else { 0 },
                    r.rule.unwrap_or("")
                ));
            }
            Ok(jobj(vec![
                ("mode", Value::String("fuzz".into())),
                ("seed", jnum(seed_n as f64)),
                ("n", jnum(n as f64)),
                ("mismatches", jnum(mismatches as f64)),
                ("blockedCount", jnum(blocked as f64)),
                ("rulesSeen", rules_seen_output(&rules_seen)),
                (
                    "digest",
                    Value::String(sha256_hex(parts.join("\n").as_bytes())),
                ),
                ("prng", Value::String("mulberry32".into())),
                ("pools", Value::String("PARITY_POOLS".into())),
                ("configVariants", jnum(cfgs_list.len() as f64)),
                ("legVariants", jnum(legs_list.len() as f64)),
            ]))
        }
        other => Err(OpErr::Error(format!(
            "harness: 未知 legacyParity mode {}",
            other
        ))),
    }
}

fn json_stringify_option(v: &JsVal) -> Option<String> {
    if matches!(v, JsVal::Undefined) {
        None
    } else {
        Some(v.js_json_stringify())
    }
}

fn run_decide_invariants(i: &JsVal, _input_raw: &Value) -> Result<Value, OpErr> {
    let seed_v = prop_or(i, "seed", JsVal::Number(1129.0));
    let n_v = prop_or(i, "n", JsVal::Number(30000.0));
    let seed = to_num(&seed_v) as u32;
    let n = to_num(&n_v) as usize;
    let mut rnd = mulberry32(seed);
    let dims = ["famousHold", "smartHold", "machineHold", "recoveryHold"];
    let caps: [Option<f64>; 8] = [
        None,
        Some(5.0),
        Some(7.0),
        Some(8.1),
        Some(10.0),
        Some(13.39),
        Some(13.4),
        Some(27.0),
    ];
    let act30: [Option<f64>; 6] = [None, Some(0.0), Some(0.4899), Some(0.49), Some(1.0), Some(3.0)];
    let pps = [-9.99, -5.0, -1.0, -10.0, -10.01, -15.0];
    let det_legs = vec![
        obj(vec![
            ("id", JsVal::str("wz-det")),
            ("sellKind", JsVal::str("detection")),
            ("passGate", JsVal::str("weak_zhuang")),
            ("condition", JsVal::str("realHoldDuration >= 60")),
        ]),
        obj(vec![
            ("id", JsVal::str("wz-det-other")),
            ("sellKind", JsVal::str("detection")),
            ("passGate", JsVal::str("other_form")),
            ("condition", JsVal::str("realHoldDuration >= 60")),
        ]),
    ];
    let legs = vec![
        JsVal::Null,
        obj(vec![("id", JsVal::str("p7")), ("condition", JsVal::str("profitPercent > 100"))]),
        obj(vec![("id", JsVal::str("stall")), ("condition", JsVal::str(STALL_TXT))]),
        obj(vec![("id", JsVal::str("fall")), ("condition", JsVal::str(FALL_TXT))]),
        obj(vec![
            ("id", JsVal::str("spike")),
            ("conditionText", JsVal::str("chg5Pct >= 30 AND profitPercent >= 20")),
        ]),
        obj(vec![
            ("id", JsVal::str("spike-down")),
            (
                "conditionText",
                JsVal::str("profitPercent > 100 AND chg5Pct < 0 AND chg30Pct < 0"),
            ),
        ]),
    ];
    let sq_legs = vec![
        obj(vec![("mode", JsVal::str("filter"))]),
        obj(vec![
            ("mode", JsVal::str("extend")),
            ("extendIdleSec", JsVal::Number(120.0)),
        ]),
        obj(vec![
            ("mode", JsVal::str("extend")),
            ("extendIdleSec", JsVal::Number(90.0)),
        ]),
        obj(vec![
            ("lowActBnb30s", JsVal::Number(1.0)),
            ("maxDrawdownPct", JsVal::Number(5.0)),
        ]),
    ];
    let ah_legs = vec![
        obj(vec![
            ("minActBnb30s", JsVal::Number(0.49)),
            ("maxLossPct", JsVal::Number(10.0)),
        ]),
        obj(vec![
            ("minActBnb30s", JsVal::Number(0.99)),
            ("maxLossPct", JsVal::Number(5.0)),
        ]),
        obj(vec![("maxLossPct", JsVal::Number(20.0))]),
        obj(vec![("minActBnb30s", JsVal::Number(0.3))]),
    ];
    let cfg = normalize_ok(obj(vec![
        ("enabled", JsVal::Bool(true)),
        ("machineHold", obj(vec![("enabled", JsVal::Bool(true))])),
    ]));
    let mut inv_fail = 0usize;
    let mut checked_blocked = 0usize;
    let mut hit_drift = 0usize;
    let mut parts: Vec<String> = Vec::with_capacity(n);
    let spike_leg = &legs[4];
    let spk_down_leg = &legs[5];
    let mk_policy = |rnd: &mut dyn FnMut() -> f64| -> JsVal {
        let mut entries: Vec<(String, JsVal)> = Vec::new();
        for d in dims.iter() {
            if rnd() < 0.4 {
                entries.push(((*d).to_string(), JsVal::str("skip")));
            }
        }
        if rnd() < 0.4 {
            entries.push(("stallQuietHold".into(), JsVal::str("skip")));
        } else if rnd() < 0.5 {
            let idx = (rnd() * sq_legs.len() as f64).floor() as usize;
            entries.push(("stallQuietHold".into(), sq_legs[idx].clone()));
        }
        if rnd() < 0.4 {
            entries.push(("activityHold".into(), JsVal::str("skip")));
        } else if rnd() < 0.6 {
            let idx = (rnd() * ah_legs.len() as f64).floor() as usize;
            entries.push(("activityHold".into(), ah_legs[idx].clone()));
        }
        if rnd() < 0.5 {
            let v = if rnd() < 0.6 { "active" } else { "skip" };
            entries.push(("spikeExempt".into(), JsVal::str(v)));
        }
        JsVal::object_from(entries)
    };
    for idx in 0..n {
        let mut leg = if rnd() < 0.2 {
            let i2 = (rnd() * det_legs.len() as f64).floor() as usize;
            det_legs[i2].clone()
        } else {
            let i2 = (rnd() * legs.len() as f64).floor() as usize;
            legs[i2].clone()
        };
        let mut f_entries: Vec<(String, JsVal)> = Vec::new();
        // parityRandomFrame inline (yields JsVal object)
        let f0 = parity_random_frame(&mut rnd);
        if let JsVal::Object(es) = &f0 {
            f_entries.extend(es.iter().cloned());
        }
        if rnd() < 0.2 {
            leg = if rnd() < 0.7 {
                spike_leg.clone()
            } else {
                spk_down_leg.clone()
            };
        }
        let wzv = [None, Some(0.0), Some(1.0)][(rnd() * 3.0).floor() as usize];
        if let Some(v) = wzv {
            set_entry(&mut f_entries, "entryWeakZhuangShape", JsVal::Number(v));
        }
        let cap = caps[(rnd() * caps.len() as f64).floor() as usize];
        if let Some(v) = cap {
            set_entry(&mut f_entries, "marketCap", JsVal::Number(v));
        }
        let a30 = act30[(rnd() * act30.len() as f64).floor() as usize];
        if let Some(v) = a30 {
            set_entry(&mut f_entries, "actTotalBnb30s", JsVal::Number(v));
        }
        if rnd() < 0.3 {
            let p = pps[(rnd() * pps.len() as f64).floor() as usize];
            set_entry(&mut f_entries, "profitPercent", JsVal::Number(p));
        }
        let f = JsVal::object_from(f_entries);
        let p1 = mk_policy(&mut rnd);
        let p2 = mk_policy(&mut rnd);
        let d1 = decide_sell_gate_layer(Some(&cfg), Some(&f), Some(&leg), Some(&p1));
        let d2 = decide_sell_gate_layer(Some(&cfg), Some(&f), Some(&leg), Some(&p2));
        let mut good = d1.pass == !d1.rows.iter().any(|r| r.blocked) && d1.rows.len() == 7;
        if good {
            for (k, r) in d1.rows.iter().enumerate() {
                if r.id != richer_analysis::sell_gate_layer::SELL_GATE_CHAIN[k] {
                    good = false;
                    break;
                }
                let ok_blocked = if r.kind == "pass" {
                    r.blocked == (r.activated && !r.hit)
                } else {
                    r.blocked == (r.hit && r.activated)
                };
                if !ok_blocked {
                    good = false;
                    break;
                }
                if r.exempt.js_truthy() && r.hit {
                    good = false;
                    break;
                }
            }
        }
        if good {
            let rule_id = d1.rows.iter().find(|r| r.blocked).map(|r| r.id);
            if d1.rule != rule_id {
                good = false;
            }
        }
        if good {
            let s = d1.summary;
            if s.total != 7
                || s.blocked != d1.rows.iter().filter(|r| r.blocked).count()
                || s.activated != d1.rows.iter().filter(|r| r.activated).count()
                || s.hit != d1.rows.iter().filter(|r| r.hit).count()
                || s.exempt != d1.rows.iter().filter(|r| r.exempt.js_truthy()).count()
            {
                good = false;
            }
        }
        if good {
            let p1_quiet = json_stringify_option(&prop(&p1, "stallQuietHold"));
            let p2_quiet = json_stringify_option(&prop(&p2, "stallQuietHold"));
            let p1_act = json_stringify_option(&prop(&p1, "activityHold"));
            let p2_act = json_stringify_option(&prop(&p2, "activityHold"));
            let p1_spike = prop(&p1, "spikeExempt");
            let p2_spike = prop(&p2, "spikeExempt");
            for (k, r1) in d1.rows.iter().enumerate() {
                if r1.hit == d2.rows[k].hit {
                    continue;
                }
                let allowed = (k == 5 && p1_quiet != p2_quiet)
                    || (k == 6 && p1_act != p2_act)
                    || ((1..=3).contains(&k) && !strict_eq(&p1_spike, &p2_spike));
                if !allowed {
                    good = false;
                }
            }
        }
        if !good {
            inv_fail += 1;
        }
        if d1.rows.iter().any(|r| r.blocked) {
            checked_blocked += 1;
        }
        if idx % 97 == 0 {
            let j = judge_sell_gate_layer(Some(&cfg), Some(&f), Some(&leg), None, None);
            let pt = classify_sell_point_type_core(&f, &JsVal::Null, &JsVal::Null);
            let pol = if pt.js_truthy() {
                prop(&pt, "policy")
            } else {
                JsVal::Null
            };
            let dd = decide_sell_gate_layer(Some(&cfg), Some(&f), Some(&leg), Some(&pol));
            if j.gate_layer.js_truthy() {
                if let JsVal::Array(rows) = prop(&j.gate_layer, "rows") {
                    for (k, r) in rows.iter().enumerate() {
                        if k < dd.rows.len() {
                            let jhit = matches!(prop(r, "hit"), JsVal::Bool(true));
                            if jhit != dd.rows[k].hit {
                                hit_drift += 1;
                                break;
                            }
                        }
                    }
                }
            }
        }
        let bits: String = d1
            .rows
            .iter()
            .map(|r| if r.blocked { '1' } else { '0' })
            .collect();
        parts.push(format!("{}|{}", bits, d1.rule.unwrap_or("")));
    }
    Ok(jobj(vec![
        ("seed", jnum(seed as f64)),
        ("n", jnum(n as f64)),
        ("invariantFailures", jnum(inv_fail as f64)),
        ("checkedBlocked", jnum(checked_blocked as f64)),
        ("hitDrift", jnum(hit_drift as f64)),
        (
            "digest",
            Value::String(sha256_hex(parts.join("\n").as_bytes())),
        ),
    ]))
}

fn set_entry(entries: &mut Vec<(String, JsVal)>, k: &str, v: JsVal) {
    if let Some(pos) = entries.iter().position(|(ek, _)| ek == k) {
        entries[pos].1 = v;
    } else {
        entries.push((k.to_string(), v));
    }
}
