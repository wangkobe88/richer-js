//! `golden-dog-miss` CLI (M3-T3, `scripts/golden-dog-miss/run.mjs`, baseline
//! 093732b3). Read-only analysis; outputs to `scripts/golden-dog-miss/data/`.
//!
//! DIV-M3-TOOLS-002 (Lead 2026-12-24): Rust uses ≤100-token `.in` batches
//! (JS=200) and paginates `.range(off, off+999)` for token_profiles /
//! wss_events / signals / ticks. OQ-5 / spec §2.3.2 B4 quirk: JS async `main()`
//! return value is discarded → process always exits 0 even with partialFail;
//! Rust default reproduces exit 0 (usage/FATAL still exit 1).

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::golden_dog_lib::{
    classify_miss_by_signals, classify_zero_signal_sub_bucket, compute_legs_age_union,
    fmt_gate_row, is_fast_graduation, legs_for_replay, normalize_signal, pick_earliest_should_buy,
    select_golden_dogs, to_csv, FAST_GRADUATION_BELOW_BLOCKS,
};
use richer_analysis::jsutil::{obj_set, prop, to_num};
use richer_analysis::jstime::{date_parse_value, to_iso_string};
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::strategy::point_type::{
    active_lookup, effective_point_type_active, point_type_ids, resolve_point_type_override,
};
use richer_strategy::JsVal;

use crate::mine_ladder::mine_ladder_points;
use crate::tools_json::pretty_stringify;

pub const BATCH_TOKENS: usize = 100; // DIV-M3-TOOLS-002 (JS BATCH=200)
pub const PAGE_ROWS: usize = 1000;
pub const TICK_COLS: &str = "token_address, trade_type, trader_address, sender_address, price_bnb, bnb_amount, token_amount, block_number, block_time, tx_hash, log_index, price_outlier, platform";

