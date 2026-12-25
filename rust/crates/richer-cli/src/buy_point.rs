//! M3-T2 buy-point CLI tooling.
//!
//! Implemented: `buy-point build-set-signals` / `buy-point build-set`
//! (DB via injected gateway), `buy-point run --dry` (deterministic snapshot →
//! state → FP47 code factors; non-dry refuses with `UNSUPPORTED_LIVE_LLM`),
//! plus `mine-ladder` pure library (`crate::mine_ladder`).

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::{prop, to_num};
use richer_analysis::jstime::{date_ms_of, to_iso_string};
use richer_analysis::v8_sort::v8_sort_by;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::tools_json::{compact_stringify, parse_ordered};

pub const LIMIT: f64 = 4000.0;
pub const PAGE: usize = 1000;

/// Injected DB gateway for `build-set-signals`.
pub trait BuyPointSignalsGateway {
    /// `strategy_signals` select('id',{count:'exact'}) eq experiment_id + signal_type=BUY limit 1.
    fn count_buy_signals(&mut self, exp_id: &str) -> Result<f64, String>;
    /// `strategy_signals` select id,created_at,signal_type,token_address,metadata
    /// eq experiment_id + signal_type=BUY order id asc range(offset, offset+limit-1).
    fn buy_signals_page(
        &mut self,
        exp_id: &str,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableBuyPointGateway;
impl BuyPointSignalsGateway for UnavailableBuyPointGateway {
    fn count_buy_signals(&mut self, _e: &str) -> Result<f64, String> {
        Err("build-set-signals: 真实 DB 网关未接线（需宿主注入 BuyPointSignalsGateway）".to_string())
    }
    fn buy_signals_page(&mut self, _e: &str, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("build-set-signals: 真实 DB 网关未接线".to_string())
    }
}

pub struct BuyPointEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub gateway: Box<dyn BuyPointSignalsGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn slice_utf16(s: &str, n: usize) -> String {
    let units: Vec<u16> = s.encode_utf16().collect();
    if units.len() <= n {
        s.to_string()
    } else {
        String::from_utf16_lossy(&units[..n])
    }
}

/// `legShort(legId)`: `/^buy_\d+_(\d+)$/` → `t<n>`, else `legId || null`.
pub fn leg_short(leg_id: &JsVal) -> JsVal {
    let s = if leg_id.js_truthy() {
        leg_id.js_to_string()
    } else {
        String::new()
    };
    if let Some(rest) = s.strip_prefix("buy_") {
        if let Some(pos) = rest.find('_') {
            let a = &rest[..pos];
            let b = &rest[pos + 1..];
            if !a.is_empty()
                && a.bytes().all(|c| c.is_ascii_digit())
                && !b.is_empty()
                && b.bytes().all(|c| c.is_ascii_digit())
            {
                return JsVal::String(format!("t{}", b));
            }
        }
    }
    if leg_id.js_truthy() {
        leg_id.clone()
    } else {
        JsVal::Null
    }
}

fn ts_of(v: &JsVal) -> f64 {
    date_ms_of(v)
}

fn pct_of(p: &JsVal, px: &JsVal) -> JsVal {
    if matches!(p, JsVal::Null) || !px.js_truthy() {
        return JsVal::Null;
    }
    let pn = to_num(p);
    let xn = to_num(px);
    JsVal::Number(jsnum::round((pn / xn - 1.0) * 1000.0) / 10.0)
}

/// `fwdOf(rows, tsFn, idx, sc, px)`.
pub fn fwd_of(rows: &[JsVal], idx: usize, sc: f64, px: &JsVal) -> JsVal {
    let mut entries: Vec<(String, JsVal)> = Vec::new();
    for w in [60.0f64, 300.0, 900.0] {
        let mut mx: Option<JsVal> = None;
        let mut last: Option<JsVal> = None;
        for r in rows.iter().skip(idx + 1) {
            let bt = ts_of(&prop(r, "block_time"));
            if bt > sc + w * 1000.0 {
                continue;
            }
            let pv = prop(r, "price_bnb");
            let outlier = prop(r, "price_outlier").js_truthy();
            let p = if pv.js_truthy() && !outlier {
                Some(pv)
            } else {
                None
            };
            let p = match p {
                Some(p) => p,
                None => continue,
            };
            let better = match &mx {
                None => true,
                Some(m) => to_num(&p) > to_num(m),
            };
            if better {
                mx = Some(p.clone());
            }
            last = Some(p);
        }
        let mx_v = mx.clone().unwrap_or(JsVal::Null);
        let last_v = last.clone().unwrap_or(JsVal::Null);
        entries.push((
            jsnum::number_to_string(w),
            obj(vec![
                ("mx", pct_of(&mx_v, px)),
                ("last", pct_of(&last_v, px)),
            ]),
        ));
    }
    JsVal::object_from(entries)
}

/// `build-set-signals --set <name>`.
pub fn build_set_signals(args: &[String], env: &mut BuyPointEnv) -> i32 {
    let set_name = args
        .iter()
        .position(|a| a == "--set")
        .and_then(|i| args.get(i + 1).cloned())
        .unwrap_or_default();
    if set_name.is_empty() {
        env.stderr
            .push("用法: node scripts/buy-point/build-set-signals.cjs --set <name>".to_string());
        return 1;
    }
    let sets_dir = env.root.join("scripts").join("buy-point").join("sets");
    let set_file = sets_dir.join(format!("{}.json", set_name));
    let text = match fs::read_to_string(&set_file) {
        Ok(t) => t,
        Err(e) => {
            env.stderr.push(format!("{}", e));
            return 1;
        }
    };
    let doc = match parse_ordered(&text) {
        Ok(d) => d,
        Err(e) => {
            env.stderr.push(format!("{}", e));
            return 1;
        }
    };
    let points = prop(&doc, "points");
    let points_arr: &[JsVal] = match &points {
        JsVal::Array(a) => a.as_slice(),
        _ => &[],
    };
    let mut exp_ids: Vec<String> = Vec::new();
    let mut tokens: Vec<String> = Vec::new();
    for p in points_arr {
        let eid = prop(p, "experimentId");
        if eid.js_truthy() {
            let s = eid.js_to_string();
            if !exp_ids.contains(&s) {
                exp_ids.push(s);
            }
        }
        let ta = prop(p, "tokenAddress");
        let tok = if ta.js_truthy() {
            ta.js_to_string().to_lowercase()
        } else {
            String::new()
        };
        if !tokens.contains(&tok) {
            tokens.push(tok);
        }
    }
    env.logs.push(format!(
        "set: {} | points: {} | tokens: {} | exps: {}",
        set_name,
        points_arr.len(),
        tokens.len(),
        exp_ids.join(",")
    ));

    let mut by_token: HashMap<String, Vec<JsVal>> = HashMap::new();
    for exp_id in &exp_ids {
        let total = match env.gateway.count_buy_signals(exp_id) {
            Ok(t) => t,
            Err(msg) => {
                env.stderr
                    .push(format!("strategy_signals 计数失败: {}", msg));
                return 1;
            }
        };
        if total > LIMIT {
            env.stderr.push(format!(
                "信号行 {} > 上限 {}，防失控——放宽 LIMIT 再跑",
                jsnum::number_to_string(total),
                jsnum::number_to_string(LIMIT)
            ));
            return 1;
        }
        let mut got = 0usize;
        let mut off = 0f64;
        loop {
            let rows = match env.gateway.buy_signals_page(exp_id, off as usize, PAGE) {
                Ok(r) => r,
                Err(msg) => {
                    env.stderr
                        .push(format!("strategy_signals 查询失败: {}", msg));
                    return 1;
                }
            };
            for r in &rows {
                let ta = prop(r, "token_address");
                let k = if ta.js_truthy() {
                    ta.js_to_string().to_lowercase()
                } else {
                    String::new()
                };
                by_token.entry(k).or_default().push(r.clone());
            }
            got += rows.len();
            if rows.len() < PAGE {
                break;
            }
            off += PAGE as f64;
            if !(off < total || off == 0.0) {
                break;
            }
        }
        env.logs.push(format!(
            "exp {} BUY 信号行: {} / {}",
            slice_utf16(exp_id, 8),
            got,
            jsnum::number_to_string(total)
        ));
    }

    let mut marks_entries: Vec<(String, JsVal)> = Vec::new();
    let mut total_marks = 0usize;
    for token in &tokens {
        let sigs = by_token.get(token).cloned().unwrap_or_default();
        let ticks_file = sets_dir
            .join(format!("{}-ticks", set_name))
            .join(format!("{}.json", token));
        if sigs.is_empty() || !ticks_file.exists() {
            if !sigs.is_empty() {
                env.logs.push(format!(
                    "warn: ticks 文件缺 {} 信号 {} 条跳过",
                    token,
                    sigs.len()
                ));
            }
            continue;
        }
        // File exists (checked above): read/parse errors are fail-loud like JS
        // readFileSync/JSON.parse throwing into the top-level catch (exit 1).
        let raw_ticks = match fs::read_to_string(&ticks_file) {
            Ok(t) => t,
            Err(e) => {
                env.stderr.push(e.to_string());
                return 1;
            }
        };
        let tick_doc = match parse_ordered(&raw_ticks) {
            Ok(d) => d,
            Err(e) => {
                env.stderr.push(e);
                return 1;
            }
        };
        let rows_v = prop(&tick_doc, "rows");
        let rows: Vec<JsVal> = match &rows_v {
            JsVal::Array(a) => a.to_vec(),
            _ => Vec::new(),
        };
        let mut base = JsVal::Null;
        for r in &rows {
            let pv = prop(r, "price_bnb");
            if pv.js_truthy() && !prop(r, "price_outlier").js_truthy() {
                base = pv;
                break;
            }
        }
        let mut sigs_sorted = sigs.clone();
        v8_sort_by(&mut sigs_sorted, |a, b| {
            let d = ts_of(&prop(a, "created_at")) - ts_of(&prop(b, "created_at"));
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
        let mut arr: Vec<JsVal> = Vec::new();
        for s in &sigs_sorted {
            let m_v = prop(s, "metadata");
            let m = if m_v.js_truthy() { m_v } else { JsVal::object() };
            let sc = ts_of(&prop(s, "created_at"));
            let mut idx: i64 = -1;
            for (i, r) in rows.iter().enumerate() {
                if ts_of(&prop(r, "block_time")) <= sc {
                    idx = i as i64;
                }
            }
            if idx < 0 {
                continue;
            }
            let idx_u = idx as usize;
            let mut px = JsVal::Null;
            let mut i = idx_u as i64;
            while i >= 0 {
                let r = &rows[i as usize];
                let pv = prop(r, "price_bnb");
                if pv.js_truthy() && !prop(r, "price_outlier").js_truthy() {
                    px = pv;
                    break;
                }
                i -= 1;
            }
            let sg_v = prop(&m, "signalGate");
            let sg = if sg_v.js_truthy() { sg_v } else { JsVal::object() };
            let leg_id_raw = prop(&sg, "legId");
            let leg_id = if leg_id_raw.js_truthy() {
                leg_id_raw.clone()
            } else {
                JsVal::Null
            };
            let leg = leg_short(&leg_id_raw);
            let trigger_no = {
                let v = prop(&sg, "triggerNo");
                if v.is_nullish() { JsVal::Null } else { v }
            };
            let vs_first = if px.js_truthy() && base.js_truthy() {
                JsVal::Number(
                    jsnum::round((to_num(&px) / to_num(&base) - 1.0) * 1000.0) / 10.0,
                )
            } else {
                JsVal::Null
            };
            let exec = {
                let v = prop(&m, "execution_status");
                if v.js_truthy() { v } else { JsVal::Null }
            };
            let reason = {
                let v = prop(&m, "execution_reason");
                if v.js_truthy() {
                    v
                } else {
                    let r2 = if prop(&m, "signalGate").js_truthy() {
                        prop(&sg, "reason")
                    } else {
                        JsVal::Undefined
                    };
                    if r2.js_truthy() { r2 } else { JsVal::Null }
                }
            };
            let fwd = fwd_of(&rows, idx_u, sc, &px);
            arr.push(obj(vec![
                ("at", prop(s, "created_at")),
                ("legId", leg_id),
                ("leg", leg),
                ("triggerNo", trigger_no),
                ("tickNo", JsVal::Number((idx + 1) as f64)),
                ("totalTicks", JsVal::Number(rows.len() as f64)),
                ("priceBnb", px.clone()),
                ("vsFirstPct", vs_first),
                ("exec", exec),
                ("reason", reason),
                ("fwd", fwd),
            ]));
        }
        if !arr.is_empty() {
            total_marks += arr.len();
            marks_entries.push((token.clone(), JsVal::array(arr)));
        }
    }
    let built_at = to_iso_string(env.clock.now_ms()).unwrap_or_default();
    let out = obj(vec![
        ("setName", JsVal::String(set_name.clone())),
        ("builtAt", JsVal::String(built_at)),
        ("generatedBy", JsVal::str("build-set-signals.cjs")),
        ("marks", JsVal::object_from(marks_entries.clone())),
    ]);
    let out_file = sets_dir.join(format!("{}-signals.json", set_name));
    if let Err(e) = fs::write(&out_file, compact_stringify(&out)) {
        env.stderr.push(e.to_string());
        return 1;
    }
    env.logs.push(format!(
        "输出: {} | tokens 带标记: {} | 信号标记总数: {}",
        out_file.display(),
        marks_entries.len(),
        total_marks
    ));
    0
}

/// Dispatch `richer buy-point <run|build-set|build-set-signals> ...`.
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let sub = args.first().map(String::as_str).unwrap_or("");
    match sub {
        "build-set-signals" => {
            let store = crate::prod_gateways::ProdStore::from_env();
            let mut env = BuyPointEnv {
                root,
                clock,
                gateway: Box::new(crate::prod_gateways::ProdBuyPointGateway::new(store)),
                logs: Vec::new(),
                stderr: Vec::new(),
            };
            let code = build_set_signals(&args[1..], &mut env);
            for l in env.logs.iter() {
                println!("{}", l);
            }
            for e in env.stderr.iter() {
                eprintln!("{}", e);
            }
            code
        }
        "run" => {
            let mut env = crate::buy_point_run::BuyPointRunEnv {
                root,
                clock,
                logs: Vec::new(),
                stderr: Vec::new(),
            };
            let code = crate::buy_point_run::run_buy_point(&args[1..], &mut env);
            for l in env.logs.iter() {
                println!("{}", l);
            }
            for e in env.stderr.iter() {
                eprintln!("{}", e);
            }
            code
        }
        "build-set" => crate::buy_point_build_set::run_cli_subcommand(&args[1..]),
        other => {
            eprintln!(
                "buy-point: 未知子命令 {other:?}（支持 build-set / build-set-signals / run --dry）"
            );
            2
        }
    }
}
