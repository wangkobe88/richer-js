#!/usr/bin/env node
'use strict';
// P-20261224-1510-late-famous-follow-crowd late_pit 新增显式激活臂 mm_late_famous_follow_crowd（FP184 / PT334）零 DB 零网络单测
//
// 判据 = FA 既有键 famousFollowSlotMaxWallets >= 13（拒）= 全生命周期单调 max：famous 买入后 2s 闭窗内
//   非 famous 跟单钱包去重数 >=13 → famous 点火+簇群跟单的脚本拉盘票污点（late_pit 把簇群派发前台阶误认做市回踩坑）。
//   口径：写点在 wallet 段 _noteFollowCrowd；live 两阶段喂食 wallet 段滞后可少计（fail-open）；
//   重启/复流后锚从空起（fail-open）；无 famous 买/名单未加载 → 0（fail-open）。
//   键缺失 / null / NaN / 非数值字符串 / ±Infinity → fail-open 不命中。
//   显式激活臂（ACTIVATION_ONLY）+ 不进常规臂链；仅 market_maker_late_pit policy.factorCheckArmActivate 末位激活才拦。
//   触发腿 P31（MM_LATE_PIT_CONDITION）/ 早买前提 P29（mm_early_confirm premise confirmGate:false）/ 既有 10 臂 / 卖侧零改动。
//
// 覆盖：
//   A. 版本 / 常量 / 注册 / 真值表（13 命中、12.9999 不命中、13.0001 命中；缺证据 fail-open）
//   B. 真 FA 端到端（famous 买 + 13 非 famous 钱包 2s 内跟单 → 13 命中；12 跟单不命中；污点不洗）
//   C. 激活范围（仅 market_maker_late_pit policy 末位；其它类型零激活；非激活类型不拦）
//   D. 门行形状 / 页面类别镜像 / 模板 ?v= / 源码接线锁 / P31·P29 零改动

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_late_famous_follow_crowd';
const KEY = 'famousFollowSlotMaxWallets';
const TYPE_ID = 'market_maker_late_pit';
const LATE = R.POINT_TYPES.find((t) => t.id === TYPE_ID);
const REGULAR = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
const EARLY_CONFIRM = R.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
const arm = FP.armMmLateFamousFollowCrowd;
const ORIGINAL_10 = ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'];

function cleanSnapshot() {
  return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf, extra = {}) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf, ...extra });
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

let txSeq = 0;
function mkTick(token, ts, isBuy, priceBnb, bnbAmount, wallet, block) {
  return {
    token_address: token,
    trade_type: isBuy ? 'buy' : 'sell',
    trader_address: wallet,
    sender_address: wallet,
    price_bnb: priceBnb,
    price_usd: priceBnb > 0 ? priceBnb * 600 : null,
    bnb_amount: bnbAmount,
    token_amount: 5e7,
    block_number: block,
    timestamp: ts,
    tx_hash: '0x' + (++txSeq).toString(16).padStart(8, '0'),
    log_index: txSeq,
    price_outlier: false,
  };
}

console.log('A. 版本 / 常量 / 注册 / 真值表');
check('A1 版本 FP184 / PT334 / SPT8；阈值常量 13；臂函数导出；显式激活臂集与 GATE_ARM_CODES 末位', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_LATE_FAMOUS_FOLLOW_CROWD_MIN_WALLETS, 13);
  assert.strictEqual(typeof FP.armMmLateFamousFollowCrowd, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], ARM);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不加入确认帧跳过集');
});

check('A2 真值表：13 命中 / 12.9999 不命中 / 13.0001 命中 / 池内实值 13·14·15·16 命中、12 不命中', () => {
  for (const [v, hitExp] of [
    [13, true], [12.9999, false], [13.0001, true], [12, false], [13.5, true], [14, true], [15, true], [16, true],
    [0, false], [-5, false], [13.0 - 1e-12, false],
  ]) {
    const h = arm({ [KEY]: v });
    assert.strictEqual(h.hit, hitExp, `arm v=${v}`);
    assert.strictEqual(h.famousFollowSlotMaxWallets, v);
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: v } });
    assert.strictEqual(ev.pass, !hitExp, `eval v=${v}`);
    assert.strictEqual(ev.reason, hitExp ? ARM : null, `reason v=${v}`);
  }
});

