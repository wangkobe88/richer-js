//! Wallet-profile-scoring fixture ops (W1-W5 pure + real TPA batch/metrics).
#![allow(dead_code)]

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use std::sync::{Arc, Mutex};

use richer_analysis::jsutil::*;
use richer_analysis::tpa_io::{ClientProvider, TickStore, TokenProfileRepo};
use richer_analysis::tpa_service::{FaStateView, TpaGateService};
use richer_analysis::wallet::classifier::{
    classify_holder, classify_holder_detail, compute_zhuang_retail,
    compute_zhuang_retail_ratio, is_sniper_like, zhuang_subtype,
};
use richer_analysis::wallet::cli_pure;
use richer_analysis::wallet::constants::default_params;
use richer_analysis::wallet::observable::{
    compute_good_action, compute_low_level_bad_action, compute_tiny_level_bad_action,
    merge_good_action, merge_low_level_bad_action,
};
use richer_analysis::wallet::profile_builder::{
    amount_bucket, build_profile_from_ticks, merge_offline_profile, min_ignore_null,
};
use richer_analysis::wallet::scorer::{
    aggregate_token_score, apply_low_float_penalty, score_profile, score_token_from_holders,
    strategy_names,
};
use richer_strategy::JsVal;
use serde_json::{json, Value};

use super::fake_db::FakeDb;
use super::{OpErr, SharedClock, SharedLogger};

fn has_own(v: &JsVal, k: &str) -> bool {
    matches!(v, JsVal::Object(es) if es.iter().any(|(ek, _)| ek == k))
}

fn map_err(e: String) -> OpErr {
    if e.starts_with("Cannot read properties of")
        || e.starts_with("Cannot set properties of")
        || e.starts_with("Cannot create property")
        || e.contains("is not iterable")
        || e.contains("is not a function")
        || e.ends_with("toFixed is not a function")
    {
        OpErr::TypeError(e)
    } else {
        OpErr::Error(e)
    }
}

fn err_name(e: &str) -> &'static str {
    match map_err(e.to_string()) {
        OpErr::TypeError(_) => "TypeError",
        OpErr::Error(_) => "Error",
    }
}

fn err_encoded(e: &str) -> Value {
    match map_err(e.to_string()) {
        OpErr::Error(m) => json!({"$jsThrow": {"name": "Error", "message": m}}),
        OpErr::TypeError(m) => json!({"$jsThrow": {"name": "TypeError", "message": m}}),
    }
}

fn bad_human_from(v: &JsVal) -> Option<HashSet<String>> {
    let items: Vec<JsVal> = match v {
        JsVal::Array(a) => a.iter().cloned().collect(),
        _ => match as_set_items(v) {
            Some(a) => a,
            None => return None,
        },
    };
    let mut set = HashSet::new();
    for it in items {
        set.insert(str_of(&it));
    }
    Some(set)
}

fn call_bad_human(i: &JsVal) -> Option<HashSet<String>> {
    bad_human_from(&prop(i, "badHuman"))
}

fn jsval_truthy_or_null(v: JsVal) -> JsVal {
    if v.js_truthy() { v } else { JsVal::Null }
}

pub fn run_wallet_op(op: &str, input_raw: &Value) -> Option<Result<Value, OpErr>> {
    if !op.starts_with("wallet.") {
        return None;
    }
    let i = super::js(input_raw.clone());
    Some(run_inner(op, &i, input_raw))
}

