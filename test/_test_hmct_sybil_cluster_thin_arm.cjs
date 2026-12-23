#!/usr/bin/env node
'use strict';
/**
 * P-20261222-0400-hmct-sybil-thin high_momentum_cool_turnover 因子门·显式激活臂单测（零 DB 零网络）：
 *   臂 hmct_sybil_cluster_thin = sybilClusterHolderCircPct <= 0 AND (holdersExSybil < holders OR buyVolumeBnbExSybil > 0)（FP169 名单刷新重校准）
 *   A. 常量 / 版本（FP175 / PT322 / SPT8）/ 注册（末位 / 门码表 / 类别 / 激活集）
 *   B. 真值表：阈 0 + 双路证据门（hes<h 或 bv>0）命中 / 0.1、7.5、8.2 放行 / 名单缺失或空 0 语义 fail-open / 非有限与缺键 fail-open
 *   C. 门层分派（HMCT 现行 policy）：命中拒 / 放行 / 未激活只展示不拦 / 门行三元组与读数 / 其它类型不激活 / 触发层与主包零改动
 *   D. 页面镜像 / 模板版本 ?v=516 / 源码锁
 *
 * 用法：node test/_test_hmct_sybil_cluster_thin_arm.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'hmct_sybil_cluster_thin';
const ID = 'high_momentum_cool_turnover';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf, extra = {}) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf, ...extra });
const inv = (r) => r.pass === !r.gates.some((g) => g.blocked);

const HMCT_ARMS = [
  'mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell',
  'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth',
  'mm_early_low_exact_sell', 'dev_unwound', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant',
  ARM, 'hmct_chg30_overextended', 'hmct_low_quality_liquidity_heavy',
];

console.log('A. 常量 / 版本 / 注册');
check('A1 版本 FP175 / PT322 / SPT8；阈值常量单一来源 0；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HMCT_SYBIL_CLUSTER_THIN_MAX_PCT, 0);
  assert.strictEqual(typeof FP.armHmctSybilClusterThin, 'function');
});
check('A2 注册末位：ACTIVATION_ONLY_ARM_CODES / GATE_ARM_CODES / 键值单码 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], ARM);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], 'hmct_chg30_overextended');
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 106);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], 'hmct_chg30_overextended');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});

console.log('B. 纯函数真值表（证据门 / 0 语义 / fail-open）');
check('B1 阈 0 + 双路证据门：syb=0 且 (hes<h 或 bv>0) 命中；0.1 / 7.5 / 8.2 放行；无证据 syb=0 放行', () => {
  assert.deepStrictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 }),
    { hit: true, sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 });
  assert.deepStrictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 10, buyVolumeBnbExSybil: 5 }),
    { hit: true, sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 10 });
  assert.strictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 10, buyVolumeBnbExSybil: 0 }).hit, false);
  assert.strictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 10 }).hit, false);
  assert.strictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 0.1, holdersExSybil: 10, holders: 11 }).hit, false);
  assert.strictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 7.5, holdersExSybil: 10, holders: 11 }).hit, false);
  assert.strictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 8.2, holdersExSybil: 10, holders: 11 }).hit, false);
  assert.strictEqual(FP.armHmctSybilClusterThin({ sybilClusterHolderCircPct: 0.1, holdersExSybil: 10, holders: 10, buyVolumeBnbExSybil: 5 }).hit, false);
});
check('B2 ★证据门 / 0 语义：sybil 名单缺失或空集合（syb=0 且 hes==holders 且 bv=0）绝不误拦；无簇痕迹同 0 不命中', () => {
  // 名单缺失（FA：_sybilRosterActive=false → holdersExSybil=holderCount, buyVolumeBnbExSybil=0）或名单加载但无簇钱包持仓/买入
  for (const holders of [1, 5, 33, 100]) {
    const tf = { sybilClusterHolderCircPct: 0, holdersExSybil: holders, holders, buyVolumeBnbExSybil: 0 };
    assert.strictEqual(FP.armHmctSybilClusterThin(tf).hit, false, `roster-missing/no-holding holders=${holders}`);
    const r = viaReg(TYPE.policy, tf);
    assert.deepStrictEqual([r.pass, r.reason, ...triple(r)], [true, null, false, true, false]);
    assert.ok(inv(r));
  }
  // 已加载且有持筹（至少一个簇钱包正净持仓）但 sybil 占比仍 0 → 命中
  const r2 = viaReg(TYPE.policy, { sybilClusterHolderCircPct: 0, holdersExSybil: 32, holders: 33 });
  assert.deepStrictEqual([r2.pass, r2.reason, ...triple(r2)], [false, ARM, true, true, true]);
  assert.ok(inv(r2));
  // 已加载、当前无正净持仓但簇钱包历史买入过（bv>0）→ 命中
  const r2b = viaReg(TYPE.policy, { sybilClusterHolderCircPct: 0, holdersExSybil: 33, holders: 33, buyVolumeBnbExSybil: 4.6 });
  assert.deepStrictEqual([r2b.pass, r2b.reason, ...triple(r2b)], [false, ARM, true, true, true]);
  assert.ok(inv(r2b));
  // 名单有持筹但占比高于线 → 不命中
  const r3 = viaReg(TYPE.policy, { sybilClusterHolderCircPct: 8.2, holdersExSybil: 32, holders: 33 });
  assert.deepStrictEqual([r3.pass, r3.reason, ...triple(r3)], [true, null, false, true, false], 'FLIPWHEEL 8.2 放行');
  assert.ok(inv(r3));
});
check('B3 任一键 null / undefined / NaN / ±Infinity / 字符串 / 缺键 → fail-open 不命中且读数 null', () => {
  const base = { sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 };
  for (const k of ['sybilClusterHolderCircPct', 'holdersExSybil', 'holders']) {
    for (const bad of [null, undefined, NaN, Infinity, -Infinity, '5']) {
      const tf = { ...base, [k]: bad };
      const a = FP.armHmctSybilClusterThin(tf);
      assert.strictEqual(a.hit, false, `${k}=${String(bad)}`);
      assert.strictEqual(a[k], null, `${k} 读数须 null`);
      const r = viaReg(TYPE.policy, tf);
      assert.deepStrictEqual([r.pass, r.reason, ...triple(r)], [true, null, false, true, false], `${k}=${String(bad)}`);
    }
    const tfMissing = { ...base };
    delete tfMissing[k];
    assert.strictEqual(FP.armHmctSybilClusterThin(tfMissing).hit, false);
    assert.strictEqual(viaReg(TYPE.policy, tfMissing).pass, true);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(FP.armHmctSybilClusterThin(tf), { hit: false, sybilClusterHolderCircPct: null, holdersExSybil: null, holders: null });
  }
});

console.log('C. 门层分派（HMCT 现行 policy）与激活范围');
check('C1 命中拒 reason=hmct_sybil_cluster_thin；三元组全真、arms=[arm]；门行 label/value/line/category 同步', () => {
  const r = viaReg(TYPE.policy, { sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 });
  assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(r), [true, true, true]);
  assert.ok(inv(r));
  const g = row(r);
  assert.strictEqual(g.label, '组织/参与·sybil 协同簇持筹过薄');
  assert.strictEqual(g.value, 'Sybil大簇持仓占流通 0%｜持币 11｜剔簇 10');
  assert.ok(g.line.includes('sybilClusterHolderCircPct <= 0') && g.line.includes('holdersExSybil < holders') && g.line.includes('buyVolumeBnbExSybil > 0') && g.line.includes('fail-open') && g.line.includes('名单缺失'));
  assert.strictEqual(g.category, 'participation');
  assert.strictEqual(g.id, r.gates[r.gates.length - 2].id, '门行倒数第二（其后 hmct_chg30_overextended）');
  assert.strictEqual(g.value, 'Sybil大簇持仓占流通 0%｜持币 11｜剔簇 10');
});
check('C2 放行 / 未激活只展示不拦 / cheatOnly 不激活 / 键缺失读数如实「—」', () => {
  const ok = viaReg(TYPE.policy, { sybilClusterHolderCircPct: 0.1, holdersExSybil: 10, holders: 11 });
  assert.deepStrictEqual([ok.pass, ok.reason, ...triple(ok)], [true, null, false, true, false]);
  const miss = viaReg(TYPE.policy, {});
  assert.deepStrictEqual([miss.pass, miss.reason, ...triple(miss)], [true, null, false, true, false]);
  assert.strictEqual(row(miss).value, 'Sybil大簇持仓占流通 —｜持币 —｜剔簇 —');
  // 未激活：只激活另一臂 → 原始命中在（hit=true）但 activated/blocked=false，pass
  const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['mm_holder_stall'], trendFactors: { sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 } });
  assert.deepStrictEqual([off.pass, off.reason, ...triple(off)], [true, null, true, false, false]);
  assert.ok(off.rawHits.includes(ARM));
  // cheatOnly（作弊类）下显式激活臂不激活
  const cheatOnly = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 } });
  assert.deepStrictEqual([cheatOnly.pass, cheatOnly.reason], [true, null]);
  assert.ok(!cheatOnly.arms.includes(ARM));
});
check('C3 激活范围：仅 high_momentum_cool_turnover policy.factorCheckArmActivate 末位（12→13 臂）；其余 18 类型零激活', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: HMCT_ARMS,
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
  });
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 15);
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.filter((a) => a === ARM).length, 1);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不得激活 ${ARM}`);
  }
});
check('C4 其它类型逐类型扫描：命中帧下唯一被本臂拦的=high_momentum_cool_turnover；全部类型不变式成立', () => {
  const tf = { sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11 };
  const blockers = [];
  for (const t of R.POINT_TYPES) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(t.policy || {}), trendFactors: tf });
    assert.ok(inv(r), `${t.id} 不变式破坏`);
    if (r.gates.some((g) => g.id === ARM && g.blocked)) blockers.push(t.id);
  }
  assert.deepStrictEqual(blockers, [ID]);
});
check('C5 触发层与主包零改动：HMCT 判据 / P25 买腿 condition 不含 sybilClusterHolderCircPct 与 holdersExSybil；主包 v182 不变', () => {
  assert.ok(!TYPE.condition.includes('sybilClusterHolderCircPct'));
  assert.ok(!TYPE.condition.includes('holdersExSybil'));
  const leg25 = PACK.buyLegs.find((l) => l.priority === 25);
  assert.ok(leg25 && leg25.pointType === ID);
  assert.strictEqual(leg25.condition, TYPE.condition);
  assert.ok(!leg25.condition.includes('sybilClusterHolderCircPct'));
  assert.strictEqual(PACK.buyLegs.length, 21);
});
check('C6 与其它臂同命中时链序：更前臂领拒因，本臂仍 blocked；本臂不变式成立', () => {
  // HMCT 清单中 mm_holder_stall 在更前位置：holderTrendMedianUp==0 触发
  const r = viaReg(TYPE.policy, {
    sybilClusterHolderCircPct: 0, holdersExSybil: 10, holders: 11,
    holderTrendMedianUp: 0,
  });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, 'mm_holder_stall');
  assert.ok(r.arms.includes(ARM));
  assert.ok(r.gates.some((g) => g.id === ARM && g.blocked));
  assert.ok(inv(r));
});

console.log('D. 页面镜像 / 模板版本 / 源码锁');
check('D1 信号页类别镜像与后端一致；模板版本 ?v=516', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/hmct_sybil_cluster_thin:\s*'participation'/.test(js));
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=525'));
  assert.ok(!html.includes('experiment_signals.js?v=520'));
});
check('D2 因子门源码锁：版本 / 常量 / 臂函数 / eval / onlyHits / buildFactorGates / 门行 / 导出 / 类别', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fp.includes('P-20261222-0400-hmct-sybil-thin'));
  assert.ok(fp.includes('const HMCT_SYBIL_CLUSTER_THIN_MAX_PCT = 0;'));
  assert.ok(fp.includes('function armHmctSybilClusterThin(tf)'));
  assert.ok(fp.includes("const hmctSybilClusterThin = evalArm('hmct_sybil_cluster_thin', () => armHmctSybilClusterThin(opts.trendFactors || null));"));
  assert.ok(fp.includes('...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'hmct_sybil_cluster_thin', label: '组织/参与·sybil 协同簇持筹过薄',"));
  assert.ok(fp.includes("hmct_sybil_cluster_thin: ['hmct_sybil_cluster_thin'],"));
  assert.ok(fp.includes("hmct_sybil_cluster_thin: 'participation'"));
  assert.ok(fp.includes("'high_hold_rise_concentration_low', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended']);"));
  assert.ok(fp.includes('HMCT_SYBIL_CLUSTER_THIN_MAX_PCT, armHmctSybilClusterThin,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
  assert.ok(rsrc.includes("factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell', 'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth', 'mm_early_low_exact_sell', 'dev_unwound', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'hmct_low_quality_liquidity_heavy'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'hmct_sybil_cluster_thin'/g) || []).length, 1, '注册表代码仅 HMCT policy 1 处');
});

console.log(`\n_test_hmct_sybil_cluster_thin_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
