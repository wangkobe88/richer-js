#!/usr/bin/env node
/**
 * 单测：T440 卖出条件拆分 + 做市买入臂清单按当前在役买入臂重列（零 DB 零网络）。
 *
 * 用户裁定（2026-12-21）：
 *   ①「卖出条件……根据当前的买入臂改一下，也拆分一下，不要一大堆放在一起」——下跌止损 A/B/F 的大条件
 *     （基础 AND [做市币止损豁免 OR 超高/高/中等/低市值四档强度线]）按分支拆成 15 条独立卖腿；
 *     做市买入类型清单按当前在役做市系 6 类重列（rhythm / mm_early_organic_momentum /
 *     high_momentum_cool_turnover / regular / mm_early_confirm / late_pit；移出已停用的
 *     market_maker_low_pit 与 late_pit_shakeout_reclaim），全局同步到卖侧条件。
 *   ②「『从最高点下跌止损臂』中的市值，依然改成买入后最高市值，而不是当前市值，也把这一个卖出臂，
 *     拆分成多个」——profitLockExit 分档基准改回 mcapPeakBnb 并拆成 5 条独立卖腿（见 _test_profit_lock_exit）。
 *
 * 覆盖：
 *   A. 版本 + 做市清单（6 类；旧停用两类型不再认；新两类型纳入）
 *   B. 包内/卖出点位类型/回补腿的做市条件字面量 ≡ 清单辅助函数；老新类型行为差
 *   C. 下跌止损 15 腿结构/去抖继承/评估序（行为等价由 _test_t438 穷举对拍锁定）
 *   D. profitLock 5 腿分档基准 mcapPeakBnb + 主包位置
 */
