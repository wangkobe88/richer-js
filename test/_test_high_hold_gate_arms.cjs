#!/usr/bin/env node
// 单测：高点站住臂三条显式激活因子门臂 high_hold_peak_dry / high_hold_long_gap / high_hold_60s_band（T317 续七/续八 / FP87 / PT176）
//   + FA 新键 relTrades60s（_dualWindowFloorStats 同趟多计 60s 窗可靠成交笔数）
//   ① high_hold_peak_dry = postPeakLiqPct <= 8 ∧ athVsLaunchPct >= 100 ∧ relTrades60s <= 25「冲高后流动性缩水」
//   ② high_hold_long_gap = maxTickGapSec >= 300「买前长断档」
//   ③ high_hold_60s_band = chg60Pct < 0 OR chg60Pct > 15「60 秒涨幅不在缓慢抬升带」
//   三臂显式激活臂（ACTIVATION_ONLY_ARM_CODES）末位、仅 high_hold_retail policy factorCheckArmActivate 激活
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const GL = require(path.join(ROOT, 'src/trading-engine/core/gate-layer.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const T0 = 1796500000000;
const ARM_A = 'high_hold_peak_dry';
const ARM_B = 'high_hold_long_gap';
const ARM_C = 'high_hold_60s_band';
const ID = 'high_hold_retail';

const mkFA = () => new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
const mkTick = (addr, { type = 'buy', blk, li = 1, ts, price, bnb = 0.2, w = '0xw1', outlier = false, platform = 'flap' } = {}) => ({
  token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: price,
  bnb_amount: bnb, token_amount: price > 0 ? bnb / price : 0, block_number: blk, log_index: li,
  timestamp: ts, tx_hash: `0x${blk}_${li}_${ts}_${w}`, price_outlier: outlier, platform,
});

// 门层测试快照（与 _test_mm_burst_then_dry_arm 的 cleanSnapshot 同款：常规臂链全不命中）
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const row = (r, id = ARM_A) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM_A) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

console.log('A. FA 键 relTrades60s');
const DW = FA._dualWindowFloorStats;
const W = FA.windowFloorStats;
check('A1 _dualWindowFloorStats cnt60 边界真值表：cutoff 开区间 / now 闭 / 未来点忽略 / price<=0 忽略 / now<=0', () => {
  const arr = [
    { ts: T0, price: 1e-8 },
    { ts: T0 + 40000, price: 1.1e-8 },   // 恰在 now-60s（cutoff=T0+40000）→ 不计
    { ts: T0 + 40001, price: 1.1e-8 },   // 距 now 59.999s → 计
    { ts: T0 + 80000, price: 0 },        // price<=0 → 不计（且 relTrades 也不计）
    { ts: T0 + 90000, price: 1.2e-8 },   // now → 计
    { ts: T0 + 100001, price: 1.3e-8 },  // 未来点 → 忽略
  ];
  const now = T0 + 100000;
  const d = DW(arr, null, now);
  assert.strictEqual(d.cnt60, 2);
  assert.strictEqual(W(arr, null, now, 60).relTrades, 2);
  assert.strictEqual(DW(arr, null, 0).cnt60, 0);
  assert.strictEqual(DW([], null, now).cnt60, 0);
  // lastPruned 不计入 relTrades（与 windowFloorStats 同口径：它只是延续价锚）
  const lp = { ts: T0 + 50000, price: 1.05e-8 };
  assert.strictEqual(DW(arr, lp, now).cnt60, 2);
});
check('A2 ★暴力对拍：200 组随机序列（含同秒并列/未来点/lastPruned）→ cnt60 ≡ 独立参考计数 ≡ windowFloorStats(...,60).relTrades', () => {
  let seed = 20261215;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let trial = 0; trial < 200; trial++) {
    const n = Math.floor(rnd() * 45);
    let t = T0 + Math.floor(rnd() * 100) * 1000;
    const arr = [];
    for (let i = 0; i < n; i++) {
      t += rnd() < 0.2 ? 0 : Math.floor(1 + rnd() * 20) * 1000;
      arr.push({ ts: t, price: rnd() < 0.1 ? 0 : (5 + rnd() * 25) * 1e-9 });
    }
    const now = T0 + Math.floor(rnd() * 400) * 1000;
    const ref = arr.filter((p) => p.ts <= now && p.price > 0 && p.ts > now - 60000).length;
    const dual = DW(arr, null, now);
    assert.strictEqual(dual.cnt60, ref, `trial=${trial}`);
    assert.strictEqual(W(arr, null, now, 60).relTrades, ref, `trial=${trial} windowFloorStats`);
  }
});
{
  const fa = mkFA();
  const a = '0xhhr0000000000000000000000000000000000a777';
  fa.registerToken(a, { createdAtMs: T0, totalSupply: 1e9, symbol: 'HHR', platform: 'flap' });
  fa.processTick(mkTick(a, { blk: 100, li: 1, ts: T0 + 1000, price: 1.2e-8, bnb: 0.3, w: '0xw1' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 101, li: 1, ts: T0 + 50000, price: 1.2e-8, bnb: 0.1, w: '0xw2' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 102, li: 1, ts: T0 + 80000, price: 1.2e-8, bnb: 0.1, w: '0xw3' }), { emitFactors: false });
  fa.processTick(mkTick(a, { blk: 103, li: 1, ts: T0 + 90000, price: 1.2e-8, bnb: 0.001, w: '0xw4' }), { emitFactors: false }); // 尘（<0.002）不进可靠价链
  check('A3 真 FA 端到端：近 60s 可靠成交笔数（尘单不计）；窗口随 now 滑动', () => {
    const f1 = fa.buildFactorMap(a, T0 + 90000); // (30000,90000] → 50s/80s 两笔（90s 尘单不计）
    assert.strictEqual(f1.relTrades60s, 2);
    assert.strictEqual(f1.relTrades180s, 3);
    const f2 = fa.buildFactorMap(a, T0 + 111000); // (51000,111000] → 80s 一笔
    assert.strictEqual(f2.relTrades60s, 1);
    const f3 = fa.buildFactorMap(a, T0 + 141000); // (81000,141000] → 0 笔（90s 尘单不计）
    assert.strictEqual(f3.relTrades60s, 0);
  });
}
check('A4 探针收键 getFactorKeys 含 relTrades60s', () => {
  assert.ok(mkFA().getFactorKeys().has('relTrades60s'));
});
check('A5 ★两阶段喂食（deferWallet）：价格段先喂、钱包段倒序回推 → relTrades60s 与直推逐位全等', () => {
  const rows = [
    { blk: 100, li: 1, ts: T0 + 0, price: 1.1e-8, bnb: 0.3, type: 'buy', w: '0xa' },
    { blk: 110, li: 1, ts: T0 + 30000, price: 1.2e-8, bnb: 0.2, type: 'buy', w: '0xb' },
    { blk: 120, li: 1, ts: T0 + 60000, price: 1.05e-8, bnb: 0.2, type: 'sell', w: '0xc' },
    { blk: 130, li: 1, ts: T0 + 100000, price: 1.3e-8, bnb: 0.3, type: 'buy', w: '0xd' },
    { blk: 140, li: 1, ts: T0 + 140000, price: 1.25e-8, bnb: 0.2, type: 'buy', w: '0xe' },
    { blk: 150, li: 1, ts: T0 + 180000, price: 1.4e-8, bnb: 0.2, type: 'buy', w: '0xf' },
  ];
  const dFA = mkFA(), defFA = mkFA();
  const A1 = '0xhhr0000000000000000000000000000000000b888', A2 = '0xhhr0000000000000000000000000000000000b999';
  dFA.registerToken(A1, { createdAtMs: T0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
  defFA.registerToken(A2, { createdAtMs: T0, totalSupply: 1e9, symbol: 'E', platform: 'flap' });
  const buf = [];
  for (const r of rows) {
    dFA.processTick(mkTick(A1, r), { emitFactors: false });
    const res = defFA.processTick(mkTick(A2, { ...r, w: '0xrouter' }), { emitFactors: false, deferWallet: true });
    buf.push({ ...mkTick(A2, r), price_accepted: res.priceAccepted });
  }
  for (const t of buf.reverse()) defFA.applyWalletTick(t);
  const f1 = dFA.buildFactorMap(A1, T0 + 180000);
  const f2 = defFA.buildFactorMap(A2, T0 + 180000);
  assert.strictEqual(f1.relTrades60s, 2);
  assert.strictEqual(f2.relTrades60s, f1.relTrades60s);
});

console.log('B. 两条门臂纯函数真值表');
check('B1 常量：峰后流动性比 8% / 历史涨幅 100% / 近 60s 笔数 25 / 断档 300s', () => {
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MAX_POST_PEAK_LIQ_PCT, 8);
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MIN_ATH_PCT, 100);
  assert.strictEqual(FP.HIGH_HOLD_PEAK_DRY_MAX_REL_TRADES_60S, 25);
  assert.strictEqual(FP.HIGH_HOLD_LONG_GAP_MIN_SEC, 300);
});
check('B2 armHighHoldPeakDry 真值表：恰线 8/100/25 命中；任一越线不命中；返回三键透传', () => {
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 25 }).hit, true);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8.01, athVsLaunchPct: 100, relTrades60s: 25 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 99.99, relTrades60s: 25 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 26 }).hit, false);
  assert.strictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 3.5, athVsLaunchPct: 250, relTrades60s: 4 }).hit, true);
  assert.deepStrictEqual(FP.armHighHoldPeakDry({ postPeakLiqPct: 5.5, athVsLaunchPct: 150, relTrades60s: 10 }),
    { hit: true, postPeakLiqPct: 5.5, athVsLaunchPct: 150, relTrades60s: 10 });
});
check('B3 键缺席 / null / 非有限数 → fail-open 不命中', () => {
  for (const tf of [{}, null, undefined, { postPeakLiqPct: null, athVsLaunchPct: 150, relTrades60s: 10 },
    { postPeakLiqPct: 5, athVsLaunchPct: null, relTrades60s: 10 }, { postPeakLiqPct: 5, athVsLaunchPct: 150 },
    { postPeakLiqPct: NaN, athVsLaunchPct: 150, relTrades60s: 10 }, { postPeakLiqPct: '5', athVsLaunchPct: 150, relTrades60s: 10 },
    { postPeakLiqPct: 5, athVsLaunchPct: Infinity, relTrades60s: 10 }]) {
    assert.strictEqual(FP.armHighHoldPeakDry(tf).hit, false, JSON.stringify(tf));
  }
});
check('B4 armHighHoldLongGap 真值表：恰线 300 命中、299.99 不命中；缺席/null/NaN fail-open', () => {
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 300 }).hit, true);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 299.99 }).hit, false);
  assert.strictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 2072 }).hit, true);
  assert.deepStrictEqual(FP.armHighHoldLongGap({ maxTickGapSec: 300 }), { hit: true, maxTickGapSec: 300 });
  for (const tf of [{}, null, { maxTickGapSec: null }, { maxTickGapSec: NaN }, { maxTickGapSec: '300' }]) {
    assert.strictEqual(FP.armHighHoldLongGap(tf).hit, false, JSON.stringify(tf));
  }
});

