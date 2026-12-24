//! Pure emulation of the engine wrapper contract (M5 seam):
//! `_initFactorSellFilter`, `_factorSellFilterEvaluate`, `_persistFactorSellFilterSignal`
//! and the stall-leg `stallTriggerContext` helper used by blocked-row metadata.
//! No I/O, no clock reads (now is injected).

use indexmap::IndexMap;
use richer_core::jsnum;
use richer_core::fa_shared_constants::ACTIVITY_HOLD_DEFAULTS;
use richer_strategy::strategy::{effective_sell_point_type_policy, sell_point_types, SELL_POINT_TYPE_VERSION};
use crate::sell_point_classifier::to_ordered_map;
use richer_strategy::JsVal;
use serde_json::Value;

use crate::factor_sell_filter::{
    normalize_factor_sell_filter_config, STALL_SIGNATURE_FACTOR,
};
use crate::jstime::to_iso_string;
use crate::jsutil::*;
use crate::sell_gate_layer::{judge_sell_gate_layer, SELL_GATE_LAYER_VERSION};

#[derive(Debug, Clone)]
pub struct JsThrowError {
    pub name: &'static str,
    pub message: String,
}

impl JsThrowError {
    pub fn error(message: impl Into<String>) -> Self {
        Self {
            name: "Error",
            message: message.into(),
        }
    }
    pub fn type_error(message: impl Into<String>) -> Self {
        Self {
            name: "TypeError",
            message: message.into(),
        }
    }
    pub fn to_fixture(&self) -> Value {
        jobj(vec![(
            "$jsThrow",
            jobj(vec![
                ("name", Value::String(self.name.to_string())),
                ("message", Value::String(self.message.clone())),
            ]),
        )])
    }
}

// ───────────────────────── stallTriggerContext (stall-sell-leg.js) ─────────────────────────

pub const STALL_BASE_SEC: f64 = 55.0;
pub const STALL_ALMOST_SEC: f64 = 90.0;
pub const STALL_ALMOST_LAUNCH_PCT: f64 = 10.0;
pub const SPARSE_HOLD_TIER_SEC: f64 = 120.0;
pub const SPARSE_HOLD_TPS: f64 = 0.05;
pub const SPARSE_HOLD_MAX_TRADES: f64 = 30.0;
pub const SPARSE_HOLD_MIN_NETBUY: f64 = 75.0;
pub const SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL: f64 = 5.0;

pub fn is_stall_sell_leg(leg: Option<&JsVal>) -> bool {
    match leg_condition_text(leg) {
        Some(t) => t.contains(STALL_SIGNATURE_FACTOR),
        None => false,
    }
}

fn finite_num(v: &JsVal) -> Option<f64> {
    match v {
        JsVal::Number(n) if n.is_finite() => Some(*n),
        _ => None,
    }
}

pub fn stall_sparse_shape_holds(factors: Option<&JsVal>) -> bool {
    let f = match factors {
        Some(v) if v.js_truthy() => v,
        _ => return false,
    };
    let tps = finite_num(&prop(f, "tradesPerSecSinceLaunch"));
    let trades = finite_num(&prop(f, "sinceLaunchTrades"));
    let netbuy = finite_num(&prop(f, "tradesNetBuyRatioLongWin"));
    let holders = finite_num(&prop(f, "holdersExSybil"));
    matches!(tps, Some(x) if x <= SPARSE_HOLD_TPS)
        && matches!(trades, Some(x) if x <= SPARSE_HOLD_MAX_TRADES)
        && matches!(netbuy, Some(x) if x >= SPARSE_HOLD_MIN_NETBUY)
        && matches!(holders, Some(x) if x <= SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL)
}

