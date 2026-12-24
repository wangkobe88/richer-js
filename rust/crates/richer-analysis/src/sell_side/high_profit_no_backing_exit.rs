//! High-profit-no-backing exit sell leg (`src/market-analysis/high-profit-no-backing-exit.js`).

use richer_strategy::JsVal;
use serde_json::{json, Value};

pub const HIGH_PROFIT_NO_BACKING_SIGNATURE_FACTOR: &str = "famousLifetimeBuyBnb";
pub const HIGH_PROFIT_NO_BACKING_MIN_PEAK_PROFIT_PCT: f64 = 180.0;
pub const HIGH_PROFIT_NO_BACKING_MIN_TOKEN_AGE_SEC: f64 = 30.0;
pub const HIGH_PROFIT_NO_BACKING_MAX_FAMOUS_LIFETIME_BUY_BNB: f64 = 0.47;

pub const HIGH_PROFIT_NO_BACKING_EXIT_CONDITION: &str = "peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47";

pub const HIGH_PROFIT_NO_BACKING_EXIT_DESCRIPTION: &str = "【P-20261222-0406 高点无背书止盈腿】peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47：持仓期可靠价峰值浮盈曾达 >=180%（running max）∧ 币龄 >=30s ∧ famous 名单钱包全史累计买入 <0.47 BNB（无 famous 背书）→ 立即全清落袋（cards:all、bypassDebounce、P2、冷却 10s）。语义=「曾达高点+币龄到即落袋 / 无 famous 背书」；peakProfitPct 为 running max（曾达即成立，可在峰后回落跨 age 线时触发，不是最高点卖），当前浮盈仍可低于 180%。famous 背书 >=0.47 BNB 的票不触发（保护背书大赢家，继续交现行卖腿体系）。本腿是普通卖腿，受卖出门层管辖（SPT8 卖出点位类型 + 卖出门层 famous_hold/smart_hold/recovery_hold 等在场门照常生效，无签名豁免）；被门拦按腿冷却 10s 重试。零新 FA 键；追加卖腿数组末位。注意：只看 famous 背书额度（FA 无 smartLifetimeBuyBnb 键，不约束聪明钱）；famousLifetimeBuyBnb 属 wallet 段（实盘价格段首次 factorsUpdated 滞后一 tick）；名单缺失/schema 失败→键恒 0→<0.47 对所有 peak>=180 持仓成立（失败方向=广泛止盈，大赢家保护失效）。";

pub fn high_profit_no_backing_exit_json() -> Value {
    json!({
        "SIGNATURE_FACTOR": HIGH_PROFIT_NO_BACKING_SIGNATURE_FACTOR,
        "MIN_PEAK_PROFIT_PCT": 180,
        "MIN_TOKEN_AGE_SEC": 30,
        "MAX_FAMOUS_LIFETIME_BUY_BNB": 0.47,
    })
}

pub fn high_profit_no_backing_exit_sell_leg_json() -> Value {
    json!({
        "id": "highProfitNoBackingExit",
        "name": "高点无背书止盈-全清",
        "action": "sell",
        "cards": "all",
        "priority": 2,
        "condition": HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
        "bypassDebounce": true,
        "cooldownSec": 10,
        "maxExecutions": null,
        "description": HIGH_PROFIT_NO_BACKING_EXIT_DESCRIPTION,
    })
}

/// `isHighProfitNoBackingExitCondition(condText)`.
pub fn is_high_profit_no_backing_exit_condition(cond_text: &str) -> bool {
    cond_text.contains("peakProfitPct >=")
        && cond_text.contains("tokenAgeSec >=")
        && cond_text.contains("famousLifetimeBuyBnb <")
}

/// Value-level helper: non-string → false (no coercion, no throw).
pub fn is_high_profit_no_backing_exit_condition_value(v: &JsVal) -> bool {
    match v {
        JsVal::String(s) => is_high_profit_no_backing_exit_condition(s),
        _ => false,
    }
}