check('A3 缺证据 fail-open：null / 缺键 / NaN / 字符串 / Infinity / -Infinity / 对象 / 数组', () => {
  for (const [label, tf] of [
    ['null', { [KEY]: null }],
    ['缺键', {}],
    ['undefined', { [KEY]: undefined }],
    ['NaN', { [KEY]: NaN }],
    ['字符串13', { [KEY]: '13' }],
    ['字符串14', { [KEY]: '14' }],
    ['Infinity', { [KEY]: Infinity }],
    ['-Infinity', { [KEY]: -Infinity }],
    ['对象', { [KEY]: { v: 14 } }],
    ['数组', { [KEY]: [14] }],
  ]) {
    const h = arm(tf);
    assert.strictEqual(h.hit, false, `arm ${label}`);
    assert.strictEqual(h.famousFollowSlotMaxWallets, null, `arm key ${label}`);
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });
    assert.deepStrictEqual([ev.pass, ev.reason], [true, null], `eval ${label}`);
    assert.deepStrictEqual(triple(ev), [false, true, false], `triple ${label}`);
  }
});

console.log('B. 真 FA 端到端（famous 买 + 2s 闭窗跟单计数 → 本臂）');
check('B1 famous 0.396 买 → 2s 内 13 个非 famous 钱包跟单 → famousFollowSlotMaxWallets=13 → 本臂命中拒', () => {
  const T0 = 1766500000000;
  const tok = '0x' + '1a'.repeat(20);
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  FA.setFamousCopyWalletsForTest(new Set(['0xfamous0000000000000000000000000000000001']));
  try {
    fa.registerToken(tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'LF', platform: 'fourmeme' });
    fa.processTick(mkTick(tok, T0 + 500, true, 1e-8, 0.05, '0xearlywallet', 1), { emitFactors: false });
    fa.processTick(mkTick(tok, T0 + 1000, true, 1e-8, 0.396, '0xfamous0000000000000000000000000000000001', 2), { emitFactors: false });
    for (let i = 0; i < 13; i++) {
      fa.processTick(mkTick(tok, T0 + 1100 + i * 50, true, 1e-8, 0.01, '0xfollow' + String(i).padStart(2, '0'), 2 + i), { emitFactors: false });
    }
    const f = fa.buildFactorMap(tok, T0 + 1800);
    assert.strictEqual(f[KEY], 13, '13 非 famous 钱包 2s 闭窗内跟单');
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: f[KEY] } });
    assert.deepStrictEqual([ev.pass, ev.reason], [false, ARM]);
    assert.deepStrictEqual(triple(ev), [true, true, true]);
  } finally { FA.setFamousCopyWalletsForTest(null); }
});

check('B2 12 个跟单钱包 → 12 不命中（不拒）；13 为整数边界下沿', () => {
  const T0 = 1766500000000;
  const tok = '0x' + '2b'.repeat(20);
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  FA.setFamousCopyWalletsForTest(new Set(['0xfamous0000000000000000000000000000000001']));
  try {
    fa.registerToken(tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'LF2', platform: 'fourmeme' });
    fa.processTick(mkTick(tok, T0 + 1000, true, 1e-8, 0.3, '0xfamous0000000000000000000000000000000001', 2), { emitFactors: false });
    for (let i = 0; i < 12; i++) {
      fa.processTick(mkTick(tok, T0 + 1100 + i * 50, true, 1e-8, 0.01, '0xfollow' + String(i).padStart(2, '0'), 2 + i), { emitFactors: false });
    }
    const f = fa.buildFactorMap(tok, T0 + 1800);
    assert.strictEqual(f[KEY], 12);
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: f[KEY] } });
    assert.deepStrictEqual([ev.pass, ev.reason], [true, null]);
    assert.deepStrictEqual(triple(ev), [false, true, false]);
  } finally { FA.setFamousCopyWalletsForTest(null); }
});

