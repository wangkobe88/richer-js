//! M3-T8 strategy-library CLI tools: `strategy migrate-debounce` (from
//! `migrate-sell-debounce-legs.cjs`) and `strategy derive-pack` (from
//! `deploy-factor-generation-pack.cjs`). DB access goes through the injected
//! `StrategyLibraryRepo`; pure transforms live in `richer-strategy`.

use std::fs;
use std::path::PathBuf;
use std::rc::Rc;

use richer_analysis::jsutil::prop;
use richer_analysis::strategy_library::{definitions_equal, StrategyLibraryRepo};
use richer_analysis::jstime::to_iso_string;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::strategy::constants::FactorKeySets;
use richer_strategy::strategy::pack_derive::{
    derive_factor_pack, target_default_name, DEFAULT_SRC,
};
use richer_strategy::strategy::sell_debounce_migration::{
    migrate_pack_sell_legs, DEFAULT_DEBOUNCE_MS, DEFAULT_MAX_WAIT_MS, DEFAULT_MIN_TICKS,
};
use richer_strategy::strategy::normalize::normalize_sell_leg_debounce;
use richer_strategy::strategy::validate::validate_pack;
use richer_strategy::JsVal;

use crate::tools_json::{parse_ordered, pretty_stringify_indent};

pub const ENTRY_NAME: &str = "trading-standard-v1";

