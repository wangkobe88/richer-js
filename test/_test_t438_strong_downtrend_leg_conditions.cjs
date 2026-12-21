#!/usr/bin/env node
/**
 * 单测：T438 强下跌趋势门删除 + 强度线并入下跌止损卖腿 condition（零 DB 零网络）
 *
 *   背景（2026-12-21 用户裁定）：卖出过滤门「强下跌趋势（下跌止损信号须够强）」strong_downtrend_hold
 *   在触发下跌腿（A/B/F）后再用门控检查下跌腿强度、不够强挡住——改为把强度线直接写进下跌止损 A/B/F
 *   三条卖腿 condition（低 / 地板不设线；floor 腿零改动）。本单测锁定：
 *   A) 门层 / 注册表 / 主包形状（SG8 / SPT7；A/B/F 尾部=DOWNTREND_STRONG_GATE；floor 腿与 profitLockExit 零改动）
 *   B) 等价性：旧门强度判据（SPT6 强度线 30·30 / 30·20 / 15·15+blockIfUptrend + 做市币止损档豁免）
 *      ≡ 新卖腿 condition 中的强度要求（基础腿条件成立时逐帧对拍；含因子缺失 / null / 边界）
 *   C) 案源帧：高市值弱下跌（旧门会拦）在新条件下不触发；够强才触发；中等档短线在涨 / 主动买占优被拦
 */
'use strict';

const assert = require('assert');
const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator');
const { marketMakerBuyTypeCondition } = require('../src/market-analysis/market-maker-types');
const SPTR = require('../src/market-analysis/sell-point-type-router');
const SGL = require('../src/trading-engine/core/sell-gate-layer');
const { PACK_DEFINITION, DOWNTREND_STRONG_GATE } = require('../scripts/deploy-trading-strategy.cjs');

let pass = 0;
let fail = 0;
function ok(cond, name) {
    if (cond) { pass++; } else { fail++; console.error(`❌ ${name}`); }
}
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const MM_BPTS = ['market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit', 'late_pit_shakeout_reclaim'];
const isMM = (b) => MM_BPTS.includes(b);

const legOf = (id) => PACK_DEFINITION.sellLegs.find((l) => l.id === id);
const A = legOf('downtrendStopA');
const B = legOf('downtrendStopB');
const F = legOf('downtrendStopF');
const AF = legOf('downtrendStopAFloor');
const BF = legOf('downtrendStopBFloor');
const PL = legOf('profitLockExit');

