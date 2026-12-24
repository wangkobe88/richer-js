//! `StrategyEngine` — load / normalize / validate / sort / evaluate (spec M1-T2).

use std::sync::Arc;

use crate::condition_evaluator::{
    ConditionEvaluator, ConditionInput, KnownKeys,
};
use crate::error::ConditionError;
use crate::js_value::{FactorKeySet, FactorResults};
use crate::numeric::js_trim;

use super::constants::SELL_DEBOUNCE_KEYS;
use super::error::StrategyError;
use super::leg::{status_summary_to_json, strategy_status_to_json, Strategy};
use super::normalize::{
    normalize_cards, normalize_sell_debounce, normalize_sell_kind, normalize_sell_leg_debounce,
    normalize_signal_gate, Cards, SellKind, SellKindNormalized,
};
use super::priority::sort_permutation_by_priority;
use super::value::{js_lte, JsVal};

/// Optional log sink (stdout/stderr are not part of parity fixtures).
pub trait LogSink {
    fn log(&self, message: &str);
    fn warn(&self, message: &str);
    fn error(&self, message: &str);
}

#[derive(Debug, Default)]
pub struct EvalOptions {
    pub exclude_strategy_ids: Option<Vec<JsVal>>,
}

impl EvalOptions {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_exclude_ids<I, S>(ids: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        Self {
            exclude_strategy_ids: Some(ids.into_iter().map(|s| JsVal::String(s.into())).collect()),
        }
    }
}

pub struct StrategyEngine {
    strategies: Vec<Strategy>,
    evaluator: ConditionEvaluator,
    log_sink: Option<Box<dyn LogSink>>,
}

impl Default for StrategyEngine {
    fn default() -> Self {
        Self::new()
    }
}

impl StrategyEngine {
    pub fn new() -> Self {
        Self {
            strategies: Vec::new(),
            evaluator: ConditionEvaluator::new(),
            log_sink: None,
        }
    }

    /// Constructor convenience path: `new StrategyEngine({ strategies })`
    /// (all three key sets `None` = validation skipped, same as JS).
    pub fn with_strategies(strategy_configs: &[JsVal]) -> Result<Self, StrategyError> {
        let mut engine = Self::new();
        engine.load_strategies(strategy_configs, None, None, None)?;
        Ok(engine)
    }

    /// `new StrategyEngine(config)` with arbitrary JS config value (`config.strategies` truthy → load).
    pub fn from_config(config: &JsVal) -> Result<Self, StrategyError> {
        let mut engine = Self::new();
        let strategies = match config {
            // JS `constructor(config = {})`: `undefined` (and no-arg) uses the `{}`
            // default; `null` is NOT defaulted and throws on `config.strategies`.
            JsVal::Undefined => JsVal::Undefined,
            JsVal::Null => {
                return Err(StrategyError::type_error(
                    "Cannot read properties of null (reading 'strategies')",
                ));
            }
            other => other.prop("strategies"),
        };
        if strategies.js_truthy() {
            engine.load_strategies_value(&strategies, None, None, None)?;
        }
        Ok(engine)
    }

    /// `loadStrategies(strategyConfigs, ...)` with arbitrary JS value input: preserves the
    /// JS `TypeError` when `strategyConfigs` is `null`/`undefined` (reading `.length`),
    /// and the array-like `length` iteration for non-array inputs.
    pub fn load_strategies_value(
        &mut self,
        strategy_configs: &JsVal,
        available_factor_ids: Option<&FactorKeySet>,
        pre_buy_available_factor_ids: Option<&FactorKeySet>,
        gmgn_available_factor_ids: Option<&FactorKeySet>,
    ) -> Result<(), StrategyError> {
        let items: Vec<JsVal> = match strategy_configs {
            JsVal::Array(items) => items.as_ref().clone(),
            JsVal::Null => {
                return Err(StrategyError::type_error(
                    "Cannot read properties of null (reading 'length')",
                ));
            }
            JsVal::Undefined => {
                return Err(StrategyError::type_error(
                    "Cannot read properties of undefined (reading 'length')",
                ));
            }
            other => {
                let len = other.prop("length");
                match len {
                    JsVal::Number(n) if n.is_finite() && n > 0.0 => {
                        let mut v = Vec::new();
                        let count = n as usize;
                        for i in 0..count {
                            v.push(other.prop(&i.to_string()));
                        }
                        v
                    }
                    _ => Vec::new(),
                }
            }
        };
        self.load_strategies(&items, available_factor_ids, pre_buy_available_factor_ids, gmgn_available_factor_ids)
    }