pub struct StrategyToolEnv {
    pub root: PathBuf,
    pub clock: Rc<dyn Clock>,
    pub repo: Box<dyn StrategyLibraryRepo>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn is_uuid(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    for (i, c) in b.iter().enumerate() {
        let ok = match i {
            8 | 13 | 18 | 23 => *c == b'-',
            _ => c.is_ascii_hexdigit(),
        };
        if !ok {
            return false;
        }
    }
    true
}

fn arg_of(argv: &[String], flag: &str) -> Option<String> {
    let i = argv.iter().position(|a| a == flag)?;
    argv.get(i + 1).cloned()
}

fn arg_list(argv: &[String], flag: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut i = 0usize;
    while i < argv.len() {
        if argv[i] == flag && i + 1 < argv.len() {
            out.push(argv[i + 1].clone());
            i += 1;
        }
        i += 1;
    }
    out
}

fn num_arg(argv: &[String], flag: &str, default: f64) -> f64 {
    match arg_of(argv, flag) {
        Some(v) => jsnum::parse_float(&v),
        None => default,
    }
}

fn utf16_pad_end(s: &str, n: usize) -> String {
    let len = s.encode_utf16().count();
    if len >= n {
        s.to_string()
    } else {
        format!("{}{}", s, " ".repeat(n - len))
    }
}

fn val_eq_str(v: &JsVal, s: &str) -> bool {
    matches!(v, JsVal::String(x) if x == s)
}

fn err_t<T>(msg: impl Into<String>) -> Result<T, String> {
    Err(msg.into())
}

/// `strategy migrate-debounce [--name <名|uuid>]… [--exclude a,b] [--debounce-ms N] [--min-ticks N] [--max-wait-ms N] [--include-main] [--commit]`
pub fn migrate_debounce(args: &[String], env: &mut StrategyToolEnv) -> i32 {
    if args.iter().any(|a| a == "--help" || a == "-h") {
        env.logs.push("用法: node scripts/migrate-sell-debounce-legs.cjs [--name <包名|uuid>]… [--exclude <包名,包名>] [--debounce-ms 3500] [--min-ticks 5] [--max-wait-ms 120000] [--include-main] [--commit]".to_string());
        return 0;
    }
    match migrate_debounce_inner(args, env) {
        Ok(()) => 0,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn migrate_debounce_inner(args: &[String], env: &mut StrategyToolEnv) -> Result<(), String> {
    let fill = JsVal::object_pairs([
        (
            "debounceMs",
            JsVal::Number(num_arg(args, "--debounce-ms", DEFAULT_DEBOUNCE_MS)),
        ),
        (
            "minTicks",
            JsVal::Number(num_arg(args, "--min-ticks", DEFAULT_MIN_TICKS)),
        ),
        (
            "maxWaitMs",
            JsVal::Number(num_arg(args, "--max-wait-ms", DEFAULT_MAX_WAIT_MS)),
        ),
    ]);
    let d = fill.prop("debounceMs").js_to_number();
    let mt = fill.prop("minTicks").js_to_number();
    let mw = fill.prop("maxWaitMs").js_to_number();
    if !(d > 0.0) || !(mt >= 0.0) || !(mw >= 0.0) {
        return err_t(format!(
            "补齐值非法: {}（debounceMs 须 >0）",
            fill.js_json_stringify()
        ));
    }
    let items = env.repo.list().map_err(|e| e.to_string())?;
    let only = arg_list(args, "--name");
    let exclude: Vec<String> = arg_of(args, "--exclude")
        .unwrap_or_default()
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    let include_main = args.iter().any(|a| a == "--include-main");
    let commit = args.iter().any(|a| a == "--commit");
    let target_ok = |it: &JsVal| -> bool {
        let name = prop(it, "name");
        let id = prop(it, "id");
        if !only.is_empty()
            && !only.iter().any(|n| {
                val_eq_str(&name, n) || (is_uuid(n) && val_eq_str(&id, n))
            })
        {
            return false;
        }
        if exclude
            .iter()
            .any(|x| val_eq_str(&name, x) || val_eq_str(&id, x))
        {
            return false;
        }
        if !include_main && val_eq_str(&name, ENTRY_NAME) {
            return false;
        }
        true
    };
    let target_indices: Vec<usize> = items
        .iter()
        .enumerate()
        .filter(|(_, it)| target_ok(it))
        .map(|(i, _)| i)
        .collect();
    let skipped_main = items
        .iter()
        .enumerate()
        .filter(|(i, it)| val_eq_str(&prop(it, "name"), ENTRY_NAME) && !target_indices.contains(i))
        .count();
    env.logs.push(format!(
        "策略库 {} 个包 | 本次处理 {} 个{} | 补齐值 {}",
        items.len(),
        target_indices.len(),
        if skipped_main > 0 {
            format!(
                "（主包 {} 缺省跳过——走 deploy-trading-strategy.cjs）",
                ENTRY_NAME
            )
        } else {
            String::new()
        },
        fill.js_json_stringify()
    ));
    struct PlanItem {
        id: JsVal,
        name: JsVal,
        version: JsVal,
        description: JsVal,
        definition: JsVal,
        next_def: JsVal,
    }
    let mut plan: Vec<PlanItem> = Vec::new();
    for idx in &target_indices {
        let it = &items[*idx];
        let def_raw = prop(it, "definition");
        let def = if def_raw.js_truthy() {
            def_raw
        } else {
            JsVal::object()
        };
        let sell_legs = prop(&def, "sellLegs");
        let sell_len: usize = match &sell_legs {
            JsVal::Array(a) => a.len(),
            JsVal::Null | JsVal::Undefined => {
                return err_t(format!(
                    "TypeError: Cannot read properties of {} (reading 'length')",
                    if matches!(sell_legs, JsVal::Null) { "null" } else { "undefined" }
                ))
            }
            _ => prop(&sell_legs, "length").js_to_number().max(0.0) as usize,
        };
        let m = migrate_pack_sell_legs(&sell_legs, &fill);
        let tag = format!(
            "{} v{}（id={}，被 {} 个实验引用）",
            prop(it, "name").js_to_string(),
            prop(it, "version").js_to_string(),
            prop(it, "id").js_to_string(),
            prop(it, "usageCount").js_to_string()
        );
        if !prop(&m, "changed").js_truthy() {
            env.logs.push(format!(
                "\n✓ {} | 卖 {} 腿已全部合规，无需迁移",
                tag, sell_len
            ));
            continue;
        }
        let c = prop(&m, "counts");
        env.logs.push(format!(
            "\n▶ {} | 卖 {} 腿：已合规 {} · 补齐 {} · debounceMs:0→旁路 {} · 冲突 {} · 非法 {}",
            tag,
            sell_len,
            prop(&c, "ok").js_to_string(),
            prop(&c, "fill").js_to_string(),
            prop(&c, "bypass0").js_to_string(),
            prop(&c, "conflict").js_to_string(),
            prop(&c, "invalid").js_to_string()
        ));
        if let JsVal::Array(rows) = prop(&m, "rows") {
            for r in rows.iter() {
                let action = prop(r, "action").js_to_string();
                if action == "ok" {
                    continue;
                }
                let idv = prop(r, "id");
                let id_part = if idv.js_truthy() {
                    format!("({}) ", idv.js_to_string())
                } else {
                    String::new()
                };
                let prio = prop(r, "priority");
                let prio_disp = if prio.is_nullish() {
                    "-".to_string()
                } else {
                    prio.js_to_string()
                };
                env.logs.push(format!(
                    "    [{}] {}P{} {} {} → {}",
                    prop(r, "index").js_to_string(),
                    id_part,
                    prio_disp,
                    utf16_pad_end(&action, 8),
                    prop(r, "from").js_to_string(),
                    prop(r, "to").js_to_string()
                ));
            }
        }
        let remaining_bad = prop(&m, "remainingBad").js_to_number();
        if remaining_bad > 0.0 {
            env.logs.push(format!(
                "    ⚠ 迁移后仍有 {} 条卖腿不合规（冲突 / 非法不自动改）——本包不写库，请在策略库页逐腿处理后重跑",
                jsnum::number_to_string(remaining_bad)
            ));
            continue;
        }
        let mut next_def = def.clone();
        let new_legs = prop(&m, "sellLegs");
        if let JsVal::Object(arc) = &mut next_def {
            let entries = std::sync::Arc::make_mut(arc);
            if let Some(pos) = entries.iter().position(|(k, _)| k == "sellLegs") {
                entries[pos].1 = new_legs;
            } else {
                entries.push(("sellLegs".to_string(), new_legs));
            }
        }
        let check = validate_pack(&next_def, &FactorKeySets::baseline());
        if !check.valid {
            let shown: Vec<String> = check.errors.iter().take(5).cloned().collect();
            env.logs.push(format!(
                "    ⚠ 迁移后 validatePack 仍不过（与去抖无关的既有问题）——本包不写库:\n      - {}",
                shown.join("\n      - ")
            ));
            continue;
        }
        plan.push(PlanItem {
            id: prop(it, "id"),
            name: prop(it, "name"),
            version: prop(it, "version"),
            description: prop(it, "description"),
            definition: prop(it, "definition"),
            next_def,
        });
    }
    env.logs.push(String::new());
    if plan.is_empty() {
        env.logs
            .push("没有可写的迁移（全部合规，或剩余冲突/非法腿须人工处理）".to_string());
        return Ok(());
    }
    if !commit {
        env.logs.push(format!(
            "[dry] {} 个包待写（逐包 version+1）——加 --commit 在 182 执行写入：{}",
            plan.len(),
            plan.iter()
                .map(|p| p.name.js_to_string())
                .collect::<Vec<_>>()
                .join(" / ")
        ));
        return Ok(());
    }
    let iso = to_iso_string(env.clock.now_ms()).map_err(|e| e.to_string())?;
    let ts: String = iso
        .chars()
        .map(|c| if c == ':' || c == '.' { '-' } else { c })
        .collect();
    let backup_file = env
        .root
        .join("logs")
        .join(format!("sell-debounce-migration-{}.json", ts));
    if let Some(parent) = backup_file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let rows: Vec<JsVal> = plan
        .iter()
        .map(|p| {
            let desc = if p.description.js_truthy() {
                p.description.clone()
            } else {
                JsVal::str("")
            };
            JsVal::object_pairs([
                ("id", p.id.clone()),
                ("name", p.name.clone()),
                ("version", p.version.clone()),
                ("description", desc),
                ("definition", p.definition.clone()),
            ])
        })
        .collect();
    let backup = JsVal::object_pairs([
        ("createdAt", JsVal::String(iso)),
        ("fill", fill.clone()),
        ("rows", JsVal::array(rows)),
    ]);
    fs::write(&backup_file, pretty_stringify_indent(&backup, 1))
        .map_err(|e| e.to_string())?;
    env.logs.push(format!(
        "备份已写: {}（{} 行）",
        backup_file.display(),
        plan.len()
    ));
    for p in &plan {
        let payload = JsVal::object_pairs([
            ("name", p.name.clone()),
            (
                "description",
                if p.description.js_truthy() {
                    p.description.clone()
                } else {
                    JsVal::str("")
                },
            ),
            ("definition", p.next_def.clone()),
            ("expectedVersion", p.version.clone()),
        ]);
        let id_s = p.id.js_to_string();
        let row = env.repo.update(&id_s, &payload).map_err(|e| e.to_string())?;
        env.logs.push(format!(
            "✅ 已迁移: {} v{} → v{}（引用实验重启后生效；迁移前后各腿去抖生效值不变）",
            p.name.js_to_string(),
            p.version.js_to_string(),
            prop(&row, "version").js_to_string()
        ));
    }
    Ok(())
}

fn fmt_mods(m: &JsVal) -> String {
    if let JsVal::Object(arc) = m {
        arc.iter()
            .map(|(k, v)| format!("{}:{}", k, v.js_to_string()))
            .collect::<Vec<_>>()
            .join(" ")
    } else {
        String::new()
    }
}

fn len_of_truthy_array(v: &JsVal) -> usize {
    match v {
        JsVal::Array(a) => a.len(),
        _ => 0,
    }
}

/// `strategy derive-pack [--src <name|uuid>] [--name <name>] [--only a,b,c] [--to v1|v2] [--commit]`
pub fn derive_pack(args: &[String], env: &mut StrategyToolEnv) -> i32 {
    match derive_pack_inner(args, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn derive_pack_inner(args: &[String], env: &mut StrategyToolEnv) -> Result<i32, String> {
    let src_arg = arg_of(args, "--src")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_SRC.to_string());
    let to_arg = arg_of(args, "--to")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "v2".to_string());
    if target_default_name(&to_arg).is_none() {
        return err_t(format!(
            "--to 仅支持 v1（Jev 代）/ v2（因子代），实际 {}",
            JsVal::String(to_arg.clone()).js_json_stringify()
        ));
    }
    let name = arg_of(args, "--name")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| target_default_name(&to_arg).unwrap_or_default().to_string());
    let only_arg = arg_of(args, "--only");
    let only_keys: Option<Vec<String>> = only_arg.filter(|s| !s.is_empty()).map(|s| {
        s.split(',')
            .map(|x| x.trim().to_string())
            .filter(|x| !x.is_empty())
            .collect()
    });
    if args.iter().any(|a| a == "--help" || a == "-h") {
        env.logs.push("用法: node scripts/deploy-factor-generation-pack.cjs [--src <源包名|uuid>] [--name <产物包名>] [--only cheatCheck,actFrontGate,buyPointCheck] [--to v1|v2] [--commit]".to_string());
        return Ok(0);
    }
    let src_row = env
        .repo
        .get_by_key(&src_arg)
        .map_err(|e| format!("策略包读取失败: {}", e))?;
    let src = match src_row {
        Some(r) if r.js_truthy() => r,
        _ => return err_t(format!("源策略包不存在: {}", src_arg)),
    };
    let src_name = prop(&src, "name");
    if matches!(&src_name, JsVal::String(s) if s == &name) {
        return err_t(format!(
            "产物包名不得与源包同名（\"{}\"）——同名=原位覆盖源包，对拍退化成 A=B；换 --name",
            name
        ));
    }
    let src_def = prop(&src, "definition");
    let derived = derive_factor_pack(&src_def, only_keys.as_deref(), &to_arg)?;
    let definition = prop(&derived, "definition");
    let check = validate_pack(&definition, &FactorKeySets::baseline());
    if !check.valid {
        env.stderr.push(format!(
            "FATAL 派生包校验失败（不入库）:\n  - {}",
            check.errors.join("\n  - ")
        ));
        return Ok(1);
    }
    let src_def_v = prop(&src, "definition");
    let src_mods = if src_def_v.js_truthy() {
        prop(&src_def_v, "modules")
    } else {
        JsVal::Null
    };
    let src_mods_disp = fmt_mods(&src_mods);
    env.logs.push(format!(
        "源包: {} v{}（id={}）",
        prop(&src, "name").js_to_string(),
        prop(&src, "version").js_to_string(),
        prop(&src, "id").js_to_string()
    ));
    env.logs.push(format!(
        "  modules: {}",
        if src_mods_disp.is_empty() { "无" } else { &src_mods_disp }
    ));
    env.logs.push(format!("产物: {}", name));
    let def_mods_disp = fmt_mods(&prop(&definition, "modules"));
    env.logs.push(format!(
        "  modules: {}",
        if def_mods_disp.is_empty() { "无" } else { &def_mods_disp }
    ));
    let swapped = prop(&derived, "swapped");
    let kept = prop(&derived, "kept");
    let already = prop(&derived, "already");
    let arr_join = |v: &JsVal, sep: &str| -> String {
        match v {
            JsVal::Array(a) => a.iter().map(|x| x.js_to_string()).collect::<Vec<_>>().join(sep),
            _ => String::new(),
        }
    };
    let swapped_s = arr_join(&swapped, " ");
    let kept_s = arr_join(&kept, " ");
    let already_s = arr_join(&already, " ");
    let swapped_len = len_of_truthy_array(&swapped);
    env.logs.push(format!(
        "  换{}: {}{}{}",
        if to_arg == "v1" { "Jev 代" } else { "因子代" },
        if swapped_s.is_empty() { "（无）".to_string() } else { swapped_s.clone() },
        if !kept_s.is_empty() {
            format!(" | 保留源键: {}", kept_s)
        } else {
            String::new()
        },
        if !already_s.is_empty() {
            format!(" | 源已是目标代次: {}", already_s)
        } else {
            String::new()
        }
    ));
    let buy_len = len_of_truthy_array(&prop(&definition, "buyLegs"));
    let sell_len = len_of_truthy_array(&prop(&definition, "sellLegs"));
    env.logs.push(format!(
        "  腿: 买 {} / 卖 {}（与源包逐字一致）",
        buy_len, sell_len
    ));
    if swapped_len == 0 {
        env.logs.push(format!(
            "\n⚠ 选中门在源包里无一需要换（未开 / 已是目标代次 {}）——产物与源包等价，对拍退化成 A=B；不入库。",
            to_arg
        ));
        return Ok(0);
    }
    if !args.iter().any(|a| a == "--commit") {
        env.logs
            .push("\n[dry] 校验通过，未写库（--commit 在 182 执行写入）".to_string());
        return Ok(0);
    }
    let description = format!(
        "{}：由 {} v{} 派生，仅 {} 换版本键 {}{}。⚠源包演进后须重跑 deploy-factor-generation-pack.cjs 重派生。",
        if to_arg == "v1" {
            "Jev 代对拍包（因子代主包的 Jev 基线臂）"
        } else {
            "因子代对拍包（Jev 退役）"
        },
        src_name.js_to_string(),
        prop(&src, "version").js_to_string(),
        arr_join(&swapped, "/"),
        to_arg,
        if !kept_s.is_empty() {
            format!("（{} 保留源键）", arr_join(&kept, "/"))
        } else {
            String::new()
        }
    );
    let list = env.repo.list()?;
    let cur = list
        .iter()
        .find(|x| matches!(prop(x, "name"), JsVal::String(s) if s.as_str() == name.as_str()))
        .cloned();
    let cur = match cur {
        None => {
            let payload = JsVal::object_pairs([
                ("name", JsVal::String(name.clone())),
                ("description", JsVal::String(description)),
                ("definition", definition),
            ]);
            let row = env.repo.create(&payload)?;
            env.logs.push(format!(
                "\n✅ 已创建: {} v{}（id={}）",
                name,
                prop(&row, "version").js_to_string(),
                prop(&row, "id").js_to_string()
            ));
            return Ok(0);
        }
        Some(c) => c,
    };
    let cur_id = prop(&cur, "id").js_to_string();
    let full = env
        .repo
        .get_by_id(&cur_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("策略包不存在: {}", cur_id))?;
    let full_def = prop(&full, "definition");
    if definitions_equal(&full_def, &definition) {
        env.logs.push(format!(
            "\nSKIP: {} v{} definition 无变化",
            name,
            prop(&full, "version").js_to_string()
        ));
        return Ok(0);
    }
    let payload = JsVal::object_pairs([
        ("name", JsVal::String(name.clone())),
        ("description", JsVal::String(description)),
        ("definition", definition),
        ("expectedVersion", prop(&full, "version")),
    ]);
    let row = env.repo.update(&cur_id, &payload)?;
    env.logs.push(format!(
        "\n✅ 已更新: {} v{} → v{}（引用实验重启生效）",
        name,
        prop(&full, "version").js_to_string(),
        prop(&row, "version").js_to_string()
    ));
    env.logs.push(format!(
        "克隆对拍实验：node scripts/clone-experiment.cjs --src <基底> --name <新名> --pack {}",
        name
    ));
    Ok(0)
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

fn or_dash(v: &JsVal) -> String {
    if v.is_nullish() {
        "-".to_string()
    } else {
        v.js_to_string()
    }
}

fn nstr(x: f64) -> String {
    jsnum::number_to_string(x)
}

fn sd_text(leg: &JsVal) -> String {
    let n = normalize_sell_leg_debounce(leg);
    if n.error.is_some() {
        return "⚠去抖未合规".to_string();
    }
    if n.bypass {
        return "去抖=立即卖".to_string();
    }
    match n.params {
        Some(p) => {
            let mut s = format!(
                "去抖=冻结{}ms/证据{}tick/上限{}s",
                nstr(p.debounce_ms),
                nstr(p.min_ticks),
                nstr(jsnum::round(p.max_wait_ms / 1000.0))
            );
            if let Some(bt) = n.by_type {
                let parts: Vec<String> = bt
                    .entries
                    .iter()
                    .map(|(k, v)| {
                        format!(
                            "{}:{}ms·{}tick·{}s",
                            k,
                            nstr(v.debounce_ms),
                            nstr(v.min_ticks),
                            nstr(jsnum::round(v.max_wait_ms / 1000.0))
                        )
                    })
                    .collect();
                s.push_str(&format!(" 按类型覆盖[{}]", parts.join(" / ")));
            }
            s
        }
        None => "⚠去抖未合规".to_string(),
    }
}

/// `strategy deploy [--pack-file <path>] [--commit]` (OQ-4 external pack
/// snapshot; validates via `validate_pack`, canonical SKIP/version+1).
pub fn deploy_pack(args: &[String], env: &mut StrategyToolEnv) -> i32 {
    match deploy_pack_inner(args, env) {
        Ok(code) => code,
        Err(msg) => {
            env.stderr.push(format!("FATAL {}", msg));
            1
        }
    }
}

fn deploy_pack_inner(args: &[String], env: &mut StrategyToolEnv) -> Result<i32, String> {
    let pack_file = match arg_of(args, "--pack-file") {
        Some(p) if !p.is_empty() => {
            let pb = PathBuf::from(&p);
            if pb.is_absolute() {
                pb
            } else {
                env.root.join(pb)
            }
        }
        _ => env
            .root
            .join("config")
            .join("strategy-packs")
            .join(format!("{}.json", ENTRY_NAME)),
    };
    let text = fs::read_to_string(&pack_file)
        .map_err(|e| format!("策略包快照读取失败: {} ({})", pack_file.display(), e))?;
    let doc = parse_ordered(&text).map_err(|e| format!("策略包快照解析失败: {}", e))?;
    let name_v = prop(&doc, "name");
    let desc_v = prop(&doc, "description");
    let definition = prop(&doc, "definition");
    if !matches!(name_v, JsVal::String(_)) || !matches!(desc_v, JsVal::String(_)) {
        return err_t("策略包快照形状非法（须含 name/description/definition）");
    }
    if !matches!(definition, JsVal::Object(_)) {
        return err_t("策略包快照 definition 须为对象");
    }
    let name = name_v.js_to_string();
    let desc = desc_v.js_to_string();
    let check = validate_pack(&definition, &FactorKeySets::baseline());
    if !check.valid {
        env.stderr.push(format!(
            "FATAL 包校验失败（不入库）:\n  - {}",
            check.errors.join("\n  - ")
        ));
        return Ok(1);
    }
    let buy_legs = prop(&definition, "buyLegs");
    let sell_legs = prop(&definition, "sellLegs");
    let buy_n = len_of_truthy_array(&buy_legs);
    let sell_n = len_of_truthy_array(&sell_legs);
    let stall_present = match &sell_legs {
        JsVal::Array(a) => a.iter().any(|l| {
            let c = prop(l, "condition");
            c.js_truthy() && c.js_to_string().contains("idleSecSinceLastSubstantialTick")
        }),
        _ => false,
    };
    let burst = prop(&definition, "burstCooldown");
    let burst_disp = if burst.js_truthy() {
        burst.js_json_stringify()
    } else {
        "(关——2026-11-22 金狗伤害临时关闭)".to_string()
    };
    let mods = fmt_mods(&prop(&definition, "modules"));
    env.logs.push(format!("条目: {}", name));
    env.logs.push(format!(
        "内容: 买 {} 腿 / 卖 {} 腿 | 断流卖出=stall 卖腿（{}） | burstCooldown={} | modules={}",
        buy_n,
        sell_n,
        if stall_present { "在包" } else { "不在包" },
        burst_disp,
        mods
    ));
    if let JsVal::Array(arr) = &buy_legs {
        for l in arr.iter() {
            let pt = prop(l, "pointType");
            let sg = prop(l, "signalGate");
            let mt = if sg.js_truthy() {
                prop(&sg, "maxTriggers")
            } else {
                sg
            };
            let cond = prop(l, "condition");
            let cond_s = if cond.js_truthy() { cond.js_to_string() } else { String::new() };
            env.logs.push(format!(
                "  📈 P{}{} cards={} mt={}: {}",
                or_dash(&prop(l, "priority")),
                if pt.js_truthy() { format!("→{}", pt.js_to_string()) } else { String::new() },
                or_dash(&prop(l, "cards")),
                or_dash(&mt),
                utf16_slice(&cond_s, 0, 72)
            ));
        }
    }
    if let JsVal::Array(arr) = &sell_legs {
        for (i, l) in arr.iter().enumerate() {
            let id = prop(l, "id");
            let cond = prop(l, "condition");
            let cond_s = if cond.js_truthy() { cond.js_to_string() } else { String::new() };
            env.logs.push(format!(
                "  📉 [{}] P{}{} cards={} {}: {}",
                i,
                or_dash(&prop(l, "priority")),
                if id.js_truthy() { format!("({})", id.js_to_string()) } else { String::new() },
                or_dash(&prop(l, "cards")),
                sd_text(l),
                utf16_slice(&cond_s, 0, 56)
            ));
        }
    }
    if !args.iter().any(|a| a == "--commit") {
        env.logs
            .push("\n[dry] 校验通过，未写库（--commit 在 182 执行写入）".to_string());
        return Ok(0);
    }
    let list = env.repo.list()?;
    let cur = list
        .iter()
        .find(|x| matches!(prop(x, "name"), JsVal::String(s) if s.as_str() == name.as_str()))
        .cloned();
    let cur = match cur {
        None => {
            let payload = JsVal::object_pairs([
                ("name", JsVal::String(name.clone())),
                ("description", JsVal::String(desc)),
                ("definition", definition),
            ]);
            let row = env.repo.create(&payload)?;
            env.logs.push(format!(
                "\n✅ 已创建: {} v{}（id={}）",
                name,
                prop(&row, "version").js_to_string(),
                prop(&row, "id").js_to_string()
            ));
            return Ok(0);
        }
        Some(c) => c,
    };
    let cur_id = prop(&cur, "id").js_to_string();
    let full = env
        .repo
        .get_by_id(&cur_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("策略包不存在: {}", cur_id))?;
    if definitions_equal(&prop(&full, "definition"), &definition) {
        env.logs.push(format!(
            "\nSKIP: {} v{} definition 无变化",
            name,
            prop(&full, "version").js_to_string()
        ));
        return Ok(0);
    }
    let payload = JsVal::object_pairs([
        ("name", JsVal::String(name.clone())),
        ("description", JsVal::String(desc)),
        ("definition", definition),
        ("expectedVersion", prop(&full, "version")),
    ]);
    let row = env.repo.update(&cur_id, &payload)?;
    env.logs.push(format!(
        "\n✅ 已更新: {} v{} → v{}（引用实验重启生效）",
        name,
        prop(&full, "version").js_to_string(),
        prop(&row, "version").js_to_string()
    ));
    Ok(0)
}

fn print_env(env: &StrategyToolEnv) {
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
}

/// Dispatch `richer strategy <deploy|derive-pack|migrate-debounce> ...`.
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let clock: Rc<dyn Clock> = Rc::new(richer_core::SystemClock);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = StrategyToolEnv {
        root,
        clock: clock.clone(),
        repo: Box::new(crate::prod_gateways::ProdStrategyLibraryRepo::with_clock(
            store, clock,
        )),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = match args.first().map(String::as_str) {
        Some("migrate-debounce") => migrate_debounce(&args[1..], &mut env),
        Some("derive-pack") => derive_pack(&args[1..], &mut env),
        Some("deploy") => deploy_pack(&args[1..], &mut env),
        other => {
            env.stderr.push(format!(
                "strategy: 未知或未接线子命令 {:?}（支持 deploy / derive-pack / migrate-debounce）",
                other
            ));
            2
        }
    };
    print_env(&env);
    code
}
