//! `_resolveStrategyPack` / `_buildStrategyConfig` pure implementation
//! (AbstractTradingEngine.js L472-726) with injected pack row + clock.

use crate::js_value::FactorKeySet;

use super::constants::{
    FactorKeySets, SELL_POINT_TYPE_VERSION,
};
use super::error::StrategyError;
use super::gate0::assert_gate0_jev_modules_allowed;
use super::module_registry::{resolve_modules, ModuleVersionProvider};
use super::normalize::{normalize_sell_kind, normalize_sell_leg_debounce};
use super::point_type::{
    active_lookup, assert_leg_point_type_bindings_for, assert_point_types_valid_for,
    effective_point_type_active_for, is_premise_fail_leg, point_type_ids_for, point_types,
    resolve_engine_premise_for, resolve_point_type_card_quota_for, resolve_point_type_override_for,
    resolve_premise_leg_ids, NormalizedPremise, PointTypeEntry, PremiseLegIds,
};
use super::sell_point_type::{
    effective_sell_point_type_active, resolve_sell_point_type_override,
    resolve_sell_point_type_policy_override,
};
use super::value::{map_get, JsVal, OrderedMap};

#[derive(Debug, Clone)]
pub struct PackRow {
    pub id: JsVal,
    pub name: JsVal,
    pub version: JsVal,
    pub definition: JsVal,
}

#[derive(Debug, Clone)]
pub struct PackResolveDeps {
    pub pack_row: Option<PackRow>,
    /// DB lookup error message (`error?.message || '未找到'` fallback when empty).
    pub pack_error: Option<String>,
    pub module_versions: ModuleVersionProvider,
    pub fa_keys: FactorKeySet,
    pub resolved_at: String,
}

