//! Premise-fail exit sell leg (`src/market-analysis/premise-fail-exit.js`, T367).

use serde_json::{json, Value};

/// `PREMISE_FAIL_FACTOR` from `entry-premise.js` L29.
/// NOTE (spec N3): not yet exported by richer-core/richer-strategy; kept as the
/// single analysis-side constant until the owning crate publishes it.
pub const PREMISE_FAIL_FACTOR: &str = "entryPremiseFailed";

pub const PREMISE_FAIL_EXIT_CONDITION: &str = "entryPremiseFailed == 1";

pub const PREMISE_FAIL_EXIT_DESCRIPTION: &str = "【T367 早买前提失效因子卖腿】condition = entryPremiseFailed == 1：FA 因子（buildFactorMap 现算）= 早买待确认仓位（买入点类型带 premise，如 mm_early_confirm）∧ 未确认 ∧（now 严格超过 sinceMs+timeoutMs ∨ 确认腿在确认帧门拒置 failed）→ 1；无前提 / 已确认 / 未超时 = 0。经正常卖信号链路全清（卖点类型归类 + 卖出过滤门恒算 + 信号 metadata 留痕，condition 与因子 chips 在信号页可查）；bypassDebounce 立即卖、cards:all 全清、无冷却（被拦/失败下个 tick 或 1s 时限扫描重试）。卖出成功按签名撤回本轮已完成交易对并复位入场锚（前提没成立=这一轮不算数）。替代原引擎硬出口 premiseExit（T319 续二 落地、T367 退役）；确认判据由 mm_early_confirm.premise.confirmCondition 覆盖（T367 普通做市币判据去掉 tradedBlkCount>=8 与 minMaxBlockSpan>=8；T418 再放宽 act>=2.1 / tps>=1.3 / gap>=75 / curVs>=75）。";

pub fn premise_fail_exit_sell_leg_json() -> Value {
    json!({
        "id": "premiseFailExit",
        "name": "早买前提失效-超时全清",
        "action": "sell",
        "cards": "all",
        "priority": 0,
        "condition": PREMISE_FAIL_EXIT_CONDITION,
        "bypassDebounce": true,
        "cooldownSec": null,
        "maxExecutions": null,
        "description": PREMISE_FAIL_EXIT_DESCRIPTION,
    })
}
