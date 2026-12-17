#!/usr/bin/env node
'use strict';
// T313 续四：做市买点帧门·买前卖压偏重臂 mm_heavy_sell_pressure（FP70）零 DB 零网络单测
// 覆盖：
//   A. 纯函数真值表 armMmHeavySellPressure（恰线 50 / 110、负净买比、低价豁免、null/NaN fail-open）
//   B. 案源帧回归（ONE PIECE / 海贼王 / 一斩苍穹 / 耐心 拦；美猴王 / 🦋 / ZEPE 低价豁免放行）
//   C. 显式激活约束（常规 'all' / 'cheatOnly' / 未激活 'skip' 均不拦；skip + armAllow=['mm_heavy_sell_pressure'] 拦且门行三元组准确）
//   D. 门层决策核（core/gate-layer.js）与做市 policy（factorCheckArms:'skip' + factorCheckArmActivate）端到端
//   E. 前后端类别镜像对锁（factor-pre-buy-check.js ↔ experiment_signals.js）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

// 构造一份能通过常规臂链的干净买点快照
function cleanSnapshot() {
  return {
    ticks: 40,
    anchorTickCount: 40,
    ageSec: 25,
    totalVolumeBnb: 12,
    totalBuyBnb: 8,
    totalSellBnb: 4,
    uniqueWallets: 25,
    derived: {
      pvp: { reason: null, bigBuyers: 5, retailOnly: false },
      activity: { level: 'high', branch: 'high_alive' },
      tail: { reason: null, branch: 'ok' },
      famous: { reason: null, branch: 'none' },
      launch: { dom: 10 },
      win60: { buys: 20, sells: 5, buyBnb: 5, sellBnb: 1 },
      win30: { buys: 12, sells: 3, buyBnb: 3, sellBnb: 0.5 },
      win120: { buys: 30, sells: 8, buyBnb: 7, sellBnb: 1.5, tpm: 30 },
    },
  };
}

console.log('A. 纯函数真值表 armMmHeavySellPressure');
check('A1 版本常量 FP70 + 阈值常量 50 / 110 + 在 ACTIVATION_ONLY_ARM_CODES 中', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP115');
  assert.strictEqual(FP.MM_SELL_PRESSURE_MAX_NET_LONG, 50);
  assert.strictEqual(FP.MM_SELL_PRESSURE_EXEMPT_CV_PCT, 110);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('mm_heavy_sell_pressure'));
});
check('A2 恰线边界：netLong=50 ∧ cv=110.01 → 命中；netLong=50.01 → 放行；cv=110 恰线 → 低价豁免放行', () => {
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: 50, currentVsLaunchPct: 110.01 }).hit, true);
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: 50.01, currentVsLaunchPct: 200 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: 50, currentVsLaunchPct: 110 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: -50, currentVsLaunchPct: 110 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: -50, currentVsLaunchPct: 110.1 }).hit, true);
});
check('A3 缺证据 fail-open：任一键 null / undefined / NaN / 字符串 → hit=false', () => {
  for (const tf of [
    null,
    {},
    { tradesNetBuyRatioLongWin: null, currentVsLaunchPct: 150 },
    { tradesNetBuyRatioLongWin: 30, currentVsLaunchPct: null },
    { tradesNetBuyRatioLongWin: NaN, currentVsLaunchPct: 150 },
    { tradesNetBuyRatioLongWin: 30, currentVsLaunchPct: Infinity },
    { tradesNetBuyRatioLongWin: '30', currentVsLaunchPct: 150 },
  ]) {
    assert.strictEqual(FP.armMmHeavySellPressure(tf).hit, false);
  }
});