fn run_inner(op: &str, i: &JsVal, input_raw: &Value) -> Result<Value, OpErr> {
    match op {
        "wallet.amountBucket" => {
            let v = to_num(&prop(i, "value"));
            Ok(jval(&JsVal::String(amount_bucket(v).to_string())))
        }
        "wallet.minIgnoreNull" => {
            let vals = match prop(i, "vals") {
                JsVal::Array(a) => a.to_vec(),
                _ => Vec::new(),
            };
            Ok(jval(&min_ignore_null(&vals)))
        }
        "wallet.buildProfile" => {
            let ticks = prop(i, "ticks");
            let tp = prop(i, "tokenProfiles");
            let opts = prop(i, "opts");
            build_profile_from_ticks(&ticks, &tp, &opts)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.mergeOfflineProfile" => {
            let off = prop(i, "offline");
            let inc = prop(i, "inc");
            merge_offline_profile(&off, &inc)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.lowLevelBadAction" => {
            let ticks = prop(i, "ticks");
            let tp = prop(i, "tpMap");
            let cfg = prop(i, "config");
            compute_low_level_bad_action(&ticks, &tp, &cfg)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.tinyLevelBadAction" => {
            let ticks = prop(i, "ticks");
            let tp = prop(i, "tpMap");
            let cfg = prop(i, "config");
            compute_tiny_level_bad_action(&ticks, &tp, &cfg)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.goodAction" => {
            let ticks = prop(i, "ticks");
            let tp = prop(i, "tpMap");
            let cfg = prop(i, "config");
            compute_good_action(&ticks, &tp, &cfg)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.mergeLowLevelBadAction" => {
            Ok(jval(&merge_low_level_bad_action(
                &prop(i, "o"),
                &prop(i, "i"),
            )))
        }
        "wallet.mergeGoodAction" => {
            Ok(jval(&merge_good_action(&prop(i, "o"), &prop(i, "i"))))
        }
        "wallet.defaultParams" => Ok(jval(&default_params())),
        "wallet.strategyKeys" => Ok(jval(&JsVal::array(
            strategy_names()
                .into_iter()
                .map(|s| JsVal::str(s))
                .collect(),
        ))),
        "wallet.scoreProfile" => {
            let profile = prop(i, "profile");
            let opts = prop(i, "opts");
            let bh = call_bad_human(i);
            score_profile(&profile, &opts, bh.as_ref())
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.applyLowFloatPenalty" => {
            let prev = prop(i, "prev");
            let ctx = prop(i, "ctx");
            let params = prop(i, "params");
            apply_low_float_penalty(&prev, &ctx, &params)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.aggregateTokenScore" => {
            let sh = prop(i, "scoredHolders");
            let hf = prop(i, "holdingFactors");
            let ws = prop(i, "walletScore");
            let po = prop(i, "paramsOverride");
            aggregate_token_score(&sh, &hf, &ws, &po)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.scoreTokenFromHolders" => {
            let raw = prop(i, "walletProfiles");
            let mut profiles: Vec<JsVal> = match &raw {
                JsVal::Array(a) => a.to_vec(),
                _ => return Err(map_err("walletProfiles is not iterable".to_string())),
            };
            let hf = prop(i, "holdingFactors");
            let ws = prop(i, "walletScore");
            let po = prop(i, "paramsOverride");
            let bh = call_bad_human(i);
            let res = score_token_from_holders(&mut profiles, &hf, &ws, &po, bh.as_ref())
                .map_err(map_err)?;
            Ok(jobj(vec![
                ("result", jval(&res)),
                ("walletProfiles", jval(&JsVal::array(profiles))),
            ]))
        }
        "wallet.classifyHolderDetail" => {
            let p = prop(i, "profile");
            let bh = call_bad_human(i);
            classify_holder_detail(&p, bh.as_ref())
                .map(|d| jval(&d.to_jsval()))
                .map_err(map_err)
        }
        "wallet.classifyHolder" => {
            let p = prop(i, "profile");
            let bh = call_bad_human(i);
            classify_holder(&p, bh.as_ref())
                .map(|b| jval(&JsVal::str(b)))
                .map_err(map_err)
        }
        "wallet.zhuangSubtype" => {
            let p = prop(i, "profile");
            let bh = call_bad_human(i);
            zhuang_subtype(&p, bh.as_ref())
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.computeZhuangRetail" => {
            let sh = prop(i, "scoredHolders");
            let bh = call_bad_human(i);
            compute_zhuang_retail(&sh, bh.as_ref())
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.computeZhuangRetailRatio" => {
            Ok(jval(&compute_zhuang_retail_ratio(&prop(i, "zr"))))
        }
        "wallet.isSniperLikeProfile" => is_sniper_like(&prop(i, "profile"))
            .map(|b| jval(&JsVal::Bool(b)))
            .map_err(map_err),
        "wallet.normalizeTokenProfile" => {
            Ok(jval(&TpaGateService::normalize_token_profile(&prop(i, "r"))))
        }
        "wallet.packProfile" => {
            let built = prop(i, "built");
            let runtime = if has_own(i, "runtime") {
                prop(i, "runtime")
            } else {
                JsVal::Undefined
            };
            TpaGateService::pack_profile_with_runtime(&built, &runtime)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.normalizeTokenProfileRow" => {
            let r = prop(i, "r");
            cli_pure::normalize_token_profile_row(&r)
                .map(|v| jval(&v))
                .map_err(map_err)
        }
        "wallet.bucketOf" => {
            let a = prop(i, "addr");
            let s = str_of(&a);
            Ok(jnum(cli_pure::bucket_of(&s) as f64))
        }
        "wallet.bucketOfDistribution" => {
            let count_raw = to_num(&prop(i, "count"));
            let count = if count_raw == 0.0 { 1000 } else { count_raw as i64 };
            let mut counts = vec![0i64; 64];
            for idx in 0..count {
                let addr = format!("0x{:016x}", idx);
                let b = cli_pure::bucket_of(&addr);
                counts[b] += 1;
            }
            let min = counts.iter().copied().min().unwrap_or(0);
            let max = counts.iter().copied().max().unwrap_or(0);
            let zero = counts.iter().filter(|&&x| x == 0).count();
            Ok(jobj(vec![
                (
                    "counts",
                    Value::Array(counts.iter().map(|&x| jnum(x as f64)).collect()),
                ),
                ("min", jnum(min as f64)),
                ("max", jnum(max as f64)),
                ("zero", jnum(zero as f64)),
            ]))
        }
        "wallet.walletKey" => Ok(jval(&cli_pure::wallet_key(&prop(i, "tick")))),
        "wallet.makeVisitor" => run_make_visitor(i),
        "wallet.visitorGuard" => run_visitor_guard(),
        "wallet.tpaScenario" => run_tpa_scenario(i, input_raw),
        _ => Err(OpErr::Error(format!("harness: 未知 op \"{}\"", op))),
    }
}

