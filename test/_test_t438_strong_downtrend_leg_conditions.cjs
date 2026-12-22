#!/usr/bin/env node
/**
 * 单测：T438 强下跌趋势门删除 + 强度线并入下跌止损卖腿 condition（零 DB 零网络）
 *
 *   背景（2026-12-21 用户裁定）：卖出过滤门「强下跌趋势（下跌止损信号须够强）」strong_downtrend_hold
 *   在触发下跌腿（A/B/F）后再用门控检查下跌腿强度、不够强挡住——改为把强度线直接写进下跌止损 A/B/F
 *   三条卖腿 condition（低 / 地板不设线；floor 腿零改动）。
 *   T440（2026-12-21 用户裁定「卖出条件……根据当前的买入臂改一下，也拆分一下」）后该大条件按分支拆成
 *   15 条独立卖腿（A/B/F × 做市币止损豁免 + 超高/高/中等/低市值 4 档），本单测锁定：
 *   A) 门层 / 注册表 / 主包形状（SG8 / SPT8；A/B/F 各 5 腿；floor 腿与 profitLock 零改动）
 *   B) 等价性：旧 T438 大条件（基础 AND [做市币止损豁免 OR 四市值档强度线]）≡ 拆后每族 5 腿 union
 *      （基础腿条件成立时逐帧对拍；含因子缺失 / null / 边界）
 *   C) 案源帧：高市值弱下跌（旧门会拦）在新条件下不触发；够强才触发；中等档短线在涨 / 主动买占优被拦
 */
'use strict';

const assert = require('assert');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { marketMakerBuyTypeCondition } = require('../src/market-analysis/market-maker-types');
const SPTR = require('../src/market-analysis/sell-point-type-router');
const SGL = require('../src/trading-engine/core/sell-gate-layer');
const { PACK_DEFINITION } = require('../scripts/deploy-trading-strategy.cjs');