console.log('B. 案源帧回归（A2G80F20 引擎精确触发帧）');
check('B1 亏损案源全部命中（ONE PIECE / 一斩苍穹 / 耐心 / 海贼王 / QBC / WDO）', () => {
  const losers = [
    ['ONE PIECE', 47.2, 141],
    ['一斩苍穹', 33.6, 121],
    ['耐心', 12.3, 126],
    ['海贼王', 22.2, 366],
    ['QBC', 43.4, 269],
    ['WDO', -15.1, 124],
    ['Hampter', 37.8, 293],
  ];
  for (const [name, netL, cv] of losers) {
    assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: netL, currentVsLaunchPct: cv }).hit, true, name);
  }
});
check('B2 低价金狗豁免放行（美猴王 +83% / 🦋 +108% / ZEPE +105%）', () => {
  const exempt = [
    ['美猴王', 48.5, 83],
    ['🦋', 47.5, 108],
    ['ZEPE', 32.0, 105],
  ];
  for (const [name, netL, cv] of exempt) {
    assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: netL, currentVsLaunchPct: cv }).hit, false, name);
  }
});

console.log('C. 显式激活约束（不进常规臂链，仅 factorCheckArmActivate 生效）');
check('C1 evaluateFactorPreBuy：常规模式（无 armAllow）不拦，只算并展示 hit=true/activated=false', () => {
  const snap = cleanSnapshot();
  const tf = { tradesNetBuyRatioLongWin: 22.2, currentVsLaunchPct: 366 };
  const rAll = FP.evaluateFactorPreBuy(snap, { trendFactors: tf });
  const rowAll = rAll.gates.find((g) => g.id === 'mm_heavy_sell_pressure');
  assert.ok(rowAll, 'gates 含 mm_heavy_sell_pressure 行');
  assert.strictEqual(rowAll.category, 'dumping');
  assert.strictEqual(rowAll.hit, true);
  assert.strictEqual(rowAll.activated, false);
  assert.strictEqual(rowAll.blocked, false);
  assert.ok(!rAll.arms.includes('mm_heavy_sell_pressure'), '常规臂链绝不含 mm_heavy_sell_pressure');
});
check('C2 做市 armed 模式（armAllow=["mm_heavy_sell_pressure"]）：命中时拦且拒因=mm_heavy_sell_pressure；低价豁免时放行', () => {
  const snap = cleanSnapshot();
  const rHit = FP.evaluateFactorPreBuy(snap, {
    trendFactors: { tradesNetBuyRatioLongWin: 22.2, currentVsLaunchPct: 366 },
    armAllow: ['mm_heavy_sell_pressure'],
  });
  assert.strictEqual(rHit.pass, false);
  assert.strictEqual(rHit.reason, 'mm_heavy_sell_pressure');
  assert.deepStrictEqual(rHit.arms, ['mm_heavy_sell_pressure']);
  const row = rHit.gates.find((g) => g.id === 'mm_heavy_sell_pressure');
  assert.strictEqual(row.hit, true);
  assert.strictEqual(row.activated, true);
  assert.strictEqual(row.blocked, true);

  const rEx = FP.evaluateFactorPreBuy(snap, {
    trendFactors: { tradesNetBuyRatioLongWin: 48.5, currentVsLaunchPct: 83 },
    armAllow: ['mm_heavy_sell_pressure'],
  });
  assert.strictEqual(rEx.pass, true);
  assert.strictEqual(rEx.reason, null);
  const rowEx = rEx.gates.find((g) => g.id === 'mm_heavy_sell_pressure');
  assert.strictEqual(rowEx.hit, false);
  assert.strictEqual(rowEx.activated, true);
  assert.strictEqual(rowEx.blocked, false);
});

console.log('D. 门层决策核（gate-layer.js）对做市 policy 的 resolveGateActivation');
check('D1 policy {factorCheckArms:"skip", factorCheckArmActivate:["mm_heavy_sell_pressure"]} → armed 走 FP 判定', () => {
  const act = GL.resolveGateActivation({
    factorCheckArms: 'skip',
    factorCheckArmActivate: ['mm_heavy_sell_pressure'],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'stuffingOnly',
  });
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ['mm_heavy_sell_pressure']);
  assert.strictEqual(act.bp, 'stuffingOnly');
});

console.log('E. 前后端类别镜像对锁');
check('E1 experiment_signals.js 前端镜像含 mm_heavy_sell_pressure: "dumping"', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_heavy_sell_pressure:\s*'dumping'/.test(js), '前端镜像缺少 mm_heavy_sell_pressure: dumping');
});

console.log(`_test_mm_heavy_sell_pressure_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
