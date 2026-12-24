//! Fixture-driven parity test against `rust/fixtures/strategy/engine/*.json`
//! (recorded from the frozen JS baseline). Zero DB / zero network.

use std::path::PathBuf;

use richer_strategy::js_value::{FactorKeySet, FactorResults};
use richer_strategy::strategy::*;
use richer_strategy::{ConditionInput, KnownKeys};

fn fixture_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .join("rust/fixtures/strategy/engine")
}

fn load_fixture(name: &str) -> JsVal {
    let p = fixture_dir().join(name);
    let text = std::fs::read_to_string(&p)
        .unwrap_or_else(|e| panic!("missing fixture {}: {}", p.display(), e));
    serde_json::from_str::<JsVal>(&text).expect("fixture json must parse")
}

fn from_json_value(v: serde_json::Value) -> JsVal {
    let s = serde_json::to_string(&v).unwrap();
    serde_json::from_str::<JsVal>(&s).unwrap()
}

fn actual_val<T: serde::Serialize>(v: &T) -> JsVal {
    from_json_value(serde_json::to_value(v).unwrap())
}

fn strategy_js(s: &Strategy) -> JsVal {
    from_json_value(s.to_fixture_json())
}

fn is_throw(expect: &JsVal) -> Option<(String, String)> {
    let t = expect.prop("$jsThrow");
    if t.is_plain_object() {
        Some((
            t.prop("name").js_to_string(),
            t.prop("message").js_to_string(),
        ))
    } else {
        None
    }
}

fn actual_throw(err: &StrategyError) -> JsVal {
    JsVal::object_from(vec![(
        "$jsThrow".to_string(),
        JsVal::object_from(vec![
            ("name".into(), JsVal::str(err.name())),
            ("message".into(), JsVal::str(err.message())),
        ]),
    )])
}

fn check_throw(cid: &str, expect: &JsVal, err: &StrategyError) {
    let (name, msg) = is_throw(expect).unwrap_or_else(|| panic!("{cid}: expected throw, got Ok"));
    assert_eq!(err.name(), name, "{cid}: throw name");
    assert_eq!(err.message(), msg, "{cid}: throw message");
}

fn key_set_from_def(defs: &JsVal, label: &str, kind: &str) -> FactorKeySet {
    let node = defs.prop(label).prop(kind);
    let arr = node.prop("$jsSet");
    let items = arr.as_array().unwrap_or_else(|| panic!("missing $jsSet for {label}.{kind}"));
    let vals: Vec<richer_strategy::JsValue> = items.iter().map(|v| v.to_js_value()).collect();
    FactorKeySet::from_values(vals)
}

fn sets_from_input(input: &JsVal, defs: &JsVal) -> (Option<FactorKeySet>, Option<FactorKeySet>, Option<FactorKeySet>) {
    let ks = input.prop("keySets");
    if ks.is_nullish() {
        return (None, None, None);
    }
    let get = |kind: &str| -> Option<FactorKeySet> {
        let v = ks.prop(kind);
        if v.is_nullish() {
            None
        } else {
            Some(key_set_from_def(defs, &v.js_to_string(), kind))
        }
    };
    (get("fa"), get("preBuy"), get("gmgn"))
}

fn load_engine(input: &JsVal, defs: &JsVal) -> Result<StrategyEngine, StrategyError> {
    let (fa, pb, gm) = sets_from_input(input, defs);
    let configs = input.prop("strategyConfigs");
    let mut e = StrategyEngine::new();
    e.load_strategies_value(&configs, fa.as_ref(), pb.as_ref(), gm.as_ref())?;
    Ok(e)
}

fn set_from_js(v: &JsVal) -> Option<Vec<JsVal>> {
    if !v.is_plain_object() {
        return None;
    }
    let arr = v.prop("$jsSet");
    arr.as_array().map(|a| a.to_vec())
}

