#!/usr/bin/env node
'use strict';
// T376 因子门按需裁剪（pruneInactiveArms）：关闭点位类型后其专属显式臂与常规臂链不再恒算。
// 零 DB 零网络。口径：① 决策逐位不变（prune true/false 同 pass/reason/arms）；② 未激活臂不计算
// （rawHits/门行 hit 不再出现关闭类型专属臂）；③ 激活臂照算照拦；④ 常规臂链在 armed 模式下跳过、
// 但 allow 含常规臂码（如恢复 steady 等）时照算；⑤ 默认（不传 prune）保持旧全臂恒算语义。
process.exitCode = 1;
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const clean = () => ({ ticks: [], buyDerived: {}, cheatDerived: {}, meta: {} });
const policyOf = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
  const skip = policy.factorCheckArms === 'skip';
  const allow = Array.isArray(policy.factorCheckArmActivate) ? policy.factorCheckArmActivate : [];
  return {
    ...(policy.factorCheckArms === 'cheatOnly' ? { armClass: 'cheat' } : {}),
    ...(Array.isArray(policy.factorCheckArmExempt) && policy.factorCheckArmExempt.length ? { armExempt: policy.factorCheckArmExempt } : {}),
    ...(skip && allow.length ? { armAllow: allow } : {}),
    ...(!skip && allow.length ? { armAdd: allow } : {}),
  };
};
const row = (res, id) => res.gates.find((r) => r.id === id);

const TINY = { buyCount60s: 13, tinyBuySharePct60s: 84.62 }; // tiny_buy_crowd 命中帧（steady/弱庄激活）
const RISE = { riseLegSec: 4.2, riseLegStartVsFirstPct: 46.82 }; // rise_leg_too_short + start_high
const GIANT = { maxBlockBuyBnb: 3.2 }; // mm_giant_buy_block 命中帧（普通做市币/早买确认激活；G3 放宽后线 3.2）
const FIXTURES = [TINY, RISE, GIANT, { ...TINY, ...RISE, ...GIANT }, {}];

console.log('A. 决策逐位不变（prune true vs false 全点位类型 × 多帧 × 多模式）');
{
  for (const t of PTR.POINT_TYPES) {
    for (let fi = 0; fi < FIXTURES.length; fi++) {
      const tf = FIXTURES[fi];
      const o = engineOpts(t.policy);
      const full = FP.evaluateFactorPreBuy(clean(), { ...o, trendFactors: tf });
      const pruned = FP.evaluateFactorPreBuy(clean(), { ...o, pruneInactiveArms: true, trendFactors: tf });
      check(`${t.id} 帧${fi} 决策一致`, () => {
        assert.deepStrictEqual(
          { pass: pruned.pass, reason: pruned.reason, arms: pruned.arms },
          { pass: full.pass, reason: full.reason, arms: full.arms },
        );
        assert.strictEqual(typeof pruned.famous, 'object');
        assert.ok(Array.isArray(pruned.gates) && pruned.gates.length === full.gates.length,
          `门行数保持（${pruned.gates.length} vs ${full.gates.length}）`);
      });
    }
  }
}

console.log('B. 关闭类型专属显式臂不再恒算（TINY 帧：tiny_buy_crowd / dust_padded_crowd / rise_leg_* 等）');
{
  const reg = policyOf('market_maker_regular_pit');
  const full = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(reg), trendFactors: { ...TINY, ...RISE } });
  const pruned = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(reg), pruneInactiveArms: true, trendFactors: { ...TINY, ...RISE } });
  check('B1 默认未裁剪：未激活的 tiny_buy_crowd 照算并留痕（旧行为，直接调用 judge 不变）', () => {
    assert.ok(full.rawHits.includes('tiny_buy_crowd'), `rawHits=${full.rawHits}`);
    assert.strictEqual(row(full, 'tiny_buy_crowd').hit, true);
  });
  check('B2 裁剪后：普通做市币 allow 内不含 tiny_buy_crowd → 不算（rawHits 无 / 门行 hit false）', () => {
    assert.ok(!pruned.rawHits.includes('tiny_buy_crowd'), `rawHits=${pruned.rawHits}`);
    assert.ok(!pruned.rawHits.includes('rise_leg_too_short'));
    assert.strictEqual(row(pruned, 'tiny_buy_crowd').hit, false);
    assert.strictEqual(pruned.pass, true);
  });
  const unfired = policyOf('unfired_low_activity');
  const unfiredP = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(unfired), pruneInactiveArms: true, trendFactors: { ...TINY, ...RISE } });
  check('B3 叠加式（unfired armAdd 仅 3 臂）：add 外显式臂不算，add 内 crowd_buy_in 仍按需计算', () => {
    assert.ok(!unfiredP.rawHits.includes('tiny_buy_crowd'));
    assert.strictEqual(row(unfiredP, 'tiny_buy_crowd').hit, false);
    assert.ok(typeof row(unfiredP, 'crowd_buy_in').value === 'string');
  });
}

