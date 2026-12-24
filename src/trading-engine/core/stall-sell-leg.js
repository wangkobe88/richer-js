/**
 * T233 stall 断流卖出腿化纯函数（2026-11-24 用户裁定「断流卖出……同样使用因子
 * 表达式进行表达，作为卖出臂的一部分」）
 *
 * 常量单一真相源：deploy 脚本的 stall 卖腿 condition 与本模块同源生成——
 * 引擎/filter/单测都从这里读常量，改阈值只动本文件。
 *
 * 历史留档（原 stall-close-almost-launch.js 头注迁移）：
 *  - T170/T170b 两档域：almost 档 curVs≤+10 延长 60→90s（fd57 案）；破发档
 *    （currentVsFloorPct ≤ −5，180s）经 d345c 对拍 12/12 全负撤回，缺省关——
 *    本腿化不再表达破发档。
 *  - T219 大户在场豁免（bigBuyersHeldDust≥3 ∨ top1HolderCircPct≥30 跳过卖出）：
 *    bt-v206 对拍否证（卖行 16→0、PnL +0.8443→+0.5449）后缺省关——本腿化退役
 *    不迁移；famous/smart 状态臂已覆盖名单钱包在场语义（且 180s 后自然放行）。
 *  - T228i 铁律（用户原话）：stall 卖出「去掉是万万不能的，只能基于某一些条件
 *    调整，它在很多场景是救命用的」——本腿保命形状：priority 0 全卖腿最高、
 *    cards:'all'、bypassDebounce:true（空窗零 tick 确认窗永不凑齐）、
 *    触发精度 1s 级（45s 预扫门+1s 驱动节流）。
 */

'use strict';
const { isProfitLockExitCondition } = require('../../market-analysis/profit-lock-exit');

const { MARKET_MAKER_BUY_TYPES } = require('../../market-analysis/market-maker-types');

/** stall 卖腿签名因子（filter/驱动识别的唯一判据——conditionText 子串匹配） */
const STALL_SIGNATURE_FACTOR = 'idleSecSinceLastSubstantialTick';

/** 基础断流阈值（秒）——v13 包 stallMs=55000 的腿化载体 */
const STALL_BASE_SEC = 55;

/** almost_launch 域延长阈值（秒）——T170 现行 90s */
const STALL_ALMOST_SEC = 90;

/** almost_launch 域界（%）：curVs ≤ 此值延长（原 STALL_CLOSE_ALMOST_LAUNCH_PCT=10） */
const STALL_ALMOST_LAUNCH_PCT = 10;

/** 断流驱动预扫门（秒）：idle 超过此值才开始 1s 级评估（BASE−10，保证 55s 阈值
 *  首次满足即可被评估到——1s 级精度） */
const DEFAULT_STALLED_SCAN_AFTER_SEC = 45;

/**
 * stall 卖腿条件串（真值表与旧 effectiveStallExtension 逐位等价，破发档不表达）：
 *   idleSec null            → 双臂恒 false，不触发（fail-closed 正确方向，无 IS NULL 豁免臂）
 *   curVs null + idle≥55    → 第二臂 IS NULL 臂放行 → 基础 55s 档（=旧「curVs null 不延长」）
 *   curVs≤10 + 55≤idle<90   → 不触发（almost 域延长生效）；idle≥90 → almost 档
 *   curVs>10 + idle≥55      → 基础档；curVs=10 恰线 → almost 档（≤ 语义）
 *   curVs<0（破发）         → almost 域内（breakdown 档已撤回不回迁）
 */
function buildStallLegCondition() {
    return `(idleSecSinceLastSubstantialTick >= ${STALL_ALMOST_SEC} AND currentVsLaunchPct <= ${STALL_ALMOST_LAUNCH_PCT})`
        + ` OR (idleSecSinceLastSubstantialTick >= ${STALL_BASE_SEC}`
        + ` AND (currentVsLaunchPct > ${STALL_ALMOST_LAUNCH_PCT} OR currentVsLaunchPct IS NULL))`;
}

/**
 * 拆分双臂（2026-11-27 用户指令「可以拆分两臂，不要用 OR 连接」）：
 * 单腿 OR 版拆成两条独立卖腿（各自落信号行=分档统计/分别 review），
 * 真值表与 buildStallLegCondition 逐位等价、两臂互斥（curVs≤10∧idle≥90 归 almost 臂；
 * curVs>10∨null∧idle≥55 归基础臂）——互斥性由 almost 臂的 curVs 上界 + 基础臂的
 * curVs 下界/IS NULL 双臂结构保证。isStallSellLeg 签名（含
 * idleSecSinceLastSubstantialTick）与 stallTriggerContext tier 派生对两臂同款成立。
 */