fn opts_from_js(v: &JsVal) -> Option<EvalOptions> {
    if v.is_nullish() || !v.js_truthy() {
        return None;
    }
    let ex = v.prop("excludeStrategyIds");
    if ex.is_nullish() || !ex.js_truthy() {
        return None;
    }
    let ids = set_from_js(&ex).unwrap_or_default();
    Some(EvalOptions { exclude_strategy_ids: Some(ids) })
}

fn check_load_expect(cid: &str, engine: &StrategyEngine, expect: &JsVal) {
    let mut entries = vec![
        ("count".to_string(), JsVal::Number(engine.get_strategy_count() as f64)),
        (
            "order".into(),
            JsVal::array(engine.strategies().iter().map(|s| JsVal::String(s.id.js_to_string())).collect()),
        ),
        (
            "strategies".into(),
            JsVal::array(engine.strategies().iter().map(strategy_js).collect()),
        ),
    ];
    if expect.has_own("sellOrder") {
        entries.push((
            "sellOrder".into(),
            JsVal::array(
                engine
                    .strategies()
                    .iter()
                    .filter(|s| s.is_sell())
                    .map(|s| JsVal::String(s.id.js_to_string()))
                    .collect(),
            ),
        ));
        entries.push((
            "sellCooldownSec".into(),
            JsVal::array(
                engine
                    .strategies()
                    .iter()
                    .filter(|s| s.is_sell())
                    .map(|s| match s.cooldown_sec {
                        Some(n) => JsVal::Number(n),
                        None => JsVal::Null,
                    })
                    .collect(),
            ),
        ));
    }
    let actual = JsVal::object_from(entries);
    assert_eq!(&actual, expect, "{cid}: loadStrategies output mismatch");
}

fn run_load_like(cid: &str, input: &JsVal, expect: &JsVal, defs: &JsVal, constructor: bool) {
    let result = if constructor {
        StrategyEngine::from_config(input)
    } else {
        load_engine(input, defs)
    };
    match result {
        Ok(engine) => {
            assert!(is_throw(expect).is_none(), "{cid}: expected throw but got Ok");
            if expect.prop("strategies").as_array().is_some() {
                check_load_expect(cid, &engine, expect);
            } else {
                // order-only shape (loadStrategiesOrder)
                let actual = JsVal::object_from(vec![
                    ("count".into(), JsVal::Number(engine.get_strategy_count() as f64)),
                    (
                        "order".into(),
                        JsVal::array(engine.strategies().iter().map(|s| JsVal::String(s.id.js_to_string())).collect()),
                    ),
                    (
                        "priorities".into(),
                        JsVal::array(engine.strategies().iter().map(|s| s.priority.clone()).collect()),
                    ),
                    (
                        "actions".into(),
                        JsVal::array(engine.strategies().iter().map(|s| s.action.clone()).collect()),
                    ),
                ]);
                assert_eq!(&actual, expect, "{cid}: order output mismatch");
            }
        }
        Err(e) => check_throw(cid, expect, &e),
    }
}

fn run_evaluate(cid: &str, input: &JsVal, expect: &JsVal, defs: &JsVal) {
    let engine = match load_engine(input, defs) {
        Ok(e) => e,
        Err(e) => {
            check_throw(cid, expect, &e);
            return;
        }
    };
    let fr_js = input.prop("factorResults");
    let fr = FactorResults::from_js_value(&fr_js.to_js_value());
    let ts = input.prop("timestamp").as_f64().unwrap_or(0.0);
    let token_data_v = input.prop("tokenData");
    let token_data = if token_data_v.is_nullish() { None } else { Some(&token_data_v) };
    let af_v = input.prop("actionFilter");
    let af = if af_v.is_string() { af_v.as_str() } else { None };
    let opts = opts_from_js(&input.prop("opts"));
    match engine.evaluate(&fr, ts, token_data, af, opts.as_ref()) {
        Ok(res) => {
            assert!(is_throw(expect).is_none(), "{cid}: expected throw but got Ok {res:?}");
            let actual = match res {
                Some(s) => strategy_js(s),
                None => JsVal::Null,
            };
            assert_eq!(&actual, expect, "{cid}: evaluate result mismatch");
        }
        Err(e) => {
            let se = StrategyError::from(e);
            check_throw(cid, expect, &se);
        }
    }
}

