//! M1-T4i consumer-side closure audit and production `richer-strategy` fixture
//! verification (spec §7.2 / §9.3; zero DB/network).
//!
//! - Condition-key closure over 122 baseline conditions (point types, premise
//!   confirmations, exported `*_CONDITION` constants, sell point types, main
//!   pack buy/sell legs): union == 149 keys, 0 missing from 490.
//! - Main pack buy trigger keys == 85, intersection with `TRIGGER_CHEAP_KEYS`
//!   == 53, all 85 ⊆ `SUBSET_FAST_KEYS`.
//! - All 49 consumer-side ops + 3 constant ops in `fa-t4i-cheap-001.json` are
//!   executed against the production `ConditionEvaluator` APIs (no local
//!   parser/evaluator mirror).

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use richer_fa::{
    ALL_FACTOR_KEYS_COUNT, ALL_FACTOR_KEYS_SHA256, ORGANIC_SHAPE_DEPENDENCY_KEYS,
    SUBSET_FAST_KEYS, TRIGGER_CHEAP_KEYS,
};
use richer_strategy::{
    ConditionEvaluator, ConditionInput, FactorResults, KnownKeysOwned,
};
use serde_json::{Map, Value};

fn repo_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../..")
}

fn read_json(rel: &str) -> Value {
    let path = repo_root().join(rel);
    let text = fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("read {}: {}", path.display(), e));
    serde_json::from_str(&text)
        .unwrap_or_else(|e| panic!("parse {}: {}", path.display(), e))
}

fn collect_keys(cond: &str) -> BTreeSet<String> {
    ConditionEvaluator::collect_factor_keys(ConditionInput::Str(cond))
        .unwrap_or_else(|e| panic!("collect_factor_keys failed for {:?}: {}", cond, e))
}

fn push_cond(out: &mut Vec<String>, v: Option<&Value>) {
    if let Some(s) = v.and_then(|x| x.as_str()) {
        if !s.is_empty() {
            out.push(s.to_string());
        }
    }
}

fn baseline_conditions() -> Vec<String> {
    let mut conds = Vec::new();
    let pt = read_json("rust/fixtures/analysis/point-type/registry_pt333.json");
    let entries = pt["expect"]["point_registry_dump"]["entries"]
        .as_array()
        .expect("point entries");
    for e in entries {
        push_cond(&mut conds, e.get("condition"));
        if let Some(pr) = e.get("premise").and_then(|p| p.as_object()) {
            push_cond(&mut conds, pr.get("confirmCondition"));
        }
    }
    let constants = pt["expect"]["point_constants"]
        .as_object()
        .expect("point constants");
    for (k, v) in constants {
        if k.ends_with("_CONDITION") {
            push_cond(&mut conds, Some(v));
        }
    }
    let sell = read_json("rust/fixtures/analysis/point-type/sell_registry_conditions.json");
    for e in sell["expect"]["sell_registry_dump"]["entries"]
        .as_array()
        .expect("sell entries")
    {
        push_cond(&mut conds, e.get("conditionText"));
    }
    let pack = read_json("rust/fixtures/strategy/engine/pack-v185-load.json");
    for side in ["buyLegs", "sellLegs"] {
        for leg in pack["mainPack"]["definition"][side]
            .as_array()
            .unwrap_or_else(|| panic!("pack {}", side))
        {
            push_cond(&mut conds, leg.get("condition"));
        }
    }
    conds
}

fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(fx), Some(fy)) => fx == fy,
            _ => x == y,
        },
        (Value::Array(xs), Value::Array(ys)) => {
            xs.len() == ys.len() && xs.iter().zip(ys).all(|(x, y)| json_eq(x, y))
        }
        (Value::Object(xs), Value::Object(ys)) => {
            xs.len() == ys.len()
                && xs
                    .iter()
                    .all(|(k, v)| ys.get(k).map(|w| json_eq(v, w)).unwrap_or(false))
        }
        _ => a == b,
    }
}

fn collect_op(cond: &str, as_ast: bool) -> Result<Value, String> {
    if as_ast {
        let ce = ConditionEvaluator::new();
        let ast = ce.parse_condition(cond).map_err(|e| e.to_string())?;
        let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Ast(&ast))
            .map_err(|e| e.to_string())?;
        Ok(Value::Array(set.into_iter().map(Value::String).collect()))
    } else {
        let set = ConditionEvaluator::collect_factor_keys(ConditionInput::Str(cond))
            .map_err(|e| e.to_string())?;
        Ok(Value::Array(set.into_iter().map(Value::String).collect()))
    }
}

fn range_op(cond: &str, as_ast: bool) -> Value {
    let r = if as_ast {
        let ce = ConditionEvaluator::new();
        match ce.parse_condition(cond) {
            Ok(ast) => {
                ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Ast(&ast))
            }
            Err(_) => None,
        }
    } else {
        ConditionEvaluator::extract_buy_range_from_condition(ConditionInput::Str(cond))
    };
    match r {
        None => Value::Null,
        Some(ar) => ar.to_json_value(),
    }
}

