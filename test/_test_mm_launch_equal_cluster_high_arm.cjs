#!/usr/bin/env node
'use strict';
// P-20261222-0041 做市系六类型·出生窗等额首买簇规模过高臂 mm_launch_equal_cluster_high（FP155 / PT297）零 DB 零网络单测
//
// 实验 Case 分析 case-20261222-0041Z-19f8ee99：65b14b36 / 0x19f8ee99…7777（CBWF）两个超大规模捆绑块占据买入额度；
//   出生窗内 6 钱包 ×0.198 BNB 等额分仓簇合计 1.188 BNB，随后同波集中砸盘；做市系六类型五窗 4 回合全亏。
//
// 臂 = launchEqualClusterBnb >= 0.995（单条件原子门）
//   FA 既有键 launchEqualClusterBnb（FA 钱包聚合段 _launchBundleFactors 计算；出生窗 firstTickAt+90s 出窗冻结）：
//     出生窗内钱包数最多的等额首买簇（相邻相对差<1e-5 跨块链式、≥3 钱包、平手取簇合计 BNB 大者）合计 BNB；
//     簇钱包数 <3 → 0（有证据零值）；键缺席/null/非有限数在门臂侧 fail-open 不命中。
//   显式激活臂（ACTIVATION_ONLY）+ 不进常规臂链 + 做市系六类型 policy factorCheckArmActivate 激活才拦。
//
// 覆盖：
//   A. 纯函数真值表 + 版本与注册
//   B. 真 FA 两套读数（直推 / 两阶段 defer 乱序回推 / 恰线 0.995 / 出窗冻结）
//   C. 激活范围（恰做市系六类型；停用 low_pit 与其余类型不激活）/ 真门层分派
//   D. 门行 / 文案 / 镜像 / 接线源码锁

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const R = require('../src/market-analysis/point-type-router.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ARM = 'mm_launch_equal_cluster_high';
const KEY = 'launchEqualClusterBnb';
const MM_TYPES = ['market_maker_rhythm_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover',
  'market_maker_regular_pit', 'mm_early_confirm', 'market_maker_late_pit', 'market_maker_low_pit'];
const T0 = 1700000000000;
const ADDR = '0x19f8ee99209557f008cf4c15b2e515cca9477777';
const noopLogger = { info() {}, warn() {}, error() {}, debug() {} };
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, noopLogger);
}
const W = (n) => '0x' + String(n).padStart(40, '0');
function tick(addr, { type = 'buy', blk, li = 1, ts = T0 + 1000, bnb = 0.1, w = W(1), price = 1e-8 } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: price, price_usd: price * 600, bnb_amount: bnb, token_amount: bnb / price,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
/** 直推喂入一组 tick 规格，返回 fire 因子表 */
function feedDirect(specs, addr = ADDR) {
  const fa = mkFA();
  fa.registerToken(addr, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  for (const s of specs) fa.processTick(tick(addr, s), { emitFactors: false });
  return fa.buildFactorMap(addr, T0 + 1000000);
}
/** 两阶段喂食：价格段全喂 + 钱包段按指定行序回推 */
function feedDefer(specs, walletOrder) {
  const fa = mkFA();
  fa.registerToken(ADDR, { createdAtMs: T0 - 1000, totalSupply: 1e9, symbol: 'T', platform: 'fourmeme' });
  const rows = specs.map((s) => tick(ADDR, s));
  for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: true });
  const order = walletOrder || rows.map((_, i) => i);
  for (const i of order) fa.applyWalletTick(rows[i]);
  return fa.buildFactorMap(ADDR, T0 + 1000000);
}
function cleanSnapshot() {
  return { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} };
}
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const pol = (id) => R.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
const arm = FP.armMmLaunchEqualClusterHigh;
check('A1 版本 FP155 / PT297；常量 0.995；注册：显式激活臂集末位、门码 [本臂]、门码总数 93、类别=组织性协同', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP155');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT297');
  assert.strictEqual(FP.MM_LAUNCH_EQUAL_CLUSTER_HIGH_MIN_BNB, 0.995);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-1)[0], ARM);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 93);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-1)[0], ARM);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
});
check('A2 真值表：>=0.995 命中（恰线 0.995 命中）；0.9948 / 0.99 / 0.5 / 0 不命中；案源 1.188 命中', () => {
  const hit = (v) => arm({ [KEY]: v }).hit;
  assert.strictEqual(hit(0.995), true, '恰线 0.995 命中（>=）');
  assert.strictEqual(hit(0.9951), true);
  assert.strictEqual(hit(1), true);
  assert.strictEqual(hit(1.188), true, '案源 CBWF 命中');
  assert.strictEqual(hit(0.9948), false, '差一档不命中');
  assert.strictEqual(hit(0.99), false, '0.99 名义档不命中（阈值贴线）');
  assert.strictEqual(hit(0.9866), false);
  assert.strictEqual(hit(0.5), false);
  assert.strictEqual(hit(0), false);
  assert.strictEqual(arm({ [KEY]: 1.188 }).launchEqualClusterBnb, 1.188);
});
check('A3 缺证据 fail-open：缺失/undefined/null/NaN/±Infinity/字符串 → 不命中且读数 null；空表同', () => {
  for (const v of [undefined, null, NaN, Infinity, -Infinity, '1.5', true, {}]) {
    const r = arm({ [KEY]: v });
    assert.strictEqual(r.hit, false, `v=${String(v)}`);
    assert.strictEqual(r.launchEqualClusterBnb, null, `v=${String(v)}`);
  }
  for (const tf of [null, undefined, {}]) {
    assert.deepStrictEqual(arm(tf), { hit: false, launchEqualClusterBnb: null });
  }
});