console.log('A. 形状（SG8 / SPT7 / 主包 v176 腿条件）');
{
    ok(SGL.SELL_GATE_LAYER_VERSION === 'SG8' && !SGL.SELL_GATE_CHAIN.includes('strong_downtrend_hold')
        && !('strong_downtrend_hold' in SGL.SELL_GATES) && SGL.SELL_GATE_CHAIN.length === 7,
        'A1 门层 SG8：强下跌趋势门已从门链 / 注册表删除（7 门）');
    ok(SPTR.SELL_POINT_TYPE_VERSION === 'SPT7' && !('STRONG_DOWNTREND_LINES' in SPTR)
        && SPTR.SELL_POINT_TYPES.every((t) => !('strongDowntrend' in t.policy)),
        'A2 卖出点位类型注册表 SPT7：policy.strongDowntrend 维度与强度线常量已删除');
    const baseA = 'marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15';
    const baseB = 'marketCap >= 6 AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25';
    const baseF = 'marketCap >= 6 AND fallLegSecAfterEntry >= 5 AND fallLegDepthPctAfterEntry >= 15 AND anchorTickIsBuy == 0';
    ok(A.condition === baseA + ' AND ' + DOWNTREND_STRONG_GATE
        && B.condition === baseB + ' AND ' + DOWNTREND_STRONG_GATE
        && F.condition === baseF + ' AND ' + DOWNTREND_STRONG_GATE,
        'A3 下跌止损 A/B/F 三腿：基础条件不变＋尾部追加 DOWNTREND_STRONG_GATE（按市值档的强度线 + 做市币止损档豁免）');
    ok(AF.condition === '(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15'
        && BF.condition === '(marketCap < 6 OR marketCap IS NULL) AND fallLegSecAfterEntry >= 0 AND fallLegDepthPctAfterEntry >= 25',
        'A4 地板腿 A/B 零改动（地板 / 低市值档原强下跌线未启用 → 条件保持只含基础线）');
    ok(PL && !PL.condition.includes('fallLegSec') && !PL.condition.includes('DOWNTREND') && PL.condition.includes('drawdownFromHighestSinceLastBuy'),
        'A5 非下跌腿（高点回撤锁利 profitLockExit）条件零改动（不含 fallLegSec 签名，本就不受该门管）');
    const gate = DOWNTREND_STRONG_GATE;
    ok(gate.includes(marketMakerBuyTypeCondition()) && gate.includes('profitPercent <= -25')
        && gate.includes('marketCap >= 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 30')
        && gate.includes('marketCap >= 13.4 AND marketCap < 27 AND fallLegSecAfterEntry >= 30 AND fallLegDepthPctAfterEntry >= 20')
        && gate.includes('marketCap >= 8.1 AND marketCap < 13.4 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15')
        && gate.includes('chg5Pct <= 0 OR chg5Pct IS NULL') && gate.includes('actBuyBnb <= actSellBnb OR actBuyBnb IS NULL OR actSellBnb IS NULL')
        && gate.includes('marketCap >= 6 AND marketCap < 8.1'),
        'A6 DOWNTREND_STRONG_GATE 构成：做市币止损档豁免 + 超高 30·30 / 高 30·20 / 中等 15·15 + 短线未涨且主动买≤卖 / 低 6~8.1 不设线');
    const ev = new ConditionEvaluator();
    const keys = new FourMemeFactorAggregator({}).getFactorKeys();
    const bad = [A, B, F, AF, BF].map((l) => [l.id, ev.validateCondition(ev.parseCondition(l.condition), keys).errors]).filter(([, e]) => e.length);
    ok(bad.length === 0, `A7 A/B/F/floor 条件均可解析且引用键全在 FA 因子集${bad.length ? '：' + JSON.stringify(bad) : ''}`);
    ok(PACK_DEFINITION.sellLegs.length === 22, 'A8 主包卖腿 22 条（未增删腿；只改 A/B/F 三条 condition）');
}