fn eval_tri_op(
    cond: &str,
    as_ast: bool,
    factors: &Value,
    known: Option<&Value>,
) -> Result<Value, String> {
    let fr = FactorResults::from_fixture_json(factors).map_err(|e| e.to_string())?;
    let known_owned_val;
    let known_ref = match known {
        Some(v @ Value::Array(_)) => {
            let mut m = Map::new();
            m.insert("$jsSet".to_string(), v.clone());
            known_owned_val = Value::Object(m);
            Some(&known_owned_val)
        }
        other => other,
    };
    let kowned = KnownKeysOwned::from_fixture_json(known_ref).map_err(|e| e.to_string())?;
    let ce = ConditionEvaluator::new();
    let res = if as_ast {
        let ast = ce.parse_condition(cond).map_err(|e| e.to_string())?;
        ce.evaluate_tri(ConditionInput::Ast(&ast), &fr, kowned.as_known())
            .map_err(|e| e.to_string())?
    } else {
        ce.evaluate_tri(ConditionInput::Str(cond), &fr, kowned.as_known())
            .map_err(|e| e.to_string())?
    };
    Ok(match res {
        None => Value::Null,
        Some(b) => Value::Bool(b),
    })
}

fn derive_op(legs: &Value) -> Value {
    let mut buy_set: BTreeSet<String> = BTreeSet::new();
    if let Value::Array(arr) = legs {
        for leg in arr {
            let action = leg.get("action").and_then(|v| v.as_str()).unwrap_or("");
            if action != "buy" {
                continue;
            }
            let cond = match leg.get("condition") {
                Some(Value::String(s)) if !s.is_empty() => s,
                _ => continue,
            };
            if let Ok(keys) = ConditionEvaluator::collect_factor_keys(ConditionInput::Str(cond))
            {
                for k in keys {
                    buy_set.insert(k);
                }
            }
        }
    }
    let buy = if buy_set.is_empty() {
        Value::Null
    } else {
        Value::Array(buy_set.iter().cloned().map(Value::String).collect())
    };
    let mut cheap_set: BTreeSet<String> = BTreeSet::new();
    for k in TRIGGER_CHEAP_KEYS {
        if buy_set.contains(k) {
            cheap_set.insert(k.to_string());
        }
    }
    let cheap = if cheap_set.is_empty() {
        Value::Null
    } else {
        Value::Array(cheap_set.into_iter().map(Value::String).collect())
    };
    let mut out = Map::new();
    out.insert("buyTriggerKeys".to_string(), buy);
    out.insert("triggerCheapKeys".to_string(), cheap);
    Value::Object(out)
}

#[test]
fn t4i_condition_key_closure_149_and_pack_85_53() {
    let keys_fixture = read_json("rust/fixtures/fa/t4i/fa-t4i-keys-001.json");
    let proj = &keys_fixture["projection"];
    assert_eq!(
        proj["projectionKeyCount"].as_u64(),
        Some(ALL_FACTOR_KEYS_COUNT as u64)
    );
    assert_eq!(
        proj["projectionKeySha256"].as_str(),
        Some(ALL_FACTOR_KEYS_SHA256)
    );
    let all_keys: BTreeSet<String> = proj["projectionKeys"]
        .as_array()
        .expect("projectionKeys")
        .iter()
        .map(|v| v.as_str().expect("key string").to_string())
        .collect();
    assert_eq!(all_keys.len(), 490);

    assert_eq!(SUBSET_FAST_KEYS.len(), 176);
    assert_eq!(TRIGGER_CHEAP_KEYS.len(), 108);
    assert_eq!(ORGANIC_SHAPE_DEPENDENCY_KEYS.len(), 12);
    let fast: BTreeSet<&str> = SUBSET_FAST_KEYS.iter().copied().collect();
    let cheap: BTreeSet<&str> = TRIGGER_CHEAP_KEYS.iter().copied().collect();
    assert_eq!(fast.len(), 176);
    assert_eq!(cheap.len(), 108);
    assert!(cheap.is_subset(&fast), "cheap must be ⊆ fast");
    assert!(fast.iter().all(|k| all_keys.contains(*k)), "fast ⊆ 490");
    assert!(cheap.iter().all(|k| all_keys.contains(*k)), "cheap ⊆ 490");
    assert!(ORGANIC_SHAPE_DEPENDENCY_KEYS
        .iter()
        .all(|k| fast.contains(*k) && all_keys.contains(*k)));

    let conds = baseline_conditions();
    assert_eq!(conds.len(), 122, "baseline condition count");
    let mut union: BTreeSet<String> = BTreeSet::new();
    for c in &conds {
        let ks = collect_keys(c);
        for k in ks {
            union.insert(k);
        }
    }
    let missing: Vec<&String> = union.iter().filter(|k| !all_keys.contains(*k)).collect();
    assert!(
        missing.is_empty(),
        "149-closure missing keys from 490: {:?}",
        missing
    );
    assert_eq!(union.len(), 149, "unique condition-referenced keys");

    // Main pack trigger keys: 85 ∪; ∩ cheap = 53; all ⊆ fast.
    let pack = read_json("rust/fixtures/strategy/engine/pack-v185-load.json");
    let buy_legs = pack["mainPack"]["definition"]["buyLegs"]
        .as_array()
        .expect("buyLegs");
    assert_eq!(buy_legs.len(), 22);
    let mut pack_buy: BTreeSet<String> = BTreeSet::new();
    for leg in buy_legs {
        let cond = leg["condition"].as_str().expect("buy condition");
        for k in collect_keys(cond) {
            pack_buy.insert(k);
        }
    }
    assert_eq!(pack_buy.len(), 85, "main pack buy trigger keys");
    let missing_fast: Vec<&String> = pack_buy.iter().filter(|k| !fast.contains(k.as_str())).collect();
    assert!(
        missing_fast.is_empty(),
        "pack buy keys not in fast list: {:?}",
        missing_fast
    );
    let pack_cheap: BTreeSet<String> = pack_buy
        .iter()
        .filter(|k| cheap.contains(k.as_str()))
        .cloned()
        .collect();
    assert_eq!(pack_cheap.len(), 53, "pack buy trigger keys ∩ cheap");
    assert!(
        pack_cheap
            .iter()
            .all(|k| cheap.contains(k.as_str()) && fast.contains(k.as_str())),
        "pack ∩ cheap (53) must be ⊆ cheap and ⊆ fast"
    );

    // Lock to the T4i fixture's JS-recorded deriveTriggerKeys expectations.
    let cheap_fixture = read_json("rust/fixtures/fa/t4i/fa-t4i-cheap-001.json");
    let exp = &cheap_fixture["expect"]["packDerive"];
    let exp_buy: BTreeSet<String> = exp["buyTriggerKeys"]
        .as_array()
        .expect("expected buyTriggerKeys")
        .iter()
        .map(|v| v.as_str().expect("key").to_string())
        .collect();
    let exp_cheap: BTreeSet<String> = exp["triggerCheapKeys"]
        .as_array()
        .expect("expected triggerCheapKeys")
        .iter()
        .map(|v| v.as_str().expect("key").to_string())
        .collect();
    assert_eq!(exp_buy, pack_buy);
    assert_eq!(exp_cheap, pack_cheap);
}

