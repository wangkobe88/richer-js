//! M3 cheat-analysis JS oracle fixtures parity (pure modules stage).
//! Loads `rust/fixtures/analysis/cheat/*.json` and replays ops through the
//! pure Rust implementations; jsOnly ops are asserted explicitly.

use std::fs;
use std::path::PathBuf;

use richer_analysis::cheat_grade::{
    cheat_level_scores_jsval, cheat_level_scores_map, grade_observation,
    levels_from_observation, score_level, strongbacker_shape_hit,
    CHEAT_GRADE_RULES_VERSION, CHEAT_RULESET_IDS, MAIN_IDS,
    STRONGBACKER_BURST_WAVE_BUY_BNB_MIN, STRONGBACKER_RULE_VERSION,
    STRONGBACKER_SAME_AMOUNT_WALLET_PCT_MAX, STRONGBACKER_TOP2_HOLD_SUPPLY_PCT_MIN,
};
use richer_analysis::cheat_result_mapper::{
    anchor_num, anchor_pct, build_observation, read_activity_level, read_stall_burst,
    read_phenomenon, ACTIVITY_LEVELS, BUNDLED_LEVELS, EXT_PHENOMENON_IDS,
    LEVEL_ORDER_KEYS, PHENOMENON_IDS, STALL_BURST_LEGACY_LEVELS, STALL_BURST_LEVELS,
};
use richer_analysis::cheat_shadow_judge::{
    judge_code_levels, judge_insider_level, judge_wash_pair_level,
    INSIDER_LEVEL_PCT_MODERATE, INSIDER_LEVEL_PCT_STRONG, INSIDER_NETWORK_MIN_WALLETS,
    INSIDER_SOLO_VOLUME_PCT_EXEMPT, LEVEL_BUCKETS, WASH_LEVEL_MAX_COUNT_NONE,
    WASH_LEVEL_MIN_COUNT_MODERATE, WASH_LEVEL_MIN_COUNT_WEAK, WASH_LEVEL_SELL_PCT_MODERATE,
    WASH_LEVEL_SELL_PCT_STRONG, WASH_LEVEL_SELL_PCT_WEAK,
};
use richer_analysis::cheat_snapshot::{
    aggregate_wallets, compute_derived, constant_value, count_pump_dumps,
    is_router_wallet, load_famous_roster, try_build_snapshot_from_rows, wallet_of,
    ALL_CONSTANT_NAMES, EXPORTED_CONSTANT_NAMES,
};
use richer_analysis::cheat_state_builder::{
    build_cheat_state, fmt_bnb, fmt_bnb_fine, fmt_dt, fmt_price, short_wallet, MAX_STATE_CHARS,
    TICK_HEAD_KEEP, TICK_SHOW_MAX, WALLET_SHOW_MAX,
};
use richer_analysis::engine_contract::JsThrowError;
use richer_analysis::jsutil::{decode_fixture, jval, prop};
use richer_core::compare::{compare_json, CompareOptions};
use richer_strategy::JsVal;
use serde_json::{json, Value};

#[path = "support/cheat_fa_projection_reference.rs"]
mod cheat_fa_projection_reference;
#[path = "support/cheat_service_ops.rs"]
mod cheat_service_ops;

fn fixtures_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/analysis/cheat")
}

fn dec(v: &Value) -> JsVal {
    decode_fixture(v).unwrap_or(JsVal::Undefined)
}

fn opt_key(input: &Value, key: &str) -> JsVal {
    match input.get(key) {
        Some(v) => dec(v),
        None => JsVal::Undefined,
    }
}

fn throw_val(e: &JsThrowError) -> Value {
    json!({"$jsThrow": {"name": e.name, "message": e.message}})
}

fn prop_keys(v: &JsVal) -> Value {
    Value::Array(match v {
        JsVal::Object(es) => es.iter().map(|(k, _)| Value::String(k.clone())).collect(),
        _ => Vec::new(),
    })
}

fn has_own(v: &JsVal, key: &str) -> bool {
    matches!(v, JsVal::Object(es) if es.iter().any(|(k, _)| k == key))
}