function buildStallLegConditionTier90() {
    return `idleSecSinceLastSubstantialTick >= ${STALL_ALMOST_SEC} AND currentVsLaunchPct <= ${STALL_ALMOST_LAUNCH_PCT}`;
}

function buildStallLegConditionTier55() {
    return `idleSecSinceLastSubstantialTick >= ${STALL_BASE_SEC}`
        + ` AND (currentVsLaunchPct > ${STALL_ALMOST_LAUNCH_PCT} OR currentVsLaunchPct IS NULL)`;
}

/**
 * 单腿（T265 2026-11-30 用户裁定卖出体系重整：「断流止损，只保留一个发出条件，就是
 * idleSecSinceLastSubstantialTick >= 55 即可」）——almost_launch 域 90s 延长退役，全部
 * curVs 域统一 55s；idleSec null → false（fail-closed）。
 */
function buildStallLegConditionSingle() {
    return `idleSecSinceLastSubstantialTick >= ${STALL_BASE_SEC}`;
}

/** 腿原文读取（factor-sell-filter legConditionText 同款双形状兼容：AST 腿读
 *  conditionText、字符串腿读 condition） */
function legConditionTextOf(leg) {
    if (leg == null) return null;
    if (typeof leg.condition === 'string') return leg.condition;
    if (typeof leg.conditionText === 'string') return leg.conditionText;
    return null;
}

/** 是否 stall 签名卖腿（驱动启停/filter 管辖/metadata 迁移的识别点） */
function isStallSellLeg(leg) {
    const text = legConditionTextOf(leg);
    return !!(text && text.includes(STALL_SIGNATURE_FACTOR));
}

/**
 * 离场腿 kind（纠正过错式买入·lastExitKind 锁存源，2026-12-02；T353 加 mm_exit）：
 * 按卖腿签名归五类——stall（断流）/ downtrend（下跌止损）/ weak_zhuang（弱庄时间）/
 * mm_exit（做市专属卖腿：做市形态破位 mmShapeBreak / 做市币止损 mmStopLoss / 做市币破位 mmBreakdownExit）/ other。
 * 判据与 factorSellFilter 的 stall/下跌签名同源（includes 子串，兼容新旧条件串）；弱庄腿签名在 T29X 起
 * 改由 strategy 字段承载（sellKind='detection' + passGate='weak_zhuang'——条件串已去掉 entryWeakZhuangShape 前缀），
 * 同时保留 condition 子串 entryWeakZhuangShape 兼容旧腿（存量实验/重放）。
 * mm_exit 签名=条件串含正向做市类型子句 `boughtByPointType == '<做市类型>'`（三条做市专属卖腿
 * 由 marketMakerBuyTypeCondition() 生成；hardStopLoss 的 `!=` 排除臂不匹配，不误归）。
 * 签名互斥（断流腿只含 idleSecSinceLastSubstantialTick、下跌腿只含 fallLegSecAfterEntry、
 * 弱庄腿只含上述字段），顺序无关但 stall 放最前（签名最独特）。
 * ⚠loop-20261224-0440Z-sellside S2-1：mmShapeBreak 条件末尾追加 `fallLegSecAfterEntry >= 10`
 * （持续下跌腿 ≥10s 确认）后同时含做市正向前缀与 fallLegSec 子串——它仍是做市形态破位专属卖腿
 * （非下跌止损腿：无 fallLegDepthPct* 子串），签名判定在 downtrend 之前优先归 `mm_exit`，避免
 * 被误归 `downtrend`（否则开启 P22 downtrend_recovery_reentry 时会把形态破位清仓当作下跌止损清仓
 * 回补；主力 A/B/F/地板下跌止损腿都含 fallLegDepthPct*，仍归 `downtrend` 不变）。
 * 无 condition（引擎级止损/毕业卖/硬出口构造的等价 strategy）→ 'other'（不触发纠错回补）。
 * T364 特例：`noBuyExit`（T347 做市币成交后无新买盘硬出口——仅做市三类型持仓生效的做市专属硬出口）
 * 归 `mm_exit`（T364 原供 P30 回补；T371 起 P30 `mm_recovery_reentry` 已删除，mm_exit 仅留离场分类留痕）。
 * T360 落定续三（2026-12-17 用户裁定「"高点回撤锁利"这个卖腿，当前所有的策略皆可用」）：`profitLockExit`
 * 条件去掉做市类型前缀后改按签名归 `mm_exit`（旧包=同时引用 `mcapPeakBnb` 与 `drawdownFromHighestSinceLastBuy`；
 * T360 落定续六 2026-12-19 分档基准改当前市值后=同时引用 `marketCap` 与 `drawdownFromHighestSinceLastBuy`
 * 且不含 `boughtByPointType`，见 isProfitLockExitCondition；其它做市专属卖腿继续走正向做市类型子句签名）。
 */
