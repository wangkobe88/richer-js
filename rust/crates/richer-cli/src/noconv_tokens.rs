//! `scripts/tmp-noconv-tokens.cjs` — per-token round attribution with the
//! widened buy-signal matching rule (signal at or before fill, `d ≥ -100ms`,
//! `d ≤ MATCH_MS` default 120000). Reuses `richer-backtest` `attribute_rounds`
//! + `calculate_token_pnl_opt` (official FIFO reconcile EPS 1e-9).

use std::cell::RefCell;

use richer_analysis::jsutil::prop;
use richer_analysis::jstime::date_parse_value;
use richer_backtest::js_json::JsonValue;
use richer_backtest::stats::pnl_fifo::calculate_token_pnl_opt;
use richer_backtest::stats::round_attribution::{attribute_rounds, BuyClass};
use richer_core::jsnum;
use richer_strategy::JsVal;

use crate::tools_json::compact_stringify;

const EPS: f64 = 1e-9;

/// Injected DB gateway for `tmp-noconv-tokens`.
pub trait NoconvGateway {
    /// `trades` select * where experiment_id eq, order created_at,id, limit 1000 range(off,off+999).
    fn trades_page(&mut self, exp_id: &str, off: usize) -> Result<Vec<JsVal>, String>;
    /// `strategy_signals` select token_address,token_symbol,created_at,metadata
    /// where experiment_id + action='buy' + executed=true order created_at,id limit 1000 range.
    fn signals_page(&mut self, exp_id: &str, off: usize) -> Result<Vec<JsVal>, String>;
}

pub struct UnavailableNoconvGateway;
impl NoconvGateway for UnavailableNoconvGateway {
    fn trades_page(&mut self, _e: &str, _o: usize) -> Result<Vec<JsVal>, String> {
        Err("tmp-noconv-tokens: 真实 DB 网关未接线（需宿主注入 NoconvGateway）".into())
    }
    fn signals_page(&mut self, _e: &str, _o: usize) -> Result<Vec<JsVal>, String> {
        Err("tmp-noconv-tokens: 真实 DB 网关未接线".into())
    }
}