fn build_opts(input: &Value) -> JsVal {
    let opts_in = match input.get("options") {
        Some(v) => v,
        None => return JsVal::object(),
    };
    if opts_in.is_null() {
        return JsVal::object();
    }
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    let obj = opts_in.as_object();
    let Some(obj) = obj else { return JsVal::object() };
    if let Some(v) = obj.get("capped") {
        entries.push(("capped".to_string(), dec(v)));
    }
    if let Some(v) = obj.get("anchorTickCount") {
        entries.push(("anchorTickCount".to_string(), dec(v)));
    }
    if let Some(v) = obj.get("famousRoster") {
        entries.push(("famousRoster".to_string(), dec(v)));
    }
    JsVal::object_from(entries)
}

fn run_snapshot_build(input: &Value) -> Value {
    let rows = opt_key(input, "rows");
    let meta = opt_key(input, "tokenMeta");
    let options = build_opts(input);
    match try_build_snapshot_from_rows(&rows, &meta, &options) {
        Ok(v) => jval(&v),
        Err(e) => throw_val(&e),
    }
}

fn build_snap_value(input: &Value) -> JsVal {
    let rows = opt_key(input, "rows");
    let meta = opt_key(input, "tokenMeta");
    let options = build_opts(input);
    try_build_snapshot_from_rows(&rows, &meta, &options).unwrap_or(JsVal::Undefined)
}

