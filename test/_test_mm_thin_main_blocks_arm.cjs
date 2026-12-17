#!/usr/bin/env node
'use strict';
// T357：做市买点帧门·前期两主买区块金额过小臂 mm_thin_main_blocks（FP106 / PT200）零 DB 零网络单测
// 判据 = FA 既有键三条件合取：
//   launchBuyBundleWaves >= 2（出生窗 ≥2 个「≥5 尘线钱包同块买入」的捆绑波次 = 两个前期主买区块）
//   ∧ launchBundleClusterSize >= 8（同块首买簇 ≥8 钱包 = 超多钱包捆绑）
//   ∧ maxBlockBuyBnb <= 0.79（全史单块最大买额 ≤0.79 BNB = 每个主买区块都是超小额）
// 案源：实盘 1d63ad47 回本猴 0xd3ef1879f2013c244e052bb96ae555a870fc7777，mm_early_confirm 早买 fire 帧
// （票龄 20.491s）：前两块主买 139804562 / 139804573 各 10 钱包 0.7224 / 0.6386 BNB；
// fire 帧 launchBuyBundleWaves=2 / launchBundleClusterSize=10 / maxBlockBuyBnb=0.7224 → 命中；
// fire 后 3.3s 同块 21 钱包砸 1.8813 BNB（block 139804593）→ −23.24%。
// 历史池（w48-1217c ctl 执行信号 / 1216 / 1217 基线四窗）均 0 命中；最接近的 waves>=2∧clu>=8 票
// maxBlockBuyBnb 最低 0.9804（GALAXYCOIN），线 0.79 留足余量且避开 0.8 类整数线。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');

