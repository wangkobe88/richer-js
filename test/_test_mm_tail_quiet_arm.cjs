#!/usr/bin/env node
'use strict';
// T358：做市买点帧门·买点前尾窗买盘空白臂 mm_tail_quiet（FP111 / PT202）零 DB 零网络单测
// 判据 = FA 新键 tailBuyBnb6s <= 0.99（买点前最近 6 秒累计买单额 ≤0.99 BNB——连一笔像样买单都没有 =
//   临近买点买盘空白、流动性断档；做市币要求持续流动性，对空块/买盘空白不能接受）。
// 案源：第0窗 w0-1216-1217 回测 幸运小羊 0x4dd3392ba279516ba91c7bd54e2423ef0dc37777（P26 普通做市币
//   买点 12:16:04.3Z tokenAge 9.3s）：12:15:55~59 连买 2.47B → 12:16:00 仅 0.0046 小买 → 139679671~678
//   连续 8 块空（约 3.6~4s 无成交）→ 139679679 首笔是卖出 0.1546（首笔买入原数卖回）→ 买点恰在此 tick 上
//   触发；fire 帧 tailBuyBnb6s=0.1033 / tailBuyBnb4s=0 / prevTickGapBlocks=9 / prevTickGapSec=4 /
//   maxTickGapSec=4 / blockGapLe1Pct16=80（tick 级被同块多笔稀释，块级去重仅 62.5%）。
// 展示/旁证键另增：tailBuyBnb4s（最近 4 秒买单额）、prevTickGapBlocks（当前 tick 与上一 tick 块号差）、
//   prevTickGapSec（与上一 tick 秒差）——判据只读 tailBuyBnb6s。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_tail_quiet';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmTailQuiet;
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
check('A1 版本 FP111 / PT216；常量 0.99 / 5；注册：显式激活臂集末位、门码表末位、门码 [本臂]、类别=活跃度流动性、确认帧补门跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_TAIL_QUIET_MAX_TAIL_BUY_BNB, 0.99);
  assert.strictEqual(FP.MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS, 5);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(52))[0], ARM, '显式激活臂集倒数第五（T372/T383/T382/T389 新臂）');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(53))[0], 'mm_thin_main_blocks');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(52))[0], ARM, '门码表倒数第五（T372/T383/T382/T389 新臂）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(53))[0], 'mm_thin_main_blocks');
  assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '确认帧补门跳过（仅普通做市币激活，早买确认帧不误拦）');
  const stripped = FP.stripConfirmGateSkipArms(pol(MM_ID));
  assert.ok(!stripped.factorCheckArmActivate.includes(ARM), '确认帧补门剔除本臂');
  assert.ok(pol(MM_ID).factorCheckArmActivate.includes(ARM), '普通买点帧 policy 原样保留');
});
check('A2 合取真值表（FP111）：tailBuyBnb6s<=0.99 ∧ prevTickGapBlocks>=5（至少空 4 块）；花花形状（无空窗 t6=0.5422/gap=0）不命中；案源命中', () => {
  assert.deepStrictEqual(arm({ tailBuyBnb6s: 0.99, prevTickGapBlocks: 5 }), { hit: true, tailBuyBnb6s: 0.99, tailBuyBnb4s: null, prevTickGapBlocks: 5, prevTickGapSec: null });
  assert.strictEqual(arm({ tailBuyBnb6s: 0.99, prevTickGapBlocks: 4 }).hit, false, '空窗门槛恰线外侧（块差 4 = 空 3 块）不命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.99, prevTickGapBlocks: 2 }).hit, false, '块差 2（仅空 1 块）不再命中（FP109 线 2 → FP111 线 5）');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.9901, prevTickGapBlocks: 5 }).hit, false, '买额超线');
  assert.strictEqual(arm({ tailBuyBnb6s: 0, prevTickGapBlocks: 9 }).hit, true, '有证据零值（最近 6s 无买单）+ 空窗也要命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.1033, prevTickGapBlocks: 9 }).hit, true, '案源 幸运小羊 fire 帧（空 8 块）');
  assert.strictEqual(arm({ tailBuyBnb6s: 1.0101, prevTickGapBlocks: 9 }).hit, false, '空档上侧 1.010（不打羊读数）不得误伤');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.8744, prevTickGapBlocks: 1 }).hit, false, 'YANG：买额在线下但无空窗 → 不命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.5422, prevTickGapBlocks: 0 }).hit, false, 'FP108 误杀 w2 花花（+1.4491B）：无空窗 → 放行');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.9182, prevTickGapBlocks: 0 }).hit, false, 'FP108 误杀 w0 JINPING（+0.0792B）：无空窗 → 放行');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.5247, prevTickGapBlocks: 1 }).hit, false, 'FP108 误杀 w2 不打羊（+0.0291B）：gap=1 → 放行');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.569, prevTickGapBlocks: 10 }).hit, true, 'w2 フォクすけ（空 9 块）命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.3576, prevTickGapBlocks: 6 }).hit, true, 'w4 Hater（空 5 块）命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.99, prevTickGapBlocks: 1 }).hit, false, '恰线买额但无空窗（gap=1）不命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 2.0, tailBuyBnb4s: 0, prevTickGapBlocks: 99, prevTickGapSec: 9 }).hit, false, '有空窗但买额足 → 不命中');
  assert.strictEqual(arm({ tailBuyBnb6s: 0.5, tailBuyBnb4s: 99, prevTickGapBlocks: 5, prevTickGapSec: 0 }).hit, true, 'tailBuyBnb4s / prevTickGapSec 不参与判定');
});
check('A3 缺证据 fail-open：tailBuyBnb6s / prevTickGapBlocks 任一 null / undefined / NaN / 字符串 / ±Infinity / 无键 → 不命中且读数 null；展示键读数保留/清洗', () => {
  for (const tf of [null, undefined, {},
    { tailBuyBnb6s: null, prevTickGapBlocks: 9 }, { tailBuyBnb6s: '0.1', prevTickGapBlocks: 9 }, { tailBuyBnb6s: NaN, prevTickGapBlocks: 9 },
    { tailBuyBnb6s: -Infinity, prevTickGapBlocks: 9 }, { tailBuyBnb6s: Infinity, prevTickGapBlocks: 9 },
    { tailBuyBnb6s: 0.1 }, { tailBuyBnb6s: 0.1, prevTickGapBlocks: null }, { tailBuyBnb6s: 0.1, prevTickGapBlocks: '9' },
    { tailBuyBnb6s: 0.1, prevTickGapBlocks: NaN }, { tailBuyBnb6s: 0.1, prevTickGapBlocks: -Infinity },
    { tailBuyBnb6s: 0.1, prevTickGapBlocks: Infinity }]) {
    const r = arm(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
  }
  assert.deepStrictEqual(arm({ tailBuyBnb6s: 0.1, tailBuyBnb4s: 0, prevTickGapBlocks: 9, prevTickGapSec: 4 }),
    { hit: true, tailBuyBnb6s: 0.1, tailBuyBnb4s: 0, prevTickGapBlocks: 9, prevTickGapSec: 4 });
  // prevTickGapBlocks 缺/脏 → fail-open 不命中（读数 null）；其它展示键仍如实/清洗
  assert.deepStrictEqual(arm({ tailBuyBnb6s: 0.1, tailBuyBnb4s: 'x', prevTickGapBlocks: NaN, prevTickGapSec: Infinity }),
    { hit: false, tailBuyBnb6s: 0.1, tailBuyBnb4s: null, prevTickGapBlocks: null, prevTickGapSec: null });
});

console.log('B. 激活面 / 门层分派 / 链序');
check('B1 激活面：仅普通做市币（17 条末位本臂，倒数第二 mm_thin_main_blocks）；早买待确认 13 条不含本臂；其余类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [MM_ID]);
  assert.strictEqual(MM_POLICY().length, 26);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 11], ARM);
  assert.strictEqual(MM_POLICY()[MM_POLICY().length - 12], 'mm_thin_main_blocks');
  assert.strictEqual(EARLY_POLICY().length, 31);
  assert.ok(!EARLY_POLICY().includes(ARM), '早买待确认不激活（同指标在早买样本上方向相反）');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 20], 'mm_thin_main_blocks');
  for (const t of PTR.POINT_TYPES) {
    if (t.id === MM_ID) continue;
    assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(ARM), `${t.id} 不应激活`);
  }
});
check('B2 真门层分派（普通做市币）：案源帧因子形状 → 拒 factor_gate_mm_tail_quiet、门行三元组全真；非命中 / 键缺席 → 过且门行 [未命中, 激活, 不拦]', () => {
  const hit = viaReg(pol(MM_ID), { tailBuyBnb6s: 0.1033, tailBuyBnb4s: 0, prevTickGapBlocks: 9, prevTickGapSec: 4 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  assert.ok(hit.rawHits.includes(ARM));
  for (const tf of [{ tailBuyBnb6s: 1.0101, prevTickGapBlocks: 9 }, { tailBuyBnb6s: 0.5422, prevTickGapBlocks: 0 }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
});
check('B3 确认帧补门（早买确认）：本臂在早买 policy 中不激活、且被 stripConfirmGateSkipArms 剔除 → 早买确认帧不因买盘空白误拦', () => {
  const p = FP.stripConfirmGateSkipArms(pol(MM_ID));
  assert.deepStrictEqual(p.factorCheckArmActivate, MM_POLICY().filter((c) => !FP.CONFIRM_GATE_SKIP_ARM_CODES.has(c)));
  assert.ok(!p.factorCheckArmActivate.includes(ARM));
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: p.factorCheckArmActivate, armExempt: p.factorCheckArmExempt, trendFactors: { tailBuyBnb6s: 0.01, prevTickGapBlocks: 9 } });
  assert.deepStrictEqual([r.pass, r.reason], [true, null]);
  assert.strictEqual(row(r).activated, false);
  assert.strictEqual(row(r).hit, true, '未激活仍展示命中');
  assert.strictEqual(row(r).blocked, false);
});
check('B4 链序：更前臂同命中时领拒因=更前臂（mm_heavy_sell_pressure 首位），本臂仍计入拦截集；仅本臂命中时本臂领拒', () => {
  const tf = { tailBuyBnb6s: 0.05, prevTickGapBlocks: 9, blkNetBuyRatioPct: -20, currentVsLaunchPct: 135 };
  const both = viaReg(pol(MM_ID), tf);
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.ok(both.arms.includes(ARM));
  const only = viaReg(pol(MM_ID), { tailBuyBnb6s: 0.05, prevTickGapBlocks: 9, blkNetBuyRatioPct: 60, currentVsLaunchPct: 135 });
  assert.strictEqual(only.reason, ARM);
  assert.deepStrictEqual(only.arms, [ARM]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行末位=本臂：label / value / line / 类别；键缺席值如实「—」', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: { tailBuyBnb6s: 0.1033, tailBuyBnb4s: 0, prevTickGapBlocks: 9, prevTickGapSec: 4 } });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (52)], ARM);
  assert.strictEqual(ids[ids.length - (53)], 'mm_thin_main_blocks');
  const g = row(r);
  assert.strictEqual(g.label, '活跃度流动性·买点前尾窗买盘空白');
  assert.ok(g.value.includes('0.1033B') && g.value.includes('0B') && g.value.includes('9块') && g.value.includes('/4s'), g.value);
  assert.ok(g.line.includes('tailBuyBnb6s <= 0.99B') && g.line.includes('prevTickGapBlocks >= 5') && g.line.includes('购买力空白'), g.line);
  assert.strictEqual(g.category, 'liquidity');
  const miss = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  assert.strictEqual(row(miss).hit, false);
  assert.ok(row(miss).value.includes('—'), row(miss).value);
});
check('C2 信号页类别镜像对锁 + 模板脚本版本 ≥477 + 触发层条件不含新键', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_tail_quiet:\s*'liquidity'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 477, `模板版本 ${v}`);
  for (const id of [MM_ID, EARLY_ID]) {
    const mm = PTR.POINT_TYPES.find((t) => t.id === id);
    assert.ok(!mm.condition.includes('tailBuyBnb') && !mm.condition.includes('prevTickGap'), `${id} 触发层条件不得新增键`);
  }
});
check('C3 接线源码锁：版本行 / 常量 / 臂函数 / 门行 / onlyHits / buildFactorGates / 导出 / 注册表 policy / FA 新键接线 / FactorBuilder', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T358 做市买点帧门·买点前尾窗买盘空白臂 mm_tail_quiet'));
  assert.ok(fp.includes('const MM_TAIL_QUIET_MAX_TAIL_BUY_BNB = 0.99;') && fp.includes('const MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS = 5;'));
  assert.ok(fp.includes('function armMmTailQuiet(tf)'));
  const armSrc = fp.slice(fp.indexOf('function armMmTailQuiet(tf)'), fp.indexOf('\n}', fp.indexOf('function armMmTailQuiet(tf)')) + 2);
  assert.ok(armSrc.includes('const t6 = f.tailBuyBnb6s;') && armSrc.includes('t6 <= MM_TAIL_QUIET_MAX_TAIL_BUY_BNB')
    && armSrc.includes('const gb = f.prevTickGapBlocks;') && armSrc.includes('gb >= MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS'));
  assert.ok(fp.includes("id: 'mm_tail_quiet', label: '活跃度流动性·买点前尾窗买盘空白',"));
  assert.ok(fp.includes("mm_tail_quiet: 'liquidity'") && fp.includes("mm_tail_quiet: ['mm_tail_quiet']"));
  assert.ok(fp.includes('...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmThinMainBlocks, mmTailQuiet, mmLowBlockLiquidity, mmMicroBundleStreak, mmFirstBlockSmallBundle, mmUniformBuyAmount, mmDevPartialSell, mmNoBuyerAfterFirstWave, mmRecentBlockRise, mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes("MM_TAIL_QUIET_MAX_TAIL_BUY_BNB, MM_TAIL_QUIET_MIN_PREV_GAP_BLOCKS, armMmTailQuiet,"));
  assert.ok(fp.includes("'mm_famous_heavy', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy']);"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc) && /PT207=2026-12-17 T363 修订/.test(rsrc) && /PT206=2026-12-17 T358 修订/.test(rsrc));
  assert.ok(/PT201=2026-12-17 T357 修订二/.test(rsrc), '旧版本注记保留');
  assert.strictEqual((rsrc.match(/'mm_tail_quiet'/g) || []).length, 1, '注册表带引号臂码恰 1 处（仅普通做市币清单）');
  assert.ok(rsrc.includes("'mm_first_block_pump_fade', 'mm_thin_main_blocks', 'mm_tail_quiet', 'mm_low_block_liquidity', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));
  assert.ok(rsrc.includes("'mm_early_high_ath', 'mm_early_low_exact_sell', 'mm_thin_main_blocks', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_no_buyer_after_first_wave', 'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"));
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes("'tailBuyBnb4s', 'tailBuyBnb6s'"));
  assert.ok(fa.includes('tailBuyBnb4s: activity.tailBuyBnb4s,') && fa.includes('tailBuyBnb6s: activity.tailBuyBnb6s,'));
  assert.ok(fa.includes('prevTickGapBlocks: state._lastTickGapBlocks != null') && fa.includes('prevTickGapSec: state._lastTickGapSec != null'));
  assert.ok(fa.includes('_lastTickGapBlocks: null') && fa.includes('_lastTickGapSec: null'));
  const fb = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
  assert.ok(fb.includes('tailBuyBnb4s: factorResults.tailBuyBnb4s ?? null') && fb.includes('tailBuyBnb6s: factorResults.tailBuyBnb6s ?? null'));
  assert.ok(fb.includes('prevTickGapBlocks: factorResults.prevTickGapBlocks ?? null') && fb.includes('prevTickGapSec: factorResults.prevTickGapSec ?? null'));
});

console.log('D. 真 FA 端到端（案源帧复现 / 窗口与空窗口径 / 两阶段 defer 恰计一次）');
const T0 = Date.parse('2026-12-16T12:15:55Z');
const CASE_ADDR = '0xcase358';
const FIRE_MS = Date.parse('2026-12-16T12:16:04.300Z');
// 案源 幸运小羊 16 笔 tick（block_number, 距 T0 秒, logIndex, 方向, bnb）
const CASE_ROWS = [
  [139679659, 0, 47, 'buy', 0.09976002955221631], [139679659, 0, 72, 'buy', 0.29625625623596963],
  [139679663, 1, 26, 'buy', 0.14473407276765643], [139679663, 1, 56, 'buy', 0.19859386005076432],
  [139679663, 1, 86, 'buy', 0.14321357872814505], [139679663, 1, 116, 'buy', 0.18282663670784619],
  [139679664, 2, 23, 'buy', 0.37999293439582876], [139679664, 2, 53, 'buy', 0.3799165443184227],
  [139679665, 2, 68, 'buy', 0.24545324437987062], [139679665, 2, 164, 'buy', 0.049327799631612705],
  [139679666, 3, 35, 'buy', 0.04932651190727927],
  [139679667, 3, 23, 'buy', 0.1972931713942288],
  [139679668, 4, 32, 'buy', 0.04935574115474504], [139679668, 4, 71, 'buy', 0.04935564533671819],
  [139679670, 5, 276, 'buy', 0.004624523299347448],
  [139679679, 9, 301, 'sell', 0.1546256874324579],
];
const mkCaseTick = (addr, [blk, tsSec, li, type, amt]) => ({
  token_address: addr, trade_type: type, trader_address: 'w' + li, sender_address: 'w' + li,
  price_bnb: 1e-8, price_usd: 1e-5, bnb_amount: amt, token_amount: amt / 1e-8,
  block_number: blk, timestamp: T0 + tsSec * 1000, tx_hash: '0xt' + li, log_index: li,
});
function feedCase(deferMode) {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(CASE_ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: '幸运小羊', creatorAddress: null });
  for (const r of CASE_ROWS) {
    const t = mkCaseTick(CASE_ADDR, r);
    if (!deferMode) fa.processTick(t, { emitFactors: false });
    else { fa.processTick(t, { emitFactors: false, deferWallet: true }); fa.applyWalletTick(t, { emitFactors: false }); }
  }
  return fa;
}
check('D1 案源端到端：真 FA 重放 16 笔 tick → fire 帧（now=12:16:04.300 亚秒）tailBuyBnb6s=0.1033 / tailBuyBnb4s=0 / prevTickGapBlocks=9 / prevTickGapSec=4 / maxTickGapSec=4 / blockGapLe1Pct16=80 → 本臂命中并经真门层拒', () => {
  const fa = feedCase(false);
  const tf = fa.buildFactorMap(CASE_ADDR, FIRE_MS);
  assert.strictEqual(parseFloat(tf.tokenAgeSec.toFixed(2)), 9.3);
  assert.strictEqual(tf.tailBuyBnb6s, 0.1033, '近 6s 买单 = 12:15:59 两笔 0.0493 + 12:16:00 一笔 0.0046');
  assert.strictEqual(tf.tailBuyBnb4s, 0, 'now=04.300 时 4s 窗下界 00.300 已排除 12:16:00 整秒那笔 0.0046');
  assert.strictEqual(tf.prevTickGapBlocks, 9, '670→679 块差 9 = 空 8 块');
  assert.strictEqual(tf.prevTickGapSec, 4, '12:16:00→12:16:04 秒差 4');
  assert.strictEqual(tf.maxTickGapSec, 4);
  assert.strictEqual(tf.blockGapLe1Pct16, 80, '现行判据 tick 级读数卡线（64 项同块 0 间隔稀释）');
  assert.strictEqual(arm(tf).hit, true);
  const r = viaReg(pol(MM_ID), tf);
  assert.deepStrictEqual([r.pass, r.reason, r.arms], [false, ARM, [ARM, 'mm_low_block_liquidity', 'mm_holder_recent4_weak', 'mm_reg_effective_buyers_thin']]);
  assert.deepStrictEqual(triple(r), [true, true, true]);
  // 结果与两阶段 defer 喂食一致（恰计一次）
  const faD = feedCase(true);
  const tfD = faD.buildFactorMap(CASE_ADDR, FIRE_MS);
  for (const k of ['tailBuyBnb4s', 'tailBuyBnb6s', 'prevTickGapBlocks', 'prevTickGapSec', 'maxTickGapSec', 'blockGapLe1Pct16']) {
    assert.strictEqual(tfD[k], tf[k], `两阶段 defer 与直推读数一致：${k}`);
  }
});
check('D2 窗口边界与空窗口径真值表：tail 窗 [now-W, ∞) 含恰线、超线不计、只计买入；prevTickGap 同块 0 / 相邻块 1 / 空 k 块=k+1', () => {
  const A = '0xwin358';
  const B = Date.parse('2026-12-16T13:00:00Z');
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(A, { createdAtMs: B, totalSupply: 1e9, symbol: 'W', creatorAddress: null });
  const mk = (blk, tsMs, li, type, amt) => ({ token_address: A, trade_type: type, trader_address: 'w' + li, sender_address: 'w' + li,
    price_bnb: 1e-8, price_usd: 1e-5, bnb_amount: amt, token_amount: amt / 1e-8,
    block_number: blk, timestamp: tsMs, tx_hash: '0xt' + li, log_index: li });
  const NOW = B + 30000;
  const rows = [
    mk(100, NOW - 6001, 1, 'buy', 5),      // 6s 窗外 1ms → 不计
    mk(101, NOW - 6000, 2, 'buy', 0.4),    // 恰线 → 计入 tail6（不计 tail4）
    mk(102, NOW - 4000, 3, 'buy', 0.5),    // 恰线 → 计入 tail4 与 tail6
    mk(102, NOW - 5000, 4, 'sell', 9),     // 同块（块差 0）、卖单不计买单额
    mk(105, NOW - 1000, 5, 'buy', 0.1),    // 块差 3
    mk(105, NOW - 1000, 6, 'buy', 0.05),   // 同一块内第二笔：tail 计入；prevTickGapBlocks=0
  ];
  for (const r of rows) fa.processTick(r, { emitFactors: false });
  const tf = fa.buildFactorMap(A, NOW);
  assert.strictEqual(tf.tailBuyBnb6s, 1.05, '0.4+0.5+0.1+0.05（窗外 5 与卖 9 不计）');
  assert.strictEqual(tf.tailBuyBnb4s, 0.65, '0.5+0.1+0.05');
  assert.strictEqual(tf.prevTickGapBlocks, 0, '同块第二笔 = 0');
  assert.strictEqual(tf.prevTickGapSec, 0, '同秒 = 0');
  // 空块：块 105 → 114 差 9（空 8 块）
  fa.processTick(mk(114, NOW + 1000, 7, 'buy', 0.1), { emitFactors: false });
  const tf2 = fa.buildFactorMap(A, NOW + 1000);
  assert.strictEqual(tf2.prevTickGapBlocks, 9);
  assert.strictEqual(tf2.prevTickGapSec, 2, 'NOW-1000 → NOW+1000 秒差 2');
  // 迟到乱序旧 tick（ts < 上一 tick）不得更新 prevTickGapSec（防假 gap）
  fa.processTick(mk(110, NOW - 3000, 8, 'buy', 0.1), { emitFactors: false });
  const tf3 = fa.buildFactorMap(A, NOW + 1000);
  assert.strictEqual(tf3.prevTickGapSec, 2, '乱序迟到不覆盖');
  assert.strictEqual(tf3.prevTickGapBlocks, 0, '乱序块号差钳 0（与 _blockGapRing 同口径）');
});
check('D3 首笔前缺证据：无上一笔 tick → prevTickGap* null（fail-closed 不冒充）；无 tick 无 state → null 守卫', () => {
  const A = '0xfirst358';
  const C = Date.parse('2026-12-16T14:00:00Z');
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(A, { createdAtMs: C, totalSupply: 1e9, symbol: 'F', creatorAddress: null });
  const tf0 = fa.buildFactorMap(A, C + 1000);
  assert.strictEqual(tf0.prevTickGapBlocks, null);
  assert.strictEqual(tf0.prevTickGapSec, null);
  fa.processTick({ token_address: A, trade_type: 'buy', trader_address: 'w1', sender_address: 'w1',
    price_bnb: 1e-8, price_usd: 1e-5, bnb_amount: 0.2, token_amount: 0.2 / 1e-8,
    block_number: 500, timestamp: C + 2000, tx_hash: '0xf1', log_index: 1 }, { emitFactors: false });
  const tf1 = fa.buildFactorMap(A, C + 2500);
  assert.strictEqual(tf1.prevTickGapBlocks, null, '首笔 tick 无前笔 → null');
  assert.strictEqual(tf1.prevTickGapSec, null);
  assert.strictEqual(tf1.tailBuyBnb6s, 0.2);
  assert.strictEqual(tf1.tailBuyBnb4s, 0.2);
});

console.log(`\n_test_mm_tail_quiet_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
