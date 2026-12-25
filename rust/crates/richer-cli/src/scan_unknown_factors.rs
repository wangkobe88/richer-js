//! `scan-unknown-factors` (M3-T4, `scripts/scan-unknown-factor-conditions.cjs`,
//! baseline 093732b3). Read-only scan of `experiments` + `strategy_library`
//! condition fields against the three key sets (FA/PB/GM). Reuses
//! `richer-strategy` ConditionEvaluator + constants (no second key-set copy).
//!
//! DIV-M3-TOOLS-002 (Lead 2026-12-24): Rust paginates the two tables by `id`
//! (`range(off, off+999)`) instead of JS's unpaginated select (>1000 rows were
//! silently truncated at PostgREST max-rows=1000).

use richer_analysis::jsutil::{prop, str_of};
use richer_strategy::condition_evaluator::ConditionEvaluator;
use richer_strategy::strategy::constants::{
    get_available_factor_ids, gmgn_baseline_key_set, pre_buy_baseline_key_set,
};
use richer_strategy::JsVal;

pub const PAGE_ROWS: usize = 1000;

/// Injected DB gateway. Each method is one `.order('id').range(offset, offset+limit-1)`
/// page query (select `id, experiment_name, status, config` / `id, name, version, definition`).
pub trait ScanGateway {
    fn fetch_experiments_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
    fn fetch_strategy_library_page(
        &mut self,
        offset: usize,
        limit: usize,
    ) -> Result<Vec<JsVal>, String>;
}

/// Fail-loud placeholder gateway for the real binary (no DB transport wired yet).
pub struct UnavailableScanGateway;
impl ScanGateway for UnavailableScanGateway {
    fn fetch_experiments_page(&mut self, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("scan-unknown-factors: 真实 DB 网关未接线（需宿主注入 ScanGateway）".to_string())
    }
    fn fetch_strategy_library_page(&mut self, _o: usize, _l: usize) -> Result<Vec<JsVal>, String> {
        Err("scan-unknown-factors: 真实 DB 网关未接线（需宿主注入 ScanGateway）".to_string())
    }
}

pub struct ScanEnv {
    pub gateway: Box<dyn ScanGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
}

fn object_get<'a>(v: &'a JsVal, key: &str) -> JsVal {
    prop(v, key)
}

fn js_string_trim_nonempty(v: &JsVal) -> bool {
    if !v.js_truthy() {
        return false;
    }
    !v.js_to_string().trim().is_empty()
}

const FIELDS: [(&str, u8); 8] = [
    ("condition", 0),
    ("narrativeCallCondition", 0),
    ("narrativePrefetchCondition", 0),
    ("narrativeTriggerCondition", 0),
    ("cheatCheckCondition", 0),
    ("preBuyCheckCondition", 1),
    ("repeatBuyCheckCondition", 1),
    ("gmgnCheckCondition", 2),
];

struct KeySets {
    fa: richer_strategy::js_value::FactorKeySet,
    pb: richer_strategy::js_value::FactorKeySet,
    gm: richer_strategy::js_value::FactorKeySet,
}

fn check_leg(ev: &ConditionEvaluator, ks: &KeySets, scope: &str, leg: &JsVal, out: &mut Vec<String>) {
    if !leg.is_object_like() {
        return;
    }
    for (field, set_id) in FIELDS.iter() {
        let raw = object_get(leg, field);
        let s = match &raw {
            JsVal::String(s) => s.clone(),
            _ => continue,
        };
        if s.trim().is_empty() {
            continue;
        }
        let ast = match ev.parse_condition(&s) {
            Ok(a) => a,
            Err(e) => {
                out.push(format!("{} {} 语法错误: {}", scope, field, e.message()));
                continue;
            }
        };
        let ids = match set_id {
            0 => &ks.fa,
            1 => &ks.pb,
            _ => &ks.gm,
        };
        let v = ev.validate_condition(&ast, ids);
        if !v.valid {
            out.push(format!("{} {}: {}", scope, field, v.errors.join("; ")));
        }
    }
}

fn scan_pack_legs(
    ev: &ConditionEvaluator,
    ks: &KeySets,
    scope: &str,
    pack: &JsVal,
    findings: &mut Vec<String>,
) {
    let def = {
        let d = object_get(pack, "definition");
        if d.js_truthy() {
            d
        } else {
            JsVal::object()
        }
    };
    for (side, key, mutex_suffix) in [
        ("buy", "buyLegs", "（更新将被 400）"),
        ("sell", "sellLegs", "（更新将被 400）"),
    ] {
        let list = object_get(&def, key);
        let items = match &list {
            JsVal::Array(a) => a.clone(),
            _ => continue,
        };
        for (i, leg) in items.iter().enumerate() {
            check_leg(
                ev,
                ks,
                &format!("{} {}腿[{}]", scope, side, i),
                leg,
                findings,
            );
            let trig = object_get(leg, "narrativeTriggerCondition");
            let call = object_get(leg, "narrativeCallCondition");
            if js_string_trim_nonempty(&trig) && js_string_trim_nonempty(&call) {
                findings.push(format!(
                    "{} {}腿[{}] narrativeTriggerCondition 与 narrativeCallCondition 互斥{}",
                    scope, side, i, mutex_suffix
                ));
            }
        }
    }
}