    pub fn with_log_sink(mut self, sink: Box<dyn LogSink>) -> Self {
        self.log_sink = Some(sink);
        self
    }

    pub fn set_log_sink(&mut self, sink: Box<dyn LogSink>) {
        self.log_sink = Some(sink);
    }

    fn log(&self, msg: &str) {
        if let Some(sink) = &self.log_sink {
            sink.log(msg);
        }
    }
    fn warn(&self, msg: &str) {
        if let Some(sink) = &self.log_sink {
            sink.warn(msg);
        }
    }
    fn error_log(&self, msg: &str) {
        if let Some(sink) = &self.log_sink {
            sink.error(msg);
        }
    }

    pub fn evaluator(&self) -> &ConditionEvaluator {
        &self.evaluator
    }

    // ── Load ─────────────────────────────────────────────────────────────

    pub fn load_strategies(
        &mut self,
        strategy_configs: &[JsVal],
        available_factor_ids: Option<&FactorKeySet>,
        pre_buy_available_factor_ids: Option<&FactorKeySet>,
        gmgn_available_factor_ids: Option<&FactorKeySet>,
    ) -> Result<(), StrategyError> {
        self.strategies.clear();
        for (i, config) in strategy_configs.iter().enumerate() {
            let result = self.load_one(i, config, available_factor_ids, pre_buy_available_factor_ids, gmgn_available_factor_ids);
            match result {
                Ok(strategy) => {
                    self.log(&format_loaded_log(&strategy));
                    self.log(&format!("   条件: {}", strategy.condition_text));
                    self.strategies.push(strategy);
                }
                Err(err) => {
                    self.error_log(&format!(
                        "❌ 加载策略失败 [{}]: {}",
                        i,
                        err.message()
                    ));
                    return Err(err);
                }
            }
        }
        // Stable JS priority sort (V8 TimSort comparator semantics)
        let priorities: Vec<JsVal> = self.strategies.iter().map(|s| s.priority.clone()).collect();
        let perm = sort_permutation_by_priority(&priorities);
        let mut slots: Vec<Option<Strategy>> =
            self.strategies.drain(..).map(Some).collect();
        self.strategies = perm
            .into_iter()
            .map(|idx| slots[idx].take().expect("permutation valid"))
            .collect();
        self.log(&format!("📊 加载了 {} 个策略", self.strategies.len()));
        Ok(())
    }