/// `stallTriggerContext(factors, leg)`.
pub fn stall_trigger_context(factors: Option<&JsVal>, leg: Option<&JsVal>) -> Option<JsVal> {
    let f = factors.filter(|v| v.js_truthy())?;
    let idle = finite_num(&prop(f, STALL_SIGNATURE_FACTOR))?;
    let cond_text = leg_condition_text(leg);
    let has_almost_tier = match &cond_text {
        None => true,
        Some(t) if t.is_empty() => true,
        Some(t) => t.contains(&format!(
            "{} >= {}",
            STALL_SIGNATURE_FACTOR,
            num_str(STALL_ALMOST_SEC)
        )),
    };
    let cur_vs = prop(f, "currentVsLaunchPct");
    let almost = has_almost_tier
        && matches!(&cur_vs, JsVal::Number(n) if n.is_finite() && *n <= STALL_ALMOST_LAUNCH_PCT);
    let sparse_marker = format!(
        "{} >= {}",
        STALL_SIGNATURE_FACTOR,
        num_str(SPARSE_HOLD_TIER_SEC)
    );
    let sparse = !almost
        && match &cond_text {
            Some(t) => t.contains(&sparse_marker),
            None => false,
        }
        && stall_sparse_shape_holds(Some(f))
        && idle >= SPARSE_HOLD_TIER_SEC;
    Some(JsVal::object_pairs([
        ("stalledSec", JsVal::Number(jsnum::round(idle))),
        ("tier", if almost { JsVal::str("almost") } else { JsVal::Null }),
        (
            "effectiveSec",
            JsVal::Number(if almost {
                STALL_ALMOST_SEC
            } else if sparse {
                SPARSE_HOLD_TIER_SEC
            } else {
                STALL_BASE_SEC
            }),
        ),
    ]))
}

// ───────────────────────── _initFactorSellFilter ─────────────────────────

pub struct EngineInitOutcome {
    pub cfg: JsVal,
    pub logs: Vec<String>,
}

