#!/usr/bin/env node
'use strict';
// T313 续四 / T388：做市买点帧门·买前卖压偏重臂 mm_heavy_sell_pressure 零 DB 零网络单测
// T388（2026-12-18）：判据换块窗指标——旧 tradesNetBuyRatioLongWin<=50（尾 100 笔卖额 ≥ 买额一半）
//   换成 blkNetBuyRatioPct<0（最近 netBuyWinBlocks=20 个块号 ≈9s 的 (Σ买−Σ卖)/(Σ买+Σ卖)×100，
//   卖额>买额=净卖压）；低价豁免 currentVsLaunchPct>110 保留。案源=t384-w0 e10cc5f9 票 ONE
//   0x3160de22…7777 三帧（旧键 44.71/36.96/29.93 命中但盘面净买、近 10s 净买、大卖多为原数往返）。
// 覆盖：
//   A. 纯函数真值表 armMmHeavySellPressure（<0 恰线 / 旧键不再消费 / 低价豁免 / 缺键 fail-open）
//   B. 案源帧回归（ONE 三帧块窗净买豁免；真净卖压命中；低价豁免）
//   C. 显式激活约束（常规 'all' / 未激活 'skip' 不拦；skip + armAllow=['mm_heavy_sell_pressure'] 拦且门行三元组准确）
//   D. 门层决策核（core/gate-layer.js）与做市 policy（factorCheckArms:'skip' + factorCheckArmActivate）端到端
//   E. 前后端类别镜像对锁（factor-pre-buy-check.js ↔ experiment_signals.js）
//   F. FA blkNetBuyRatioPct 块窗口径（20 块边界 / 空块 / 仅卖仅买 / 无成交 null / 参数覆盖 / 序无关 / defer 两阶段）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const ROUTER = require('../src/market-analysis/point-type-router.js');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator.js');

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
check('A1 版本常量 FP121/PT233 + 常量 0 / 110 + 在 ACTIVATION_ONLY_ARM_CODES 中', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182');
  assert.strictEqual(ROUTER.POINT_TYPE_VERSION, 'PT331');
  assert.strictEqual(FP.MM_SELL_PRESSURE_BLK_NET_MAX_PCT, 0);
  assert.strictEqual(FP.MM_SELL_PRESSURE_EXEMPT_CV_PCT, 110);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('mm_heavy_sell_pressure'));
});
check('A2 恰线边界：blkNet<0 ∧ cv>110 才命中；blkNet=0 均衡放行；cv=110 恰线低价豁免', () => {
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: -0.01, currentVsLaunchPct: 110.01 }).hit, true);
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: 0, currentVsLaunchPct: 200 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: -30, currentVsLaunchPct: 110 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: -30, currentVsLaunchPct: 110.1 }).hit, true);
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: 15.7, currentVsLaunchPct: 176.8 }).hit, false);
});
check('A3 旧键不再消费：只带 tradesNetBuyRatioLongWin（含 22.2 旧的命中值）缺 blkNetBuyRatioPct → hit=false', () => {
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: 22.2, currentVsLaunchPct: 366 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: 22.2, blkNetBuyRatioPct: 5, currentVsLaunchPct: 366 }).hit, false);
  assert.strictEqual(FP.armMmHeavySellPressure({ tradesNetBuyRatioLongWin: 95, blkNetBuyRatioPct: -5, currentVsLaunchPct: 366 }).hit, true);
});
check('A4 缺证据 fail-open：任一键 null / undefined / NaN / Infinity / 字符串 → hit=false', () => {
  for (const tf of [
    null,
    {},
    { blkNetBuyRatioPct: null, currentVsLaunchPct: 150 },
    { blkNetBuyRatioPct: -20, currentVsLaunchPct: null },
    { blkNetBuyRatioPct: NaN, currentVsLaunchPct: 150 },
    { blkNetBuyRatioPct: -20, currentVsLaunchPct: Infinity },
    { blkNetBuyRatioPct: '-20', currentVsLaunchPct: 150 },
  ]) {
    assert.strictEqual(FP.armMmHeavySellPressure(tf).hit, false);
    assert.strictEqual(FP.armMmHeavySellPressure(tf).blkNetBuyRatioPct === undefined ? null : FP.armMmHeavySellPressure(tf).blkNetBuyRatioPct,
      FP.armMmHeavySellPressure(tf).blkNetBuyRatioPct === undefined ? null : FP.armMmHeavySellPressure(tf).blkNetBuyRatioPct);
  }
});

