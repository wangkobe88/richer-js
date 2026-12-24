//! Band-pit bounce exit sell leg (`src/market-analysis/dip-bounce-exit.js`, T387).

use serde_json::{json, Value};

pub const DIP_BOUNCE_EXIT_BUY_TYPE: &str = "late_pit_shakeout_reclaim";
pub const DIP_BOUNCE_EXIT_TRAIL_DRAWDOWN_PCT: f64 = -10.0;
pub const DIP_BOUNCE_EXIT_MAX_HOLD_SEC: f64 = 1800.0;

pub const DIP_BOUNCE_EXIT_CONDITION: &str = "boughtByPointType == 'late_pit_shakeout_reclaim' AND (drawdownFromHighestSinceLastBuy <= -10 OR realHoldDuration >= 1800)";

pub const DIP_BOUNCE_EXIT_DESCRIPTION: &str = "【T387 波段做市买入臂专属回撤止盈腿】仅 boughtByPointType == 'late_pit_shakeout_reclaim' 生效：自买入后最高点回撤 >= 10%（drawdownFromHighestSinceLastBuy <= -10，峰值含买入价——未涨过时等价 -10% 硬止损，涨过后等价 10% 移动止盈）或持有 >= 1800s（realHoldDuration >= 1800）→ 立即全清。bypassDebounce 立即卖、cards:all 全清、无冷却。sell-gate-layer 按签名豁免 famous/smart/machine/recovery 四个在场门（exempt=dip_bounce_exit），退出不被在场证据拖延。";

pub fn dip_bounce_exit_sell_leg_json() -> Value {
    json!({
        "id": "dipBounceExit",
        "name": "波段坑位反弹-回撤止盈即刻全清",
        "action": "sell",
        "cards": "all",
        "priority": 0,
        "condition": DIP_BOUNCE_EXIT_CONDITION,
        "bypassDebounce": true,
        "cooldownSec": null,
        "maxExecutions": null,
        "description": DIP_BOUNCE_EXIT_DESCRIPTION,
    })
}

/// `dipBounceExitLeg` condition signature used by the sell gate layer.
pub fn is_dip_bounce_exit_leg_condition(cond_text: &str) -> bool {
    cond_text
        .contains("boughtByPointType == 'late_pit_shakeout_reclaim' AND")
        && cond_text.contains("drawdownFromHighestSinceLastBuy")
}