impl PackResolveDeps {
    pub fn new(pack_row: Option<PackRow>, resolved_at: impl Into<String>) -> Self {
        Self {
            pack_row,
            pack_error: None,
            module_versions: ModuleVersionProvider::baseline(),
            fa_keys: FactorKeySets::baseline().fa,
            resolved_at: resolved_at.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ResolvedStrategyPack {
    pub early_return: bool,
    pub experiment_id: JsVal,
    pub strategy_definition: Option<JsVal>,
    pub strategy_resolved: Option<JsVal>,
    pub point_type_active_by_id: Option<OrderedMap>,
    pub point_type_disabled_legs: Vec<JsVal>,
    pub point_type_card_quota: Option<OrderedMap>,
    pub premise_enabled: bool,
    pub premise_by_type: Vec<(String, NormalizedPremise)>,
    pub premise_leg_ids: PremiseLegIds,
    pub premise_fail_exit_active: bool,
    pub sell_point_type_active_by_id: OrderedMap,
    pub sell_point_type_policy_by_id: Option<OrderedMap>,
    pub sell_point_type_override: Option<OrderedMap>,
}

fn js_no_strategy_error(experiment_id: &JsVal) -> StrategyError {
    StrategyError::error(format!(
        "实验 {} 没有配置交易策略。请在实验配置中设置顶层 config.strategyId（策略库交易策略包）。",
        experiment_id.js_to_string()
    ))
}

/// Pure `_resolveStrategyPack` (no DB; pack row + timestamp + module provider injected).
pub fn resolve_strategy_pack(
    cfg_in: &JsVal,
    experiment_id: &JsVal,
    deps: &PackResolveDeps,
) -> Result<ResolvedStrategyPack, StrategyError> {
    resolve_strategy_pack_with_registry(cfg_in, experiment_id, deps, None)
}

/// Injectable-registry form of `resolve_strategy_pack` (test/experiment
/// parameterization seam; `None` = embedded production registry `point_types()`).
pub fn resolve_strategy_pack_with_registry(
    cfg_in: &JsVal,
    experiment_id: &JsVal,
    deps: &PackResolveDeps,
    point_type_registry: Option<&[PointTypeEntry]>,
) -> Result<ResolvedStrategyPack, StrategyError> {
    let cfg = if cfg_in.js_truthy() {
        cfg_in.clone()
    } else {
        JsVal::object()
    };
    let registry: &[PointTypeEntry] = match point_type_registry {
        Some(r) => r,
        None => point_types(),
    };
    let known_type_ids = point_type_ids_for(registry);

    // 1. Sell point type override resolution (before strategyId branches).
    let cfg_sell_pt = cfg.prop("sellPointTypes");
    let sell_override = resolve_sell_point_type_override(&cfg_sell_pt)
        .map_err(StrategyError::error)?;
    let sell_active = effective_sell_point_type_active(sell_override.as_ref());
    let policy_input = if cfg_sell_pt.is_nullish() {
        JsVal::Undefined
    } else {
        cfg_sell_pt.prop("policy")
    };
    let sell_policy = resolve_sell_point_type_policy_override(&policy_input)
        .map_err(StrategyError::error)?;
    let sell_audit_active: Vec<JsVal> = sell_active
        .entries()
        .iter()
        .filter(|(_, v)| matches!(v, JsVal::Bool(true)))
        .map(|(k, _)| JsVal::String(k.clone()))
        .collect();
    let sell_audit_inactive: Vec<JsVal> = sell_active
        .entries()
        .iter()
        .filter(|(_, v)| matches!(v, JsVal::Bool(false)))
        .map(|(k, _)| JsVal::String(k.clone()))
        .collect();
    let sell_audit = JsVal::object_from(vec![
        (
            "version".into(),
            JsVal::String(SELL_POINT_TYPE_VERSION.to_string()),
        ),
        (
            "source".into(),
            JsVal::String(
                if sell_override.is_some() {
                    "experiment"
                } else {
                    "registry"
                }
                .to_string(),
            ),
        ),
        ("active".into(), JsVal::array(sell_audit_active)),
        ("inactive".into(), JsVal::array(sell_audit_inactive)),
        (
            "policyOverride".into(),
            match &sell_policy {
                Some(p) => p.to_js_val(),
                None => JsVal::Null,
            },
        ),
    ]);

    let mut state = ResolvedStrategyPack {
        early_return: false,
        experiment_id: experiment_id.clone(),
        strategy_definition: None,
        strategy_resolved: None,
        point_type_active_by_id: None,
        point_type_disabled_legs: Vec::new(),
        point_type_card_quota: None,
        premise_enabled: false,
        premise_by_type: Vec::new(),
        premise_leg_ids: PremiseLegIds::default(),
        premise_fail_exit_active: false,
        sell_point_type_active_by_id: sell_active,
        sell_point_type_policy_by_id: sell_policy,
        sell_point_type_override: sell_override,
    };

    // 3. Legacy embedded legs vs missing strategyId.
    let strategies_config = cfg.prop("strategiesConfig");
    let legacy_legs = strategies_config.js_truthy()
        && (strategies_config.prop("buyStrategies").as_array().is_some()
            || strategies_config.prop("sellStrategies").as_array().is_some());
    let strategy_id = cfg.prop("strategyId");
    if !strategy_id.js_truthy() {
        if legacy_legs {
            return Err(StrategyError::error(format!(
                "[T202] 实验 {} 携带旧内嵌策略腿（strategiesConfig.buy/sellStrategies）——已不前向兼容。请在策略库建/选交易策略包，并把实验 config 换为顶层 strategyId（克隆脚本 clone-experiment.cjs --pack <包名> 可转换；存量实验行不迁移不删除）",
                experiment_id.js_to_string()
            )));
        }
        state.early_return = true;
        return Ok(state);
    }

    // 4. Pack lookup.
    if deps.pack_error.is_some() || deps.pack_row.is_none() {
        let msg = deps
            .pack_error
            .as_deref()
            .filter(|s| !s.is_empty())
            .unwrap_or("未找到");
        return Err(StrategyError::error(format!(
            "[T202] 策略包解析失败（strategyId={}）: {}",
            strategy_id.js_to_string(),
            msg
        )));
    }
    let row = deps.pack_row.as_ref().unwrap();
    let def = row.definition.clone();

    // 5. Minimal definition shape.
    let buy_legs = def.prop("buyLegs");
    let sell_legs = def.prop("sellLegs");
    let def_ok = def.js_truthy()
        && def.is_object_like()
        && buy_legs.as_array().map(|a| !a.is_empty()).unwrap_or(false)
        && sell_legs.as_array().map(|a| !a.is_empty()).unwrap_or(false);
    if !def_ok {
        return Err(StrategyError::error(format!(
            "[T202] 策略包 {} definition 非法（buyLegs/sellLegs 须为非空数组）",
            row.name.js_to_string()
        )));
    }

    // 6. resolveModules
    let modules_val = def.prop("modules");
    let modules_resolved = resolve_modules(&modules_val, &deps.module_versions)
        .map_err(StrategyError::error)?;

    // 7. assertPointTypesValid when pointType module enabled.
    let point_type_module_on =
        modules_val.js_truthy() && modules_val.prop("pointType").js_truthy();
    if point_type_module_on {
        assert_point_types_valid_for(registry, &deps.fa_keys).map_err(StrategyError::error)?;
    }

    // 8. T242 pointType activation.
    let cfg_point_types = cfg.prop("pointTypes");
    if !cfg_point_types.is_nullish() && !point_type_module_on {
        return Err(StrategyError::error(
            "[pointType] 实验 config.pointTypes 在场但策略包未启用 modules.pointType——点位类型激活覆盖无消费点，拒启（请换用启用 pointType 的策略包或删除该段）",
        ));
    }
    let leg_bindings = assert_leg_point_type_bindings_for(
        &buy_legs,
        point_type_module_on,
        &known_type_ids,
    )
    .map_err(StrategyError::error)?;
    let mut point_type_audit: Option<JsVal> = None;
    if point_type_module_on {
        let override_map = resolve_point_type_override_for(&cfg_point_types, &known_type_ids)
            .map_err(StrategyError::error)?;
        let active = effective_point_type_active_for(registry, override_map.as_ref());
        let card_quota = resolve_point_type_card_quota_for(&cfg_point_types, &known_type_ids)
            .map_err(StrategyError::error)?;
        let disabled: Vec<JsVal> = leg_bindings
            .iter()
            .filter(|b| active_lookup(&active, &b.point_type) == Some(false))
            .map(|b| b.priority.clone())
            .collect();
        let buy_arr = buy_legs.as_array().unwrap_or(&[]);
        let all_disabled = buy_arr.iter().all(|leg| {
            let pt = leg.prop("pointType");
            pt.js_truthy() && active_lookup(&active, &pt.js_to_string()) == Some(false)
        });
        if all_disabled {
            let disabled_str = disabled
                .iter()
                .map(|v| v.js_to_string())
                .collect::<Vec<_>>()
                .join("/P");
            return Err(StrategyError::error(format!(
                "[pointType] 实验 {} 的点位类型激活覆盖使买腿清空（专属腿 P{} 全部停用）——永不触发，拒启",
                experiment_id.js_to_string(),
                disabled_str
            )));
        }
        let active_ids: Vec<JsVal> = active
            .entries()
            .iter()
            .filter(|(_, v)| matches!(v, JsVal::Bool(true)))
            .map(|(k, _)| JsVal::String(k.clone()))
            .collect();
        let inactive_ids: Vec<JsVal> = active
            .entries()
            .iter()
            .filter(|(_, v)| matches!(v, JsVal::Bool(false)))
            .map(|(k, _)| JsVal::String(k.clone()))
            .collect();
        let audit = JsVal::object_from(vec![
            (
                "source".into(),
                JsVal::String(
                    if override_map.is_some() {
                        "experiment"
                    } else {
                        "registry"
                    }
                    .to_string(),
                ),
            ),
            ("active".into(), JsVal::array(active_ids)),
            ("inactive".into(), JsVal::array(inactive_ids)),
            ("disabledLegs".into(), JsVal::array(disabled.clone())),
            (
                "cardQuota".into(),
                match &card_quota {
                    Some(q) => q.to_js_val(),
                    None => JsVal::Null,
                },
            ),
        ]);
        point_type_audit = Some(audit);
        state.point_type_active_by_id = Some(active);
        state.point_type_disabled_legs = disabled;
        state.point_type_card_quota = card_quota;
    }

    // 9. Premise resolution.
    state.premise_fail_exit_active = sell_legs
        .as_array()
        .map(|arr| arr.iter().any(is_premise_fail_leg))
        .unwrap_or(false);
    if point_type_module_on {
        let active_opt = state.point_type_active_by_id.as_ref();
        let (enabled, by_type) = resolve_engine_premise_for(registry, active_opt, &buy_legs)
            .map_err(StrategyError::error)?;
        if enabled {
            let leg_ids = resolve_premise_leg_ids(&buy_legs, active_opt, &by_type);
            state.premise_leg_ids = leg_ids;
            state.premise_by_type = by_type;
            state.premise_enabled = true;
        } else {
            state.premise_by_type = by_type;
            state.premise_enabled = false;
        }
    }

    // 10. stallClose retired
    if def.prop("stallClose").js_truthy() {
        return Err(StrategyError::error(format!(
            "[T233] 策略包 {} v{} 携带已退役段 stallClose——断流卖出已腿化（stall 签名卖腿 condition 含 idleSecSinceLastSubstantialTick）。请将包升级为 stall 卖腿形态（deploy-trading-strategy.cjs 最新版产物）",
            row.name.js_to_string(),
            row.version.js_to_string()
        )));
    }

    // 11. T263 sell-leg debounce whole-pack defence
    {
        let arr = sell_legs.as_array().unwrap_or(&[]);
        let mut bad: Vec<String> = Vec::new();
        for (i, leg) in arr.iter().enumerate() {
            let leg_check = if leg.js_truthy() {
                leg.clone()
            } else {
                JsVal::object()
            };
            let r = normalize_sell_leg_debounce(&leg_check);
            if let Some(err) = r.error {
                let id_suffix = if leg.js_truthy() {
                    let id = leg.prop("id");
                    if id.js_truthy() {
                        format!("({})", id.js_to_string())
                    } else {
                        String::new()
                    }
                } else {
                    String::new()
                };
                bad.push(format!("卖腿[{}]{} {}", i, id_suffix, err));
            }
        }
        if !bad.is_empty() {
            return Err(StrategyError::error(format!(
                "[T263] 策略包 {} v{} 有 {}/{} 条卖腿未按新口径配置去抖（卖腿去抖是卖出策略的一部分，无引擎级缺省）——拒绝启动：\n  {}\n（存量包可用 scripts/migrate-sell-debounce-legs.cjs 补齐，或在策略库页逐腿配置）",
                row.name.js_to_string(),
                row.version.js_to_string(),
                bad.len(),
                arr.len(),
                bad.join("\n  ")
            )));
        }
    }

    // 12. T29X sellKind whole-pack defence
    {
        let arr = sell_legs.as_array().unwrap_or(&[]);
        let mut bad: Vec<String> = Vec::new();
        for (i, leg) in arr.iter().enumerate() {
            let leg_check = if leg.js_truthy() {
                leg.clone()
            } else {
                JsVal::object()
            };
            let r = normalize_sell_kind(&leg_check, "sell");
            if let Some(err) = r.error {
                let id_suffix = if leg.js_truthy() {
                    let id = leg.prop("id");
                    if id.js_truthy() {
                        format!("({})", id.js_to_string())
                    } else {
                        String::new()
                    }
                } else {
                    String::new()
                };
                bad.push(format!("卖腿[{}]{} {}", i, id_suffix, err));
            }
        }
        if !bad.is_empty() {
            return Err(StrategyError::error(format!(
                "[T29X] 策略包 {} v{} 有 {} 条卖腿卖出信号二分类配置非法——拒绝启动：\n  {}",
                row.name.js_to_string(),
                row.version.js_to_string(),
                bad.len(),
                bad.join("\n  ")
            )));
        }
    }

    // 13. Cache + strategyResolved audit.
    let mut resolved_entries: Vec<(String, JsVal)> = vec![
        ("id".into(), row.id.clone()),
        ("name".into(), row.name.clone()),
        ("version".into(), row.version.clone()),
        ("resolvedAt".into(), JsVal::String(deps.resolved_at.clone())),
        ("modules".into(), modules_resolved.to_js_val()),
        (
            "legs".into(),
            JsVal::object_from(vec![
                ("buyLegs".into(), buy_legs.clone()),
                ("sellLegs".into(), sell_legs.clone()),
            ]),
        ),
    ];
    if let Some(pt) = point_type_audit {
        resolved_entries.push(("pointTypes".into(), pt));
    }
    resolved_entries.push(("sellPointTypes".into(), sell_audit.clone()));
    let strategy_resolved = JsVal::object_from(resolved_entries);

    state.strategy_definition = Some(def);
    state.strategy_resolved = Some(strategy_resolved);
    Ok(state)
}

impl ResolvedStrategyPack {
    /// `_buildStrategyConfig()` — returns `{buyStrategies, sellStrategies}` object.
    pub fn build_strategy_config(&self) -> Result<JsVal, StrategyError> {
        let def = match &self.strategy_definition {
            Some(d) => d,
            None => return Err(js_no_strategy_error(&self.experiment_id)),
        };
        let buy_legs = def.prop("buyLegs");
        let sell_legs = def.prop("sellLegs");
        let buy_out = match &self.point_type_active_by_id {
            None => buy_legs,
            Some(active) => {
                let items = buy_legs.as_array().map(|a| a.to_vec()).unwrap_or_default();
                let filtered: Vec<JsVal> = items
                    .into_iter()
                    .filter(|leg| {
                        let pt = leg.prop("pointType");
                        if !pt.js_truthy() {
                            return true;
                        }
                        let key = pt.js_to_string();
                        !matches!(active.get(&key), Some(JsVal::Bool(false)))
                    })
                    .collect();
                JsVal::array(filtered)
            }
        };
        Ok(JsVal::object_from(vec![
            ("buyStrategies".into(), buy_out),
            ("sellStrategies".into(), sell_legs),
        ]))
    }
}

/// Result of `_buildStrategyConfig` error path when no definition is cached.
pub fn build_strategy_config_without_pack(experiment_id: &JsVal) -> Result<JsVal, StrategyError> {
    Err(js_no_strategy_error(experiment_id))
}

// ── strategyResolved writeback (best-effort) ─────────────────────────────────

#[derive(Debug, Clone)]
pub enum ConfigUpdateOutcome {
    /// `updateConfig` resolved with this JS value (`undefined`/`null`/`{success:true}`...).
    Ok(JsVal),
    /// `updateConfig` threw.
    Err(String),
}

#[derive(Debug, Clone)]
pub struct WritebackOutcome {
    /// Merged config passed to `updateConfig` (`{...cfg, strategyResolved}`, always built
    /// before the update call — faithful to JS even when the update fails/throws).
    pub merged_config: JsVal,
    /// Merged config to keep in memory (`None` = memory not updated).
    pub updated_config: Option<JsVal>,
    pub warning: Option<String>,
}

/// Exact JS writeback semantics (AbstractTradingEngine.js L688-693):
/// only `result && result.success === false` or a thrown update keeps memory unchanged.
pub fn apply_strategy_resolved_writeback(
    cfg: &JsVal,
    resolved: &JsVal,
    outcome: ConfigUpdateOutcome,
) -> WritebackOutcome {
    let mut entries = match cfg {
        JsVal::Object(entries) => entries.as_ref().clone(),
        _ => Vec::new(),
    };
    if let Some(slot) = entries.iter_mut().find(|(k, _)| k == "strategyResolved") {
        slot.1 = resolved.clone();
    } else {
        entries.push(("strategyResolved".to_string(), resolved.clone()));
    }
    let merged_config = JsVal::object_from(entries);
    match outcome {
        ConfigUpdateOutcome::Err(msg) => WritebackOutcome {
            merged_config,
            updated_config: None,
            warning: Some(format!(
                "strategyResolved 审计写回异常（不影响启动）: {}",
                msg
            )),
        },
        ConfigUpdateOutcome::Ok(result) => {
            let failed = result.js_truthy()
                && matches!(result.prop("success"), JsVal::Bool(false));
            if failed {
                let err = result.prop("error");
                let msg = if err.js_truthy() {
                    err.js_to_string()
                } else {
                    "未知错误".to_string()
                };
                return WritebackOutcome {
                    merged_config,
                    updated_config: None,
                    warning: Some(format!(
                        "strategyResolved 审计写回失败（不影响启动）: {}",
                        msg
                    )),
                };
            }
            WritebackOutcome {
                updated_config: Some(merged_config.clone()),
                merged_config,
                warning: None,
            }
        }
    }
}

/// Helper: look up a key in `OrderedMap` (exported for convenience).
pub fn ordered_get<'a>(m: &'a OrderedMap, key: &str) -> Option<&'a JsVal> {
    map_get(m.entries(), key)
}


/// Optional Gate 0 strict wrapper (`factor-checks.md` §5.3):
/// when `cfg_in.strategyId` is truthy and `deps.pack_row` exists with no pack
/// read error, run `assert_gate0_jev_modules_allowed` on
/// `pack_row.definition.modules` BEFORE delegating to the pure
/// `resolve_strategy_pack` (so Gate 0 rejection takes priority over any later
/// pure validation such as `resolveModules` / sell debounce errors). Pure
/// `resolve_strategy_pack` itself is unchanged and never calls Gate 0.
pub fn resolve_strategy_pack_strict(
    cfg_in: &JsVal,
    experiment_id: &JsVal,
    deps: &PackResolveDeps,
) -> Result<ResolvedStrategyPack, StrategyError> {
    let cfg_truthy = cfg_in.js_truthy();
    let strategy_id_truthy = if cfg_truthy {
        cfg_in.prop("strategyId").js_truthy()
    } else {
        false
    };
    if strategy_id_truthy && deps.pack_error.is_none() {
        if let Some(row) = &deps.pack_row {
            let modules = row.definition.prop("modules");
            assert_gate0_jev_modules_allowed(&modules)?;
        }
    }
    resolve_strategy_pack(cfg_in, experiment_id, deps)
}