fn run_may_trigger(cid: &str, input: &JsVal, expect: &JsVal, defs: &JsVal) {
    let engine = load_engine(input, defs).unwrap_or_else(|e| panic!("{cid}: load failed {e}"));
    let fr_js = input.prop("factorResults");
    let fr = FactorResults::from_js_value(&fr_js.to_js_value());
    let ts = input.prop("timestamp").as_f64().unwrap_or(0.0);
    let token_data_v = input.prop("tokenData");
    let token_data = if token_data_v.is_nullish() { None } else { Some(&token_data_v) };
    let af_v = input.prop("actionFilter");
    let af = if af_v.is_string() { af_v.as_str() } else { None };
    let opts = opts_from_js(&input.prop("opts"));
    let kk_v = input.prop("knownKeys");
    let owned_set: Option<FactorKeySet>;
    let raw_jv: Option<richer_strategy::JsValue>;
    let known = if kk_v.is_nullish() {
        KnownKeys::All
    } else if let Some(items) = set_from_js(&kk_v) {
        owned_set = Some(FactorKeySet::from_values(items.iter().map(|v| v.to_js_value())));
        KnownKeys::Set(owned_set.as_ref().unwrap())
    } else {
        raw_jv = Some(kk_v.to_js_value());
        KnownKeys::Raw(raw_jv.as_ref().unwrap())
    };
    let got = engine.may_trigger(&fr, ts, token_data, af, opts.as_ref(), known);
    assert_eq!(&JsVal::Bool(got), expect, "{cid}: mayTrigger mismatch");
}

fn run_evaluate_condition(cid: &str, input: &JsVal, expect: &JsVal) {
    let engine = StrategyEngine::new();
    let fr_js = input.prop("factorResults");
    let fr = FactorResults::from_js_value(&fr_js.to_js_value());
    let cond = input.prop("condition");
    let got = if cond.is_string() {
        engine.evaluate_condition(ConditionInput::Str(cond.as_str().unwrap()), &fr)
    } else {
        let ast = richer_strategy::Ast::from_js_value(&cond.to_js_value());
        engine.evaluate_condition(ConditionInput::Ast(&ast), &fr)
    };
    assert_eq!(&JsVal::Bool(got), expect, "{cid}: evaluateCondition mismatch");
}