console.log('C. 激活臂照算照拦（普通做市币 mm_giant_buy_block；steady 恢复后专属臂照算）');
{
  const reg = policyOf('market_maker_regular_pit');
  const r = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(reg), pruneInactiveArms: true, trendFactors: GIANT });
  check('C1 普通做市币 + GIANT：mm_giant_buy_block 命中并拦住', () => {
    assert.strictEqual(r.pass, false);
    assert.strictEqual(r.reason, 'mm_giant_buy_block');
    assert.strictEqual(row(r, 'mm_giant_buy_block').hit, true);
    assert.strictEqual(row(r, 'mm_giant_buy_block').activated, true);
    assert.strictEqual(row(r, 'mm_giant_buy_block').blocked, true);
  });
  const steady = policyOf('steady_trend_climb');
  const s = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(steady), pruneInactiveArms: true, trendFactors: RISE });
  check('C2 steady（休眠可重启用）allow 内 rise_leg_too_short 照算照拦（裁剪不破坏恢复能力）', () => {
    assert.strictEqual(s.pass, false);
    assert.strictEqual(s.reason, 'rise_leg_too_short');
    assert.strictEqual(row(s, 'rise_leg_too_short').hit, true);
  });
  const sTiny = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(steady), pruneInactiveArms: true, trendFactors: TINY });
  check('C3 steady allow 内 tiny_buy_crowd 照算照拦', () => {
    assert.strictEqual(sTiny.reason, 'tiny_buy_crowd');
    assert.strictEqual(row(sTiny, 'tiny_buy_crowd').hit, true);
  });
}

console.log('D. 常规臂链裁剪（armed allow 仅显式臂码 → 常规臂不算；allow 含常规臂码 → 常规臂照算）');
{
  const reg = policyOf('market_maker_regular_pit');
  const o = engineOpts(reg);
  const tlTf = { ...GIANT, holderTrendSlope: -0.06, holderTrendGrowthRatio: -30 };
  const full = FP.evaluateFactorPreBuy(clean(), { ...o, trendFactors: tlTf });
  const pruned = FP.evaluateFactorPreBuy(clean(), { ...o, pruneInactiveArms: true, trendFactors: tlTf });
  check('D1 普通做市币 pruned：常规臂 holder_trend_loss 不算（rawHits 无），决策同为 mm_giant_buy_block 拒', () => {
    assert.ok(full.rawHits.includes('holder_trend_loss'));
    assert.ok(!pruned.rawHits.includes('holder_trend_loss'));
    assert.strictEqual(row(pruned, 'holder_trend_loss').hit, false);
    assert.strictEqual(pruned.pass, false);
    assert.strictEqual(pruned.reason, 'mm_giant_buy_block');
    assert.deepStrictEqual({ pass: full.pass, reason: full.reason }, { pass: pruned.pass, reason: pruned.reason });
  });
  // allow 含常规臂码 fam_holding_thin 的假想 policy：常规臂链必须照算（不因裁剪丢截能力）
  const allowRegular = { factorCheckArms: 'skip', factorCheckArmActivate: ['fam_holding_thin'] };
  const snapFamThin = () => ({ ticks: [], buyDerived: { famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, cheatDerived: { totalBuyBnb: 1 }, meta: {} });
  const prunedReg = FP.evaluateFactorPreBuy(snapFamThin(), { armAllow: allowRegular.factorCheckArmActivate, pruneInactiveArms: true, trendFactors: {} });
  const unprunedReg = FP.evaluateFactorPreBuy(snapFamThin(), { armAllow: allowRegular.factorCheckArmActivate, trendFactors: {} });
  check('D2 allow 含常规臂码：常规臂链照算（fam_holding 命中并拦；rawHits 与未裁剪同集）', () => {
    assert.deepStrictEqual(prunedReg.rawHits, unprunedReg.rawHits);
    assert.strictEqual(prunedReg.pass, false);
    assert.strictEqual(prunedReg.reason, 'fam_holding_thin');
    assert.strictEqual(prunedReg.reason, unprunedReg.reason);
  });
}

console.log('E. 接线源码锁：引擎统一门层默认传 pruneInactiveArms、service 透传');
{
  const eng = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/AbstractTradingEngine.js'), 'utf8');
  const svc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/BuyPointCheckService.js'), 'utf8');
  check('E1 引擎 _gateLayerEvaluate 传 pruneInactiveArms: true；service 透传 opts.pruneInactiveArms', () => {
    assert.ok(eng.includes('pruneInactiveArms: true,'));
    assert.ok(svc.includes("...(opts.pruneInactiveArms === true ? { pruneInactiveArms: true } : {}),"));
  });
  check('E2 显式激活臂集未缩水（47 臂，仅按运行期 allow/add 裁剪计算，不删码）', () => {
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 89);
  });
}

console.log(fail === 0 ? `\n✅ fp_arm_prune 全部通过（${pass} 断言）` : `\n❌ fp_arm_prune：${fail} 失败 / ${pass} 通过`);
if (fail === 0) process.exitCode = 0;
