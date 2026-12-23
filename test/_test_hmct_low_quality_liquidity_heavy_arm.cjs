#!/usr/bin/env node
'use strict';
/**
 * P-20261223-0915-hmct-low-quality-liquidity 单测（零 DB 零网络）：
 *   high_momentum_cool_turnover 新增显式激活臂 hmct_low_quality_liquidity_heavy = lowQualityBuySharePct >= 66（拒）
 *     - 单因子单阈值 atomic（condition 形状 = lowQualityBuySharePct >= 66）
 *     - 仅 HMCT policy.factorCheckArmActivate 末位追加（14→15 臂；含 stuffing 合计 15→16 门）
 *     - 不改 P25 触发腿 / 注册表判据 / 主包 v184 / 卖腿 / 其它 26 类型
 *     - FP175→FP176；PT322→PT323；SPT8 不变；模板 ?v=524→525
 *     - null/缺键/非有限 fail-open 不命中；0 有证据零值放行
 *
 *   A. 常量 / 版本 / 注册（GATE_ARM_CODES / ACTIVATION_ONLY / 类别 / 导出）
 *   B. 真值表与 fail-open
 *   C. 激活范围（仅 HMCT 15 臂）/ 两层同文 / 其它类型 policy 零变化
 *   D. armed / pruneInactive allow 门行为：门行三元组 / 链序 / 其它类型不拦
 *   E. 页面镜像 / 模板版本 / 源码接线锁 / 触发层与主包零改动
 *
 * 用法：node test/_test_hmct_low_quality_liquidity_heavy_arm.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'hmct_low_quality_liquidity_heavy';
const KEY = 'lowQualityBuySharePct';
const ID = 'high_momentum_cool_turnover';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const ARMS15 = [
  'mm_heavy_sell_pressure', 'mm_giant_buy_block', 'mm_big_buyer_dumping', 'mm_dev_partial_sell',
  'mm_exact_roundtrip', 'mm_thin_main_blocks', 'mm_holder_stall', 'mm_holder_recent4_no_growth',
  'mm_early_low_exact_sell', 'dev_unwound', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant',
  'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', ARM,
];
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

console.log('A. 常量 / 版本 / 注册');
check('A1 版本 FP176 / PT323 / SPT8；阈值常量单一来源 66；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.HMCT_LOW_QUALITY_LIQUIDITY_HEAVY_MIN_PCT, 66);
  assert.strictEqual(typeof FP.armHmctLowQualityLiquidityHeavy, 'function');
});
check('A2 注册：ACTIVATION_ONLY 前缀段含本臂 / GATE_ARM_CODES 单码 / 键数 108·106 / 类别 participation', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], 'hmct_chg30_overextended', '旧尾序不变（hmct_chg30 末位）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].indexOf(ARM), 5, '新臂接在旧前缀 5 臂之后、旧 BASE 之前（保留旧 slice(0,3)/尾部负偏移锁）');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 108);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 106);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A3 版本常量源码注记：FP176 / PT323 与本臂摘要', () => {
  const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(fsrc.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fsrc.includes('hmct_low_quality_liquidity_heavy'));
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
});

console.log('B. 纯函数真值表（恰线 / 0 语义 / fail-open）');
check('B1 恰 66 命中；66.01/70/90 命中；65.99/65/0 放行（0 有证据零值）', () => {
  assert.deepStrictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 66 }), { hit: true, lowQualityBuySharePct: 66 });
  assert.strictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 66.01 }).hit, true);
  assert.strictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 70 }).hit, true);
  assert.strictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 100 }).hit, true);
  assert.deepStrictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 65.99 }), { hit: false, lowQualityBuySharePct: 65.99 });
  assert.strictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 65 }).hit, false);
  assert.strictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: 0 }).hit, false, '0 有证据零值放行');
});
check('B2 null / undefined / NaN / ±Infinity / 字符串 / 缺键 → fail-open 不命中且读数 null', () => {
  for (const bad of [null, undefined, NaN, Infinity, -Infinity, '66', '70', {}, true]) {
    const a = FP.armHmctLowQualityLiquidityHeavy({ [KEY]: bad });
    assert.strictEqual(a.hit, false, String(bad));
    assert.strictEqual(a.lowQualityBuySharePct, null, String(bad));
  }
  for (const tf of [{}, null, undefined, { other: 1 }]) {
    const a = FP.armHmctLowQualityLiquidityHeavy(tf);
    assert.strictEqual(a.hit, false, JSON.stringify(tf));
    assert.strictEqual(a.lowQualityBuySharePct, null);
  }
});

console.log('C. 激活范围（仅 HMCT 15 臂）/ 两层同文 / 其它类型零变化');
check('C1 HMCT policy = 15 臂（末位本臂），其它维度原样；其余 26 类型零激活', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip', factorCheckArmActivate: ARMS15,
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
  assert.strictEqual(TYPE.policy.factorCheckArmActivate.length, 15);
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID], '仅 HMCT 激活本臂');
  assert.strictEqual(R.POINT_TYPES.length, 27);
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ARMS15);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'stuffingOnly');
  // 其它类型代表 policy 逐键不变（arm 数/末位臂）
  assert.strictEqual(pol('high_hold_retail').factorCheckArmActivate.length, 19);
  assert.strictEqual(pol('high_hold_retail').factorCheckArmActivate[18], 'high_hold_rise_concentration_low');
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate.length, 28);
  assert.strictEqual(pol('market_maker_regular_pit').factorCheckArmActivate[27], 'mm_reg_launch_bundle_cluster_dom');
  assert.strictEqual(pol('mm_early_confirm').factorCheckArmActivate.length, 34);
  assert.strictEqual(pol('normal').factorCheckArmActivate, undefined);
});
check('C2 两层同文：注册表 policy 与 factor-pre-buy-check 激活/门码/类别两侧同名同义', () => {
  const arm = TYPE.policy.factorCheckArmActivate[14];
  assert.strictEqual(arm, ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[arm], [arm]);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(arm));
  assert.strictEqual(FP.factorGateCategory(arm), 'participation');
  const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(fsrc.includes("hmct_low_quality_liquidity_heavy: ['hmct_low_quality_liquidity_heavy'],"));
  assert.ok(rsrc.includes("'hmct_chg30_overextended', 'hmct_low_quality_liquidity_heavy'],"));
});
check('C3 其它类型命中场景不拦：lowQualityBuySharePct=90 在其它类型 policy 下 reason≠本臂', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal', 'steady_trend_climb', 'early_pullback_hold_refined', 'mm_early_confirm', 'epr_absorption']) {
    const r = viaReg(pol(id), { [KEY]: 90 });
    assert.notStrictEqual(r.reason, ARM, `${id}`);
    assert.ok(!(r.arms || []).includes(ARM), `${id} 不应含本臂`);
  }
});

console.log('D. armed / pruneInactive allow 门行为');
check('D1 HMCT armed allow + pruneInactiveArms：66/70 拒 reason=本臂；15 门行在场；65.99/0/缺键 pass', () => {
  const opts = { ...engineOpts(TYPE.policy), pruneInactiveArms: true };
  for (const v of [66, 66.01, 70, 95.5]) {
    const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]], `v=${v}`);
    assert.strictEqual(hit.gates.length, 15, `gates v=${v}`);
    assert.deepStrictEqual([...hit.gates.map((g) => g.id)].sort(), [...ARMS15].sort());
    assert.strictEqual(hit.gates[hit.gates.length - 1].id, 'hmct_chg30_overextended', '旧门行尾序不变');
    assert.deepStrictEqual(triple(hit), [true, true, true]);
    assert.deepStrictEqual(hit.rawHits, [ARM]);
    assert.ok(inv(hit));
  }
  for (const v of [0, 30, 64.04, 65.99]) {
    const keep = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([keep.pass, keep.reason], [true, null], `v=${v}`);
    assert.strictEqual(keep.gates.length, 15);
    assert.deepStrictEqual(triple(keep), [false, true, false]);
    assert.strictEqual(row(keep).value, v);
    assert.deepStrictEqual(keep.rawHits, []);
  }
  for (const tf of [{}, { [KEY]: null }, { [KEY]: undefined }, { [KEY]: NaN }, { [KEY]: Infinity }, { [KEY]: '80' }]) {
    const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: tf });
    assert.deepStrictEqual([missing.pass, missing.reason], [true, null], JSON.stringify(tf));
    assert.strictEqual(missing.gates.length, 15);
    assert.strictEqual(row(missing).value, null);
    assert.deepStrictEqual(triple(missing), [false, true, false]);
  }
});
check('D2 链序：本臂末位（与 chg30 同命中 → reason=chg30）；仅 allow 本臂 → reason=本臂', () => {
  const both = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    ...engineOpts(TYPE.policy), pruneInactiveArms: true,
    trendFactors: { [KEY]: 90, chg30Pct: 300 },
  });
  assert.deepStrictEqual([both.pass, both.reason, both.arms], [false, 'hmct_chg30_overextended', ['hmct_chg30_overextended', ARM]], '本臂末位：前臂先拒');
  const only = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    armAllow: [ARM], pruneInactiveArms: true, trendFactors: { [KEY]: 90, chg30Pct: 300 },
  });
  assert.deepStrictEqual([only.pass, only.reason, only.arms], [false, ARM, [ARM]]);
});
check('D3 未激活类型 / 非 allow 路径：门行 hit=true 但 activated=false/blocked=false 不拦', () => {
  for (const id of ['high_hold_retail', 'market_maker_regular_pit', 'normal']) {
    const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(pol(id)), trendFactors: { [KEY]: 90 }, pruneInactiveArms: true });
    assert.strictEqual(r.pass, true, `${id} pass`);
    assert.ok(!r.gates.some((g) => g.id === ARM), `${id} 未激活不生成本臂门行`);
  }
  const other = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['wash_wallet_cluster'], trendFactors: { [KEY]: 90 }, pruneInactiveArms: true });
  assert.strictEqual(other.pass, true);
  assert.ok(!other.gates.some((g) => g.id === ARM));
  const full = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 90 } });
  assert.strictEqual(full.pass, true, '非 allow/非 add 路径显式激活臂不参与常规臂链');
  const g = row(full);
  assert.deepStrictEqual([g.hit, g.activated, g.blocked], [true, false, false]);
  assert.ok(!full.arms.includes(ARM));
});
check('D4 门行形状：label/category/value(number|null)/line 文案 / 无 trendFactors 占位 null', () => {
  const r = viaReg(TYPE.policy, { [KEY]: 70 });
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·低质量流动性买入占比过高');
  assert.strictEqual(g.value, 70);
  assert.strictEqual(g.category, 'participation');
  assert.ok(g.line.includes(`${KEY} >= 66`), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.ok(g.line.includes('notorious'));
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: {} });
  const gm = row(miss);
  assert.strictEqual(gm.value, null);
  assert.strictEqual(gm.hit, false);
});
check('D5 空态 FA 探针：lowQualityBuySharePct=null → 臂不命中（end-to-end 零假阳）', () => {
  const fa = new FA({ fourmemeWs: { maxTrackedTokens: 100 }, maintainClassifierTracks: false }, { info() {}, warn() {}, error() {}, debug() {} });
  const A = '0x' + 'ee'.repeat(20);
  fa.registerToken(A, { createdAtMs: 1700000000000 - 1000, totalSupply: 1e9, symbol: 'E', platform: 'fourmeme' });
  const f = fa.buildFactorMap(A, 1700000000000 + 1000);
  assert.strictEqual(f[KEY], null);
  assert.strictEqual(FP.armHmctLowQualityLiquidityHeavy({ [KEY]: f[KEY] }).hit, false);
});

console.log('E. 页面镜像 / 模板 / 源码接线锁 / 触发层与主包零改动');
check('E1 信号页类别镜像与后端一致（落在 BY_ID 块内）；模板版本 ?v=525 不再引用 524', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
  assert.ok(m, '缺 mirror block');
  const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
  const jsMap = Function(`"use strict"; return (${expr});`)();
  assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
  assert.strictEqual(jsMap[ARM], 'participation');
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=525'));
  assert.ok(!html.includes('experiment_signals.js?v=524'));
});
check('E2 源码接线锁：臂函数/门行/evalArm/onlyHits push/exports/FA 写点与读点', () => {
  const fsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fsrc.includes('const HMCT_LOW_QUALITY_LIQUIDITY_HEAVY_MIN_PCT = 66;'));
  assert.ok(fsrc.includes('function armHmctLowQualityLiquidityHeavy(tf) {'));
  assert.ok(fsrc.includes(`const hmctLowQualityLiquidityHeavy = evalArm('${ARM}', () => armHmctLowQualityLiquidityHeavy(opts.trendFactors || null));`));
  assert.ok(fsrc.includes('if (hmctLowQualityLiquidityHeavyCode.length) onlyHits.push(...hmctLowQualityLiquidityHeavyCode);'));
  assert.ok(fsrc.includes('hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fsrc.includes(`id: '${ARM}', label: '参与结构·低质量流动性买入占比过高',`));
  assert.ok(fsrc.includes(`${ARM}: ['${ARM}'],`));
  assert.ok(fsrc.includes(`${ARM}: 'participation'`));
  assert.ok(fsrc.includes('HMCT_LOW_QUALITY_LIQUIDITY_HEAVY_MIN_PCT, armHmctLowQualityLiquidityHeavy,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(new RegExp(`'${ARM}'`, 'g')) || []).length, 1, '注册表代码仅 HMCT policy 1 处');
  const fasrc = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fasrc.includes('_trackLowQualityBuyShareBlock(state, blockNumber, _bwb, walletAddr, bnbAmount, _bwbHas);'));
  assert.ok(fasrc.indexOf('_trackLowQualityBuyShareBlock(state, blockNumber, _bwb, walletAddr, bnbAmount, _bwbHas);') <
    fasrc.indexOf('_bwb.set(walletAddr, (_bwb.get(walletAddr) || 0) + bnbAmount);'), '旧块贡献须在 _bwb.set 前算');
  assert.ok(fasrc.includes('lowQualityBuySharePct: _lowQualityBuySharePct,'));
  assert.ok(fasrc.includes('const _lowQualityBuySharePct = state.totalBuyBnb > 0'));
});
check('E3 触发层 P25 / 注册表判据 / 主包 / 卖腿零改动：无新臂/新键引用', () => {
  const L25 = PACK.buyLegs.find((l) => l.priority === 25);
  assert.ok(L25, '主包缺 P25');
  assert.strictEqual(L25.condition, R.HIGH_MOMENTUM_COOL_TURNOVER_CONDITION);
  assert.ok(!L25.condition.includes(KEY) && !L25.condition.includes(ARM));
  assert.ok(!PACK.buyLegs.some((l) => String(l.condition || '').includes(KEY) || String(l.condition || '').includes(ARM)), '买腿条件零引用');
  assert.ok(!PACK.sellLegs.some((l) => String(l.condition || '').includes(KEY) || String(l.condition || '').includes(ARM)), '卖腿零引用');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(!new RegExp(`HIGH_MOMENTUM_COOL_TURNOVER_CONDITION\\s*=[^;]*${ARM}`).test(rsrc));
  assert.ok(!new RegExp(`HIGH_MOMENTUM_COOL_TURNOVER_CONDITION\\s*=[^;]*${KEY}`).test(rsrc));
});

console.log(`\n_test_hmct_low_quality_liquidity_heavy_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