console.log('C. 注册表 / policy / 显式激活臂登记');
const ENTRY = PTR.POINT_TYPES.find((t) => t.id === ID);
check('C1 版本 FP87 / PT176', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP89');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT178');
});
check('C2 high_hold_retail policy：skip + factorCheckArmActivate=[high_hold_peak_dry, high_hold_long_gap, high_hold_60s_band]', () => {
  assert.deepStrictEqual(ENTRY.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_A, ARM_B, ARM_C],
    actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
  });
});
check('C3 三臂在 ACTIVATION_ONLY_ARM_CODES 末位 / GATE_ARM_CODES / 类别映射（entry / liquidity / entry）', () => {
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM_A));
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM_B));
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM_C));
  assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-5), [ARM_B, 'mm_multi_wallet_bundle', ARM_C, 'mm_exact_roundtrip', 'mm_big_block_buy']);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_A], [ARM_A]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_B], [ARM_B]);
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM_C], [ARM_C]);
  assert.strictEqual(FP.factorGateCategory(ARM_A), 'entry');
  assert.strictEqual(FP.factorGateCategory(ARM_B), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_C), 'entry');
});
check('C4 激活面恰 high_hold_retail 一类（其余类型 policy 逐个不含三臂）', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).some((c) => c === ARM_A || c === ARM_B || c === ARM_C)).map((t) => t.id);
  assert.deepStrictEqual(on, [ID]);
});
check('C5 真 policy → resolveGateActivation armed：fp=skip / fpActiveArms 三条', () => {
  const a = GL.resolveGateActivation(ENTRY.policy);
  assert.strictEqual(a.fp, 'skip');
  assert.deepStrictEqual(a.fpActiveArms, [ARM_A, ARM_B, ARM_C]);
});
check('C6 ★经真门层分派：A 帧拒 reason=high_hold_peak_dry；B 帧拒 reason=high_hold_long_gap；两臂同命中链序 A 先', () => {
  const rA = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10 });
  assert.deepStrictEqual([rA.pass, rA.reason], [false, ARM_A]);
  assert.deepStrictEqual(triple(rA, ARM_A), [true, true, true]);
  assert.deepStrictEqual(triple(rA, ARM_B), [false, true, false]);
  const rB = viaReg(ENTRY.policy, { maxTickGapSec: 400 });
  assert.deepStrictEqual([rB.pass, rB.reason], [false, ARM_B]);
  assert.deepStrictEqual(triple(rB, ARM_B), [true, true, true]);
  assert.deepStrictEqual(triple(rB, ARM_A), [false, true, false]);
  const rBoth = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400 });
  assert.deepStrictEqual([rBoth.pass, rBoth.reason], [false, ARM_A]);
  assert.deepStrictEqual(rBoth.arms, [ARM_A, ARM_B]);
});
check('C7 放行帧：三键未同时满足 → pass（行仍 activated 展示）', () => {
  const r = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 30 });
  assert.deepStrictEqual([r.pass, r.reason], [true, null]);
  assert.deepStrictEqual(triple(r, ARM_A), [false, true, false]);
});
check('C8 非激活路径（无 armAllow / 其它类型 policy）：三臂命中只展示不拦（不进常规臂链）', () => {
  const tf = { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, chg60Pct: 30 };
  const r0 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: tf });
  assert.deepStrictEqual([r0.pass, r0.reason], [true, null]);
  assert.deepStrictEqual(triple(r0, ARM_A), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_B), [true, false, false]);
  assert.deepStrictEqual(triple(r0, ARM_C), [true, false, false]);
  // 其它类型真 policy 下同样不拦
  for (const tid of ['market_maker_regular_pit', 'steady_trend_climb', 'normal']) {
    const r = viaReg(pol(tid), tf);
    assert.deepStrictEqual(triple(r, ARM_A), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_B), [true, false, false], tid);
    assert.deepStrictEqual(triple(r, ARM_C), [true, false, false], tid);
  }
});
check('C9 门行 label / line 文案含定线与类别', () => {
  const r = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10 });
  const ga = row(r, ARM_A);
  assert.strictEqual(ga.category, 'entry');
  assert.ok(/postPeakLiqPct<=8/.test(ga.line) && /athVsLaunchPct>=100/.test(ga.line) && /relTrades60s<=25/.test(ga.line), ga.line);
  assert.ok(/5/.test(ga.value) && /150/.test(ga.value) && /10/.test(ga.value), ga.value);
  const gb = row(r, ARM_B);
  assert.strictEqual(gb.category, 'liquidity');
  assert.ok(/maxTickGapSec>=300/.test(gb.line), gb.line);
});
check('C10 前端镜像 experiment_signals.js 含三键且类别与服务端一致', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  assert.ok(new RegExp(`${ARM_A}:\\s*'entry'`).test(js));
  assert.ok(new RegExp(`${ARM_B}:\\s*'liquidity'`).test(js));
  assert.ok(new RegExp(`${ARM_C}:\\s*'entry'`).test(js));
});
check('C11 高点站住臂触发层 condition 零改动（三臂是门层过滤不是触发层条件）', () => {
  assert.ok(!ENTRY.condition.includes('postPeakLiqPct') && !ENTRY.condition.includes('maxTickGapSec') && !ENTRY.condition.includes('relTrades60s'));
  assert.ok(!ENTRY.condition.includes('athVsLaunchPct'));
  assert.ok(!ENTRY.condition.includes('chg60Pct'));
});

