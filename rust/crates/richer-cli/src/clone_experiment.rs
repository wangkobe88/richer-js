//! `scripts/clone-experiment.cjs` CLI shell (`clone-experiment`). Pure config
//! transforms live in `richer-strategy::strategy::clone_config`; DB/files go
//! through the injected [`CloneGateway`] (binary: `ProdCloneGateway`, real
//! PostgREST service-key; `--dry` performs zero writes) + `config/default.json`.
//! The commit path only inserts a new `stopped` experiment row (never starts
//! an engine).

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use richer_analysis::jsutil::prop;
use richer_core::jsnum;
use richer_strategy::strategy::clone_config as cc;
use richer_strategy::strategy::point_type::resolve_point_type_override;
use richer_strategy::strategy::sell_point_type::{
    resolve_sell_point_type_override, resolve_sell_point_type_policy_override,
};
use richer_strategy::JsVal;

use crate::tools_json::{parse_ordered, pretty_stringify};

pub trait CloneGateway {
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    fn strategy_library_by_key(&mut self, key: &str) -> Result<Option<JsVal>, String>;
    fn strategy_library_by_id(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    fn executor_row(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    /// `experiments` select config where id limit1 → `Some(config)` when row exists.
    fn reuse_wallet_exp_config(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    fn case_collection_name(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    fn insert_experiment(&mut self, row: &JsVal) -> Result<(), String>;
}

pub struct UnavailableCloneGateway;
impl CloneGateway for UnavailableCloneGateway {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("clone-experiment: 真实 DB 网关未接线（需宿主注入 CloneGateway）".into())
    }
    fn strategy_library_by_key(&mut self, _k: &str) -> Result<Option<JsVal>, String> {
        Err("clone-experiment: 真实 DB 网关未接线".into())
    }
    fn strategy_library_by_id(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("clone-experiment: 真实 DB 网关未接线".into())
    }
    fn executor_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("clone-experiment: 真实 DB 网关未接线".into())
    }
    fn reuse_wallet_exp_config(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("clone-experiment: 真实 DB 网关未接线".into())
    }
    fn case_collection_name(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("clone-experiment: 真实 DB 网关未接线".into())
    }
    fn insert_experiment(&mut self, _row: &JsVal) -> Result<(), String> {
        Err("clone-experiment: 真实 DB 网关未接线".into())
    }
}

pub struct CloneEnv {
    pub root: PathBuf,
    pub gateway: Box<dyn CloneGateway>,
    pub new_id: Option<String>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn random_uuid_v4() -> String {
    let mut bytes = [0u8; 16];
    if let Ok(mut f) = fs::File::open("/dev/urandom") {
        use std::io::Read;
        let _ = f.read_exact(&mut bytes);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6], bytes[7],
        bytes[8], bytes[9], bytes[10], bytes[11], bytes[12], bytes[13], bytes[14], bytes[15]
    )
}

fn arg_of(argv: &[String], flag: &str) -> Option<String> {
    let i = argv.iter().position(|a| a == flag)?;
    argv.get(i + 1).cloned()
}

fn is_nullish(v: &JsVal) -> bool {
    matches!(v, JsVal::Null | JsVal::Undefined)
}

fn json_clone(v: &JsVal) -> JsVal {
    match v {
        JsVal::Undefined => JsVal::Null,
        JsVal::Null => JsVal::Null,
        JsVal::Bool(b) => JsVal::Bool(*b),
        JsVal::Number(n) => {
            if n.is_finite() {
                JsVal::Number(*n)
            } else {
                JsVal::Null
            }
        }
        JsVal::String(s) => JsVal::String(s.clone()),
        JsVal::Array(items) => JsVal::array(items.iter().map(json_clone).collect()),
        JsVal::Object(entries) => JsVal::object_from(
            entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .map(|(k, val)| (k.clone(), json_clone(val)))
                .collect(),
        ),
    }
}

fn set_ordered(v: &mut JsVal, k: &str, val: JsVal) {
    if let JsVal::Object(arc) = v {
        let entries = Arc::make_mut(arc);
        if let Some(pos) = entries.iter().position(|(key, _)| key == k) {
            entries[pos].1 = val;
        } else {
            entries.push((k.to_string(), val));
        }
    }
}

fn is_plain_obj(v: &JsVal) -> bool {
    matches!(v, JsVal::Object(_))
}

fn arr_len_falsy(v: &JsVal) -> usize {
    match v {
        JsVal::Array(a) => a.len(),
        _ => 0,
    }
}

fn fmt_mods(m: &JsVal) -> String {
    match m {
        JsVal::Object(arc) => arc
            .iter()
            .map(|(k, v)| format!("{}:{}", k, v.js_to_string()))
            .collect::<Vec<_>>()
            .join(" "),
        _ => String::new(),
    }
}

fn pack_line(prefix: &str, row: &JsVal) -> String {
    let def_raw = prop(row, "definition");
    let def = if def_raw.js_truthy() {
        def_raw
    } else {
        JsVal::object()
    };
    let mods = fmt_mods(&prop(&def, "modules"));
    let mods_disp = if mods.is_empty() { "无（四门全关）".to_string() } else { mods };
    let stall = if prop(&def, "stallClose").js_truthy() { "on" } else { "off" };
    let burst = if !is_nullish(&prop(&def, "burstCooldown")) { "on" } else { "off" };
    format!(
        "{}: {} v{} | 买{}/卖{} 腿 | stallClose={} burstCooldown={} | modules={}",
        prefix,
        prop(row, "name").js_to_string(),
        prop(row, "version").js_to_string(),
        arr_len_falsy(&prop(&def, "buyLegs")),
        arr_len_falsy(&prop(&def, "sellLegs")),
        stall,
        burst,
        mods_disp
    )
}

fn keys_where(active: &JsVal, want: bool) -> Vec<String> {
    match active {
        JsVal::Object(arc) => arc
            .iter()
            .filter(|(_, v)| matches!(v, JsVal::Bool(b) if *b == want))
            .map(|(k, _)| k.clone())
            .collect(),
        _ => Vec::new(),
    }
}

fn err_t<T>(msg: impl Into<String>) -> Result<T, String> {
    Err(msg.into())
}

const USAGE: &str = "用法: --src <expId> --name <名> [--desc ..] [--dry] [--pack <策略包名|uuid>]
                       [--mode live|virtual] [--executor <executorId> | --reuse-wallet <expId>]
                       [--point-types <default|类型id,…>]（T242 点位类型激活：只激活列出的类型，须含 normal）
                       [--point-type-quota <default|'{\"类型id\":比例}'>]（2026-12-20 卡牌额度覆盖：比例(0,1]，1=全额/0.5=半额；不激活用 --point-types）
                       [--sell-point-types <default|类型id,…>]（SPT1 卖出点位类型激活：只激活列出的卖出类型，须含 normal）
                       [--sell-policy '<json>']（T265 续二 卖出点位类型 policy 实验级覆盖：{类型id或*: {维度: 值}}——断流过滤门/活跃度门/各门启停；SPT7 起无强下跌线维度）
                       [--reserve-native N] [--slippage N] [--max-gas N] [--max-position-tokens N]
                       [--per-card-bnb N] [--gmgn-prebuy on|off]";

pub fn run_clone_experiment(args: &[String], env: &mut CloneEnv) -> i32 {
    if args.iter().any(|a| a == "--no-gates") {
        env.stderr.push("FATAL --no-gates 已随 T202 策略库二期废弃（门链启停归策略包 modules，克隆不再注入）".to_string());
        return 1;
    }
    match clone_inner(args, env) {
        Ok(()) => 0,
        Err(msg) => {
            if msg != "__EXIT1__" {
                env.stderr.push(format!("FATAL {}", msg));
            }
            1
        }
    }
}

fn clone_inner(args: &[String], env: &mut CloneEnv) -> Result<(), String> {
    let src = arg_of(args, "--src");
    let name = arg_of(args, "--name");
    let src = match src {
        Some(s) if !s.is_empty() => s,
        _ => {
            env.stderr.push(USAGE.to_string());
            return Err("__EXIT1__".to_string());
        }
    };
    let name = match name {
        Some(n) if !n.is_empty() => n,
        _ => {
            env.stderr.push(USAGE.to_string());
            return Err("__EXIT1__".to_string());
        }
    };
    let desc = arg_of(args, "--desc");
    let dry = args.iter().any(|a| a == "--dry");
    let pack_arg = arg_of(args, "--pack").filter(|s| !s.is_empty());
    let mode_arg = arg_of(args, "--mode").filter(|s| !s.is_empty());
    let point_types_arg = arg_of(args, "--point-types");
    let quota_arg = arg_of(args, "--point-type-quota");
    let sell_pt_arg = arg_of(args, "--sell-point-types");
    let sell_policy_arg = arg_of(args, "--sell-policy");
    let executor_id = arg_of(args, "--executor").filter(|s| !s.is_empty());
    let reuse_wallet = arg_of(args, "--reuse-wallet").filter(|s| !s.is_empty());
    let per_card_arg = arg_of(args, "--per-card-bnb");
    let gmgn_arg = arg_of(args, "--gmgn-prebuy");
    if let Some(m) = &mode_arg {
        if m != "live" && m != "virtual" {
            env.stderr.push("FATAL --mode 仅支持 live|virtual（缺省=继承基底模式）".to_string());
            return Err("__EXIT1__".to_string());
        }
    }
    let e = match env.gateway.experiment_row(&src) {
        Ok(Some(r)) => r,
        Ok(None) => return err_t(format!("基底实验不存在: {}", src)),
        Err(m) => return err_t(m),
    };
    let mut cfg = json_clone(&prop(&e, "config"));
    if !is_plain_obj(&cfg) {
        return err_t("基底实验 config 非对象");
    }
    let base_mode = prop(&e, "trading_mode").js_to_string();
    let target_mode = match &mode_arg {
        Some(m) if !m.is_empty() => m.clone(),
        _ => base_mode.clone(),
    };
    if target_mode == "live"
        && target_mode != base_mode
        && executor_id.is_none()
        && reuse_wallet.is_none()
    {
        env.stderr.push(format!(
            "FATAL --mode live（从 {} 转换）必须指定钱包源：--executor <executorId> 或 --reuse-wallet <expId>（不接受明文私钥参数）",
            base_mode
        ));
        return Err("__EXIT1__".to_string());
    }
    if target_mode == base_mode && mode_arg.is_none() && base_mode == "backtest" {
        env.logs
            .push("⚠ 未指定 --mode：产物=回测克隆（trading_mode 原样继承基底）".to_string());
    }
    // pack resolution
    let mut pack_id: Option<JsVal> = None;
    if let Some(pa) = &pack_arg {
        let row = env.gateway.strategy_library_by_key(pa).ok().flatten();
        let row = match row {
            Some(r) if r.js_truthy() => r,
            _ => return err_t(format!("策略包不存在: {}（--pack 须为库内 name 或 uuid）", pa)),
        };
        pack_id = Some(prop(&row, "id"));
        env.logs.push(pack_line("策略包", &row));
    }
    let mut changes: Vec<String> = Vec::new();
    cc::strip_pack_owned_keys(&mut cfg, &mut changes);
    let (_, is_legacy) = cc::apply_pack_reference(&mut cfg, pack_id.as_ref(), &mut changes)?;
    let pt_active = match &point_types_arg {
        Some(spec) => cc::apply_point_types(&mut cfg, spec, &mut changes)?,
        None => None,
    };
    let quota_val = match &quota_arg {
        Some(spec) => cc::apply_point_type_quota(&mut cfg, spec, &mut changes)?,
        None => None,
    };
    let spt_active = match &sell_pt_arg {
        Some(spec) => cc::apply_sell_point_types(&mut cfg, spec, &mut changes)?,
        None => None,
    };
    let sell_policy = match &sell_policy_arg {
        Some(spec) => Some(cc::apply_sell_point_type_policy(&mut cfg, spec, &mut changes)?),
        None => None,
    };
    let spt = prop(&cfg, "sellPointTypes");
    if !is_nullish(&spt) {
        resolve_sell_point_type_override(&spt)?;
        let pol = prop(&spt, "policy");
        if !is_nullish(&pol) {
            resolve_sell_point_type_policy_override(&pol)?;
        }
    }
    // wallet
    let mut wallet: Option<JsVal> = None;
    if target_mode == "live" && target_mode != base_mode {
        if let Some(exec) = &executor_id {
            let row = match env.gateway.executor_row(exec) {
                Ok(Some(r)) => r,
                _ => return err_t(format!("执行器不存在: {}", exec)),
            };
            let bc = prop(&row, "blockchain");
            if !matches!(&bc, JsVal::String(s) if s == "bsc") {
                return err_t(format!(
                    "执行器区块链不符: {}（BSC-only）",
                    bc.js_to_string()
                ));
            }
            wallet = Some(JsVal::object_pairs([
                ("executorId", JsVal::String(exec.clone())),
                ("address", prop(&row, "address")),
            ]));
        } else {
            let rw = reuse_wallet.clone().unwrap_or_default();
            let config = match env.gateway.reuse_wallet_exp_config(&rw) {
                Ok(Some(c)) => c,
                _ => return err_t(format!("复用钱包源实验不存在: {}", rw)),
            };
            let sw = if config.js_truthy() {
                prop(&config, "wallet")
            } else {
                JsVal::Null
            };
            if !sw.js_truthy() || !prop(&sw, "address").js_truthy() {
                return err_t(format!("源实验 {} 无钱包配置，无法复用", rw));
            }
            let exec_id = prop(&sw, "executorId");
            let w = if exec_id.js_truthy() {
                JsVal::object_pairs([
                    ("executorId", exec_id),
                    ("address", prop(&sw, "address")),
                ])
            } else {
                let pk = prop(&sw, "privateKey");
                if pk.js_truthy() {
                    JsVal::object_pairs([
                        ("address", prop(&sw, "address")),
                        ("privateKey", pk),
                    ])
                } else {
                    JsVal::object_pairs([("address", prop(&sw, "address"))])
                }
            };
            if !prop(&w, "executorId").js_truthy() && !prop(&w, "privateKey").js_truthy() {
                return err_t(format!(
                    "源实验 {} 钱包无私钥亦无 executorId，无法复用",
                    rw
                ));
            }
            wallet = Some(w);
        }
    }
    let mut live_params: Option<JsVal> = None;
    if target_mode == "live" && target_mode != base_mode {
        let plat = prop(&cfg, "platform");
        let sec = match &plat {
            JsVal::String(s) if s == "flap" => "flapWs",
            JsVal::String(s) if s == "gang" => "gangWs",
            _ => "fourmemeWs",
        };
        let def_path = env.root.join("config").join("default.json");
        let def_text = fs::read_to_string(&def_path)
            .map_err(|e| format!("无法读取 config/default.json: {}", e))?;
        let def_doc = parse_ordered(&def_text)?;
        let sec_obj = prop(&def_doc, sec);
        let live_def = if sec_obj.js_truthy() {
            let lv = prop(&sec_obj, "live");
            if lv.js_truthy() { lv } else { JsVal::object() }
        } else {
            JsVal::object()
        };
        let rn = arg_of(args, "--reserve-native");
        let sl = arg_of(args, "--slippage");
        let mg = arg_of(args, "--max-gas");
        let mp = arg_of(args, "--max-position-tokens");
        let pick = |raw: &Option<String>, key: &str, fallback: f64| -> f64 {
            match raw {
                Some(v) => jsnum::parse_float(v),
                None => {
                    let dv = prop(&live_def, key);
                    if dv.is_nullish() {
                        fallback
                    } else {
                        dv.js_to_number()
                    }
                }
            }
        };
        let reserve_native = pick(&rn, "reserveNative", 0.01);
        let slippage = pick(&sl, "slippageTolerance", 20.0);
        let max_gas = pick(&mg, "maxGasPrice", 10.0);
        let max_pos = match &mp {
            Some(v) => {
                let n = jsnum::parse_int(v, Some(10.0));
                if n.is_nan() || n == 0.0 { 0.0 } else { n }
            }
            None => 0.0,
        };
        live_params = Some(JsVal::object_pairs([
            ("reserveNative", JsVal::Number(reserve_native)),
            ("slippageTolerance", JsVal::Number(slippage)),
            ("maxGasPrice", JsVal::Number(max_gas)),
            ("maxPositionTokens", JsVal::Number(max_pos)),
        ]));
    }
    let opts = JsVal::object_pairs([
        (
            "wallet",
            match &wallet {
                Some(w) => w.clone(),
                None => JsVal::Null,
            },
        ),
        (
            "liveParams",
            match &live_params {
                Some(p) => p.clone(),
                None => JsVal::Null,
            },
        ),
    ]);
    let (cfg_conv, mode, conv_changes) = cc::convert_mode(
        cfg.clone(),
        &base_mode,
        mode_arg.as_deref().unwrap_or(""),
        &opts,
    )?;
    cfg = cfg_conv;
    changes.extend(conv_changes);
    if let Some(raw) = &per_card_arg {
        cc::apply_per_card_bnb(&mut cfg, &JsVal::String(raw.clone()), &mut changes)?;
    }
    if let Some(spec) = &gmgn_arg {
        cc::apply_gmgn_prebuy(&mut cfg, &mode, spec, &mut changes)?;
    }
    if mode_arg.is_none() && mode == "backtest" {
        let bt = prop(&cfg, "backtest");
        if !bt.js_truthy() {
            return err_t("回测基底缺 backtest 段");
        }
        let has_source = prop(&bt, "sourceExperimentId").js_truthy();
        let has_case = prop(&bt, "caseCollectionId").js_truthy();
        let has_window = prop(&bt, "startTime").js_truthy() && prop(&bt, "endTime").js_truthy();
        if !has_source && !has_case && !has_window {
            return err_t("回测基底缺 token 集口径：sourceExperimentId / caseCollectionId / startTime+endTime 三通道均缺席（fail-fast 拒启）");
        }
        if has_case {
            let cid = prop(&bt, "caseCollectionId");
            match env.gateway.case_collection_name(&cid.js_to_string()) {
                Ok(Some(col)) => changes.push(format!(
                    "Case 集合来源: {}",
                    prop(&col, "name").js_to_string()
                )),
                _ => {
                    return err_t(format!(
                        "产物 backtest.caseCollectionId 在 case_collections 无对应集合（可能已删）: {}",
                        cid.js_to_string()
                    ))
                }
            }
        }
    }
    // referenced pack existence
    {
        let sid = prop(&cfg, "strategyId");
        let lib = env
            .gateway
            .strategy_library_by_id(&sid.js_to_string())
            .ok()
            .flatten();
        let lib = match lib {
            Some(l) if l.js_truthy() => l,
            _ => {
                return err_t(format!(
                    "产物 config.strategyId 在 strategy_library 无对应策略包（可能已删）: {}",
                    sid.js_to_string()
                ))
            }
        };
        env.logs.push(pack_line("引用策略包", &lib));
        let def_raw = prop(&lib, "definition");
        let def = if def_raw.js_truthy() { def_raw } else { JsVal::object() };
        let pt_cfg = prop(&cfg, "pointTypes");
        if !is_nullish(&pt_cfg) {
            let mods = prop(&def, "modules");
            let has_pt = mods.js_truthy() && !is_nullish(&prop(&mods, "pointType"));
            if !has_pt {
                return err_t(format!(
                    "产物 config.pointTypes 在场但引用策略包 {} v{} 未启用 modules.pointType——点位类型激活覆盖无消费点（换启用 pointType 的包，或 --point-types default 剥除）",
                    prop(&lib, "name").js_to_string(),
                    prop(&lib, "version").js_to_string()
                ));
            }
            resolve_point_type_override(&pt_cfg)?;
        }
        let pt_obj = prop(&cfg, "pointTypes");
        let active = prop(&pt_obj, "active");
        if active.js_truthy() && is_plain_obj(&active) {
            let off_ids: Vec<String> = match &active {
                JsVal::Object(arc) => arc
                    .iter()
                    .filter(|(k, v)| matches!(v, JsVal::Bool(false)) && k != "normal")
                    .map(|(k, _)| k.clone())
                    .collect(),
                _ => Vec::new(),
            };
            let buy_arr = prop(&def, "buyLegs");
            let mut bound: Vec<String> = Vec::new();
            let mut off_bound: Vec<String> = Vec::new();
            if let JsVal::Array(arr) = &buy_arr {
                for l in arr.iter() {
                    if l.js_truthy() && is_plain_obj(l) {
                        let pt = prop(l, "pointType");
                        if matches!(pt, JsVal::String(_)) {
                            bound.push(format!("P{}", prop(l, "priority").js_to_string()));
                        }
                        if off_ids
                            .iter()
                            .any(|x| matches!(pt, JsVal::String(ref s) if s == x))
                        {
                            off_bound.push(format!("P{}", prop(l, "priority").js_to_string()));
                        }
                    }
                }
            }
            env.logs.push(format!(
                "专属触发腿绑定: {}{}",
                if bound.is_empty() {
                    "（引用包买腿无 pointType 绑定）".to_string()
                } else {
                    bound.join("/")
                },
                if !off_ids.is_empty() {
                    format!(
                        " | 因未激活而不组装: {}",
                        if off_bound.is_empty() { "无".to_string() } else { off_bound.join("/") }
                    )
                } else {
                    String::new()
                }
            ));
        }
    }
    // summaries
    env.logs.push(format!(
        "基底: {} | mode: {}{} | platform: {}",
        prop(&e, "experiment_name").js_to_string(),
        base_mode,
        if mode_arg.is_some() { format!(" → {}", mode) } else { String::new() },
        prop(&cfg, "platform").js_to_string()
    ));
    let bt = prop(&cfg, "backtest");
    env.logs.push(format!(
        "窗口: {}",
        if bt.js_truthy() {
            format!(
                "{} ~ {}",
                prop(&bt, "startTime").js_to_string(),
                prop(&bt, "endTime").js_to_string()
            )
        } else {
            "(非回测)".to_string()
        }
    ));
    env.logs.push(format!(
        "策略: strategyId={}{}",
        prop(&cfg, "strategyId").js_to_string(),
        if is_legacy { "（旧形状转换）" } else { "" }
    ));
    let pt_obj = prop(&cfg, "pointTypes");
    let pt_active_obj = prop(&pt_obj, "active");
    if pt_active_obj.js_truthy() && is_plain_obj(&pt_active_obj) {
        let on = keys_where(&pt_active_obj, true);
        let off = keys_where(&pt_active_obj, false);
        env.logs.push(format!(
            "点位类型激活（实验级覆盖{}）: 激活 {} | 未激活 {}",
            if pt_active.is_some() { "" } else { "：继承基底" },
            on.join("/"),
            if off.is_empty() { "无".to_string() } else { off.join("/") }
        ));
    }
    let cq = prop(&pt_obj, "cardQuota");
    if cq.js_truthy() && is_plain_obj(&cq) {
        let entries: Vec<String> = match &cq {
            JsVal::Object(arc) => arc
                .iter()
                .map(|(k, v)| format!("{}×{}", k, v.js_to_string()))
                .collect(),
            _ => Vec::new(),
        };
        env.logs.push(format!(
            "点位类型卡牌额度（实验级{}）: {}（1=全额 0.5=半额；未列出的类型全额）",
            if quota_val.is_some() { "" } else { "：继承基底" },
            entries.join(" / ")
        ));
    }
    let spt_obj = prop(&cfg, "sellPointTypes");
    let spt_act = prop(&spt_obj, "active");
    if spt_act.js_truthy() && is_plain_obj(&spt_act) {
        let on = keys_where(&spt_act, true);
        let off = keys_where(&spt_act, false);
        env.logs.push(format!(
            "卖出点位类型激活（实验级覆盖{}）: 激活 {} | 未激活 {}{}",
            if spt_active.is_some() { "" } else { "：继承基底" },
            on.join("/"),
            if off.is_empty() { "无".to_string() } else { off.join("/") },
            if !off.is_empty() {
                "（未激活类型的卖出信号回落后续类型——门控随之改变）"
            } else {
                ""
            }
        ));
    }
    let pol = prop(&spt_obj, "policy");
    if pol.js_truthy() {
        env.logs.push(format!(
            "卖出点位类型 policy 覆盖（实验级{}）: {}（门层各判据读有效 policy：注册表 ← '*' ← 类型专属）",
            if sell_policy.is_some() { "" } else { "：继承基底" },
            pol.js_json_stringify()
        ));
    }
    env.logs.push(format!(
        "修正 {} 处{}",
        changes.len(),
        if !changes.is_empty() {
            format!("：\n  - {}", changes.join("\n  - "))
        } else {
            "（零改动）".to_string()
        }
    ));
    if mode == "live" {
        env.logs.push("\n━━ 启动前 checklist（docs/live-acceptance-runbook.md）━━".to_string());
        env.logs.push("  1. 查持仓：历史 live 钱包链上 balanceOf 终裁，残余先处置（live-restart-positions-check 纪律）".to_string());
        env.logs.push("  2. 0.001 BNB 验收闭环（新钱包/执行器时必做，runbook §2）".to_string());
        env.logs.push("  3. 启动（182 screen）: node main.js start-experiment -e <新id>（run-engine 拒 live）".to_string());
        env.logs.push("  4. 启动日志核对「📦 策略包解析」+「⛓ 门链配置」汇总行 + 名单装载行（cheat-crew/famous/smartmoney）".to_string());
    }
    if dry {
        if mode == "live" || mode == "virtual" {
            let plat = prop(&cfg, "platform");
            let sec = match &plat {
                JsVal::String(s) if s == "flap" => "flapWs",
                JsVal::String(s) if s == "gang" => "gangWs",
                _ => "fourmemeWs",
            };
            env.logs.push("\n===CONFIG_JSON===".to_string());
            let sid = prop(&cfg, "strategyId");
            let sid_val = if sid.js_truthy() { sid } else { JsVal::Null };
            let w_v = prop(&cfg, "wallet");
            let wallet_val = if w_v.js_truthy() {
                let ex = prop(&w_v, "executorId");
                JsVal::object_pairs([
                    ("address", prop(&w_v, "address")),
                    (
                        "executorId",
                        if ex.js_truthy() { ex } else { JsVal::Null },
                    ),
                ])
            } else {
                JsVal::Null
            };
            let pm = prop(&cfg, "positionManagement");
            let pm_val = if pm.js_truthy() { pm } else { JsVal::Null };
            let out = JsVal::object_pairs([
                ("trading_mode", JsVal::String(mode.clone())),
                ("strategyId", sid_val),
                ("wallet", wallet_val),
                (sec, prop(&cfg, sec)),
                ("positionManagement", pm_val),
            ]);
            env.logs.push(pretty_stringify(&out));
        }
        env.logs.push("[dry] 未写库".to_string());
        return Ok(());
    }
    let exp_name = prop(&e, "experiment_name").js_to_string();
    let default_desc = format!(
        "克隆自 {}（{}），策略包引用/归包键剥离经 clone-experiment.cjs{}",
        exp_name,
        src,
        if !changes.is_empty() {
            format!("：{}", changes.join("；"))
        } else {
            "（零改动）".to_string()
        }
    );
    let desc_v = match &desc {
        Some(d) if !d.is_empty() => d.clone(),
        _ => default_desc,
    };
    let new_id = env.new_id.clone().unwrap_or_else(random_uuid_v4);
    set_ordered(&mut cfg, "name", JsVal::String(name.clone()));
    let row = JsVal::object_pairs([
        ("id", JsVal::String(new_id.clone())),
        ("experiment_name", JsVal::String(name)),
        ("experiment_description", JsVal::String(desc_v)),
        ("trading_mode", JsVal::String(mode)),
        ("strategy_type", prop(&e, "strategy_type")),
        ("blockchain", prop(&e, "blockchain")),
        ("kline_type", prop(&e, "kline_type")),
        ("status", JsVal::str("stopped")),
        ("config", cfg),
    ]);
    env.gateway.insert_experiment(&row)?;
    env.logs.push(format!("NEW_ID={}", new_id));
    Ok(())
}

/// `richer clone-experiment <args>` (binary entry; real PostgREST gateway,
/// service-key only; `--dry` performs zero writes).
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let root = std::env::var("RJ_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = CloneEnv {
        root,
        gateway: Box::new(crate::prod_gateways::ProdCloneGateway::new(store)),
        new_id: None,
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_clone_experiment(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