fn run_make_visitor(i: &JsVal) -> Result<Value, OpErr> {
    let since_raw = prop(i, "sinceMs");
    let since = if since_raw.is_nullish() {
        None
    } else {
        Some(to_num(&since_raw))
    };
    let label_raw = prop(i, "label");
    let label = if label_raw.is_nullish() {
        "test".to_string()
    } else {
        str_of(&label_raw)
    };
    let ticks = match prop(i, "ticks") {
        JsVal::Array(a) => a.to_vec(),
        JsVal::String(s) => s.chars().map(|c| JsVal::String(c.to_string())).collect(),
        v if !v.js_truthy() => Vec::new(),
        _ => return Err(map_err("ticks is not iterable".to_string())),
    };
    let mut v = cli_pure::Visitor::new(since, &label);
    let mut calls: Vec<Value> = Vec::new();
    let mut logs: Vec<Value> = Vec::new();
    let mut threw: Option<String> = None;
    for t in ticks.iter() {
        let mut cb = |tt: &JsVal, bt: f64, w: &JsVal| {
            calls.push(jobj(vec![
                ("t", jval(tt)),
                ("bt", jnum(bt)),
                ("w", jval(w)),
            ]));
        };
        let mut log_lines = Vec::new();
        match v.visit(t, &mut cb, &mut log_lines) {
            Ok(()) => {}
            Err(e) => {
                threw = Some(e);
                for l in log_lines {
                    logs.push(Value::String(l));
                }
                break;
            }
        }
        for l in log_lines {
            logs.push(Value::String(l));
        }
    }
    let mut entries: Vec<(String, Value)> = vec![
        ("calls".to_string(), Value::Array(calls)),
        ("logs".to_string(), Value::Array(logs)),
    ];
    if let Some(e) = threw {
        entries.push(("threw".to_string(), err_encoded(&e)));
    }
    Ok(jobj_dyn(entries))
}

