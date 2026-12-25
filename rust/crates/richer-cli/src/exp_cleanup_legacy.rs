//! Legacy four-step exp-cleanup tools (spec §2.12 old scripts, kept for
//! compatibility/manual staged runs):
//! - `exp-cleanup-list`     (`scripts/exp-cleanup-list.cjs`, read-only)
//! - `exp-cleanup-archive`  (`scripts/exp-cleanup-archive.cjs`)
//! - `exp-cleanup-delete`   (`scripts/exp-cleanup-delete.cjs`, exit 9 assert / 4 residual)
//! - `exp-cleanup-readback` (`scripts/exp-cleanup-readback.cjs`, exit 3 bad)
//!
//! Exit codes / batch sizes / label strings mirror the JS scripts exactly
//! (`experiment_tokens` batch 300 in delete vs 400 in the unified tool).

use std::fs;
use std::path::{Path, PathBuf};
use std::rc::Rc;

use richer_analysis::jsutil::{obj_set, prop, to_fixed_num, to_fixed_str};
use richer_analysis::jstime::to_iso_string;
use richer_core::Clock;
use richer_core::SystemClock;
use richer_strategy::JsVal;

use crate::exp_cleanup::{chunk_array, compile_regex, md5_hex, DbErr, ExpCleanupEnv};
use crate::exp_cleanup_pure::js_num_str;
use crate::tools_json::{compact_stringify, parse_ordered, pretty_stringify_indent};

const LEGACY_CHILDREN: [(&str, usize); 3] = [
    ("strategy_signals", 400),
    ("trades", 400),
    ("experiment_tokens", 300),
];

const LEGACY_READBACK_TABLES: [&str; 11] = [
    "strategy_signals",
    "trades",
    "experiment_tokens",
    "token_holders",
    "early_participant_trades",
    "experiment_events",
    "portfolio_snapshots",
    "experiment_time_series_data",
    "token_position_analyses",
    "narrative_analysis_rounds",
    "wss_price_ticks",
];

