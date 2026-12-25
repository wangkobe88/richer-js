'use strict';
/**
 * T390 做市币形态持续监测（宽松形态判据 + 破位时长因子 `mmShapeBrokenSec`）（2026-12-18）。
 *
 * 起因：用户看 t384-w0 实验 e10cc5f9 票 ZSHEEP 0x7c438be6…7777 信号页——12:32:28 P29 早买待确认买入，
 * 12:32:38 见顶后做市节奏中断；12:32:54「做市币破位-失活浮亏全清」mmBreakdownExit 触发（pp −12.8%）
 * 被 famous_hold 拦（famous 12:32:41 大买距今 13s / 持仓占比 12.6%），直到 12:33:02 高点回撤锁利腿
 * 才以 −20.7% 全清。用户裁定：「持续监测做市币形态（要求适当低于买入），并且有一个因子是：已经破位
 * 的时间长度。如果破位时间够长，下跌卖出不被 famous 的买入挡住。这个票其实已经失位很久了，卖出的有点迟。」
 *
 * 与 T368（已回滚）的关系：T368 是「宽松判据任一跌破 → 立即豁免全部过滤门」，五窗 A/B 两版均负
 * （−0.89B / −0.14B）——负因主在同时豁免强下跌趋势门 / 低位回涨门（赢家洗盘回撤早卖 + 回补轮误豁）。
 * 本机制收窄为：① 形态判据持续跌破且持续时长满 MM_SHAPE_BROKEN_MIN_SEC（不是一瞬）；② 只豁免
 * famous_hold 一门（smart/machine/recovery/strong_downtrend/stall_quiet/activity 全不动）；③ 只对
 * 下跌/破位卖腿生效（亏损或回撤条件的做市专属卖腿——现行即 mmBreakdownExit / mmShapeBreak；下跌止损
 * A/B/F 本就受 T257 豁免 famous，无需本机制）；④ 只对前期做市三类型仓位生效（market_maker_late_pit
 * 是滚动窗口另一套判据，且其 profitLockExit 有 T363 续五「恢复 famous/smart 拦截」的刻意裁定，不纳入）。
 *
 * 宽松形态判据（相对做市买入判据「适当低于」；全为动态形态子句，买入专属的年龄 / 块数 / span / 首块 /
 * 簇静态子句不进监测）：
 *   - 每块有交易 `blockGapLe1Pct16`：买入 >= 80 → 宽松 >= 60（T240 形态破位线 / T363 后段做市线 / T368 同线）
 *   - 均速 `tradesPerSecSinceLaunch`：买入 >= 1.5 → 宽松 >= 1.0
 *   - 活跃度 `actTotalBnb`（近 10s 成交额）：买入 >= 2.5（早买确认 1.4）→ 宽松 >= 0.29（近乎枯竭地板线）
 *   - 同块成对买入 `bundle2WalletBnbSharePct` / 近 16 已闭合买入块 `bundle2WalletBnbShareWinPct`：
 *     买入 >= 60 → 宽松 >= 40
 *   - 价位带 `currentVsLaunchPct`：买入下沿 >= 80 → 宽松 >= 70（下沿降 10 点，不设上界；「失位」：
 *     价格跌回做市买入带下沿以下即算失位。案源 12:32:49 curVs=68.11 首次持续跌破 70 → 12:32:54 满 5.0s）
 * 三态：六键任一缺失 / 非有限数 → 证据不足（不推进破位计时，fail-closed 于豁免）。
 *
 * 口径纪律：纯函数零 DB 零网络禁 Date.now（now 由 FA `_buildFactorMap` 入参传入，实时 / 虚拟 / 回测同源）。
 */
const { MARKET_MAKER_BUY_TYPES } = require('./market-maker-types');

