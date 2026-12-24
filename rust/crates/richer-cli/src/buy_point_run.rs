//! `scripts/buy-point/run.mjs` (BP1 buy-point runner) — deterministic `--dry`
//! path only (live Jev entry stays `UNSUPPORTED_LIVE_LLM` exit 3 per OQ-1).
//!
//! Reads `sets/<set>.json` + `sets/<set>-ticks/<token>.json` (zero DB/network),
//! builds snapshot → state → FP47 code factors, writes `data/bp-run-<ts>.json`
//! (`dry:true`), prints the JS runner's protocol lines.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::buy_point::snapshot::build_buy_point_snapshot_checked;
use richer_analysis::buy_point::state_builder::build_buy_point_state;
use richer_analysis::buy_point_lib::slice_as_of;
use richer_analysis::factor_checks::retained_judges::{
    judge_crash_numeric, judge_malicious_dump,
};
use richer_analysis::jsutil::{prop, to_num};
use richer_analysis::jstime::to_iso_string;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::JsVal;

use crate::tools_json::{parse_ordered, pretty_stringify};

pub struct BuyPointRunEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn set_prop(entries: &mut Vec<(String, JsVal)>, key: &str, val: JsVal) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

pub struct RunArgs {
    pub set: String,
    pub only: Vec<String>,
    pub limit: Option<f64>,
    pub dry: bool,
}

pub fn parse_run_args(argv: &[String]) -> Result<RunArgs, (i32, String)> {
    let mut set = String::new();
    let mut only: Vec<String> = Vec::new();
    let mut limit: Option<f64> = None;
    let mut dry = false;
    let mut i = 0usize;
    while i < argv.len() {
        let a = &argv[i];
        if a == "--set" {
            i += 1;
            let val = argv.get(i).cloned().unwrap_or_default();
            set = if val.is_empty() {
                String::new()
            } else {
                val
            };
        } else if a == "--only" {
            i += 1;
            let val = argv.get(i).cloned().unwrap_or_default();
            only = val
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        } else if a == "--limit" {
            i += 1;
            let val = argv.get(i).cloned();
            limit = Some(match val {
                Some(s) => jsnum::parse_float(&s),
                None => f64::NAN,
            });
        } else if a == "--dry" {
            dry = true;
        } else {
            return Err((2, format!("未知参数: {}", a)));
        }
        i += 1;
    }
    if set.is_empty() {
        return Err((
            2,
            "用法: run.mjs --set <name> [--only BP-S001,…] [--limit N] [--dry]".to_string(),
        ));
    }
    Ok(RunArgs {
        set,
        only,
        limit,
        dry,
    })
}

fn fmt_num_dash(v: &JsVal, d: u32) -> String {
    if is_nullish(v) {
        "-".to_string()
    } else {
        let n = to_num(v);
        match jsnum::to_fixed(n, Some(&jsnum::JsValue::Number(d as f64))) {
            Ok(s) => s,
            Err(_) => "-".to_string(),
        }
    }
}

fn pct_dash(v: &JsVal) -> String {
    if is_nullish(v) {
        "-".to_string()
    } else {
        format!("{}%", fmt_num_dash(v, 1))
    }
}

fn code_factors(b: &JsVal) -> JsVal {
    let md = judge_malicious_dump(b);
    let crash = judge_crash_numeric(b);
    let md_val = if prop(&md, "hit").js_truthy() {
        let trace = prop(&md, "trace");
        let mut entries: Vec<(String, JsVal)> =
            vec![("branch".to_string(), prop(&md, "branch"))];
        if let JsVal::Object(t) = &trace {
            entries.extend(t.iter().cloned());
        }
        JsVal::object_from(entries)
    } else {
        let ex = prop(&md, "exempt");
        if ex.js_truthy() {
            JsVal::object_pairs([("exempt", ex)])
        } else {
            JsVal::Null
        }
    };
    let cr_val = if prop(&crash, "hit").js_truthy() {
        let trace = prop(&crash, "trace");
        let mut entries: Vec<(String, JsVal)> =
            vec![("branch".to_string(), prop(&crash, "branch"))];
        if let JsVal::Object(t) = &trace {
            entries.extend(t.iter().cloned());
        }
        JsVal::object_from(entries)
    } else {
        JsVal::Null
    };
    JsVal::object_pairs([
        ("maliciousDump", md_val),
        ("crashNumeric", cr_val),
    ])
}