fn run_op(op: &str, input: &Value) -> Result<Value, JsThrowError> {
    match op {
        "snapshot.constants" => {
            let export_keys: Vec<Value> = [
                "buildSnapshotFromRows",
                "computeDerived",
                "aggregateWallets",
                "walletOf",
                "isRouterWallet",
                "countPumpDumps",
                "loadFamousRoster",
            ]
            .iter()
            .map(|s| Value::String((*s).to_string()))
            .chain(EXPORTED_CONSTANT_NAMES.iter().map(|s| Value::String((*s).to_string())))
            .collect();
            let export_types: serde_json::Map<String, Value> = export_keys
                .iter()
                .map(|k| {
                    let ks = k.as_str().unwrap_or("");
                    let t = if EXPORTED_CONSTANT_NAMES.contains(&ks) {
                        "number"
                    } else {
                        "function"
                    };
                    (ks.to_string(), Value::String(t.to_string()))
                })
                .collect();
            let mut constants = serde_json::Map::new();
            for k in ALL_CONSTANT_NAMES.iter() {
                if let Some(v) = constant_value(k) {
                    constants.insert((*k).to_string(), Value::from(v));
                }
            }
            Ok(json!({
                "exportKeys": export_keys,
                "exportTypes": export_types,
                "exportedConstCount": EXPORTED_CONSTANT_NAMES.len(),
                "constants": constants,
                "constantOrder": ALL_CONSTANT_NAMES.to_vec(),
            }))
        }
        "snapshot.walletOf" => Ok(jval(&wallet_of(&opt_key(input, "row")))),
        "snapshot.isRouterWallet" => Ok(Value::Bool(is_router_wallet(&opt_key(input, "wallet")))),
        "snapshot.loadFamousRoster" => match load_famous_roster() {
            None => Ok(Value::Null),
            Some(list) => {
                let set: Vec<Value> = list.iter().map(|s| Value::String(s.clone())).collect();
                Ok(json!({
                    "size": list.len(),
                    "isSet": true,
                    "set": {"$jsSet": set},
                    "first3": list.iter().take(3).cloned().collect::<Vec<_>>(),
                }))
            }
        },
        "snapshot.aggregateWallets" => Ok(jval(&aggregate_wallets(
            &opt_key(input, "ticks"),
            &opt_key(input, "tokenMeta"),
        ))),
        "snapshot.build" => Ok(run_snapshot_build(input)),
        "snapshot.buildDerived" => {
            let snap = build_snap_value(input);
            Ok(jval(&prop(&snap, "derived")))
        }
        "snapshot.keyOrders" => {
            let snap = build_snap_value(input);
            let ticks = prop(&snap, "ticks");
            let wallets = prop(&snap, "wallets");
            let tick_keys = match &ticks {
                JsVal::Array(a) if !a.is_empty() => prop_keys(&a[0]),
                _ => Value::Null,
            };
            let wallet_keys = match &wallets {
                JsVal::Array(a) if !a.is_empty() => prop_keys(&a[0]),
                _ => Value::Null,
            };
            let derived = prop(&snap, "derived");
            let derived_keys = prop_keys(&derived);
            let derived_count = match &derived_keys {
                Value::Array(a) => a.len(),
                _ => 0,
            };
            Ok(json!({
                "snapshotKeys": prop_keys(&snap),
                "anchorKeys": prop_keys(&prop(&snap, "anchor")),
                "derivedKeys": derived_keys,
                "derivedCount": derived_count,
                "tickKeys": tick_keys,
                "walletKeys": wallet_keys,
                "tokenMetaKeys": prop_keys(&prop(&snap, "tokenMeta")),
            }))
        }
        "snapshot.computeDerived" => {
            let ticks = opt_key(input, "ticks");
            let token_meta = opt_key(input, "tokenMeta");
            let wallets = opt_key(input, "wallets");
            let anchor_tick_count = match input.get("anchorTickCount") {
                Some(v) => dec(v),
                None => JsVal::Number(match &ticks {
                    JsVal::Array(a) => a.len() as f64,
                    _ => 0.0,
                }),
            };
            let snap = JsVal::object_pairs([
                ("tokenMeta", token_meta),
                ("anchor", JsVal::object_pairs([("tickCount", anchor_tick_count)])),
                ("capped", JsVal::Bool(false)),
                ("dtBase", JsVal::str("created")),
                ("ticks", ticks),
                ("wallets", wallets),
                ("derived", JsVal::Null),
            ]);
            let roster = match input.get("famousRoster") {
                None => JsVal::Undefined,
                Some(Value::Null) => JsVal::Null,
                Some(v) => dec(v),
            };
            Ok(jval(&compute_derived(&snap, &roster)))
        }
        "snapshot.countPumpDumps" => Ok(jval(&count_pump_dumps(
            &opt_key(input, "prices"),
            &opt_key(input, "opts"),
        ))),
        "snapshot.pickDerived" => {
            let snap = build_snap_value(input);
            let derived = prop(&snap, "derived");
            let keys = match input.get("keys") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            let mut entries: Vec<(String, JsVal)> = Vec::new();
            for k in keys {
                let ks = k.as_str().unwrap_or("").to_string();
                entries.push((ks.clone(), prop(&derived, &ks)));
            }
            Ok(jval(&JsVal::object_from(entries)))
        }
        "snapshot.routerEntryBoundary" => {
            // harness router15Rows(): 15 buys, first 3 via ROUTER_B (sender null)
            let mut rows: Vec<Value> = Vec::new();
            for i in 0..15 {
                let (trader, sender): (&str, Option<&str>) = if i < 3 {
                    ("0x9689992f5b5c09447f15906d8d11214944488341", None)
                } else {
                    ("0xaaaa000000000000000000000000000000000001", Some("0xaaaa000000000000000000000000000000000001"))
                };
                rows.push(json!({
                    "block_time": format!("2026-10-30T00:00:{:02}.000Z", 10 + i),
                    "block_number": 100 + i,
                    "log_index": 1,
                    "trade_type": "buy",
                    "bnb_amount": 0.1,
                    "price_bnb": 1e-9,
                    "price_outlier": false,
                    "trader_address": trader,
                    "sender_address": sender,
                    "token_amount": null,
                    "quote_token": null,
                }));
            }
            let rows_val = JsVal::from_json_value(&Value::Array(rows.clone()));
            let rows14_val = JsVal::from_json_value(&Value::Array(rows[1..].to_vec()));
            let meta = dec(&json!({
                "address": "0xdead", "symbol": "T", "name": "T", "platform": "flap",
                "quoteToken": null, "createdAt": "2026-10-30T00:00:00.000Z", "creatorAddress": null
            }));
            let opts = JsVal::object();
            let d15 = prop(&try_build_snapshot_from_rows(&rows_val, &meta, &opts).map_err(|e| e)?, "derived");
            let d14 = prop(&try_build_snapshot_from_rows(&rows14_val, &meta, &opts).map_err(|e| e)?, "derived");
            let pick = |d: &JsVal| {
                json!({
                    "routerEntryBuyPct": jval(&prop(d, "routerEntryBuyPct")),
                    "routerBuyN": jval(&prop(d, "routerBuyN")),
                    "buyN": jval(&prop(d, "buyN")),
                })
            };
            Ok(json!({"d15": pick(&d15), "d14": pick(&d14)}))
        }
        "state.constants" => Ok(json!({
            "exportKeys": ["buildCheatState", "MAX_STATE_CHARS"],
            "constants": {
                "MAX_STATE_CHARS": MAX_STATE_CHARS,
                "TICK_SHOW_MAX": TICK_SHOW_MAX,
                "TICK_HEAD_KEEP": TICK_HEAD_KEEP,
                "WALLET_SHOW_MAX": WALLET_SHOW_MAX,
            },
            "fmtNames": ["fmtBnb", "fmtBnbFine", "fmtPrice", "shortWallet", "fmtDt"],
        })),
        "state.fmtTable" => {
            let cases = match input.get("cases") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            let mut out: Vec<Value> = Vec::new();
            for c in cases.iter() {
                let fname = c.get("fn").and_then(|v| v.as_str()).unwrap_or("");
                let val = dec(c.get("value").unwrap_or(&Value::Null));
                let s = match fname {
                    "fmtBnb" => fmt_bnb(&val)?,
                    "fmtBnbFine" => fmt_bnb_fine(&val)?,
                    "fmtPrice" => fmt_price(&val)?,
                    "shortWallet" => short_wallet(&val),
                    "fmtDt" => fmt_dt(&val),
                    _ => String::new(),
                };
                out.push(Value::String(s));
            }
            Ok(Value::Array(out))
        }
        "state.build" => {
            let snap = build_snap_value(input);
            Ok(jval(&build_cheat_state(&snap)?))
        }
        "state.buildSnapshot" => {
            let snap = opt_key(input, "snapshot");
            Ok(jval(&build_cheat_state(&snap)?))
        }
        "state.fmtSingle" => {
            let fname = input.get("fn").and_then(|v| v.as_str()).unwrap_or("");
            let val = dec(input.get("value").unwrap_or(&Value::Null));
            let s = match fname {
                "fmtBnb" => fmt_bnb(&val)?,
                "fmtBnbFine" => fmt_bnb_fine(&val)?,
                "fmtPrice" => fmt_price(&val)?,
                "shortWallet" => short_wallet(&val),
                "fmtDt" => fmt_dt(&val),
                other => return Err(JsThrowError::error(format!("unknown fmt {}", other))),
            };
            Ok(Value::String(s))
        }
        "mapper.constants" => Ok(json!({
            "exportKeys": ["buildObservation", "PHENOMENON_IDS", "EXT_PHENOMENON_IDS", "LEVEL_ORDER",
                "ACTIVITY_LEVELS", "BUNDLED_LEVELS", "STALL_BURST_LEVELS", "readActivityLevel",
                "readStallBurst", "readPhenomenon"],
            "PHENOMENON_IDS": PHENOMENON_IDS,
            "EXT_PHENOMENON_IDS": EXT_PHENOMENON_IDS,
            "LEVEL_ORDER": LEVEL_ORDER_KEYS.iter().map(|(k, v)| ((*k).to_string(), json!(v))).collect::<serde_json::Map<String, Value>>(),
            "ACTIVITY_LEVELS": ACTIVITY_LEVELS,
            "BUNDLED_LEVELS": BUNDLED_LEVELS,
            "STALL_BURST_LEVELS": STALL_BURST_LEVELS,
            "STALL_BURST_LEGACY_LEVELS": STALL_BURST_LEGACY_LEVELS,
        })),
        "mapper.buildObservation" => {
            let answers = opt_key(input, "answers");
            let anchors = match input.get("anchors") {
                Some(v) => dec(v),
                None => JsVal::Null,
            };
            build_observation(&answers, &anchors).map(|v| jval(&v)).map_err(|e| e)
        }
        "mapper.keyOrders" => {
            let answers = opt_key(input, "answers");
            let anchors = match input.get("anchors") {
                Some(v) => dec(v),
                None => JsVal::Null,
            };
            let obs = build_observation(&answers, &anchors)?;
            let an = prop(&obs, "anchors");
            let an_keys = prop_keys(&an);
            let an_count = match &an_keys {
                Value::Array(a) => a.len(),
                _ => 0,
            };
            Ok(json!({
                "topKeys": prop_keys(&obs),
                "phenomenaKeys": prop_keys(&prop(&obs, "phenomena")),
                "extLevelsKeys": prop_keys(&prop(&obs, "extLevels")),
                "anchorsKeys": an_keys,
                "anchorsCount": an_count,
            }))
        }
        "mapper.readActivityLevel" => read_activity_level(&opt_key(input, "answers")).map(|v| jval(&v)),
        "mapper.readStallBurst" => read_stall_burst(&opt_key(input, "answers")).map(|v| jval(&v)),
        "mapper.readPhenomenon" => {
            let id = input.get("id").and_then(|v| v.as_str()).unwrap_or("");
            read_phenomenon(&opt_key(input, "answers"), id).map(|v| jval(&v))
        }
        "mapper.anchorHelpers" => {
            let anchors = opt_key(input, "anchors");
            let mut out = serde_json::Map::new();
            if let JsVal::Object(entries) = &anchors {
                for (k, _) in entries.iter() {
                    out.insert(
                        k.clone(),
                        json!({
                            "pct": jval(&anchor_pct(&anchors, k)),
                            "num": jval(&anchor_num(&anchors, k)),
                        }),
                    );
                }
            }
            Ok(Value::Object(out))
        }
        "grade.constants" => Ok(json!({
            "exportKeys": ["gradeObservation", "CHEAT_GRADE_RULES_VERSION", "CHEAT_RULESET_IDS",
                "MAIN_IDS", "CHEAT_LEVEL_SCORES", "scoreLevel", "levelsFromObservation",
                "strongbackerShapeHit", "STRONGBACKER_RULE", "STRONGBACKER_RULE_VERSION"],
            "CHEAT_GRADE_RULES_VERSION": CHEAT_GRADE_RULES_VERSION,
            "CHEAT_RULESET_IDS": CHEAT_RULESET_IDS,
            "MAIN_IDS": MAIN_IDS,
            "CHEAT_LEVEL_SCORES": jval(&cheat_level_scores_jsval()),
            "STRONGBACKER_RULE_VERSION": STRONGBACKER_RULE_VERSION,
            "STRONGBACKER_RULE": {
                "burstWaveBuyBnbMin": STRONGBACKER_BURST_WAVE_BUY_BNB_MIN,
                "top2HoldSupplyPctMin": STRONGBACKER_TOP2_HOLD_SUPPLY_PCT_MIN,
                "sameAmountWalletPctMax": STRONGBACKER_SAME_AMOUNT_WALLET_PCT_MAX,
            },
        })),
        "grade.scoreLevel" => {
            let map_val = opt_key(input, "map");
            let map = match &map_val {
                JsVal::String(s) => cheat_level_scores_map(s).unwrap_or(JsVal::object()),
                other => other.clone(),
            };
            let value = opt_key(input, "value");
            Ok(jval(&score_level(&map, &value)))
        }
        "grade.gradeObservation" => {
            let obs = opt_key(input, "observation");
            let extras = match input.get("extras") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            grade_observation(&obs, &extras).map(|v| jval(&v))
        }
        "grade.levelsFromObservation" => {
            let obs = opt_key(input, "observation");
            let extras = match input.get("extras") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            Ok(jval(&levels_from_observation(&obs, &extras)))
        }
        "grade.levelsShapes" => {
            let obs = opt_key(input, "observation");
            let extras = match input.get("extras") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            let r = levels_from_observation(&obs, &extras);
            let levels = prop(&r, "levels");
            let buckets = prop(&r, "buckets");
            let anchors = prop(&r, "anchors");
            let proc_keys: Vec<String> = input
                .get("probeKeys")
                .and_then(|v| v.as_array())
                .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
                .unwrap_or_default();
            let mut in_checks = serde_json::Map::new();
            for k in proc_keys {
                in_checks.insert(k.clone(), Value::Bool(has_own(&anchors, &k)));
            }
            let an_keys = prop_keys(&anchors);
            let an_count = match &an_keys {
                Value::Array(a) => a.len(),
                _ => 0,
            };
            Ok(json!({
                "levels": jval(&levels),
                "buckets": jval(&buckets),
                "anchors": jval(&anchors),
                "levelsKeys": prop_keys(&levels),
                "bucketsKeys": prop_keys(&buckets),
                "anchorsKeys": an_keys,
                "anchorsCount": an_count,
                "inChecks": in_checks,
            }))
        }
        "grade.strongbackerShapeHit" => {
            Ok(Value::Bool(strongbacker_shape_hit(&opt_key(input, "derived"))))
        }
        "grade.golden42Case" => {
            let obs = opt_key(input, "observation");
            let extras = match input.get("extras") {
                Some(v) => dec(v),
                None => JsVal::object(),
            };
            let got = grade_observation(&obs, &extras)?;
            Ok(json!({
                "caseId": input.get("caseId").cloned().unwrap_or(Value::Null),
                "expect": input.get("expect").cloned().unwrap_or(Value::Null),
                "got": jval(&got),
            }))
        }
        "grade.golden42Summary" => {
            let cases = match input.get("cases") {
                Some(Value::Array(a)) => a.clone(),
                _ => Vec::new(),
            };
            let mut agree = 0i64;
            let mut diffs: Vec<Value> = Vec::new();
            let mut dist = serde_json::Map::new();
            let mut ruleset_agree: Vec<(&str, i64)> =
                CHEAT_RULESET_IDS.iter().map(|r| (*r, 0)).collect();
            for c in cases.iter() {
                let obs = dec(c.get("observation").unwrap_or(&Value::Null));
                let extras = dec(c.get("extras").unwrap_or(&json!({})));
                let r = grade_observation(&obs, &extras)?;
                let grade = prop(&r, "grade").js_to_string();
                let expect = c.get("expect").and_then(|v| v.as_str()).unwrap_or("");
                *dist.entry(expect.to_string()).or_insert(Value::from(0i64)) =
                    Value::from(dist.get(expect).and_then(|v| v.as_i64()).unwrap_or(0) + 1);
                if grade == expect {
                    agree += 1;
                } else {
                    diffs.push(json!({"caseId": c.get("caseId").cloned().unwrap_or(Value::Null), "expect": expect, "got": grade}));
                }
                for (rs, count) in ruleset_agree.iter_mut() {
                    let mut ex_entries: Vec<(String, JsVal)> = Vec::new();
                    if let JsVal::Object(es) = &extras {
                        for (k, v) in es.iter() {
                            ex_entries.push((k.clone(), v.clone()));
                        }
                    }
                    if let Some(slot) = ex_entries.iter_mut().find(|(k, _)| k == "ruleset") {
                        slot.1 = JsVal::str(*rs);
                    } else {
                        ex_entries.push(("ruleset".to_string(), JsVal::str(*rs)));
                    }
                    let rr = grade_observation(&obs, &JsVal::object_from(ex_entries))?;
                    if prop(&rr, "grade").js_to_string() == expect {
                        *count += 1;
                    }
                }
            }
            let ra: serde_json::Map<String, Value> = ruleset_agree
                .into_iter()
                .map(|(k, v)| (k.to_string(), Value::from(v)))
                .collect();
            Ok(json!({
                "total": cases.len(),
                "agree": agree,
                "diffs": diffs,
                "expectDist": dist,
                "rulesetAgree": ra,
            }))
        }
        "shadow.constants" => Ok(json!({
            "exportKeys": ["judgeWashPairLevel", "judgeInsiderLevel", "judgeCodeLevels",
                "WASH_LEVEL_SELL_PCT_WEAK", "WASH_LEVEL_SELL_PCT_MODERATE", "WASH_LEVEL_SELL_PCT_STRONG",
                "WASH_LEVEL_MIN_COUNT_WEAK", "WASH_LEVEL_MIN_COUNT_MODERATE", "WASH_LEVEL_MAX_COUNT_NONE",
                "INSIDER_LEVEL_PCT_MODERATE", "INSIDER_LEVEL_PCT_STRONG",
                "INSIDER_SOLO_VOLUME_PCT_EXEMPT", "INSIDER_NETWORK_MIN_WALLETS", "LEVEL_BUCKETS"],
            "WASH_LEVEL_SELL_PCT_WEAK": WASH_LEVEL_SELL_PCT_WEAK,
            "WASH_LEVEL_SELL_PCT_MODERATE": WASH_LEVEL_SELL_PCT_MODERATE,
            "WASH_LEVEL_SELL_PCT_STRONG": WASH_LEVEL_SELL_PCT_STRONG,
            "WASH_LEVEL_MIN_COUNT_WEAK": WASH_LEVEL_MIN_COUNT_WEAK,
            "WASH_LEVEL_MIN_COUNT_MODERATE": WASH_LEVEL_MIN_COUNT_MODERATE,
            "WASH_LEVEL_MAX_COUNT_NONE": WASH_LEVEL_MAX_COUNT_NONE,
            "INSIDER_LEVEL_PCT_MODERATE": INSIDER_LEVEL_PCT_MODERATE,
            "INSIDER_LEVEL_PCT_STRONG": INSIDER_LEVEL_PCT_STRONG,
            "INSIDER_SOLO_VOLUME_PCT_EXEMPT": INSIDER_SOLO_VOLUME_PCT_EXEMPT,
            "INSIDER_NETWORK_MIN_WALLETS": INSIDER_NETWORK_MIN_WALLETS,
            "LEVEL_BUCKETS": LEVEL_BUCKETS,
        })),
        "shadow.judgeWashPairLevel" => Ok(jval(&judge_wash_pair_level(&opt_key(input, "derived")))),
        "shadow.judgeInsiderLevel" => Ok(jval(&judge_insider_level(&opt_key(input, "derived")))),
        "shadow.judgeCodeLevels" => Ok(jval(&judge_code_levels(&opt_key(input, "derived")))),
        other => match cheat_service_ops::run_service_op(other, input) {
            Some(r) => r,
            None => Err(JsThrowError::error(format!("unimplemented op {}", other))),
        },
    }
}