fn run_visitor_guard() -> Result<Value, OpErr> {
    let mut v = cli_pure::Visitor::new(None, "guard");
    let tick = JsVal::object();
    let mut logs: Vec<Value> = Vec::new();
    let mut threw: Option<String> = None;
    let mut thrown_at: Option<u64> = None;
    let mut cb = |_t: &JsVal, _bt: f64, _w: &JsVal| {};
    for idx in 1..=20_000_001u64 {
        let mut log_lines = Vec::new();
        match v.visit(&tick, &mut cb, &mut log_lines) {
            Ok(()) => {
                for l in log_lines {
                    logs.push(Value::String(l));
                }
            }
            Err(e) => {
                for l in log_lines {
                    logs.push(Value::String(l));
                }
                threw = Some(e);
                thrown_at = Some(idx);
                break;
            }
        }
    }
    let threw_val = match threw {
        Some(e) => err_encoded(&e),
        None => Value::Null,
    };
    let thrown_at_val = match thrown_at {
        Some(x) => jnum(x as f64),
        None => Value::Null,
    };
    Ok(jobj(vec![
        ("logs", Value::Array(logs)),
        ("threw", threw_val),
        ("thrownAt", thrown_at_val),
    ]))
}

// ───────────────────────── TPA scenario ─────────────────────────

struct ClientState {
    get_client_calls: usize,
    mode: String,
}

#[derive(Clone)]
struct ScenarioClient {
    state: Rc<RefCell<ClientState>>,
}

impl ClientProvider for ScenarioClient {
    fn get_client(&mut self) -> Result<(), String> {
        let mut st = self.state.borrow_mut();
        st.get_client_calls += 1;
        if st.mode == "getterThrow" {
            return Err("client getter boom".to_string());
        }
        Ok(())
    }
}

/// FakeDb wrapper implementing TickStore with shared state.
struct TickWrapper {
    db: Arc<Mutex<FakeDb>>,
}

impl TickStore for TickWrapper {
    fn select_latest_tick_id(&mut self) -> Result<Option<f64>, String> {
        self.db.lock().map_err(|_| "db lock".to_string())?.select_latest_tick_id()
    }
    fn select_ticks_before_id(&mut self, last_id: f64, limit: usize) -> Result<Vec<JsVal>, String> {
        self.db.lock().map_err(|_| "db lock".to_string())?.select_ticks_before_id(last_id, limit)
    }
    fn fetch_wallet_ticks(
        &mut self,
        address: &str,
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.db.lock().map_err(|_| "db lock".to_string())?.fetch_wallet_ticks(
            address, after_id, since_iso, as_of_iso, limit,
        )
    }
    fn fetch_wallet_ticks_batch(
        &mut self,
        addresses: &[String],
        after_id: f64,
        since_iso: &str,
        as_of_iso: &str,
        limit: usize,
    ) -> Result<Vec<JsVal>, String> {
        self.db.lock().map_err(|_| "db lock".to_string())?.fetch_wallet_ticks_batch(
            addresses, after_id, since_iso, as_of_iso, limit,
        )
    }
}

struct ProfileWrapper {
    db: Arc<Mutex<FakeDb>>,
}

impl TokenProfileRepo for ProfileWrapper {
    fn query_token_profile_chunk(&self, batch: &[String]) -> Result<Vec<JsVal>, String> {
        self.db.lock().map_err(|_| "db lock".to_string())?.query_token_profile_chunk(batch)
    }
}

struct ThrowingStore;
impl TickStore for ThrowingStore {
    fn select_latest_tick_id(&mut self) -> Result<Option<f64>, String> {
        Err("DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）".to_string())
    }
    fn select_ticks_before_id(&mut self, _l: f64, _n: usize) -> Result<Vec<JsVal>, String> {
        Err("DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）".to_string())
    }
    fn fetch_wallet_ticks(
        &mut self,
        _a: &str,
        _id: f64,
        _s: &str,
        _as: &str,
        _n: usize,
    ) -> Result<Vec<JsVal>, String> {
        Err("DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）".to_string())
    }
    fn fetch_wallet_ticks_batch(
        &mut self,
        _a: &[String],
        _id: f64,
        _s: &str,
        _as: &str,
        _n: usize,
    ) -> Result<Vec<JsVal>, String> {
        Err("DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）".to_string())
    }
}
impl TokenProfileRepo for ThrowingStore {
    fn query_token_profile_chunk(&self, _b: &[String]) -> Result<Vec<JsVal>, String> {
        Err("DB_ACCESS: fake client from() 被触碰（零 DB 红线被破坏）".to_string())
    }
}