/// Pure scanner over the fetched rows (exact JS output/finding text).
pub fn scan_documents(experiments: &[JsVal], packs: &[JsVal]) -> Vec<String> {
    let ev = ConditionEvaluator::new();
    let ks = KeySets {
        fa: get_available_factor_ids(),
        pb: pre_buy_baseline_key_set(),
        gm: gmgn_baseline_key_set(),
    };
    let mut findings: Vec<String> = Vec::new();
    for exp in experiments {
        let config = object_get(exp, "config");
        let strategy_id = if config.js_truthy() {
            object_get(&config, "strategyId")
        } else {
            JsVal::Undefined
        };
        let exp_name = object_get(exp, "experiment_name").js_to_string();
        if strategy_id.js_truthy() {
            let pack = packs
                .iter()
                .find(|p| {
                    let pid = object_get(p, "id");
                    pid.js_strict_eq(&strategy_id)
                        || (pid.js_to_string() == strategy_id.js_to_string()
                            && matches!((&pid, &strategy_id), (JsVal::String(_), JsVal::String(_))))
                })
                .cloned();
            match pack {
                None => {
                    findings.push(format!(
                        "实验[{}] strategyId={} 在 strategy_library 无对应策略包（重启将被拒）",
                        exp_name,
                        strategy_id.js_to_string()
                    ));
                }
                Some(p) => {
                    let pack_name = object_get(&p, "name").js_to_string();
                    scan_pack_legs(
                        &ev,
                        &ks,
                        &format!("实验[{}]→包[{}]", exp_name, pack_name),
                        &p,
                        &mut findings,
                    );
                }
            }
            continue;
        }
        let sc = {
            let s = if config.js_truthy() {
                object_get(&config, "strategiesConfig")
            } else {
                JsVal::Undefined
            };
            if s.js_truthy() {
                s
            } else {
                JsVal::object()
            }
        };
        for (side, key) in [("buy", "buyStrategies"), ("sell", "sellStrategies")] {
            let list = object_get(&sc, key);
            let items = match &list {
                JsVal::Array(a) => a.clone(),
                _ => continue,
            };
            for (i, leg) in items.iter().enumerate() {
                check_leg(
                    &ev,
                    &ks,
                    &format!("实验[{}] {}腿[{}]", exp_name, side, i),
                    leg,
                    &mut findings,
                );
                let trig = object_get(leg, "narrativeTriggerCondition");
                let call = object_get(leg, "narrativeCallCondition");
                if js_string_trim_nonempty(&trig) && js_string_trim_nonempty(&call) {
                    findings.push(format!(
                        "实验[{}] {}腿[{}] narrativeTriggerCondition 与 narrativeCallCondition 互斥（T202 后属旧形状，重启将被拒）",
                        exp_name, side, i
                    ));
                }
            }
        }
    }
    for lib in packs {
        let name = object_get(lib, "name").js_to_string();
        scan_pack_legs(&ev, &ks, &format!("库[{}]", name), lib, &mut findings);
    }
    findings
}

fn fetch_all(
    mut page: impl FnMut(usize, usize) -> Result<Vec<JsVal>, String>,
    label: &str,
    errs: &mut Vec<String>,
) -> Option<Vec<JsVal>> {
    let mut out: Vec<JsVal> = Vec::new();
    let mut offset = 0usize;
    loop {
        match page(offset, PAGE_ROWS) {
            Ok(rows) => {
                let n = rows.len();
                out.extend(rows);
                if n < PAGE_ROWS {
                    break;
                }
                offset += PAGE_ROWS;
            }
            Err(msg) => {
                errs.push(format!("FATAL {} 查询失败: {}", label, msg));
                return None;
            }
        }
    }
    Some(out)
}

/// Run the scan; returns CLI exit code (0 clean / 1 findings or fatal).
pub fn run_with_env(env: &mut ScanEnv) -> i32 {
    let mut errs: Vec<String> = Vec::new();
    let exps = {
        let gw = &mut *env.gateway;
        fetch_all(
            |o, l| gw.fetch_experiments_page(o, l),
            "experiments",
            &mut errs,
        )
    };
    let exps = match exps {
        Some(v) => v,
        None => {
            env.stderr.extend(errs);
            return 1;
        }
    };
    let packs = {
        let gw = &mut *env.gateway;
        fetch_all(
            |o, l| gw.fetch_strategy_library_page(o, l),
            "strategy_library",
            &mut errs,
        )
    };
    let packs = match packs {
        Some(v) => v,
        None => {
            env.stderr.extend(errs);
            return 1;
        }
    };
    env.stderr.extend(errs);
    env.logs.push(format!("experiments: {} 行", exps.len()));
    env.logs
        .push(format!("strategy_library: {} 策略包", packs.len()));
    let findings = scan_documents(&exps, &packs);
    env.logs.push(String::new());
    env.logs.push("════════ 扫描结果 ════════".to_string());
    if findings.is_empty() {
        env.logs
            .push("✓ 全部条件字段干净——未知因子 fail-fast 上线零拒启风险".to_string());
        return 0;
    }
    for f in findings.iter() {
        env.logs.push(format!("✗ {}", f));
    }
    env.logs.push(String::new());
    env.logs.push(format!(
        "共 {} 处未知因子/语法问题（上述实验重启将被拒，库条目更新将被 400）",
        findings.len()
    ));
    1
}

/// Real CLI subcommand entry (`richer scan-unknown-factors`).
pub fn run_cli_subcommand(_args: &[String]) -> i32 {
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = ScanEnv {
        gateway: Box::new(crate::prod_gateways::ProdScanGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
    };
    let code = run_with_env(&mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}

/// Helper: fetch helper for tests (`str_of` re-export to avoid unused import).
pub fn row_string_field(row: &JsVal, key: &str) -> String {
    str_of(&prop(row, key))
}