console.log('B. 等价性：旧强下跌趋势门判据 ≡ 新卖腿强度要求（基础腿成立时逐帧对拍）');
{
    const ev = new ConditionEvaluator();
    const ast = { A: ev.parseCondition(A.condition), B: ev.parseCondition(B.condition), F: ev.parseCondition(F.condition) };
    // 旧 SPT6 强度线（删除前 sell-point-type-router STRONG_DOWNTREND_LINES）：
    //   mega/ultra {30,30} / high {30,20} / mid {15,15,blockIfUptrend:true} / low+normal 无
    //   旧门 hit = 下跌腿 ∧ ¬直线砸盘(未启用) ∧ ¬低档豁免 ∧ (强度不够 ∨ blockIfUptrend ∧ (chg5>0 ∨ 买>卖))
    //   类型阶梯首匹配：market_maker_loss（做市类型 ∧ pp≤-25）→ 无 strongDowntrend（门不激活）
    function oldStrongGateBlocked(f) {
        if (isMM(f.boughtByPointType) && isNum(f.profitPercent) && f.profitPercent <= -25) return false;
        let line = null;
        if (isMM(f.boughtByPointType) && isNum(f.marketCap) && f.marketCap >= 40 && isNum(f.tokenAgeAtMcap40Sec) && f.tokenAgeAtMcap40Sec <= 180) line = { s: 30, d: 30 };
        else if (isNum(f.marketCap) && f.marketCap >= 27) line = { s: 30, d: 30 };
        else if (isNum(f.marketCap) && f.marketCap >= 13.4) line = { s: 30, d: 20 };
        else if (isNum(f.marketCap) && f.marketCap >= 8.1) line = { s: 15, d: 15, blockIfUptrend: true };
        else return false;
        const strong = isNum(f.fallLegSecAfterEntry) && f.fallLegSecAfterEntry >= line.s
            && isNum(f.fallLegDepthPctAfterEntry) && f.fallLegDepthPctAfterEntry >= line.d;
        const uptrend = (isNum(f.chg5Pct) && f.chg5Pct > 0)
            || (isNum(f.actBuyBnb) && isNum(f.actSellBnb) && f.actBuyBnb > f.actSellBnb);
        return !strong || (!!line.blockIfUptrend && uptrend);
    }
    const baseRule = {
        A: (f) => isNum(f.marketCap) && f.marketCap >= 6 && isNum(f.fallLegSecAfterEntry) && f.fallLegSecAfterEntry >= 15 && isNum(f.fallLegDepthPctAfterEntry) && f.fallLegDepthPctAfterEntry >= 15,
        B: (f) => isNum(f.marketCap) && f.marketCap >= 6 && isNum(f.fallLegSecAfterEntry) && f.fallLegSecAfterEntry >= 0 && isNum(f.fallLegDepthPctAfterEntry) && f.fallLegDepthPctAfterEntry >= 25,
        F: (f) => isNum(f.marketCap) && f.marketCap >= 6 && isNum(f.fallLegSecAfterEntry) && f.fallLegSecAfterEntry >= 5 && isNum(f.fallLegDepthPctAfterEntry) && f.fallLegDepthPctAfterEntry >= 15 && f.anchorTickIsBuy === 0,
    };
    const caps = [null, undefined, NaN, 5.99, 6, 7.5, 8.09, 8.1, 10, 13.39, 13.4, 16, 26.99, 27, 40, 50];
    const secs = [null, undefined, 0, 4.99, 5, 14.99, 15, 29.99, 30, 45];
    const deps = [null, undefined, 0, 14.99, 15, 19.99, 20, 24.99, 25, 29.99, 30, 40];
    const chg5s = [null, undefined, -1, 0, 0.5];
    const buys = [null, undefined, 0, 0.1, 0.5];
    const sells = [null, undefined, 0, 0.1, 0.5];
    const bpts = [undefined, 'steady_trend_climb', 'market_maker_regular_pit', 'mm_early_confirm'];
    const pps = [undefined, -30, -25, -24.99, 0];
    let frames = 0; let bad = null; let oldBlockedFrames = 0; let newTrigFrames = 0;
    for (const bpt of bpts) for (const pp of pps) for (const cap of caps) for (const sec of secs) for (const dep of deps) {
        // 为控规模：chg5/买卖在中等档与固定抽样组合；其余档只取一组（不影响等价性，另在 C 段逐一覆盖）
        const combos = isNum(cap) && cap >= 8.1 && cap < 13.4
            ? [[-1, 0, 0], [0.5, 0, 0], [-1, 0.5, 0.1], [0.5, 0.5, 0.1], [null, null, null], [-1, null, null], [null, 0, 0.1]]
            : [[-1, 0, 0], [0.5, 0.5, 0.1], [null, null, null]];
        for (const [chg, ab, as] of combos) {
            const f = { boughtByPointType: bpt, profitPercent: pp, marketCap: cap, fallLegSecAfterEntry: sec, fallLegDepthPctAfterEntry: dep,
                chg5Pct: chg, actBuyBnb: ab, actSellBnb: as, anchorTickIsBuy: 0 };
            const oldB = oldStrongGateBlocked(f);
            if (oldB) oldBlockedFrames++;
            for (const k of ['A', 'B', 'F']) {
                const baseTrue = baseRule[k](f);
                const expect = baseTrue && !oldB;
                const got = ev.evaluate(ast[k], f) === true;
                if (got) newTrigFrames++;
                frames++;
                if (got !== expect) { bad = bad || { k, f, got, expect, oldB }; }
            }
        }
    }
    ok(bad === null, `B1 等价性对拍 ${frames} 帧（A/B/F × 市值 16 档 × 首达/强度 × 买卖类型 × 盈利 × 中等档涨/买组合）：新 condition == 旧基础腿 ∧ ¬旧强下跌趋势门（旧门会拦 ${oldBlockedFrames} 帧；新条件触发 ${newTrigFrames} 帧）${bad ? '：' + JSON.stringify(bad) : ''}`);
    // F 的 anchorTickIsBuy==0 子句：anchor=1 → 三腿都不触发
    ok(ev.evaluate(ast.F, { marketCap: 6, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 1 }) === false
        && ev.evaluate(ast.F, { marketCap: 6, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 15, anchorTickIsBuy: 0 }) === true,
        'B2 F 腿 anchorTickIsBuy == 0 子句保留（买入 tick 上不触发；T309 不卖在买入点）');
}