const ARM = 'mm_thin_main_blocks';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmThinMainBlocks;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const MM_POLICY = () => pol(MM_ID).factorCheckArmActivate;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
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
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP106 / PT200；常量 2 / 8 / 0.79；注册：显式激活臂集末位、门码 [本臂]、类别=组织性协同', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP106');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT200');
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MIN_WAVES, 2);
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MIN_CLUSTER_WALLETS, 8);
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MAX_BLOCK_BUY_BNB, 0.79);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].pop(), ARM, '显式激活臂集末位');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'high_hold_holder_shrink');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).pop(), ARM, '门码表末位');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'high_hold_holder_shrink');
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
});
check('A2 恰线边界：2∧8∧0.79 → 命中；任一子条件不满足 → 不命中；案源 2∧10∧0.7224 → 命中；GALAXYCOIN 2∧9∧0.9804 → 不命中', () => {
  assert.deepStrictEqual(arm({ launchBuyBundleWaves: 2, launchBundleClusterSize: 8, maxBlockBuyBnb: 0.79 }), { hit: true, waves: 2, clusterSize: 8, maxBlockBuyBnb: 0.79 });
  assert.strictEqual(arm({ launchBuyBundleWaves: 1, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224 }).hit, false, '仅 1 个波次');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleClusterSize: 7, maxBlockBuyBnb: 0.7224 }).hit, false, '簇 <8 钱包');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7901 }).hit, false, '最大块 >0.79');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224 }).hit, true, '案源回本猴');
  assert.strictEqual(arm({ launchBuyBundleWaves: 2, launchBundleClusterSize: 9, maxBlockBuyBnb: 0.9804 }).hit, false, 'GALAXYCOIN 历史最近票不得误伤');
  assert.strictEqual(arm({ launchBuyBundleWaves: 0, launchBundleClusterSize: 4, maxBlockBuyBnb: 0.75 }).hit, false, 'FLAPPY clu=4 waves=0 不得误伤');
});
check('A3 缺证据 fail-open：任一键 null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中且读数 null；有证据零值读数保留', () => {
  for (const tf of [null, undefined, {}, { launchBuyBundleWaves: 2, launchBundleClusterSize: 10 }, { launchBuyBundleWaves: 2, maxBlockBuyBnb: 0.7 }, { launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7 }, { launchBuyBundleWaves: null, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7 }, { launchBuyBundleWaves: 2, launchBundleClusterSize: null, maxBlockBuyBnb: 0.7 }, { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: null }, { launchBuyBundleWaves: '2', launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7 }, { launchBuyBundleWaves: 2, launchBundleClusterSize: NaN, maxBlockBuyBnb: 0.7 }, { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: Infinity }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ launchBuyBundleWaves: 0, launchBundleClusterSize: 0, maxBlockBuyBnb: 0 }), { hit: false, waves: 0, clusterSize: 0, maxBlockBuyBnb: 0 });
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面：普通做市币（16 条末位）+ 早买待确认（13 条末位）两个类型；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID, EARLY_ID]);
  assert.strictEqual(MM_POLICY().length, 16);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 1], ARM);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 2], 'mm_famous_heavy');
  assert.strictEqual(EARLY_POLICY().length, 13);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 1], ARM);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 2], 'mm_early_low_exact_sell');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === MM_ID || t.id === EARLY_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（普通做市币）：案源形状 → 拒 factor_gate_mm_thin_main_blocks、门行三元组全真；GALAXYCOIN 形状 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ launchBuyBundleWaves: 2, launchBundleClusterSize: 9, maxBlockBuyBnb: 0.9804 }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 真门层分派（早买待确认，案源帧）：案源因子 → 拒本臂；GALAXYCOIN 形状（maxBlock=0.9804）→ 过', () => {
  const caseTf = { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224, athVsFloorPct: 135.94, exactRoundTripSellSharePct: 100, famousBuySharePct: 0, bundle2WalletBnbSharePct: 84.37, bundle4WalletBuyerSharePct: 64.52, currentVsLaunchPct: 135.94, tradesNetBuyRatioLongWin: 95.21 };
  const hit = viaReg(pol(EARLY_ID), caseTf);
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  const ok = viaReg(pol(EARLY_ID), { ...caseTf, maxBlockBuyBnb: 0.9804 });
  assert.deepStrictEqual([ok.pass, ok.reason], [true, null]);
  assert.deepStrictEqual(triple(ok), [false, true, false]);
});
check('B4 链序：更前臂同命中时领拒因=更前臂（mm_heavy_sell_pressure 在首位），本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const tf = { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224, tradesNetBuyRatioLongWin: 40, currentVsLaunchPct: 135 };
  const both = viaReg(pol(MM_ID), tf);
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.ok(both.arms.includes(ARM));
  const bothEarly = viaReg(pol(EARLY_ID), tf);
  assert.strictEqual(bothEarly.reason, 'mm_heavy_sell_pressure');
  assert.ok(bothEarly.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224, tradesNetBuyRatioLongWin: 95, currentVsLaunchPct: 135 });
  assert.strictEqual(only.reason, ARM);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { launchBuyBundleWaves: 2, launchBundleClusterSize: 10, maxBlockBuyBnb: 0.7224 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 1], ARM);
  assert.strictEqual(ids[ids.length - 2], 'high_hold_holder_shrink');
  assert.strictEqual(ids[ids.length - 14], 'mm_big_block_buy');
  const g = row(r);
  assert.strictEqual(g.label, '组织性·前期主买区块金额过小');
  assert.ok(g.value.includes('2 个') && g.value.includes('10 钱包') && g.value.includes('0.72B'), g.value);
  assert.ok(g.line.includes('launchBuyBundleWaves>=2') && g.line.includes('launchBundleClusterSize>=8') && g.line.includes('maxBlockBuyBnb<=0.79B') && g.line.includes('穷庄'), g.line);
  assert.strictEqual(g.category, 'organized');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥476 + 主包触发条件不含三键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_thin_main_blocks:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 476, `模板版本 ${v}`);
  for (const id of [MM_ID, EARLY_ID]) {
    const mm = PTR.POINT_TYPES.find((t) => t.id === id);
    assert.ok(!mm.condition.includes('launchBuyBundleWaves') && !mm.condition.includes('launchBundleClusterSize') && !mm.condition.includes('maxBlockBuyBnb'), `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy 末位', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP106';") && fp.includes('T357 做市买点帧门·前期两主买区块金额过小臂 mm_thin_main_blocks'));
  assert.ok(fp.includes('const MM_THIN_MAIN_BLOCKS_MIN_WAVES = 2;') && fp.includes('const MM_THIN_MAIN_BLOCKS_MIN_CLUSTER_WALLETS = 8;') && fp.includes('const MM_THIN_MAIN_BLOCKS_MAX_BLOCK_BUY_BNB = 0.79;'));
  assert.ok(fp.includes('function armMmThinMainBlocks(tf)'));
  assert.ok(fp.includes("id: 'mm_thin_main_blocks', label: '组织性·前期主买区块金额过小',"));
  assert.ok(fp.includes("mm_thin_main_blocks: 'organized'") && fp.includes("mm_thin_main_blocks: ['mm_thin_main_blocks']"));
  assert.ok(fp.includes('...highHoldHolderShrinkCode, ...mmThinMainBlocksCode];'));
  assert.ok(fp.includes('highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, holderTrendLoss,'));
  assert.ok(fp.includes('MM_THIN_MAIN_BLOCKS_MIN_WAVES, MM_THIN_MAIN_BLOCKS_MIN_CLUSTER_WALLETS, MM_THIN_MAIN_BLOCKS_MAX_BLOCK_BUY_BNB, armMmThinMainBlocks,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT200';/.test(rsrc) && /PT200=2026-12-17 T357/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_thin_main_blocks'/g) || []).length, 2, '注册表带引号臂码恰 2 处（普通做市币 + 早买待确认清单）');
  assert.ok(rsrc.includes("'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_thin_main_blocks'],"));
  assert.ok(rsrc.includes("'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks'],"));
});

console.log(`\n_test_mm_thin_main_blocks_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