/** 宽松「仍是做市币」线（任一核心形态键严格小于本线 → 当前帧形态已破位） */
const MM_SHAPE_LOOSE_LINES = Object.freeze({
    blockGapLe1Pct16: 60,
    tradesPerSecSinceLaunch: 1.0,
    actTotalBnb: 0.29,
    bundle2WalletBnbSharePct: 40,
    bundle2WalletBnbShareWinPct: 40,
});
/** 价位带下沿宽松线（买入判据 currentVsLaunchPct >= 80 下沿 −10 点；不设上界） */
const MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT = 70;
/** 监测判据用到的全部因子键（缺一 → 证据不足） */
const MM_SHAPE_LOOSE_KEYS = Object.freeze([
    'blockGapLe1Pct16', 'tradesPerSecSinceLaunch', 'actTotalBnb',
    'bundle2WalletBnbSharePct', 'bundle2WalletBnbShareWinPct', 'currentVsLaunchPct',
]);
/** 「破位时间够长」线（秒）：连续破位满 3 秒（≈6~7 个 BSC 块）才允许 famous 豁免 */
const MM_SHAPE_BROKEN_MIN_SEC = 3;
/** 本豁免适用的做市买入类型（前期三类型；late_pit 判据另一套且 T363 续五刻意保留 famous 拦截，不纳入） */
const MM_SHAPE_EXEMPT_BUY_TYPES = Object.freeze([
    'market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_confirm',
    // P-20261222-0625-sellpoint-buy：T390 famous 豁免与 mm_early_confirm 对齐（4→5）
    'mm_early_sellpoint_block',
    // Round0d：卖点派发同对齐（5→6）
    'mm_early_sellpoint_famous',
    // Round0e E1：卖点峰限同对齐（6→7）
    'mm_early_sellpoint_peakcap',
    // Round0f：卖点买额 + 做市承接同对齐（7→9）
    'mm_early_sellpoint_effective_buy',
    'mm_early_absorption_rebound',
    // Round0g：卖点精选同对齐（9→10）
    'mm_early_sellpoint',
]);

const _isFiniteNum = (v) => typeof v === 'number' && Number.isFinite(v);

/**
 * 当前帧是否仍算「做市币形态」。
 * @param {Object|null} factors - FA 因子表
 * @returns {boolean|null} true=仍在宽松做市形态内 / false=已破位 / null=证据不足（fail-closed 于豁免）
 */
function isMmShapeAliveLoose(factors) {
    if (!factors) return null;
    for (const k of MM_SHAPE_LOOSE_KEYS) {
        if (!_isFiniteNum(factors[k])) return null;
    }
    for (const k of Object.keys(MM_SHAPE_LOOSE_LINES)) {
        if (factors[k] < MM_SHAPE_LOOSE_LINES[k]) return false;
    }
    if (factors.currentVsLaunchPct < MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT) return false;
    return true;
}

/**
 * T399 强势做市币严格形态线（`mmShapeBrokenStrictSec` 原料；只供强势做市币形态失位卖腿）。
 *
 * 与宽松线（T390，买入判据「适当低于」→ 前期做市三类型 famous 豁免）的区别：强势做市币的买入判据
 * 更严（blockGapLe1Pct16>=85 / tradesPerSecSinceLaunch>=1.5 / actTotalBnb>=3.75 或 curVs<=100 /
 * bundle2WalletBnbSharePct>=60 / curVs>=80），持续形态监测按用户「强势做市币也要检测做市币形态，
 * 检测标准要更严」用介于买入判据与宽松线之间的严格线：
 *   blockGapLe1Pct16 >= 75（买入 85 / 宽松 60）
 *   tradesPerSecSinceLaunch >= 1.25（买入 1.5 / 宽松 1.0）
 *   actTotalBnb >= 1.0（买入 2.5~3.75 / 宽松 0.29）
 *   bundle2WalletBnbSharePct >= 50 ∧ bundle2WalletBnbShareWinPct >= 50（买入 60 / 宽松 40）
 *   currentVsLaunchPct >= 75（买入下沿 80 / 宽松 70；不设上界）
 * 三态同宽松线：任一键缺失/非有限数 → null（证据不足，不推进破位计时）。
 */
