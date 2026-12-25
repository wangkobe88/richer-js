//! `scripts/buy-point/build-set.mjs` — buy-point test-set builder (BP1/BP3).
//!
//! DB access goes through the injected [`BuildSetGateway`] trait (tests use a
//! fake PostgREST-shaped gateway; production injects a real transport). Zero
//! network/DB in pure paths. Implements DIV-M3-TOOLS-001: `loadLadderLegs`
//! reads `strategy_library.definition.buyLegs` (v2 schema, no `legs` column).

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::buy_point_lib::{
    build_episodes, build_trade_points, compute_forward_returns, dedupe_buy_signals,
    episode_pnl_bnb, filter_by_cheat_grades, quote_token_of, FWD_HORIZONS_SEC,
};
use richer_analysis::cheat_regression_lib::anchor_count_at;
use richer_analysis::jsutil::{js_or_zero, obj_set, prop, to_num};
use richer_analysis::jstime::{date_parse_value, to_iso_string};
use richer_analysis::v8_sort::v8_sort_by;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::mine_ladder::mine_ladder_points;
use crate::tools_json::compact_stringify;

const TICK_PAGE: usize = 4000;
const TICK_PAGES_MAX: usize = 15;
const CHEAT_IN_BATCH: usize = 25;
const PAGE_ROWS: usize = 1000;
const DEFAULT_LEGS_LIB: &str = "signal-source-ladder-v1";
const FWD_HORIZONS: [f64; 3] = FWD_HORIZONS_SEC;