let pass = 0;
let fail = 0;
function ok(cond, name) {
    if (cond) { pass++; } else { fail++; console.error(`❌ ${name}`); }
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const MM = marketMakerBuyTypeCondition();
const MM_BPTS = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit'];
const isMM = (b) => MM_BPTS.includes(b);

// 拆后每族 5 条独立卖腿（T440：Mm / Ultra / High / Mid / Low）
const famLegs = (fam) => ['Mm', 'Ultra', 'High', 'Mid', 'Low'].map((k) => PACK_DEFINITION.sellLegs.find((l) => l.id === `downtrendStop${fam}${k}`));
const A = famLegs('A'); const B = famLegs('B'); const F = famLegs('F');
const AF = PACK_DEFINITION.sellLegs.find((l) => l.id === 'downtrendStopAFloor');
const BF = PACK_DEFINITION.sellLegs.find((l) => l.id === 'downtrendStopBFloor');
const PL_LEGS = PACK_DEFINITION.sellLegs.filter((l) => l.id.startsWith('profitLockExit'));

// 旧 T438 大条件（v176 形态；做市类型清单按 T440 现行 6 类——拆分本身必须逐帧等价）
const NOT_UPTREND = '(chg5Pct <= 0 OR chg5Pct IS NULL) AND (actBuyBnb <= actSellBnb OR actBuyBnb IS NULL OR actSellBnb IS NULL)';
const T438_GATE = '('
    + `((${MM}) AND profitPercent <= -25)`
    + ' OR (marketCap >= 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30)'
    + ' OR (marketCap >= 13.4 AND marketCap < 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20)'
    + ` OR (marketCap >= 8.1 AND marketCap < 13.4 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND ${NOT_UPTREND})`
    + ' OR (marketCap >= 6 AND marketCap < 8.1)'
    + ')';
const OLD_A = 'marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND ' + T438_GATE;
const OLD_B = 'marketCap >= 6 AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25 AND ' + T438_GATE;
const OLD_F = 'marketCap >= 6 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0 AND ' + T438_GATE;

console.log('A. 形状（SG8 / SPT8 / 主包 v177 拆分腿）');
{
    ok(SGL.SELL_GATE_LAYER_VERSION === 'SG8' && !SGL.SELL_GATE_CHAIN.includes('strong_downtrend_hold')
        && !('strong_downtrend_hold' in SGL.SELL_GATES) && SGL.SELL_GATE_CHAIN.length === 7,
        'A1 门层 SG8：强下跌趋势门已从门链 / 注册表删除（7 门）');
    ok(SPTR.SELL_POINT_TYPE_VERSION === 'SPT8' && !('STRONG_DOWNTREND_LINES' in SPTR)
        && SPTR.SELL_POINT_TYPES.every((t) => !('strongDowntrend' in t.policy)),
        'A2 卖出点位类型注册表 SPT8：policy.strongDowntrend 维度与强度线常量已删除');
    ok([...A, ...B, ...F].every((l) => !!l) && PACK_DEFINITION.sellLegs.every((l) => !['downtrendStopA', 'downtrendStopB', 'downtrendStopF'].includes(l.id)),
        'A3 下跌止损 A/B/F 三单腿已按 T440 拆成 15 条（各 5 条：做市币止损豁免 / 超高 / 高 / 中等 / 低）；旧单腿 id 不存在');
    ok(AF.condition === '(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15'
        && BF.condition === '(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25',
        'A4 地板腿 A/B 零改动（地板 / 低市值档原强下跌线未启用 → 条件保持只含基础线）');
    ok(PL_LEGS.length === 5 && PL_LEGS.every((l) => !l.condition.includes('fallLegSec') && l.condition.includes('drawdownFromHighestSinceLastBuy')),
        'A5 非下跌腿（高点回撤锁利五腿，T440 拆 5 + 分档基准 mcapPeakBnb）不引用 fallLegSec 签名、不受本门链影响');
    ok(A[0].condition === `marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND (${MM}) AND profitPercent <= -25`
        && B[0].condition.includes('AND profitPercent <= -25')
        && F[0].condition.includes('AND anchorTickIsBuy == 0 AND (') && F[0].condition.includes('AND profitPercent <= -25')
        && A[2].condition === 'marketCap >= 13.4 AND marketCap < 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20'
        && A[3].condition.includes('chg5Pct <= 0 OR chg5Pct IS NULL') && A[3].condition.includes('actBuyBnb <= actSellBnb OR actBuyBnb IS NULL OR actSellBnb IS NULL')
        && A[4].condition === 'marketCap >= 6 AND marketCap < 8.1 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15',
        'A6 拆后腿构成：做市币止损豁免（T440 现行 6 做市类型）+ 超高 30·30 / 高 30·20 / 中等 15·15 + 短线未涨且主动买≤卖 / 低 6~8.1 不设线（B 深度 25 支配高/中等档；F 带 anchor==0）');
    const ev = new ConditionEvaluator();
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    const bad = [...A, ...B, ...F, AF, BF].map((l) => [l.id, ev.validateCondition(ev.parseCondition(l.condition), keys).errors]).filter(([, e]) => e.length);
    ok(bad.length === 0, `A7 A/B/F 15 腿 + floor 条件均可解析且引用键全在 FA 因子集${bad.length ? '：' + JSON.stringify(bad) : ''}`);
    ok(PACK_DEFINITION.sellLegs.length === 40, 'A8 主包卖腿 40 条（T443 39 条 + P-20261222-0406 末位 highProfitNoBackingExit）');
}

console.log('B. 等价性：T438 旧大条件 ≡ 拆后每族 5 腿 union（基础腿成立时逐帧对拍）');
{
    const ev = new ConditionEvaluator();
    const ast = {
        A_old: ev.parseCondition(OLD_A), B_old: ev.parseCondition(OLD_B), F_old: ev.parseCondition(OLD_F),
        A: A.map((l) => ev.parseCondition(l.condition)), B: B.map((l) => ev.parseCondition(l.condition)), F: F.map((l) => ev.parseCondition(l.condition)),
    };
    const caps = [null, undefined, NaN, 5.99, 6, 7.5, 8.09, 8.1, 10, 13.39, 13.4, 16, 26.99, 27, 40, 50];
    const secs = [null, undefined, 0, 4.99, 5, 14.99, 15, 29.99, 30, 45];
    const deps = [null, undefined, 0, 14.99, 15, 19.99, 20, 24.99, 25, 29.99, 30, 40];
    const bpts = [undefined, 'steady_trend_climb', 'market_maker_rhythm_pit', 'market_maker_regular_pit', 'mm_early_confirm',
        'market_maker_late_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'market_maker_low_pit', 'late_pit_shakeout_reclaim'];
    const pps = [undefined, -30, -25, -24.99, 0];
    let frames = 0; let bad = null; let trig = 0;
    for (const bpt of bpts) for (const pp of pps) for (const cap of caps) for (const sec of secs) for (const dep of deps) {
        const combos = isNum(cap) && cap >= 8.1 && cap < 13.4
            ? [[-1, 0, 0], [0.5, 0, 0], [-1, 0.5, 0.1], [0.5, 0.5, 0.1], [null, null, null], [-1, null, null], [null, 0, 0.1]]
            : [[-1, 0, 0], [0.5, 0.5, 0.1], [null, null, null]];
        for (const [chg, ab, as] of combos) {
            const f = { boughtByPointType: bpt, profitPercent: pp, marketCap: cap, fallLegSecAfterEntry: sec, fallLegDepthPctAfterEntry: dep,
                chg5Pct: chg, actBuyBnb: ab, actSellBnb: as, anchorTickIsBuy: 0 };
            for (const k of ['A', 'B', 'F']) {
                const expect = ev.evaluate(ast[k + '_old'], f) === true;
                const got = ast[k].some((a) => ev.evaluate(a, f) === true);
                if (got) trig++;
                frames++;
                if (got !== expect) bad = bad || { k, f, got, expect };
            }
        }
    }
    ok(bad === null, `B1 等价性对拍 ${frames} 帧（A/B/F × 市值 16 档 × 强度 × 买卖类型 10 种 × 盈利 × 中等档涨/买组合）：拆后 5 腿 union == T438 旧大条件（触发 ${trig} 帧）${bad ? '：' + JSON.stringify(bad) : ''}`);
    ok(!F.some((l) => ev.evaluate(ev.parseCondition(l.condition), { marketCap: 6, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 1 }))
        && F.some((l) => ev.evaluate(ev.parseCondition(l.condition), { marketCap: 6, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 0 })),
        'B2 F 腿 anchorTickIsBuy == 0 子句保留（买入 tick 上不触发；T309 不卖在买入点）');
}

console.log('C. 案源帧与各档真值（强度线在拆分腿 condition 里生效）');
{
    const ev = new ConditionEvaluator();
    const ast = {
        A: A.map((l) => ev.parseCondition(l.condition)),
        B: B.map((l) => ev.parseCondition(l.condition)),
        F: F.map((l) => ev.parseCondition(l.condition)),
    };
    const hit = (fam, f) => ast[fam].some((a) => ev.evaluate(a, f) === true);
    const base = { profitPercent: 20, marketCap: 16, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20, chg5Pct: -1, actBuyBnb: 0, actSellBnb: 0.2, boughtByPointType: 'steady_trend_climb', anchorTickIsBuy: 0 };
    ok(hit('A', { ...base, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === false
        && hit('A', { ...base, fallLegSecAfterEntry: 29.99, fallLegDepthPctAfterEntry: 25 }) === false
        && hit('A', { ...base, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 19.99 }) === false
        && hit('A', { ...base, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20 }) === true,
        'C1 高市值（13.4~27）A 腿：须 ≥30s ∧ ≥20%（恰线过；差一点不触发）');
    ok(hit('A', { ...base, marketCap: 27, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 29.99 }) === false
        && hit('A', { ...base, marketCap: 27, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 30 }) === true
        && hit('A', { ...base, marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 10, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 30 }) === true,
        'C2 超高（≥27）/ 极高（做市票 ≥40 ∧ 首达 ≤180s）A 腿：须 ≥30s ∧ ≥30%');
    const mid = { ...base, marketCap: 10, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 };
    ok(hit('A', mid) === true
        && hit('A', { ...mid, chg5Pct: 0.5 }) === false
        && hit('A', { ...mid, actBuyBnb: 0.5, actSellBnb: 0.1 }) === false
        && hit('A', { ...mid, chg5Pct: 0, actBuyBnb: 0.1, actSellBnb: 0.1 }) === true
        && hit('A', { ...mid, chg5Pct: null, actBuyBnb: null, actSellBnb: null }) === true
        && hit('A', { ...mid, fallLegSecAfterEntry: 14.99 }) === false,
        'C3 中等（8.1~13.4）A 腿：≥15s ∧ ≥15% ∧ 非短线在涨（chg5Pct>0 拦）∧ 主动买≤卖（买>卖拦；null 证据不算在涨）');
    ok(hit('B', { ...base, marketCap: 10, fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 30 }) === false
        && hit('B', { ...base, marketCap: 10, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 25 }) === true,
        'C4 中等 B 腿：0s·25% ∩ 强度线 15s·15% → 有效 ≥15s ∧ ≥25%（5s·30% 不触发）');
    ok(hit('B', { ...base, marketCap: 16, fallLegSecAfterEntry: 29.99, fallLegDepthPctAfterEntry: 30 }) === false
        && hit('B', { ...base, marketCap: 16, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 25 }) === true,
        'C5 高市值 B 腿：0s·25% ∩ 30s·20% → 有效 ≥30s ∧ ≥25%');
    ok(hit('A', { ...base, marketCap: 7, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === true
        && hit('B', { ...base, marketCap: 7, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 25 }) === true,
        'C6 低市值（6~8.1）：不设强度线（A 15·15 / B 0·25 照常触发）');
    ok(hit('A', { ...base, marketCap: 16, boughtByPointType: 'market_maker_regular_pit', profitPercent: -25, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === true
        && hit('A', { ...base, marketCap: 16, boughtByPointType: 'market_maker_regular_pit', profitPercent: -24.99, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === false
        && hit('A', { ...base, marketCap: 16, boughtByPointType: 'steady_trend_climb', profitPercent: -25, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === false,
        'C7 做市币止损档豁免：做市买入类型 ∧ profitPercent ≤ -25 → 不受强度线限制（恰线 -25 豁免 / -24.99 不豁免 / 非做市类型不豁免）');
    ok(hit('A', { ...base, marketCap: 16, fallLegSecAfterEntry: null, fallLegDepthPctAfterEntry: null }) === false
        && hit('A', { ...base, marketCap: 16, fallLegSecAfterEntry: null, fallLegDepthPctAfterEntry: 40 }) === false,
        'C8 因子缺失（fallLegSecAfterEntry / fallLegDepthPctAfterEntry null 或缺键）：高市值不触发（无证据不算强）');
    ok(PL_LEGS.every((l) => !l.condition.includes('fallLegSec'))
        && PL_LEGS.some((l) => ev.evaluate(ev.parseCondition(l.condition), { mcapPeakBnb: 16, drawdownFromHighestSinceLastBuy: -30 })) === true,
        'C9 高点回撤锁利五腿（T440）条件不引用 fallLegSec、不受本门链影响（按 mcapPeakBnb 分档）');
}

console.log(`\nT438 强下跌趋势门删除（强度线并入卖腿）单测：${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