/// Injected DB gateway (each method = one PostgREST query/page; read-only).
pub trait GoldenDogGateway {
    /// `experiments` select config,status,stopped_at,experiment_name where id limit 1.
    fn experiment_row(&mut self, exp_id: &str) -> Result<Option<JsVal>, String>;
    /// `experiment_tokens` eq experiment_id order? range(offset, offset+limit-1).
    fn experiment_tokens_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `wss_events` kind='token_create' block_time between start/end range page.
    fn window_token_creates_page(
        &mut self,
        start: &str,
        end: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `token_profiles` `.in('token_address', batch)` (batch ≤100).
    fn token_profiles_batch(&mut self, tokens: &[String]) -> Result<Vec<JsVal>, String>;
    /// `wss_events` kind='token_create' `.in` batch, order block_time asc, range page.
    fn token_creates_batch(
        &mut self,
        tokens: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `wss_events` kind='graduation' `.in` batch, order block_time asc, range page.
    fn graduations_batch(
        &mut self,
        tokens: &[String],
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `strategy_library` by uuid or name limit 1 (id,name,version,definition).
    fn strategy_library_get(&mut self, key: &str) -> Result<Option<JsVal>, String>;
    /// `strategy_signals` eq experiment_id signal_type=BUY order created_at asc, range page.
    fn signals_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    /// `wss_price_ticks` eq token_address, range page.
    fn ticks_page(
        &mut self,
        token: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableGoldenDogGateway;
impl GoldenDogGateway for UnavailableGoldenDogGateway {
    fn experiment_row(&mut self, _e: &str) -> Result<Option<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线（需宿主注入 GoldenDogGateway）".to_string())
    }
    fn experiment_tokens_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn window_token_creates_page(&mut self, _s: &str, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn token_profiles_batch(&mut self, _t: &[String]) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn token_creates_batch(&mut self, _t: &[String], _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn graduations_batch(&mut self, _t: &[String], _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn strategy_library_get(&mut self, _k: &str) -> Result<Option<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn signals_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
    fn ticks_page(&mut self, _t: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("golden-dog-miss: 真实 DB 网关未接线".to_string())
    }
}

pub struct GoldenDogEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn GoldenDogGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

impl GoldenDogEnv {
    fn now_ms(&self) -> f64 {
        self.clock.now_ms()
    }
    fn now_iso(&self) -> String {
        to_iso_string(self.now_ms()).unwrap_or_default()
    }
    fn ts_name(&self) -> String {
        self.now_iso().replace([':', '.'], "-")
    }
}

#[derive(Debug, Default, Clone)]
pub struct GoldenDogArgs {
    pub exp: Option<String>,
    pub win_start: Option<String>,
    pub win_end: Option<String>,
    pub pack: String,
    pub min_gain: f64,
    pub exclude: Vec<String>,
    pub only: Option<String>,
    pub list: bool,
    pub deep: bool,
    pub dry: bool,
}

fn arg_val(argv: &[String], key: &str) -> Option<String> {
    argv.iter()
        .position(|a| a == key)
        .and_then(|i| argv.get(i + 1).cloned())
}

/// JS `argVal(k) || default` — empty string is falsy and falls back.
fn arg_val_truthy(argv: &[String], key: &str) -> Option<String> {
    arg_val(argv, key).filter(|s| !s.is_empty())
}

fn has_flag(argv: &[String], key: &str) -> bool {
    argv.iter().any(|a| a == key)
}

/// Manual arg parse mirroring `run.mjs` (`argVal`/`has`; unknown args ignored).
pub fn parse_args(argv: &[String]) -> Result<GoldenDogArgs, String> {
    let exp = arg_val_truthy(argv, "--exp");
    let win_start = arg_val_truthy(argv, "--window");
    let win_end = if win_start.is_some() {
        argv.iter()
            .position(|a| a == "--window")
            .and_then(|i| argv.get(i + 2).cloned())
            .filter(|s| !s.is_empty())
    } else {
        None
    };
    if exp.is_none() && win_start.is_none() {
        return Err("usage".to_string());
    }
    if win_start.is_some() && win_end.is_none() {
        return Err("usage".to_string());
    }
    if exp.is_some() && win_start.is_some() {
        return Err("__mutex__".to_string());
    }
    let pack = arg_val_truthy(argv, "--pack")
        .unwrap_or_else(|| "trading-standard-v1".to_string());
    let min_gain = {
        let raw = arg_val_truthy(argv, "--min-gain");
        match raw {
            Some(s) => jsnum::string_to_number(&s),
            None => 500.0,
        }
    };
    let exclude: Vec<String> = match arg_val_truthy(argv, "--exclude-cat") {
        Some(s) => s
            .split(',')
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
            .collect(),
        None => vec![
            "wash".to_string(),
            "high_mcap_wash".to_string(),
            "pump_dump".to_string(),
        ],
    };
    let only = arg_val(argv, "--only")
        .map(|s| s.to_lowercase())
        .filter(|s| !s.is_empty());
    Ok(GoldenDogArgs {
        exp,
        win_start,
        win_end,
        pack,
        min_gain,
        exclude,
        only,
        list: has_flag(argv, "--list"),
        deep: has_flag(argv, "--deep"),
        dry: has_flag(argv, "--dry"),
    })
}

fn arr_of(v: &JsVal) -> &[JsVal] {
    match v {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    }
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn opt_or_null(v: JsVal) -> JsVal {
    if v.is_nullish() {
        JsVal::Null
    } else {
        v
    }
}

fn paginate(
    mut page: impl FnMut(usize, usize) -> Result<Vec<JsVal>, String>,
    page_size: usize,
    cap: usize,
    label: &str,
    stderr: &mut Vec<String>,
) -> Result<Vec<JsVal>, String> {
    let mut out: Vec<JsVal> = Vec::new();
    let mut offset = 0usize;
    loop {
        let rows = page(offset, page_size).map_err(|e| format!("{} 分页失败: {}", label, e))?;
        let n = rows.len();
        out.extend(rows);
        if n < page_size {
            break;
        }
        offset += page_size;
        if offset >= cap {
            stderr.push(format!("⚠ {} 已达分页上限 {}，可能截断", label, cap));
            break;
        }
    }
    Ok(out)
}

struct Universe {
    exp: JsVal,
    tokens: Vec<JsVal>,
}

fn universe_exp(env: &mut GoldenDogEnv, exp_id: &str) -> Result<Universe, String> {
    let row = env.gateway.experiment_row(exp_id)?;
    let exp = match row {
        Some(r) => r,
        None => return Err(format!("实验不存在: {}", exp_id)),
    };
    let cfg = {
        let c = prop(&exp, "config");
        if c.js_truthy() { c } else { JsVal::object() }
    };
    let backtest = prop(&cfg, "backtest");
    let src = if backtest.js_truthy() {
        prop(&backtest, "sourceExperimentId")
    } else {
        JsVal::Undefined
    };
    let tokens_exp_id = if src.js_truthy() {
        src.js_to_string()
    } else {
        exp_id.to_string()
    };
    let mut stderr_tmp = Vec::new();
    let gw = &mut *env.gateway;
    let rows = paginate(
        |o, l| gw.experiment_tokens_page(&tokens_exp_id, o, l),
        1000,
        100000,
        "experiment_tokens",
        &mut stderr_tmp,
    )?;
    env.stderr.extend(stderr_tmp);
    Ok(Universe {
        exp,
        tokens: rows,
    })
}

fn universe_window(env: &mut GoldenDogEnv, start: &str, end: &str) -> Result<Vec<JsVal>, String> {
    let mut stderr_tmp = Vec::new();
    let gw = &mut *env.gateway;
    let rows = paginate(
        |o, l| gw.window_token_creates_page(start, end, o, l),
        1000,
        500000,
        "wss_events token_create",
        &mut stderr_tmp,
    )?;
    env.stderr.extend(stderr_tmp);
    let mut seen: Vec<(String, JsVal)> = Vec::new();
    for r in rows {
        let addr = prop(&r, "token_address").js_to_string();
        if !seen.iter().any(|(a, _)| *a == addr) {
            seen.push((addr, r));
        }
    }
    Ok(seen
        .into_iter()
        .map(|(_, r)| {
            obj(vec![
                ("token_address", prop(&r, "token_address")),
                ("platform", prop(&r, "platform")),
                ("status", JsVal::Null),
            ])
        })
        .collect())
}

fn fetch_profiles(
    env: &mut GoldenDogEnv,
    addresses: &[String],
) -> Result<HashMap<String, JsVal>, String> {
    let mut map: HashMap<String, JsVal> = HashMap::new();
    let mut i = 0usize;
    while i < addresses.len() {
        let end = (i + BATCH_TOKENS).min(addresses.len());
        let batch = addresses[i..end].to_vec();
        let rows = env.gateway.token_profiles_batch(&batch)?;
        for r in rows {
            let addr = prop(&r, "token_address").js_to_string();
            map.insert(addr, r);
        }
        i += BATCH_TOKENS;
    }
    Ok(map)
}

fn fetch_first_event_map(
    env: &mut GoldenDogEnv,
    addresses: &[String],
    graduations: bool,
) -> Result<HashMap<String, JsVal>, String> {
    let mut map: HashMap<String, JsVal> = HashMap::new();
    let stderr_tmp = Vec::new();
    let mut i = 0usize;
    while i < addresses.len() {
        let end = (i + BATCH_TOKENS).min(addresses.len());
        let batch = addresses[i..end].to_vec();
        let mut offset = 0usize;
        loop {
            let rows = {
                let gw = &mut *env.gateway;
                if graduations {
                    gw.graduations_batch(&batch, offset, PAGE_ROWS)?
                } else {
                    gw.token_creates_batch(&batch, offset, PAGE_ROWS)?
                }
            };
            let n = rows.len();
            for r in rows {
                let addr = prop(&r, "token_address").js_to_string();
                map.entry(addr).or_insert(r);
            }
            if n < PAGE_ROWS {
                break;
            }
            offset += PAGE_ROWS;
        }
        i += BATCH_TOKENS;
    }
    env.stderr.extend(stderr_tmp);
    Ok(map)
}

fn fetch_signals_by_token(
    env: &mut GoldenDogEnv,
    exp_id: &str,
) -> Result<(HashMap<String, Vec<JsVal>>, Option<String>), String> {
    let mut stderr_tmp = Vec::new();
    let gw = &mut *env.gateway;
    let rows = paginate(
        |o, l| gw.signals_page(exp_id, o, l),
        1000,
        200000,
        "strategy_signals",
        &mut stderr_tmp,
    )?;
    env.stderr.extend(stderr_tmp);
    let mut by_token: HashMap<String, Vec<JsVal>> = HashMap::new();
    for r in &rows {
        let a = prop(r, "token_address").js_to_string().to_lowercase();
        by_token.entry(a).or_default().push(r.clone());
    }
    let last_signal_at = rows.last().map(|r| prop(r, "created_at"));
    let last_signal_at = last_signal_at.and_then(|v| {
        if v.js_truthy() {
            Some(v.js_to_string())
        } else {
            None
        }
    });
    Ok((by_token, last_signal_at))
}

fn resolve_buy_legs(env: &mut GoldenDogEnv, pack_key: &str) -> Result<(JsVal, Vec<JsVal>), String> {
    let row = env.gateway.strategy_library_get(pack_key)?;
    let row = match row {
        Some(r) => r,
        None => return Err(format!("策略包不存在: {}", pack_key)),
    };
    let def = {
        let d = prop(&row, "definition");
        if d.js_truthy() { d } else { JsVal::object() }
    };
    let buy = prop(&def, "buyLegs");
    let buy_legs: Vec<JsVal> = match &buy {
        JsVal::Array(a) if !a.is_empty() => a.to_vec(),
        _ => return Err(format!("策略包 {} 无买腿", pack_key)),
    };
    Ok((row, buy_legs))
}

fn token_meta_from_create_payload(platform: &str, payload: &JsVal) -> (String, f64, String, JsVal, String) {
    let plat = if platform.is_empty() { "fourmeme" } else { platform };
    let mut total_supply = {
        let v = to_num(&prop(payload, "totalSupply"));
        if v.is_nan() || v == 0.0 { 0.0 } else { v }
    };
    if plat == "flap" || plat == "gang" {
        total_supply = 1e9;
    }
    let symbol = {
        let v = prop(payload, "symbol");
        if v.js_truthy() { v.js_to_string() } else { String::new() }
    };
    let creator = {
        let v = prop(payload, "creator");
        if v.js_truthy() { v } else { JsVal::Null }
    };
    let grad = {
        let v = to_num(&prop(payload, "gradAmtBnb"));
        if v > 0.0 { JsVal::Number(v) } else { JsVal::Null }
    };
    let _ = grad;
    let tx = {
        let v = prop(payload, "txHash");
        if v.js_truthy() { v } else { JsVal::Null }
    };
    let _ = tx;
    (symbol, total_supply, plat.to_string(), creator, String::new())
}

struct DeepResult {
    tick_count: usize,
    hits: JsVal,
}

fn deep_replay_token(
    env: &mut GoldenDogEnv,
    addr: &str,
    create_row: Option<&JsVal>,
    legs: &JsVal,
) -> Result<DeepResult, String> {
    let mut stderr_tmp = Vec::new();
    let gw = &mut *env.gateway;
    let mut ticks = paginate(
        |o, l| gw.ticks_page(addr, o, l),
        1000,
        50000,
        &format!("ticks {}", slice_utf16(addr, 10)),
        &mut stderr_tmp,
    )?;
    env.stderr.extend(stderr_tmp);
    // chain order: (block_number, log_index)
    richer_analysis::v8_sort::v8_sort_by(&mut ticks, |a, b| {
        let da = to_num(&prop(a, "block_number")) - to_num(&prop(b, "block_number"));
        let dl = to_num(&prop(a, "log_index")) - to_num(&prop(b, "log_index"));
        let d = if !da.is_nan() && da != 0.0 {
            da
        } else if !dl.is_nan() && dl != 0.0 {
            dl
        } else {
            0.0
        };
        if d.is_nan() {
            std::cmp::Ordering::Equal
        } else if d < 0.0 {
            std::cmp::Ordering::Less
        } else if d > 0.0 {
            std::cmp::Ordering::Greater
        } else {
            std::cmp::Ordering::Equal
        }
    });
    let (sym, total_supply, platform_str, creator, _) = match create_row {
        Some(cr) => {
            let plat = {
                let p = prop(cr, "platform");
                if p.js_truthy() { p.js_to_string() } else { String::new() }
            };
            let payload = {
                let p = prop(cr, "payload");
                if p.js_truthy() { p } else { JsVal::object() }
            };
            token_meta_from_create_payload(&plat, &payload)
        }
        None => (String::new(), 0.0, String::new(), JsVal::Null, String::new()),
    };
    let create_platform = create_row
        .map(|cr| prop(cr, "platform"))
        .filter(|p| p.js_truthy())
        .unwrap_or(JsVal::Null);
    let meta = obj(vec![
        ("address", JsVal::String(addr.to_string())),
        (
            "createdAt",
            create_row
                .map(|cr| opt_or_null(prop(cr, "block_time")))
                .unwrap_or(JsVal::Null),
        ),
        ("totalSupply", JsVal::Number(total_supply)),
        ("symbol", JsVal::String(sym)),
        ("creatorAddress", creator),
        (
            "platform",
            if !platform_str.is_empty() {
                JsVal::String(platform_str)
            } else if create_platform.js_truthy() {
                create_platform
            } else {
                JsVal::Null
            },
        ),
    ]);
    let hits = mine_ladder_points(&JsVal::array(ticks.clone()), &meta, legs, None)?;
    Ok(DeepResult {
        tick_count: ticks.len(),
        hits,
    })
}

const CSV_COLUMNS: [(&str, &str); 12] = [
    ("address", "地址"),
    ("symbol", "代号"),
    ("max_change_percent", "最高涨幅%"),
    ("final_change_percent", "最终涨幅%"),
    ("category", "分类"),
    ("peak_mcap_usd", "峰值市值USD"),
    ("bucket", "漏买分桶"),
    ("primary_code", "主拒门"),
    ("signal_count", "信号数"),
    ("should_buy_leg", "该买腿"),
    ("should_buy_type", "该买类型"),
    ("should_buy_ts", "该买时刻"),
];

fn pad_end(s: &str, n: usize) -> String {
    let l = s.encode_utf16().count();
    if l >= n {
        s.to_string()
    } else {
        format!("{}{}", s, " ".repeat(n - l))
    }
}

fn slice_utf16(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= n {
        s.to_string()
    } else {
        String::from_utf16_lossy(&units[..n])
    }
}

fn print_summary(env: &mut GoldenDogEnv, report: &[JsVal]) {
    let mut count: Vec<(String, usize)> = Vec::new();
    for r in report {
        let b = prop(r, "bucket").js_to_string();
        let sub = prop(r, "sub");
        let k = if sub.js_truthy() {
            format!("{}·{}", b, sub.js_to_string())
        } else {
            b
        };
        if let Some(pos) = count.iter().position(|(x, _)| *x == k) {
            count[pos].1 += 1;
        } else {
            count.push((k, 1));
        }
    }
    count.sort_by(|a, b| a.0.cmp(&b.0));
    env.logs.push(String::new());
    env.logs.push("== 分桶汇总 ==".to_string());
    for (k, n) in &count {
        env.logs.push(format!("   {}: {}", k, n));
    }
    let d4: Vec<&JsVal> = report
        .iter()
        .filter(|r| prop(r, "sub").js_to_string() == "D4")
        .collect();
    if !d4.is_empty() {
        env.logs.push(String::new());
        env.logs.push(format!(
            "== 理论命中但未买（D4，重点 review） == {} 只",
            d4.len()
        ));
        for r in d4 {
            env.logs.push(format!(
                "   {} {} {}% → {} {} @ {}",
                prop(r, "address").js_to_string(),
                pad_end(&prop(r, "symbol").js_to_string(), 10),
                prop(r, "max_change_percent").js_to_string(),
                prop(r, "should_buy_leg").js_to_string(),
                {
                    let sbt = prop(r, "should_buy_type");
                    if sbt.is_nullish() { String::new() } else { sbt.js_to_string() }
                },
                prop(r, "should_buy_ts").js_to_string()
            ));
        }
    }
}

fn build_report_markdown(
    env: &GoldenDogEnv,
    report: &[JsVal],
    args: &GoldenDogArgs,
    pack: &JsVal,
    excluded: &[JsVal],
) -> String {
    let mut l: Vec<String> = Vec::new();
    l.push("# 金狗漏买定位报告".to_string());
    l.push(String::new());
    l.push(format!(
        "- 模式：{}{}",
        if args.exp.is_some() { "exp" } else { "window" },
        if let Some(e) = &args.exp {
            format!(" 实验 `{}`", e)
        } else {
            format!(
                " 窗口 `{}` → `{}`",
                args.win_start.clone().unwrap_or_default(),
                args.win_end.clone().unwrap_or_default()
            )
        }
    ));
    l.push(format!(
        "- 策略包：{} v{}",
        prop(pack, "name").js_to_string(),
        prop(pack, "version").js_to_string()
    ));
    l.push(format!(
        "- 圈金狗：最高涨幅 ≥ {}% 且 分类在场 ∉ {{{}}} 且 非快出内盘（token_create块→graduation块跨度 < {} 块）",
        jsnum::number_to_string(args.min_gain),
        args.exclude.join(", "),
        jsnum::number_to_string(FAST_GRADUATION_BELOW_BLOCKS)
    ));
    if !excluded.is_empty() {
        l.push(format!(
            "- 快出内盘剔除：{}",
            excluded
                .iter()
                .map(|g| format!(
                    "{}({}块, {}%)",
                    prop(g, "address").js_to_string(),
                    prop(g, "blocksToGraduation").js_to_string(),
                    prop(g, "max_change_percent").js_to_string()
                ))
                .collect::<Vec<_>>()
                .join("、")
        ));
    }
    l.push(format!("- 生成：{}", env.now_iso()));
    l.push(String::new());
    for r in report {
        let addr = prop(r, "address").js_to_string();
        let sym_v = prop(r, "symbol");
        let sym = if sym_v.js_truthy() {
            sym_v.js_to_string()
        } else {
            slice_utf16(&addr, 10)
        };
        l.push(format!("## {} `{}`", sym, addr));
        l.push(String::new());
        let dash = |v: &JsVal| -> String {
            if v.is_nullish() { "-".to_string() } else { v.js_to_string() }
        };
        l.push(format!(
            "- 最高涨幅 {}% / 最终 {}% / 分类 {} / 峰值市值 ${}",
            prop(r, "max_change_percent").js_to_string(),
            dash(&prop(r, "final_change_percent")),
            dash(&prop(r, "category")),
            dash(&prop(r, "peak_mcap_usd"))
        ));
        let label = prop(r, "label");
        l.push(format!(
            "- 分桶：**{}** {}",
            prop(r, "bucket").js_to_string(),
            if label.js_truthy() { label.js_to_string() } else { String::new() }
        ));
        let pc = prop(r, "primary_code");
        if pc.js_truthy() {
            l.push(format!("- 主拒门：`{}`", pc.js_to_string()));
        }
        let sbl = prop(r, "should_buy_leg");
        if sbl.js_truthy() {
            let sbt = prop(r, "should_buy_type");
            l.push(format!(
                "- 该买腿：{}{} @ {}",
                sbl.js_to_string(),
                if sbt.js_truthy() {
                    format!("（{}）", sbt.js_to_string())
                } else {
                    String::new()
                },
                prop(r, "should_buy_ts").js_to_string()
            ));
        }
        if let JsVal::Array(signals) = prop(r, "signals") {
            let blocked = signals.iter().find(|s| {
                matches!(prop(s, "pass"), JsVal::Bool(false))
                    || to_num(&prop(s, "blockedCount")) > 0.0
            });
            if let Some(bs) = blocked {
                let gates = prop(bs, "gates");
                if let JsVal::Array(gs) = gates {
                    if !gs.is_empty() {
                        l.push("- 门行三元组（首个被拦信号）：".to_string());
                        for g in gs.iter() {
                            if matches!(prop(g, "hit"), JsVal::Bool(true))
                                || matches!(prop(g, "blocked"), JsVal::Bool(true))
                            {
                                l.push(format!("  - {}", fmt_gate_row(g)));
                            }
                        }
                    }
                }
            }
        }
        let re = prop(r, "replayError");
        if re.js_truthy() {
            l.push(format!("- 深挖失败：{}", re.js_to_string()));
        }
        l.push(String::new());
    }
    l.join("\n")
}

/// Run golden-dog-miss; returns exit code. Usage errors are handled by caller.
pub fn run_with_env(argv: &[String], env: &mut GoldenDogEnv) -> i32 {
    let args = match parse_args(argv) {
        Ok(a) => a,
        Err(msg) => {
            if msg == "__mutex__" {
                env.stderr.push("--exp 与 --window 互斥".to_string());
            }
            env.stderr.push("用法见文件头注释。示例：".to_string());
            env.stderr
                .push("  node scripts/golden-dog-miss/run.mjs --exp <expId> [--min-gain 500] [--deep] [--list] [--dry]".to_string());
            env.stderr
                .push("  node scripts/golden-dog-miss/run.mjs --window <startIso> <endIso> [--pack trading-standard-v1] [--deep]".to_string());
            return 1;
        }
    };
    let mode = if args.exp.is_some() { "exp" } else { "window" };
    let pack_key = if let Some(exp_id) = &args.exp {
        // resolvePackKeyForExp: lenient experiment config.strategyId
        let strategy_id = env
            .gateway
            .experiment_row(exp_id)
            .ok()
            .flatten()
            .map(|row| {
                let cfg = prop(&row, "config");
                if cfg.js_truthy() {
                    prop(&cfg, "strategyId")
                } else {
                    JsVal::Undefined
                }
            })
            .filter(|v| v.js_truthy())
            .map(|v| v.js_to_string());
        strategy_id.unwrap_or_else(|| args.pack.clone())
    } else {
        args.pack.clone()
    };

    // 1) universe
    let (exp_row, mut tokens) = if let Some(exp_id) = &args.exp {
        match universe_exp(env, exp_id) {
            Ok(u) => (Some(u.exp), u.tokens),
            Err(e) => {
                env.stderr.push(format!("FATAL {}", e));
                return 1;
            }
        }
    } else {
        let ws = args.win_start.clone().unwrap_or_default();
        let we = args.win_end.clone().unwrap_or_default();
        match universe_window(env, &ws, &we) {
            Ok(t) => (None, t),
            Err(e) => {
                env.stderr.push(format!("FATAL {}", e));
                return 1;
            }
        }
    };
    if let Some(only) = &args.only {
        tokens.retain(|t| prop(t, "token_address").js_to_string().to_lowercase() == *only);
    }
    let mut addresses: Vec<String> = Vec::new();
    for t in &tokens {
        let a = prop(t, "token_address").js_to_string().to_lowercase();
        if !addresses.contains(&a) {
            addresses.push(a);
        }
    }
    env.logs.push(format!(
        "== 宇宙 == {}{}；token 数={}（去重 {}）",
        mode,
        if let Some(e) = &args.exp {
            format!(" 实验 {}", slice_utf16(e, 8))
        } else {
            format!(
                " 窗口 {} → {}",
                args.win_start.clone().unwrap_or_default(),
                args.win_end.clone().unwrap_or_default()
            )
        },
        tokens.len(),
        addresses.len()
    ));

    // 2) profiles
    let profile_map = match fetch_profiles(env, &addresses) {
        Ok(m) => m,
        Err(e) => {
            env.stderr.push(format!("FATAL {}", e));
            return 1;
        }
    };
    let mut token_by_addr: HashMap<String, JsVal> = HashMap::new();
    for t in &tokens {
        token_by_addr.insert(
            prop(t, "token_address").js_to_string().to_lowercase(),
            t.clone(),
        );
    }
    let mut profiles: Vec<JsVal> = Vec::new();
    for a in &addresses {
        let p = profile_map.get(a).cloned().unwrap_or_else(JsVal::object);
        let t = token_by_addr.get(a).cloned().unwrap_or_else(JsVal::object);
        let sym_t = prop(&t, "token_symbol");
        let sym_p = prop(&p, "symbol");
        let symbol = if sym_t.js_truthy() {
            sym_t
        } else if sym_p.js_truthy() {
            sym_p
        } else {
            JsVal::String(String::new())
        };
        let status = opt_or_null(prop(&t, "status"));
        let platform = {
            let pt = prop(&t, "platform");
            if !pt.is_nullish() {
                pt
            } else {
                let pp = prop(&p, "platform");
                if pp.is_nullish() { JsVal::Null } else { pp }
            }
        };
        profiles.push(obj(vec![
            ("address", JsVal::String(a.clone())),
            ("symbol", symbol),
            ("status", status),
            ("platform", platform),
            ("category", opt_or_null(prop(&p, "category"))),
            ("max_change_percent", opt_or_null(prop(&p, "max_change_percent"))),
            ("final_change_percent", opt_or_null(prop(&p, "final_change_percent"))),
            ("peak_mcap_usd", opt_or_null(prop(&p, "peak_mcap_usd"))),
        ]));
    }

    // 3) select golden dogs
    let opts = obj(vec![
        ("minGain", JsVal::Number(args.min_gain)),
        (
            "excludeCategories",
            JsVal::array(args.exclude.iter().map(|s| JsVal::String(s.clone())).collect()),
        ),
    ]);
    let candidate_golden = select_golden_dogs(&JsVal::array(profiles), &opts);
    let candidate_addrs: Vec<String> = arr_of(&candidate_golden)
        .iter()
        .map(|g| prop(g, "address").js_to_string())
        .collect();
    let create_map = match fetch_first_event_map(env, &candidate_addrs, false) {
        Ok(m) => m,
        Err(e) => {
            env.stderr.push(format!("FATAL {}", e));
            return 1;
        }
    };
    let grad_map = match fetch_first_event_map(env, &candidate_addrs, true) {
        Ok(m) => m,
        Err(e) => {
            env.stderr.push(format!("FATAL {}", e));
            return 1;
        }
    };
    let mut golden_dogs: Vec<JsVal> = Vec::new();
    let mut fast_excluded: Vec<JsVal> = Vec::new();
    for g in arr_of(&candidate_golden) {
        let addr = prop(g, "address").js_to_string();
        let create = create_map.get(&addr);
        let grad = grad_map.get(&addr);
        let create_block = create
            .map(|c| {
                let p = prop(c, "payload");
                if p.js_truthy() { prop(&p, "blockNumber") } else { JsVal::Null }
            })
            .unwrap_or(JsVal::Null);
        let graduation_block = grad
            .map(|c| {
                let p = prop(c, "payload");
                if p.js_truthy() { prop(&p, "blockNumber") } else { JsVal::Null }
            })
            .unwrap_or(JsVal::Null);
        let c_n = to_num(&create_block);
        let g_n = to_num(&graduation_block);
        let span = if !create_block.is_nullish()
            && !graduation_block.is_nullish()
            && c_n.is_finite()
            && g_n.is_finite()
        {
            JsVal::Number(g_n - c_n)
        } else {
            JsVal::Null
        };
        let fast_in = obj(vec![
            ("createBlock", create_block.clone()),
            ("graduationBlock", graduation_block.clone()),
            ("belowBlocks", JsVal::Number(FAST_GRADUATION_BELOW_BLOCKS)),
        ]);
        let fast_in_graduation = match is_fast_graduation(&fast_in) {
            Ok(v) => v,
            Err(e) => {
                env.stderr.push(format!("FATAL {}", e.message));
                return 1;
            }
        };
        if fast_in_graduation {
            let mut item = g.clone();
            obj_set(&mut item, "graduationBlock", graduation_block);
            obj_set(&mut item, "createBlock", create_block);
            obj_set(&mut item, "blocksToGraduation", span);
            obj_set(&mut item, "excludeReason", JsVal::str("fast_graduation"));
            fast_excluded.push(item);
            continue;
        }
        golden_dogs.push(g.clone());
    }
    let gold_line = format!(
        "== 金狗 == 涨幅 ≥ {}% 且 分类在场 ∉ {{{}}} 且 非快出内盘(<{}块)：{} 只（快出内盘剔除 {} 只）",
        jsnum::number_to_string(args.min_gain),
        args.exclude.join(","),
        jsnum::number_to_string(FAST_GRADUATION_BELOW_BLOCKS),
        golden_dogs.len(),
        fast_excluded.len()
    );
    env.logs.push(gold_line);
    for g in &golden_dogs {
        let status = prop(g, "status");
        env.logs.push(format!(
            "   {}  {} {}%  {}{}",
            prop(g, "address").js_to_string(),
            pad_end(&prop(g, "symbol").js_to_string(), 10),
            prop(g, "max_change_percent").js_to_string(),
            {
                let cat = prop(g, "category");
                if cat.is_nullish() { "-".to_string() } else { cat.js_to_string() }
            },
            if status.js_truthy() {
                format!(" [{}]", status.js_to_string())
            } else {
                String::new()
            }
        ));
    }
    for g in &fast_excluded {
        env.logs.push(format!(
            "   [剔除·快出内盘 {}块] {}  {} {}%  {}",
            prop(g, "blocksToGraduation").js_to_string(),
            prop(g, "address").js_to_string(),
            pad_end(&prop(g, "symbol").js_to_string(), 10),
            prop(g, "max_change_percent").js_to_string(),
            prop(g, "category").js_to_string()
        ));
    }

    let data_dir = env.root.join("scripts").join("golden-dog-miss").join("data");
    let ts = env.ts_name();
    let out_dir = data_dir.join(&ts);
    if args.list {
        if !args.dry {
            if let Err(e) = fs::create_dir_all(&out_dir) {
                env.stderr.push(format!("FATAL {}", e));
                return 1;
            }
            if let Err(e) = fs::write(
                out_dir.join("excluded-fast-graduation.json"),
                pretty_stringify(&JsVal::array(fast_excluded.clone())),
            ) {
                env.stderr.push(format!("FATAL {}", e));
                return 1;
            }
            env.logs.push(String::new());
            env.logs.push(format!(
                "== 快出内盘排除清单 == {}/excluded-fast-graduation.json",
                out_dir.display()
            ));
        }
        env.logs.push(String::new());
        env.logs.push("[--list] 仅圈金狗，不做归因".to_string());
        return 0;
    }
    if mode == "window" && !args.deep {
        env.logs.push(String::new());
        env.logs.push("[window 模式无实验信号可归因] 仅圈金狗；加 --deep 用 --pack 重放「该买哪条腿」".to_string());
        return 0;
    }

    // 4) buy legs
    let (pack_row, pack_buy_legs) = match resolve_buy_legs(env, &pack_key) {
        Ok(v) => v,
        Err(e) => {
            env.stderr.push(format!("FATAL {}", e));
            return 1;
        }
    };
    let mut buy_legs = pack_buy_legs.clone();
    let exp_active_ids: Option<Vec<String>> = if mode == "exp" {
        let cfg_pt = exp_row
            .as_ref()
            .map(|e| prop(e, "config"))
            .filter(|c| c.js_truthy())
            .map(|c| prop(&c, "pointTypes"))
            .filter(|v| v.js_truthy())
            .unwrap_or(JsVal::Null);
        let override_map = match resolve_point_type_override(&cfg_pt) {
            Ok(m) => m,
            Err(e) => {
                env.stderr.push(format!("FATAL {}", e));
                return 1;
            }
        };
        let eff = effective_point_type_active(override_map.as_ref());
        let ids: Vec<String> = point_type_ids()
            .into_iter()
            .filter(|id| active_lookup(&eff, id) == Some(true))
            .collect();
        buy_legs.retain(|l| {
            let pt = prop(l, "pointType");
            if !pt.js_truthy() {
                return true;
            }
            let pts = pt.js_to_string();
            active_lookup(&eff, &pts) == Some(true)
        });
        Some(ids)
    } else {
        None
    };
    let age_union = compute_legs_age_union(&JsVal::array(buy_legs.clone()));
    let min_evaluable_age_ms = if age_union.js_truthy() {
        let m = to_num(&prop(&age_union, "minAgeMinutes"));
        if m.is_finite() { m * 60000.0 } else { 0.0 }
    } else {
        0.0
    };
    let age_union_text = if age_union.js_truthy() {
        format!(
            "[{}m, {}m]",
            prop(&age_union, "minAgeMinutes").js_to_string(),
            prop(&age_union, "maxAgeMinutes").js_to_string()
        )
    } else {
        "无界".to_string()
    };
    env.logs.push(format!(
        "== 策略包 == {} v{}（买 {}/{} 腿{}）| age 并集={}{}",
        prop(&pack_row, "name").js_to_string(),
        prop(&pack_row, "version").js_to_string(),
        buy_legs.len(),
        pack_buy_legs.len(),
        if mode == "exp" { "，已按实验有效激活类型过滤" } else { "" },
        age_union_text,
        if let Some(ids) = &exp_active_ids {
            format!(" | 激活类型={}", ids.join(","))
        } else {
            String::new()
        }
    ));

    // 5) signals (exp mode)
    let mut signals_by_token: HashMap<String, Vec<JsVal>> = HashMap::new();
    let mut horizon_ms: Option<f64> = None;
    if let Some(exp_id) = &args.exp {
        match fetch_signals_by_token(env, exp_id) {
            Ok((m, last_sig)) => {
                signals_by_token = m;
                let stop_ms = exp_row
                    .as_ref()
                    .map(|e| {
                        let s = prop(e, "stopped_at");
                        if s.js_truthy() {
                            let t = date_parse_value(&s);
                            if t.is_finite() { Some(t) } else { None }
                        } else {
                            None
                        }
                    })
                    .unwrap_or(None);
                let last_ms = last_sig
                    .as_ref()
                    .and_then(|s| {
                        let t = date_parse_value(&JsVal::String(s.clone()));
                        if t.is_finite() && t != 0.0 { Some(t) } else { None }
                    });
                horizon_ms = last_ms.or(stop_ms).or(Some(env.now_ms()));
            }
            Err(e) => {
                env.stderr.push(format!("FATAL {}", e));
                return 1;
            }
        }
    }

    // 7) per golden dog
    let mut report: Vec<JsVal> = Vec::new();
    let mut partial_fail = 0usize;
    let replay_legs = if args.deep {
        match legs_for_replay(&JsVal::array(buy_legs.clone())) {
            Ok(v) => Some(v),
            Err(e) => {
                env.stderr.push(format!("FATAL {}", e.message));
                return 1;
            }
        }
    } else {
        None
    };
    for g0 in &golden_dogs {
        let mut g = g0.clone();
        let addr = prop(&g, "address").js_to_string();
        let create = create_map.get(&addr).cloned();
        let created_at_ms = create.as_ref().and_then(|c| {
            let t = date_parse_value(&prop(c, "block_time"));
            if t.is_finite() { Some(t) } else { None }
        });
        let sym_empty = !prop(&g, "symbol").js_truthy();
        if sym_empty {
            if let Some(c) = &create {
                let p = prop(c, "payload");
                if p.js_truthy() {
                    let s = prop(&p, "symbol");
                    if s.js_truthy() {
                        obj_set(&mut g, "symbol", s);
                    }
                }
            }
        }
        let mut entry = g.clone();
        obj_set(&mut entry, "bucket", JsVal::Null);
        obj_set(&mut entry, "label", JsVal::Null);
        obj_set(&mut entry, "primary_code", JsVal::Null);
        obj_set(&mut entry, "signal_count", JsVal::Number(0.0));
        obj_set(&mut entry, "should_buy_leg", JsVal::Null);
        obj_set(&mut entry, "should_buy_type", JsVal::Null);
        obj_set(&mut entry, "should_buy_ts", JsVal::Null);
        obj_set(&mut entry, "signals", JsVal::array(Vec::new()));

        if mode == "exp" {
            let raw_signals = signals_by_token.get(&addr).cloned().unwrap_or_default();
            let sigs: Vec<JsVal> = raw_signals.iter().map(normalize_signal).collect();
            obj_set(&mut entry, "signal_count", JsVal::Number(sigs.len() as f64));
            obj_set(&mut entry, "signals", JsVal::array(sigs.clone()));
            let status = prop(&g, "status").js_to_string();
            let bought = matches!(status.as_str(), "bought" | "exited" | "sold");
            let cls = classify_miss_by_signals(&obj(vec![
                ("bought", JsVal::Bool(bought)),
                ("signals", JsVal::array(sigs)),
            ]));
            let bucket = prop(&cls, "bucket").js_to_string();
            obj_set(&mut entry, "bucket", JsVal::String(bucket.clone()));
            obj_set(&mut entry, "label", prop(&cls, "label"));
            let pc = prop(&cls, "primaryCode");
            obj_set(&mut entry, "primary_code", if pc.js_truthy() { pc } else { JsVal::Null });
            if bucket == "D" {
                let observed_age_ms = match (created_at_ms, horizon_ms) {
                    (Some(c), Some(h)) if c != 0.0 && h != 0.0 => {
                        let d = h - c;
                        if d > 0.0 { d } else { 0.0 }
                    }
                    _ => 0.0,
                };
                let born_too_late = match (created_at_ms, horizon_ms) {
                    (Some(c), Some(h)) => c > h,
                    _ => false,
                };
                let sub = classify_zero_signal_sub_bucket(&obj(vec![
                    ("bornTooLate", JsVal::Bool(born_too_late)),
                    ("minEvaluableAgeMs", JsVal::Number(min_evaluable_age_ms)),
                    ("observedAgeMs", JsVal::Number(observed_age_ms)),
                ]));
                let sub_code = prop(&sub, "sub").js_to_string();
                obj_set(&mut entry, "sub", JsVal::String(sub_code.clone()));
                let label = format!("{} → {}", prop(&cls, "label").js_to_string(), prop(&sub, "label").js_to_string());
                obj_set(&mut entry, "label", JsVal::String(label));
            }
        } else {
            obj_set(&mut entry, "bucket", JsVal::str("D"));
        }

        let needs_replay = mode == "window"
            || (prop(&entry, "bucket").js_to_string() == "D"
                && prop(&entry, "sub").js_to_string() == "D3_OR_D4");
        if args.deep && needs_replay {
            if let Some(rl) = replay_legs.as_ref() {
            let legs = prop(rl, "legs");
            match deep_replay_token(env, &addr, create.as_ref(), &legs) {
                Ok(dr) => {
                    obj_set(&mut entry, "tickCount", JsVal::Number(dr.tick_count as f64));
                    let mut replay_hits: Vec<JsVal> = Vec::new();
                    for h in arr_of(&dr.hits) {
                        replay_hits.push(obj(vec![
                            ("legId", prop(h, "legId")),
                            ("priority", prop(h, "priority")),
                            ("tsIso", prop(h, "tsIso")),
                            ("priceBnb", prop(h, "priceBnb")),
                        ]));
                    }
                    obj_set(&mut entry, "replayHits", JsVal::array(replay_hits));
                    let by_id = prop(rl, "byId");
                    let sb = pick_earliest_should_buy(&dr.hits, &by_id);
                    if sb.js_truthy() {
                        obj_set(
                            &mut entry,
                            "should_buy_leg",
                            JsVal::String(format!("P{}", prop(&sb, "priority").js_to_string())),
                        );
                        let pt = prop(&sb, "pointType");
                        obj_set(&mut entry, "should_buy_type", if pt.js_truthy() { pt } else { JsVal::Null });
                        obj_set(&mut entry, "should_buy_ts", prop(&sb, "tsIso"));
                        obj_set(&mut entry, "sub", JsVal::str("D4"));
                        let sbt = prop(&sb, "pointType");
                        let label = format!(
                            "零信号但理论命中：{}{}",
                            prop(&sb, "legId").js_to_string(),
                            if sbt.js_truthy() {
                                format!("（{}）", sbt.js_to_string())
                            } else {
                                String::new()
                            }
                        ) + &format!(" @ {}", prop(&sb, "tsIso").js_to_string());
                        obj_set(&mut entry, "label", JsVal::String(label));
                    } else {
                        obj_set(&mut entry, "sub", JsVal::str("D3"));
                        obj_set(
                            &mut entry,
                            "label",
                            JsVal::str("零信号且无腿 condition 命中（重放零命中）"),
                        );
                    }
                }
                Err(msg) => {
                    partial_fail += 1;
                    obj_set(&mut entry, "replayError", JsVal::String(msg.clone()));
                    env.stderr.push(format!(
                        "⚠ 深挖失败 {}: {}",
                        slice_utf16(&addr, 10),
                        msg
                    ));
                }
            }
            }
        }
        report.push(entry);
    }

    // 8) outputs
    if args.dry {
        env.logs.push(String::new());
        env.logs.push(format!(
            "[dry-run] 未写文件；输出目录 = {}",
            out_dir.display()
        ));
        print_summary(env, &report);
        // B4/divergence: JS discards async main() return value → exit 0 always.
        return 0;
    }
    if let Err(e) = fs::create_dir_all(&out_dir) {
        env.stderr.push(format!("FATAL {}", e));
        return 1;
    }
    if let Err(e) = fs::write(
        out_dir.join("excluded-fast-graduation.json"),
        pretty_stringify(&JsVal::array(fast_excluded.clone())),
    ) {
        env.stderr.push(format!("FATAL {}", e));
        return 1;
    }
    if let Err(e) = fs::write(
        out_dir.join("golden-dogs.json"),
        pretty_stringify(&JsVal::array(report.clone())),
    ) {
        env.stderr.push(format!("FATAL {}", e));
        return 1;
    }
    let cols = JsVal::array(
        CSV_COLUMNS
            .iter()
            .map(|(k, l)| obj(vec![("key", JsVal::str(*k)), ("label", JsVal::str(*l))]))
            .collect(),
    );
    let csv = to_csv(&JsVal::array(report.clone()), &cols);
    if let Err(e) = fs::write(out_dir.join("golden-dogs.csv"), csv.as_bytes()) {
        env.stderr.push(format!("FATAL {}", e));
        return 1;
    }
    let md = build_report_markdown(env, &report, &args, &pack_row, &fast_excluded);
    if let Err(e) = fs::write(out_dir.join("report.md"), md.as_bytes()) {
        env.stderr.push(format!("FATAL {}", e));
        return 1;
    }
    env.logs.push(String::new());
    env.logs.push(format!("== 输出 == {}/", out_dir.display()));
    env.logs.push("   golden-dogs.json / golden-dogs.csv / report.md".to_string());
    print_summary(env, &report);
    let _ = partial_fail;
    0
}

pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = GoldenDogEnv {
        root,
        clock,
        gateway: Box::new(crate::prod_gateways::ProdGoldenDogGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_with_env(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