console.log('B. 真 FA 两套读数（launchEqualClusterBnb 既有键）');
check('B1 直推：5×0.199=0.995 恰线命中；5×0.198=0.99 不命中；3×0.3316=0.9948 不命中；6×0.198=1.188 命中', () => {
  const eqSpecs = (n, bnb) => Array.from({ length: n }, (_, i) => ({ blk: 100 + i, li: 1, ts: T0 + 1000 + i * 100, bnb, w: W(i + 1) }));
  const fLine = feedDirect(eqSpecs(5, 0.199));
  assert.strictEqual(fLine[KEY], 0.995);
  assert.strictEqual(fLine.launchEqualClusterWallets, 5);
  assert.strictEqual(arm(fLine).hit, true, '恰线 0.995 命中');
  const f99 = feedDirect(eqSpecs(5, 0.198));
  assert.strictEqual(f99[KEY], 0.99);
  assert.strictEqual(arm(f99).hit, false);
  const fBelow = feedDirect(eqSpecs(3, 0.3316));
  assert.strictEqual(fBelow[KEY], 0.9948);
  assert.strictEqual(arm(fBelow).hit, false);
  const fCase = feedDirect(eqSpecs(6, 0.198));
  assert.strictEqual(fCase[KEY], 1.188);
  assert.strictEqual(fCase.launchEqualClusterWallets, 6);
  assert.strictEqual(arm(fCase).hit, true, '案源 1.188 命中');
});
check('B2 簇钱包数 <3 → launchEqualClusterBnb=0 → 不命中；无买入空表同', () => {
  const f2 = feedDirect([{ blk: 100, li: 1, ts: T0 + 1000, bnb: 0.6, w: W(1) }, { blk: 101, li: 1, ts: T0 + 1100, bnb: 0.6, w: W(2) }]);
  assert.strictEqual(f2[KEY], 0);
  assert.strictEqual(arm(f2).hit, false);
  const fEmpty = feedDirect([]);
  assert.strictEqual(fEmpty[KEY] || 0, 0);
  assert.strictEqual(arm(fEmpty).hit, false);
});
check('B3 两阶段喂食（deferWallet）两套读数一致；乱序钱包段回推收敛同值', () => {
  const specs = Array.from({ length: 6 }, (_, i) => ({ blk: 100 + i, li: 1, ts: T0 + 1000 + i * 100, bnb: 0.198, w: W(i + 1) }));
  const d = feedDirect(specs);
  const z = feedDefer(specs, null);
  assert.strictEqual(d[KEY], 1.188);
  assert.strictEqual(z[KEY], d[KEY]);
  const rev = specs.map((_, i) => specs.length - 1 - i);
  const zr = feedDefer(specs, rev);
  assert.strictEqual(zr[KEY], d[KEY]);
  assert.strictEqual(arm(zr).hit, true);
});
check('B4 出生窗冻结：出窗（>90s）后的新等额买不再改变 launchEqualClusterBnb（两套读数冻结）', () => {
  const specs = [
    { blk: 100, li: 1, ts: T0 + 1000, bnb: 0.198, w: W(1) },
    { blk: 101, li: 1, ts: T0 + 1100, bnb: 0.198, w: W(2) },
    { blk: 102, li: 1, ts: T0 + 1200, bnb: 0.198, w: W(3) },
    { blk: 103, li: 1, ts: T0 + 1300, bnb: 0.198, w: W(4) },
    { blk: 104, li: 1, ts: T0 + 1400, bnb: 0.198, w: W(5) },
    { blk: 900, li: 1, ts: T0 + 200000, bnb: 0.198, w: W(6) },       // 出窗（>90s）不入簇
  ];
  const f = feedDirect(specs);
  assert.strictEqual(f[KEY], 0.99, '5 钱包冻结，出窗第 6 钱包不计');
  assert.strictEqual(arm(f).hit, false);
});
check('B5 getFactorKeys 探针含键 / FactorBuilder 透传 / ConditionEvaluator 可引用', () => {
  const fa = mkFA();
  assert.ok(fa.getFactorKeys().has(KEY));
  assert.strictEqual(buildFactorValuesForTimeSeries({ [KEY]: 1.188 })[KEY], 1.188);
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const ev = new ConditionEvaluator();
  assert.strictEqual(ev.validateCondition(`${KEY} >= 0.995`, fa.getFactorKeys()).valid, true);
});

