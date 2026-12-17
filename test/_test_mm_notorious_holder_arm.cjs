#!/usr/bin/env node
'use strict';
// T313 续五：做市买点帧门·臭名昭著钱包重仓臂 mm_notorious_holder（FP71）零 DB 零网络单测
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

function cleanSnapshot() {
  return {
    ticks: 40, anchorTickCount: 40, ageSec: 25,
    totalVolumeBnb: 12, totalBuyBnb: 8, totalSellBnb: 4, uniqueWallets: 25,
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

console.log('A. 纯函数真值表 armMmNotoriousHolder');
check('A1 版本 FP71 + 常量 10 + ACTIVATION_ONLY_ARM_CODES 含 mm_notorious_holder', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP104');
  assert.strictEqual(FP.MM_NOTORIOUS_MIN_CIRC_PCT, 10);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('mm_notorious_holder'));
});
check('A2 恰线边界：10 → hit=true；9.99 / 0 → hit=false；null/undefined/NaN/string → fail-open false', () => {
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 10 }).hit, true);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 22.65 }).hit, true);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 9.99 }).hit, false);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 0 }).hit, false);
  for (const tf of [null, {}, { notoriousWalletCircPct: null }, { notoriousWalletCircPct: NaN }, { notoriousWalletCircPct: '15' }]) {
    assert.strictEqual(FP.armMmNotoriousHolder(tf).hit, false);
  }
});

console.log('B. 案源帧回归（b70-cd3 真实触发帧）');
check('B1 亏损臭名接盘票全部命中（4GACHA / Troll / CZ效应 / STARCOIN / 加密永存 / 安安羊）', () => {
  for (const [name, nc] of [['4GACHA', 14.32], ['Troll', 15.40], ['CZ效应', 15.05], ['STARCOIN', 14.53], ['加密永存', 24.82], ['安安羊', 22.65]]) {
    assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: nc }).hit, true, name);
  }
});
check('B2 低占比大赢家放行（币安先生 8.24% / 无臭名 0%）', () => {
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 8.24 }).hit, false);
  assert.strictEqual(FP.armMmNotoriousHolder({ notoriousWalletCircPct: 0 }).hit, false);
});

console.log('C. 显式激活约束 + 与卖压门双激活联调');
check('C1 常规模式（无 armAllow）不拦、只算展示 hit=true/activated=false/blocked=false', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { notoriousWalletCircPct: 22.65 } });
  const row = r.gates.find((g) => g.id === 'mm_notorious_holder');
  assert.ok(row);
  assert.strictEqual(row.category, 'famous');
  assert.strictEqual(row.hit, true);
  assert.strictEqual(row.activated, false);
  assert.strictEqual(row.blocked, false);
  assert.ok(!r.arms.includes('mm_notorious_holder'));
});
check('C2 做市双门 armed 模式：单中臭名→reason=mm_notorious_holder；双中→卖压门在前领拒因；低占比→放行', () => {
  const allow = ['mm_heavy_sell_pressure', 'mm_notorious_holder'];
  const rNot = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    trendFactors: { tradesNetBuyRatioLongWin: 80, currentVsLaunchPct: 150, notoriousWalletCircPct: 15.05 },
    armAllow: allow,
  });
  assert.strictEqual(rNot.pass, false);
  assert.strictEqual(rNot.reason, 'mm_notorious_holder');
  const row = rNot.gates.find((g) => g.id === 'mm_notorious_holder');
  assert.deepStrictEqual([row.hit, row.activated, row.blocked], [true, true, true]);

  const rBoth = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    trendFactors: { tradesNetBuyRatioLongWin: 30, currentVsLaunchPct: 150, notoriousWalletCircPct: 15.05 },
    armAllow: allow,
  });
  assert.strictEqual(rBoth.reason, 'mm_heavy_sell_pressure');
  assert.deepStrictEqual(rBoth.arms, ['mm_heavy_sell_pressure', 'mm_notorious_holder']);

  const rOk = FP.evaluateFactorPreBuy(cleanSnapshot(), {
    trendFactors: { tradesNetBuyRatioLongWin: 80, currentVsLaunchPct: 150, notoriousWalletCircPct: 8.24 },
    armAllow: allow,
  });
  assert.strictEqual(rOk.pass, true);
});
check('C3 resolveGateActivation + 前端类别镜像对锁', () => {
  const act = GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_notorious_holder'], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  assert.deepStrictEqual(act.fpActiveArms, ['mm_heavy_sell_pressure', 'mm_notorious_holder']);
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_notorious_holder:\s*'famous'/.test(js));
});

console.log(`_test_mm_notorious_holder_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