fn run_stat_methods(cid: &str, input: &JsVal, expect: &JsVal, defs: &JsVal) {
    let mut engine = load_engine(input, defs).unwrap();
    let probe = input.prop("probeId");
    let set_val = input.prop("setEnabledValue");
    let summary_before = engine.get_status_summary();
    let missing_lookup = engine.get_strategy(&JsVal::str("__missing__")).map(strategy_js);
    let missing_val = missing_lookup.clone().unwrap_or(JsVal::Undefined);
    let missing_is_undefined = matches!(missing_val, JsVal::Undefined);
    let missing_is_null = matches!(missing_val, JsVal::Null);
    let existing = engine.get_strategy(&probe).map(strategy_js);
    let status_missing = engine.get_strategy_status(&JsVal::str("__missing__"));
    let status_existing = engine.get_strategy_status(&probe);
    let status_keys: JsVal = match &status_existing {
        Some(s) => JsVal::array(s.keys().into_iter().map(JsVal::String).collect()),
        None => JsVal::Null,
    };
    let all_status = JsVal::array(engine.get_all_strategies_status());
    let count = engine.get_strategy_count();
    let all_refs_a = engine.get_all_strategies();
    let all_refs_b = engine.get_all_strategies();
    let all_ids = JsVal::array(
        all_refs_a
            .iter()
            .map(|s| JsVal::String(s.id.js_to_string()))
            .collect(),
    );
    // JS `all !== engine._strategies`: two calls return distinct arrays.
    let all_is_copy = !std::ptr::eq(all_refs_a.as_ptr(), all_refs_b.as_ptr());
    // JS `all.every((s,i) => s === engine._strategies[i])`: elements are the same Strategy refs.
    let all_same_refs = all_refs_a.len() == engine.strategies().len()
        && all_refs_a
            .iter()
            .zip(engine.strategies().iter())
            .all(|(a, b)| std::ptr::eq(*a, b));
    let set_existing = engine.set_strategy_enabled(&probe, set_val.clone());
    let set_missing = engine.set_strategy_enabled(&JsVal::str("__missing__"), set_val);
    let enabled_after = engine
        .get_strategy(&probe)
        .map(|s| s.enabled.clone())
        .unwrap_or(JsVal::Undefined);
    let status_after = engine.get_strategy_status(&probe).unwrap_or(JsVal::Null);
    let actual = JsVal::object_from(vec![
        ("getStrategyMissing".into(), missing_val),
        (
            "getStrategyMissingIsUndefined".into(),
            JsVal::Bool(missing_is_undefined),
        ),
        ("getStrategyMissingIsNull".into(), JsVal::Bool(missing_is_null)),
        (
            "getStrategyStatusMissing".into(),
            status_missing.clone().unwrap_or(JsVal::Null),
        ),
        ("getStrategyExisting".into(), existing.unwrap_or(JsVal::Undefined)),
        ("getStrategyStatusExisting".into(), status_existing.unwrap_or(JsVal::Null)),
        ("getStrategyStatusExistingKeys".into(), status_keys),
        ("getAllStrategiesStatus".into(), all_status),
        ("getStrategyCount".into(), JsVal::Number(count as f64)),
        ("getAllStrategiesIds".into(), all_ids),
        ("getAllStrategiesIsCopy".into(), JsVal::Bool(all_is_copy)),
        ("getAllStrategiesElementsSameRefs".into(), JsVal::Bool(all_same_refs)),
        ("setStrategyEnabledExisting".into(), JsVal::Bool(set_existing)),
        ("setStrategyEnabledMissing".into(), JsVal::Bool(set_missing)),
        ("strategyEnabledAfterSet".into(), enabled_after),
        ("statusAfterSet".into(), status_after),
        ("summaryBeforeSet".into(), summary_before),
    ]);
    assert_eq!(&actual, expect, "{cid}: statMethods mismatch");
}

fn binding_js(b: &LegPointTypeBinding) -> JsVal {
    JsVal::object_from(vec![
        ("index".into(), JsVal::Number(b.index as f64)),
        ("priority".into(), b.priority.clone()),
        ("pointType".into(), JsVal::String(b.point_type.clone())),
    ])
}

fn normalize_premise_js(p: &NormalizedPremise) -> JsVal {
    let mut entries = Vec::new();
    if let Some(cc) = &p.confirm_condition {
        entries.push(("confirmCondition".to_string(), JsVal::String(cc.clone())));
    }
    entries.push(("confirmGate".into(), JsVal::Bool(p.confirm_gate)));
    entries.push(("confirmTypeId".into(), JsVal::String(p.confirm_type_id.clone())));
    entries.push(("timeoutMs".into(), JsVal::Number(p.timeout_ms)));
    JsVal::object_from(entries)
}