fn policy_note(p: &JsVal) -> String {
    let mut skip: Vec<String> = Vec::new();
    if let JsVal::Object(entries) = p {
        for (k, v) in entries.iter() {
            if k != "spikeExempt" && matches!(v, JsVal::String(s) if s == "skip") {
                skip.push(k.clone());
            }
        }
    }
    let spike_ex = if matches!(prop(p, "spikeExempt"), JsVal::String(ref s) if s == "active") {
        "冲高落袋腿不受在场门拦".to_string()
    } else {
        String::new()
    };
    let quiet_dim = prop(p, "stallQuietHold");
    let quiet = if quiet_dim.js_truthy() && !matches!(&quiet_dim, JsVal::String(s) if s == "skip") {
        format!("断流过滤 {}", quiet_dim.js_json_stringify())
    } else {
        "断流过滤关".to_string()
    };
    let act_dim = prop(p, "activityHold");
    let act_hold_on = if act_dim.js_truthy() && !matches!(&act_dim, JsVal::String(s) if s == "skip") {
        let mut entries: Vec<(String, JsVal)> = vec![
            (
                "minActBnb30s".to_string(),
                JsVal::Number(ACTIVITY_HOLD_DEFAULTS.min_act_bnb30s),
            ),
            (
                "maxLossPct".to_string(),
                JsVal::Number(ACTIVITY_HOLD_DEFAULTS.max_loss_pct),
            ),
        ];
        spread_js_obj(&mut entries, &act_dim);
        Some(JsVal::object_from(entries))
    } else {
        None
    };
    let act_hold = match act_hold_on {
        Some(a) => format!(
            "活跃度尚在不小亏离场（30s 成交≥{}B ∧ 浮盈 −{}%~0 时拦）",
            str_of(&prop(&a, "minActBnb30s")),
            str_of(&prop(&a, "maxLossPct"))
        ),
        None => String::new(),
    };
    let parts: Vec<String> = vec![
        if skip.is_empty() {
            "在场门全拦".to_string()
        } else {
            format!("不拦 {}", skip.join("/"))
        },
        quiet,
        act_hold,
        spike_ex,
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    parts.join("；")
}

/// `_initFactorSellFilter(rawCfg)` pure contract (logging message returned as a single line).
pub fn engine_init_factor_sell_filter(
    raw_cfg: Option<&JsVal>,
    experiment_id: &str,
    policy_by_id: &JsVal,
) -> Result<EngineInitOutcome, JsThrowError> {
    match raw_cfg {
        None | Some(JsVal::Null) | Some(JsVal::Undefined) => {
            return Ok(EngineInitOutcome {
                cfg: JsVal::Null,
                logs: Vec::new(),
            })
        }
        _ => {}
    }
    let empty = JsVal::Undefined;
    let raw = match raw_cfg {
        Some(v) => v,
        None => &empty,
    };
    let normalized = match normalize_factor_sell_filter_config(raw) {
        Ok(v) => v,
        Err(e) => {
            return Err(JsThrowError::error(format!(
                "factorSellFilter 配置非法：{}，拒绝启动",
                e
            )))
        }
    };
    let cfg = match normalized {
        Some(v) => v,
        None => {
            return Err(JsThrowError::type_error(
                "Cannot read properties of null (reading 'smartHold')",
            ))
        }
    };
    let fh = prop(&cfg, "famousHold");
    let sh = prop(&cfg, "smartHold");
    let rh = prop(&cfg, "recoveryHold");
    let sell_pt_line = {
        let policy_om = to_ordered_map(policy_by_id);
        let types: Vec<String> = sell_point_types()
            .iter()
            .map(|t| {
                let eff = effective_sell_point_type_policy(t, policy_om.as_ref());
                format!("{}[{}；{}]", t.id, t.note, policy_note(&eff))
            })
            .collect();
        let mut s = types.join(" ");
        if policy_by_id.js_truthy() {
            s.push_str(&format!(
                " ｜ 实验级 policy 覆盖: {}",
                policy_by_id.js_json_stringify()
            ));
        }
        s
    };
    let sh_on = sh.js_truthy() && prop(&sh, "enabled").js_truthy();
    let sh_part = if sh_on {
        let unwound = prop(&sh, "unwoundReleasePct");
        let unwound = matches!(unwound, JsVal::Number(n) if n > 0.0);
        format!(
            "（聪明钱 {}s 内大买 ∧ 60s 卖出 <{} → 拦截，T183）{}",
            str_of(&prop(&sh, "maxSinceBuySec")),
            str_of(&prop(&sh, "sellReleaseBnb")),
            if unwound {
                format!(
                    "；大持仓剩余 ≤{}% 时放行（T318）",
                    str_of(&prop(&sh, "unwoundReleasePct"))
                )
            } else {
                String::new()
            }
        )
    } else {
        " 关".to_string()
    };
    let rh_on = rh.js_truthy() && prop(&rh, "enabled").js_truthy();
    let rh_final = if rh_on {
        format!(
            "（peak≥{} ∧ curVs≤{} ∧ chg5>{}=暴跌后低位回涨=买点不卖，T185）",
            str_of(&prop(&rh, "minPeakProfitPct")),
            str_of(&prop(&rh, "maxLaunchPct")),
            str_of(&prop(&rh, "minChg5Pct"))
        )
    } else {
        " 关".to_string()
    };
    let msg = format!(
        "卖出点位类型 {}（按市值分档，判据=marketCap BNB）：{} | 因子卖出过滤门启用：famousHold（{}s 内大买 ∧ 60s 卖出 <{} → 拦截；或仍持仓 ∧ {}s 内任意新入场） | smartHold{} | recoveryHold{} | 过滤门层 {}（各门恒算，类型 policy 未激活的门只展示不拦；实验配置 famousHold.minProfitPct/almostLaunchPct 自 SPT2 起不参与门控）",
        SELL_POINT_TYPE_VERSION,
        sell_pt_line,
        str_of(&prop(&fh, "maxSinceBuySec")),
        str_of(&prop(&fh, "sellReleaseBnb")),
        str_of(&prop(&fh, "releaseNoBuySec")),
        sh_part,
        rh_final,
        SELL_GATE_LAYER_VERSION
    );
    Ok(EngineInitOutcome {
        cfg,
        logs: vec![format!("{} SellEval {}", experiment_id, msg)],
    })
}

// ───────────────────────── _factorSellFilterEvaluate ─────────────────────────

#[derive(Debug, Clone)]
pub struct PersistedInfo {
    pub token: JsVal,
    pub leg: JsVal,
    pub rule: JsVal,
    pub now_ts: f64,
    pub has_gate_layer: bool,
    pub has_point_type: bool,
    pub info_key_count: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct EngineEvalOutcome {
    pub result: JsVal,
    pub logs: Vec<String>,
    pub persisted: Option<PersistedInfo>,
}

fn token_display(token: &JsVal) -> String {
    let sym = prop(token, "symbol");
    if sym.js_truthy() {
        return sym.js_to_string();
    }
    let tok = prop(token, "token");
    let base = if tok.js_truthy() {
        tok.js_to_string()
    } else {
        String::new()
    };
    js_slice_prefix(&base, 10)
}

fn own_key_count(v: &JsVal) -> Option<usize> {
    if !v.js_truthy() {
        return None;
    }
    match v {
        JsVal::Object(entries) => Some(entries.len()),
        JsVal::Array(a) => Some(a.len()),
        JsVal::String(s) => Some(s.encode_utf16().count()),
        _ => Some(0),
    }
}

/// Pure `_factorSellFilterEvaluate(token, strategy, factors, nowTs)` emulation.
#[allow(clippy::too_many_arguments)]
pub fn engine_factor_sell_filter_evaluate(
    cfg: Option<&JsVal>,
    active_by_id: Option<&JsVal>,
    policy_by_id: Option<&JsVal>,
    token: &JsVal,
    strategy: &JsVal,
    factors: &JsVal,
    now_ts: f64,
    experiment_id: &str,
    log_seen: &mut IndexMap<String, String>,
) -> EngineEvalOutcome {
    let detection = strategy.js_truthy()
        && matches!(prop(strategy, "sellKind"), JsVal::String(ref s) if s == "detection");
    let cfg_present = match cfg {
        Some(v) => v.js_truthy(),
        None => false,
    };
    if !cfg_present && !detection {
        return EngineEvalOutcome {
            result: JsVal::object_pairs([
                ("blocked", JsVal::Bool(false)),
                ("rule", JsVal::Null),
                ("info", JsVal::Null),
            ]),
            logs: Vec::new(),
            persisted: None,
        };
    }
    let res = judge_sell_gate_layer(cfg, Some(factors), Some(strategy), active_by_id, policy_by_id);
    let res_val = res.to_jsval();
    let token_key = str_of(&prop(token, "token"));
    let leg_key = str_of(&prop(strategy, "id"));
    let key = format!("{}|{}", token_key, leg_key);
    if !res.blocked {
        log_seen.shift_remove(&key);
        return EngineEvalOutcome {
            result: res_val,
            logs: Vec::new(),
            persisted: None,
        };
    }
    let rule_s = res.rule.unwrap_or("");
    if log_seen.get(&key).map(|s| s.as_str()) == Some(rule_s) {
        return EngineEvalOutcome {
            result: res_val,
            logs: Vec::new(),
            persisted: None,
        };
    }
    log_seen.insert(key, rule_s.to_string());

    let gate_layer_v = prop(&res_val, "gateLayer");
    let mut wz_row_value: Option<String> = None;
    if rule_s == "weak_zhuang" && gate_layer_v.js_truthy() {
        let rows = prop(&gate_layer_v, "rows");
        if let JsVal::Array(items) = rows {
            for r in items.iter() {
                if matches!(prop(r, "id"), JsVal::String(ref s) if s == "weak_zhuang") {
                    wz_row_value = Some(str_of(&prop(r, "value")));
                    break;
                }
            }
        }
    }
    let mut logs: Vec<String> = Vec::new();
    let msg = if let Some(v) = wz_row_value {
        format!(
            "🛡 弱庄检测腿未通过通过门（weak_zhuang）| {} 腿={} | {}——未检出弱庄 / 已变热=拦截留痕持有",
            token_display(token),
            str_of(&prop(strategy, "name")),
            v
        )
    } else {
        let info_v = prop(&res_val, "info");
        let info = if info_v.js_truthy() {
            info_v
        } else {
            JsVal::object()
        };
        let recovery_line = if rule_s == "recovery_hold" {
            format!(
                "（T185 低位回涨=买点不卖：peak={}≥{} ∧ curVs={}≤{} ∧ chg5={}>{}——放行=证据缺席/非低位/未回涨）",
                str_of(&prop(&info, "peakProfitPct")),
                str_of(&prop(&info, "recoveryMinPeakProfitPct")),
                str_of(&prop(&info, "currentVsLaunchPct")),
                str_of(&prop(&info, "recoveryMaxLaunchPct")),
                str_of(&prop(&info, "chg5Pct")),
                str_of(&prop(&info, "recoveryMinChg5Pct"))
            )
        } else {
            let rec_on = prop(&info, "recoveryHoldEnabled").js_truthy();
            let rec_seg = if rec_on {
                format!(
                    " [recoveryHold peak={} curVs={} chg5={} 未中]",
                    str_of(&prop(&info, "peakProfitPct")),
                    str_of(&prop(&info, "currentVsLaunchPct")),
                    str_of(&prop(&info, "chg5Pct"))
                )
            } else {
                String::new()
            };
            let smart_seg = if prop(&info, "smartHoldEnabled").js_truthy() {
                format!(
                    " ∨ 聪明钱 {}s 内大买 ∧ 卖出 <{}",
                    str_of(&prop(&info, "smartMaxSinceBuySec")),
                    str_of(&prop(&info, "smartSellReleaseBnb"))
                )
            } else {
                String::new()
            };
            format!(
                "{}（HOLD=famous {}s 内大买 ∧ 60s 卖出 <{} ∧ pp≥{}{}——放行=出窗/撤退达线/跌破保护域）",
                rec_seg,
                str_of(&prop(&info, "maxSinceBuySec")),
                str_of(&prop(&info, "sellReleaseBnb")),
                str_of(&prop(&info, "minProfitPct")),
                smart_seg
            )
        };
        format!(
            "🛡 因子卖出过滤拦截（{}）| {} 腿={} | pp={} sinceLastFamousBigBuySec={} recentFamousSellBnb={} sinceLastSmartBigBuySec={} recentSmartSellBnb={}{}",
            rule_s,
            token_display(token),
            str_of(&prop(strategy, "name")),
            str_of(&prop(&info, "profitPercent")),
            str_of(&prop(&info, "sinceLastFamousBigBuySec")),
            str_of(&prop(&info, "recentFamousSellBnb")),
            str_of(&prop(&info, "sinceLastSmartBigBuySec")),
            str_of(&prop(&info, "recentSmartSellBnb")),
            recovery_line
        )
    };
    logs.push(format!("{} SellEval {}", experiment_id, msg));

    let info_v = prop(&res_val, "info");
    let info_key_count = own_key_count(&info_v);
    let persisted = PersistedInfo {
        token: prop(token, "token"),
        leg: prop(strategy, "id"),
        rule: JsVal::String(rule_s.to_string()),
        now_ts,
        has_gate_layer: prop(&res_val, "gateLayer").js_truthy(),
        has_point_type: prop(&res_val, "pointType").js_truthy(),
        info_key_count,
    };
    EngineEvalOutcome {
        result: res_val,
        logs,
        persisted: Some(persisted),
    }
}

// ───────────────────────── _persistFactorSellFilterSignal shape ─────────────────────────

pub struct BlockedSignalShape {
    pub experiment_id: JsVal,
    pub token_address: JsVal,
    pub token_symbol: JsVal,
    pub reason: String,
    pub metadata: Vec<(String, JsVal)>,
    pub created_at_ms: f64,
}

impl BlockedSignalShape {
    pub fn metadata_keys(&self) -> Vec<String> {
        self.metadata.iter().map(|(k, _)| k.clone()).collect()
    }
    pub fn metadata_jsval(&self) -> JsVal {
        JsVal::object_from(self.metadata.clone())
    }
    pub fn created_at_iso(&self) -> Result<String, JsThrowError> {
        to_iso_string(self.created_at_ms).map_err(|e| JsThrowError::error(e))
    }
    /// Fixture projection matching the persistence harness capture.
    pub fn to_fixture_projection(&self) -> Result<Value, JsThrowError> {
        Ok(jobj(vec![
            ("experimentId", jval(&self.experiment_id)),
            ("tokenAddress", jval(&self.token_address)),
            ("tokenSymbol", jval(&self.token_symbol)),
            ("chain", Value::String("bsc".into())),
            ("signalType", Value::String("SELL".into())),
            ("action", Value::String("sell".into())),
            ("confidence", jnum(0.0)),
            ("reason", Value::String(self.reason.clone())),
            ("metadata", jval(&self.metadata_jsval())),
            (
                "metadataKeys",
                Value::Array(self.metadata_keys().into_iter().map(Value::String).collect()),
            ),
            ("executed", Value::Bool(false)),
            ("createdAtIso", Value::String(self.created_at_iso()?)),
        ]))
    }
}

/// Pure `_persistFactorSellFilterSignal(...)` constructor (no DB; createdAt uses
/// injected `fallback_now_ms` when `now_ts` is non-finite, mirroring Date.now()).
pub fn build_blocked_signal_shape(
    experiment_id: &JsVal,
    token: &JsVal,
    strategy: &JsVal,
    factors: &JsVal,
    res: &JsVal,
    now_ts: &JsVal,
    fallback_now_ms: f64,
) -> BlockedSignalShape {
    let rule = str_of(&prop(res, "rule"));
    let reason = format!("因子卖出过滤拦截（{}）", rule);
    let mut md: Vec<(String, JsVal)> = vec![
        ("execution_status".to_string(), JsVal::str("blocked")),
        (
            "execution_reason".to_string(),
            JsVal::String(reason.clone()),
        ),
        ("factorSellFilter".to_string(), prop(res, "info")),
        (
            "strategyId".to_string(),
            or_null(prop(strategy, "id")),
        ),
        (
            "strategyName".to_string(),
            or_null(prop(strategy, "name")),
        ),
        (
            "price".to_string(),
            {
                let v = prop(factors, "currentPrice");
                if v.is_nullish() { JsVal::Null } else { v }
            },
        ),
        (
            "currentPrice".to_string(),
            {
                let v = prop(factors, "currentPrice");
                if v.is_nullish() { JsVal::Null } else { v }
            },
        ),
        (
            "profitPercent".to_string(),
            {
                let v = prop(factors, "profitPercent");
                if v.is_nullish() { JsVal::Null } else { v }
            },
        ),
    ];
    let stall_ctx = if is_stall_sell_leg(Some(strategy)) {
        stall_trigger_context(Some(factors), Some(strategy)).unwrap_or(JsVal::Null)
    } else {
        JsVal::Null
    };
    if stall_ctx.js_truthy() {
        md.push(("stallClose".to_string(), stall_ctx));
    }
    let pt = prop(res, "pointType");
    if pt.js_truthy() {
        md.push(("sellPointType".to_string(), pt));
    }
    let gl = prop(res, "gateLayer");
    if gl.js_truthy() {
        md.push(("sellGateLayer".to_string(), gl));
    }
    let token_symbol_raw = prop(token, "symbol");
    let token_symbol = if token_symbol_raw.js_truthy() {
        token_symbol_raw
    } else {
        JsVal::Null
    };
    let created_at_ms = match now_ts {
        JsVal::Number(n) if n.is_finite() => *n,
        _ => fallback_now_ms,
    };
    BlockedSignalShape {
        experiment_id: experiment_id.clone(),
        token_address: prop(token, "token"),
        token_symbol,
        reason: format!("🛡 {}", reason),
        metadata: md,
        created_at_ms,
    }
}
