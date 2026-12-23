#!/usr/bin/env node
'use strict';
// T376/T447 因子门按需裁剪（pruneInactiveArms）：只计算/展示当前 pointType 激活集使用的门。
// 零 DB 零网络。口径：① 决策逐位不变（prune true/false 同 pass/reason/arms）；② 未激活臂不计算
// 也不生成门行（rawHits/gates 都不再出现）；③ 激活臂照算照拦；④ 常规臂链在 armed 模式下跳过、
// 但 allow 含常规臂码（如恢复 steady 等）时照算；⑤ 默认（不传 prune）保持旧全臂恒算语义
// （除趋势值门已全局移除）；⑥ 统一门层 decideGateLayer 按 policy 激活集裁剪：未使用的门组
// （AF pass / cheat skip / TPA 未激活 / BP skip）不计不展示，趋势值门移除。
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
        assert.ok(Array.isArray(pruned.gates), 'gates 数组在场');
        assert.ok(pruned.gates.every((r) => r.activated === true),
          `裁剪后仅保留激活门行（未激活行 ${pruned.gates.filter((r) => r.activated !== true).length}）`);
        assert.ok(pruned.gates.length <= full.gates.length, '门行数不增');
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
  check('B2 裁剪后：普通做市币 allow 内不含 tiny_buy_crowd → 不算也不展示（rawHits 无 / 门行缺席）', () => {
    assert.ok(!pruned.rawHits.includes('tiny_buy_crowd'), `rawHits=${pruned.rawHits}`);
    assert.ok(!pruned.rawHits.includes('rise_leg_too_short'));
    assert.strictEqual(row(pruned, 'tiny_buy_crowd'), undefined);
    assert.strictEqual(row(pruned, 'rise_leg_too_short'), undefined);
    assert.strictEqual(pruned.pass, true);
  });
  const unfired = policyOf('unfired_low_activity');
  const unfiredP = FP.evaluateFactorPreBuy(clean(), { ...engineOpts(unfired), pruneInactiveArms: true, trendFactors: { ...TINY, ...RISE } });
  check('B3 叠加式（unfired armAdd 仅 3 臂）：add 外显式臂不算不展示，add 内 crowd_buy_in 仍按需计算并展示', () => {
    assert.ok(!unfiredP.rawHits.includes('tiny_buy_crowd'));
    assert.strictEqual(row(unfiredP, 'tiny_buy_crowd'), undefined);
    const cb = row(unfiredP, 'crowd_buy_in');
    assert.ok(cb && cb.activated === true && typeof cb.value === 'string');
    assert.deepStrictEqual(unfiredP.gates.filter((r) => r.group === 'fp').map((r) => r.id).sort(),
      ['crowd_buy_in', 'fam_holding', 'holder_trend_loss', 'rise_leg_absent', 'spike_end_entry']);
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
  check('D1 普通做市币 pruned：常规臂 holder_trend_loss 不算不展示（rawHits 无 / 门行缺席），决策同为 mm_giant_buy_block 拒', () => {
    assert.ok(full.rawHits.includes('holder_trend_loss'));
    assert.ok(!pruned.rawHits.includes('holder_trend_loss'));
    assert.strictEqual(row(pruned, 'holder_trend_loss'), undefined);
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
  const fpSrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  check('E1 引擎 _gateLayerEvaluate 传 pruneInactiveArms: true；service 透传 opts.pruneInactiveArms', () => {
    assert.ok(eng.includes('pruneInactiveArms: true,'));
    assert.ok(svc.includes("...(opts.pruneInactiveArms === true ? { pruneInactiveArms: true } : {}),"));
  });
  check('E2 显式激活臂集未缩水（47 臂，仅按运行期 allow/add 裁剪计算，不删码）', () => {
    assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 102);
  });
  check('E3 引擎编排器按 gateUsage 裁剪各门调用；decideGateLayer 不再传 trendFactors；趋势值门函数/行已移除', () => {
    assert.ok(eng.includes('const usage = GL.gateUsage(activation);'));
    assert.ok(eng.includes('if (prepOk && usage.fp) {'));
    assert.ok(eng.includes('if (usage.af && this._actFrontGateEnabled === true) {'));
    assert.ok(eng.includes('if (usage.cheat) {'));
    assert.ok(eng.includes('if (prepOk && usage.bp) {'));
    assert.ok(!eng.includes('buildTrendValueGates'), '引擎不再引用趋势值门');
    assert.ok(!fpSrc.includes('buildTrendValueGates'), 'FP 不再生成趋势值门');
  });
}

console.log('F. T447 统一门层按激活集裁剪（gateUsage / decideGateLayer / 使用集门行）');
{
  const GL = require('../src/trading-engine/core/gate-layer.js');
  const FPmod = require('../src/market-analysis/factor-pre-buy-check.js');
  const clean = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 } }, cheatDerived: {} });
  const prepOk = { ok: true, token: '0xtok', pull: { anchorTickCount: 12, capped: false }, meta: {} };
  const AF = { status: 'assessed', act: 'mid', sbw: 'none', wash: null, path: 'mid_full', version: 'AF3', model: 'factor@AF3', arm: 'near_alive', trace: { idlePct: 12 } };
  const CHEAT = { status: 'analyzed', grade: 'healthy', reasons: [], levels: { stallBurstWave: null }, model: 'factor@CF1' };
  const BP = { status: 'assessed', assessment: { bucket: 'neutral', prob: null, rule: 'policy_stuffing_only' }, anchors: { exactEqualBlockMaxWallets: 2 }, model: 'factor@BPF3' };
  const trendless = (snap, opts) => FPmod.evaluateFactorPreBuy(snap, opts);

  check('F1 trendFactors 透传不再产生趋势值门行（全局移除）；FP 臂仍能读 trendFactors', () => {
    const r = FPmod.evaluateFactorPreBuy(clean(), { trendFactors: { riseLegSec: 4.2 } });
    assert.strictEqual(r.gates.filter((g) => g.category === 'trend').length, 0);
    const r2 = FPmod.evaluateFactorPreBuy(clean(), { armAllow: ['rise_leg_too_short'], pruneInactiveArms: true, trendFactors: { riseLegSec: 4.2 } });
    assert.strictEqual(r2.reason, 'rise_leg_too_short');
    assert.deepStrictEqual(r2.gates.map((g) => g.id), ['rise_leg_too_short']);
  });

  check('F2 gateUsage：激活类型（armed skip）只用 FP+BP；normal 全门用；直通/跳过映射', () => {
    const reg = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
    assert.deepStrictEqual(GL.gateUsage(GL.resolveGateActivation(reg.policy)), { fp: true, tpa: false, af: false, cheat: false, bp: true });
    assert.deepStrictEqual(GL.gateUsage(GL.resolveGateActivation({})), { fp: true, tpa: false, af: true, cheat: true, bp: true });
    assert.deepStrictEqual(GL.gateUsage(GL.resolveGateActivation({ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' })), { fp: false, tpa: false, af: false, cheat: false, bp: false });
    assert.deepStrictEqual(GL.gateUsage(GL.resolveGateActivation({ tpaCheck: 'active' })), { fp: true, tpa: true, af: true, cheat: true, bp: true });
  });

  check('F3 激活类型（普通做市币）门层产物：只落激活的 26 因子门 + 塞单门；af/cheat/tpa/trend 行全无；computed 不留痕', () => {
    const reg = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
    const act = GL.resolveGateActivation(reg.policy);
    const fp = Object.assign({ status: 'assessed' }, trendless(clean(), { armAllow: act.fpActiveArms, pruneInactiveArms: true, trendFactors: {} }));
    const dec = GL.decideGateLayer({ activation: act, prep: prepOk, fp, af: null, cheat: null, bp: BP });
    const rows = dec.sections.factorCheck.gates;
    assert.strictEqual(rows.length, act.fpActiveArms.length + 1);
    assert.ok(rows.every((r) => r.activated === true));
    assert.strictEqual(rows.filter((r) => r.group === 'fp').length, act.fpActiveArms.length);
    assert.deepStrictEqual(rows.filter((r) => r.group !== 'fp').map((r) => r.id), ['stuffing_gate']);
    assert.deepStrictEqual([dec.sections.actFrontGate, dec.sections.cheatCheck], [{ status: 'policy_pass', policy: 'actFront:pass' }, { status: 'policy_pass', policy: 'cheatCheck:skip', levels: { stallBurstWave: null } }]);
    assert.strictEqual(dec.sections.actFrontGate.computed, undefined);
    assert.strictEqual(dec.sections.cheatCheck.computed, undefined);
    assert.strictEqual(dec.pass, true);
  });

  check('F4 全直通类型（skip/all skip/all skip/bp skip）：零门行、零 computed、放行（tpaGate policy_pass 仍在段内）', () => {
    const act = GL.resolveGateActivation({ factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'skip' });
    const dec = GL.decideGateLayer({ activation: act, prep: prepOk, fp: Object.assign({ status: 'assessed' }, trendless(clean(), { pruneInactiveArms: true })), af: null, cheat: null, bp: null });
    assert.strictEqual(dec.pass, true);
    assert.deepStrictEqual(dec.sections.factorCheck.gates, []);
    assert.deepStrictEqual([dec.sections.factorCheck.computed, dec.sections.actFrontGate.computed, dec.sections.cheatCheck.computed, dec.sections.buyPoint.computed], [undefined, undefined, undefined, undefined]);
    assert.deepStrictEqual([dec.sections.tpaGate.status, dec.sections.actFrontGate.status, dec.sections.cheatCheck.status, dec.sections.buyPoint.status], ['policy_pass', 'policy_pass', 'policy_pass', 'policy_pass']);
  });

  check('F5 cheatOnly 裁剪跳过常规臂链（CHEAT_CLASS_ARM_CODES 空集）；add 内显式臂照算照展示', () => {
    const famThin = { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: { activity: { nearTail10BuyN: 3 }, famousTraces: { wallets: ['0xf1'], groupBuyBnb: 1, groupSellBnb: 0.5 } }, cheatDerived: { totalBuyBnb: 1 } };
    const r = trendless(famThin, { armClass: 'cheat', armAdd: ['wash_wallet_cluster'], pruneInactiveArms: true, trendFactors: { buyCountRatioPct: 90, washWalletCount: 7 } });
    assert.deepStrictEqual(r.gates.map((g) => g.id), ['wash_wallet']);
    assert.deepStrictEqual([r.pass, r.reason], [false, 'wash_wallet_cluster']);
  });

  check('F6 统一门层全类型决策不变（prune 前后 pass/primary 一致；门行只含激活）', () => {
    for (const t of PTR.POINT_TYPES) {
      const act = GL.resolveGateActivation(t.policy);
      const opts = {
        ...(act.fp === 'cheatOnly' ? { armClass: 'cheat' } : {}),
        ...(act.fp !== 'skip' && act.fpExempt.length ? { armExempt: act.fpExempt } : {}),
        ...(act.fp === 'skip' && act.fpActiveArms.length ? { armAllow: act.fpActiveArms } : {}),
        ...(act.fp !== 'skip' && act.fpActiveArms.length ? { armAdd: act.fpActiveArms } : {}),
      };
      const tf = { riseLegSec: 4.2, maxBlockBuyBnb: 3.2, buyCount60s: 13, tinyBuySharePct60s: 84.62 };
      const full = trendless(clean(), { ...opts, trendFactors: tf });
      const pruned = trendless(clean(), { ...opts, pruneInactiveArms: true, trendFactors: tf });
      const rowsFull = Array.isArray(full.gates) ? full.gates.filter((g) => g.activated === true) : [];
      assert.deepStrictEqual(
        { pass: pruned.pass, reason: pruned.reason, arms: pruned.arms, rows: pruned.gates.map((g) => g.id) },
        { pass: full.pass, reason: full.reason, arms: full.arms, rows: rowsFull.map((g) => g.id) },
        t.id);
    }
  });
}

console.log(fail === 0 ? `\n✅ fp_arm_prune 全部通过（${pass} 断言）` : `\n❌ fp_arm_prune：${fail} 失败 / ${pass} 通过`);
if (fail === 0) process.exitCode = 0;
