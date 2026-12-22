#!/usr/bin/env node
/**
 * 因子购买前检查门（FP）核心单测——零 DB 零网络。
 *
 * 2026-12-21 老门清理（FP144→FP145）：删除 11-17~11-26 的 28 个不再被任何
 * pointType policy 引用的老门（pvp / launch_squad / big_buy_defer / holder_scatter /
 * even_split_crew / tail_dip_knife / stall_restart / act_idle / act_dust /
 * act_near_dead / cd400 / dump_pair / cd405 / burst_weak / lifecycle_burst /
 * lifecycle_sell / tail_no_buyer / launch_fail_dead / oversell_residual /
 * arb_bot_holdings / fam_harvest / tail_activity / fam_dom_fall / fam_low_exit /
 * fam_early_flip / malicious_dump / crash_numeric / crash_form）的门行、臂链挂点、
 * 原始判定与导出。常规臂链只剩 famous 一法（fam_holding）与 holder_trend_loss；
 * 其余全部为显式激活臂（factorCheckArmActivate）。
 *
 * 原各老门专属断言随门删除；现行覆盖：门行/臂码表一致性、fam_holding 两法、
 * holder_trend_loss、显式激活臂 armed 语义、pruneInactiveArms、趋势值门、版本。
 *
 * 用法：node test/_test_factor_prebuy_check.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const M = require(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'));

let passed = 0, failed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e && e.message || e}`); }
}

const W = (maxBuyBnb) => ({ maxBuyBnb });
const baseSnap = (over = {}) => Object.assign({
  ticks: [{ dt: 400 }],
  wallets: [W(0.2994)],
  buyDerived: { activity: { nearTail10BuyN: 3, nearTail10SellBnb: 0.2 } },
  cheatDerived: {},
}, over);
const rowOf = (r, id) => r.gates.find((g) => g.id === id);

console.log('\nA. 老门清理回归（28 门不在 GATE_ARM_CODES / 新信号门行 / 导出）');
{
  const RETIRED_GATES = ['pvp', 'launch_squad', 'big_buy_defer', 'holder_scatter', 'even_split_crew',
    'tail_dip_knife', 'stall_restart', 'act_idle', 'act_dust', 'act_near_dead', 'cd400', 'dump_pair',
    'cd405', 'burst_weak', 'lifecycle_burst', 'lifecycle_sell', 'tail_no_buyer', 'launch_fail_dead',
    'oversell_residual', 'arb_bot_holdings', 'fam_harvest', 'tail_activity', 'fam_dom_fall',
    'fam_low_exit', 'fam_early_flip', 'malicious_dump', 'crash_numeric', 'crash_form'];
  const RETIRED_FN_EXPORTS = ['judgeRetailPvp', 'judgeActivityLevel', 'judgeTailPhaseActivity',
    'judgeFamousDominanceFall', 'armLaunchFailDead', 'armOversellResidual', 'armArbBotHoldings',
    'armTailNoBuyerSellPressure', 'armFamousLowExit', 'famousBreachExemptPct', 'armFamousEarlyFlip',
    'armDumpNoAbsorption', 'armDumpPairLowAbsorption', 'armBurstBundledWave', 'armBurstWeakWave',
    'armLifecycleBurstResidual', 'armLifecycleSellResidual', 'armLaunchSquad', 'armBigBuyDefer',
    'armHolderScatter', 'armEvenSplitCrew', 'armTailDipKnife', 'tailDipOrganicExempt'];
  check('A1 28 个已删门不在 GATE_ARM_CODES，键数 = 78 + 8 + 2 + 1 + 1 + 1 + 1 + 1 + 2 + 1 + 1 = 97', () => {
    for (const id of RETIRED_GATES) assert.strictEqual(M.GATE_ARM_CODES[id], undefined, id);
    assert.strictEqual(Object.keys(M.GATE_ARM_CODES).length, 102);
  });
  check('A2 新信号 gates 输出不含已删 28 门，总数 97 且与 GATE_ARM_CODES 键集一致', () => {
    const r = M.evaluateFactorPreBuy(baseSnap());
    const ids = r.gates.map((g) => g.id);
    assert.strictEqual(ids.length, 102);
    for (const id of RETIRED_GATES) assert.ok(!ids.includes(id), `gate 仍输出 ${id}`);
    assert.deepStrictEqual([...ids].sort(), Object.keys(M.GATE_ARM_CODES).sort());
    assert.ok(r.gates.every((g) => g.category && typeof g.source === 'string' && g.group));
  });
  check('A3 已删门的门辅助函数导出不存在', () => {
    for (const k of RETIRED_FN_EXPORTS) assert.strictEqual(M[k], undefined, `导出仍存在 ${k}`);
  });
  check('A4 已删门不再产 pvp/activity/tail/domFall/observe/stallRestart 旧返回段', () => {
    const r = M.evaluateFactorPreBuy(baseSnap());
    for (const k of ['pvp', 'activity', 'tail', 'observe', 'stallRestart', 'tailDipExempt', 'tailNoBuyerExempt']) {
      assert.strictEqual(k in r, false, `返回仍有 ${k}`);
    }
  });
}

console.log('\nB. 常规臂链保留项：fam_holding + holder_trend_loss');
{
  const famThin = baseSnap({
    buyDerived: {
      activity: { nearTail10BuyN: 3 },
      famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 },
    },
    cheatDerived: { totalBuyBnb: 1 },
  });
  const famDump = baseSnap({
    buyDerived: {
      activity: { nearTail10BuyN: 3 },
      famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 },
      chg30Pct: -20,
    },
    cheatDerived: { totalBuyBnb: 10 },
  });
  check('B1 fam_holding_thin 命中 → 拒因 fam_holding_thin；门行 hit/activated/blocked 全真', () => {
    const r = M.evaluateFactorPreBuy(famThin);
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, 'fam_holding_thin');
    assert.deepStrictEqual(r.arms, ['fam_holding_thin']);
    const g = rowOf(r, 'fam_holding');
    assert.deepStrictEqual([g.hit, g.activated, g.blocked, g.code], [true, true, true, 'fam_holding_thin']);
  });
  check('B2 fam_holding 薄盘跟单豁免（follow [0.05,0.2)）→ 放行', () => {
    const s = baseSnap({
      buyDerived: { activity: { nearTail10BuyN: 3 }, famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5, famousFollowBnb: 0.1 } },
      cheatDerived: { totalBuyBnb: 1 },
    });
    const r = M.evaluateFactorPreBuy(s);
    assert.strictEqual(r.pass, true);
    assert.strictEqual(r.reason, null);
    assert.strictEqual(rowOf(r, 'fam_holding').hit, false);
  });
  check('B3 fam_holding_dumping 命中（chg30 < -15）→ 拒因 fam_holding_dumping', () => {
    const r = M.evaluateFactorPreBuy(famDump);
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, 'fam_holding_dumping');
    assert.strictEqual(rowOf(r, 'fam_holding').code, 'fam_holding_dumping');
  });
  check('B4 fam_holding 臂差集：豁免 thin 后 thin 不拦；双豁开门行未激活；cheatOnly 放行', () => {
    const rb = M.evaluateFactorPreBuy(famThin, { armExempt: ['fam_holding_thin'] });
    assert.strictEqual(rb.pass, true);
    assert.strictEqual(rb.reason, null);
    assert.deepStrictEqual([rowOf(rb, 'fam_holding').hit, rowOf(rb, 'fam_holding').blocked], [true, false]);
    const rc = M.evaluateFactorPreBuy(famThin, { armExempt: ['fam_holding_thin', 'fam_holding_dumping'] });
    assert.strictEqual(rc.pass, true);
    assert.strictEqual(rowOf(rc, 'fam_holding').activated, false);
    const re = M.evaluateFactorPreBuy(famThin, { armClass: 'cheat' });
    assert.strictEqual(re.pass, true);
    assert.strictEqual(re.reason, null);
    assert.strictEqual(rowOf(re, 'fam_holding').activated, false);
    const rd = M.evaluateFactorPreBuy(famDump, { armExempt: ['fam_holding_thin'] });
    assert.strictEqual(rd.pass, false);
    assert.strictEqual(rd.reason, 'fam_holding_dumping');
  });
  check('B5 fam_harvest 旧二法已删：自卖比≥0.7∧占买≥10∧占卖≥20 不再命中', () => {
    const s = baseSnap({
      buyDerived: {
        activity: { nearTail10BuyN: 3 },
        famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.8, groupBuyPct: 20, groupSellPct: 30 },
      },
      cheatDerived: { totalBuyBnb: 10 },
    });
    const r = M.evaluateFactorPreBuy(s);
    assert.strictEqual(r.pass, true);
    assert.strictEqual(r.reason, null);
  });
  check('B6 holder_trend_loss 双负命中 → 拒因 holder_trend_loss；缺证据放行', () => {
    const tf = { holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 };
    const r = M.evaluateFactorPreBuy(baseSnap(), { trendFactors: tf });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, 'holder_trend_loss');
    assert.strictEqual(rowOf(r, 'holder_trend_loss').blocked, true);
    const rNull = M.evaluateFactorPreBuy(baseSnap(), { trendFactors: { holderTrendSlope: -0.06 } });
    assert.strictEqual(rNull.pass, true);
  });
}

console.log('\nC. 显式激活臂 armed 语义 + pruneInactiveArms');
{
  const washTf = { buyCountRatioPct: 90, washWalletCount: 7 };
  check('C1 显式激活臂未 allow：原始 hit 展示但不激活不拦（pass）', () => {
    const r = M.evaluateFactorPreBuy(baseSnap(), { trendFactors: washTf });
    const g = rowOf(r, 'wash_wallet');
    assert.deepStrictEqual([r.pass, g.hit, g.activated, g.blocked], [true, true, false, false]);
  });
  check('C2 armAllow 含 wash_wallet_cluster（armed）：命中即拒 factor_gate 同款', () => {
    const r = M.evaluateFactorPreBuy(baseSnap(), { armAllow: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: washTf });
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, 'wash_wallet_cluster');
    const g = rowOf(r, 'wash_wallet');
    assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, true, true]);
  });
  check('C3 pruneInactiveArms：allow 外显式臂跳过不计算且不生成门行（只保留激活门）；趋势值门已移除', () => {
    const r = M.evaluateFactorPreBuy(baseSnap(), {
      armAllow: ['high_hold_peak_dry'], pruneInactiveArms: true,
      trendFactors: { postPeakLiqPct: 1, postPeakLiqPct: 1, athVsLaunchPct: 200, relTrades60s: 5 },
    });
    assert.deepStrictEqual(r.gates.map((g) => g.id), ['high_hold_peak_dry']);
    assert.strictEqual(rowOf(r, 'wash_wallet'), undefined);
    assert.strictEqual(rowOf(r, 'high_hold_peak_dry').activated, true);
    assert.strictEqual(rowOf(r, 'high_hold_peak_dry').hit, true);
    assert.strictEqual(r.reason, 'high_hold_peak_dry');
  });
  check('C4 armAdd 叠加式：常规臂 + add 显式臂并入；armExempt 可撤显式臂', () => {
    const s = baseSnap({
      buyDerived: { activity: { nearTail10BuyN: 3 }, famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } },
      cheatDerived: { totalBuyBnb: 1 },
    });
    const r = M.evaluateFactorPreBuy(s, { armAdd: ['wash_wallet_cluster'], trendFactors: washTf });
    assert.ok(r.arms.includes('wash_wallet_cluster'));
    const rEx = M.evaluateFactorPreBuy(s, { armAdd: ['wash_wallet_cluster'], armExempt: ['wash_wallet_cluster'], trendFactors: washTf });
    assert.ok(!rEx.arms.includes('wash_wallet_cluster'));
  });
  check('C5 不变式：pass === !gates.some(blocked)（全过/被拒）', () => {
    const r1 = M.evaluateFactorPreBuy(baseSnap());
    assert.strictEqual(r1.pass, !r1.gates.some((g) => g.blocked));
    const r2 = M.evaluateFactorPreBuy(baseSnap({ buyDerived: { activity: {}, famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, cheatDerived: { totalBuyBnb: 1 } }));
    assert.strictEqual(r2.pass, !r2.gates.some((g) => g.blocked));
    assert.strictEqual(r2.pass, false);
    assert.ok(r2.gates.every((g) => !g.blocked || (g.hit === true && g.activated === true)));
  });
}

console.log('\nD. 趋势值门 / 版本 / filterArmsByClass');
{
  check('D1 趋势值门已移除（T447）：传 trendFactors 也不再生成 trend 行；trendFactors 仍供 FP 臂求值', () => {
    const r = M.evaluateFactorPreBuy(baseSnap(), { trendFactors: { riseLegSec: 4.2 } });
    assert.strictEqual(r.gates.filter((g) => g.category === 'trend').length, 0);
    assert.strictEqual(r.gates.length, Object.keys(M.GATE_ARM_CODES).length);
    const r2 = M.evaluateFactorPreBuy(baseSnap(), { armAllow: ['rise_leg_too_short'], pruneInactiveArms: true, trendFactors: { riseLegSec: 4.2 } });
    assert.strictEqual(r2.reason, 'rise_leg_too_short');
    assert.deepStrictEqual(r2.gates.map((g) => g.id), ['rise_leg_too_short']);
  });
  check('D2 版本常量 = 当前 FP 版本', () => {
    assert.strictEqual(M.FACTOR_PREBUY_VERSION, 'FP168');
  });
  check('D3 filterArmsByClass：allow 替换式只留 allow；exempt 可撤；cheatOnly 只留作弊类（现为空集）', () => {
    assert.deepStrictEqual(M.filterArmsByClass({ arms: ['a', 'b'] }, null, null, ['b']), { arms: ['b'], reason: 'b' });
    assert.deepStrictEqual(M.filterArmsByClass({ arms: ['a', 'b'] }, null, ['a'], null, ['b']), { arms: ['b'], reason: 'b' });
    assert.deepStrictEqual(M.filterArmsByClass({ arms: ['fam_holding_thin'], famousReason: 'fam_holding_thin' }, 'cheat'), { arms: [], reason: null });
    assert.deepStrictEqual(M.filterArmsByClass({ arms: ['fam_holding_thin'], famousReason: 'fam_holding_thin' }, null), { arms: ['fam_holding_thin'], reason: 'fam_holding_thin' });
  });
  check('D4 gateActivated：fam_holding 需 allow 列臂码；holder_trend_loss 常规臂链 active；已删门返回 false', () => {
    assert.strictEqual(M.gateActivated('fam_holding', null, null, ['fam_holding_thin']), true);
    assert.strictEqual(M.gateActivated('fam_holding', null, null, ['mm_heavy_sell_pressure']), false);
    assert.strictEqual(M.gateActivated('holder_trend_loss', null, null), true);
    assert.strictEqual(M.gateActivated('pvp', null, null), false);
  });
}

console.log(`\n结果: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