fn run_pack_resolve(cid: &str, input: &JsVal, expect: &JsVal) {
    let cfg = input.prop("config");
    let experiment_id = input.prop("experimentId");
    let fixed_iso = input.prop("fixedClockIso").js_to_string();
    let pack_return = input.prop("packReturn");
    let data = pack_return.prop("data");
    let pack_row = if data.is_nullish() {
        None
    } else {
        Some(PackRow {
            id: data.prop("id"),
            name: data.prop("name"),
            version: data.prop("version"),
            definition: data.prop("definition"),
        })
    };
    let err_node = pack_return.prop("error");
    let pack_error = if err_node.is_nullish() {
        None
    } else {
        Some(err_node.prop("message").js_to_string())
    };
    let mut deps = PackResolveDeps::new(pack_row, fixed_iso);
    deps.pack_error = pack_error;
    deps.fa_keys = FactorKeySets::baseline().fa;
    let result = resolve_strategy_pack(&cfg, &experiment_id, &deps);
    match result {
        Err(e) => check_throw(cid, expect, &e),
        Ok(res) => {
            assert!(is_throw(expect).is_none(), "{cid}: expected throw, got Ok");
            let behavior = input.prop("updateConfigBehavior").js_to_string();
            let outcome = match behavior.as_str() {
                "success" => ConfigUpdateOutcome::Ok(JsVal::object_pairs([("success", true)])),
                "undefined" => ConfigUpdateOutcome::Ok(JsVal::Undefined),
                "null" => ConfigUpdateOutcome::Ok(JsVal::Null),
                "successFalse" => ConfigUpdateOutcome::Ok(JsVal::object_from(vec![
                    ("success".into(), JsVal::Bool(false)),
                    ("error".into(), JsVal::str("stub-down")),
                ])),
                "throw" => ConfigUpdateOutcome::Err("stub".into()),
                other => panic!("{cid}: unknown updateConfigBehavior {other}"),
            };
            let update_called = res.strategy_resolved.is_some();
            let resolved_val = res.strategy_resolved.clone().unwrap_or(JsVal::Null);
            let wb = if update_called {
                Some(apply_strategy_resolved_writeback(&cfg, &resolved_val, outcome))
            } else {
                None
            };
            let merged_has_resolved = wb
                .as_ref()
                .is_some_and(|w| w.merged_config.has_own("strategyResolved"));
            let memory_updated = wb.as_ref().is_some_and(|w| {
                w.updated_config
                    .as_ref()
                    .is_some_and(|c| c.has_own("strategyResolved"))
            });
            let memory_replaced = wb.as_ref().and_then(|w| w.updated_config.as_ref()).is_some_and(|c| {
                // JS `engine._experiment.config !== originalConfigObject` (object identity).
                !c.js_strict_eq(&cfg)
            });

            let build_val = match res.build_strategy_config() {
                Ok(built) => {
                    let buys = built.prop("buyStrategies");
                    let sells = built.prop("sellStrategies");
                    let buy_arr = buys.as_array().unwrap_or(&[]);
                    let sell_arr = sells.as_array().unwrap_or(&[]);
                    let id_of = |kind: &str, legs: &[JsVal]| -> JsVal {
                        JsVal::array(
                            legs.iter()
                                .enumerate()
                                .map(|(idx, l)| {
                                    let p = l.prop("priority");
                                    let ps = if p.js_truthy() { p.js_to_string() } else { "0".into() };
                                    JsVal::String(format!("{}_{}_{}", kind, idx, ps))
                                })
                                .collect(),
                        )
                    };
                    let def = res
                        .strategy_definition
                        .as_ref()
                        .expect("build_strategy_config Ok implies definition");
                    let buy_same = built
                        .prop("buyStrategies")
                        .js_strict_eq(&def.prop("buyLegs"));
                    let sell_same = built
                        .prop("sellStrategies")
                        .js_strict_eq(&def.prop("sellLegs"));
                    let mut entries = vec![
                        ("buyCount".to_string(), JsVal::Number(buy_arr.len() as f64)),
                        ("sellCount".into(), JsVal::Number(sell_arr.len() as f64)),
                        (
                            "buySameAsDefinitionBuyLegs".into(),
                            JsVal::Bool(buy_same),
                        ),
                        ("sellSameAsDefinitionSellLegs".into(), JsVal::Bool(sell_same)),
                        (
                            "buyPriorities".into(),
                            JsVal::array(buy_arr.iter().map(|l| l.prop("priority")).collect()),
                        ),
                        (
                            "buyPointTypes".into(),
                            JsVal::array(
                                buy_arr
                                    .iter()
                                    .map(|l| {
                                        let pt = l.prop("pointType");
                                        if pt.is_nullish() { JsVal::Null } else { pt }
                                    })
                                    .collect(),
                            ),
                        ),
                        (
                            "sellLegIds".into(),
                            JsVal::array(
                                sell_arr
                                    .iter()
                                    .map(|l| {
                                        let id = l.prop("id");
                                        if id.is_nullish() { JsVal::Null } else { id }
                                    })
                                    .collect(),
                            ),
                        ),
                        ("liveBuyIds".into(), id_of("buy", buy_arr)),
                        ("liveSellIds".into(), id_of("sell", sell_arr)),
                        ("backtestBuyIds".into(), id_of("buy", buy_arr)),
                        ("backtestSellIds".into(), id_of("sell", sell_arr)),
                    ];
                    entries.shrink_to_fit();
                    JsVal::object_from(entries)
                }
                Err(e) => JsVal::object_from(vec![("buildError".into(), actual_throw(&e))]),
            };
            let premise_by_type = if res.strategy_resolved.is_none() {
                JsVal::Null
            } else {
                JsVal::object_from(
                    res.premise_by_type
                        .iter()
                        .map(|(k, p)| (k.clone(), normalize_premise_js(p)))
                        .collect(),
                )
            };
            let actual = JsVal::object_from(vec![
                ("strategyResolved".into(), resolved_val),
                (
                    "pointTypeDisabledLegs".into(),
                    JsVal::array(res.point_type_disabled_legs.clone()),
                ),
                (
                    "pointTypeActiveById".into(),
                    res.point_type_active_by_id
                        .as_ref()
                        .map(|m| m.to_js_val())
                        .unwrap_or(JsVal::Null),
                ),
                (
                    "sellPointTypeActiveById".into(),
                    res.sell_point_type_active_by_id.to_js_val(),
                ),
                (
                    "sellPointTypePolicyById".into(),
                    res.sell_point_type_policy_by_id
                        .as_ref()
                        .map(|m| m.to_js_val())
                        .unwrap_or(JsVal::Null),
                ),
                ("premiseEnabled".into(), JsVal::Bool(res.premise_enabled)),
                (
                    "premiseFailExitActive".into(),
                    JsVal::Bool(res.premise_fail_exit_active),
                ),
                ("premiseByType".into(), premise_by_type),
                (
                    "premiseLegIds".into(),
                    JsVal::array(
                        res.premise_leg_ids
                            .premise_leg_ids
                            .iter()
                            .map(|s| JsVal::String(s.clone()))
                            .collect(),
                    ),
                ),
                ("buildStrategyConfig".into(), build_val),
                ("updateConfigCalled".into(), JsVal::Bool(update_called)),
                (
                    "updateConfigMergedHasResolved".into(),
                    JsVal::Bool(merged_has_resolved),
                ),
                (
                    "memoryConfigHasResolved".into(),
                    JsVal::Bool(memory_updated),
                ),
                (
                    "memoryConfigObjectReplaced".into(),
                    JsVal::Bool(memory_replaced),
                ),
            ]);
            assert_eq!(&actual, expect, "{cid}: pack resolve mismatch");
        }
    }
}