    fn load_one(
        &self,
        i: usize,
        config: &JsVal,
        available_factor_ids: Option<&FactorKeySet>,
        pre_buy_available_factor_ids: Option<&FactorKeySet>,
        gmgn_available_factor_ids: Option<&FactorKeySet>,
    ) -> Result<Strategy, StrategyError> {
        let prop = |key: &str| -> Result<JsVal, StrategyError> { checked_prop(config, key) };
        // 1..5 required fields
        let id = prop("id")?;
        if !id.js_truthy() {
            return Err(StrategyError::error(format!("策略[{}]缺少id", i)));
        }
        let name = prop("name")?;
        if !name.js_truthy() {
            return Err(StrategyError::error(format!("策略[{}]缺少name", i)));
        }
        let action_val = prop("action")?;
        if !action_val.js_truthy() {
            return Err(StrategyError::error(format!("策略[{}]缺少action", i)));
        }
        let condition_val = prop("condition")?;
        if !condition_val.js_truthy() {
            return Err(StrategyError::error(format!("策略[{}]缺少condition", i)));
        }
        let priority = prop("priority")?;
        if matches!(priority, JsVal::Undefined) {
            return Err(StrategyError::error(format!("策略[{}]缺少priority", i)));
        }
        // 6. action value
        let is_buy = matches!(&action_val, JsVal::String(s) if s == "buy");
        let is_sell = matches!(&action_val, JsVal::String(s) if s == "sell");
        if !is_buy && !is_sell {
            return Err(StrategyError::error(format!(
                "策略[{}]的action必须是 'buy' 或 'sell'",
                id.js_to_string()
            )));
        }
        let action = if is_buy { "buy" } else { "sell" };
        let id_str = id.js_to_string();

        // 7. legacy fields
        {
            let mut legacy: Vec<&str> = Vec::new();
            let groups = prop("groups")?;
            if !groups.is_nullish() && !js_trim(&groups.js_to_string()).is_empty() {
                legacy.push("groups");
            }
            let cycle = prop("cycle")?;
            if !cycle.is_nullish() {
                legacy.push("cycle");
            }
            let sell_pct = prop("sellPercentage")?;
            if action == "sell" && !sell_pct.is_nullish() {
                legacy.push("sellPercentage");
            }
            if !legacy.is_empty() {
                return Err(StrategyError::error(format!(
                    "策略[{}] 携带已删除机制的配置字段 {}（groups/cycle=cycle 周期分桶路由 2026-10-15 删除；sellPercentage=比例卖出 2026-10-24 退役）——静默失效会让腿行为偏危险方向，拒绝启动；请删除该字段（sizing 改用 cards 卡牌张数，活跃度维度改用 act* 滑窗因子族）",
                    id_str,
                    legacy.join("/")
                )));
            }
        }

        // 8. parse main condition
        let condition_arc: Arc<crate::ast::Ast> = self
            .evaluator
            .parse_condition_js(&condition_val.to_js_value())?;
        let condition_text = condition_val.as_str().unwrap_or_default().to_string();

        // 9. FA validation on main condition
        if let Some(fa) = available_factor_ids {
            let v = self.evaluator.validate_condition(&condition_arc, fa);
            if !v.valid {
                return Err(StrategyError::error(format!(
                    "策略[{}] condition 引用未知因子: {}——因子名写错会让子句静默失效（比较恒 false / IS NULL 恒 true），拒绝启动",
                    id_str,
                    v.errors.join(", ")
                )));
            }
        }

        // 10. PreBuy fields
        if let Some(pb) = pre_buy_available_factor_ids {
            for field in ["preBuyCheckCondition", "repeatBuyCheckCondition"] {
                let raw = prop(field)?;
                if let JsVal::String(s) = &raw {
                    if !js_trim(s).is_empty() {
                        let ast = self.evaluator.parse_condition(s)?;
                        let v = self.evaluator.validate_condition(&ast, pb);
                        if !v.valid {
                            return Err(StrategyError::error(format!(
                                "策略[{}] {} 引用未知因子: {}——因子名写错会让子句静默失效，拒绝启动",
                                id_str,
                                field,
                                v.errors.join(", ")
                            )));
                        }
                    }
                }
            }
        }

        // 11. FA fields + signalGate.recheckCondition
        if let Some(fa) = available_factor_ids {
            for field in [
                "narrativeCallCondition",
                "narrativePrefetchCondition",
                "narrativeTriggerCondition",
                "cheatCheckCondition",
            ] {
                let raw = prop(field)?;
                if let JsVal::String(s) = &raw {
                    if !js_trim(s).is_empty() {
                        let ast = self.evaluator.parse_condition(s)?;
                        let v = self.evaluator.validate_condition(&ast, fa);
                        if !v.valid {
                            return Err(StrategyError::error(format!(
                                "策略[{}] {} 引用未知因子: {}——因子名写错会让子句静默失效，拒绝启动",
                                id_str,
                                field,
                                v.errors.join(", ")
                            )));
                        }
                    }
                }
            }
            let sg_val = prop("signalGate")?;
            if sg_val.js_truthy() && sg_val.is_object_like() {
                let rc = sg_val.prop("recheckCondition");
                if let JsVal::String(rc_str) = &rc {
                    if !js_trim(rc_str).is_empty() {
                        let ast = self.evaluator.parse_condition(rc_str)?;
                        let v = self.evaluator.validate_condition(&ast, fa);
                        if !v.valid {
                            return Err(StrategyError::error(format!(
                                "策略[{}] signalGate.recheckCondition 引用未知因子: {}——因子名写错会让重判条件静默恒假（永不重检），拒绝启动",
                                id_str,
                                v.errors.join(", ")
                            )));
                        }
                    }
                }
            }
        }

        // 12. C84 mutual exclusion
        let trig = prop("narrativeTriggerCondition")?;
        let call = prop("narrativeCallCondition")?;
        if !js_trim(&trig.js_or_empty_string()).is_empty()
            && !js_trim(&call.js_or_empty_string()).is_empty()
        {
            return Err(StrategyError::error(format!(
                "策略[{}] 同时携带 narrativeTriggerCondition 与 narrativeCallCondition（C84 互斥）：前者=触发轮后台分析+单一买条件新链，后者=fire 同步直调旧链，拒绝启动",
                id_str
            )));
        }

        // 13. gmgnCheckCondition
        if let Some(gm) = gmgn_available_factor_ids {
            let raw = prop("gmgnCheckCondition")?;
            if let JsVal::String(s) = &raw {
                if !js_trim(s).is_empty() {
                    let ast = self.evaluator.parse_condition(s)?;
                    let v = self.evaluator.validate_condition(&ast, gm);
                    if !v.valid {
                        return Err(StrategyError::error(format!(
                            "策略[{}] gmgnCheckCondition 引用未知因子: {}——因子名写错会让子句静默失效，拒绝启动",
                            id_str,
                            v.errors.join(", ")
                        )));
                    }
                }
            }
        }

        // 14. buyPhase
        let buy_phase = prop("buyPhase")?;
        if !buy_phase.is_nullish() && !matches!(&buy_phase, JsVal::String(s) if s.is_empty()) {
            if action != "buy" {
                return Err(StrategyError::error(format!(
                    "策略[{}] 非买腿携带 buyPhase（T100 首买/再买路由）：该字段仅买腿可配，拒绝启动",
                    id_str
                )));
            }
            if !matches!(&buy_phase, JsVal::String(s) if s == "first" || s == "repeat") {
                return Err(StrategyError::error(format!(
                    "策略[{}] buyPhase 非法值 \"{}\"（T100）：仅支持 'first' | 'repeat'，拒绝启动",
                    id_str,
                    buy_phase.js_to_string()
                )));
            }
        }

        // 15. cheatCheckCondition only-buy
        let cheat = prop("cheatCheckCondition")?;
        if !js_trim(&cheat.js_or_empty_string()).is_empty() && action != "buy" {
            return Err(StrategyError::error(format!(
                "策略[{}] 非买腿携带 cheatCheckCondition（买信号驱动作弊门条件）：该字段仅买腿可配，拒绝启动",
                id_str
            )));
        }

        // 16. signalGate
        let sg_raw = prop("signalGate")?;
        let sg = normalize_signal_gate(&sg_raw);
        if let Some(e) = &sg.error {
            return Err(StrategyError::error(format!(
                "策略[{}] {}（T117 信号源门链），拒绝启动",
                id_str, e
            )));
        }
        if sg.normalized.is_some() && action != "buy" {
            return Err(StrategyError::error(format!(
                "策略[{}] 非买腿携带 signalGate（T117 信号源门链）：该字段仅买腿可配，拒绝启动",
                id_str
            )));
        }
        if sg.normalized.is_some() {
            let conflict_fields = [
                "narrativeTriggerCondition",
                "narrativeCallCondition",
                "narrativePrefetchCondition",
                "preBuyCheckCondition",
                "repeatBuyCheckCondition",
                "gmgnCheckCondition",
                "cheatCheckCondition",
            ];
            let mut conflicts: Vec<&str> = Vec::new();
            for f in conflict_fields {
                let v = prop(f)?;
                if !js_trim(&v.js_or_empty_string()).is_empty() {
                    conflicts.push(f);
                }
            }
            if !conflicts.is_empty() {
                return Err(StrategyError::error(format!(
                    "策略[{}] signalGate 与 {} 互斥（T117）：signalGate 腿=纯盘面门链（触发→cheat 门→BP 门→执行），旧门字段属旧链路（fire 后中段消费），并存=两套门并发行为未定义，拒绝启动",
                    id_str,
                    conflicts.join("/")
                )));
            }
        }

        // 17. sell-leg debounce
        let sell_leg_debounce = if action == "sell" {
            let sld = normalize_sell_leg_debounce(config);
            if let Some(e) = &sld.error {
                return Err(StrategyError::error(format!(
                    "策略[{}] {}（T109/T263 卖腿去抖），拒绝启动",
                    id_str, e
                )));
            }
            Some(sld)
        } else {
            let sd = normalize_sell_debounce(&prop("sellDebounce")?);
            if let Some(e) = &sd.error {
                return Err(StrategyError::error(format!(
                    "策略[{}] {}（T109 卖腿确认去抖段），拒绝启动",
                    id_str, e
                )));
            }
            if sd.normalized.is_some() {
                return Err(StrategyError::error(format!(
                    "策略[{}] 非卖腿携带 sellDebounce（T109/T263 卖腿去抖）：该字段仅卖腿可配，拒绝启动",
                    id_str
                )));
            }
            None
        };

        // 18. factorSellFilter retired
        let fsf = prop("factorSellFilter")?;
        if !matches!(fsf, JsVal::Undefined | JsVal::Null) {
            return Err(StrategyError::error(format!(
                "策略[{}] 携带已退役字段 factorSellFilter（T157b 全腿化：卖出过滤=实验级 fourmemeWs.factorSellFilter 配置全腿生效，管辖臂清单在模块 arms 内圈定，不逐腿标记），拒绝启动",
                id_str
            )));
        }

        // 19. sellKind / passGate
        let sell_kind_norm = normalize_sell_kind(config, action);
        if let Some(e) = &sell_kind_norm.error {
            return Err(StrategyError::error(format!(
                "策略[{}] {}（T29X 卖出信号二分类），拒绝启动",
                id_str, e
            )));
        }

        // 20. build Strategy
        let truthy_or_null = |v: JsVal| -> JsVal {
            if v.js_truthy() {
                v
            } else {
                JsVal::Null
            }
        };
        let description = {
            let d = prop("description")?;
            if d.js_truthy() {
                d
            } else {
                JsVal::String(String::new())
            }
        };
        let enabled = match prop("enabled")? {
            JsVal::Bool(false) => JsVal::Bool(false),
            _ => JsVal::Bool(true),
        };
        let cumulative_loss_lock_pct = match prop("cumulativeLossLockPct")? {
            v @ JsVal::Number(_) => v,
            _ => JsVal::Null,
        };
        let cooldown_sec = {
            let n = prop("cooldownSec")?.js_to_number();
            if n.is_finite() && n > 0.0 {
                Some(n)
            } else {
                None
            }
        };
        let stalled_scan_after_sec = {
            let n = prop("stalledScanAfterSec")?.js_to_number();
            if n.is_finite() && n > 0.0 {
                Some(n)
            } else {
                None
            }
        };
        let cards = normalize_cards(&prop("cards")?, action);
        let (sell_kind, pass_gate) = match sell_kind_norm.normalized {
            Some(SellKindNormalized {
                sell_kind,
                pass_gate,
            }) => (sell_kind, pass_gate),
            None => (SellKind::Proactive, None),
        };
        let (bypass_debounce, sell_debounce, sell_debounce_by_type) = match sell_leg_debounce {
            Some(sld) => {
                if sld.bypass {
                    (true, None, None)
                } else {
                    (false, sld.params, sld.by_type)
                }
            }
            None => (false, None, None),
        };

        let signal_gate_norm = sg.normalized;
        Ok(Strategy {
            id,
            name,
            description,
            action: action_val,
            priority,
            condition: condition_arc,
            condition_text,
            enabled,
            max_executions: truthy_or_null(prop("maxExecutions")?),
            buy_phase: truthy_or_null(buy_phase),
            pre_buy_check_condition: truthy_or_null(prop("preBuyCheckCondition")?),
            repeat_buy_check_condition: truthy_or_null(prop("repeatBuyCheckCondition")?),
            gmgn_check_condition: truthy_or_null(prop("gmgnCheckCondition")?),
            cheat_check_condition: truthy_or_null(cheat),
            signal_gate: signal_gate_norm,
            narrative_call_condition: truthy_or_null(call),
            narrative_prefetch_condition: truthy_or_null(prop("narrativePrefetchCondition")?),
            narrative_trigger_condition: truthy_or_null(trig),
            bypass_debounce,
            sell_debounce,
            sell_debounce_by_type,
            lock_token_after_sell: prop("lockTokenAfterSell")?.js_truthy(),
            cumulative_loss_lock_pct,
            cards,
            cooldown_sec,
            stalled_scan_after_sec,
            sell_kind,
            pass_gate,
        })
    }

