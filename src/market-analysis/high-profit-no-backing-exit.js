'use strict';
/**
 * 卖侧新腿 highProfitNoBackingExit（P-20261222-0406-sell-high-profit-no-backing；
 * 2026-12-22 Boss 指令「换为修改卖出侧试试，价格最高点到达某个阈值，并且币龄到达某个阈值，
 * 可是无聪明钱/famous 跟进，那么就卖了」+「或者是缺少 聪明钱/famous 有一定额度的买入背书」）。
 *
 * 机制：一枚票的持仓期可靠价峰值浮盈曾经很高（peakProfitPct >= 180%，即可靠价最高点曾到
 *   买入 fire 价 2.8 倍）且币龄已过 30s（tokenAgeSec >= 30），但 famous 名单钱包全史在该票
 *   累计买入额 < 0.47 BNB（famousLifetimeBuyBnb——缺 famous 真金白银买入背书）→ 高位拉升缺少
 *   著名钱包资金延续，易高位回吐 → 全清落袋。若 famous 已买入 >= 0.47 BNB（有背书）→ 不触发，
 *   继续交给现行卖腿体系（保护花花/Nihao/喜羊羊/黑羊等背书大赢家）。
 *
 * 三键均为 FA 既有键，零新 FA 键：
 *   - peakProfitPct：持仓期可靠价链（非尘 >= minPriceUpdateBnb、非 outlier、非 chainLate）相对
 *     本仓买入 fire 价的 running max 浮盈%（_buildFactorMap 每 tick 先推进后读取；无持仓 null
 *     → 裸比较恒 false fail-closed）。running max 语义=曾达即成立，实际触发在首次同时满足
 *     age >= 30 且未被卖出门层拦住的 tick——是「曾达高点 + 币龄到即落袋」，不是「在最高点卖」。
 *   - tokenAgeSec：now − token_create 块时间（秒）；createdAtMs 缺失 → 0 → 条件恒 false
 *     fail-closed（不误卖）。
 *   - famousLifetimeBuyBnb：famous roster（config/rosters/famous-copy-wallets.json）成员在该票
 *     全史买入 BNB 累计（单调不随卖出回退；wallet=sender||trader；两阶段每 tick 恰计一次）。
 *     0 语义双向：0 既表示「真无 famous 买」也表示「名单加载/文件缺失」——本腿 `< 0.47` 对 0 为真，
 *     故名单缺失/schema 失败（引擎启动 fail-open 置空集）会让该键恒 0，使条件对所有 peak>=180
 *     持仓普遍成立（大赢家保护失效方向，须以启动日志名单加载行核对；单测显式锁定该失败方向）。
 *     实盘两阶段喂食下 famousLifetimeBuyBnb 属 wallet 段（价格段首次 factorsUpdated 滞后一 tick），
 *     重启恢复持仓 FA 内存态从 0 起算（已披露残余差）。
 *
 * 腿形态：普通卖腿（非硬出口），全清（cards:'all'）、立即卖（bypassDebounce:true）、
 *   priority 2、冷却 10s、maxExecutions null。受卖出门层管辖——照常走 SPT8 卖出点位类型 +
 *   卖出门层（famous_hold / smart_hold / recovery_hold 等在场门照常生效，**不做任何签名豁免**；
 *   被门拦 → 按腿冷却 10s 重试或由其它腿兜底）。追加卖腿数组末位（index 39 → 位置 id
 *   sell_39_2；既有位置 id 零漂移）。
 */
const HIGH_PROFIT_NO_BACKING_EXIT = Object.freeze({
    SIGNATURE_FACTOR: 'famousLifetimeBuyBnb',
    MIN_PEAK_PROFIT_PCT: 180,
    MIN_TOKEN_AGE_SEC: 30,
    MAX_FAMOUS_LIFETIME_BUY_BNB: 0.47,
});

const HIGH_PROFIT_NO_BACKING_EXIT_CONDITION =
    `peakProfitPct >= ${HIGH_PROFIT_NO_BACKING_EXIT.MIN_PEAK_PROFIT_PCT} `
    + `AND tokenAgeSec >= ${HIGH_PROFIT_NO_BACKING_EXIT.MIN_TOKEN_AGE_SEC} `
    + `AND famousLifetimeBuyBnb < ${HIGH_PROFIT_NO_BACKING_EXIT.MAX_FAMOUS_LIFETIME_BUY_BNB}`;

const HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG = Object.freeze({
    id: 'highProfitNoBackingExit',
    name: '高点无背书止盈-全清',
    action: 'sell',
    cards: 'all',
    priority: 2,
    condition: HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
    bypassDebounce: true,
    cooldownSec: 10,
    maxExecutions: null,
    description: '【P-20261222-0406 高点无背书止盈腿】peakProfitPct >= 180 AND tokenAgeSec >= 30 AND famousLifetimeBuyBnb < 0.47：'
        + '持仓期可靠价峰值浮盈曾达 >=180%（running max）∧ 币龄 >=30s ∧ famous 名单钱包全史累计买入 <0.47 BNB'
        + '（无 famous 背书）→ 立即全清落袋（cards:all、bypassDebounce、P2、冷却 10s）。'
        + '语义=「曾达高点+币龄到即落袋 / 无 famous 背书」；peakProfitPct 为 running max（曾达即成立，'
        + '可在峰后回落跨 age 线时触发，不是最高点卖），当前浮盈仍可低于 180%。'
        + 'famous 背书 >=0.47 BNB 的票不触发（保护背书大赢家，继续交现行卖腿体系）。'
        + '本腿是普通卖腿，受卖出门层管辖（SPT8 卖出点位类型 + 卖出门层 famous_hold/smart_hold/recovery_hold 等'
        + '在场门照常生效，无签名豁免）；被门拦按腿冷却 10s 重试。零新 FA 键；追加卖腿数组末位。'
        + '注意：只看 famous 背书额度（FA 无 smartLifetimeBuyBnb 键，不约束聪明钱）；famousLifetimeBuyBnb '
        + '属 wallet 段（实盘价格段首次 factorsUpdated 滞后一 tick）；名单缺失/schema 失败→键恒 0→'
        + '<0.47 对所有 peak>=180 持仓成立（失败方向=广泛止盈，大赢家保护失效）。',
});

/**
 * 条件签名 helper（识别本腿条件文本；供测试/未来复用）。
 * ⚠ 本版刻意**不接入** sell-gate-layer——本腿受卖出门层管辖、无任何签名豁免。
 */
function isHighProfitNoBackingExitCondition(condText) {
    return typeof condText === 'string'
        && condText.includes('peakProfitPct >=')
        && condText.includes('tokenAgeSec >=')
        && condText.includes('famousLifetimeBuyBnb <');
}

module.exports = {
    HIGH_PROFIT_NO_BACKING_EXIT,
    HIGH_PROFIT_NO_BACKING_EXIT_CONDITION,
    HIGH_PROFIT_NO_BACKING_EXIT_SELL_LEG,
    isHighProfitNoBackingExitCondition,
};
