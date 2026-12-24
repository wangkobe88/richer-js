#!/usr/bin/env node
'use strict';
/**
 * loop-20261224-0440Z-sellside 卖侧 S1 P0 两处卖腿条件改法（零 DB 零网络）：
 *   S2-1 `mmShapeBreak` 末尾追加 `AND fallLegSecAfterEntry >= 10`（持续下跌腿 ≥10s 才确认做市形态破位）
 *   S2-2 `mmBreakdownExit` 末尾追加 `AND anchorTickIsBuy == 0`（不卖在买入 tick 上）
 *
 * 覆盖：
 *   A. 主包条件原文 / 腿形状（仍为立即卖）/ validatePack / 位置 id / description / ENTRY_DESC / 顶部说明
 *   B. S2-1 真值表：五窗 6 次真实触发帧（4 个 V 底 0/1/4/5s 被抑制、2 个保护 36/37s 保留）、10s 边界、
 *      三档市值分支、缺证据 fail-closed
 *   C. S2-2 真值表：anchorTickIsBuy 0/1 边界、猴股买 tick 帧被拒、缺证据 fail-closed
 *   D. T257 签名副作用（含 fallLegSec 子串 → sell-gate-layer downtrendLeg）：
 *      D1 主力域（pp<0 ∧ gap64<75）本已由 T246 mmLossBrokenExempt 豁免 famous/smart（签名冗余）
 *      D2 mid_cap 正利润回撤分支：无签名条件版本 famous 照拦；带签名真腿 T257 豁免（残余边，已接受并留痕）
 *      D3 activity_hold 管辖成立但注册表缺省全类型关闭；实验级显式开启时才拦（副作用留痕）
 *   E. T390 腿签名 isMmDownsideExitLeg 仍命中
 *
 * 用法：node test/_test_sellside_s2_legs.cjs
 */
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { normalizeSellLegDebounce } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
const Legacy = require(path.join(ROOT, 'src/trading-engine/core/factor-sell-filter.js'));
const SGL = require(path.join(ROOT, 'src/trading-engine/core/sell-gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));
const MMS = require(path.join(ROOT, 'src/market-analysis/mm-shape-monitor.js'));

let pass = 0, fail = 0;
function ok(cond, name, extra) {
    if (cond) { pass++; console.log('  ✓ ' + name); }
    else { fail++; console.error('  ✗ ' + name + (extra !== undefined ? ' | ' + JSON.stringify(extra) : '')); }
}
const ev = new ConditionEvaluator();
const MM_COND = `(${MM.marketMakerBuyTypeCondition()})`;
const SHAPE = PACK_DEFINITION.sellLegs.find((l) => l.id === 'mmShapeBreak');
const BREAK = PACK_DEFINITION.sellLegs.find((l) => l.id === 'mmBreakdownExit');
const EXP_SHAPE = `${MM_COND} AND blockGapLe1Pct64 < 75 AND ((marketCap >= 13.4 AND profitPercent <= -20) OR (marketCap >= 8.1 AND marketCap < 13.4 AND drawdownFromHighestSinceLastBuy <= -30) OR ((marketCap < 8.1 OR marketCap IS NULL) AND drawdownFromHighestSinceLastBuy <= -40)) AND fallLegSecAfterEntry >= 10`;
const EXP_BREAK = `${MM_COND} AND currentVsLaunchPct < 70 AND profitPercent <= -10 AND (actTotalBnb < 1.4 OR (tradesPerSecSinceLaunch < 1.5 AND blockGapLe1Pct16 < 80)) AND anchorTickIsBuy == 0`;

console.log('A. 主包条件 / 形状 / schema / 说明');
ok(!!SHAPE && SHAPE.condition === EXP_SHAPE,
    'A1 mmShapeBreak 条件原文 = 原条件 + AND fallLegSecAfterEntry >= 10（S2-1）', SHAPE && SHAPE.condition);
ok(!!BREAK && BREAK.condition === EXP_BREAK,
    'A2 mmBreakdownExit 条件原文 = 原条件 + AND anchorTickIsBuy == 0（S2-2）', BREAK && BREAK.condition);
{
    const idxShape = PACK_DEFINITION.sellLegs.indexOf(SHAPE);
    const idxBreak = PACK_DEFINITION.sellLegs.indexOf(BREAK);
    ok(idxShape >= 0 && `sell_${idxShape}_${SHAPE.priority}` === 'sell_1_1'
        && idxBreak >= 0 && `sell_${idxBreak}_${BREAK.priority}` === 'sell_28_1',
        'A3 位置 id 零漂移：mmShapeBreak=sell_1_1、mmBreakdownExit=sell_28_1', { idxShape, idxBreak });
    ok(SHAPE.action === 'sell' && SHAPE.priority === 1 && SHAPE.cards === 'all' && SHAPE.maxExecutions === null
        && SHAPE.cooldownSec === null && SHAPE.bypassDebounce === true && SHAPE.sellDebounce === undefined
        && normalizeSellLegDebounce(SHAPE).error === null && normalizeSellLegDebounce(SHAPE).bypass === true,
        'A4 S2-1 选择条件版（非 S2-1b）：mmShapeBreak 仍立即卖（bypassDebounce=true，无 sellDebounce），去抖归一化合规');
    ok(BREAK.action === 'sell' && BREAK.priority === 1 && BREAK.cards === 'all' && BREAK.maxExecutions === null
        && BREAK.cooldownSec === 10 && BREAK.bypassDebounce === true && BREAK.sellDebounce === undefined
        && normalizeSellLegDebounce(BREAK).error === null && normalizeSellLegDebounce(BREAK).bypass === true,
        'A5 mmBreakdownExit 形状不变（P1 全清 · 冷却 10s · 立即卖）');
    ok(validatePack(PACK_DEFINITION).valid === true && validateLegs('sell', PACK_DEFINITION.sellLegs).valid === true,
        'A6 validatePack / validateLegs 通过（条件语法与腿 schema 合法）',
        { pack: validatePack(PACK_DEFINITION).errors, legs: validateLegs('sell', PACK_DEFINITION.sellLegs).errors });
    ok((SHAPE.description || '').includes('S2-1') && (SHAPE.description || '').includes('fallLegSecAfterEntry >= 10')
        && (SHAPE.description || '').includes('T257'),
        'A7 mmShapeBreak description 注明本轮 S2-1 / 条件 / T257 签名副作用');
    ok((BREAK.description || '').includes('S2-2') && (BREAK.description || '').includes('anchorTickIsBuy == 0')
        && (BREAK.description || '').includes('猴股'),
        'A8 mmBreakdownExit description 注明本轮 S2-2 / 条件 / 猴股案源');
    const srcAll = require('fs').readFileSync(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'), 'utf8');
    const descLine = srcAll.slice(srcAll.indexOf('const ENTRY_DESC = ')).split('\n')[0];
    ok(descLine.includes('loop-20261224-0440Z-sellside')
        && descLine.includes('mmShapeBreak') && descLine.includes('fallLegSecAfterEntry >= 10')
        && descLine.includes('mmBreakdownExit') && descLine.includes('anchorTickIsBuy == 0')
        && descLine.includes('主包 v184 → v185') && descLine.includes('T257'),
        'A9 ENTRY_DESC 顶部新段记录 loop 与两条条件（部署时 upsert 自动 v184 → v185）');
}

console.log('B. S2-1 mmShapeBreak + fallLegSecAfterEntry >= 10 真值表');
{
    const base = {
        boughtByPointType: 'market_maker_regular_pit', blockGapLe1Pct64: 70,
        marketCap: 20, profitPercent: -25, drawdownFromHighestSinceLastBuy: -20,
        fallLegSecAfterEntry: 10,
    };
    ok(ev.evaluate(SHAPE.condition, base) === true, 'B1 恰线 fallLegSecAfterEntry=10 → 触发（>=）');
    ok(ev.evaluate(SHAPE.condition, { ...base, fallLegSecAfterEntry: 9.99 }) === false, 'B2 9.99 → 不触发');
    // 五窗 6 次真实触发帧（evidence ss_sell_tf_full.json）：
    // V 底 4 例 fallSec 0/0.85/4/5 → 抑制；保护 2 例 fallSec 36/37 → 保留
    for (const [name, fallSec, mcap, pp, dd] of [
        ['滚雪球(w0)', 0, 14.0, -23.4, -21.73],
        ['WANGCAI(w2)', 0.85, 14.6, -20.4, -20.37],
        ['X人生(w3)', 4, 13.7, -20.5, -21.1],
        ['币圈女王(wp)', 5, 14.9, -23.8, -20.72],
    ]) {
        ok(ev.evaluate(SHAPE.condition, {
            boughtByPointType: 'market_maker_regular_pit', blockGapLe1Pct64: 70,
            marketCap: mcap, profitPercent: pp, drawdownFromHighestSinceLastBuy: dd,
            fallLegSecAfterEntry: fallSec,
        }) === false, `B3 ${name} fallSec=${fallSec} → 被 S2-1 抑制（V 底急卖）`);
    }
    for (const [name, fallSec, mcap, pp, dd] of [
        ['股东尿布(wp)', 36, 22.2, -21.4, -24.98],
        ['CLANK(w3)', 37, 8.2, -21.6, -32.1],
    ]) {
        ok(ev.evaluate(SHAPE.condition, {
            boughtByPointType: 'market_maker_regular_pit', blockGapLe1Pct64: 70,
            marketCap: mcap, profitPercent: pp, drawdownFromHighestSinceLastBuy: dd,
            fallLegSecAfterEntry: fallSec,
        }) === true, `B4 ${name} fallSec=${fallSec} → 真破位保护保留`);
    }
    // 三档市值分支（原 T324 逻辑不变，只叠持续腿龄门）
    ok(ev.evaluate(SHAPE.condition, { ...base, marketCap: 10, profitPercent: 5, drawdownFromHighestSinceLastBuy: -30 }) === true
        && ev.evaluate(SHAPE.condition, { ...base, marketCap: 10, profitPercent: 5, drawdownFromHighestSinceLastBuy: -29.9 }) === false,
        'B5 mid_cap 回撤分支：-30 触发 / -29.9 不触发（fallSec=10）');
    ok(ev.evaluate(SHAPE.condition, { ...base, marketCap: 8.0, profitPercent: null, drawdownFromHighestSinceLastBuy: -40 }) === true
        && ev.evaluate(SHAPE.condition, { ...base, marketCap: 8.0, profitPercent: null, drawdownFromHighestSinceLastBuy: -39 }) === false,
        'B6 low_cap 回撤分支：-40 触发 / -39 不触发');
    ok(ev.evaluate(SHAPE.condition, { ...base, marketCap: null, profitPercent: null, drawdownFromHighestSinceLastBuy: -40 }) === true,
        'B7 normal(marketCap=null) 回撤分支：-40 触发');
    ok(ev.evaluate(SHAPE.condition, { ...base, profitPercent: -25, marketCap: 20, fallLegSecAfterEntry: null }) === false
        && ev.evaluate(SHAPE.condition, { ...base, fallLegSecAfterEntry: undefined }) === false
        && ev.evaluate(SHAPE.condition, { ...base, fallLegSecAfterEntry: NaN }) === false,
        'B8 fallLegSecAfterEntry null/缺失/NaN → fail-closed 不触发');
    ok(ev.evaluate(SHAPE.condition, { ...base, boughtByPointType: 'normal' }) === false
        && ev.evaluate(SHAPE.condition, { ...base, boughtByPointType: null }) === false,
        'B9 非做市买入类型不触发（前缀约束不变）');
}

console.log('C. S2-2 mmBreakdownExit + anchorTickIsBuy == 0 真值表');
{
    const base = {
        boughtByPointType: 'market_maker_regular_pit', currentVsLaunchPct: 60, profitPercent: -15,
        actTotalBnb: 0.5, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90, anchorTickIsBuy: 0,
    };
    ok(ev.evaluate(BREAK.condition, base) === true, 'C1 anchorTickIsBuy=0（最新 tick 为卖/非买）→ 触发');
    ok(ev.evaluate(BREAK.condition, { ...base, anchorTickIsBuy: 1 }) === false, 'C2 anchorTickIsBuy=1（最新 tick 为买）→ 不触发');
    ok(ev.evaluate(BREAK.condition, { ...base, anchorTickIsBuy: null }) === false
        && ev.evaluate(BREAK.condition, { ...base, anchorTickIsBuy: undefined }) === false
        && ev.evaluate(BREAK.condition, { ...base, anchorTickIsBuy: NaN }) === false,
        'C3 anchorTickIsBuy 缺失/null/NaN → fail-closed 不触发');
    // 全 5 窗 9 次真实触发帧：8 例 anchor=0 保护照旧；wp 猴股 anchor=1 被抑制
    const events = [
        ['脏大橘(w0)', 'market_maker_regular_pit', -12.4, 1, 11.0],
        ['小团子(w0)', 'market_maker_regular_pit', -11.1, 1, 10.4],
        ['喵喵星(w0)', 'mm_early_confirm', -13.1, 0, 11.0],
        ['相亲相AI一家人(w0)', 'market_maker_regular_pit', -19.6, 0, 11.6],
        ['一天(w0)', 'market_maker_regular_pit', -24.3, 0, 9.4],
        ['夯(w3)', 'mm_early_organic_momentum', -11.1, 0, 9.5],
        ['SL(w3)', 'mm_early_confirm', -22.7, 0, 8.2],
        ['Festive(w3)', 'mm_early_confirm', -11.6, 0, 9.4],
        ['猴股(wp)', 'market_maker_regular_pit', -17.4, 1, 12.1],
    ];
    let bad = null;
    for (const [name, bpt, pp, anchor, mcap] of events) {
        const got = ev.evaluate(BREAK.condition, {
            boughtByPointType: bpt, currentVsLaunchPct: 60, profitPercent: pp,
            actTotalBnb: 0.5, tradesPerSecSinceLaunch: 2, blockGapLe1Pct16: 90, anchorTickIsBuy: anchor,
            marketCap: mcap,
        });
        const exp = anchor === 0;
        if (got !== exp) { bad = `${name} anchor=${anchor} got=${got} exp=${exp}`; break; }
    }
    ok(bad === null, 'C4 全 5 窗 9 次真实触发帧：8 例 anchor=0 保护照旧触发；脏大橘/小团子/猴股 anchor=1 被抑制' + (bad ? '：' + bad : ''), bad);
    ok(ev.evaluate(BREAK.condition, { ...base, currentVsLaunchPct: 70 }) === false
        && ev.evaluate(BREAK.condition, { ...base, profitPercent: -9.99 }) === false,
        'C5 T396 低位门槛 / 浮亏线不变');
}

console.log('D. T257 签名副作用（fallLegSec 子串 → downtrendLeg）');
{
    const CFG = Legacy.normalizeFactorSellFilterConfig({ enabled: true, machineHold: { enabled: true } }).normalized;
    const rowOf = (res, id) => res.gateLayer.rows.find((r) => r.id === id);
    // 共享 famous/smart 在场证据帧（无 machine 净买；mmShapeBrokenSec=0 不走 T390）
    const EVID = {
        marketCap: 10, boughtByPointType: 'market_maker_regular_pit',
        peakProfitPct: 10, currentVsLaunchPct: 80, chg5Pct: -1, chg30Pct: -6,
        sinceLastFamousBigBuySec: 10, recentFamousSellBnb: 0, famousCopyWalletCircPct: 5,
        sinceLastFamousAnyBuySec: 10, sinceEntryFamousNearLaunchBuyBnb: 0,
        sinceLastSmartBigBuySec: 10, recentSmartSellBnb: 0, smartCopyWalletCircPct: 5,
        sinceLastSmartAnyBuySec: 10, machineNetBuy180: 0,
        blockGapLe1Pct64: 70, fallLegDepthPctAfterEntry: 20, mmShapeBrokenSec: 0,
        idleSecSinceLastSubstantialTick: 0, actTotalBnb30s: 1, entryActTotalBnb30s: 1,
        actBuyBnb: 1, actSellBnb: 1,
    };
    const leg = { id: 'sell_1_1', condition: SHAPE.condition };
    // D1 主力域：high_cap pp<0 ∧ gap64<75 → T246 mmLossBrokenExempt 已豁免 famous/smart（签名冗余）
    {
        const f = { ...EVID, marketCap: 20, profitPercent: -20.5, fallLegSecAfterEntry: 10,
            sinceLastSmartBigBuySec: 10, smartCopyWalletCircPct: 5, sinceLastSmartAnyBuySec: 10 };
        const r = SGL.judgeSellGateLayer(CFG, f, leg);
        ok(!r.blocked && rowOf(r, 'famous_hold').hit === false && rowOf(r, 'famous_hold').exempt === 'mm_loss_broken'
            && rowOf(r, 'smart_hold').hit === false && rowOf(r, 'smart_hold').exempt === 'mm_loss_broken',
            'D1 主力域 high_cap（pp=-20.5 ∧ gap64=70 ∧ fallSec=10）：famous/smart 由 T246 mm_loss_broken 豁免（T257 签名冗余）',
            { rule: r.rule, famous: rowOf(r, 'famous_hold'), smart: rowOf(r, 'smart_hold') });
    }
    // D2 残余边：mid_cap 正利润回撤分支（pp>0 → mmLossBroken/T257b 均不成立）；无签名等价条件 famous 照拦，真腿 T257 豁免
    {
        const f = { ...EVID, marketCap: 10, profitPercent: 5, drawdownFromHighestSinceLastBuy: -35,
            fallLegSecAfterEntry: 10, fallLegDepthPctAfterEntry: 0 };
        const legNoSig = { id: 'sell_1_1', condition: SHAPE.condition.replace('fallLegSecAfterEntry >= 10', 'fallLegDepthPctAfterEntry >= 0') };
        ok(!legNoSig.condition.includes('fallLegSec'), 'D2a 对照腿不含 fallLegSec 子串（不命中签名）');
        const before = SGL.judgeSellGateLayer(CFG, f, legNoSig);
        ok(before.blocked && before.rule === 'famous_hold' && rowOf(before, 'famous_hold').hit === true,
            'D2b mid_cap 正利润回撤分支（无签名）：famous 在场照拦（旧语义）', { rule: before.rule });
        const after = SGL.judgeSellGateLayer(CFG, f, leg);
        ok(!after.blocked && rowOf(after, 'famous_hold').hit === false
            && /T257/.test(rowOf(after, 'famous_hold').triggerRule || '')
            && after.gateLayer.rows.every((x) => x.id !== 'famous_hold' || x.blocked === false),
            'D2c 同一帧真腿（含 fallLegSec → T257 签名）：famous 不拦（残余豁免边，已在 description/ENTRY_DESC 留痕）',
            { rule: after.rule, famous: rowOf(after, 'famous_hold') });
        ok(!after.gateLayer.rows.some((x) => x.id === 'activity_hold' && x.blocked),
            'D2d 缺省类型 policy：activity_hold 不激活不拦');
    }
    // D3 activity_hold 管辖副作用：注册表缺省全类型关闭；实验级显式开启才生效
    {
        ok(SPTR.SELL_POINT_TYPES.every((t) => !('activityHold' in t.policy)),
            'D3a 注册表各卖出点位类型 policy 均未列 activityHold（缺省全关）');
        const f = { ...EVID, marketCap: 10, profitPercent: -5, fallLegSecAfterEntry: 10,
            sinceLastFamousBigBuySec: null, sinceLastFamousAnyBuySec: null, famousCopyWalletCircPct: 0,
            actTotalBnb30s: 1 };
        const legNoSig = { id: 'sell_1_1', condition: SHAPE.condition.replace('fallLegSecAfterEntry >= 10', 'fallLegDepthPctAfterEntry >= 0') };
        const pol = SPTR.resolveSellPointTypePolicyOverride({ mid_cap: { activityHold: {} } });
        const rOn = SGL.judgeSellGateLayer(CFG, f, leg, null, pol);
        const rOff = SGL.judgeSellGateLayer(CFG, f, leg);
        const rNoSig = SGL.judgeSellGateLayer(CFG, f, legNoSig, null, pol);
        ok(!rOff.blocked && rowOf(rOff, 'activity_hold').hit === true && rowOf(rOff, 'activity_hold').activated === false,
            'D3b 缺省无覆盖：activity_hold 原始判定命中但未激活 → 不拦（照常放行）');
        ok(rOn.blocked && rOn.rule === 'activity_hold',
            'D3c 实验级显式开 mid_cap.activityHold + 真腿（T257 签名管辖）：小亏 ∧ 活跃度尚在 → 被 activity_hold 拦',
            { rule: rOn.rule });
        ok(!rNoSig.blocked && rowOf(rNoSig, 'activity_hold').hit === false,
            'D3d 对照无签名腿：activity_hold 判据 downtrendLeg=false → 不命中不拦（确认副作用来源=签名）');
    }
}

console.log('E. T390 腿签名 / 牌面');
{
    ok(MMS.isMmDownsideExitLeg(SHAPE) === true && MMS.isMmDownsideExitLeg(BREAK) === true,
        'E1 isMmDownsideExitLeg 两条腿仍命中（T390 famous 豁免链不受加子句影响）');
    const src = require('fs').readFileSync(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'), 'utf8');
    const head = src.slice(0, src.indexOf("'use strict'"));
    ok(head.includes('loop-20261224-0440Z-sellside') && head.includes('S2-1') && head.includes('S2-2'),
        'E2 脚本文档头注记录本轮 S2-1/S2-2 改法');
    const SSL = require(path.join(ROOT, 'src/trading-engine/core/stall-sell-leg.js'));
    ok(SSL.classifyExitKind(SHAPE) === 'mm_exit' && SSL.classifyExitKind(BREAK) === 'mm_exit',
        'E3 classifyExitKind：mmShapeBreak（含 fallLegSec 确认子句仍归做市专属卖腿 mm_exit）/ mmBreakdownExit = mm_exit',
        { shape: SSL.classifyExitKind(SHAPE), brk: SSL.classifyExitKind(BREAK) });
    ok(SSL.classifyExitKind({ condition: 'marketCap >= 6 AND fallLegSecAfterEntry >= 15 AND fallLegDepthPctAfterEntry >= 15 AND (boughtByPointType == \'market_maker_regular_pit\') AND profitPercent <= -25' }) === 'downtrend'
        && SSL.classifyExitKind({ condition: 'marketCap >= 6 AND fallLegSecFlexAfterEntry >= 15 AND fallLegDepthPctFlexAfterEntry >= 15' }) === 'downtrend',
        'E4 下跌止损腿（A/B/F Mm 含 fallLegDepthPct* / 柔性腿）仍归 downtrend（P22 回补语义不漂移）');
    const mmLeg = PACK_DEFINITION.sellLegs.find((l) => l.id === 'downtrendStopAMm');
    ok(SSL.classifyExitKind(mmLeg) === 'downtrend', 'E5 主包 downtrendStopAMm 仍归 downtrend（fallLegDepthPct* 签名优先于做市正向前缀）');
}

console.log(`\n_test_sellside_s2_legs: ${pass} passed, ${fail} failed`);
process.exit(fail > 0 ? 1 : 0);