fn run_file(name: &str, opts: &CompareOptions) -> (usize, usize, usize, usize) {
    let path = fixtures_dir().join(name);
    let text = fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {:?}: {}", path, e));
    let root: Value = serde_json::from_str(&text).unwrap_or_else(|e| panic!("parse {}: {}", name, e));
    let js_only_ids: Vec<String> = root
        .get("jsOnlyExpectIds")
        .and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    let fixtures = root
        .get("fixtures")
        .and_then(|v| v.as_array())
        .unwrap_or_else(|| panic!("{}: missing fixtures", name));
    let mut ran = 0usize;
    let mut passed = 0usize;
    let mut failed = 0usize;
    let mut skipped = 0usize;
    let mut failures: Vec<String> = Vec::new();
    for fx in fixtures {
        let fid = fx.get("id").and_then(|v| v.as_str()).unwrap_or("?");
        let ops = fx.get("ops").and_then(|v| v.as_array()).cloned().unwrap_or_default();
        let expects = fx.get("expect").and_then(|v| v.as_object()).cloned().unwrap_or_default();
        for op in ops {
            let op_name = op.get("op").and_then(|v| v.as_str()).unwrap_or("?");
            let eid = op.get("expectId").and_then(|v| v.as_str()).unwrap_or("?");
            let is_js_only = op.get("jsOnly").and_then(|v| v.as_bool()).unwrap_or(false)
                || js_only_ids.iter().any(|x| x == eid);
            if is_js_only {
                skipped += 1;
                continue;
            }
            ran += 1;
            let input = op.get("input").cloned().unwrap_or_else(|| Value::Object(Default::default()));
            let rust_val = match run_op(op_name, &input) {
                Ok(v) => v,
                Err(e) => throw_val(&e),
            };
            let expected = match expects.get(eid) {
                Some(v) => v.clone(),
                None => {
                    failed += 1;
                    failures.push(format!("{}:{} [{}] missing expect", name, fid, eid));
                    continue;
                }
            };
            let diffs = compare_json(&expected, &rust_val, opts);
            if diffs.is_empty() {
                passed += 1;
            } else {
                failed += 1;
                let mut lines = format!("{}:{} [{}] op={} {} diffs:", name, fid, eid, op_name, diffs.len());
                for d in diffs.iter().take(20) {
                    lines.push_str(&format!(
                        "\n    path={} reason={} js={} rust={}",
                        d.path,
                        d.reason,
                        d.js.as_deref().unwrap_or("<missing>"),
                        d.rust.as_deref().unwrap_or("<missing>")
                    ));
                }
                failures.push(lines);
            }
        }
    }
    if !failures.is_empty() {
        eprintln!("── {}: {} failed ──", name, failed);
        for f in failures.iter().take(40) {
            eprintln!("{}", f);
        }
        if failures.len() > 40 {
            eprintln!("... and {} more failures", failures.len() - 40);
        }
    }
    println!(
        "fixture {}: ran={} passed={} failed={} skipped_jsOnly={}",
        name, ran, passed, failed, skipped
    );
    (ran, passed, failed, skipped)
}