    // ── Evaluate ─────────────────────────────────────────────────────────

    /// `_isStrategyEligible` — shared by `evaluate` / `mayTrigger`.
    pub fn is_strategy_eligible(
        &self,
        strategy: &Strategy,
        token_data: Option<&JsVal>,
        timestamp: f64,
        action_filter: Option<&str>,
        exclude_ids: Option<&[JsVal]>,
    ) -> bool {
        // 1. actionFilter (truthy check)
        if let Some(af) = action_filter {
            if !af.is_empty() {
                let strategy_action = strategy.action.as_str().unwrap_or_default();
                if strategy_action != af {
                    return false;
                }
            }
        }
        // 2. excludeStrategyIds.has(strategy.id)
        if let Some(ids) = exclude_ids {
            if ids.iter().any(|x| x.js_strict_eq(&strategy.id)) {
                return false;
            }
        }
        // 3. enabled
        if !strategy.is_enabled() {
            return false;
        }
        // 4. buyPhase
        if !strategy.buy_phase.is_nullish() {
            let completed_pairs = token_data
                .filter(|td| td.js_truthy())
                .and_then(|td| td.prop("completedPairs").as_array().map(|a| a.len()))
                .unwrap_or(0);
            let phase = strategy.buy_phase.as_str().unwrap_or_default();
            if phase == "first" && completed_pairs > 0 {
                return false;
            }
            if phase == "repeat" && completed_pairs == 0 {
                return false;
            }
        }
        let token_data_opt = token_data.filter(|td| td.js_truthy());
        // 5. maxExecutions
        if strategy.max_executions.js_truthy() {
            if let Some(td) = token_data_opt {
                let execs = td.prop("strategyExecutions");
                if execs.js_truthy() {
                    let execution = execs.prop(&strategy.id.js_to_string());
                    if execution.js_truthy()
                        && js_lte(&strategy.max_executions, &execution.prop("count"))
                    {
                        return false;
                    }
                }
            }
        }
        // 6. cooldownSec
        if let Some(cooldown_sec) = strategy.cooldown_sec {
            if let Some(td) = token_data_opt {
                let execs = td.prop("strategyExecutions");
                if execs.js_truthy() {
                    let execution = execs.prop(&strategy.id.js_to_string());
                    if execution.js_truthy() {
                        let last = execution.prop("lastExecuted");
                        if !last.is_nullish() {
                            let diff = timestamp - last.js_to_number();
                            if diff < cooldown_sec * 1000.0 {
                                return false;
                            }
                        }
                    }
                }
            }
        }
        true
    }