function classifyExitKind(leg) {
    const text = legConditionTextOf(leg) || '';
    if (text.includes(STALL_SIGNATURE_FACTOR)) return 'stall';
    // S2-1：做市形态破位腿含 fallLegSecAfterEntry 确认子句但仍归 mm_exit（无 fallLegDepthPct*
    // 下跌止损腿才归 downtrend；A/B/F/地板腿都含 fallLegDepthPctAfterEntry/Flex）
    if ((text.includes('fallLegSecAfterEntry') || text.includes('fallLegSec'))
        && !text.includes('fallLegDepthPct')
        && MARKET_MAKER_BUY_TYPES.some((t) => text.includes(`boughtByPointType == '${t}'`))) return 'mm_exit';
    if (text.includes('fallLegSecAfterEntry') || text.includes('fallLegSec')) return 'downtrend';
    if (text.includes('entryWeakZhuangShape')
        || (leg && leg.sellKind === 'detection' && leg.passGate === 'weak_zhuang')) return 'weak_zhuang';
    if (isProfitLockExitCondition(text)) return 'mm_exit';
    if (MARKET_MAKER_BUY_TYPES.some((t) => text.includes(`boughtByPointType == '${t}'`))) return 'mm_exit';
    if (leg && leg.id === 'noBuyExit') return 'mm_exit';
    return 'other';
}

/**
 * 稀疏盘豁免（T271，2026-11-30 用户读票 김여정 0xa1a38fa8…7777 三轮修正后的裁定
 * 「直接落吧」）：「没热 ∧ 没人卖 ∧ 人少」的票断流阈值 55s → 120s——
 * 这票本身交易量很少、没有几个人持有，所以它没有开始传播没有热，但也没有人卖出
 * （知道的人对其很看好）。四键全部是卖出评估时刻 FA 现成键、整数线，不依赖单张票：
 *   tradesPerSecSinceLaunch≤0.05（自发行平均 ≥20 秒一笔）+ sinceLaunchTrades≤30（总数量低）
 *   + tradesNetBuyRatioLongWin≥75（累计卖出 ≤ 买入的 25%）+ holdersExSybil≤5（捆绑合并后持仓钱包）
 * 样本太少的验证意义用户已裁定接受（三样本命中 3 张全先涨；引擎 A/B 集合窗 +0.45pt 由案源一张承载）。
 */
const SPARSE_HOLD_TIER_SEC = 120;
const SPARSE_HOLD_TPS = 0.05;
const SPARSE_HOLD_MAX_TRADES = 30;
const SPARSE_HOLD_MIN_NETBUY = 75;
const SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL = 5;
const SPARSE_HOLD_TIER_MARKER = `${STALL_SIGNATURE_FACTOR} >= ${SPARSE_HOLD_TIER_SEC}`;

/** 稀疏盘豁免两段条件（NOT 形状逐键写补集并带 IS NULL 臂——求值器不支持 NOT、
 *  空值比较恒 false：漏一个键=断流腿在该键为 null 时永不触发） */
function buildStallLegConditionSparseHold() {
    const SPARSE_SHAPE = `tradesPerSecSinceLaunch <= ${SPARSE_HOLD_TPS} AND sinceLaunchTrades <= ${SPARSE_HOLD_MAX_TRADES}`
        + ` AND tradesNetBuyRatioLongWin >= ${SPARSE_HOLD_MIN_NETBUY} AND holdersExSybil <= ${SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL}`;
    const NOT_SPARSE_SHAPE = `tradesPerSecSinceLaunch > ${SPARSE_HOLD_TPS} OR tradesPerSecSinceLaunch IS NULL`
        + ` OR sinceLaunchTrades > ${SPARSE_HOLD_MAX_TRADES} OR sinceLaunchTrades IS NULL`
        + ` OR tradesNetBuyRatioLongWin < ${SPARSE_HOLD_MIN_NETBUY} OR tradesNetBuyRatioLongWin IS NULL`
        + ` OR holdersExSybil > ${SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL} OR holdersExSybil IS NULL`;
    return `(${STALL_SIGNATURE_FACTOR} >= ${STALL_BASE_SEC} AND (${NOT_SPARSE_SHAPE}))`
        + ` OR (${SPARSE_HOLD_TIER_MARKER} AND (${SPARSE_SHAPE}))`;
}