console.log('D. T317 续八 high_hold_60s_band（chg60Pct ∈ [0,15] 缓慢抬升带）');
check('D1 常量 0 / 15；arm 真值表：-0.01 与 15.01 命中；恰线 0/15 放行；透传读数', () => {
  assert.strictEqual(FP.HIGH_HOLD_CHG60_MIN_PCT, 0);
  assert.strictEqual(FP.HIGH_HOLD_CHG60_MAX_PCT, 15);
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: -0.01 }), { hit: true, chg60Pct: -0.01 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 15.01 }), { hit: true, chg60Pct: 15.01 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 0 }), { hit: false, chg60Pct: 0 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 15 }), { hit: false, chg60Pct: 15 });
  assert.deepStrictEqual(FP.armHighHoldChg60Band({ chg60Pct: 7.5 }), { hit: false, chg60Pct: 7.5 });
});
check('D2 键缺席 / null / 非有限数 / 字符串 → fail-open 不命中', () => {
  for (const tf of [{}, null, undefined, { chg60Pct: null }, { chg60Pct: NaN }, { chg60Pct: Infinity }, { chg60Pct: '30' }]) {
    assert.strictEqual(FP.armHighHoldChg60Band(tf).hit, false, JSON.stringify(tf));
  }
});
check('D3 真 policy 经门层：下轨/上轨拒 reason=high_hold_60s_band；带内放行；同命中链序 A→B→band', () => {
  const rLow = viaReg(ENTRY.policy, { chg60Pct: -1 });
  assert.deepStrictEqual([rLow.pass, rLow.reason], [false, ARM_C]);
  assert.deepStrictEqual(triple(rLow, ARM_C), [true, true, true]);
  const rHigh = viaReg(ENTRY.policy, { chg60Pct: 15.01 });
  assert.deepStrictEqual([rHigh.pass, rHigh.reason], [false, ARM_C]);
  for (const v of [0, 7.5, 15]) {
    const r = viaReg(ENTRY.policy, { chg60Pct: v });
    assert.deepStrictEqual([r.pass, r.reason], [true, null], `chg60Pct=${v}`);
    assert.deepStrictEqual(triple(r, ARM_C), [false, true, false], `chg60Pct=${v}`);
  }
  const rAll = viaReg(ENTRY.policy, { postPeakLiqPct: 5, athVsLaunchPct: 150, relTrades60s: 10, maxTickGapSec: 400, chg60Pct: 30 });
  assert.deepStrictEqual([rAll.pass, rAll.reason, rAll.arms], [false, ARM_A, [ARM_A, ARM_B, ARM_C]]);
  const rABand = viaReg(ENTRY.policy, { maxTickGapSec: 400, chg60Pct: 30 });
  assert.deepStrictEqual([rABand.pass, rABand.reason], [false, ARM_B]);
});
check('D4 门行 label / line / value / 类别', () => {
  const r = viaReg(ENTRY.policy, { chg60Pct: 30 });
  const gc = row(r, ARM_C);
  assert.strictEqual(gc.category, 'entry');
  assert.ok(/chg60Pct >= 0 AND chg60Pct <= 15/.test(gc.line), gc.line);
  assert.ok(/30/.test(gc.value), gc.value);
});

console.log(`\n_test_high_hold_gate_arms: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