    /// `evaluate(factorResults, tokenAddress, timestamp, tokenData, actionFilter, opts)`.
    pub fn evaluate<'a>(
        &'a self,
        factor_results: &FactorResults,
        timestamp: f64,
        token_data: Option<&JsVal>,
        action_filter: Option<&str>,
        opts: Option<&EvalOptions>,
    ) -> Result<Option<&'a Strategy>, ConditionError> {
        let exclude_ids = opts.and_then(|o| o.exclude_strategy_ids.as_deref());
        let mut triggered: Option<&'a Strategy> = None;
        for strategy in &self.strategies {
            if !self.is_strategy_eligible(
                strategy,
                token_data,
                timestamp,
                action_filter,
                exclude_ids,
            ) {
                continue;
            }
            let met = self
                .evaluator
                .evaluate_ast(strategy.condition.as_ref(), factor_results)?;
            if met && triggered.is_none() {
                triggered = Some(strategy);
            }
        }
        Ok(triggered)
    }

    /// `mayTrigger(...)` — Kleene three-valued pre-screen; errors catch -> true (safe side).
    pub fn may_trigger(
        &self,
        factor_results: &FactorResults,
        timestamp: f64,
        token_data: Option<&JsVal>,
        action_filter: Option<&str>,
        opts: Option<&EvalOptions>,
        known_keys: KnownKeys<'_>,
    ) -> bool {
        let exclude_ids = opts.and_then(|o| o.exclude_strategy_ids.as_deref());
        for strategy in &self.strategies {
            if !self.is_strategy_eligible(
                strategy,
                token_data,
                timestamp,
                action_filter,
                exclude_ids,
            ) {
                continue;
            }
            match self
                .evaluator
                .evaluate_tri_arc(&strategy.condition, factor_results, known_keys)
            {
                Ok(res) => {
                    if res != Some(false) {
                        return true;
                    }
                }
                Err(_) => return true,
            }
        }
        false
    }

    /// `evaluateCondition(condition, factorResults)` — any error -> warn + false (fail-closed).
    pub fn evaluate_condition(
        &self,
        condition: ConditionInput<'_>,
        factor_results: &FactorResults,
    ) -> bool {
        match self.evaluator.evaluate(condition, factor_results) {
            Ok(b) => b,
            Err(error) => {
                let cond_display = match condition {
                    ConditionInput::Str(s) => s.to_string(),
                    ConditionInput::Ast(_) => "[object Object]".to_string(),
                };
                self.warn(&format!(
                    "[StrategyEngine] 条件表达式评估失败(fail-closed): {} - {}",
                    cond_display,
                    error.message()
                ));
                false
            }
        }
    }

    // ── Getters / state ──────────────────────────────────────────────────

    /// `getStrategy(strategyId)` — strict equality; missing → None (JS `undefined`, NOT null).
    pub fn get_strategy(&self, strategy_id: &JsVal) -> Option<&Strategy> {
        self.strategies
            .iter()
            .find(|s| s.id.js_strict_eq(strategy_id))
    }

    pub fn get_strategy_by_id(&self, strategy_id: &str) -> Option<&Strategy> {
        self.get_strategy(&JsVal::String(strategy_id.to_string()))
    }

    /// `getAllStrategies()` — shallow copy of the array (elements shared).
    pub fn get_all_strategies(&self) -> Vec<&Strategy> {
        self.strategies.iter().collect()
    }

    pub fn strategies(&self) -> &[Strategy] {
        &self.strategies
    }

    /// `setStrategyEnabled(id, enabled)` — writes `enabled` unchanged (no boolean coercion).
    pub fn set_strategy_enabled(&mut self, strategy_id: &JsVal, enabled: JsVal) -> bool {
        let found = self
            .strategies
            .iter_mut()
            .find(|s| s.id.js_strict_eq(strategy_id));
        if let Some(strategy) = found {
            strategy.enabled = enabled;
            let label = if strategy.is_enabled() { "启用" } else { "禁用" };
            let name_text = strategy.name.js_to_string();
            self.log(&format!("{}策略: {}", label, name_text));
            return true;
        }
        false
    }

    pub fn set_strategy_enabled_bool(&mut self, strategy_id: &str, enabled: bool) -> bool {
        self.set_strategy_enabled(
            &JsVal::String(strategy_id.to_string()),
            JsVal::Bool(enabled),
        )
    }

    /// `getStrategyStatus(id, ...)` — 5 keys or `None` (= JS null). `tokenAddress`/`timestamp`
    /// are unused in JS and intentionally omitted from the Rust signature.
    pub fn get_strategy_status(&self, strategy_id: &JsVal) -> Option<JsVal> {
        self.get_strategy(strategy_id)
            .map(strategy_status_to_json)
    }

    /// `getAllStrategiesStatus(...)` — for each strategy calls `getStrategyStatus(s.id)`
    /// (duplicate ids degrade to the first matching strategy, faithful to JS).
    pub fn get_all_strategies_status(&self) -> Vec<JsVal> {
        self.strategies
            .iter()
            .map(|s| {
                self.get_strategy_status(&s.id)
                    .unwrap_or(JsVal::Null)
            })
            .collect()
    }

    pub fn get_strategy_count(&self) -> usize {
        self.strategies.len()
    }

    /// `getStatusSummary()`.
    pub fn get_status_summary(&self) -> JsVal {
        status_summary_to_json(&self.strategies)
    }
}