fn md_label(md: &JsVal) -> String {
    if md.js_truthy() {
        let ex = prop(md, "exempt");
        if ex.js_truthy() {
            format!("豁免({})", ex.js_to_string())
        } else {
            prop(md, "branch").js_to_string()
        }
    } else {
        "-".to_string()
    }
}

fn crash_label(cr: &JsVal) -> String {
    if cr.js_truthy() {
        prop(cr, "branch").js_to_string()
    } else {
        "-".to_string()
    }
}

/// `buy-point run ...` (`--dry` deterministic path; non-dry → exit 3).
pub fn run_buy_point(args: &[String], env: &mut BuyPointRunEnv) -> i32 {
    if !args.iter().any(|a| a == "--dry") {
        env.stderr.push("UNSUPPORTED_LIVE_LLM: buy-point run 需要实时 Jev/LLM；Rust CLI 仅支持 v2 确定性路径 + --dry + answersRaw 重放（Gate 0 不迁 Jev）".to_string());
        return 3;
    }
    match run_dry(args, env) {
        Ok(code) => code,
        Err((code, msg)) => {
            if code == 2 {
                env.stderr.push(msg);
            } else {
                env.stderr.push(format!("❌ {}", msg));
            }
            code
        }
    }
}

fn node_fs_error(e: &std::io::Error, path: &std::path::Path) -> String {
    match e.kind() {
        std::io::ErrorKind::NotFound => {
            format!("ENOENT: no such file or directory, open '{}'", path.display())
        }
        std::io::ErrorKind::PermissionDenied => {
            format!("EACCES: permission denied, open '{}'", path.display())
        }
        _ => e.to_string(),
    }
}