/// Injected DB gateway for `buy-point build-set`.
pub trait BuildSetGateway {
    /// `experiments` select id,experiment_name,created_at `.in('id', ids)`.
    fn experiments_by_ids(&mut self, ids: &[String]) -> Result<Vec<JsVal>, String>;
    /// `experiments` select id,experiment_name,created_at `.eq('trading_mode','live').order(created_at,desc).limit(n)`.
    fn latest_live_experiments(&mut self, limit: usize) -> Result<Vec<JsVal>, String>;
    /// `strategy_signals` page: select id,token_address,token_symbol,created_at,metadata
    /// where experiment_id + signal_type=BUY order created_at asc,id asc range(from,to).
    fn signals_page(&mut self, exp_id: &str, from: usize, to: usize) -> Result<Vec<JsVal>, String>;
    /// `trades` page: select id,token_address,input_currency,input_amount,output_amount,executed_at,created_at,signal_id
    /// where experiment_id + trade_direction=buy + success=true order created_at asc,id asc range(from,to).
    fn trades_page(&mut self, exp_id: &str, from: usize, to: usize) -> Result<Vec<JsVal>, String>;
    /// `strategy_signals` select id,metadata `.in('id', ids)` (chunk ≤100).
    fn signal_meta_by_ids(&mut self, ids: &[JsVal]) -> Result<Vec<JsVal>, String>;
    /// `cheat_detection` select token_address,analyzed_at,snapshot_digest
    /// where is_valid=true + token_address in batch order analyzed_at desc limit 1000.
    fn cheat_grade_rows(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String>;
    /// `strategy_library` select id,name,version,definition `.eq('name', name).maybeSingle()`.
    fn strategy_library_by_name(&mut self, name: &str) -> Result<Option<JsVal>, String>;
    /// `wss_events` select platform,payload,block_time where kind=token_create + token order id asc limit 5.
    fn token_create_rows(&mut self, token: &str) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` window page: select TICK_COLS where token + block_time>=start + <=end
    /// + id>anchor_id order id asc limit(limit).
    fn ticks_page(
        &mut self,
        token: &str,
        start_iso: &str,
        end_iso: &str,
        anchor_id: f64,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `trades` select id,trade_direction,success,input_amount,output_amount,created_at,executed_at,signal_id
    /// where experiment_id + token_address order created_at asc limit 2001.
    fn trade_join_rows(&mut self, exp_id: &str, token: &str) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableBuildSetGateway;
impl BuildSetGateway for UnavailableBuildSetGateway {
    fn experiments_by_ids(&mut self, _ids: &[String]) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线（需宿主注入 BuildSetGateway）".into())
    }
    fn latest_live_experiments(&mut self, _n: usize) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn signals_page(&mut self, _e: &str, _f: usize, _t: usize) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn trades_page(&mut self, _e: &str, _f: usize, _t: usize) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn signal_meta_by_ids(&mut self, _ids: &[JsVal]) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn cheat_grade_rows(&mut self, _tokens: &[String]) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn strategy_library_by_name(&mut self, _name: &str) -> Result<Option<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn token_create_rows(&mut self, _token: &str) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn ticks_page(
        &mut self,
        _t: &str,
        _s: &str,
        _e: &str,
        _a: f64,
        _l: usize,
    ) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
    fn trade_join_rows(&mut self, _e: &str, _t: &str) -> Result<Vec<JsVal>, String> {
        Err("build-set: 真实 DB 网关未接线".into())
    }
}

pub struct BuildSetEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn BuildSetGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

#[derive(Debug)]
enum BsErr {
    Usage(String, i32),
    Plain(String, i32),
    Fatal(String),
}

impl BsErr {
    fn emit(self, stderr: &mut Vec<String>) -> i32 {
        match self {
            BsErr::Usage(m, c) | BsErr::Plain(m, c) => {
                stderr.push(m);
                c
            }
            BsErr::Fatal(m) => {
                stderr.push(format!("❌ {}", m));
                1
            }
        }
    }
}

fn throw_error(msg: impl Into<String>) -> BsErr {
    BsErr::Fatal(format!("Error: {}", msg.into()))
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn utf16_len(s: &str) -> usize {
    s.encode_utf16().count()
}

fn utf16_slice(s: &str, start: usize, end: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    let a = start.min(units.len());
    let b = end.min(units.len());
    if b <= a {
        return String::new();
    }
    String::from_utf16_lossy(&units[a..b])
}

fn pad_end(s: &str, n: usize) -> String {
    let len = utf16_len(s);
    if len >= n {
        s.to_string()
    } else {
        format!("{}{}", s, " ".repeat(n - len))
    }
}

fn locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn map_key(v: &JsVal) -> String {
    match v {
        JsVal::String(s) => format!("s:{}", s),
        JsVal::Number(n) => format!("n:{:016x}", n.to_bits()),
        JsVal::Bool(b) => format!("b:{}", b),
        JsVal::Null => "null".into(),
        JsVal::Undefined => "undef".into(),
        _ => format!("o:{}", v.js_to_string()),
    }
}

fn arr_items(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(a) => (**a).clone(),
        _ => Vec::new(),
    }
}

fn arr_slice<'a>(v: &'a JsVal) -> &'a [JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn js_min(vals: &[f64]) -> f64 {
    if vals.is_empty() {
        return f64::INFINITY;
    }
    let mut m = f64::INFINITY;
    for v in vals {
        if v.is_nan() {
            return f64::NAN;
        }
        if *v < m {
            m = *v;
        }
    }
    m
}

fn js_max(vals: &[f64]) -> f64 {
    if vals.is_empty() {
        return f64::NEG_INFINITY;
    }
    let mut m = f64::NEG_INFINITY;
    for v in vals {
        if v.is_nan() {
            return f64::NAN;
        }
        if *v > m {
            m = *v;
        }
    }
    m
}

struct BuildArgs {
    name: String,
    source: String,
    exps: Vec<String>,
    live_exp_count: f64,
    dedupe_sec: f64,
    horizon_min: f64,
    limit_exp: f64,
    legs_lib: String,
    exclude_legs: String,
    keep_cheat: bool,
    tick_time_from_meta: bool,
}

fn parse_args(argv: &[String]) -> Result<BuildArgs, BsErr> {
    let mut name = String::new();
    let mut source = "trades".to_string();
    let mut exps: Vec<String> = Vec::new();
    let mut live_exp_count = 3.0f64;
    let mut dedupe_sec: Option<f64> = None;
    let mut horizon_min = 15.0f64;
    let mut limit_exp = 5000.0f64;
    let mut legs_lib = DEFAULT_LEGS_LIB.to_string();
    let mut exclude_legs = String::new();
    let mut keep_cheat = false;
    let mut tick_time_from_meta = false;
    let mut i = 0usize;
    let next_str = |argv: &[String], idx: &mut usize| -> String {
        *idx += 1;
        argv.get(*idx).cloned().unwrap_or_default()
    };
    let next_num = |argv: &[String], idx: &mut usize| -> f64 {
        *idx += 1;
        match argv.get(*idx) {
            Some(s) => {
                if s.is_empty() {
                    0.0
                } else {
                    jsnum::parse_float(s)
                }
            }
            None => f64::NAN,
        }
    };
    while i < argv.len() {
        let a = argv[i].as_str();
        match a {
            "--name" => name = next_str(argv, &mut i),
            "--source" => source = next_str(argv, &mut i),
            "--keep-cheat" => keep_cheat = true,
            "--tick-time-from-meta" => tick_time_from_meta = true,
            "--exps" => {
                let raw = next_str(argv, &mut i);
                exps = raw
                    .split(',')
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect();
            }
            "--live-exp-count" => live_exp_count = next_num(argv, &mut i),
            "--dedupe-sec" => dedupe_sec = Some(next_num(argv, &mut i)),
            "--horizon-min" => horizon_min = next_num(argv, &mut i),
            "--limit-exp" => limit_exp = next_num(argv, &mut i),
            "--legs-lib" => legs_lib = next_str(argv, &mut i),
            "--exclude-legs" => exclude_legs = next_str(argv, &mut i),
            other => return Err(BsErr::Usage(format!("未知参数: {}", other), 2)),
        }
        i += 1;
    }
    if name.is_empty() {
        return Err(BsErr::Usage(
            "用法: build-set.mjs --name <set> [--source trades|signals] [--exps id,...] [--live-exp-count 3] [--dedupe-sec N] [--horizon-min 15] [--legs-lib <name|none>] [--exclude-legs 腿名1,腿名2] [--keep-cheat] [--tick-time-from-meta]".into(),
            2,
        ));
    }
    if source != "trades" && source != "signals" {
        return Err(BsErr::Usage("--source 须 trades|signals".into(), 2));
    }
    let dedupe_sec_v = match dedupe_sec {
        Some(v) => v,
        None => {
            if source == "trades" {
                0.0
            } else {
                60.0
            }
        }
    };
    if !(dedupe_sec_v.is_finite() && dedupe_sec_v.fract() == 0.0) || dedupe_sec_v < 0.0 {
        return Err(BsErr::Usage(
            "--dedupe-sec 须为 ≥0 整数（0=不去重）".into(),
            2,
        ));
    }
    if !(live_exp_count.is_finite() && live_exp_count.fract() == 0.0) || live_exp_count < 1.0 {
        return Err(BsErr::Usage("--live-exp-count 须为正整数".into(), 2));
    }
    if !horizon_min.is_finite() || horizon_min < 15.0 {
        return Err(BsErr::Usage(
            "--horizon-min ≥15（前向 horizon 900s 须被 ticks 窗盖住）".into(),
            2,
        ));
    }
    Ok(BuildArgs {
        name,
        source,
        exps,
        live_exp_count,
        dedupe_sec: dedupe_sec_v,
        horizon_min,
        limit_exp,
        legs_lib,
        exclude_legs,
        keep_cheat,
        tick_time_from_meta,
    })
}

struct OrderedMap<V> {
    order: Vec<String>,
    map: HashMap<String, V>,
}

impl<V> OrderedMap<V> {
    fn new() -> Self {
        Self {
            order: Vec::new(),
            map: HashMap::new(),
        }
    }
    fn contains(&self, k: &str) -> bool {
        self.map.contains_key(k)
    }
    fn get(&self, k: &str) -> Option<&V> {
        self.map.get(k)
    }
    fn insert(&mut self, k: String, v: V) {
        if !self.map.contains_key(&k) {
            self.order.push(k.clone());
        }
        self.map.insert(k, v);
    }
    fn entry_or_insert_with<F: FnOnce() -> V>(&mut self, k: &str, f: F) -> &mut V {
        if !self.map.contains_key(k) {
            self.order.push(k.to_string());
        }
        match self.map.entry(k.to_string()) {
            std::collections::hash_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::hash_map::Entry::Vacant(e) => e.insert(f()),
        }
    }
    fn len(&self) -> usize {
        self.order.len()
    }
    fn iter(&self) -> impl Iterator<Item = (&String, &V)> {
        self.order
            .iter()
            .filter_map(|k| self.map.get(k).map(|v| (k, v)))
    }
}

struct Ladder {
    lib_id: JsVal,
    lib_name: JsVal,
    lib_version: JsVal,
    legs: Vec<JsVal>,
    legs_val: JsVal,
}

struct TradeJoin {
    all: Vec<JsVal>,
    ep_of_trade: HashMap<String, JsVal>,
}

enum JoinErr {
    Throw(String),
    Exit(BsErr),
}

struct Runner<'a> {
    env: &'a mut BuildSetEnv,
    args: BuildArgs,
}

impl<'a> Runner<'a> {
    fn load_experiments(&mut self) -> Result<Vec<JsVal>, BsErr> {
        let mut rows: Vec<JsVal> = if !self.args.exps.is_empty() {
            let data = self
                .env
                .gateway
                .experiments_by_ids(&self.args.exps)
                .map_err(|e| throw_error(format!("experiments 查询失败: {}", e)))?;
            let missing: Vec<String> = self
                .args
                .exps
                .iter()
                .filter(|id| {
                    !data
                        .iter()
                        .any(|e| matches!(prop(e, "id"), JsVal::String(s) if s.as_str() == id.as_str()))
                })
                .cloned()
                .collect();
            if !missing.is_empty() {
                return Err(BsErr::Plain(
                    format!("实验不存在: {}", missing.join(",")),
                    2,
                ));
            }
            data
        } else {
            let lim = self.args.live_exp_count as usize;
            self.env
                .gateway
                .latest_live_experiments(lim)
                .map_err(|e| throw_error(format!("experiments 查询失败: {}", e)))?
        };
        v8_sort_by(&mut rows, |a, b| {
            let sa = prop(a, "created_at").js_to_string();
            let sb = prop(b, "created_at").js_to_string();
            locale_cmp(&sa, &sb)
        });
        Ok(rows)
    }

    fn fetch_all_paged<F>(
        &mut self,
        mut page: F,
        label: &str,
        table: &str,
    ) -> Result<Vec<JsVal>, BsErr>
    where
        F: FnMut(&mut dyn BuildSetGateway, usize, usize) -> Result<Vec<JsVal>, String>,
    {
        let mut rows: Vec<JsVal> = Vec::new();
        let mut from = 0usize;
        loop {
            let data = page(
                &mut *self.env.gateway,
                from,
                from + PAGE_ROWS - 1,
            )
            .map_err(|e| throw_error(format!("{} 查询失败({}): {}", table, label, e)))?;
            let n = data.len();
            rows.extend(data);
            if n < PAGE_ROWS {
                break;
            }
            if rows.len() as f64 > self.args.limit_exp {
                return Err(BsErr::Plain(
                    format!(
                        "{} 超 {} 帽（已拉 {}+）——--limit-exp 放宽或收窄实验",
                        label,
                        jsnum::number_to_string(self.args.limit_exp),
                        rows.len()
                    ),
                    1,
                ));
            }
            from += PAGE_ROWS;
        }
        Ok(rows)
    }

    fn patch_tick_time_axis(&mut self, points: &mut Vec<JsVal>) -> Result<(), BsErr> {
        let mut ids: Vec<JsVal> = Vec::new();
        let mut seen: HashSet<String> = HashSet::new();
        for p in points.iter() {
            let sid = prop(p, "signalId");
            if sid.js_truthy() {
                let k = map_key(&sid);
                if seen.insert(k) {
                    ids.push(sid);
                }
            }
        }
        let mut meta_by: HashMap<String, JsVal> = HashMap::new();
        for chunk in ids.chunks(100) {
            let rows = self
                .env
                .gateway
                .signal_meta_by_ids(chunk)
                .map_err(|e| {
                    throw_error(format!("signal 批查失败（tick-time-from-meta）: {}", e))
                })?;
            for s in rows {
                let md = prop(&s, "metadata");
                let md = if md.js_truthy() { md } else { JsVal::object() };
                meta_by.insert(map_key(&prop(&s, "id")), md);
            }
        }
        let mut patched = 0usize;
        let mut hint = 0usize;
        let mut fallback = 0usize;
        let mut no_sig = 0usize;
        for p in points.iter_mut() {
            let sid = prop(p, "signalId");
            let md = if sid.js_truthy() {
                meta_by.get(&map_key(&sid)).cloned().unwrap_or(JsVal::Undefined)
            } else {
                JsVal::Null
            };
            let raw_create = if md.js_truthy() {
                prop(&md, "tokenCreateTime")
            } else {
                JsVal::Null
            };
            let tok_create_ms = match &raw_create {
                JsVal::Number(n) if n.is_finite() => n * 1000.0,
                JsVal::String(s) if !s.is_empty() => date_parse_value(&raw_create),
                _ => f64::NAN,
            };
            let bp = if md.js_truthy() { prop(&md, "buyPoint") } else { JsVal::Undefined };
            let anchors = if bp.js_truthy() && prop(&bp, "anchors").js_truthy() {
                prop(&bp, "anchors")
            } else {
                JsVal::Null
            };
            let age = if anchors.js_truthy() {
                prop(&anchors, "tokenAgeSec")
            } else {
                JsVal::Null
            };
            let age_num = to_num(&age);
            if tok_create_ms.is_finite() && !is_nullish(&age) && age_num.is_finite() {
                let iso = to_iso_string(tok_create_ms + age_num * 1000.0)
                    .map_err(|e| BsErr::Fatal(format!("RangeError: {}", e)))?;
                obj_set(p, "anchorTimeIso", JsVal::String(iso));
                patched += 1;
            } else if !sid.js_truthy() {
                let created = prop(p, "created_at");
                obj_set(p, "anchorTimeIso", created);
                no_sig += 1;
            } else {
                let created = prop(p, "created_at");
                obj_set(p, "anchorTimeIso", created);
                fallback += 1;
            }
            let atc = if anchors.js_truthy() {
                prop(&anchors, "actTickCount")
            } else {
                JsVal::Null
            };
            if let JsVal::Number(n) = atc {
                if n.is_finite() && n.fract() == 0.0 && n >= 0.0 {
                    obj_set(p, "anchorTickHint", JsVal::Number(n));
                    hint += 1;
                }
            }
        }
        self.env.logs.push(format!(
            "tick 时间轴补丁（--tick-time-from-meta）: 时刻补 {} / 锚行数 hint {} / 回退（无 buyPoint/age）{} / 无 signalId {}",
            patched, hint, fallback, no_sig
        ));
        Ok(())
    }

    fn load_cheat_grades(&mut self, tokens: &[String]) -> Result<Vec<(String, String)>, BsErr> {
        let mut latest: Vec<(String, String)> = Vec::new();
        let mut latest_map: HashMap<String, usize> = HashMap::new();
        let mut batch_idx = 0usize;
        for batch in tokens.chunks(CHEAT_IN_BATCH) {
            let rows = self
                .env
                .gateway
                .cheat_grade_rows(batch)
                .map_err(|e| throw_error(format!("cheat_detection 查询失败: {}", e)))?;
            if rows.len() >= 1000 {
                self.env.stderr.push(format!(
                    "⚠ cheat_detection 批 {} 满 1000 行帽（截断只影响旧行）",
                    batch_idx
                ));
            }
            for r in rows {
                let tv = prop(&r, "token_address");
                let k = if tv.js_truthy() {
                    tv.js_to_string()
                } else {
                    String::new()
                }
                .to_lowercase();
                let sd = prop(&r, "snapshot_digest");
                let g = if sd.js_truthy() && prop(&sd, "grade").js_truthy() {
                    Some(prop(&sd, "grade").js_to_string())
                } else {
                    None
                };
                let (Some(g), false) = (g, k.is_empty()) else {
                    continue;
                };
                if let Some(pos) = latest_map.get(&k) {
                    let _ = pos;
                } else {
                    latest_map.insert(k.clone(), latest.len());
                    latest.push((k, g));
                }
            }
            batch_idx += 1;
        }
        Ok(latest)
    }

    fn load_ladder(&mut self) -> Result<Ladder, BsErr> {
        let name = self.args.legs_lib.clone();
        let row = self
            .env
            .gateway
            .strategy_library_by_name(&name)
            .map_err(|e| throw_error(format!("strategy_library 查询失败: {}", e)))?;
        let data = match row {
            Some(r) if r.js_truthy() => r,
            _ => {
                return Err(throw_error(format!(
                    "strategy_library 无条目 {}（--legs-lib 指定或先部署）",
                    name
                )))
            }
        };
        let def = prop(&data, "definition");
        if !matches!(def, JsVal::Object(_)) {
            return Err(throw_error(format!("库条目 {} definition 非对象", name)));
        }
        let buy_legs = prop(&def, "buyLegs");
        let raw_legs = match &buy_legs {
            JsVal::Array(a) => (**a).clone(),
            _ => {
                return Err(throw_error(format!(
                    "库条目 {} definition.buyLegs 非数组（须 v2 定义形状）",
                    name
                )))
            }
        };
        let mut legs: Vec<JsVal> = Vec::new();
        for (idx, l) in raw_legs.iter().enumerate() {
            if !l.js_truthy() || matches!(l, JsVal::Null | JsVal::Undefined) {
                return Err(throw_error(format!(
                    "库条目 {} 腿形状非法（condition 缺）",
                    name
                )));
            }
            let cond = prop(l, "condition");
            if !cond.js_truthy() {
                return Err(throw_error(format!(
                    "库条目 {} 腿形状非法（condition 缺）",
                    name
                )));
            }
            let p_num = to_num(&prop(l, "priority"));
            let priority = if p_num.is_finite() { p_num } else { idx as f64 };
            let id_v = prop(l, "id");
            let id = if id_v.js_truthy() {
                id_v
            } else {
                JsVal::String(format!("t{}", jsnum::number_to_string(priority)))
            };
            let desc = prop(l, "description");
            let desc = if desc.js_truthy() { desc } else { JsVal::Null };
            legs.push(JsVal::object_pairs([
                ("id", id),
                ("priority", JsVal::Number(priority)),
                ("condition", cond),
                ("description", desc),
            ]));
        }
        let legs_val = JsVal::array(legs.clone());
        Ok(Ladder {
            lib_id: prop(&data, "id"),
            lib_name: prop(&data, "name"),
            lib_version: prop(&data, "version"),
            legs,
            legs_val,
        })
    }

    fn load_token_meta(&mut self, token: &str) -> Result<JsVal, BsErr> {
        let rows = self
            .env
            .gateway
            .token_create_rows(token)
            .map_err(|e| throw_error(format!("wss_events 查询失败: {}", e)))?;
        let hit = rows.iter().find(|r| {
            let p = prop(r, "payload");
            p.js_truthy()
                && (prop(&p, "symbol").js_truthy()
                    || prop(&p, "name").js_truthy()
                    || prop(&p, "creator").js_truthy())
        });
        let empty = JsVal::object();
        let p = match hit {
            Some(h) => prop(h, "payload"),
            None => empty,
        };
        let created_at = {
            let btm = prop(&p, "blockTimeMs");
            if btm.js_truthy() {
                let ms = match &btm {
                    JsVal::Number(n) => *n,
                    JsVal::String(_) => date_parse_value(&btm),
                    _ => f64::NAN,
                };
                let iso = to_iso_string(ms).map_err(|e| BsErr::Fatal(format!("RangeError: {}", e)))?;
                JsVal::String(iso)
            } else if let Some(h) = hit {
                prop(h, "block_time")
            } else {
                JsVal::Null
            }
        };
        let or_null = |v: JsVal| if v.js_truthy() { v } else { JsVal::Null };
        let tx_hash = {
            let a = prop(&p, "txHash");
            if a.js_truthy() {
                a
            } else {
                or_null(prop(&p, "tx_hash"))
            }
        };
        let platform_hit = match hit {
            Some(h) => prop(h, "platform"),
            None => JsVal::Null,
        };
        let total_supply = {
            let ts = prop(&p, "totalSupply");
            if !is_nullish(&ts) {
                ts
            } else {
                let is_flapish = hit
                    .map(|h| {
                        matches!(prop(h, "platform"), JsVal::String(ref s) if s == "flap" || s == "gang")
                    })
                    .unwrap_or(false);
                if is_flapish {
                    JsVal::Number(1e9)
                } else {
                    JsVal::Null
                }
            }
        };
        Ok(JsVal::object_pairs([
            ("address", JsVal::String(token.to_string())),
            ("symbol", or_null(prop(&p, "symbol"))),
            ("name", or_null(prop(&p, "name"))),
            ("platform", platform_hit),
            ("createdAt", created_at),
            ("creatorAddress", or_null(prop(&p, "creator"))),
            ("createTxHash", tx_hash),
            ("totalSupply", total_supply),
        ]))
    }

    fn pull_ticks_window(
        &mut self,
        token: &str,
        start_iso: &str,
        end_iso: &str,
    ) -> Result<(JsVal, bool), BsErr> {
        let mut rows: Vec<JsVal> = Vec::new();
        let mut anchor_id = 0.0f64;
        for _page in 0..TICK_PAGES_MAX {
            let data = self
                .env
                .gateway
                .ticks_page(token, start_iso, end_iso, anchor_id, TICK_PAGE)
                .map_err(|e| {
                    throw_error(format!("wss_price_ticks 查询失败({}): {}", token, e))
                })?;
            let n = data.len();
            let last_id = data.last().map(|r| to_num(&prop(r, "id")));
            rows.extend(data);
            if n < TICK_PAGE {
                return Ok((JsVal::array(chain_order(rows)), false));
            }
            anchor_id = last_id.unwrap_or(anchor_id);
        }
        Ok((JsVal::array(chain_order(rows)), true))
    }

    fn load_trade_join(&mut self, exp_id: &str, token: &str) -> Result<TradeJoin, JoinErr> {
        let rows = self
            .env
            .gateway
            .trade_join_rows(exp_id, token)
            .map_err(|e| JoinErr::Throw(format!("trades 查询失败({}/{}): {}", exp_id, token, e)))?;
        if rows.len() > 2000 {
            return Err(JoinErr::Exit(BsErr::Plain(
                format!(
                    "trades 超 2000 帽({}/{})——单 token 单实验不应到这个量级",
                    exp_id, token
                ),
                1,
            )));
        }
        let all = rows;
        let mut ok: Vec<JsVal> = all
            .iter()
            .filter(|t| prop(t, "success").js_truthy())
            .cloned()
            .collect();
        v8_sort_by(&mut ok, |a, b| {
            let tsa = trade_ts(a);
            let tsb = trade_ts(b);
            let d = tsa - tsb;
            if d != 0.0 && !d.is_nan() {
                if d < 0.0 {
                    std::cmp::Ordering::Less
                } else {
                    std::cmp::Ordering::Greater
                }
            } else {
                locale_cmp(&prop(a, "id").js_to_string(), &prop(b, "id").js_to_string())
            }
        });
        let episodes = build_episodes(&JsVal::array(ok));
        let mut ep_of_trade: HashMap<String, JsVal> = HashMap::new();
        for ep in arr_slice(&episodes) {
            for t in arr_slice(&prop(ep, "trades")) {
                ep_of_trade.insert(prop(t, "id").js_to_string(), ep.clone());
            }
        }
        Ok(TradeJoin { all, ep_of_trade })
    }
}

fn trade_ts(t: &JsVal) -> f64 {
    let exec = prop(t, "executed_at");
    let v = if exec.js_truthy() {
        exec
    } else {
        prop(t, "created_at")
    };
    date_parse_value(&v)
}

fn chain_order(rows: Vec<JsVal>) -> Vec<JsVal> {
    let mut out = rows;
    v8_sort_by(&mut out, |a, b| {
        let d1 = to_num(&prop(a, "block_number")) - to_num(&prop(b, "block_number"));
        if d1 != 0.0 && !d1.is_nan() {
            return if d1 < 0.0 {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        let d2 = to_num(&prop(a, "log_index")) - to_num(&prop(b, "log_index"));
        if d2.is_nan() || d2 == 0.0 {
            std::cmp::Ordering::Equal
        } else if d2 < 0.0 {
            std::cmp::Ordering::Less
        } else {
            std::cmp::Ordering::Greater
        }
    });
    out
}

fn atomic_json(path: &PathBuf, obj: &JsVal) -> Result<(), BsErr> {
    let tmp = PathBuf::from(format!("{}.tmp", path.display()));
    let text = compact_stringify(obj);
    fs::write(&tmp, text).map_err(|e| throw_error(e.to_string()))?;
    fs::rename(&tmp, path).map_err(|e| throw_error(e.to_string()))?;
    Ok(())
}

/// `buy-point build-set ...`
pub fn build_set(args: &[String], env: &mut BuildSetEnv) -> i32 {
    let parsed = match parse_args(args) {
        Ok(a) => a,
        Err(e) => return e.emit(&mut env.stderr),
    };
    let mut runner = Runner { env, args: parsed };
    match run_flow(&mut runner) {
        Ok(()) => 0,
        Err(e) => e.emit(&mut runner.env.stderr),
    }
}

fn run_flow(r: &mut Runner) -> Result<(), BsErr> {
    // JS prints the header line right after parseArgs and BEFORE loading
    // experiments (early failures must still carry this stdout protocol line).
    r.env.logs.push(format!(
        "构建买入点位测试集: {}（源={} / 去重窗 {}s / ticks 窗盖至最晚点位+{}min / 前向 horizon {}s / ladder 挖掘={}）",
        r.args.name,
        r.args.source,
        jsnum::number_to_string(r.args.dedupe_sec),
        jsnum::number_to_string(r.args.horizon_min),
        FWD_HORIZONS
            .iter()
            .map(|h| jsnum::number_to_string(*h))
            .collect::<Vec<_>>()
            .join(","),
        r.args.legs_lib
    ));
    let exps = r.load_experiments()?;
    if exps.is_empty() {
        return Err(BsErr::Plain(
            "无 live 实验（--exps 显式指定）".into(),
            2,
        ));
    }
    r.env.logs.push(format!("\n实验集（{} 个）:", exps.len()));
    for e in &exps {
        let en = prop(e, "experiment_name");
        let en_disp = if en.js_truthy() { en.js_to_string() } else { String::new() };
        r.env.logs.push(format!(
            "  {} {} {}",
            prop(e, "id").js_to_string(),
            en_disp,
            prop(e, "created_at").js_to_string()
        ));
    }

    let exclude_list: Vec<String> = r
        .args
        .exclude_legs
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let exclude_set: HashSet<String> = exclude_list.iter().cloned().collect();
    let mut exclude_dedup: Vec<String> = Vec::new();
    for x in &exclude_list {
        if !exclude_dedup.contains(x) {
            exclude_dedup.push(x.clone());
        }
    }
    let mut raw: Vec<JsVal> = Vec::new();
    for e in &exps {
        let exp_id = prop(e, "id").js_to_string();
        let mut pts: Vec<JsVal> = if r.args.source == "trades" {
            let exp_id_c = exp_id.clone();
            let rows = r.fetch_all_paged(
                move |gw, from, to| gw.trades_page(&exp_id_c, from, to),
                &format!("实验 {} 成交买点", exp_id),
                "trades",
            )?;
            let rows_v = JsVal::array(rows);
            arr_items(&build_trade_points(
                &rows_v,
                &JsVal::String(exp_id.clone()),
            ))
        } else {
            let exp_id_c = exp_id.clone();
            let rows = r.fetch_all_paged(
                move |gw, from, to| gw.signals_page(&exp_id_c, from, to),
                &format!("实验 {} BUY 信号", exp_id),
                "strategy_signals",
            )?;
            rows.into_iter()
                .map(|row| {
                    let md_v = prop(&row, "metadata");
                    let md = if md_v.js_truthy() { md_v } else { JsVal::object() };
                    let price = match prop(&md, "price") {
                        v @ JsVal::Number(_) => v,
                        _ => JsVal::Null,
                    };
                    let sn = prop(&md, "strategyName");
                    let sn = if sn.js_truthy() { sn } else { JsVal::Null };
                    let ts = prop(&row, "token_symbol");
                    let ts = if ts.js_truthy() { ts } else { JsVal::Null };
                    JsVal::object_pairs([
                        ("id", prop(&row, "id")),
                        ("token_address", prop(&row, "token_address")),
                        ("token_symbol", ts),
                        ("created_at", prop(&row, "created_at")),
                        ("experiment_id", JsVal::String(exp_id.clone())),
                        (
                            "signalInfo",
                            JsVal::object_pairs([("price", price), ("strategyName", sn)]),
                        ),
                    ])
                })
                .collect()
        };
        if !exclude_set.is_empty() {
            let before = pts.len();
            pts.retain(|p| {
                let si = prop(p, "signalInfo");
                let sn = if si.js_truthy() {
                    prop(&si, "strategyName")
                } else {
                    JsVal::Undefined
                };
                let s = if sn.js_truthy() { sn.js_to_string() } else { String::new() };
                !exclude_set.contains(&s)
            });
            r.env.logs.push(format!(
                "  剔除腿 [{}]：{} → {}",
                exclude_dedup.join("、"),
                before,
                pts.len()
            ));
        }
        r.env.logs.push(format!(
            "  {} {}: {} 条",
            if r.args.source == "trades" { "成交买点" } else { "BUY 信号" },
            exp_id,
            pts.len()
        ));
        if r.args.tick_time_from_meta && r.args.source == "trades" {
            r.patch_tick_time_axis(&mut pts)?;
        }
        raw.extend(pts);
    }

    let mut all_tokens: Vec<String> = Vec::new();
    {
        let mut seen: HashSet<String> = HashSet::new();
        for s in &raw {
            let k = prop(s, "token_address").js_to_string().to_lowercase();
            if seen.insert(k.clone()) {
                all_tokens.push(k);
            }
        }
    }
    let grades = r.load_cheat_grades(&all_tokens)?;
    let mut tally_order: Vec<String> = Vec::new();
    let mut tally: HashMap<String, usize> = HashMap::new();
    for (_tok, g) in &grades {
        if !tally.contains_key(g) {
            tally_order.push(g.clone());
        }
        *tally.entry(g.clone()).or_insert(0) += 1;
    }
    let tally_disp = if tally_order.is_empty() {
        "无判定".to_string()
    } else {
        tally_order
            .iter()
            .map(|g| format!("{}={}", g, tally[g]))
            .collect::<Vec<_>>()
            .join(" ")
    };
    r.env.logs.push(format!(
        "cheat 判定图: {}/{} token（{}）",
        grades.len(),
        all_tokens.len(),
        tally_disp
    ));

    let grade_map_val = JsVal::object_from(
        grades
            .iter()
            .map(|(k, g)| (k.clone(), JsVal::String(g.clone())))
            .collect(),
    );
    let raw_val = JsVal::array(raw.clone());
    let (kept_after_val, excluded_val) = if r.args.keep_cheat {
        (raw_val, JsVal::array(Vec::new()))
    } else {
        let res = filter_by_cheat_grades(&raw_val, &grade_map_val);
        (prop(&res, "kept"), prop(&res, "excluded"))
    };
    let kept_after = arr_items(&kept_after_val);
    let excluded = arr_items(&excluded_val);
    let kept: Vec<JsVal> = if r.args.dedupe_sec > 0.0 {
        arr_items(&dedupe_buy_signals(
            &JsVal::array(kept_after.clone()),
            r.args.dedupe_sec,
        ))
    } else {
        kept_after.clone()
    };

    let excluded_tokens: HashSet<String> = excluded
        .iter()
        .map(|x| prop(x, "token").js_to_string())
        .collect();
    let kept_tokens: HashSet<String> = kept
        .iter()
        .map(|s| prop(s, "token_address").js_to_string().to_lowercase())
        .collect();
    let cheat_seg = if r.args.keep_cheat {
        "保留全部（--keep-cheat，不剔 cheat/unhealthy）".to_string()
    } else {
        format!(
            "cheat/unhealthy 剔除 {} 点位（{} token）",
            excluded.len(),
            excluded_tokens.len()
        )
    };
    r.env.logs.push(format!(
        "\n{} {} 条 → {} → 去重（同 token {}s 窗取首）→ {} 点位，涉及 token {} 个",
        if r.args.source == "trades" { "成交买点" } else { "BUY 信号" },
        raw.len(),
        cheat_seg,
        jsnum::number_to_string(r.args.dedupe_sec),
        kept.len(),
        kept_tokens.len()
    ));

    let ladder: Option<Ladder> = if r.args.legs_lib != "none" {
        let l = r.load_ladder()?;
        r.env.logs.push(format!(
            "ladder 挖掘源: {} v{}（{} 腿）",
            l.lib_name.js_to_string(),
            l.lib_version.js_to_string(),
            l.legs.len()
        ));
        Some(l)
    } else {
        None
    };

    let mut by_token: OrderedMap<Vec<JsVal>> = OrderedMap::new();
    for s in &kept {
        let k = prop(s, "token_address").js_to_string().to_lowercase();
        by_token
            .entry_or_insert_with(&k, Vec::new)
            .push(s.clone());
    }

    let sets_dir = r.env.root.join("scripts").join("buy-point").join("sets");
    fs::create_dir_all(&sets_dir).map_err(|e| throw_error(e.to_string()))?;
    let ticks_dir = sets_dir.join(format!("{}-ticks", r.args.name));
    fs::create_dir_all(&ticks_dir).map_err(|e| throw_error(e.to_string()))?;

    let mut token_rows: HashMap<String, JsVal> = HashMap::new();
    let mut token_cap: HashMap<String, bool> = HashMap::new();
    let mut token_meta: OrderedMap<JsVal> = OrderedMap::new();
    let mut ladder_hits: Vec<(String, JsVal)> = Vec::new();
    let mut window_start_fallback = 0usize;
    let token_order = by_token.order.clone();
    for token in &token_order {
        if !is_valid_addr(token) {
            return Err(BsErr::Plain(format!("token 地址非法: {}", token), 1));
        }
        let sigs = by_token.get(token).cloned().unwrap_or_default();
        let meta = r.load_token_meta(token)?;
        token_meta.insert(token.clone(), meta.clone());
        let sig_times: Vec<f64> = sigs
            .iter()
            .map(|s| {
                let ati = prop(s, "anchorTimeIso");
                let v = if ati.js_truthy() {
                    ati
                } else {
                    prop(s, "created_at")
                };
                date_parse_value(&v)
            })
            .collect();
        let first_sig_ms = js_min(&sig_times);
        let meta_created = prop(&meta, "createdAt");
        let (start_iso, start_basis) = if meta_created.js_truthy() {
            (meta_created.js_to_string(), "token_create")
        } else {
            let iso = to_iso_string(first_sig_ms - 10.0 * 60000.0)
                .map_err(|e| BsErr::Fatal(format!("RangeError: {}", e)))?;
            window_start_fallback += 1;
            (iso, "first_signal-10min")
        };
        let last_sig_ms = js_max(&sig_times);
        let end_iso = to_iso_string(last_sig_ms + r.args.horizon_min * 60000.0)
            .map_err(|e| BsErr::Fatal(format!("RangeError: {}", e)))?;
        let (rows_val, capped) = r.pull_ticks_window(token, &start_iso, &end_iso)?;
        let rows_len = arr_slice(&rows_val).len();
        token_rows.insert(token.clone(), rows_val.clone());
        token_cap.insert(token.clone(), capped);
        let tick_doc = JsVal::object_pairs([
            ("token", JsVal::String(token.clone())),
            ("startIso", JsVal::String(start_iso.clone())),
            ("endIso", JsVal::String(end_iso.clone())),
            ("startBasis", JsVal::str(start_basis)),
            ("capped", JsVal::Bool(capped)),
            ("rowCount", JsVal::Number(rows_len as f64)),
            ("rows", rows_val.clone()),
        ]);
        atomic_json(&ticks_dir.join(format!("{}.json", token)), &tick_doc)?;
        let mut mined_note = String::new();
        if let Some(l) = &ladder {
            let hits_val = mine_ladder_points(&rows_val, &meta, &l.legs_val, None)
                .map_err(|e| throw_error(format!("Error: {}", e)))?;
            let hits = arr_items(&hits_val);
            for h in &hits {
                ladder_hits.push((token.clone(), h.clone()));
            }
            mined_note = if !hits.is_empty() {
                format!(
                    " | ladder {} 腿触发({})",
                    hits.len(),
                    hits.iter()
                        .map(|h| prop(h, "legId").js_to_string())
                        .collect::<Vec<_>>()
                        .join(",")
                )
            } else {
                " | ladder 无触发".to_string()
            };
        }
        let sym = prop(&meta, "symbol");
        let sym_disp = if sym.js_truthy() {
            sym.js_to_string()
        } else {
            "?".to_string()
        };
        r.env.logs.push(format!(
            "  {} {} {} 点位 | ticks {}{} | 窗 {}→{}（{}）{}",
            token,
            pad_end(&sym_disp, 10),
            sigs.len(),
            rows_len,
            if capped { "+(capped 6万行帽)" } else { "" },
            utf16_slice(&start_iso, 11, 19),
            utf16_slice(&end_iso, 11, 19),
            start_basis,
            mined_note
        ));
    }
    let mut ladder_by_token: OrderedMap<Vec<JsVal>> = OrderedMap::new();
    for (token, hit) in &ladder_hits {
        ladder_by_token
            .entry_or_insert_with(token, Vec::new)
            .push(hit.clone());
    }
    if ladder.is_some() {
        r.env.logs.push(format!(
            "ladder 挖掘合计: {} 点位 / {} token",
            ladder_hits.len(),
            ladder_by_token.len()
        ));
    }

    let mut name_of: HashMap<String, JsVal> = HashMap::new();
    for e in &exps {
        let id = prop(e, "id").js_to_string();
        let nm = prop(e, "experiment_name");
        let v = if nm.js_truthy() { nm } else { JsVal::String(id.clone()) };
        name_of.insert(id, v);
    }

    let mut points: Vec<JsVal> = Vec::new();
    let mut trade_join_cache: OrderedMap<TradeJoin> = OrderedMap::new();
    let id_prefix = if r.args.source == "trades" { "BP-T" } else { "BP-S" };
    let mut seq = 0usize;
    for s in &kept {
        let token = prop(s, "token_address").js_to_string().to_lowercase();
        let rows_val = token_rows
            .get(&token)
            .cloned()
            .unwrap_or_else(|| JsVal::array(Vec::new()));
        let rows_len = arr_slice(&rows_val).len();
        let hint_v = prop(s, "anchorTickHint");
        let anchor_n: f64 = if let JsVal::Number(n) = &hint_v {
            if n.is_finite() && n.fract() == 0.0 && *n >= 0.0 {
                if *n <= rows_len as f64 {
                    *n
                } else {
                    let sym = prop(s, "token_symbol");
                    let sym_disp = if sym.js_truthy() { sym.js_to_string() } else { token.clone() };
                    r.env.stderr.push(format!(
                        "⚠ {} anchorTickHint={} > DB 行数 {}（回放缓存/DB 行缺失）——回退时间计数",
                        sym_disp,
                        jsnum::number_to_string(*n),
                        rows_len
                    ));
                    let ati = prop(s, "anchorTimeIso");
                    let tv = if ati.js_truthy() { ati } else { prop(s, "created_at") };
                    anchor_count_at(&rows_val, &tv)
                }
            } else {
                let ati = prop(s, "anchorTimeIso");
                let tv = if ati.js_truthy() { ati } else { prop(s, "created_at") };
                anchor_count_at(&rows_val, &tv)
            }
        } else {
            let ati = prop(s, "anchorTimeIso");
            let tv = if ati.js_truthy() { ati } else { prop(s, "created_at") };
            anchor_count_at(&rows_val, &tv)
        };
        let meta = token_meta.get(&token).cloned().unwrap_or(JsVal::object());
        seq += 1;
        let point_id = format!("{}{:03}", id_prefix, seq);
        let exp_id_v = prop(s, "experiment_id");
        let exp_id_s = exp_id_v.js_to_string();
        let exp_name = name_of
            .get(&exp_id_s)
            .cloned()
            .filter(|v| v.js_truthy())
            .unwrap_or(JsVal::Null);
        let tok_sym = {
            let a = prop(s, "token_symbol");
            if a.js_truthy() {
                a
            } else {
                let b = prop(&meta, "symbol");
                if b.js_truthy() { b } else { JsVal::Null }
            }
        };
        let ati = prop(s, "anchorTimeIso");
        let anchor_time_iso = if ati.js_truthy() { ati } else { JsVal::Null };
        let thin = anchor_n > 0.0 && anchor_n < 8.0;
        let anchor_zero = anchor_n == 0.0;
        let capped = *token_cap.get(&token).unwrap_or(&false);
        let quote = quote_token_of(&rows_val);
        let fwd = if anchor_n > 0.0 {
            let v = compute_forward_returns(&rows_val, &JsVal::Number(anchor_n), None);
            if v.js_truthy() { v } else { JsVal::Null }
        } else {
            JsVal::Null
        };
        let mut p = JsVal::object_pairs([
            ("pointId", JsVal::String(point_id)),
            ("source", JsVal::String(r.args.source.clone())),
            ("experimentId", exp_id_v.clone()),
            ("experimentName", exp_name),
            ("tokenAddress", JsVal::String(token.clone())),
            ("tokenSymbol", tok_sym),
            ("signalId", prop(s, "id")),
            ("signalCreatedAt", prop(s, "created_at")),
            ("anchorTimeIso", anchor_time_iso),
            ("signalInfo", prop(s, "signalInfo")),
            ("anchorTickCount", JsVal::Number(anchor_n)),
            ("thin", JsVal::Bool(thin)),
            ("anchorZero", JsVal::Bool(anchor_zero)),
            ("capped", JsVal::Bool(capped)),
            ("ticksFile", JsVal::String(format!("{}.json", token))),
            ("quoteToken", quote),
            ("forwardReturns", fwd),
        ]);
        let ck = format!("{}\0{}", exp_id_s, token);
        let join_res: Result<JsVal, JoinErr> = (|| {
            if !trade_join_cache.contains(&ck) {
                let j = r.load_trade_join(&exp_id_s, &token)?;
                trade_join_cache.insert(ck.clone(), j);
            }
            let tj = match trade_join_cache.get(&ck) {
                Some(t) => t,
                None => return Err(JoinErr::Throw("trade join cache miss".to_string())),
            };
            if r.args.source == "trades" {
                let ep = tj.ep_of_trade.get(&prop(s, "id").js_to_string()).cloned();
                let episode = match ep {
                    Some(e) => episode_pnl_bnb(&e, &JsVal::Null),
                    None => JsVal::Null,
                };
                Ok(JsVal::object_pairs([
                    ("buyExecuted", JsVal::Bool(true)),
                    ("buyTradeId", prop(s, "id")),
                    ("buyAt", prop(s, "created_at")),
                    ("episode", episode),
                ]))
            } else {
                let sid_str = prop(s, "id").js_to_string();
                let mine: Vec<&JsVal> = tj
                    .all
                    .iter()
                    .filter(|t| {
                        let x = prop(t, "signal_id");
                        x.js_truthy() && prop(t, "signal_id").js_to_string() == sid_str
                    })
                    .collect();
                let buys: Vec<&&JsVal> = mine
                    .iter()
                    .filter(|t| {
                        matches!(prop(t, "trade_direction"), JsVal::String(s) if s == "buy")
                    })
                    .collect();
                if buys.is_empty() {
                    Ok(JsVal::object_pairs([
                        ("buyExecuted", JsVal::Null),
                        (
                            "note",
                            JsVal::str("signal_id 无匹配 trade（引擎未发单/被前序门拒）"),
                        ),
                    ]))
                } else if let Some(ok_buy) = buys.iter().find(|t| prop(t, "success").js_truthy()) {
                    let ep = tj
                        .ep_of_trade
                        .get(&prop(ok_buy, "id").js_to_string())
                        .cloned();
                    let episode = match ep {
                        Some(e) => episode_pnl_bnb(&e, &JsVal::Null),
                        None => JsVal::Null,
                    };
                    let ex = prop(ok_buy, "executed_at");
                    let buy_at = if ex.js_truthy() { ex } else { prop(ok_buy, "created_at") };
                    Ok(JsVal::object_pairs([
                        ("buyExecuted", JsVal::Bool(true)),
                        ("buyTradeId", prop(ok_buy, "id")),
                        ("buyAt", buy_at),
                        ("episode", episode),
                    ]))
                } else {
                    Ok(JsVal::object_pairs([
                        ("buyExecuted", JsVal::Bool(false)),
                        ("buyAttempts", JsVal::Number(buys.len() as f64)),
                        ("note", JsVal::str("买腿全失败（熔断/链上拒绝）")),
                    ]))
                }
            }
        })();
        let trade_val = match join_res {
            Ok(v) => v,
            Err(JoinErr::Exit(bs)) => return Err(bs),
            Err(JoinErr::Throw(msg)) => {
                JsVal::object_pairs([("buyExecuted", JsVal::Null), ("error", JsVal::String(msg))])
            }
        };
        obj_set(&mut p, "trade", trade_val);
        points.push(p);
    }

    // ladder points
    let mut lseq = 0usize;
    for (token, hits) in ladder_by_token.iter() {
        let rows_val = token_rows
            .get(token)
            .cloned()
            .unwrap_or_else(|| JsVal::array(Vec::new()));
        let meta = token_meta.get(token).cloned().unwrap_or(JsVal::object());
        for h in hits {
            lseq += 1;
            let ts_iso = prop(h, "tsIso");
            let anchor_n = anchor_count_at(&rows_val, &ts_iso);
            let thin = anchor_n > 0.0 && anchor_n < 8.0;
            let anchor_zero = anchor_n == 0.0;
            let capped = *token_cap.get(token).unwrap_or(&false);
            let quote = quote_token_of(&rows_val);
            let fwd = if anchor_n > 0.0 {
                let v = compute_forward_returns(&rows_val, &JsVal::Number(anchor_n), None);
                if v.js_truthy() { v } else { JsVal::Null }
            } else {
                JsVal::Null
            };
            let meta_sym = prop(&meta, "symbol");
            let tok_sym = if meta_sym.js_truthy() { meta_sym } else { JsVal::Null };
            let signal_info = JsVal::object_pairs([
                ("price", prop(h, "priceBnb")),
                ("strategyName", prop(h, "legId")),
            ]);
            let ladder_obj = JsVal::object_pairs([
                ("legId", prop(h, "legId")),
                ("priority", prop(h, "priority")),
                ("condition", prop(h, "condition")),
                ("rowBlockTime", prop(h, "rowBlockTime")),
                ("rowIndexOfToken", prop(h, "anchorTickCount")),
                ("factors", prop(h, "factors")),
            ]);
            let trade = JsVal::object_pairs([
                ("buyExecuted", JsVal::Null),
                ("note", JsVal::str("ladder 挖掘点（历史重放非引擎信号，无成交归属）")),
            ]);
            points.push(JsVal::object_pairs([
                ("pointId", JsVal::String(format!("BP-L{:03}", lseq))),
                ("source", JsVal::str("ladder")),
                ("experimentId", JsVal::Null),
                ("experimentName", JsVal::Null),
                ("tokenAddress", JsVal::String(token.clone())),
                ("tokenSymbol", tok_sym),
                ("signalId", JsVal::Null),
                ("signalCreatedAt", ts_iso),
                ("signalInfo", signal_info),
                ("anchorTickCount", JsVal::Number(anchor_n)),
                ("thin", JsVal::Bool(thin)),
                ("anchorZero", JsVal::Bool(anchor_zero)),
                ("capped", JsVal::Bool(capped)),
                ("ticksFile", JsVal::String(format!("{}.json", token))),
                ("quoteToken", quote),
                ("forwardReturns", fwd),
                ("ladder", ladder_obj),
                ("trade", trade),
            ]));
        }
    }

    v8_sort_by(&mut points, |a, b| {
        let da = date_parse_value(&prop(a, "signalCreatedAt"));
        let db = date_parse_value(&prop(b, "signalCreatedAt"));
        let d = da - db;
        if d != 0.0 && !d.is_nan() {
            if d < 0.0 {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            }
        } else {
            locale_cmp(
                &prop(a, "pointId").js_to_string(),
                &prop(b, "pointId").js_to_string(),
            )
        }
    });

    // validation
    let mut ids: HashSet<String> = HashSet::new();
    for p in &points {
        let pid = prop(p, "pointId").js_to_string();
        if !ids.insert(pid.clone()) {
            return Err(BsErr::Plain(format!("pointId 重复: {}", pid), 1));
        }
        let ta = prop(p, "tokenAddress").js_to_string();
        if !is_valid_addr(&ta) {
            return Err(BsErr::Plain(format!("token 地址非法: {}", ta), 1));
        }
        let anc = prop(p, "anchorTickCount");
        let anc_ok = matches!(&anc, JsVal::Number(n) if n.is_finite() && n.fract() == 0.0 && *n >= 0.0);
        if !anc_ok {
            return Err(BsErr::Plain(format!("{} 锚非法", pid), 1));
        }
        let tf = prop(p, "ticksFile").js_to_string();
        if !ticks_dir.join(&tf).exists() {
            return Err(BsErr::Plain(format!("{} ticksFile 缺失", pid), 1));
        }
    }

    let built_at = to_iso_string(r.env.clock.now_ms())
        .map_err(|e| BsErr::Fatal(format!("RangeError: {}", e)))?;

    // sampleRule
    let experiments_rule: Vec<JsVal> = exps
        .iter()
        .map(|e| {
            JsVal::object_pairs([
                ("id", prop(e, "id")),
                ("name", prop(e, "experiment_name")),
                ("createdAt", prop(e, "created_at")),
            ])
        })
        .collect();
    let exp_select = if !r.args.exps.is_empty() {
        "explicit --exps".to_string()
    } else {
        format!(
            "最近 {} 个 trading_mode=live（created_at 降序）",
            jsnum::number_to_string(r.args.live_exp_count)
        )
    };
    let cheat_exclusion = if r.args.keep_cheat {
        "off（--keep-cheat：保留 cheat/unhealthy 票，grade 落 points 元数据供复盘）"
    } else {
        "收录前剔除当前判定 cheat/unhealthy 的 token 全部点位（cheat_detection 最新带 grade 行；healthy/无判定放行；构建时点快照语义）"
    };
    let trade_join_rule = if r.args.source == "trades" {
        "成交买点=trades 成功 buy 行本体；episode 盈亏=该成交所属持仓轮（qty 闭合切分 mcap replay 口径），未平仓 pnl=null 只记 openQty"
    } else {
        "signal_id 匹配买腿（成功/失败/无匹配三态）；episode 盈亏=成功 trades qty 闭合切分（mcap replay 口径），未平仓 pnl=null 只记 openQty"
    };
    let ladder_mining = match &ladder {
        Some(l) => JsVal::object_pairs([
            ("libId", l.lib_id.clone()),
            ("libName", l.lib_name.clone()),
            ("libVersion", l.lib_version.clone()),
            ("legCount", JsVal::Number(l.legs.len() as f64)),
            (
                "semantics",
                JsVal::str("per (token,leg) 全窗首次满足=一点位（FA 真重放 processTick→buildFactorMap 逐 tick 评估，对齐生产 maxTriggers=1）；锚=anchorCountAt 同口径；点位 source=ladder"),
            ),
        ]),
        None => JsVal::Null,
    };
    let mut sample_entries: Vec<(String, JsVal)> = vec![
        ("source".into(), JsVal::String(r.args.source.clone())),
        ("experiments".into(), JsVal::array(experiments_rule)),
        ("expSelect".into(), JsVal::String(exp_select)),
        ("dedupeSec".into(), JsVal::Number(r.args.dedupe_sec)),
        ("excludeLegs".into(), JsVal::array(exclude_list.iter().map(|s| JsVal::String(s.clone())).collect())),
        ("pagination".into(), JsVal::str("点位源 .range 翻页拉全（PAGE_ROWS=1000 对齐 PostgREST max-rows；v73 前 .limit 单查曾静默截 1000/1673）")),
        ("cheatExclusion".into(), JsVal::str(cheat_exclusion)),
    ];
    if r.args.tick_time_from_meta {
        sample_entries.push((
            "tickTimeFromMeta".into(),
            JsVal::str("买点锚/窗/前向收益用链上时间轴（signal tokenCreateTime+tokenAgeSec；回测实验 created_at=进程墙钟与 ticks 轴断裂的适配）——points[].anchorTimeIso；锚行数优先采生产 anchors.actTickCount（fire 窗精确行数，整数 ageSec 回构早 ≤1s 会把 fire tick 行排除——btv111 实测 34/91 curVs 漂 >5pp）"),
        ));
    }
    sample_entries.push((
        "horizonsSec".into(),
        JsVal::array(FWD_HORIZONS.iter().map(|h| JsVal::Number(*h)).collect()),
    ));
    sample_entries.push(("horizonMin".into(), JsVal::Number(r.args.horizon_min)));
    sample_entries.push((
        "anchorBasis".into(),
        JsVal::str("anchorCountAt=block_time≤点位时刻 的行数（宁多勿少近似——引擎墙钟 vs 链钟偏差沿 cheat --experiment 同款）"),
    ));
    sample_entries.push((
        "tickWindow".into(),
        JsVal::object_pairs([
            ("startBasis", JsVal::str("token_create.createdAt，缺失回退最早点位−10min（counts.windowStartFallback 计数）")),
            ("cappedNote", JsVal::str(format!("单 token 超 {} 行截断（点位 capped=true）", TICK_PAGE * TICK_PAGES_MAX))),
        ]),
    ));
    sample_entries.push(("tradeJoin".into(), JsVal::str(trade_join_rule)));
    sample_entries.push(("ladderMining".into(), ladder_mining));
    sample_entries.push(("sampleCutoff".into(), JsVal::String(built_at.clone())));
    let sample_rule = JsVal::object_from(sample_entries);

    let tokens_obj = JsVal::object_from(
        token_meta
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
    );

    let mut ladder_by_leg: OrderedMap<usize> = OrderedMap::new();
    for (_t, hit) in &ladder_hits {
        let leg_id = prop(hit, "legId").js_to_string();
        *ladder_by_leg.entry_or_insert_with(&leg_id, || 0) += 1;
    }
    let ladder_by_leg_val = JsVal::object_from(
        ladder_by_leg
            .iter()
            .map(|(k, v)| (k.clone(), JsVal::Number(*v as f64)))
            .collect(),
    );
    let count_src = points
        .iter()
        .filter(|p| matches!(prop(p, "source"), JsVal::String(ref s) if *s == r.args.source))
        .count();
    let count_ladder = points
        .iter()
        .filter(|p| matches!(prop(p, "source"), JsVal::String(ref s) if s == "ladder"))
        .count();
    let points_by_source = JsVal::object_from(vec![
        (r.args.source.clone(), JsVal::Number(count_src as f64)),
        ("ladder".to_string(), JsVal::Number(count_ladder as f64)),
    ]);
    let thin_n = points.iter().filter(|p| prop(p, "thin").js_truthy()).count();
    let zero_n = points.iter().filter(|p| prop(p, "anchorZero").js_truthy()).count();
    let capped_tokens = token_order
        .iter()
        .filter(|t| *token_cap.get(*t).unwrap_or(&false))
        .count();
    let buy_executed = points
        .iter()
        .filter(|p| matches!(prop(&prop(p, "trade"), "buyExecuted"), JsVal::Bool(true)))
        .count();
    let buy_failed = points
        .iter()
        .filter(|p| matches!(prop(&prop(p, "trade"), "buyExecuted"), JsVal::Bool(false)))
        .count();
    let no_match = points
        .iter()
        .filter(|p| {
            let t = prop(p, "trade");
            t.js_truthy() && matches!(prop(&t, "buyExecuted"), JsVal::Null)
        })
        .count();

    let counts = JsVal::object_pairs([
        ("experiments", JsVal::Number(exps.len() as f64)),
        ("sourceRaw", JsVal::Number(raw.len() as f64)),
        ("sourceKept", JsVal::Number(kept.len() as f64)),
        ("excludedCheatUnhealthy", JsVal::Number(excluded.len() as f64)),
        ("excludedCheatUnhealthyTokens", JsVal::Number(excluded_tokens.len() as f64)),
        ("excludedDetail", JsVal::array(excluded.clone())),
        ("tokens", JsVal::Number(by_token.len() as f64)),
        ("points", JsVal::Number(points.len() as f64)),
        ("pointsBySource", points_by_source),
        ("ladderByLeg", ladder_by_leg_val),
        ("thin", JsVal::Number(thin_n as f64)),
        ("anchorZero", JsVal::Number(zero_n as f64)),
        ("cappedTokens", JsVal::Number(capped_tokens as f64)),
        ("windowStartFallback", JsVal::Number(window_start_fallback as f64)),
        ("buyExecuted", JsVal::Number(buy_executed as f64)),
        ("buyFailed", JsVal::Number(buy_failed as f64)),
        ("noMatch", JsVal::Number(no_match as f64)),
    ]);

    let doc = JsVal::object_pairs([
        ("setName", JsVal::String(r.args.name.clone())),
        ("builtAt", JsVal::String(built_at)),
        ("tokens", tokens_obj),
        ("sampleRule", sample_rule),
        ("counts", counts),
        ("points", JsVal::array(points.clone())),
    ]);
    let set_path = sets_dir.join(format!("{}.json", r.args.name));
    atomic_json(&set_path, &doc)?;

    // final logs
    r.env.logs.push(format!(
        "\n汇总：点位 {}（源点位 {} → cheat/unhealthy 剔 {}（{} token）→ 去重 {} + ladder 挖掘 {}）| token {} | thin(<8) {} | anchorZero {} | capped token {} | 窗回退 {}",
        points.len(),
        raw.len(),
        excluded.len(),
        excluded_tokens.len(),
        kept.len(),
        count_ladder,
        by_token.len(),
        thin_n,
        zero_n,
        capped_tokens,
        window_start_fallback
    ));
    if ladder.is_some() {
        let legs_disp = if ladder_by_leg.len() == 0 {
            "零触发".to_string()
        } else {
            ladder_by_leg
                .iter()
                .map(|(k, v)| format!("{}={}", k, v))
                .collect::<Vec<_>>()
                .join(" ")
        };
        r.env.logs.push(format!("ladder 腿分布: {}", legs_disp));
    }
    r.env.logs.push(format!(
        "结局对拍：买成 {} / 买败 {} / 无匹配 {}",
        buy_executed, buy_failed, no_match
    ));
    r.env.logs.push(format!(
        "set 已写 {}；ticks 目录 {}（不进 git）",
        set_path.display(),
        ticks_dir.display()
    ));
    for p in points.iter().take(5) {
        let sym = prop(p, "tokenSymbol");
        let sym_disp = if sym.js_truthy() { sym.js_to_string() } else { "?".to_string() };
        let fr = prop(p, "forwardReturns");
        let f1 = if fr.js_truthy() {
            let bh = prop(&fr, "byHorizon");
            if bh.js_truthy() { prop(&bh, "60") } else { JsVal::Undefined }
        } else {
            JsVal::Undefined
        };
        let fwd_disp = if f1.js_truthy() {
            format!(
                "{}/{}%",
                prop(&f1, "maxRisePct").js_to_string(),
                prop(&f1, "lastPct").js_to_string()
            )
        } else {
            "null".to_string()
        };
        let tr = prop(p, "trade");
        let be = prop(&tr, "buyExecuted");
        let buy_disp = if tr.js_truthy() && matches!(be, JsVal::Null) {
            "—".to_string()
        } else if tr.js_truthy() {
            be.js_to_string()
        } else {
            tr.js_to_string()
        };
        r.env.logs.push(format!(
            "  {} {} 锚={}{}{} fwd1min={} 买={}",
            prop(p, "pointId").js_to_string(),
            pad_end(&sym_disp, 8),
            prop(p, "anchorTickCount").js_to_string(),
            if prop(p, "thin").js_truthy() { "(thin)" } else { "" },
            if prop(p, "anchorZero").js_truthy() { "(zero)" } else { "" },
            fwd_disp,
            buy_disp
        ));
    }
    let _ = js_or_zero;
    Ok(())
}

fn is_valid_addr(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 42
        && b.starts_with(b"0x")
        && b[2..].iter().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

/// Dispatch helper used by `buy_point::run_cli_subcommand`.
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = BuildSetEnv {
        root,
        clock,
        gateway: Box::new(crate::prod_gateways::ProdBuildSetGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = build_set(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
