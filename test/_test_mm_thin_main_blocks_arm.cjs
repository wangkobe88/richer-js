#!/usr/bin/env node
'use strict';
// T357：做市买点帧门·前期两主买区块金额过小臂 mm_thin_main_blocks（FP105 / PT199）零 DB 零网络单测
// 判据 = FA 既有键 top2BlockBuyBnb <= 1.51（两个最大单块买入额之和 = 全史单块买入额 top1 + top2 块之和，BNB）
// ——买点前两个主买区块合计买入额过小 = 资金体量小的穷庄、拉不起来、倾向同块集中砸盘。
// 案源：实盘 1d63ad47 回本猴 0xd3ef1879f2013c244e052bb96ae555a870fc7777，mm_early_confirm 早买 fire 帧
// （票龄 20.491s）：前两块主买 139804562 / 139804573 各 10 钱包 0.7224 / 0.6386 BNB，两最大块买额和 = 1.4043；
// fire 后 3.3s 同块 21 钱包砸 1.8813 BNB（block 139804593）→ −23.24%。
// 静态依据（四窗 w48-1217 基线 225 做市回合）：top2<=1.51 命中 96 回合 胜率 41.7% / ROI 2.5% → 留集 129 回合 49.6% / 30.5%；
// 1216 基线同向（命中 67 回合 40.3% / 0.9% vs 留集 48.9% / 40.4%）。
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
check('A1 版本 FP105 / PT199；常量 1.51；注册：显式激活臂集末位、门码 [本臂]、类别=组织性协同', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP105');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT199');
  assert.strictEqual(FP.MM_THIN_MAIN_BLOCKS_MAX_TOP2_BNB, 1.51);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].pop(), ARM, '显式激活臂集末位');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-2)[0], 'high_hold_holder_shrink');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).pop(), ARM, '门码表末位');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-2)[0], 'high_hold_holder_shrink');
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
});
check('A2 恰线边界：1.51 → 命中；1.5101 → 不命中；案源 1.4043 → 命中；1.5144（大赢家我羊你啊）→ 不命中；2.5 → 不命中', () => {
  assert.deepStrictEqual(arm({ top2BlockBuyBnb: 1.51 }), { hit: true, top2BlockBuyBnb: 1.51 });
  assert.strictEqual(arm({ top2BlockBuyBnb: 1.5101 }).hit, false);
  assert.strictEqual(arm({ top2BlockBuyBnb: 1.4043 }).hit, true, '案源回本猴');
  assert.strictEqual(arm({ top2BlockBuyBnb: 1.5144 }).hit, false, '我羊你啊 1.5144 不得误伤');
  assert.strictEqual(arm({ top2BlockBuyBnb: 2.5 }).hit, false);
  assert.strictEqual(arm({ top2BlockBuyBnb: 0.8 }).hit, true);
});
check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中且读数 null；0=有证据零值保留且命中', () => {
  for (const tf of [null, undefined, {}, { top2BlockBuyBnb: null }, { top2BlockBuyBnb: NaN }, { top2BlockBuyBnb: '1.2' }, { top2BlockBuyBnb: Infinity }, { top2BlockBuyBnb: -Infinity }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.top2BlockBuyBnb, null, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ top2BlockBuyBnb: 0 }), { hit: true, top2BlockBuyBnb: 0 });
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
check('B2 真门层分派（普通做市币）：1.4043 → 拒 factor_gate_mm_thin_main_blocks、门行三元组全真；1.5101 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { top2BlockBuyBnb: 1.4043 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ top2BlockBuyBnb: 1.5101 }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 真门层分派（早买待确认，案源帧）：仅 top2BlockBuyBnb=1.4043 等案源因子 → 拒本臂；1.5101 → 过', () => {
  const caseTf = { top2BlockBuyBnb: 1.4043, athVsFloorPct: 135.94, exactRoundTripSellSharePct: 100, famousBuySharePct: 0, bundle2WalletBnbSharePct: 84.37, bundle4WalletBuyerSharePct: 64.52, currentVsLaunchPct: 135.94, tradesNetBuyRatioLongWin: 95.21 };
  const hit = viaReg(pol(EARLY_ID), caseTf);
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  const ok = viaReg(pol(EARLY_ID), { ...caseTf, top2BlockBuyBnb: 1.5101 });
  assert.deepStrictEqual([ok.pass, ok.reason], [true, null]);
  assert.deepStrictEqual(triple(ok), [false, true, false]);
});
check('B4 链序：更前臂同命中时领拒因=更前臂（mm_heavy_sell_pressure 在首位），本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const both = viaReg(pol(MM_ID), { top2BlockBuyBnb: 1.4043, tradesNetBuyRatioLongWin: 40, currentVsLaunchPct: 135 });
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.ok(both.arms.includes(ARM));
  const bothEarly = viaReg(pol(EARLY_ID), { top2BlockBuyBnb: 1.4043, tradesNetBuyRatioLongWin: 40, currentVsLaunchPct: 135 });
  assert.strictEqual(bothEarly.reason, 'mm_heavy_sell_pressure');
  assert.ok(bothEarly.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { top2BlockBuyBnb: 1.4043, tradesNetBuyRatioLongWin: 95, currentVsLaunchPct: 135 });
  assert.strictEqual(only.reason, ARM);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { top2BlockBuyBnb: 1.4043 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - 1], ARM);
  assert.strictEqual(ids[ids.length - 2], 'high_hold_holder_shrink');
  assert.strictEqual(ids[ids.length - 14], 'mm_big_block_buy');
  const g = row(r);
  assert.strictEqual(g.label, '组织性·前期两主买区块金额过小');
  assert.ok(g.value.includes('1.4B'), g.value);
  assert.ok(g.line.includes('top2BlockBuyBnb<=1.51B') && g.line.includes('两个最大单块买入额之和') && g.line.includes('穷庄'), g.line);
  assert.strictEqual(g.category, 'organized');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥476 + 主包触发条件不含 top2BlockBuyBnb', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_thin_main_blocks:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 476, `模板版本 ${v}`);
  for (const id of [MM_ID, EARLY_ID]) {
    const mm = PTR.POINT_TYPES.find((t) => t.id === id);
    assert.ok(!mm.condition.includes('top2BlockBuyBnb'), `${id} 触发层条件不得包含 top2BlockBuyBnb`);
  }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy 末位', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP105';") && fp.includes('T357 做市买点帧门·前期两主买区块金额过小臂 mm_thin_main_blocks'));
  assert.ok(fp.includes('const MM_THIN_MAIN_BLOCKS_MAX_TOP2_BNB = 1.51;'));
  assert.ok(fp.includes('function armMmThinMainBlocks(tf)'));
  assert.ok(fp.includes("id: 'mm_thin_main_blocks', label: '组织性·前期两主买区块金额过小',"));
  assert.ok(fp.includes("mm_thin_main_blocks: 'organized'") && fp.includes("mm_thin_main_blocks: ['mm_thin_main_blocks']"));
  assert.ok(fp.includes('...highHoldHolderShrinkCode, ...mmThinMainBlocksCode];'));
  assert.ok(fp.includes('highHoldNearPeakHighCap, highHoldHolderShrink, mmThinMainBlocks, holderTrendLoss,'));
  assert.ok(fp.includes('MM_THIN_MAIN_BLOCKS_MAX_TOP2_BNB, armMmThinMainBlocks,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT199';/.test(rsrc) && /PT199=2026-12-17 T357/.test(rsrc));
  assert.strictEqual((rsrc.match(/'mm_thin_main_blocks'/g) || []).length, 2, '注册表带引号臂码恰 2 处（普通做市币 + 早买待确认清单）');
  assert.ok(rsrc.includes("'mm_first_block_pump_fade', 'mm_famous_heavy', 'mm_thin_main_blocks'],"));
  assert.ok(rsrc.includes("'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks'],"));
});

console.log(`\n_test_mm_thin_main_blocks_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