#[test]
fn cheat_pure_modules_fixture_parity() {
    let opts = CompareOptions { max_diffs: 40, ..CompareOptions::default() };
    let files = [
        "snapshot_zeroday_66.json",
        "snapshot_micro_cases.json",
        "state_builder.json",
        "mapper_observation.json",
        "grade_golden42_and_channels.json",
        "shadow_judge.json",
    ];
    let mut ran = 0;
    let mut failed = 0;
    let mut skipped = 0;
    for f in files {
        let (r, _p, fa, s) = run_file(f, &opts);
        ran += r;
        failed += fa;
        skipped += s;
    }
    println!("pure total ran={} failed={} skipped={}", ran, failed, skipped);
    assert_eq!(failed, 0, "cheat pure fixture parity failed={}", failed);
    assert_eq!(skipped, 0, "pure files must have no jsOnly ops");
    assert_eq!(ran, 306, "pure fixture op count changed (expected 306)");
}

#[test]
fn cheat_service_and_fa_fixture_parity() {
    let opts = CompareOptions { max_diffs: 40, ..CompareOptions::default() };
    let files = [
        "service_exemption.json",
        "service_v2.json",
        "fa_projection_shape.json",
    ];
    let mut ran = 0;
    let mut failed = 0;
    let mut skipped = 0;
    for f in files {
        let (r, _p, fa, s) = run_file(f, &opts);
        ran += r;
        failed += fa;
        skipped += s;
    }
    println!("service total ran={} failed={} skipped_jsOnly={}", ran, failed, skipped);
    assert_eq!(failed, 0, "cheat service fixture parity failed={}", failed);
    // service_exemption 1 + service_v2 15 jsOnly ops (v1 Jev state machine)
    assert_eq!(skipped, 16, "expected 16 jsOnly ops");
    assert_eq!(ran, 273, "service fixture op count changed (expected 273)");
    // Lock fixture inventory from index.json (29 fixture groups / 583 ops / 16 jsOnly).
    let idx_path = fixtures_dir().join("index.json");
    let idx: Value = serde_json::from_str(&fs::read_to_string(&idx_path).unwrap()).unwrap();
    assert_eq!(idx["stats"]["totalFixtures"].as_u64(), Some(29));
    assert_eq!(idx["stats"]["totalOps"].as_u64(), Some(595));
    assert_eq!(idx["stats"]["totalJsOnly"].as_u64(), Some(16));
    assert_eq!(ran + skipped, 273 + 16);
}