console.log('C. 激活范围 / 真实门层分派');
check('C1 ★激活面 = 做市系六类型 + 停用 low_pit 同组（共 7 类型，每类型本臂末位，前位 mm_post_peak_small_buy_dominant）；其余类型不激活', () => {
  const on = R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual([...on].sort(), [...MM_TYPES].sort());
  for (const id of MM_TYPES) {
    const list = pol(id).factorCheckArmActivate;
    assert.strictEqual(list[list.length - 1], ARM, `${id} 本臂末位`);
    assert.strictEqual(list[list.length - 2], 'mm_post_peak_small_buy_dominant', `${id} 本臂紧随 T448`);
  }
  for (const t of R.POINT_TYPES) {
    if (MM_TYPES.includes(t.id)) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('C2 ★真门层分派（organic 真 policy）：置 1.188/0.995 命中 → 拒 reason=ARM、三元组全真、rawHits 含；0.99/缺席 → 过', () => {
  const p = pol('mm_early_organic_momentum');
  const hit = viaReg(p, { [KEY]: 1.188 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  const atLine = viaReg(p, { [KEY]: 0.995 });
  assert.deepStrictEqual([atLine.pass, atLine.reason], [false, ARM], '恰线 0.995 拒绝');
  const below = viaReg(p, { [KEY]: 0.9948 });
  assert.deepStrictEqual([below.pass, below.reason], [true, null]);
  assert.deepStrictEqual(triple(below), [false, true, false]);
  const missing = viaReg(p, {});
  assert.deepStrictEqual([missing.pass, missing.reason], [true, null]);
  assert.deepStrictEqual(triple(missing), [false, true, false]);
});
check('C3 其余做市类型经各自 policy 也拦；非做市类型不激活；常态（无 allow）只展示不拦', () => {
  for (const id of MM_TYPES) {
    const r = viaReg(pol(id), { [KEY]: 1.188 });
    assert.strictEqual(r.reason, ARM, id);
    assert.deepStrictEqual(triple(r), [true, true, true], id);
  }
  for (const id of ['normal', 'high_hold_retail', 'steady_trend_climb']) {
    const r = viaReg(pol(id), { [KEY]: 1.188 });
    assert.notStrictEqual(r.reason, ARM, id);
  }
  // 常态无 allow/add：activated=false、不拦（只展示）
  const raw = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { [KEY]: 1.188 } });
  assert.deepStrictEqual([raw.pass, ...triple(raw)], [true, true, false, false]);
});

console.log('D. 门行 / 文案 / 镜像 / 接线源码锁');
check('D1 门行末位=本臂（mm_post_peak_small_buy_dominant 之后）；label / value / line 写明键与阈值；类别=organize', () => {
  const r = viaReg(pol('mm_early_organic_momentum'), { [KEY]: 1.188 });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 1], ARM);
  assert.strictEqual(ids[ids.length - 2], 'mm_post_peak_small_buy_dominant');
  const g = row(r);
  assert.strictEqual(g.label, '组织性协同·出生窗等额首买簇规模过高');
  assert.ok(g.value.includes('1.188B'), g.value);
  assert.ok(g.line.includes(`${KEY} >= 0.995`), g.line);
  assert.strictEqual(g.category, 'organized');
  const rNo = viaReg(pol('mm_early_organic_momentum'), {});
  assert.ok(row(rNo).value.includes('—'), row(rNo).value);
});
check('D2 信号页类别镜像 organized + 模板脚本版本 >=511', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_launch_equal_cluster_high:\s*'organized'/.test(js));
  const v = Number((fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8').match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 511, `模板版本 ${v}`);
});
check('D3 接线源码锁：FP 常量/函数/类别/门码/门行/onlyHits/buildFactorGates/导出；router 恰七处', () => {
  const fp = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP155';"));
  assert.ok(fp.includes('const MM_LAUNCH_EQUAL_CLUSTER_HIGH_MIN_BNB = 0.995;'));
  assert.ok(fp.includes('function armMmLaunchEqualClusterHigh(tf)'));
  assert.ok(fp.includes("mm_launch_equal_cluster_high: 'organized'"), '类别镜像源');
  assert.ok(fp.includes("mm_launch_equal_cluster_high: ['mm_launch_equal_cluster_high']"), '门码');
  assert.ok(fp.includes("id: 'mm_launch_equal_cluster_high', label: '组织性协同·出生窗等额首买簇规模过高',"), '门行');
  assert.ok(fp.includes("const mmLaunchEqualClusterHigh = evalArm('mm_launch_equal_cluster_high'"));
  assert.ok(fp.includes('...mmPostPeakSmallBuyDominantCode, ...mmLaunchEqualClusterHighCode];'), 'onlyHits 接线');
  assert.ok(fp.includes('mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, mmLaunchEqualClusterHigh, holderTrendLoss,'), 'buildFactorGates 接线');
  assert.ok(fp.includes('MM_LAUNCH_EQUAL_CLUSTER_HIGH_MIN_BNB, armMmLaunchEqualClusterHigh,'), '导出');
  const rsrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT297';/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_launch_equal_cluster_high'/g) || []).length, 7, '注册表做市系六类型 + 停用 low_pit 同组各 1 处（T446/T448 同款）');
});

console.log(`\n做市买点帧门·出生窗等额首买簇规模过高（P-20261222-0041）单测：${pass} 通过，${fail} 失败`);
process.exitCode = fail > 0 ? 1 : 0;