fn run_dry(args: &[String], env: &mut BuyPointRunEnv) -> Result<i32, (i32, String)> {
    let parsed = parse_run_args(args)?;
    let sets_dir = env.root.join("scripts").join("buy-point").join("sets");
    let set_path = sets_dir.join(format!("{}.json", parsed.set));
    if !set_path.exists() {
        return Err((
            2,
            format!(
                "set 不存在: {}（先跑 build-set.mjs）",
                set_path.display()
            ),
        ));
    }
    let set_text = fs::read_to_string(&set_path).map_err(|e| (1, e.to_string()))?;
    let doc = parse_ordered(&set_text).map_err(|e| (1, e))?;
    let tokens_meta = prop(&doc, "tokens");
    let points_all = match prop(&doc, "points") {
        JsVal::Array(a) => (*a).clone(),
        _ => Vec::new(),
    };
    let mut points: Vec<JsVal> = points_all.clone();
    if !parsed.only.is_empty() {
        let missing: Vec<String> = parsed
            .only
            .iter()
            .filter(|id| {
                !points_all
                    .iter()
                    .any(|p| prop(p, "pointId").js_to_string() == **id)
            })
            .cloned()
            .collect();
        if !missing.is_empty() {
            return Err((2, format!("pointId 不存在: {}", missing.join(","))));
        }
        points.retain(|p| parsed.only.contains(&prop(p, "pointId").js_to_string()));
    }
    if let Some(lim) = parsed.limit {
        if lim.is_finite() && lim.fract() == 0.0 && lim > 0.0 {
            points.truncate(lim as usize);
        }
    }
    let version = "(dry)";
    env.logs.push(format!(
        "买入点位 runner：set={} {} 点位 | 题集 {} | --dry 只组装不烧 Jev\n",
        parsed.set,
        points.len(),
        version
    ));

    let data_dir = env.root.join("scripts").join("buy-point").join("data");
    if let Err(e) = fs::create_dir_all(&data_dir) {
        return Err((1, e.to_string()));
    }
    let ticks_dir = sets_dir.join(format!("{}-ticks", parsed.set));
    let mut ticks_cache: HashMap<String, Vec<JsVal>> = HashMap::new();
    let mut results: Vec<JsVal> = Vec::new();
    let mut failed = 0usize;

    for p in &points {
        let point_id = prop(p, "pointId");
        let sym = prop(p, "tokenSymbol");
        let sig_info = prop(p, "signalInfo");
        let strat_disp = if sig_info.js_truthy() {
            prop(&sig_info, "strategyName").js_to_string()
        } else {
            sig_info.js_to_string()
        };
        env.logs.push(format!(
            "▶ {} {} {}@{} 信号={} 策略={}",
            point_id.js_to_string(),
            if sym.js_truthy() { sym.js_to_string() } else { "?".to_string() },
            prop(p, "tokenAddress").js_to_string(),
            prop(p, "experimentId").js_to_string(),
            prop(p, "signalCreatedAt").js_to_string(),
            strat_disp
        ));
        let point_res = (|| -> Result<JsVal, String> {
            if prop(p, "anchorZero").js_truthy() {
                // callers handle skip via sentinel
                return Err("__ANCHOR_ZERO__".to_string());
            }
            let key = format!(
                "{}/{}",
                parsed.set,
                prop(p, "ticksFile").js_to_string()
            );
            if !ticks_cache.contains_key(&key) {
                let ticks_file = ticks_dir.join(prop(p, "ticksFile").js_to_string());
                let txt = fs::read_to_string(&ticks_file).map_err(|e| node_fs_error(&e, &ticks_file))?;
                let tdoc = parse_ordered(&txt).map_err(|e| e)?;
                let rows = match prop(&tdoc, "rows") {
                    JsVal::Array(a) => (*a).clone(),
                    _ => Vec::new(),
                };
                ticks_cache.insert(key.clone(), rows);
            }
            let rows_all = ticks_cache.get(&key).cloned().unwrap_or_default();
            let rows_val = JsVal::array(rows_all.clone());
            let anchor_count = prop(p, "anchorTickCount");
            let rows = slice_as_of(&rows_val, &anchor_count)
                .map_err(|e| e.message)?;

            let token = prop(p, "tokenAddress").js_to_string();
            let meta_entry = prop(&tokens_meta, &token);
            let mut meta_entries: Vec<(String, JsVal)> = if meta_entry.js_truthy() {
                match &meta_entry {
                    JsVal::Object(es) => (**es).clone(),
                    _ => Vec::new(),
                }
            } else {
                vec![("address".to_string(), JsVal::String(token.clone()))]
            };
            let qt = prop(p, "quoteToken");
            set_prop(
                &mut meta_entries,
                "quoteToken",
                if qt.js_truthy() { qt } else { JsVal::Null },
            );
            let meta = JsVal::object_from(meta_entries);

            let sig_obj = if sig_info.js_truthy() {
                JsVal::object_pairs([
                    ("signalId", prop(p, "signalId")),
                    ("createdAt", prop(p, "signalCreatedAt")),
                    (
                        "firePriceBnb",
                        prop(&sig_info, "price"),
                    ),
                    (
                        "strategyName",
                        prop(&sig_info, "strategyName"),
                    ),
                ])
            } else {
                let null = JsVal::Null;
                JsVal::object_pairs([
                    ("signalId", prop(p, "signalId")),
                    ("createdAt", prop(p, "signalCreatedAt")),
                    ("firePriceBnb", null.clone()),
                    ("strategyName", null),
                ])
            };
            let capped = matches!(prop(p, "capped"), JsVal::Bool(true));
            let opts = JsVal::object_pairs([
                ("capped", JsVal::Bool(capped)),
                ("anchorTickCount", prop(p, "anchorTickCount")),
                ("signalInfo", sig_obj),
            ]);
            let snapshot = build_buy_point_snapshot_checked(&rows, &meta, &opts)
                .map_err(|e| e.message)?;
            let st = build_buy_point_state(&snapshot);
            let prompt_chars = prop(&st, "promptChars");
            let b = prop(&snapshot, "buyDerived");
            let cf = code_factors(&b);

            let win = prop(&b, "win");
            let w60 = prop(&win, "60");
            let w60_or_null = |k: &str| -> JsVal {
                if w60.js_truthy() {
                    prop(&w60, k)
                } else {
                    JsVal::Undefined
                }
            };
            let thin = prop(p, "thin").js_truthy();
            let age = prop(&b, "tokenAgeSec");
            let cvath = prop(&b, "currentVsAthPct");
            let sec_ath = prop(&b, "secSinceAth");
            let anchor_n = prop(p, "anchorTickCount");
            env.logs.push(format!(
                "  锚={}{} | age={}s | 近60s 买{} 卖{} 净{} | 现/ATH={}%（{}s 前）| state {} chars{} | 代码臂 md={} crash={}",
                anchor_n.js_to_string(),
                if capped { "(capped)" } else { "" },
                age.js_to_string(),
                fmt_num_dash(&w60_or_null("buyBnb"), 3),
                fmt_num_dash(&w60_or_null("sellBnb"), 3),
                fmt_num_dash(&w60_or_null("netBnb"), 3),
                fmt_num_dash(&cvath, 1),
                sec_ath.js_to_string(),
                prompt_chars.js_to_string(),
                if thin { " | thin(<8)" } else { "" },
                md_label(&prop(&cf, "maliciousDump")),
                crash_label(&prop(&cf, "crashNumeric")),
            ));
            Ok(JsVal::object_pairs([
                ("pointId", prop(p, "pointId")),
                ("dry", JsVal::Bool(true)),
                ("promptChars", prompt_chars),
                ("codeFactors", cf),
            ]))
        })();

        match point_res {
            Ok(row) => results.push(row),
            Err(msg) if msg == "__ANCHOR_ZERO__" => {
                env.logs
                    .push("  ⏭ anchorZero（信号时刻前零 tick=数据洞），跳过".to_string());
                results.push(JsVal::object_pairs([
                    ("pointId", prop(p, "pointId")),
                    ("skipped", JsVal::str("anchor_zero")),
                ]));
            }
            Err(msg) => {
                failed += 1;
                env.stderr.push(format!("  ❌ 异常: {}", msg));
                results.push(JsVal::object_pairs([
                    ("pointId", prop(p, "pointId")),
                    ("tokenAddress", prop(p, "tokenAddress")),
                    ("error", JsVal::String(msg)),
                ]));
            }
        }
    }

    // 存档
    if !results.is_empty() {
        let now = env.clock.now_ms();
        let iso = to_iso_string(now).map_err(|e| (1, e))?;
        let ts: String = iso
            .chars()
            .map(|c| if c == ':' || c == '.' { '-' } else { c })
            .collect();
        let archive = JsVal::object_pairs([
            ("ranAt", JsVal::String(iso.clone())),
            ("setName", JsVal::String(parsed.set.clone())),
            ("questionVersion", JsVal::String(version.to_string())),
            ("dry", JsVal::Bool(true)),
            ("results", JsVal::array(results.clone())),
        ]);
        let out_file = data_dir.join(format!("bp-run-{}.json", ts));
        if let Err(e) = fs::write(&out_file, pretty_stringify(&archive)) {
            return Err((1, e.to_string()));
        }
    }

    // FP47 交叉表
    let with_code: Vec<&JsVal> = results
        .iter()
        .filter(|r| {
            let cf = prop(r, "codeFactors");
            cf.js_truthy()
                && (prop(&cf, "maliciousDump").js_truthy()
                    || prop(&cf, "crashNumeric").js_truthy())
        })
        .collect();
    if !with_code.is_empty() {
        env.logs.push(
            "\nFP47 代码臂命中明细（误伤面=Jev entry_shape 非拒桶但代码 hit）：".to_string(),
        );
        for r in &with_code {
            let cf = prop(r, "codeFactors");
            let md = prop(&cf, "maliciousDump");
            let cr = prop(&cf, "crashNumeric");
            let dims = prop(r, "dimensions");
            let es = if dims.js_truthy() && prop(&dims, "entry_shape").js_truthy() {
                prop(&prop(&dims, "entry_shape"), "bucket").js_to_string()
            } else if prop(r, "dry").js_truthy() {
                "(dry)".to_string()
            } else {
                "null".to_string()
            };
            let sym = prop(r, "tokenSymbol");
            let fr = prop(r, "forwardReturns");
            let f300 = if fr.js_truthy() {
                let bh = prop(&fr, "byHorizon");
                if bh.js_truthy() {
                    let h = prop(&bh, "300");
                    if h.js_truthy() { prop(&h, "maxRisePct") } else { JsVal::Undefined }
                } else {
                    JsVal::Undefined
                }
            } else {
                JsVal::Undefined
            };
            env.logs.push(format!(
                "  {} {} {} | Jev entry={} | md={} crash={}",
                prop(r, "pointId").js_to_string(),
                if sym.js_truthy() { sym.js_to_string() } else { "?".to_string() },
                pct_dash(&f300),
                es,
                md_label(&md),
                crash_label(&cr)
            ));
        }
        let md_hits: Vec<&&JsVal> = with_code
            .iter()
            .filter(|r| {
                let md = prop(&prop(r, "codeFactors"), "maliciousDump");
                md.js_truthy() && !prop(&md, "exempt").js_truthy()
            })
            .collect();
        let cr_hits: Vec<&&JsVal> = with_code
            .iter()
            .filter(|r| prop(&prop(r, "codeFactors"), "crashNumeric").js_truthy())
            .collect();
        let jev_bucket = |r: &JsVal| -> Option<String> {
            let dims = prop(r, "dimensions");
            if dims.js_truthy() && prop(&dims, "entry_shape").js_truthy() {
                Some(prop(&prop(&dims, "entry_shape"), "bucket").js_to_string())
            } else {
                None
            }
        };
        let mis_md = md_hits
            .iter()
            .filter(|r| {
                prop(r, "dry").js_truthy()
                    || !matches!(jev_bucket(r).as_deref(), Some("crash") | Some("malicious_dump"))
            })
            .count();
        let mis_cr = cr_hits
            .iter()
            .filter(|r| prop(r, "dry").js_truthy() || jev_bucket(r).as_deref() != Some("crash"))
            .count();
        env.logs.push(format!(
            "  代码臂命中：md={}（Jev 非拒桶/dry {} 票=误伤面候选） crash={}（Jev 非 crash 桶/dry {} 票）",
            md_hits.len(),
            mis_md,
            cr_hits.len(),
            mis_cr
        ));
    }

    env.logs.push(format!(
        "\n综合判定分布（0 判/{} 行）：good=0 neutral=0 poor=0 insufficient=0",
        results.len()
    ));
    let skipped = results.iter().filter(|r| prop(r, "skipped").js_truthy()).count();
    env.logs.push(format!(
        "\ndry 组装完成：{} 行存档{}{}",
        results.len(),
        if skipped > 0 {
            format!("（跳过 {}）", skipped)
        } else {
            String::new()
        },
        if failed > 0 {
            format!("，异常 {}", failed)
        } else {
            String::new()
        }
    ));
    Ok(0)
}