check('B3 全生命周期单调 max 污点不洗：13 跟单后过 10s 再 famous 买仅 1 跟单 → 仍读 13（命中）', () => {
  const T0 = 1766500000000;
  const tok = '0x' + '3c'.repeat(20);
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  FA.setFamousCopyWalletsForTest(new Set(['0xfamous0000000000000000000000000000000001']));
  try {
    fa.registerToken(tok, { createdAtMs: T0, totalSupply: 1e9, symbol: 'LF3', platform: 'fourmeme' });
    fa.processTick(mkTick(tok, T0 + 1000, true, 1e-8, 0.3, '0xfamous0000000000000000000000000000000001', 2), { emitFactors: false });
    for (let i = 0; i < 13; i++) {
      fa.processTick(mkTick(tok, T0 + 1100 + i * 50, true, 1e-8, 0.01, '0xfollow' + String(i).padStart(2, '0'), 2 + i), { emitFactors: false });
    }
    fa.processTick(mkTick(tok, T0 + 12000, true, 1e-8, 0.3, '0xfamous0000000000000000000000000000000001', 20), { emitFactors: false });
    fa.processTick(mkTick(tok, T0 + 12100, true, 1e-8, 0.01, '0xlaterfollow', 21), { emitFactors: false });
    const f = fa.buildFactorMap(tok, T0 + 13000);
    assert.strictEqual(f[KEY], 13, '全生命周期 max 不回退');
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: f[KEY] } });
    assert.deepStrictEqual([ev.pass, ev.reason], [false, ARM]);
  } finally { FA.setFamousCopyWalletsForTest(null); }
});

console.log('C. 激活范围与门层三元组');
check('C1 仅 market_maker_late_pit 激活：policy 末位追加 10→11 臂；既有 10 臂顺序不变；其它类型均无本臂', () => {
  assert.ok(LATE);
  assert.strictEqual(LATE.policy.factorCheckArmActivate.length, 11);
  assert.deepStrictEqual(LATE.policy.factorCheckArmActivate.slice(0, 10), ORIGINAL_10);
  assert.deepStrictEqual(LATE.policy.factorCheckArmActivate.slice(-1), [ARM]);
  assert.deepStrictEqual(LATE.policy, { factorCheckArms: 'skip', factorCheckArmActivate: [...ORIGINAL_10, ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  const activators = R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(activators, [TYPE_ID]);
  assert.ok(REGULAR);
  for (const t of R.POINT_TYPES) {
    if (t.id === TYPE_ID) continue;
    assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), `${t.id} 不得激活本臂`);
  }
});

check('C2 非激活类型命中条件也不拦（门行未激活/裁剪时不落）；全臂链默认路径命中只展示不拦', () => {
  const evEarly = viaReg(EARLY_CONFIRM.policy, { [KEY]: 30 }, { pruneInactiveArms: true });
  assert.deepStrictEqual([evEarly.pass, evEarly.reason], [true, null]);
  assert.ok(!evEarly.gates.some((g) => g.id === ARM), 'pruneInactive 下未激活臂不落门行');
  const evEarlyFull = viaReg(EARLY_CONFIRM.policy, { [KEY]: 30 }, { pruneInactiveArms: false });
  assert.deepStrictEqual(triple(evEarlyFull), [true, false, false]);
  const evReg = viaReg(REGULAR.policy, { [KEY]: 30 }, { pruneInactiveArms: true });
  assert.deepStrictEqual([evReg.pass, evReg.reason], [true, null]);
  const evFull = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 30 } });
  assert.deepStrictEqual([evFull.pass, evFull.reason, evFull.arms], [true, null, []]);
  assert.deepStrictEqual(triple(evFull), [true, false, false]);
  assert.ok(evFull.rawHits.includes(ARM), 'rawHits 留痕');
});

check('C3 替换式 armed + pruneInactive：late_pit 真实 policy 下 11 门全激活；13 拒 / 12.9999 过 / 缺键过', () => {
  const opts = { ...engineOpts(LATE.policy), pruneInactiveArms: true };
  assert.strictEqual(opts.armAllow.length, 11);
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 13 } });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.strictEqual(hit.gates.length, 11);
  assert.ok(hit.gates.every((g) => g.activated === true));
  assert.deepStrictEqual([row(hit).hit, row(hit).activated, row(hit).blocked], [true, true, true]);
  assert.deepStrictEqual(hit.rawHits, [ARM]);
  for (const [v, hitExp] of [[12.9999, false], [13.0001, true], [14, true], [16, true], [12, false], [0, false]]) {
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([ev.pass, ev.reason], hitExp ? [false, ARM] : [true, null], `v=${v}`);
    assert.deepStrictEqual(triple(ev), [hitExp, true, hitExp], `v=${v}`);
  }
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
});

