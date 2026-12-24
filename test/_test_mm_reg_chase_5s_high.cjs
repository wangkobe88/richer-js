#!/usr/bin/env node
'use strict';
// P-20261224-1344-mmreg-chase-5s-high 普通做市币新增显式激活臂 mm_reg_chase_5s_high（FP184 / PT334）零 DB 零网络单测
//
// 判据 = FA 既有键 chg5Pct >= 47（可靠价 5 秒涨幅 >=47%=买在 5 秒垂直脉冲尖顶而非「中途回调次低价坑」）。
//   口径：chg5Pct 写点在价格段 _relPriceTrend（fire 帧首评可得、两阶段喂食下不受 wallet 段 defer 滞后）；
//   无 ts<=last.ts-5000 的点时 _chgOfWindow 回退 arr[0].price（≈出生以来涨幅），仅序列空/非正价返 null。
// 键缺失 / null / NaN / 非数值字符串 / ±Infinity → fail-open 不命中。
// 显式激活臂（ACTIVATION_ONLY）+ 不进常规臂链；仅 market_maker_regular_pit policy.factorCheckArmActivate 末位激活才拦。
// 触发腿 P26（MM_REGULAR_PIT_CONDITION）/ 早买前提 P29（mm_early_confirm premise confirmGate:false）零改动。
//
// 覆盖：
//   A. 版本 / 常量 / 注册 / 真值表（47 命中、46.9999 不命中、47.0001 命中；缺证据 fail-open）
//   B. <5s 回退首价（真 FA 两 tick 100→150 → chg5Pct=50 → 本臂命中）
//   C. 激活范围（仅 market_maker_regular_pit policy 末位；其它类型零激活；常规臂链不拦）
//   D. 门行形状 / 页面类别镜像 / 模板 ?v= / 源码接线锁 / P26·P29 零改动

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

const ARM = 'mm_reg_chase_5s_high';
const KEY = 'chg5Pct';
const TYPE_ID = 'market_maker_regular_pit';
const REGULAR = R.POINT_TYPES.find((t) => t.id === TYPE_ID);
const EARLY_CONFIRM = R.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
const arm = FP.armMmRegChase5sHigh;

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
function mkTick(token, ts, isBuy, priceBnb, bnbAmount, trader, block, tokenAmount) {
  return {
    token_address: token,
    trade_type: isBuy ? 'buy' : 'sell',
    trader_address: trader,
    price_bnb: priceBnb,
    price_usd: priceBnb > 0 ? priceBnb * 600 : null,
    bnb_amount: bnbAmount,
    token_amount: tokenAmount,
    block_number: block,
    timestamp: ts,
    tx_hash: '0x' + (++txSeq).toString(16).padStart(8, '0'),
    log_index: txSeq,
  };
}

console.log('A. 版本 / 常量 / 注册 / 真值表');
check('A1 版本 FP184 / PT334 / SPT8；阈值常量 47；臂函数导出；显式激活臂集与 GATE_ARM_CODES 末位', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  const SPTR = require(path.join(ROOT, 'src/market-analysis/sell-point-type-router.js'));
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_REG_CHASE_5S_HIGH_MIN_PCT, 47);
  assert.strictEqual(typeof FP.armMmRegChase5sHigh, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'entry');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'entry');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不加入确认帧跳过集');
});

check('A2 真值表：47 命中 / 46.9999 不命中 / 47.0001 命中 / 边界 43.92·49.91', () => {
  for (const [v, hitExp] of [
    [47, true], [46.9999, false], [47.0001, true], [49.91, true], [43.92, false],
    [50.43, true], [124.23, true], [0, false], [-10, false],
  ]) {
    const h = arm({ [KEY]: v });
    assert.strictEqual(h.hit, hitExp, `arm v=${v}`);
    assert.strictEqual(h.chg5Pct, v);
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
    ['字符串47', { [KEY]: '47' }],
    ['字符串100', { [KEY]: '100' }],
    ['Infinity', { [KEY]: Infinity }],
    ['-Infinity', { [KEY]: -Infinity }],
    ['对象', { [KEY]: { v: 100 } }],
    ['数组', { [KEY]: [100] }],
  ]) {
    const h = arm(tf);
    assert.strictEqual(h.hit, false, `arm ${label}`);
    assert.strictEqual(h.chg5Pct, null, `arm chg5Pct ${label}`);
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });
    assert.deepStrictEqual([ev.pass, ev.reason], [true, null], `eval ${label}`);
    assert.deepStrictEqual(triple(ev), [false, true, false], `triple ${label}`);
  }
});

