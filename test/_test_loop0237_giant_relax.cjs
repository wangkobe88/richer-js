#!/usr/bin/env node
'use strict';
// loop-20261221-0237Z G3 单臂阈值放宽单测（FP149 / PT289）：
//   共享显式激活臂 mm_giant_buy_block 阈值 MM_GIANT_BUY_BLOCK_MIN_BNB 3 → 3.2
//   （maxBlockBuyBnb >= 3.2：仅放行 3.0~3.2 B 边界巨块；不激活任何新臂；PT289/主包/触发腿/其余臂零改动）
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const clean = () => ({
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
});
const ARM = 'mm_giant_buy_block';
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

check('A1 版本 FP149 / PT289；常量 3.2；显式激活臂/门码/类别不变；落定仅激活 G1 两臂（其余 base-arms 新臂不激活）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP149');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT289');
  assert.strictEqual(FP.MM_GIANT_BUY_BLOCK_MIN_BNB, 3.2);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  const actOf = (id) => (PTR.POINT_TYPES.find((t) => t.id === id).policy.factorCheckArmActivate || []);
  assert.ok(actOf('mm_early_confirm').includes('mm_early_block_liq_uniform'));
  assert.ok(actOf('high_hold_retail').includes('high_hold_sybil_cluster_overhang'));
  for (const t of PTR.POINT_TYPES) {
    const act = (t.policy && t.policy.factorCheckArmActivate) || [];
    for (const a of ['mm_early_first_block_share_high', 'high_hold_block_liquidity_heavy', 'high_hold_burst_wave_sell_heavy', 'mm_early_age_since_first_big_buy_recent']) {
      assert.ok(!act.includes(a), `${t.id} 不应激活未落定的 base-arms 新臂 ${a}`);
    }
  }
  assert.ok(actOf('mm_early_confirm').includes(ARM), '共享臂激活面不变');
  assert.ok(actOf('market_maker_regular_pit').includes(ARM), '共享臂激活面不变');
});

check('A2 恰线：3.2 hit；3.19 miss；3.0（旧线）miss；3.2001 hit；5.9702 hit；2.59 miss', () => {
  const fn = FP.armMmGiantBuyBlock;
  assert.deepStrictEqual(fn({ maxBlockBuyBnb: 3.2 }), { hit: true, maxBlockBuyBnb: 3.2 });
  assert.deepStrictEqual(fn({ maxBlockBuyBnb: 3.19 }), { hit: false, maxBlockBuyBnb: 3.19 });
  assert.deepStrictEqual(fn({ maxBlockBuyBnb: 3 }), { hit: false, maxBlockBuyBnb: 3 });
  assert.deepStrictEqual(fn({ maxBlockBuyBnb: 3.0 }), { hit: false, maxBlockBuyBnb: 3 });
  assert.strictEqual(fn({ maxBlockBuyBnb: 3.2001 }).hit, true);
  assert.strictEqual(fn({ maxBlockBuyBnb: 5.9702 }).hit, true);
  assert.strictEqual(fn({ maxBlockBuyBnb: 2.59 }).hit, false);
});

check('A3 缺证据 fail-open：null/undefined/缺键/NaN/±Infinity/字符串/对象/数组/布尔 → 不命中且读数 null', () => {
  const fn = FP.armMmGiantBuyBlock;
  assert.deepStrictEqual(fn(null), { hit: false, maxBlockBuyBnb: null });
  assert.deepStrictEqual(fn(undefined), { hit: false, maxBlockBuyBnb: null });
  assert.deepStrictEqual(fn({}), { hit: false, maxBlockBuyBnb: null });
  for (const v of [null, NaN, Infinity, -Infinity, '3.5', {}, [], true]) {
    assert.deepStrictEqual(fn({ maxBlockBuyBnb: v }), { hit: false, maxBlockBuyBnb: null }, `fail-open ${String(v)}`);
  }
  assert.deepStrictEqual(fn({ maxBlockBuyBnb: 0 }), { hit: false, maxBlockBuyBnb: 0 }, '有证据零值读数保留');
});

check('B1 门行：line 写 >=3.2B 且保留口径；hit 随新线翻转（3.19 false / 3.2 true）', () => {
  const rLow = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { maxBlockBuyBnb: 3.19 } });
  const rLine = row(rLow);
  assert.strictEqual(rLine.label, '组织性·巨大购买块');
  assert.ok(rLine.line.includes('maxBlockBuyBnb>=3.2B'), rLine.line);
  assert.ok(rLine.line.includes('单个区块内的买入总额'), rLine.line);
  assert.strictEqual(rLine.category, 'organized');
  assert.deepStrictEqual(triple(rLow), [false, true, false]);
  assert.strictEqual(rLow.pass, true, '3.19 放行');
  const rHit = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { maxBlockBuyBnb: 3.2 } });
  assert.deepStrictEqual(triple(rHit), [true, true, true]);
  assert.strictEqual(rHit.pass, false, '3.2 拒');
  assert.strictEqual(rHit.reason, ARM);
  const rOld = FP.evaluateFactorPreBuy(clean(), { armAllow: [ARM], trendFactors: { maxBlockBuyBnb: 3 } });
  assert.strictEqual(rOld.pass, true, '旧线 3.0 边界巨块在 G3 放行');
  assert.deepStrictEqual(triple(rOld), [false, true, false]);
});

check('B2 真 policy 接线：mm_early_confirm / market_maker_regular_pit 本臂按新线判定（3.19 不命中，3.2 命中）', () => {
  for (const tid of ['mm_early_confirm', 'market_maker_regular_pit']) {
    const allow = PTR.POINT_TYPES.find((t) => t.id === tid).policy.factorCheckArmActivate;
    const ok = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: { maxBlockBuyBnb: 3.19 } });
    assert.deepStrictEqual(triple(ok, ARM), [false, true, false], tid + ' 3.19 本臂不命中');
    assert.ok(!(ok.arms || []).includes(ARM), tid + ' 3.19 本臂不拦');
    const hit = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: { maxBlockBuyBnb: 3.2 } });
    assert.strictEqual(hit.pass, false, tid + ' 3.2 拒');
    assert.strictEqual(hit.reason, ARM, tid + ' 3.2 领拒因=本臂');
    assert.deepStrictEqual(triple(hit, ARM), [true, true, true]);
  }
});

check('C1 源码锁：FP149 版本行 + 常量 3.2 + 注释留痕；PT289 不变', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(src.includes("const FACTOR_PREBUY_VERSION = 'FP149';"));
  assert.ok(src.includes('const MM_GIANT_BUY_BLOCK_MIN_BNB = 3.2;'));
  assert.ok(src.includes('loop-20261221-0237Z G3 shared-arm relax'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT289';/.test(rsrc));
});

console.log(`\n_test_loop0237_giant_relax: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