fn run_case(cid: &str, op: &str, input: &JsVal, expect: &JsVal, defs: &JsVal) {
    match op {
        "loadStrategies" | "loadStrategiesOrder" => run_load_like(cid, input, expect, defs, false),
        "constructorStrategies" => run_load_like(cid, input, expect, defs, true),
        "normalizeSellDebounce" => {
            let r = normalize_sell_debounce(&input.prop("raw"));
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "normalizeSellDebounceByType" => {
            let r = normalize_sell_debounce_by_type(&input.prop("raw"));
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "normalizeSellLegDebounce" => {
            let r = normalize_sell_leg_debounce(&input.prop("leg"));
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "normalizeSellKind" => {
            let action = input.prop("action").js_to_string();
            let r = normalize_sell_kind(&input.prop("leg"), &action);
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "normalizeSignalGate" => {
            let r = normalize_signal_gate(&input.prop("raw"));
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "validateLegs" => {
            let ks = FactorKeySets::baseline();
            let r = validate_legs_value(&input.prop("side"), &input.prop("legs"), &ks);
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "validatePack" => {
            let ks = FactorKeySets::baseline();
            let r = validate_pack(&input.prop("definition"), &ks);
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "validateExperimentPointTypes" => {
            let pt = input.prop("pointTypes");
            let pd = input.prop("packDefinition");
            let r = validate_experiment_point_types(&pt, Some(&pd));
            assert_eq!(actual_val(&r), *expect, "{cid}");
        }
        "assertLegPointTypeBindings" => {
            let buy_legs = input.prop("buyLegs");
            let module_on = input.prop("moduleEnabled").js_truthy();
            match assert_leg_point_type_bindings(&buy_legs, module_on) {
                Ok(list) => {
                    assert!(is_throw(expect).is_none(), "{cid}: expected throw");
                    let actual = JsVal::array(list.iter().map(binding_js).collect());
                    assert_eq!(&actual, expect, "{cid}");
                }
                Err(msg) => {
                    let (name, exp_msg) = is_throw(expect).unwrap_or_else(|| panic!("{cid}: unexpected throw {msg}"));
                    assert_eq!(name, "Error");
                    assert_eq!(msg, exp_msg, "{cid}");
                }
            }
        }
        "strategyPackResolve" => run_pack_resolve(cid, input, expect),
        "evaluate" => run_evaluate(cid, input, expect, defs),
        "mayTrigger" => run_may_trigger(cid, input, expect, defs),
        "evaluateCondition" => run_evaluate_condition(cid, input, expect),
        "statMethods" => run_stat_methods(cid, input, expect, defs),
        other => panic!("{cid}: unimplemented fixture op {other}"),
    }
}

fn run_fixture_file(name: &str) -> usize {
    let root = load_fixture(name);
    let defs = root.prop("keySetDefinitions");
    // sanity: embedded baseline key sets match fixture keySetDefinitions
    assert_eq!(
        key_set_from_def(&defs, "baseline", "fa").len(),
        FA_BASELINE_FACTOR_IDS.len(),
        "{name}: FA keyset size"
    );
    assert_eq!(
        key_set_from_def(&defs, "baseline", "preBuy").len(),
        PRE_BUY_CONDITION_FACTOR_KEYS.len(),
        "{name}: PreBuy keyset size"
    );
    assert_eq!(
        key_set_from_def(&defs, "baseline", "gmgn").len(),
        GMGN_CONDITION_FACTOR_KEYS.len(),
        "{name}: GMGN keyset size"
    );
    let cases = root.prop("cases");
    let arr = cases.as_array().expect("cases array");
    let mut count = 0;
    for c in arr {
        let cid = c.prop("id").js_to_string();
        let op = c.prop("op").js_to_string();
        run_case(&cid, &op, &c.prop("input"), &c.prop("expect"), &defs);
        count += 1;
    }
    count
}

#[test]
fn fixtures_pack_v185_load() {
    let n = run_fixture_file("pack-v185-load.json");
    assert!(n >= 16, "expected at least 16 cases, got {n}");
}

#[test]
fn fixtures_invalid_cases() {
    let n = run_fixture_file("invalid-cases.json");
    assert!(n >= 463, "expected at least 463 cases, got {n}");
}

#[test]
fn fixtures_eval_sort_cases() {
    let n = run_fixture_file("eval-sort-cases.json");
    assert!(n >= 85, "expected at least 85 cases, got {n}");
}