console.log('B. <5s 回退首价（真 FA 端到端）');
check('B1 arr 仅 2 点且相隔 2s（无 ts<=last-5s 点）→ chg5Pct 回退首价：100→150 得 50 → 本臂命中', () => {
  const t0 = 1766500000000;
  const fa = new FA({});
  fa.registerToken('T_YOUNG_CHG5', { createdAtMs: t0, totalSupply: 1e9 });
  fa.processTick(mkTick('T_YOUNG_CHG5', t0 + 0, true, 100, 1, '0xA', 3000, 1000), { emitFactors: false });
  fa.processTick(mkTick('T_YOUNG_CHG5', t0 + 2000, true, 150, 1, '0xA', 3001, 1000), { emitFactors: false });
  const f = fa.buildFactorMap('T_YOUNG_CHG5', t0 + 2000);
  assert.strictEqual(f.chg5Pct, 50, '无 5s 前可靠价应回退 arr[0].price（100→150 = 50%，不是 null）');
  const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: f.chg5Pct } });
  assert.deepStrictEqual([ev.pass, ev.reason], [false, ARM]);
  assert.deepStrictEqual(triple(ev), [true, true, true]);
});

check('B2 空序列（无可靠价）→ chg5Pct null → 本臂 fail-open 不命中', () => {
  const t0 = 1766500000000;
  const fa = new FA({});
  fa.registerToken('T_EMPTY_CHG5', { createdAtMs: t0, totalSupply: 1e9 });
  const f = fa.buildFactorMap('T_EMPTY_CHG5', t0 + 1000);
  assert.strictEqual(f.chg5Pct, null);
  const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { [KEY]: f.chg5Pct } });
  assert.deepStrictEqual([ev.pass, ev.reason], [true, null]);
});

console.log('C. 激活范围与门层三元组');
check('C1 仅 market_maker_regular_pit 激活：regular policy 末位追加 28→29 臂；其它类型均无本臂', () => {
  assert.ok(REGULAR);
  assert.deepStrictEqual(REGULAR.policy.factorCheckArmActivate.slice(-1), [ARM]);
  assert.strictEqual(REGULAR.policy.factorCheckArmActivate.length, 29);
  const activators = R.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(activators, [TYPE_ID]);
  for (const t of R.POINT_TYPES) {
    if (t.id === TYPE_ID) continue;
    assert.ok(!((t.policy && t.policy.factorCheckArmActivate) || []).includes(ARM), `${t.id} 不得激活本臂`);
  }
});

check('C2 非激活类型命中条件也不拦（门行未激活/裁剪时不落）；全臂链默认路径命中只展示不拦', () => {
  const evEarly = viaReg(EARLY_CONFIRM.policy, { [KEY]: 80 }, { pruneInactiveArms: true });
  assert.deepStrictEqual([evEarly.pass, evEarly.reason], [true, null]);
  assert.ok(!evEarly.gates.some((g) => g.id === ARM), 'pruneInactive 下未激活臂不落门行');
  const evEarlyFull = viaReg(EARLY_CONFIRM.policy, { [KEY]: 80 }, { pruneInactiveArms: false });
  assert.deepStrictEqual(triple(evEarlyFull), [true, false, false]);
  const evFull = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 80 } });
  assert.deepStrictEqual([evFull.pass, evFull.reason, evFull.arms], [true, null, []]);
  assert.deepStrictEqual(triple(evFull), [true, false, false]);
  assert.ok(evFull.rawHits.includes(ARM), 'rawHits 留痕');
});

check('C3 替换式 armed + pruneInactive：普通做市币真实 policy 下 29 门全激活，本臂末位；恰线拒/线外过/缺键过', () => {
  const opts = { ...engineOpts(REGULAR.policy), pruneInactiveArms: true };
  const hit = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: 47 } });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.strictEqual(hit.gates.length, 29);
  assert.strictEqual(hit.gates[0].id, ARM);
  assert.ok(hit.gates.every((g) => g.activated === true));
  assert.deepStrictEqual([row(hit).hit, row(hit).activated, row(hit).blocked], [true, true, true]);
  assert.deepStrictEqual(hit.rawHits, [ARM]);
  for (const [v, hitExp] of [[46.9999, false], [47.0001, true], [43.92, false], [49.91, true], [124.23, true]]) {
    const ev = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: { [KEY]: v } });
    assert.deepStrictEqual([ev.pass, ev.reason], hitExp ? [false, ARM] : [true, null], `v=${v}`);
    assert.deepStrictEqual(triple(ev), [hitExp, true, hitExp], `v=${v}`);
  }
  const missing = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...opts, trendFactors: {} });
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
});