pub struct NoconvEnv {
    pub gateway: Box<dyn NoconvGateway>,
    pub logs: Vec<String>,
    pub stderr: Vec<String>,
    pub match_ms: f64,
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

fn jval_to_json(v: &JsVal) -> JsonValue {
    match v {
        JsVal::Undefined | JsVal::Null => JsonValue::Null,
        JsVal::Bool(b) => JsonValue::Bool(*b),
        JsVal::Number(n) => JsonValue::Number(*n),
        JsVal::String(s) => JsonValue::String(s.clone()),
        JsVal::Array(items) => JsonValue::Array(items.iter().map(jval_to_json).collect()),
        JsVal::Object(entries) => JsonValue::Object(
            entries
                .iter()
                .filter(|(_, val)| !matches!(val, JsVal::Undefined))
                .map(|(k, val)| (k.clone(), jval_to_json(val)))
                .collect(),
        ),
    }
}

fn json_to_jval(v: &JsonValue) -> JsVal {
    match v {
        JsonValue::Null => JsVal::Null,
        JsonValue::Bool(b) => JsVal::Bool(*b),
        JsonValue::Number(n) => JsVal::Number(*n),
        JsonValue::String(s) => JsVal::String(s.clone()),
        JsonValue::Array(items) => JsVal::array(items.iter().map(json_to_jval).collect()),
        JsonValue::Object(entries) => JsVal::object_from(
            entries
                .iter()
                .map(|(k, v)| (k.clone(), json_to_jval(v)))
                .collect(),
        ),
        JsonValue::Raw(s) => JsVal::String(s.clone()),
    }
}

fn json_date_parse(v: Option<&JsonValue>) -> f64 {
    match v {
        Some(jv) => date_parse_value(&json_to_jval(jv)),
        None => f64::NAN,
    }
}

fn json_str_display(v: Option<&JsonValue>) -> String {
    match v {
        None | Some(JsonValue::Null) => "null".to_string(),
        Some(other) => json_to_jval(other).js_to_string(),
    }
}

fn js_strict_eq(a: &JsVal, b: &JsVal) -> bool {
    match (a, b) {
        (JsVal::String(x), JsVal::String(y)) => x == y,
        (JsVal::Number(x), JsVal::Number(y)) => x == y,
        (JsVal::Bool(x), JsVal::Bool(y)) => x == y,
        (JsVal::Null, JsVal::Null) => true,
        (JsVal::Undefined, JsVal::Undefined) => true,
        _ => false,
    }
}

fn page_impl<F>(mut page: F) -> Result<Vec<JsVal>, String>
where
    F: FnMut(usize) -> Result<Vec<JsVal>, String>,
{
    let mut out: Vec<JsVal> = Vec::new();
    let mut off = 0usize;
    loop {
        let data = page(off)?;
        let n = data.len();
        out.extend(data);
        if n < 1000 {
            break;
        }
        if off > 400000 {
            return Err("分页上限".to_string());
        }
        off += 1000;
    }
    Ok(out)
}

fn engine_ok(t: &JsVal) -> bool {
    matches!(prop(t, "status"), JsVal::String(ref s) if s == "success")
        || matches!(prop(t, "trade_status"), JsVal::String(ref s) if s == "success")
}

#[derive(Clone)]
struct Sig {
    ts: f64,
    at: JsVal,
    type_: String,
    sym: JsVal,
}

/// `tmp-noconv-tokens <expId> ...` (returns exit code).
pub fn run_noconv_tokens(exp_ids: &[String], env: &mut NoconvEnv) -> i32 {
    match run_inner(exp_ids, env) {
        Ok(()) => 0,
        Err(msg) => {
            env.stderr.push(format!("TOKENS_FATAL Error: {}", msg));
            1
        }
    }
}

fn run_inner(exp_ids: &[String], env: &mut NoconvEnv) -> Result<(), String> {
    let match_ms = env.match_ms;
    for id in exp_ids {
        let pid = id.clone();
        let trades = page_impl(|off| env.gateway.trades_page(&pid, off))?;
        let sid = id.clone();
        let sigs = page_impl(|off| env.gateway.signals_page(&sid, off))?;
        let ok_t: Vec<JsVal> = trades.iter().filter(|t| engine_ok(t)).cloned().collect();
        let mut tokens: Vec<JsVal> = Vec::new();
        for t in &ok_t {
            let ta = prop(t, "token_address");
            if !tokens.iter().any(|x| js_strict_eq(x, &ta)) {
                tokens.push(ta);
            }
        }
        // sigByTok: Map<String(token_address), Vec<Sig>>
        let mut sig_by_tok: Vec<(String, Vec<Sig>)> = Vec::new();
        for s in &sigs {
            let a = prop(s, "token_address").js_to_string();
            let md = prop(s, "metadata");
            let pt_type = {
                let pt = if md.js_truthy() { prop(&md, "pointType") } else { JsVal::Undefined };
                let t = if pt.js_truthy() { prop(&pt, "type") } else { JsVal::Undefined };
                if t.js_truthy() { t.js_to_string() } else { "unknown".to_string() }
            };
            let at = prop(s, "created_at");
            let sig = Sig {
                ts: date_parse_value(&at),
                at,
                type_: pt_type,
                sym: prop(s, "token_symbol"),
            };
            if let Some(entry) = sig_by_tok.iter_mut().find(|(k, _)| *k == a) {
                entry.1.push(sig);
            } else {
                sig_by_tok.push((a, vec![sig]));
            }
        }
        let trades_json: Vec<JsonValue> = trades.iter().map(jval_to_json).collect();
        let mut out: Vec<JsVal> = Vec::new();
        let mut wide_matched = 0usize;
        for a in &tokens {
            let rows: Vec<JsVal> = ok_t
                .iter()
                .filter(|t| js_strict_eq(&prop(t, "token_address"), a))
                .cloned()
                .collect();
            let all: Vec<Sig> = {
                let key = a.js_to_string();
                match sig_by_tok.iter().find(|(k, _)| *k == key) {
                    Some((_, v)) if !matches!(a, JsVal::Number(_)) => v
                        .iter()
                        .map(|s| Sig {
                            ts: s.ts,
                            at: s.at.clone(),
                            type_: s.type_.clone(),
                            sym: s.sym.clone(),
                        })
                        .collect(),
                    _ => Vec::new(),
                }
            };
            let pool: RefCell<Vec<Sig>> = RefCell::new(all.clone());
            let err_slot: RefCell<Option<String>> = RefCell::new(None);
            let rows_json: Vec<JsonValue> = rows.iter().map(jval_to_json).collect();
            let a_str = a.js_to_string();
            let mine = attribute_rounds(&rows_json, &mut |buy| {
                let ts = json_date_parse(buy.get("created_at"));
                let mut best: i64 = -1;
                let mut best_d = f64::INFINITY;
                {
                    let p = pool.borrow();
                    for (i, s) in p.iter().enumerate() {
                        let d = ts - s.ts;
                        if d < -100.0 || d > match_ms {
                            continue;
                        }
                        if d < best_d {
                            best_d = d;
                            best = i as i64;
                        }
                    }
                }
                if best < 0 {
                    let mut slot = err_slot.borrow_mut();
                    if slot.is_none() {
                        let created = json_str_display(buy.get("created_at"));
                        let ats: Vec<String> = all
                            .iter()
                            .map(|s| s.at.js_to_string())
                            .collect();
                        let joined = ats.join(" / ");
                        let disp = if joined.is_empty() { "无".to_string() } else { joined };
                        *slot = Some(format!(
                            "买信号未匹配：{} {}（该票已执行 BUY 信号 {}）",
                            a_str, created, disp
                        ));
                    }
                    return None;
                }
                if best_d >= 3000.0 {
                    wide_matched += 1;
                }
                let taken = pool.borrow_mut().remove(best as usize);
                Some(BuyClass {
                    type_: taken.type_,
                    sym: Some(jval_to_json(&taken.sym)),
                })
            });
            if let Some(e) = err_slot.borrow().clone() {
                return Err(e);
            }
            let official = calculate_token_pnl_opt(Some(&jval_to_json(a)), &trades_json);
            let off_pnl = match official {
                Some(o) => o.total_received + o.remaining_cost - o.total_spent,
                None => 0.0,
            };
            if (mine.token_pnl - off_pnl).abs() > EPS {
                return Err(format!(
                    "对账失败 {} {}：回合 {} ≠ 官方 {}",
                    utf16_slice(id, 0, 8),
                    a_str,
                    jsnum::number_to_string(mine.token_pnl),
                    jsnum::number_to_string(off_pnl)
                ));
            }
            let sym_v = if !all.is_empty() && all[0].sym.js_truthy() {
                all[0].sym.clone()
            } else {
                JsVal::str("")
            };
            let first_at = if !all.is_empty() {
                let mut idx: Vec<usize> = (0..all.len()).collect();
                richer_analysis::v8_sort::v8_sort_by(&mut idx, |&i, &j| {
                    let d = all[i].ts - all[j].ts;
                    if d.is_nan() || d == 0.0 {
                        std::cmp::Ordering::Equal
                    } else if d < 0.0 {
                        std::cmp::Ordering::Less
                    } else {
                        std::cmp::Ordering::Greater
                    }
                });
                all[idx[0]].at.clone()
            } else {
                JsVal::Null
            };
            let first_type = if !mine.rounds.is_empty() {
                JsVal::String(mine.rounds[0].type_.clone())
            } else {
                JsVal::str("unknown")
            };
            let rounds: Vec<JsVal> = mine
                .rounds
                .iter()
                .map(|r| {
                    let pnl_num = jsnum::parse_float(&format_js_to_fixed(r.pnl, 6));
                    let roi_num = jsnum::parse_float(&format_js_to_fixed(r.roi_pct, 2));
                    JsVal::object_pairs([
                        ("type", JsVal::String(r.type_.clone())),
                        ("pnl", JsVal::Number(pnl_num)),
                        ("roi", JsVal::Number(roi_num)),
                        ("cost", JsVal::Number(r.cost)),
                    ])
                })
                .collect();
            let n_buy = rows
                .iter()
                .filter(|t| {
                    prop(t, "trade_direction")
                        .js_to_string()
                        .to_lowercase()
                        == "buy"
                })
                .count();
            out.push(JsVal::object_pairs([
                ("a", a.clone()),
                ("sym", sym_v),
                ("pnl", JsVal::Number(off_pnl)),
                ("spent", JsVal::Number(mine.spent)),
                ("firstAt", first_at),
                ("firstType", first_type),
                ("rounds", JsVal::array(rounds)),
                ("nBuy", JsVal::Number(n_buy as f64)),
            ]));
        }
        let result = JsVal::object_pairs([
            ("exp", JsVal::String(id.clone())),
            ("wideMatched", JsVal::Number(wide_matched as f64)),
            ("tokens", JsVal::array(out)),
        ]);
        env.logs
            .push(format!("TOKENS_RESULT={}", compact_stringify(&result)));
    }
    Ok(())
}

fn format_js_to_fixed(x: f64, d: u32) -> String {
    let dv = jsnum::JsValue::Number(d as f64);
    match jsnum::to_fixed(x, Some(&dv)) {
        Ok(s) => s,
        Err(_) => "NaN".to_string(),
    }
}

/// `richer noconv-tokens <expId> ...` binary entry.
pub fn run_cli_subcommand(args: &[String]) -> i32 {
    let match_ms = std::env::var("MATCH_MS")
        .ok()
        .filter(|s| !s.is_empty())
        .map(|s| jsnum::parse_float(&s))
        .unwrap_or(120000.0);
    let store = crate::prod_gateways::ProdStore::from_env();
    let mut env = NoconvEnv {
        gateway: Box::new(crate::prod_gateways::ProdNoconvGateway::new(store)),
        logs: Vec::new(),
        stderr: Vec::new(),
        match_ms,
    };
    let code = run_noconv_tokens(args, &mut env);
    for l in env.logs.iter() {
        println!("{}", l);
    }
    for e in env.stderr.iter() {
        eprintln!("{}", e);
    }
    code
}