/** 稀疏盘形状成立（stallTriggerContext 的 effectiveSec 判定用；与条件串同常量单一真相源；
 *  任一键 null/非数 = 非形状 fail-closed——补集 IS NULL 臂接管） */
function stallSparseShapeHolds(factors) {
    if (!factors) return false;
    const v = (x) => typeof x === 'number' && Number.isFinite(x);
    return v(factors.tradesPerSecSinceLaunch) && factors.tradesPerSecSinceLaunch <= SPARSE_HOLD_TPS
        && v(factors.sinceLaunchTrades) && factors.sinceLaunchTrades <= SPARSE_HOLD_MAX_TRADES
        && v(factors.tradesNetBuyRatioLongWin) && factors.tradesNetBuyRatioLongWin >= SPARSE_HOLD_MIN_NETBUY
        && v(factors.holdersExSybil) && factors.holdersExSybil <= SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL;
}

/**
 * 触发上下文（signal metadata 用，形状与原 stallCloseInfo 一致
 * {stalledSec, tier:'almost'|null, effectiveSec}——前端零改动）。
 * factors.idleSecSinceLastSubstantialTick null → null（未触发场景不给上下文）。
 * tier 随触发腿（T265）：leg 在场且条件串不含 almost 档子句（单腿
 * buildStallLegConditionSingle）→ tier null / effectiveSec 55——一笔 55s 卖出不得标成
 * 「almost_launch 域延长 90s」；leg 缺席或条件串含 almost 档子句 `idle >= 90`（存量双臂包 /
 * 旧 OR 单腿）→ 按因子的 curVs 派生（原行为）。
 * T271 稀疏盘豁免：条件串含 120s 档子句（buildStallLegConditionSparseHold）且稀疏形状
 * 成立 → effectiveSec 120（tier 仍 null——前端断流行显示 stalledSec≈120 已是真实生效阈值）。
 */
function stallTriggerContext(factors, leg) {
    if (!factors) return null;
    const idleSec = factors.idleSecSinceLastSubstantialTick;
    if (typeof idleSec !== 'number' || !Number.isFinite(idleSec)) return null;
    const condText = legConditionTextOf(leg);
    const hasAlmostTier = !leg || !condText
        || condText.includes(`${STALL_SIGNATURE_FACTOR} >= ${STALL_ALMOST_SEC}`);
    const curVs = factors.currentVsLaunchPct;
    const almost = hasAlmostTier
        && typeof curVs === 'number' && Number.isFinite(curVs) && curVs <= STALL_ALMOST_LAUNCH_PCT;
    // 120 档只在「形状成立且 idle 已到 120 档」时标 120（形状成立时 55 档不可能触发——
    // 引擎 fire 形状票必在 idle≥120；防御口径=idle 未到 120 一律按 55 档记）
    const sparse = !almost && !!condText && condText.includes(SPARSE_HOLD_TIER_MARKER)
        && stallSparseShapeHolds(factors) && idleSec >= SPARSE_HOLD_TIER_SEC;
    return {
        stalledSec: Math.round(idleSec),
        tier: almost ? 'almost' : null,
        effectiveSec: almost ? STALL_ALMOST_SEC : (sparse ? SPARSE_HOLD_TIER_SEC : STALL_BASE_SEC),
    };
}

module.exports = {
    STALL_SIGNATURE_FACTOR,
    STALL_BASE_SEC,
    STALL_ALMOST_SEC,
    STALL_ALMOST_LAUNCH_PCT,
    SPARSE_HOLD_TIER_SEC,
    SPARSE_HOLD_TPS,
    SPARSE_HOLD_MAX_TRADES,
    SPARSE_HOLD_MIN_NETBUY,
    SPARSE_HOLD_MAX_HOLDERS_EX_SYBIL,
    DEFAULT_STALLED_SCAN_AFTER_SEC,
    buildStallLegCondition,
    buildStallLegConditionTier90,
    buildStallLegConditionTier55,
    buildStallLegConditionSingle,
    buildStallLegConditionSparseHold,
    stallSparseShapeHolds,
    isStallSellLeg,
    classifyExitKind,
    stallTriggerContext,
};