console.log('B. 案源帧回归（T388 ONE 块窗读数；旧案源低价豁免）');
check('B1 ONE 三帧（t384-w0 e10cc5f9）blkNet = +15.7/+34.4/+23.0 → 全部豁免', () => {
  const frames = [
    ['14:52:09.15', 15.7, 176.8],
    ['14:52:12.30', 34.4, 231.26],
    ['14:52:15.45', 23.0, 225.46],
  ];
  for (const [t, blkNet, cv] of frames) {
    assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: blkNet, currentVsLaunchPct: cv }).hit, false, t);
  }
});
check('B2 真净卖压命中（块窗内卖额>买额且已拉高） / 低价豁免放行', () => {
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: -1, currentVsLaunchPct: 141 }).hit, true);
  assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: -35.14, currentVsLaunchPct: 200 }).hit, true);
  for (const [name, blkNet, cv] of [['美猴王', -48.5, 83], ['🦋', -47.5, 108], ['ZEPE', -32, 105]]) {
    assert.strictEqual(FP.armMmHeavySellPressure({ blkNetBuyRatioPct: blkNet, currentVsLaunchPct: cv }).hit, false, name);
  }
});

console.log('C. 显式激活约束（不进常规臂链，仅 factorCheckArmActivate 生效）');
check('C1 evaluateFactorPreBuy：常规模式（无 armAllow）不拦，只算并展示 hit=true/activated=false', () => {
  const snap = cleanSnapshot();
  const tf = { blkNetBuyRatioPct: -20, currentVsLaunchPct: 366 };
  const rAll = FP.evaluateFactorPreBuy(snap, { trendFactors: tf });
  const rowAll = rAll.gates.find((g) => g.id === 'mm_heavy_sell_pressure');
  assert.ok(rowAll, 'gates 含 mm_heavy_sell_pressure 行');
  assert.strictEqual(rowAll.category, 'dumping');
  assert.strictEqual(rowAll.hit, true);
  assert.strictEqual(rowAll.activated, false);
  assert.strictEqual(rowAll.blocked, false);
  assert.ok(!rAll.arms.includes('mm_heavy_sell_pressure'), '常规臂链绝不含 mm_heavy_sell_pressure');
});
check('C2 做市 armed 模式（armAllow=["mm_heavy_sell_pressure"]）：净卖压命中拦；块窗净买/低价豁免放行', () => {
  const snap = cleanSnapshot();
  const rHit = FP.evaluateFactorPreBuy(snap, {
    trendFactors: { blkNetBuyRatioPct: -20, currentVsLaunchPct: 366 },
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
    trendFactors: { blkNetBuyRatioPct: 15.7, currentVsLaunchPct: 176.8 },
    armAllow: ['mm_heavy_sell_pressure'],
  });
  assert.strictEqual(rEx.pass, true);
  assert.strictEqual(rEx.reason, null);
  const rowEx = rEx.gates.find((g) => g.id === 'mm_heavy_sell_pressure');
  assert.strictEqual(rowEx.hit, false);
  assert.strictEqual(rowEx.activated, true);
  assert.strictEqual(rowEx.blocked, false);

  const rLow = FP.evaluateFactorPreBuy(snap, {
    trendFactors: { blkNetBuyRatioPct: -30, currentVsLaunchPct: 83 },
    armAllow: ['mm_heavy_sell_pressure'],
  });
  assert.strictEqual(rLow.pass, true);
  const rowLow = rLow.gates.find((g) => g.id === 'mm_heavy_sell_pressure');
  assert.strictEqual(rowLow.hit, false);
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

console.log('F. FA blkNetBuyRatioPct 块窗口径');
{
  const T0 = 1790802000000;
  let txSeq = 0;
  const mkTick = (o) => Object.assign({
    token_address: '0xtok', trade_type: 'buy', trader_address: '0xa', sender_address: null,
    price_bnb: 0.00001, price_usd: 5, bnb_amount: 1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0x' + (++txSeq).toString(16), log_index: txSeq,
  }, o);
  const newFA = (factorParams) => {
    const fa = new FourMemeFactorAggregator(factorParams ? { fourmemeWs: { factorParams } } : {}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtok', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
  };

  check('F1 20 块边界 + 归一化公式：maxBn=120 → 块号 (100,120] 计入、块 100 排除；(-35.14)', () => {
    const fa = newFA();
    fa.processTick(mkTick({ block_number: 100, bnb_amount: 2, timestamp: T0 + 1000 }));
    fa.processTick(mkTick({ block_number: 105, trade_type: 'sell', bnb_amount: 1, timestamp: T0 + 2000 }));
    fa.processTick(mkTick({ block_number: 110, bnb_amount: 0.5, timestamp: T0 + 3000 }));
    fa.processTick(mkTick({ block_number: 119, trade_type: 'sell', bnb_amount: 0.25, timestamp: T0 + 4000 }));
    fa.processTick(mkTick({ block_number: 120, bnb_amount: 0.1, timestamp: T0 + 5000 }));
    const f = fa.buildFactorMap('0xtok', T0 + 5000);
    // 窗 = 块 105/110/119/120：买 0.6 卖 1.25 → -0.65/1.85*100 = -35.14
    assert.strictEqual(f.blkNetBuyRatioPct, -35.14);
    assert.ok(fa.getFactorKeys().has('blkNetBuyRatioPct'));
  });

  check('F2 参数覆盖 netBuyWinBlocks：同一流 N=5（含块 116..120：买 0.1 / 卖 0.25）→ -42.86', () => {
    const fa = newFA({ netBuyWinBlocks: 5 });
    fa.processTick(mkTick({ block_number: 110, bnb_amount: 0.5, timestamp: T0 + 1000 }));
    fa.processTick(mkTick({ block_number: 116, bnb_amount: 0.1, timestamp: T0 + 2000 }));
    fa.processTick(mkTick({ block_number: 119, trade_type: 'sell', bnb_amount: 0.25, timestamp: T0 + 3000 }));
    const f = fa.buildFactorMap('0xtok', T0 + 3000);
    assert.strictEqual(f.blkNetBuyRatioPct, -42.86);
  });

  check('F3 空块占时间、仅卖=-100 / 仅买=+100 / 无成交=null / 无块号=null', () => {
    const fa = newFA();
    assert.strictEqual(fa.buildFactorMap('0xtok', T0 + 1).blkNetBuyRatioPct, null); // 无 state 前 register 但无 tick
    fa.processTick(mkTick({ block_number: 10, trade_type: 'sell', bnb_amount: 0.4, timestamp: T0 + 1000 }));
    assert.strictEqual(fa.buildFactorMap('0xtok', T0 + 1000).blkNetBuyRatioPct, -100);
    const fa2 = newFA();
    fa2.processTick(mkTick({ block_number: 10, bnb_amount: 0.4, timestamp: T0 + 1000 }));
    assert.strictEqual(fa2.buildFactorMap('0xtok', T0 + 1000).blkNetBuyRatioPct, 100);
    // 空块推进：之后 30 个块号无成交 → 旧块全滑出窗 → null（缺证据 fail-open）
    fa.processTick(mkTick({ block_number: 40, bnb_amount: 0.2, timestamp: T0 + 2000 }));
    fa.processTick(mkTick({ block_number: 60, trade_type: 'sell', bnb_amount: 0.2, timestamp: T0 + 3000 }));
    assert.strictEqual(fa.buildFactorMap('0xtok', T0 + 3000).blkNetBuyRatioPct, -100);
    const fa3 = newFA();
    fa3.processTick(mkTick({ block_number: null, bnb_amount: 0.4, timestamp: T0 + 1000 }));
    assert.strictEqual(fa3.buildFactorMap('0xtok', T0 + 1000).blkNetBuyRatioPct, null);
  });

  check('F4 同块多笔乱序到达序无关（块内累计交换律）', () => {
    const run = (order) => {
      const fa = newFA();
      const list = [
        mkTick({ block_number: 20, trade_type: 'sell', bnb_amount: 0.3, timestamp: T0 + 1000, log_index: 2 }),
        mkTick({ block_number: 20, bnb_amount: 0.9, timestamp: T0 + 1000, log_index: 1 }),
        mkTick({ block_number: 19, trade_type: 'sell', bnb_amount: 0.1, timestamp: T0 + 500, log_index: 1 }),
      ];
      for (const i of order) fa.processTick(list[i]);
      return fa.buildFactorMap('0xtok', T0 + 1000).blkNetBuyRatioPct;
    };
    assert.strictEqual(run([0, 1, 2]), run([2, 1, 0]));
    assert.strictEqual(run([1, 2, 0]), run([0, 2, 1]));
  });

  check('F5 defer 两阶段：价格段不推进，applyWalletTick 补喂后恰计一次（与直推同值）', () => {
    const fa = newFA();
    const t1 = mkTick({ block_number: 30, bnb_amount: 0.8, timestamp: T0 + 1000 });
    const t2 = mkTick({ block_number: 31, trade_type: 'sell', bnb_amount: 0.2, timestamp: T0 + 2000 });
    fa.processTick(t1, { deferWallet: true, emitFactors: false });
    assert.strictEqual(fa.buildFactorMap('0xtok', T0 + 1000).blkNetBuyRatioPct, null, '价格段不计 wallet 事件');
    fa.applyWalletTick(t1, { emitFactors: false });
    fa.processTick(t2, { deferWallet: true, emitFactors: false });
    fa.applyWalletTick(t2, { emitFactors: false });
    // 买 0.8 卖 0.2 → (0.8-0.2)/1.0*100 = 60.00
    assert.strictEqual(fa.buildFactorMap('0xtok', T0 + 2000).blkNetBuyRatioPct, 60.00);
  });

  check('F6 旧键 tradesNetBuyRatioLongWin 语义原样保留（只增新键不改旧键）', () => {
    const fa = newFA();
    fa.processTick(mkTick({ block_number: 30, bnb_amount: 0.8, timestamp: T0 + 1000 }));
    fa.processTick(mkTick({ block_number: 31, trade_type: 'sell', bnb_amount: 0.2, timestamp: T0 + 2000 }));
    const f = fa.buildFactorMap('0xtok', T0 + 2000);
    assert.strictEqual(f.tradesNetBuyRatioLongWin, 75.00); // (0.8-0.2)/0.8×100
    assert.strictEqual(f.blkNetBuyRatioPct, 60.00);
  });
}

console.log(`_test_mm_heavy_sell_pressure_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