console.log('C. 案源帧与各档真值（旧门删后强度线在腿 condition 里生效）');
{
    const ev = new ConditionEvaluator();
    const ast = { A: ev.parseCondition(A.condition), B: ev.parseCondition(B.condition), F: ev.parseCondition(F.condition) };
    const base = { profitPercent: 20, marketCap: 16, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20, chg5Pct: -1, actBuyBnb: 0, actSellBnb: 0.2, boughtByPointType: 'steady_trend_climb', anchorTickIsBuy: 0 };
    // 高市值 A：15s·15% 弱（旧门会拦）→ 新条件 false；30s·20% 恰线 → true
    ok(ev.evaluate(ast.A, { ...base, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === false
        && ev.evaluate(ast.A, { ...base, fallLegSecAfterEntry: 29.99, fallLegDepthPctAfterEntry: 25 }) === false
        && ev.evaluate(ast.A, { ...base, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 19.99 }) === false
        && ev.evaluate(ast.A, { ...base, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 20 }) === true,
        'C1 高市值（13.4~27）A 腿：须 ≥30s ∧ ≥20%（恰线过；差一点不触发——旧门会拦的弱腿现在不触发卖信号）');
    // 超高 / 极高：30s·30%
    ok(ev.evaluate(ast.A, { ...base, marketCap: 27, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 29.99 }) === false
        && ev.evaluate(ast.A, { ...base, marketCap: 27, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 30 }) === true
        && ev.evaluate(ast.A, { ...base, marketCap: 40, boughtByPointType: 'market_maker_regular_pit', tokenAgeAtMcap40Sec: 10, fallLegSecAfterEntry: 40, fallLegDepthPctAfterEntry: 30 }) === true,
        'C2 超高（≥27）/ 极高（做市票 ≥40 ∧ 首达 ≤180s）A 腿：须 ≥30s ∧ ≥30%');
    // 中等：15s·15% + 短线未涨且主动买≤卖；chg5>0 / 买>卖 → false；null 证据不算在涨
    const mid = { ...base, marketCap: 10, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 };
    ok(ev.evaluate(ast.A, mid) === true
        && ev.evaluate(ast.A, { ...mid, chg5Pct: 0.5 }) === false
        && ev.evaluate(ast.A, { ...mid, actBuyBnb: 0.5, actSellBnb: 0.1 }) === false
        && ev.evaluate(ast.A, { ...mid, chg5Pct: 0, actBuyBnb: 0.1, actSellBnb: 0.1 }) === true
        && ev.evaluate(ast.A, { ...mid, chg5Pct: null, actBuyBnb: null, actSellBnb: null }) === true
        && ev.evaluate(ast.A, { ...mid, fallLegSecAfterEntry: 14.99 }) === false,
        'C3 中等（8.1~13.4）A 腿：≥15s ∧ ≥15% ∧ 非短线在涨（chg5Pct>0 拦）∧ 主动买≤卖（买>卖拦；null 证据不算在涨）');
    // 中等 B：0s·25% 基础上加 15s 强度线 → 5s·30% 不触发、15s·25% 触发
    ok(ev.evaluate(ast.B, { ...base, marketCap: 10, fallLegSecAfterEntry: 5, fallLegDepthPctAfterEntry: 30 }) === false
        && ev.evaluate(ast.B, { ...base, marketCap: 10, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 25 }) === true,
        'C4 中等 B 腿：原 0s·25% ∩ 强度线 15s·15% → 有效 ≥15s ∧ ≥25%（5s·30% 不再触发卖信号）');
    // 高市值 B：0s·25% ∩ 30s·20% = 30s·25%
    ok(ev.evaluate(ast.B, { ...base, marketCap: 16, fallLegSecAfterEntry: 29.99, fallLegDepthPctAfterEntry: 30 }) === false
        && ev.evaluate(ast.B, { ...base, marketCap: 16, fallLegSecAfterEntry: 30, fallLegDepthPctAfterEntry: 25 }) === true,
        'C5 高市值 B 腿：0s·25% ∩ 30s·20% → 有效 ≥30s ∧ ≥25%');
    // 低市值（6~8.1）：不设强度线 — A 15s·15% 照触发
    ok(ev.evaluate(ast.A, { ...base, marketCap: 7, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === true
        && ev.evaluate(ast.B, { ...base, marketCap: 7, fallLegSecAfterEntry: 0, fallLegDepthPctAfterEntry: 25 }) === true,
        'C6 低市值（6~8.1）：不设强度线（A 15·15 / B 0·25 照常触发——要的是快）');
    // 做市币止损档豁免：做市买入类型 ∧ profitPercent ≤ -25 → 中商/高商弱腿也触发（旧 market_maker_loss policy 无 strongDowntrend）
    ok(ev.evaluate(ast.A, { ...base, marketCap: 16, boughtByPointType: 'market_maker_regular_pit', profitPercent: -25, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === true
        && ev.evaluate(ast.A, { ...base, marketCap: 16, boughtByPointType: 'market_maker_regular_pit', profitPercent: -24.99, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === false
        && ev.evaluate(ast.A, { ...base, marketCap: 16, boughtByPointType: 'steady_trend_climb', profitPercent: -25, fallLegSecAfterEntry: 15, fallLegDepthPctAfterEntry: 15 }) === false,
        'C7 做市币止损档豁免：做市买入类型 ∧ profitPercent ≤ -25 → 不受强度线限制（恰线 -25 豁免 / -24.99 不豁免 / 非做市类型不豁免）');
    // 因子缺失：无证据不算强 → 高/中档不触发
    ok(ev.evaluate(ast.A, { ...base, marketCap: 16, fallLegSecAfterEntry: null, fallLegDepthPctAfterEntry: null }) === false
        && ev.evaluate(ast.A, { ...base, marketCap: 16, fallLegSecAfterEntry: null, fallLegDepthPctAfterEntry: 40 }) === false,
        'C8 因子缺失（fallLegSecAfterEntry / fallLegDepthPctAfterEntry null 或缺键）：高市值不触发（无证据不算强）');
    // 高点回撤锁利腿（非下跌腿）：不引用 fallLegSec，强下跌门删前就不受管，删后条件零改动
    ok(!PL.condition.includes('fallLegSec') && ev.evaluate(ev.parseCondition(PL.condition), { marketCap: 16, drawdownFromHighestSinceLastBuy: -30 }) === true,
        'C9 高点回撤锁利腿（profitLockExit）条件零改动、不引用 fallLegSec（不受本门影响）');
}

console.log(`\nT438 强下跌趋势门删除（强度线并入卖腿）单测：${pass} 通过, ${fail} 失败`);
process.exit(fail > 0 ? 1 : 0);