const MM_SHAPE_STRICT_LINES = Object.freeze({
    blockGapLe1Pct16: 75,
    tradesPerSecSinceLaunch: 1.25,
    actTotalBnb: 1.0,
    bundle2WalletBnbSharePct: 50,
    bundle2WalletBnbShareWinPct: 50,
});
const MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT = 75;
const MM_SHAPE_STRICT_KEYS = Object.freeze([
    'blockGapLe1Pct16', 'tradesPerSecSinceLaunch', 'actTotalBnb',
    'bundle2WalletBnbSharePct', 'bundle2WalletBnbShareWinPct', 'currentVsLaunchPct',
]);

/**
 * 当前帧是否仍在「强势做市币严格形态」内。
 * @param {Object|null} factors - FA 因子表
 * @returns {boolean|null} true=仍在严格线内 / false=严格线已破 / null=证据不足（fail-closed）
 */
function isMmShapeAliveStrict(factors) {
    if (!factors) return null;
    for (const k of MM_SHAPE_STRICT_KEYS) {
        if (!_isFiniteNum(factors[k])) return null;
    }
    for (const k of Object.keys(MM_SHAPE_STRICT_LINES)) {
        if (factors[k] < MM_SHAPE_STRICT_LINES[k]) return false;
    }
    if (factors.currentVsLaunchPct < MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT) return false;
    return true;
}

/** 买入点位类型是否属于本豁免适用面（前期做市三类型） */
function isMmShapeExemptBuyType(pointTypeId) {
    return MM_SHAPE_EXEMPT_BUY_TYPES.includes(pointTypeId);
}

const _MM_POSITIVE_TYPE_RE = new RegExp(
    `boughtByPointType\\s*==\\s*'(?:${MARKET_MAKER_BUY_TYPES.join('|')})'`);
const _MM_LOSS_DRAWDOWN_RE = /\b(?:profitPercent|drawdownFromHighestSinceLastBuy)\s*<=?/;

/**
 * 触发腿是否为「做市下跌/破位卖腿」：条件含正向做市 `boughtByPointType == '<做市类型>'` 子句
 * ∧ 亏损或自峰回撤子句（`profitPercent <= …` 或 `drawdownFromHighestSinceLastBuy <= …`）。
 * 现行主包匹配：mmBreakdownExit（做市币破位-失活浮亏全清）、mmShapeBreak（做市形态破位-浮亏全清）。
 * 排除：dipBounceExit（历史腿，T387 修订三 已撤出主包；买入类型非前期做市）、profitLockExit（无正向做市子句）、
 * hardStopLoss（`!=` 排除臂，不是 `==` 正向子句）、纯止盈腿（无亏损/回撤子句）。
 * @param {Object|null} leg - 触发卖腿（字符串腿读 condition；loadStrategies 腿读 conditionText）
 * @returns {boolean}
 */
function isMmDownsideExitLeg(leg) {
    if (leg == null) return false;
    const text = typeof leg.condition === 'string' ? leg.condition
        : (typeof leg.conditionText === 'string' ? leg.conditionText : null);
    if (!text) return false;
    return _MM_POSITIVE_TYPE_RE.test(text) && _MM_LOSS_DRAWDOWN_RE.test(text);
}

module.exports = {
    MM_SHAPE_LOOSE_LINES,
    MM_SHAPE_LOOSE_CUR_VS_FLOOR_PCT,
    MM_SHAPE_LOOSE_KEYS,
    MM_SHAPE_BROKEN_MIN_SEC,
    MM_SHAPE_EXEMPT_BUY_TYPES,
    MM_SHAPE_STRICT_LINES,
    MM_SHAPE_STRICT_CUR_VS_FLOOR_PCT,
    MM_SHAPE_STRICT_KEYS,
    isMmShapeAliveLoose,
    isMmShapeAliveStrict,
    isMmShapeExemptBuyType,
    isMmDownsideExitLeg,
};