#[test]
fn t4i_cheap_fixture_consumer_ops_via_production_richer_strategy() {
    let cheap_fixture = read_json("rust/fixtures/fa/t4i/fa-t4i-cheap-001.json");
    let ops = cheap_fixture["ops"].as_array().expect("ops");
    let expect = cheap_fixture["expect"].as_object().expect("expect");
    let mut consumer_ops = 0usize;
    let mut constant_ops = 0usize;
    for op in ops {
        let kind = op.get("op").and_then(|v| v.as_str()).unwrap_or("");
        let expect_id = match op.get("expectId").and_then(|v| v.as_str()) {
            Some(x) => x,
            None => continue,
        };
        let expected = expect
            .get(expect_id)
            .unwrap_or_else(|| panic!("expect missing {}", expect_id));
        let as_ast = op.get("asAst").and_then(|v| v.as_bool()).unwrap_or(false);
        let actual: Value = match kind {
            "collectFactorKeys" => {
                consumer_ops += 1;
                let cond = op["cond"].as_str().expect("collect cond");
                collect_op(cond, as_ast).expect("collect")
            }
            "extractBuyRangeFromCondition" => {
                consumer_ops += 1;
                let cond = op["cond"].as_str().expect("range cond");
                range_op(cond, as_ast)
            }
            "evaluateTri" => {
                consumer_ops += 1;
                let cond = op["cond"].as_str().expect("tri cond");
                let factors = op.get("factors").unwrap_or(&Value::Null);
                let known = op.get("knownKeys");
                eval_tri_op(cond, as_ast, factors, known).expect("evaluate_tri")
            }
            "deriveTriggerKeys" => {
                consumer_ops += 1;
                derive_op(op.get("legs").unwrap_or(&Value::Null))
            }
            "getTriggerCheapKeys" => {
                constant_ops += 1;
                Value::Array(
                    TRIGGER_CHEAP_KEYS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                )
            }
            "getOrganicDependencyKeys" => {
                constant_ops += 1;
                Value::Array(
                    ORGANIC_SHAPE_DEPENDENCY_KEYS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                )
            }
            "readSubsetFastKeys" => {
                constant_ops += 1;
                Value::Array(
                    SUBSET_FAST_KEYS
                        .iter()
                        .map(|s| Value::String((*s).to_string()))
                        .collect(),
                )
            }
            _ => continue,
        };
        assert!(
            json_eq(&actual, expected),
            "{} ({}) mismatch:\n actual={}\n expect={}",
            expect_id,
            kind,
            actual,
            expected
        );
    }
    assert_eq!(consumer_ops, 49, "consumer condition ops count");
    assert_eq!(constant_ops, 3, "consumer constant ops count");
}