fn checked_prop(config: &JsVal, key: &str) -> Result<JsVal, StrategyError> {
    match config {
        JsVal::Null => Err(StrategyError::type_error(format!(
            "Cannot read properties of null (reading '{}')",
            key
        ))),
        JsVal::Undefined => Err(StrategyError::type_error(format!(
            "Cannot read properties of undefined (reading '{}')",
            key
        ))),
        other => Ok(other.prop(key)),
    }
}

fn format_loaded_log(s: &Strategy) -> String {
    let enabled_text = if s.is_enabled() { "启用" } else { "禁用" };
    let action_text = if s.is_buy() { "买入" } else { "卖出" };
    let max_exec_text = if s.max_executions.js_truthy() {
        format!(" ×{}", s.max_executions.js_to_string())
    } else {
        String::new()
    };
    let cards_text = match &s.cards {
        Cards::Null => String::new(),
        Cards::All => " | 全清卡".to_string(),
        Cards::Number(n) => format!(" | {}卡", crate::numeric::js_number_to_string(*n)),
    };
    let cooldown_text = match s.cooldown_sec {
        Some(n) => format!(" | 冷却{}s", crate::numeric::js_number_to_string(n)),
        None => String::new(),
    };
    let sd_text = if !s.is_sell() {
        String::new()
    } else if s.bypass_debounce {
        " | 去抖=立即卖".to_string()
    } else if let Some(p) = &s.sell_debounce {
        format!(
            " | 去抖=确认窗(冻结{}ms/证据{}tick/上限{}ms)",
            crate::numeric::js_number_to_string(p.debounce_ms),
            crate::numeric::js_number_to_string(p.min_ticks),
            crate::numeric::js_number_to_string(p.max_wait_ms)
        )
    } else {
        String::new()
    };
    let _ = SELL_DEBOUNCE_KEYS;
    format!(
        "✅ [{}] {}: {}{} | 优先级:{}",
        enabled_text,
        s.name.js_to_string(),
        action_text,
        max_exec_text,
        s.priority.js_to_string()
    ) + &format!("{}{}{}", cards_text, cooldown_text, sd_text)
}