fn map_from_pairs(v: &JsVal) -> Option<indexmap::IndexMap<String, JsVal>> {
    if v.is_nullish() {
        return None;
    }
    let mut m = indexmap::IndexMap::new();
    if let Some(pairs) = as_map_entries(v) {
        for (k, val) in pairs {
            m.insert(str_of(&k), val);
        }
        return Some(m);
    }
    if let JsVal::Array(items) = v {
        for it in items.iter() {
            if let JsVal::Array(pair) = it {
                if pair.len() >= 2 {
                    m.insert(str_of(&pair[0]), pair[1].clone());
                }
            }
        }
        return Some(m);
    }
    if let JsVal::Object(es) = v {
        for (k, val) in es.iter() {
            m.insert(k.clone(), val.clone());
        }
        return Some(m);
    }
    None
}

fn fa_state_from(v: &JsVal) -> FaStateView {
    let net = if has_own(v, "_walletNetTokens") {
        prop(v, "_walletNetTokens")
    } else {
        prop(v, "walletNetTokens")
    };
    let routed = if has_own(v, "_walletRoutedBuyBnb") {
        prop(v, "_walletRoutedBuyBnb")
    } else {
        prop(v, "walletRoutedBuyBnb")
    };
    let creator_raw = prop(v, "creatorAddress");
    let creator_address = if creator_raw.js_truthy() {
        Some(str_of(&creator_raw))
    } else {
        None
    };
    FaStateView {
        wallet_net_tokens: map_from_pairs(&net),
        wallet_routed_buy_bnb: map_from_pairs(&routed),
        creator_address,
        total_supply: Some(prop(v, "totalSupply")),
        total_buy_tokens: Some(prop(v, "totalBuyTokens")),
        total_sell_tokens: Some(prop(v, "totalSellTokens")),
    }
}

fn stat_entry(op: &str, value: Value, db: Value, delta: i64) -> Value {
    jobj(vec![
        ("op", Value::String(op.to_string())),
        ("value", value),
        ("db", db),
        ("getClientCallsDelta", jnum(delta as f64)),
    ])
}