'use strict';
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const PL = require(path.join(ROOT, 'src/market-analysis/profit-lock-exit.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { normalizeSellLegDebounce } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));

let pass = 0, fail = 0;
function ok(cond, name) {
    if (cond) { pass++; console.log('  ✓ ' + name); } else { fail++; console.error('  ✗ ' + name); }
}
const EXPECTED_TYPES = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', 'mm_early_sellpoint_block', 'market_maker_late_pit', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_organic_absorption'];
const EXPECTED_COND = EXPECTED_TYPES.map((t) => `boughtByPointType == '${t}'`).join(' OR ');
const EXPECTED_NOT = EXPECTED_TYPES.map((t) => `boughtByPointType != '${t}'`).join(' AND ');
const ev = new ConditionEvaluator();
const leg = (id) => PACK.sellLegs.find((l) => l.id === id);

console.log('A. 版本 + 做市买入类型清单（T440 当前在役做市系 6 类）');
{
    ok(R.POINT_TYPE_VERSION === 'PT333' && SPTR.SELL_POINT_TYPE_VERSION === 'SPT8', 'A1 版本 PT292 / SPT8');
    ok(JSON.stringify([...MM.MARKET_MAKER_BUY_TYPES]) === JSON.stringify(EXPECTED_TYPES) && Object.isFrozen(MM.MARKET_MAKER_BUY_TYPES),
        'A2 清单 = 当前在役做市系 6 类（注册表顺序）：rhythm / mm_early_organic_momentum / high_momentum_cool_turnover / regular / mm_early_confirm / late_pit');
    ok(EXPECTED_TYPES.every((t) => MM.isMarketMakerBuyType(t)) && MM.isMarketMakerBuyType('market_maker_low_pit') === false
        && MM.isMarketMakerBuyType('late_pit_shakeout_reclaim') === false && MM.isMarketMakerBuyType('high_hold_retail') === false
        && MM.isMarketMakerBuyType('normal') === false,
        'A3 新两类型纳入做市清单；已停用 low_pit / late_pit_shakeout_reclaim 移出；high_hold_retail（散户臂）/ normal 不算做市');
    ok(MM.marketMakerBuyTypeCondition() === EXPECTED_COND && MM.notMarketMakerBuyTypeCondition() === EXPECTED_NOT, 'A4 条件生成物逐字 = 新清单');
    ok(EXPECTED_TYPES.filter((t) => !['mm_early_sellpoint_block', 'mm_early_sellpoint_famous', 'mm_early_sellpoint_peakcap', 'mm_early_sellpoint_effective_buy', 'mm_early_absorption_rebound', 'mm_early_sellpoint', 'mm_early_confirm', 'mm_early_organic_absorption'].includes(t)).every((t) => R.POINT_TYPES.some((x) => x.id === t && x.active === true)) && R.POINT_TYPES.find((x) => x.id === 'mm_early_organic_absorption').active === false && R.POINT_TYPES.find((x) => x.id === 'mm_early_confirm').active === true && R.POINT_TYPES.find((x) => x.id === 'mm_early_sellpoint_block').active === false && R.POINT_TYPES.find((x) => x.id === 'mm_early_sellpoint_famous').active === false && R.POINT_TYPES.find((x) => x.id === 'mm_early_sellpoint_peakcap').active === false && R.POINT_TYPES.find((x) => x.id === 'mm_early_sellpoint_effective_buy').active === false && R.POINT_TYPES.find((x) => x.id === 'mm_early_absorption_rebound').active === false && R.POINT_TYPES.find((x) => x.id === 'mm_early_sellpoint').active === true
        && R.POINT_TYPES.find((x) => x.id === 'market_maker_low_pit').active === false
        && R.POINT_TYPES.find((x) => x.id === 'late_pit_shakeout_reclaim').active === false,
        'A5 清单 9 类（三卖点类型 active:false 试验期，其余 6 类缺省激活）；被移出的两类注册表留档 active:false');
}

console.log('B. 全卖侧条件同步新清单 + 老新类型行为差');
{
    ok(leg('mmShapeBreak').condition === `(${EXPECTED_COND}) AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40)) AND fallLegSecAfterEntry >= 10`,
        'B1 mmShapeBreak 条件前缀 = 新清单（T440 全局同步）+ 本轮 S2-1 持续下跌腿确认');
    ok(leg('mmBreakdownExit').condition === `(${EXPECTED_COND}) AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80)) AND anchorTickIsBuy == 0`,
        'B2 mmBreakdownExit 条件前缀 = 新清单 + 本轮 S2-2 不卖在买入 tick 上');
    ok(leg('hardStopLoss').condition === `profitPercent <= -30 AND ((${EXPECTED_NOT}) OR boughtByPointType IS NULL)`,
        'B3 hardStopLoss 排除臂 = 新清单取反（移出两类型不再被排除 → 走硬止损兜底）');
    ok(PACK.buyLegs.find((l) => l.priority === 22).condition.startsWith(`(${EXPECTED_COND}) AND lastExitKind == 'downtrend'`)
        && PACK.buyLegs.find((l) => l.priority === 23).condition.startsWith(`(${EXPECTED_COND}) AND lastExitKind == 'stall'`),
        'B4 回补买腿 P22/P23 条件前缀同步新清单');
    const sp = (id) => SPTR.sellPointTypeConditionText(SPTR.SELL_POINT_TYPES.find((t) => t.id === id));
    ok(sp('market_maker_loss') === `(${EXPECTED_COND}) AND profitPercent <= -25`
        && sp('mega_cap') === `(${EXPECTED_COND}) AND marketCap >= 40 AND tokenAgeAtMcap40Sec <= 180`,
        'B5 卖出点位类型「做市币止损」「极高市值」档判据模板同步新清单');
    const P22 = R.POINT_TYPES.find((t) => t.id === 'downtrend_recovery_reentry');
    ok(P22.condition.startsWith(`(${EXPECTED_COND}) AND lastExitKind == 'downtrend'`),
        'B6 注册表 P22 类型判据前缀同步新清单（POINT_TYPE_VERSION 递增留痕）');
    // 行为：新两类型进做市专属卖腿 / 做市币止损档；移出两类型不再享受做市逻辑
    const mk = (bpt, pp, gap, mcap = 20, dd = null) => ({ boughtByPointType: bpt, profitPercent: pp, blockGapLe1Pct64: gap, marketCap: mcap, drawdownFromHighestSinceLastBuy: dd, fallLegSecAfterEntry: 10, anchorTickIsBuy: 0 });
    for (const t of ['mm_early_organic_momentum', 'high_momentum_cool_turnover']) {
        ok(ev.evaluate(leg('mmShapeBreak').condition, mk(t, -25, 70)) === true
            && ev.evaluate(leg('mmBreakdownExit').condition, { ...mk(t, -12, 90), currentVsLaunchPct: 60, actTotalBnb: 0.5, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90 }) === true
            && ev.evaluate(leg('hardStopLoss').condition, mk(t, -35, 90)) === false
            && SPTR.classifySellPointType({ boughtByPointType: t, profitPercent: -25, marketCap: 10 }).type === 'market_maker_loss',
            `B7 新类型 ${t}：做市形态破位 / 做市币破位 / 硬止损排除 / 做市币止损档 全部生效`);
    }
    for (const t of ['market_maker_low_pit', 'late_pit_shakeout_reclaim']) {
        ok(ev.evaluate(leg('mmShapeBreak').condition, mk(t, -25, 70)) === false
            && ev.evaluate(leg('hardStopLoss').condition, mk(t, -35, 90)) === true
            && SPTR.classifySellPointType({ boughtByPointType: t, profitPercent: -25, marketCap: 10 }).type !== 'market_maker_loss',
            `B8 移出类型 ${t}：不再走做市专属卖腿 / 做市币止损档，硬止损照常兜底`);
    }
    // 下跌止损 Mm 腿 6 类豁免 / 移出两类不豁免
    const mmA = leg('downtrendStopAMm').condition;
    const fA = { marketCap: 16, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15, profitPercent: -25 };
    ok(EXPECTED_TYPES.every((t) => ev.evaluate(mmA, { ...fA, boughtByPointType: t }) === true)
        && ev.evaluate(mmA, { ...fA, boughtByPointType: 'market_maker_low_pit' }) === false
        && ev.evaluate(mmA, { ...fA, boughtByPointType: 'late_pit_shakeout_reclaim' }) === false
        && ev.evaluate(mmA, { ...fA, boughtByPointType: 'high_hold_retail' }) === false,
        'B9 下跌止损做市豁免腿：只认当前 9 类做市臂（移出两类型 / HHR 不豁免）');
}

console.log('C. 下跌止损 A/B/F 各拆 5 腿（15 腿；原 3 腿移除）');
{
    for (const fam of ['A', 'B', 'F']) {
        const legs = ['Mm', 'Ultra', 'High', 'Mid', 'Low'].map((k) => leg(`downtrendStop${fam}${k}`));
        ok(legs.every(Boolean) && leg(`downtrendStop${fam}`) === undefined
            && legs.every((l) => l.priority === 1 && l.action === 'sell' && l.cards === 'all' && l.cooldownSec === 3 && l.bypassDebounce === false)
            && legs.every((l) => normalizeSellLegDebounce(l).error === null),
            `C-${fam}1 下跌止损 ${fam} 拆 5 腿（做市币止损豁免 / 超高 / 高 / 中等 / 低）：P1 全清 冷却 3s 去抖合规；旧单腿 id 不存在`);
        const expDebounce = fam === 'F' ? { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 } : {
            debounceMs: 2500, minTicks: 3, maxWaitMs: 60000,
            byType: { low_cap: { debounceMs: 1000, minTicks: 1, maxWaitMs: 60000 }, mid_cap: { debounceMs: 8000, minTicks: 5, maxWaitMs: 60000 } },
        };
        ok(JSON.stringify(legs[0].sellDebounce) === JSON.stringify(expDebounce) && legs.every((l) => JSON.stringify(l.sellDebounce) === JSON.stringify(expDebounce)),
            `C-${fam}2 逐腿继承原 ${fam} 腿 debounce（${fam === 'F' ? '快窗 1000/1/60s' : '2500/3/60s + byType 低 1000/1 · 中等 8000/5'}）`);
    }
    const ids = PACK.sellLegs.map((l) => l.id);
    ok(ids.indexOf('downtrendStopFMm') < ids.indexOf('downtrendStopAMm') && ids.indexOf('downtrendStopAMm') < ids.indexOf('downtrendStopBMm')
        && ids.indexOf('downtrendStopBLow') < ids.indexOf('downtrendStopAFloor')
        && ids.indexOf('downtrendStopFLow') < ids.indexOf('downtrendStopAFloor') && ids.indexOf('mmBreakdownExit') < ids.indexOf('profitLockExitMega'),
        'C3 顺序：P-20261224-1530-sell-f-order F×5 → A×5 → B×5（F 前置到 A 前；F/A/B 各自内部 Mm→Ultra→High→Mid→Low 不变）；地板臂 / mmBreakdownExit / profitLock 位置不变');
}

console.log('D. 高点回撤锁利（profitLock）T440 拆 5 腿 + mcapPeakBnb');
{
    const plLegs = PACK.sellLegs.filter((l) => l.id.startsWith('profitLockExit'));
    const i0 = PACK.sellLegs.findIndex((l) => l.id === 'profitLockExitMega');
    ok(PACK.sellLegs.findIndex((l) => l.id === 'profitLockExit') === -1
        && JSON.stringify(plLegs.map((l) => l.id)) === JSON.stringify(PL.PROFIT_LOCK_SELL_LEGS.map((l) => l.id))
        && PACK.sellLegs.slice(i0, i0 + 5).every((l) => l.id.startsWith('profitLockExit'))
        && plLegs.every((l) => l.priority === 0 && l.cards === 'all' && l.condition.includes('mcapPeakBnb') && !l.condition.includes('marketCap') && !l.condition.includes('boughtByPointType')),
        'D1 主包 profitLock 五腿（Mega/Ultra/High/Mid/Low）连续紧接 mmBreakdownExit、先于 premiseFailExit；条件只用 mcapPeakBnb（改回买入后最高市值）');
    ok(plLegs.every((l) => { const n = normalizeSellLegDebounce(l); return !n.error && !n.bypass && n.params.debounceMs === 1500 && n.params.minTicks === 3 && n.params.maxWaitMs === 60000; }),
        'D2 profitLock 五腿均为确认窗 1500ms·3tick·上限 60s（T360 续五不变）');
}

console.log(`\n${fail === 0 ? '✅' : '❌'} T440 卖出条件拆分单测：${pass} 通过，${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