check('C4 gateActivated 语义：仅 allow 含本臂时激活；armExempt 可撤；非 allow 路径不激活', () => {
  assert.strictEqual(FP.gateActivated(ARM, null, null, REGULAR.policy.factorCheckArmActivate), true);
  assert.strictEqual(FP.gateActivated(ARM, null, null, ['mm_heavy_sell_pressure']), false);
  assert.strictEqual(FP.gateActivated(ARM, null, new Set([ARM]), REGULAR.policy.factorCheckArmActivate), false);
  assert.strictEqual(FP.gateActivated(ARM, null, null), false);
});

console.log('D. 门行形状 / 页面镜像 / 模板 / 源码接线锁 / P26·P29 零改动');
check('D1 门行 label/value/line/category/hit；缺键读数如实「—」', () => {
  const hit = viaReg(REGULAR.policy, { [KEY]: 50.43 });
  const g = row(hit);
  assert.strictEqual(g.label, '点位形态·买前5s垂直脉冲追高（普通做市币）');
  assert.strictEqual(g.category, 'entry');
  assert.ok(g.value.includes('50.43%'), g.value);
  assert.ok(g.line.includes(`${KEY} >= 47`), g.line);
  assert.ok(g.line.includes('回退'), g.line);
  assert.ok(g.line.includes('fail-open'), g.line);
  assert.ok(g.line.includes('仅 market_maker_regular_pit'), g.line);
  assert.strictEqual(g.source, 'gate');
  assert.strictEqual(g.code, ARM);
  const miss = viaReg(REGULAR.policy, {});
  assert.ok(row(miss).value.includes('—'), row(miss).value);
  assert.strictEqual(row(miss).hit, false);
});
check('D2 信号页类别镜像与模板版本 ?v=532', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM}:\\s*'entry'`).test(js));
  assert.ok(/FACTOR_GATE_CATEGORY_BY_ID[\s\S]*?mm_reg_chase_5s_high:\s*'entry'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
  assert.ok(!html.includes('experiment_signals.js?v=530'));
});
check('D3 源码接线：因子门臂函数/常量/evalArm/onlyHits/门行/类别/导出；router 仅 regular policy 1 处', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';"));
  assert.ok(fp.includes('const MM_REG_CHASE_5S_HIGH_MIN_PCT = 47;'));
  assert.ok(fp.includes('function armMmRegChase5sHigh(tf)'));
  assert.ok(fp.includes("const mmRegChase5sHigh = evalArm('mm_reg_chase_5s_high', () => armMmRegChase5sHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (mmRegChase5sHighCode.length) onlyHits.push(...mmRegChase5sHighCode);'));
  assert.ok(fp.includes("id: 'mm_reg_chase_5s_high', label: '点位形态·买前5s垂直脉冲追高（普通做市币）',"));
  assert.ok(fp.includes("mm_reg_chase_5s_high: ['mm_reg_chase_5s_high'],"));
  assert.ok(fp.includes("mm_reg_chase_5s_high: 'entry'"));
  assert.ok(fp.includes("MM_REG_CHASE_5S_HIGH_MIN_PCT, armMmRegChase5sHigh,"));
  assert.ok(fp.includes("'hmct_sybil_cluster_thin', 'hmct_chg30_overextended', 'mm_reg_chase_5s_high']);"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rsrc.includes("'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom', 'mm_reg_chase_5s_high'],"));
  const codeOnly = rsrc.replace(/\/\/.*$/gm, '');
  assert.strictEqual((codeOnly.match(/'mm_reg_chase_5s_high'/g) || []).length, 1, '注册表代码仅 regular policy 1 处');
  // 触发腿 P26 / 早买前提 P29 条件零改动（不含 chg5Pct 新子句）
  assert.ok(!R.MM_REGULAR_PIT_CONDITION.includes('chg5Pct'), 'P26 触发判据不得写入 chg5Pct 过滤');
  assert.ok(!R.MM_EARLY_CONFIRM_CONDITION.includes('chg5Pct'), 'P29 确认判据不得写入 chg5Pct');
  assert.strictEqual(EARLY_CONFIRM.premise.confirmGate, false, 'confirmGate=false 不变');
  assert.strictEqual(EARLY_CONFIRM.premise.confirmType, 'market_maker_regular_pit');
  assert.strictEqual(EARLY_CONFIRM.premise.timeoutSec, 3);
});

console.log(`\n_test_mm_reg_chase_5s_high: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