fn run_tpa_scenario(i: &JsVal, _input_raw: &Value) -> Result<Value, OpErr> {
    let config = prop(i, "config");
    let deps_raw = prop(i, "deps");
    let align = prop(&deps_raw, "alignClassifiedAsOf").js_truthy();
    let clock_spec = prop(i, "clock");
    let clock = if matches!(clock_spec, JsVal::Undefined) {
        SharedClock::new(&json!({"mode":"fixed","value":0.0}))
    } else {
        SharedClock::new(&jval(&clock_spec))
    };
    let logger = SharedLogger::new();
    let client_state = Rc::new(RefCell::new(ClientState {
        get_client_calls: 0,
        mode: "throwing".to_string(),
    }));
    let deps = richer_analysis::tpa_io::TpaDeps {
        clock: Box::new(clock.clone()),
        logger: Box::new(logger.clone()),
        profile_builder: Box::new(
            richer_analysis::wallet::tpa_adapter::RealWalletProfileBuilder,
        ),
        scorer: Box::new(richer_analysis::wallet::tpa_adapter::RealWalletScorer::default()),
        align_classified_as_of: align,
        client_provider: Some(Box::new(ScenarioClient {
            state: client_state.clone(),
        })),
    };
    let mut svc = match TpaGateService::new(&config, deps) {
        Ok(s) => s,
        Err(e) => return Err(map_err(e)),
    };
    let mut steps_out: Vec<Value> = Vec::new();
    let steps = match prop(i, "steps") {
        JsVal::Array(a) => a.to_vec(),
        _ => Vec::new(),
    };
    for step in steps.iter() {
        let op = str_of(&prop(step, "op"));
        let before_calls = client_state.borrow().get_client_calls as i64;
        let mut db_stats: Value = Value::Null;
        let db_spec = prop(step, "db");
        let max_queries = if has_own(step, "maxQueries") {
            to_num(&prop(step, "maxQueries")) as usize
        } else {
            8
        };
        let result: Result<Value, String>;
        match op.as_str() {
            "setNow" => {
                clock.set_now(to_num(&prop(step, "value")));
                result = Ok(jnum(clock.now()));
            }
            "setGetClientMode" => {
                let mode_val = prop(step, "mode");
                let mode = if mode_val.is_nullish() {
                    "throwing".to_string()
                } else {
                    str_of(&mode_val)
                };
                client_state.borrow_mut().mode = mode.clone();
                result = Ok(jval(&JsVal::str(mode)));
            }
            "presetCache" => {
                if let JsVal::Array(wps) = prop(step, "walletProfiles") {
                    for pair in wps.iter() {
                        if let JsVal::Array(kv) = pair {
                            if kv.len() >= 2 {
                                let addr = str_of(&kv[0]);
                                let entry = &kv[1];
                                let ts = to_num(&prop(entry, "ts"));
                                let profile = prop(entry, "profile");
                                svc.wallet_profile_cache.insert(addr, (ts, profile));
                            }
                        }
                    }
                }
                if let JsVal::Array(tps) = prop(step, "tokenProfiles") {
                    for pair in tps.iter() {
                        if let JsVal::Array(kv) = pair {
                            if kv.len() >= 2 {
                                let tok = str_of(&kv[0]);
                                svc.token_profile_cache.insert(tok, kv[1].clone());
                            }
                        }
                    }
                }
                result = Ok(jobj(vec![
                    ("walletCache", jnum(svc.wallet_profile_cache.len() as f64)),
                    ("tokenCache", jnum(svc.token_profile_cache.len() as f64)),
                ]));
            }
            "setWalletTicksIndex" => {
                let ticks = prop(step, "ticks");
                let n = svc.set_wallet_ticks_index(&ticks);
                result = Ok(jnum(n as f64));
            }
            "initWalletTicksBuffer" => {
                svc.init_wallet_ticks_buffer();
                result = Ok(jval(&JsVal::Undefined));
            }
            "ingestWalletTick" => {
                let tick = prop(step, "tick");
                svc.ingest_wallet_tick(&tick);
                result = Ok(jval(&JsVal::Undefined));
            }
            "setBadHuman" => {
                let addrs = prop(step, "addresses");
                let snap = bad_human_from(&addrs);
                svc.set_bad_human_snapshot(snap);
                result = Ok(Value::Null);
            }
            "packProfile" => {
                let built = prop(step, "built");
                let runtime = if has_own(step, "runtime") {
                    prop(step, "runtime")
                } else {
                    JsVal::Undefined
                };
                result = TpaGateService::pack_profile_with_runtime(&built, &runtime)
                    .map(|v| jval(&v));
            }
            "normalizeTokenProfile" => {
                let r = prop(step, "r");
                result = Ok(jval(&TpaGateService::normalize_token_profile(&r)));
            }
            "buildProfileFromTicks" => {
                let ticks = match prop(step, "ticks") {
                    JsVal::Array(a) => a.to_vec(),
                    _ => Vec::new(),
                };
                let as_of = to_num(&prop(step, "asOfMs"));
                let opts = prop(step, "opts");
                let cached_only = prop(&opts, "cachedOnly").js_truthy();
                let has_db = !db_spec.is_nullish();
                if has_db {
                    let db = Arc::new(Mutex::new(FakeDb::new(&jval(&db_spec))));
                    let mut pw = ProfileWrapper { db: db.clone() };
                    let r = svc.build_profile_from_ticks(
                        &ticks,
                        as_of,
                        cached_only,
                        Some(&mut pw as &mut dyn TokenProfileRepo),
                    );
                    db_stats = lock_stats(&db, max_queries);
                    result = r.map(|v| jval(&v));
                } else {
                    result = svc
                        .build_profile_from_ticks(&ticks, as_of, cached_only, None)
                        .map(|v| jval(&v));
                }
            }
            "computeWalletProfilesBatch" => {
                let holders = holders_from(&prop(step, "holders"));
                let as_of = to_num(&prop(step, "asOfTime"));
                let has_db = !db_spec.is_nullish();
                if has_db {
                    let db = Arc::new(Mutex::new(FakeDb::new(&jval(&db_spec))));
                    let mut tw = TickWrapper { db: db.clone() };
                    let mut pw = ProfileWrapper { db: db.clone() };
                    let r = svc.compute_wallet_profiles_batch_with_sources(
                        &holders,
                        as_of,
                        Some(&mut tw as &mut dyn TickStore),
                        Some(&mut pw as &mut dyn TokenProfileRepo),
                    );
                    db_stats = lock_stats(&db, max_queries);
                    result = r.map(|v| jval(&JsVal::array(v)));
                } else {
                    result = svc
                        .compute_wallet_profiles_batch_with_sources(&holders, as_of, None, None)
                        .map(|v| jval(&JsVal::array(v)));
                }
            }
            "computeWalletProfile" => {
                let address = str_of(&prop(step, "address"));
                let as_of = to_num(&prop(step, "asOfTime"));
                let opts = prop(step, "opts");
                let collect = prop(&opts, "collectBreakdown").js_truthy();
                let has_db = !db_spec.is_nullish();
                if has_db {
                    let db = Arc::new(Mutex::new(FakeDb::new(&jval(&db_spec))));
                    let mut tw = TickWrapper { db: db.clone() };
                    let mut pw = ProfileWrapper { db: db.clone() };
                    let r = svc.compute_wallet_profile(
                        &mut tw,
                        &mut pw,
                        &address,
                        as_of,
                        collect,
                    );
                    db_stats = lock_stats(&db, max_queries);
                    result = r.map(|v| jval(&v));
                } else {
                    let mut tw = ThrowingStore;
                    let mut pw = ThrowingStore;
                    result = svc
                        .compute_wallet_profile(&mut tw, &mut pw, &address, as_of, collect)
                        .map(|v| jval(&v));
                }
            }
            "fetchAndBuildProfile" => {
                let address = str_of(&prop(step, "address"));
                let as_of = to_num(&prop(step, "asOfTime"));
                let opts = prop(step, "opts");
                let collect = prop(&opts, "collectBreakdown").js_truthy();
                let has_db = !db_spec.is_nullish();
                if has_db {
                    let db = Arc::new(Mutex::new(FakeDb::new(&jval(&db_spec))));
                    let mut tw = TickWrapper { db: db.clone() };
                    let mut pw = ProfileWrapper { db: db.clone() };
                    let r = svc.fetch_and_build_profile(
                        &mut tw,
                        &mut pw,
                        &address,
                        as_of,
                        collect,
                    );
                    db_stats = lock_stats(&db, max_queries);
                    result = r.map(|v| jval(&v));
                } else {
                    let mut tw = ThrowingStore;
                    let mut pw = ThrowingStore;
                    result = svc
                        .fetch_and_build_profile(&mut tw, &mut pw, &address, as_of, collect)
                        .map(|v| jval(&v));
                }
            }
            "computeHolderMetrics" => {
                let top = holders_from(&prop(step, "topHolders"));
                let fa = fa_state_from(&prop(step, "faState"));
                let as_of = to_num(&prop(step, "asOfTime"));
                let has_db = !db_spec.is_nullish();
                if has_db {
                    let db = Arc::new(Mutex::new(FakeDb::new(&jval(&db_spec))));
                    let mut tw = TickWrapper { db: db.clone() };
                    let mut pw = ProfileWrapper { db: db.clone() };
                    let r = svc.compute_holder_metrics_with_sources(
                        &top,
                        &fa,
                        as_of,
                        Some(&mut tw as &mut dyn TickStore),
                        Some(&mut pw as &mut dyn TokenProfileRepo),
                    );
                    db_stats = lock_stats(&db, max_queries);
                    result = r.map(|v| jval(&v));
                } else {
                    result = svc
                        .compute_holder_metrics_with_sources(&top, &fa, as_of, None, None)
                        .map(|v| jval(&v));
                }
            }
            "computeWalletScores" => {
                let mut profiles = match prop(step, "walletProfiles") {
                    JsVal::Array(a) => a.to_vec(),
                    _ => Vec::new(),
                };
                let hf = prop(step, "holdingFactors");
                match svc.compute_wallet_scores(&mut profiles, &hf) {
                    Ok(res) => {
                        result = Ok(jobj(vec![
                            ("result", jval(&res)),
                            ("walletProfiles", jval(&JsVal::array(profiles))),
                        ]));
                    }
                    Err(e) => result = Err(e),
                }
            }
            "state" => {
                let w_keys: Vec<Value> = svc
                    .wallet_profile_cache
                    .keys()
                    .cloned()
                    .map(Value::String)
                    .collect();
                let t_keys: Vec<Value> = svc
                    .token_profile_cache
                    .keys()
                    .cloned()
                    .map(Value::String)
                    .collect();
                let w_len = w_keys.len();
                let w_out: Vec<Value> = if w_len <= 20 {
                    w_keys
                } else {
                    let mut v: Vec<Value> = w_keys.iter().take(5).cloned().collect();
                    v.push(Value::String("...".to_string()));
                    v.extend(w_keys.iter().rev().take(5).rev().cloned());
                    v
                };
                let t_len = t_keys.len();
                let t_out: Vec<Value> = if t_len <= 300 {
                    t_keys
                } else {
                    let mut v: Vec<Value> = t_keys.iter().take(5).cloned().collect();
                    v.push(Value::String("...".to_string()));
                    v.extend(t_keys.iter().rev().take(5).rev().cloned());
                    v
                };
                let wallet_ticks = svc
                    .wallet_ticks_preloaded
                    .as_ref()
                    .map(|m| jnum(m.len() as f64))
                    .unwrap_or(Value::Null);
                let token_ticks = svc
                    .token_ticks_preloaded
                    .as_ref()
                    .map(|m| jnum(m.len() as f64))
                    .unwrap_or(Value::Null);
                result = Ok(jobj(vec![
                    (
                        "walletProfileCache",
                        jobj(vec![
                            ("size", jnum(w_len as f64)),
                            ("keys", Value::Array(w_out)),
                        ]),
                    ),
                    (
                        "tokenProfileCache",
                        jobj(vec![
                            ("size", jnum(t_len as f64)),
                            ("keys", Value::Array(t_out)),
                        ]),
                    ),
                    ("walletTicks", wallet_ticks),
                    ("tokenTicks", token_ticks),
                    ("liveTicksTrimmedRows", jnum(svc.live_ticks_trimmed_rows)),
                ]));
            }
            other => {
                result = Err(format!("harness: 未知 scenario step {}", other));
            }
        }
        let after_calls = client_state.borrow().get_client_calls as i64;
        let value = match result {
            Ok(v) => v,
            Err(e) => err_encoded(&e),
        };
        steps_out.push(stat_entry(&op, value, db_stats, after_calls - before_calls));
    }
    let logs = logger.logs();
    let total_calls = client_state.borrow().get_client_calls as f64;
    Ok(jobj(vec![
        ("steps", Value::Array(steps_out)),
        ("logs", Value::Array(logs)),
        ("getClientCalls", jnum(total_calls)),
    ]))
}

fn lock_stats(db: &Arc<Mutex<FakeDb>>, cap: usize) -> Value {
    match db.lock() {
        Ok(g) => g.stats(Some(cap)),
        Err(p) => p.into_inner().stats(Some(cap)),
    }
}

fn holders_from(v: &JsVal) -> Vec<(String, JsVal)> {
    let mut out = Vec::new();
    if let JsVal::Array(items) = v {
        for it in items.iter() {
            let addr = str_of(&prop(it, "address"));
            let net = prop(it, "net");
            out.push((addr, net));
        }
    }
    out
}

const _: fn() = || {
    let _ = err_name;
    let _ = jsval_truthy_or_null;
    let _ = HashMap::<String, String>::new();
};