fn raw_msg(e: DbErr) -> String {
    match e {
        DbErr::Response(m) => m,
        DbErr::Thrown(m) => m,
    }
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

fn js_pad_end(s: &str, target: usize) -> String {
    let len = s.encode_utf16().count();
    if len >= target {
        s.to_string()
    } else {
        let mut out = s.to_string();
        for _ in 0..(target - len) {
            out.push(' ');
        }
        out
    }
}

fn js_pad_start(s: &str, target: usize) -> String {
    let len = s.encode_utf16().count();
    if len >= target {
        s.to_string()
    } else {
        let mut out = String::new();
        for _ in 0..(target - len) {
            out.push(' ');
        }
        out.push_str(s);
        out
    }
}

fn js_str_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

fn as_array(v: &JsVal) -> Vec<JsVal> {
    match v {
        JsVal::Array(items) => (**items).clone(),
        _ => Vec::new(),
    }
}

fn id_str(v: &JsVal) -> String {
    prop(v, "id").js_to_string()
}

fn is_backtest(v: &JsVal) -> bool {
    matches!(prop(v, "trading_mode"), JsVal::String(ref s) if s == "backtest")
}

fn is_running(v: &JsVal) -> bool {
    matches!(prop(v, "status"), JsVal::String(ref s) if s == "running" || s == "initializing")
}

fn arg_val(argv: &[String], flag: &str) -> Option<String> {
    let i = argv.iter().position(|a| a == flag)?;
    argv.get(i + 1).cloned()
}

fn now_iso(env: &ExpCleanupEnv) -> Result<String, String> {
    to_iso_string(env.clock.now_ms())
}

fn file_write(path: &Path, text: &str) -> Result<(), String> {
    fs::write(path, text.as_bytes()).map_err(|e| e.to_string())
}

fn fetch_experiments_by_ids(
    env: &mut ExpCleanupEnv,
    cols: &str,
    ids: &[String],
) -> Result<Vec<JsVal>, String> {
    let chunks = chunk_array(ids, 50.0);
    let mut out: Vec<JsVal> = Vec::new();
    for ch in chunks {
        let rows = env
            .gateway
            .experiments_by_ids(&ch, cols)
            .map_err(raw_msg)?;
        out.extend(rows);
    }
    Ok(out)
}

fn count_ticks(env: &mut ExpCleanupEnv, ids: &[String]) -> Result<u64, String> {
    let chunks = chunk_array(ids, 50.0);
    let mut total = 0u64;
    for ch in chunks {
        let n = env
            .gateway
            .count_in_by_experiment("wss_price_ticks", &ch)
            .map_err(raw_msg)?;
        total = total.wrapping_add(n);
    }
    Ok(total)
}

fn count_by_ids_in_table(
    env: &mut ExpCleanupEnv,
    table: &str,
    ids: &[String],
) -> Result<u64, String> {
    let chunks = chunk_array(ids, 50.0);
    let mut total = 0u64;
    for ch in chunks {
        let n = env
            .gateway
            .count_in_by_id(table, &ch)
            .map_err(raw_msg)?;
        total = total.wrapping_add(n);
    }
    Ok(total)
}

fn print_out(env: &mut ExpCleanupEnv, s: String) {
    env.logs.push(s);
}

fn proc_hits(env: &mut ExpCleanupEnv, want_ids: &[String]) -> Result<Vec<String>, String> {
    let procs = env.proc_probe.list_engine_processes()?;
    Ok(procs
        .split('\n')
        .filter(|l| !l.is_empty() && want_ids.iter().any(|id| l.contains(id.as_str())))
        .map(|s| s.to_string())
        .collect())
}

// ───────────────────────────── legacy list ─────────────────────────────

pub fn run_exp_cleanup_list(argv: &[String], env: &mut ExpCleanupEnv) -> i32 {
    match list_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn list_inner(argv: &[String], env: &mut ExpCleanupEnv) -> Result<i32, String> {
    let match_pat = arg_val(argv, "--match").unwrap_or_default();
    let keep_raw = arg_val(argv, "--keep").unwrap_or_default();
    let mut keep: Vec<String> = Vec::new();
    for s in keep_raw.split(',').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if !keep.contains(&s.to_string()) {
            keep.push(s.to_string());
        }
    }
    if match_pat.is_empty() {
        env.stderr.push("缺 --match <正则>".to_string());
        return Ok(2);
    }
    let re = compile_regex(&match_pat, true)
        .map_err(|e| format!("Invalid regular expression: /{}/i: {}", match_pat, e))?;
    // fetchAllExperiments: order id range(off, off+999), r.error checked
    let mut rows: Vec<JsVal> = Vec::new();
    let mut off = 0usize;
    loop {
        let r = env
            .gateway
            .experiments_page(off, 1000)
            .map_err(raw_msg)?;
        let n = r.len();
        rows.extend(r);
        if n < 1000 {
            break;
        }
        off += 1000;
    }
    let named = |x: &JsVal| -> bool {
        let name_v = prop(x, "experiment_name");
        let s = if name_v.js_truthy() {
            name_v.js_to_string()
        } else {
            String::new()
        };
        re.test(s.trim())
    };
    let matched: Vec<JsVal> = rows.iter().filter(|x| named(x)).cloned().collect();
    let is_keep = |x: &JsVal| -> bool {
        matches!(prop(x, "id"), JsVal::String(ref s) if keep.contains(s))
    };
    let mut cand: Vec<JsVal> = matched.iter().filter(|x| !is_keep(x)).cloned().collect();
    let kept_but_matched: Vec<JsVal> = matched.iter().filter(|x| is_keep(x)).cloned().collect();
    for x in cand.iter_mut() {
        let eid = id_str(x);
        let t = env
            .gateway
            .trades_for_experiment(&eid, 5000)
            .map_err(|e| format!("trades：{}", raw_msg(e)))?;
        let ok: Vec<&JsVal> = t
            .iter()
            .filter(|v| matches!(prop(v, "trade_status"), JsVal::String(ref s) if s == "success"))
            .collect();
        let mut pnl = 0.0_f64;
        for v in &ok {
            let buy = matches!(prop(v, "trade_direction"), JsVal::String(ref s) if s == "buy");
            let num_or_zero = |key: &str| -> f64 {
                let amt = prop(v, key);
                let vv = if amt.js_truthy() { amt } else { JsVal::Number(0.0) };
                vv.js_to_number()
            };
            let val = if buy {
                if matches!(prop(v, "input_currency"), JsVal::String(ref s) if s == "BNB") {
                    num_or_zero("input_amount")
                } else {
                    num_or_zero("output_amount")
                }
            } else if matches!(prop(v, "output_currency"), JsVal::String(ref s) if s == "BNB") {
                num_or_zero("output_amount")
            } else {
                num_or_zero("input_amount")
            };
            pnl += if buy { -val } else { val };
        }
        let s = env
            .gateway
            .count_eq_by_experiment("strategy_signals", &eid)
            .map_err(|e| format!("signals：{}", raw_msg(e)))?;
        obj_set(x, "trades", JsVal::Number(ok.len() as f64));
        obj_set(x, "signals", JsVal::Number(s as f64));
        obj_set(x, "pnlApprox", JsVal::Number(to_fixed_num(pnl, 4)));
    }
    let ids: Vec<String> = cand.iter().map(id_str).collect();
    let tick_rows = count_ticks(env, &ids).map_err(|e| format!("ticks：{}", e))?;
    let not_backtest: Vec<&JsVal> = cand.iter().filter(|x| !is_backtest(x)).collect();
    let running: Vec<&JsVal> = cand.iter().filter(|x| is_running(x)).collect();
    let at = now_iso(env)?;
    let out = JsVal::object_from(vec![
        ("at".to_string(), JsVal::str(at)),
        ("match".to_string(), JsVal::str(match_pat.clone())),
        (
            "keep".to_string(),
            JsVal::array(keep.iter().map(|s| JsVal::str(s.clone())).collect()),
        ),
        ("total".to_string(), JsVal::Number(rows.len() as f64)),
        ("candidates".to_string(), JsVal::array(cand.clone())),
        (
            "keptButMatched".to_string(),
            JsVal::array(kept_but_matched.clone()),
        ),
        ("tickRows".to_string(), JsVal::Number(tick_rows as f64)),
        (
            "notBacktest".to_string(),
            JsVal::Number(not_backtest.len() as f64),
        ),
        ("running".to_string(), JsVal::Number(running.len() as f64)),
    ]);
    let out_path = arg_val(argv, "--out").unwrap_or_else(|| "/tmp/exp-cleanup-list.json".to_string());
    file_write(Path::new(&out_path), &pretty_stringify_indent(&out, 1))?;
    print_out(
        env,
        format!(
            "实验行共 {}｜名字匹配 {} 行｜候选（去掉保留行）{} 行｜命中但保留 {} 行",
            rows.len(),
            matched.len(),
            cand.len(),
            kept_but_matched.len()
        ),
    );
    for x in &cand {
        let cr_v = prop(x, "created_at");
        let cr = if cr_v.js_truthy() { cr_v.js_to_string() } else { String::new() };
        print_out(
            env,
            format!(
                "  {}｜{}｜{}｜{}｜成交 {} 信号 {}｜≈{} B｜{}",
                id_str(x),
                js_pad_end(&prop(x, "trading_mode").js_to_string(), 8),
                js_pad_end(&prop(x, "status").js_to_string(), 9),
                utf16_slice(&cr, 0, 16),
                js_pad_start(&prop(x, "trades").js_to_string(), 3),
                js_pad_start(&prop(x, "signals").js_to_string(), 5),
                prop(x, "pnlApprox").js_to_string(),
                prop(x, "experiment_name").js_to_string()
            ),
        );
    }
    for x in &kept_but_matched {
        print_out(
            env,
            format!(
                "  [保留] {}｜{}｜{}｜{}",
                id_str(x),
                prop(x, "trading_mode").js_to_string(),
                prop(x, "status").js_to_string(),
                prop(x, "experiment_name").js_to_string()
            ),
        );
    }
    print_out(
        env,
        format!(
            "安全核对：非回测模式 {} 行｜在运行 {} 行｜wss_price_ticks 归属这些实验的行数 {}",
            not_backtest.len(),
            running.len(),
            tick_rows
        ),
    );
    Ok(0)
}

// ───────────────────────────── legacy archive ─────────────────────────────

pub fn run_exp_cleanup_archive(argv: &[String], env: &mut ExpCleanupEnv) -> i32 {
    match archive_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn archive_inner(argv: &[String], env: &mut ExpCleanupEnv) -> Result<i32, String> {
    let list_file = argv.first().cloned().unwrap_or_default();
    let arch_dir = argv.get(1).cloned().unwrap_or_default();
    if list_file.is_empty() || arch_dir.is_empty() {
        env.stderr
            .push("用法：node scripts/exp-cleanup-archive.cjs <第一步清单 json> <归档目录>".to_string());
        return Ok(2);
    }
    let text = fs::read_to_string(&list_file).map_err(|e| e.to_string())?;
    let listed = parse_ordered(&text)?;
    let mut want_ids: Vec<String> = as_array(&prop(&listed, "candidates"))
        .iter()
        .map(id_str)
        .collect();
    want_ids.sort_by(|a, b| js_str_cmp(a, b));
    let rows = fetch_experiments_by_ids(env, "*", &want_ids)?;
    if rows.len() != want_ids.len() {
        return Err(format!(
            "归档行数 {} ≠ 清单 {}",
            rows.len(),
            want_ids.len()
        ));
    }
    let present: std::collections::HashSet<String> = rows.iter().map(id_str).collect();
    for id in &want_ids {
        if !present.contains(id) {
            return Err(format!("清单里的实验不在库：{}", id));
        }
    }
    fs::create_dir_all(&arch_dir).map_err(|e| e.to_string())?;
    let file = PathBuf::from(&arch_dir).join("experiments-archive.json");
    let body = JsVal::object_from(vec![
        ("at".to_string(), JsVal::str(now_iso(env)?)),
        ("match".to_string(), prop(&listed, "match")),
        ("count".to_string(), JsVal::Number(rows.len() as f64)),
        ("experiments".to_string(), JsVal::array(rows.clone())),
    ]);
    file_write(&file, &pretty_stringify_indent(&body, 1))?;
    let step1 = PathBuf::from(&arch_dir).join("cleanup-list-step1.json");
    fs::copy(&list_file, &step1).map_err(|e| e.to_string())?;
    let bytes = fs::read(&file).map_err(|e| e.to_string())?;
    let md5 = md5_hex(&bytes);
    print_out(
        env,
        format!(
            "ARCHIVE_OK {} 行 → {}｜md5 {}｜{} 字节",
            rows.len(),
            file.to_string_lossy(),
            md5,
            bytes.len()
        ),
    );
    Ok(0)
}

// ───────────────────────────── legacy delete ─────────────────────────────

fn die(env: &mut ExpCleanupEnv, msg: String) -> i32 {
    env.stderr.push(format!("ABORT {}", msg));
    9
}

pub fn run_exp_cleanup_delete(argv: &[String], env: &mut ExpCleanupEnv) -> i32 {
    match delete_pre(argv, env) {
        DeletePre::Die(code) => code,
        DeletePre::Proceed => match delete_inner(argv, env) {
            Ok(code) => code,
            Err(msg) => {
                env.stderr.push(format!("FATAL {}", msg));
                1
            }
        },
    }
}

enum DeletePre {
    Die(i32),
    Proceed,
}

fn delete_pre(argv: &[String], env: &mut ExpCleanupEnv) -> DeletePre {
    if argv.first().map(|s| s.is_empty()).unwrap_or(true)
        || argv.get(1).map(|s| s.is_empty()).unwrap_or(true)
    {
        return DeletePre::Die(die(
            env,
            "用法：node scripts/exp-cleanup-delete.cjs <第一步清单 json> <归档目录>".to_string(),
        ));
    }
    DeletePre::Proceed
}

fn delete_inner(argv: &[String], env: &mut ExpCleanupEnv) -> Result<i32, String> {
    let list_file = argv.first().cloned().unwrap_or_default();
    let arch_dir = argv.get(1).cloned().unwrap_or_default();
    let text = fs::read_to_string(&list_file).map_err(|e| e.to_string())?;
    let listed = parse_ordered(&text)?;
    let mut want_ids: Vec<String> = as_array(&prop(&listed, "candidates"))
        .iter()
        .map(id_str)
        .collect();
    want_ids.sort_by(|a, b| js_str_cmp(a, b));
    if want_ids.is_empty() {
        return Ok(die(env, "清单为空".to_string()));
    }
    let keep_arr = as_array(&prop(&listed, "keep"));
    for k in &keep_arr {
        let ks = k.js_to_string();
        if want_ids.iter().any(|w| w == &ks) {
            return Ok(die(env, format!("删除集里出现保留行 {}", ks)));
        }
    }
    let arch_file = PathBuf::from(&arch_dir).join("experiments-archive.json");
    if !arch_file.exists() {
        return Ok(die(
            env,
            format!("归档不在位：{}", arch_file.to_string_lossy()),
        ));
    }
    let arch_text = fs::read_to_string(&arch_file).map_err(|e| e.to_string())?;
    let arch = parse_ordered(&arch_text)?;
    let arch_exps = as_array(&prop(&arch, "experiments"));
    let mut arch_ids: Vec<String> = arch_exps.iter().map(id_str).collect();
    arch_ids.sort_by(|a, b| js_str_cmp(a, b));
    if arch_exps.len() != want_ids.len() || arch_ids != want_ids {
        return Ok(die(env, "归档行集 ≠ 清单".to_string()));
    }
    let arch_bytes = fs::read(&arch_file).map_err(|e| e.to_string())?;
    let md5 = md5_hex(&arch_bytes);
    let hits = proc_hits(env, &want_ids)?;
    if !hits.is_empty() {
        let joined = hits.join(" | ");
        return Ok(die(
            env,
            format!("有引擎进程在跑候选实验：{}", utf16_slice(&joined, 0, 300)),
        ));
    }
    let left = fetch_experiments_by_ids(env, "id,experiment_name,status,trading_mode", &want_ids)?;
    let bad: Vec<&JsVal> = left
        .iter()
        .filter(|x| !is_backtest(x) || is_running(x))
        .collect();
    if !bad.is_empty() {
        let list: Vec<String> = bad
            .iter()
            .map(|x| {
                format!(
                    "{} {}/{}",
                    id_str(x),
                    prop(x, "trading_mode").js_to_string(),
                    prop(x, "status").js_to_string()
                )
            })
            .collect();
        return Ok(die(env, format!("存在非回测 / 在运行的行：{}", list.join("；"))));
    }
    let tick_rows = count_ticks(env, &want_ids)?;
    if tick_rows != 0 {
        return Ok(die(
            env,
            format!("wss_price_ticks 有 {} 行归属这些实验——中止", tick_rows),
        ));
    }
    let total_before = env.gateway.experiments_count().map_err(raw_msg)?;
    print_out(
        env,
        format!(
            "ASSERT_OK 剩余候选 {} 行｜全部 backtest 且不在运行｜ticks 归属 0 行｜无候选实验的引擎进程｜归档在位（{}）｜实验表现存 {} 行",
            left.len(),
            md5,
            total_before
        ),
    );
    let mut sized: Vec<JsVal> = Vec::new();
    for x in &left {
        let eid = id_str(x);
        let a = env
            .gateway
            .count_eq_by_experiment("strategy_signals", &eid)
            .unwrap_or(0);
        let b = env
            .gateway
            .count_eq_by_experiment("experiment_tokens", &eid)
            .unwrap_or(0);
        let mut row = x.clone();
        obj_set(&mut row, "n", JsVal::Number((a + b) as f64));
        sized.push(row);
    }
    sized.sort_by(|p, q| {
        let pn = prop(p, "n").js_to_number();
        let qn = prop(q, "n").js_to_number();
        pn.partial_cmp(&qn).unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut done: Vec<String> = Vec::new();
    let mut failed: Vec<JsVal> = Vec::new();
    let t0 = env.clock.now_ms();
    let mut stop_after_fail = false;
    for x in &sized {
        if stop_after_fail {
            break;
        }
        let eid = id_str(x);
        let mut stats: Vec<(String, JsVal)> = Vec::new();
        for (table, n_limit) in LEGACY_CHILDREN {
            let mut stat_n: u64 = 0;
            let mut guard = 0usize;
            let mut outer_break = false;
            loop {
                guard += 1;
                if guard > 400 {
                    break;
                }
                let s = match env.gateway.child_select_ids(table, &eid, n_limit) {
                    Ok(v) => v,
                    Err(e) => {
                        failed.push(JsVal::object_from(vec![
                            ("id".to_string(), prop(x, "id")),
                            ("step".to_string(), JsVal::str(format!("{} select", table))),
                            ("error".to_string(), JsVal::str(raw_msg(e))),
                        ]));
                        outer_break = true;
                        break;
                    }
                };
                if s.is_empty() {
                    break;
                }
                let ids: Vec<String> = s.iter().map(id_str).collect();
                let d = match env.gateway.child_delete_ids(table, &eid, &ids) {
                    Ok(v) => v,
                    Err(e) => {
                        failed.push(JsVal::object_from(vec![
                            ("id".to_string(), prop(x, "id")),
                            ("step".to_string(), JsVal::str(format!("{} delete", table))),
                            ("error".to_string(), JsVal::str(raw_msg(e))),
                        ]));
                        outer_break = true;
                        break;
                    }
                };
                if d.len() != ids.len() {
                    failed.push(JsVal::object_from(vec![
                        ("id".to_string(), prop(x, "id")),
                        (
                            "step".to_string(),
                            JsVal::str(format!("{} delete count", table)),
                        ),
                        (
                            "error".to_string(),
                            JsVal::str(format!(
                                "选中 {} 行只删 {} 行",
                                ids.len(),
                                d.len()
                            )),
                        ),
                    ]));
                    outer_break = true;
                    break;
                }
                stat_n += d.len() as u64;
            }
            stats.push((table.to_string(), JsVal::Number(stat_n as f64)));
            if outer_break {
                stop_after_fail = true;
                break;
            }
        }
        if stop_after_fail {
            continue;
        }
        let s_ms = env.clock.now_ms();
        match env.gateway.experiment_delete(&eid) {
            Ok(d) if d.len() == 1 => {}
            Ok(_) => {
                failed.push(JsVal::object_from(vec![
                    ("id".to_string(), prop(x, "id")),
                    ("step".to_string(), JsVal::str("experiments delete")),
                    ("error".to_string(), JsVal::str("未返回已删行")),
                ]));
                break;
            }
            Err(e) => {
                failed.push(JsVal::object_from(vec![
                    ("id".to_string(), prop(x, "id")),
                    ("step".to_string(), JsVal::str("experiments delete")),
                    ("error".to_string(), JsVal::str(raw_msg(e))),
                ]));
                break;
            }
        }
        done.push(eid.clone());
        let now = env.clock.now_ms();
        let stat_get = |t: &str| -> String {
            stats
                .iter()
                .find(|(k, _)| k == t)
                .map(|(_, v)| v.js_to_string())
                .unwrap_or_else(|| "undefined".to_string())
        };
        print_out(
            env,
            format!(
                "  ✓ {}｜{}｜子表 信号 {} / 成交 {} / token {}｜实验行删除 {}ms｜累计 {}/{}（{}s）",
                eid,
                utf16_slice(&prop(x, "experiment_name").js_to_string(), 0, 44),
                stat_get("strategy_signals"),
                stat_get("trades"),
                stat_get("experiment_tokens"),
                js_num_str(now - s_ms),
                done.len(),
                sized.len(),
                to_fixed_str((now - t0) / 1000.0, 1)
            ),
        );
    }
    // readback counts
    let remain = count_by_ids_in_table(env, "experiments", &want_ids)?;
    let mut sig = 0u64;
    let mut trd = 0u64;
    let mut tok = 0u64;
    for ch in chunk_array(&want_ids, 50.0) {
        sig = sig.wrapping_add(
            env.gateway
                .count_in_by_experiment("strategy_signals", &ch)
                .map_err(raw_msg)?,
        );
        trd = trd.wrapping_add(
            env.gateway
                .count_in_by_experiment("trades", &ch)
                .map_err(raw_msg)?,
        );
        tok = tok.wrapping_add(
            env.gateway
                .count_in_by_experiment("experiment_tokens", &ch)
                .map_err(raw_msg)?,
        );
    }
    let total_after = env.gateway.experiments_count().unwrap_or(0);
    let fail_disp = if !failed.is_empty() {
        format!(
            "：{}",
            utf16_slice(&compact_stringify(&failed[0]), 0, 200)
        )
    } else {
        String::new()
    };
    print_out(
        env,
        format!(
            "READBACK 本次删除 {} 行｜失败 {}{}｜删除集（{}）剩余实验行 {}｜实验表 {} → {}｜删除集名下剩余 strategy_signals {} / trades {} / experiment_tokens {}",
            done.len(),
            failed.len(),
            fail_disp,
            want_ids.len(),
            remain,
            total_before,
            total_after,
            sig,
            trd,
            tok
        ),
    );
    let remaining_ids: Vec<String> = want_ids
        .iter()
        .filter(|i| !done.contains(*i))
        .cloned()
        .collect();
    if remain != 0 {
        print_out(
            env,
            format!("未删（可重跑本脚本）：{}", remaining_ids.join(" ")),
        );
    }
    let log_obj = JsVal::object_from(vec![
        ("at".to_string(), JsVal::str(now_iso(env)?)),
        (
            "done".to_string(),
            JsVal::array(done.iter().map(|s| JsVal::str(s.clone())).collect()),
        ),
        ("failed".to_string(), JsVal::array(failed.clone())),
        ("remain".to_string(), JsVal::Number(remain as f64)),
        ("totalBefore".to_string(), JsVal::Number(total_before as f64)),
        ("totalAfter".to_string(), JsVal::Number(total_after as f64)),
        ("sig".to_string(), JsVal::Number(sig as f64)),
        ("trd".to_string(), JsVal::Number(trd as f64)),
        ("tok".to_string(), JsVal::Number(tok as f64)),
    ]);
    let log_path = PathBuf::from(&arch_dir).join(format!(
        "delete-log-{}.json",
        js_num_str(env.clock.now_ms())
    ));
    file_write(&log_path, &pretty_stringify_indent(&log_obj, 1))?;
    let ok = remain == 0
        && total_after == total_before.saturating_sub(done.len() as u64)
        && failed.is_empty();
    Ok(if ok { 0 } else { 4 })
}

// ───────────────────────────── legacy readback ─────────────────────────────

pub fn run_exp_cleanup_readback(argv: &[String], env: &mut ExpCleanupEnv) -> i32 {
    match readback_inner(argv, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn readback_inner(argv: &[String], env: &mut ExpCleanupEnv) -> Result<i32, String> {
    let list_file = match argv.first() {
        Some(s) if !s.is_empty() => s.clone(),
        _ => {
            env.stderr.push("缺清单路径".to_string());
            return Ok(2);
        }
    };
    let text = fs::read_to_string(&list_file).map_err(|e| e.to_string())?;
    let listed = parse_ordered(&text)?;
    let mut want_ids: Vec<String> = as_array(&prop(&listed, "candidates"))
        .iter()
        .map(id_str)
        .collect();
    want_ids.sort_by(|a, b| js_str_cmp(a, b));
    let keep_arr = as_array(&prop(&listed, "keep"));
    let keep_strs: Vec<String> = keep_arr.iter().map(|v| v.js_to_string()).collect();
    for k in &keep_strs {
        if want_ids.iter().any(|w| w == k) {
            env.stderr.push(format!("删除集里出现保留行 {}", k));
            return Ok(2);
        }
    }
    let chunks = chunk_array(&want_ids, 10.0);
    let match_raw = prop(&listed, "match");
    let match_str = if match_raw.js_truthy() {
        match_raw.js_to_string()
    } else {
        String::new()
    };
    let re_pattern = if match_str.is_empty() {
        "$^".to_string()
    } else {
        match_str.clone()
    };
    let re = compile_regex(&re_pattern, true)
        .map_err(|e| format!("Invalid regular expression: /{}/i: {}", re_pattern, e))?;
    let (rows, total_count) = match env.gateway.readback_experiments_page(0, 1000) {
        Ok(v) => v,
        Err(e) => return Err(format!("experiments: {}", raw_msg(e))),
    };
    let deleted_set_remaining = rows
        .iter()
        .filter(|r| want_ids.iter().any(|w| w == &id_str(r)))
        .count();
    let named_remaining: Vec<JsVal> = rows
        .iter()
        .filter(|r| {
            let name_v = prop(r, "experiment_name");
            let s = if name_v.js_truthy() {
                name_v.js_to_string()
            } else {
                String::new()
            };
            re.test(&s)
        })
        .map(|r| {
            JsVal::str(format!(
                "{} {}",
                prop(r, "id").js_to_string(),
                prop(r, "experiment_name").js_to_string()
            ))
        })
        .collect();
    let keep_rows: Vec<JsVal> = keep_strs
        .iter()
        .map(
            |id| match rows.iter().find(|x| matches!(prop(x, "id"), JsVal::String(ref s) if s == id)) {
                Some(r) => JsVal::str(format!(
                    "{}｜{}｜{}｜{}",
                    id,
                    prop(r, "trading_mode").js_to_string(),
                    prop(r, "status").js_to_string(),
                    prop(r, "experiment_name").js_to_string()
                )),
                None => JsVal::str(format!("{}｜★不在库", id)),
            },
        )
        .collect();
    let exp_obj = JsVal::object_from(vec![
        (
            "total".to_string(),
            JsVal::Number(total_count.unwrap_or(0) as f64),
        ),
        ("returned".to_string(), JsVal::Number(rows.len() as f64)),
        (
            "deletedSetRemaining".to_string(),
            JsVal::Number(deleted_set_remaining as f64),
        ),
        ("namedRemaining".to_string(), JsVal::array(named_remaining)),
        ("keep".to_string(), JsVal::array(keep_rows)),
    ]);
    let mut child_entries: Vec<(String, JsVal)> = Vec::new();
    for table in LEGACY_READBACK_TABLES {
        let mut n: u64 = 0;
        let mut err_msg: Option<String> = None;
        for ch in &chunks {
            match env.gateway.count_in_by_experiment(table, ch) {
                Ok(v) => n = n.wrapping_add(v),
                Err(e) => {
                    err_msg = Some(raw_msg(e));
                    break;
                }
            }
        }
        let v = match err_msg {
            Some(e) => JsVal::object_from(vec![("error".to_string(), JsVal::str(e))]),
            None => JsVal::object_from(vec![("rows".to_string(), JsVal::Number(n as f64))]),
        };
        child_entries.push((table.to_string(), v));
    }
    let children_obj = JsVal::object_from(child_entries.clone());
    let mut by_mode_entries: Vec<(String, JsVal)> = Vec::new();
    for r in &rows {
        let k = format!(
            "{}/{}",
            prop(r, "trading_mode").js_to_string(),
            prop(r, "status").js_to_string()
        );
        let cur = by_mode_entries
            .iter()
            .find(|(key, _)| key == &k)
            .map(|(_, v)| v.js_to_number())
            .unwrap_or(0.0);
        let new_v = JsVal::Number(cur + 1.0);
        if let Some(pos) = by_mode_entries.iter().position(|(key, _)| key == &k) {
            by_mode_entries[pos].1 = new_v;
        } else {
            by_mode_entries.push((k, new_v));
        }
    }
    let by_mode_obj = JsVal::object_from(by_mode_entries);
    let mut dangling: Vec<JsVal> = Vec::new();
    for r in &rows {
        let cfg_v = prop(r, "config");
        let cfg_use = if cfg_v.js_truthy() { cfg_v } else { JsVal::object() };
        let s = compact_stringify(&cfg_use);
        let hits: Vec<String> = want_ids
            .iter()
            .filter(|i| s.contains(i.as_str()))
            .cloned()
            .collect();
        if !hits.is_empty() {
            dangling.push(JsVal::str(format!(
                "{} {} → {}",
                prop(r, "id").js_to_string(),
                prop(r, "experiment_name").js_to_string(),
                hits.join(",")
            )));
        }
    }
    let mut sorted_rows = rows.clone();
    sorted_rows.sort_by(|a, b| {
        js_str_cmp(
            &prop(a, "experiment_name").js_to_string(),
            &prop(b, "experiment_name").js_to_string(),
        )
    });
    let all_lines: Vec<JsVal> = sorted_rows
        .iter()
        .map(|r| {
            JsVal::str(format!(
                "{}｜{}｜{}｜{}",
                prop(r, "id").js_to_string(),
                prop(r, "trading_mode").js_to_string(),
                prop(r, "status").js_to_string(),
                prop(r, "experiment_name").js_to_string()
            ))
        })
        .collect();
    let out = JsVal::object_from(vec![
        ("at".to_string(), JsVal::str(now_iso(env)?)),
        ("match".to_string(), prop(&listed, "match")),
        ("experiments".to_string(), exp_obj),
        ("children".to_string(), children_obj),
        ("byMode".to_string(), by_mode_obj),
        ("danglingRefs".to_string(), JsVal::array(dangling.clone())),
        ("all".to_string(), JsVal::array(all_lines)),
    ]);
    if let Some(oi) = argv.iter().position(|a| a == "--out") {
        if oi > 0 {
            if let Some(out_path) = argv.get(oi + 1) {
                file_write(Path::new(out_path), &pretty_stringify_indent(&out, 1))?;
            }
        }
    }
    let log_obj = JsVal::object_from(vec![
        ("experiments".to_string(), prop(&out, "experiments")),
        ("children".to_string(), prop(&out, "children")),
        ("byMode".to_string(), prop(&out, "byMode")),
        ("danglingRefs".to_string(), prop(&out, "danglingRefs")),
    ]);
    print_out(env, pretty_stringify_indent(&log_obj, 1));
    let mut bad = deleted_set_remaining != 0 || !dangling.is_empty();
    for (_, v) in &child_entries {
        let err_v = prop(v, "error");
        let rows_v = prop(v, "rows");
        if err_v.js_truthy() || !matches!(rows_v, JsVal::Number(n) if n == 0.0) {
            bad = true;
        }
    }
    Ok(if bad { 3 } else { 0 })
}

// ───────────────────────────── CLI wrappers ─────────────────────────────

fn make_env() -> ExpCleanupEnv {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = ExpCleanupEnv::with_gateway(
        root,
        clock,
        Box::new(crate::prod_gateways::ProdExpCleanupGateway::new(store)),
    );
    env.proc_probe = Box::new(crate::exp_cleanup::RealProcProbe::new());
    env.derived = Box::new(crate::exp_cleanup::RealDerivedRunner::new());
    env.tar = Box::new(crate::exp_cleanup::RealTarRunner);
    env
}

fn emit(env: &ExpCleanupEnv, code: i32) -> i32 {
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

pub fn run_exp_cleanup_list_cli(args: &[String]) -> i32 {
    let mut env = make_env();
    let code = run_exp_cleanup_list(args, &mut env);
    emit(&env, code)
}

pub fn run_exp_cleanup_archive_cli(args: &[String]) -> i32 {
    let mut env = make_env();
    let code = run_exp_cleanup_archive(args, &mut env);
    emit(&env, code)
}

pub fn run_exp_cleanup_delete_cli(args: &[String]) -> i32 {
    let mut env = make_env();
    let code = run_exp_cleanup_delete(args, &mut env);
    emit(&env, code)
}

pub fn run_exp_cleanup_readback_cli(args: &[String]) -> i32 {
    let mut env = make_env();
    let code = run_exp_cleanup_readback(args, &mut env);
    emit(&env, code)
}