check('C4 gateActivated 语义：仅 allow 含本臂时激活；armExempt 可撤；非 allow 路径不激活', () => {
  assert.strictEqual(FP.gateActivated(ARM, null, null, LATE.policy.factorCheckArmActivate), true);
  assert.strictEqual(FP.gateActivated(ARM, null, null, ['mm_heavy_sell_pressure']), false);
  assert.strictEqual(FP.gateActivated(ARM, null, new Set([ARM]), LATE.policy.factorCheckArmActivate), false);
  assert.strictEqual(FP.gateActivated(ARM, null, null), false);
});

console.log('D. 门行形状 / 页面镜像 / 模板 / 源码接线锁 / P31·P29 零改动');
check('D1 门行 label/value/line/category/hit；缺键读数如实「—」', () => {
  const hit = viaReg(LATE.policy, { [KEY]: 14 });
  const g = row(hit);
  assert.strictEqual(g.label, '参与结构·famous 跟单拥挤污点');
  assert.strictEqual(g.category, 'participation');
  assert.ok(g.value.includes('14'), g.value);
  assert.ok(g.line.includes(`${KEY} >= 13`), g.line);
  assert.ok(g.line.includes('全生命周期单调 max'), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.ok(g.line.includes('仅 market_maker_late_pit'), g.line);
  assert.strictEqual(g.source, 'gate');
  assert.strictEqual(g.code, ARM);
  const miss = viaReg(LATE.policy, {});
  assert.ok(row(miss).value.includes('—'), row(miss).value);
  assert.strictEqual(row(miss).hit, false);
});

check('D2 信号页类别镜像与模板版本 ?v=532', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'participation'`).test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?mm_late_famous_follow_crowd:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  assert.ok(!html.includes('experiment_signals.js?v=' + '531')); // 不写死旧版本字面量，避免被 sync-test-locks 误重写
});

check('D3 源码接线：因子门臂函数/常量/evalArm/onlyHits/门行/类别/导出；router 仅 late_pit policy 1 处', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
  assert.ok(fp.includes('const MM_LATE_FAMOUS_FOLLOW_CROWD_MIN_WALLETS = 13;'));
  assert.ok(fp.includes('function armMmLateFamousFollowCrowd(tf)'));
  assert.ok(fp.includes("const mmLateFamousFollowCrowd = evalArm('mm_late_famous_follow_crowd', () => armMmLateFamousFollowCrowd(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (mmLateFamousFollowCrowdCode.length) onlyHits.push(...mmLateFamousFollowCrowdCode);'));
  assert.ok(fp.includes("id: 'mm_late_famous_follow_crowd', label: '参与结构·famous 跟单拥挤污点',"));
  assert.ok(fp.includes("mm_late_famous_follow_crowd: ['mm_late_famous_follow_crowd'],"));
  assert.ok(fp.includes("mm_late_famous_follow_crowd: 'participation'"));
  assert.ok(fp.includes('MM_LATE_FAMOUS_FOLLOW_CROWD_MIN_WALLETS, armMmLateFamousFollowCrowd,'));
  assert.ok(fp.includes("'hmct_chg30_overextended', 'mm_late_famous_follow_crowd']);"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rsrc.includes("'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_late_famous_follow_crowd'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'mm_late_famous_follow_crowd'/g) || []).length, 1, '注册表代码仅 late_pit policy 1 处');
  // 触发腿 P31 与早买前提 P29 零改动（不含 famousFollowSlotMaxWallets 子句）
  assert.ok(!LATE.condition.includes('famousFollowSlotMaxWallets'), 'P31 触发判据不得写入过滤子句');
  assert.ok(!LATE.condition.includes(ARM), 'P31 触发判据不得引用臂名');
  assert.ok(!R.MM_REGULAR_PIT_CONDITION.includes('famousFollowSlotMaxWallets'), '其它类型触发判据零改动');
  assert.strictEqual(EARLY_CONFIRM.premise.confirmType, 'market_maker_regular_pit');
  assert.strictEqual(EARLY_CONFIRM.premise.timeoutSec, 3);
  assert.strictEqual(EARLY_CONFIRM.premise.confirmGate, false);
});

console.log(`\n_test_mm_late_famous_follow_crowd: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
