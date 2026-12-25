//! M3-T8 small experiment tools:
//! - `exp-types` (`scripts/tmp-noconv-exptypes.cjs`, read-only activation table check)
//! - `exp-window` (`scripts/tmp-mm-set-window.cjs`, write window on fresh cloned backtest row)

use std::collections::HashSet;
use std::rc::Rc;

use richer_analysis::jsutil::{obj_set, prop, to_num};
use richer_analysis::jstime::date_parse_value;
use richer_core::jsnum;
use richer_core::Clock;
use richer_strategy::strategy::constants::POINT_TYPE_VERSION;
use richer_strategy::strategy::point_type::{
    active_lookup, effective_point_type_active, resolve_point_type_override,
};
use richer_strategy::JsVal;

use crate::tools_json::compact_stringify;

// ───────────────────────── exp-types ─────────────────────────

pub trait ExpTypesGateway {
    /// `experiments` select id,experiment_name,config eq id limit 1.
    /// `Ok(None)` = no row; `Err(message)` = query error.
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String>;
}

pub struct UnavailableExpTypesGateway;
impl ExpTypesGateway for UnavailableExpTypesGateway {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("exp-types: 真实 DB 网关未接线（需宿主注入 ExpTypesGateway）".to_string())
    }
}

pub struct ExpTypesEnv {
    pub gateway: Box<dyn ExpTypesGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

/// Run exp-types; returns exit code (0 same / 8 mismatch / 2 usage / 4 missing / 1 exc).
pub fn run_exp_types(argv: &[String], env: &mut ExpTypesEnv) -> i32 {
    let exp = argv.first().cloned().unwrap_or_default();
    let csv = argv.get(1).cloned().unwrap_or_default();
    if exp.is_empty() || csv.is_empty() {
        env.stderr.push(
            "用法：tmp-noconv-exptypes.cjs <实验id> <期望激活的类型,逗号分隔>".to_string(),
        );
        return 2;
    }
    let mut want: Vec<String> = csv
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    want.sort();
    let uniq: HashSet<&String> = want.iter().collect();
    if uniq.len() != want.len() {
        env.stderr.push("期望清单有重复".to_string());
        return 2;
    }
    let row = match env.gateway.experiment_row(&exp) {
        Ok(Some(r)) => r,
        Ok(None) => {
            env.stderr.push("EXP_MISSING null".to_string());
            return 4;
        }
        Err(msg) => {
            env.stderr.push(format!("EXP_MISSING {}", msg));
            return 4;
        }
    };
    let cfg_v = prop(&row, "config");
    let cfg = if cfg_v.js_truthy() { cfg_v } else { JsVal::object() };
    let pt_v = prop(&cfg, "pointTypes");
    let override_map = match resolve_point_type_override(&pt_v) {
        Ok(m) => m,
        Err(e) => {
            env.stderr.push(format!("EXC {}", e));
            return 1;
        }
    };
    let eff = effective_point_type_active(override_map.as_ref());
    let mut got: Vec<String> = eff
        .entries()
        .iter()
        .filter(|(k, _)| active_lookup(&eff, k) == Some(true))
        .map(|(k, _)| k.clone())
        .collect();
    got.sort();
    let same = got == want;
    let id_str = prop(&row, "id").js_to_string();
    let name_str = prop(&row, "experiment_name").js_to_string();
    env.logs.push(format!(
        "EXP_POINTTYPES id={} name={} source={} PT={}",
        id_str,
        name_str,
        if override_map.is_some() { "override" } else { "registry" },
        POINT_TYPE_VERSION
    ));
    env.logs.push(format!(
        "EXP_POINTTYPES active={}{}",
        got.join(","),
        if same {
            " ✓".to_string()
        } else {
            format!(" ｜期望={}", want.join(","))
        }
    ));
    if same {
        0
    } else {
        8
    }
}

pub fn run_exp_types_cli(args: &[String]) -> i32 {
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = ExpTypesEnv {
        gateway: Box::new(crate::prod_gateways::ProdExpTypesGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_exp_types(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

// ───────────────────────── exp-window ─────────────────────────

pub trait ExpWindowGateway {
    /// `experiments` select id,experiment_name,status,trading_mode,config eq id limit 1.
    fn experiment_row(&mut self, id: &str) -> Result<Option<JsVal>, String>;
    /// `strategy_signals` count exact head eq experiment_id.
    fn count_signals(&mut self, id: &str) -> Result<f64, String>;
    /// `trades` count exact head eq experiment_id.
    fn count_trades(&mut self, id: &str) -> Result<f64, String>;
    /// `experiments` update patch eq id select('id,experiment_name,experiment_description,config').
    fn update_experiment(&mut self, id: &str, patch: &JsVal) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableExpWindowGateway;
impl ExpWindowGateway for UnavailableExpWindowGateway {
    fn experiment_row(&mut self, _id: &str) -> Result<Option<JsVal>, String> {
        Err("exp-window: 真实 DB 网关未接线（需宿主注入 ExpWindowGateway）".to_string())
    }
    fn count_signals(&mut self, _id: &str) -> Result<f64, String> {
        Err("exp-window: 真实 DB 网关未接线".to_string())
    }
    fn count_trades(&mut self, _id: &str) -> Result<f64, String> {
        Err("exp-window: 真实 DB 网关未接线".to_string())
    }
    fn update_experiment(&mut self, _id: &str, _patch: &JsVal) -> Result<Vec<JsVal>, String> {
        Err("exp-window: 真实 DB 网关未接线".to_string())
    }
}

pub struct ExpWindowEnv {
    pub gateway: Box<dyn ExpWindowGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn die(env: &mut ExpWindowEnv, msg: String) -> i32 {
    env.stderr.push(format!("ABORT {}", msg));
    9
}

fn obj(entries: Vec<(&str, JsVal)>) -> JsVal {
    JsVal::object_pairs(entries)
}

fn spread_clone_entries(v: &JsVal) -> Vec<(String, JsVal)> {
    match v {
        JsVal::Object(es) => es.iter().map(|(k, x)| (k.clone(), x.clone())).collect(),
        _ => Vec::new(),
    }
}

fn set_in(entries: &mut Vec<(String, JsVal)>, key: &str, val: JsVal) {
    if let Some(pos) = entries.iter().position(|(k, _)| k == key) {
        entries[pos].1 = val;
    } else {
        entries.push((key.to_string(), val));
    }
}

/// Run exp-window; returns exit code (0 ok / 9 assertion / 1 fatal).
pub fn run_exp_window(argv: &[String], env: &mut ExpWindowEnv) -> i32 {
    let exp = argv.first().cloned().unwrap_or_default();
    let start = argv.get(1).cloned().unwrap_or_default();
    let end = argv.get(2).cloned().unwrap_or_default();
    let name = argv.get(3).cloned().unwrap_or_default();
    let desc_arg = argv.get(4).cloned();
    if exp.is_empty() || start.is_empty() || end.is_empty() || name.is_empty() {
        return die(
            env,
            "用法：node scripts/tmp-mm-set-window.cjs <实验id> <startISO> <endISO> <名> [描述]"
                .to_string(),
        );
    }
    let s = date_parse_value(&JsVal::String(start.clone()));
    let e = date_parse_value(&JsVal::String(end.clone()));
    if !(s.is_finite() && e.is_finite() && e > s) {
        return die(env, "起止时刻非法".to_string());
    }
    let row = match env.gateway.experiment_row(&exp) {
        Ok(Some(r)) => r,
        Ok(None) => return die(env, "读实验失败：不在库".to_string()),
        Err(msg) => return die(env, format!("读实验失败：{}", msg)),
    };
    let mode_v = prop(&row, "trading_mode");
    if !matches!(&mode_v, JsVal::String(m) if m == "backtest") {
        return die(env, format!("不是回测实验：{}", mode_v.js_to_string()));
    }
    let status_v = prop(&row, "status");
    if !matches!(&status_v, JsVal::String(m) if m == "stopped") {
        return die(env, format!("状态不是 stopped：{}", status_v.js_to_string()));
    }
    let cfg_v = prop(&row, "config");
    let cfg = if cfg_v.js_truthy() { cfg_v } else { JsVal::object() };
    let bt_v = prop(&cfg, "backtest");
    let bt = if bt_v.js_truthy() { bt_v } else { JsVal::object() };
    if prop(&bt, "sourceExperimentId").js_truthy() || prop(&bt, "caseCollectionId").js_truthy() {
        return die(env, "不是时间窗通道（带源实验 / 集合 id）".to_string());
    }
    let sig = match env.gateway.count_signals(&exp) {
        Ok(c) => c,
        Err(_) => return die(env, "计数失败".to_string()),
    };
    let trd = match env.gateway.count_trades(&exp) {
        Ok(c) => c,
        Err(_) => return die(env, "计数失败".to_string()),
    };
    if sig != 0.0 || trd != 0.0 {
        return die(
            env,
            format!(
                "名下已有数据（信号 {} / 成交 {}）——只能改从未跑过的克隆行",
                jsnum::number_to_string(sig),
                jsnum::number_to_string(trd)
            ),
        );
    }
    let desc_truthy = desc_arg.as_deref().map(|d| !d.is_empty()).unwrap_or(false);
    let description = if desc_truthy {
        JsVal::String(desc_arg.clone().unwrap_or_default())
    } else {
        let cd = prop(&cfg, "description");
        if cd.js_truthy() {
            cd
        } else {
            JsVal::String(String::new())
        }
    };
    // newCfg = {...cfg, name: NAME, description: DESC||cfg.description||'', backtest:{...bt,startTime,endTime}}
    let mut new_cfg_entries = spread_clone_entries(&cfg);
    set_in(&mut new_cfg_entries, "name", JsVal::String(name.clone()));
    set_in(&mut new_cfg_entries, "description", description.clone());
    let mut bt_entries = spread_clone_entries(&bt);
    set_in(&mut bt_entries, "startTime", JsVal::String(start.clone()));
    set_in(&mut bt_entries, "endTime", JsVal::String(end.clone()));
    set_in(&mut new_cfg_entries, "backtest", JsVal::object_from(bt_entries));
    let new_cfg = JsVal::object_from(new_cfg_entries);
    let exp_desc = if desc_truthy {
        desc_arg.clone().unwrap_or_default()
    } else {
        let rd = prop(&row, "experiment_description");
        if rd.js_truthy() {
            rd.js_to_string()
        } else {
            String::new()
        }
    };
    let patch = obj(vec![
        ("experiment_name", JsVal::String(name.clone())),
        ("experiment_description", JsVal::String(exp_desc)),
        ("config", new_cfg),
    ]);
    let written = match env.gateway.update_experiment(&exp, &patch) {
        Ok(rows) => rows,
        Err(msg) => return die(env, format!("写库失败：{}", msg)),
    };
    if written.len() != 1 {
        return die(env, "写库失败：未返回行".to_string());
    }
    let got = &written[0];
    let got_cfg = prop(got, "config");
    let bt_readback = if got_cfg.js_truthy() {
        prop(&got_cfg, "backtest")
    } else {
        JsVal::Undefined
    };
    if !bt_readback.js_truthy() {
        // JS `got.config.backtest.startTime` throws TypeError into top-level catch → FATAL exit 1.
        env.stderr.push(
            "FATAL TypeError: Cannot read properties of undefined (reading 'startTime')".to_string(),
        );
        return 1;
    }
    let g = bt_readback;
    let g_start = prop(&g, "startTime");
    let g_end = prop(&g, "endTime");
    let g_start_ok = matches!(&g_start, JsVal::String(x) if *x == start);
    let g_end_ok = matches!(&g_end, JsVal::String(x) if *x == end);
    let g_sgr = prop(&g, "signalGateReal");
    let g_bal = to_num(&prop(&g, "initialBalance"));
    let got_name = prop(got, "experiment_name");
    let got_name_ok = matches!(&got_name, JsVal::String(x) if *x == name);
    let ok = g_start_ok
        && g_end_ok
        && matches!(g_sgr, JsVal::Bool(true))
        && g_bal == 100.0
        && !prop(&g, "sourceExperimentId").js_truthy()
        && !prop(&g, "caseCollectionId").js_truthy()
        && got_name_ok;
    if !ok {
        return die(
            env,
            format!("回读不符：{}｜{}", compact_stringify(&g), got_name.js_to_string()),
        );
    }
    let hours = jsnum::to_fixed(
        (e - s) / 3_600_000.0,
        Some(&jsnum::JsValue::Number(2.0)),
    )
    .unwrap_or_default();
    let pt_v = prop(&got_cfg, "pointTypes");
    let pt_text = if pt_v.js_truthy() {
        compact_stringify(&pt_v)
    } else {
        "无（吃注册表缺省）".to_string()
    };
    env.logs.push(format!(
        "SET_WINDOW_OK {}｜{}｜{} ~ {}｜{} 小时｜signalGateReal={}｜initialBalance={}｜点位类型覆盖段={}｜包={}",
        exp,
        got_name.js_to_string(),
        g_start.js_to_string(),
        g_end.js_to_string(),
        hours,
        g_sgr.js_to_string(),
        prop(&g, "initialBalance").js_to_string(),
        pt_text,
        prop(&got_cfg, "strategyId").js_to_string()
    ));
    let _ = obj_set;
    0
}

pub fn run_exp_window_cli(args: &[String]) -> i32 {
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = ExpWindowEnv {
        gateway: Box::new(crate::prod_gateways::ProdExpWindowGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_exp_window(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

#[allow(dead_code)]
fn _keep_clock(_c: Rc<dyn Clock>) {}
