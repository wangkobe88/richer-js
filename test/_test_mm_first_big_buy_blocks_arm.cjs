#!/usr/bin/env node
'use strict';
// T402 续四：首个较大买入块锚定因子 + 做市买点帧门 mm_first_big_buy_blocks（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 新键析取式：tradedBlkCountSinceFirstBigBuy05 < 5 OR tradedBlkCountSinceFirstBigBuy08 < 5
//   （首个大买入块 = 块买入额 ≥0.5 / 0.8 BNB 的首个块；自该块起有交易块数不足 5 → 拒；键缺席/非有限数 fail-open）
// 静态依据：T400 五窗 mm_early_confirm（age>=4 ∧ actTotalBnb>=2.1）189 回合，任一 <5 命中 43 回合（胜 27.9% /
//   ROI +2.7%）→ 保留 146 回合胜 38.4% / ROI 17.9%（基线 36.0% / 14.4%）；0.5 单独移除 25 回合 ROI +1.4%、
//   0.8 单独移除 34 回合 ROI +3.0%，两阈值方向一致。激活方=仅 mm_early_confirm。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FB = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_first_big_buy_blocks';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
const K05 = 'tradedBlkCountSinceFirstBigBuy05';
const K08 = 'tradedBlkCountSinceFirstBigBuy08';
const LINE = 5;
const ALL_NEW_KEYS = [
  'tokenAgeSecSinceFirstBigBuy05', 'tradedBlkCountSinceFirstBigBuy05', 'tradesPerSecSinceFirstBigBuy05',
  'minMaxBlockSpanSinceFirstBigBuy05', 'launchToFirstBigBuy05Sec', 'buyVolumeBnbSinceFirstBigBuy05',
  'tokenAgeSecSinceFirstBigBuy08', 'tradedBlkCountSinceFirstBigBuy08', 'tradesPerSecSinceFirstBigBuy08',
  'minMaxBlockSpanSinceFirstBigBuy08', 'launchToFirstBigBuy08Sec', 'buyVolumeBnbSinceFirstBigBuy08',
];
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmFirstBigBuyBlocks;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const EARLY_POLICY = () => pol(EARLY_ID).factorCheckArmActivate;
const row = (r, id = ARM) => r.gates.find((g) => g.id === id);
const triple = (r, id = ARM) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2994 }], buyDerived: {}, cheatDerived: {} });
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), {
  armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf,
});
const viaArm = (tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM], trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP140 / PT280；常量 5；注册：显式激活臂集末位、门码 [本臂]、类别=活跃度流动性', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT, LINE);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(48))[0], ARM, '显式激活臂集末位');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-(48))[0], ARM, '门码表末位');
  assert.strictEqual(FP.factorGateCategory(ARM), 'liquidity');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'liquidity');
});
check('A2 真值表：任一阈值块数 <5 命中；恰线 5 不命中；只看各自阈值（05=4 或 08=4 均命中，双 5 放行）', () => {
  assert.deepStrictEqual(arm({ [K05]: 4 }), { hit: true, [K05]: 4, [K08]: null });
  assert.deepStrictEqual(arm({ [K08]: 4 }), { hit: true, [K05]: null, [K08]: 4 });
  assert.strictEqual(arm({ [K05]: 5, [K08]: 4 }).hit, true);
  assert.strictEqual(arm({ [K05]: 4, [K08]: 5 }).hit, true);
  assert.strictEqual(arm({ [K05]: 4.999, [K08]: 4.999 }).hit, true);
  assert.strictEqual(arm({ [K05]: 5, [K08]: 5 }).hit, false);
  assert.strictEqual(arm({ [K05]: 10, [K08]: 8 }).hit, false);
  assert.deepStrictEqual(arm({ [K05]: 5, [K08]: 5 }), { hit: false, [K05]: 5, [K08]: 5 });
  // 0 是有效数值读数（有证据零值）
  assert.deepStrictEqual(arm({ [K05]: 0, [K08]: 0 }), { hit: true, [K05]: 0, [K08]: 0 });
});
check('A3 键缺席 / null / 非有限数 / 字符串各自 fail-open（读数 null），互不拖累另一阈值', () => {
  for (const tf of [null, undefined, {}, { [K05]: null, [K08]: null }]) {
    assert.deepStrictEqual(arm(tf), { hit: false, [K05]: null, [K08]: null });
  }
  for (const bad of [NaN, Infinity, -Infinity, '4', true, {}]) {
    assert.deepStrictEqual(arm({ [K05]: bad, [K08]: bad }), { hit: false, [K05]: null, [K08]: null });
  }
  assert.deepStrictEqual(arm({ [K05]: 4, [K08]: '4' }), { hit: true, [K05]: 4, [K08]: null });
  assert.deepStrictEqual(arm({ [K05]: NaN, [K08]: 4 }), { hit: true, [K05]: null, [K08]: 4 });
});

console.log('B. 激活面 / 门层分派');
check('B1 激活面=仅 mm_early_confirm（早买待确认清单末位本臂，续三 mm_post_peak_dry 倒数第二）；其它类型一律不激活', () => {
  const on = PTR.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(ARM)).map((t) => t.id);
  assert.deepStrictEqual(on, [EARLY_ID], 'PT322：卖点早买空 FP 臂不激活本臂');
  assert.deepStrictEqual(pol('mm_early_sellpoint_block').factorCheckArmActivate, []);
  assert.strictEqual(EARLY_POLICY().length, 34);
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 18], ARM, '早买待确认清单倒数第三');
  assert.strictEqual(EARLY_POLICY()[EARLY_POLICY().length - 19], 'mm_post_peak_dry', '倒数第四=续三峰后流动性枯竭');
  assert.ok(!pol(MM_ID).factorCheckArmActivate.includes(ARM), '普通做市币不激活');
  assert.ok(!pol('market_maker_late_pit').factorCheckArmActivate.includes(ARM), '后段做市不激活');
  assert.ok(!pol('market_maker_rhythm_pit').factorCheckArmActivate.includes(ARM), '强势做市不激活');
  assert.ok(!FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM), '不在确认帧补门跳过集');
});
check('B2 真门层分派（早买待确认真 policy）：任一 <5 → 拒 factor_gate_mm_first_big_buy_blocks、三元组全真；双 5 / 键缺席 → 过 [未命中, 激活, 不拦]', () => {
  for (const tf of [{ [K05]: 4, [K08]: 4 }, { [K05]: 5, [K08]: 4 }, { [K05]: 4, [K08]: 5 }]) {
    const hit = viaReg(pol(EARLY_ID), tf);
    assert.strictEqual(hit.pass, false, JSON.stringify(tf));
    assert.strictEqual(hit.reason, ARM);
    assert.deepStrictEqual(triple(hit), [true, true, true]);
  }
  for (const tf of [{ [K05]: 5, [K08]: 5 }, { [K05]: 6, [K08]: 7 }, {}, { [K05]: null, [K08]: null }]) {
    const r = viaReg(pol(EARLY_ID), tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.ok(!r.arms.includes(ARM));
    assert.deepStrictEqual(triple(r), [false, true, false]);
  }
});
check('B3 普通做市币真 policy 不激活本臂：命中帧只展示不拦（pass=true、arms 不含、三元组 [hit, 未激活, 不拦]）', () => {
  const r = viaReg(pol(MM_ID), { [K05]: 4, [K08]: 4 });
  assert.strictEqual(r.pass, true);
  assert.ok(!r.arms.includes(ARM));
  assert.deepStrictEqual(triple(r), [true, false, false]);
});

console.log('C. 门行展示 / 镜像 / 接线源码锁');
check('C1 门行 label / value / line / 类别；键缺席值如实「—」', () => {
  const r = viaReg(pol(EARLY_ID), { [K05]: 4, [K08]: null });
  const g = row(r);
  assert.strictEqual(g.label, '活跃度·首个大买入块后有交易块数不足');
  assert.ok(g.value.includes('0.5B块起块数 4') && g.value.includes('0.8B块起块数 —'), g.value);
  assert.ok(g.line.includes('tradedBlkCountSinceFirstBigBuy05 < 5') && g.line.includes('tradedBlkCountSinceFirstBigBuy08 < 5'), g.line);
  assert.ok(g.line.includes('0.5 / 0.8 BNB') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.category, 'liquidity');
  assert.strictEqual(g.source, 'gate');
  const none = viaReg(pol(EARLY_ID), {});
  assert.strictEqual(row(none).value, '0.5B块起块数 —｜0.8B块起块数 —');
});
check('C2 信号页镜像 + 模板版本 ≥488 + 源码锁（版本/常量/臂函数/门行/onlyHits/buildFactorGates/导出/注册表/FactorBuilder）', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  const fb = fs.readFileSync(path.join(ROOT, 'src/trading-engine/core/FactorBuilder.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  assert.ok(fp.includes('const MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT = 5;'));
  assert.ok(fp.includes('function armMmFirstBigBuyBlocks(tf)'));
  assert.ok(fp.includes("id: 'mm_first_big_buy_blocks'"));
  assert.ok(fp.includes("const mmFirstBigBuyBlocksCode = mmFirstBigBuyBlocks.hit ? ['mm_first_big_buy_blocks'] : [];"));
  assert.ok(fp.includes('...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmPostPeakDry, mmFirstBigBuyBlocks, mmFirstBigBuyStale, mmLaunchBreakBigAge, mmHolderRecent4NoGrowth, mmHolderFastDrawdownRebound, highHoldGap90, highHoldLaunchMcapDump, mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_FIRST_BIG_BUY_BLOCKS_MIN_COUNT, armMmFirstBigBuyBlocks,'));
  assert.ok(rsrc.includes("const POINT_TYPE_VERSION = 'PT323';"));
  assert.ok(rsrc.includes("'mm_post_peak_dry', 'mm_first_big_buy_blocks', 'mm_first_big_buy_stale', 'mm_launch_break_big_age', 'mm_holder_recent4_no_growth', 'mm_holder_fast_drawdown_rebound', 'mm_early_real_holders_thin', 'mm_early_wave_crowd', 'mm_early_first_block_pump', 'mm_early_weak_momentum', 'mm_early_never_dipped_floor', 'mm_early_low_block_net_buy', 'mm_early_holders_crowded', 'mm_early_post_peak_liq_high', 'mm_early_block_liq_uniform', 'mm_early_age_since_first_big_buy_recent', 'mm_early_same_wallet_roundtrip', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'],"), '注册表早买清单末位');  assert.ok(/mm_first_big_buy_blocks:\s*'liquidity'/.test(js));
  const v = Number(/experiment_signals\.js\?v=(\d+)/.exec(html)[1]);
  assert.ok(v >= 491, `模板版本 ${v}`);
  for (const k of ALL_NEW_KEYS) assert.ok(fb.includes(`${k}: factorResults.${k} ?? null`), `FactorBuilder 透传 ${k}`);
});
check('C3 FA 新键 12 枚在 getFactorKeys 探针中（两套 0.5 / 0.8 各自 6 键）', () => {
  const fa = new FA({});
  const keys = new Set(fa.getFactorKeys());
  for (const k of ALL_NEW_KEYS) assert.ok(keys.has(k), `探针缺 ${k}`);
});

console.log('D. 真 FA 端到端（两套因子口径 / 边界 / defer 乱序 / 真 policy）');
const T0 = 1797600000000, ADDR = '0xfbb0000000000000000000000000000000000001';
function mkTick(sec, blk, li, type, bnb, price, sender) {
  return {
    token_address: ADDR, trade_type: type, trader_address: sender, sender_address: sender,
    price_bnb: price, bnb_amount: bnb, token_amount: bnb / price,
    block_number: blk, log_index: li, timestamp: T0 + sec * 1000,
    tx_hash: `0x${blk}_${li}`, platform: 'fourmeme',
  };
}
function mkFA() {
  const fa = new FA({}, { info() {}, warn() {}, error() {} });
  fa.registerToken(ADDR, { createdAtMs: T0, totalSupply: 1e9, symbol: 'FBB', platform: 'fourmeme' });
  return fa;
}
function pick(f) { const o = {}; for (const k of ALL_NEW_KEYS) o[k] = f[k]; return o; }
function feedDirect(ticks, nowSec) {
  const fa = mkFA();
  for (const t of ticks) fa.processTick(t, {});
  return fa.buildFactorMap(ADDR, T0 + nowSec * 1000);
}
const SCEN = [
  mkTick(0, 100, 1, 'buy', 0.1, 1.0e-8, '0xa'),
  mkTick(1, 101, 1, 'buy', 0.2, 1.1e-8, '0xa'),
  mkTick(2, 102, 1, 'buy', 0.3, 1.2e-8, '0xa'),
  mkTick(2, 102, 2, 'buy', 0.25, 1.25e-8, '0xb'), // 块 102 合计 0.55 → 05 首大买入块
  mkTick(3, 103, 1, 'buy', 0.8, 1.3e-8, '0xc'),   // 块 103 合计 0.8 → 08 首大买入块
  mkTick(4, 104, 1, 'sell', 0.2, 1.28e-8, '0xb'), // 卖不计买入额但计入有交易块
  mkTick(5, 105, 1, 'buy', 0.1, 1.4e-8, '0xd'),
];
check('D1 两套 0.5 / 0.8 读数：首大买入块=块买入额首次 ≥ 阈值（块内多笔合计）；年龄/块数/笔速/跨度/延迟/同期买入额', () => {
  const f = feedDirect(SCEN, 10);
  assert.deepStrictEqual(pick(f), {
    tokenAgeSecSinceFirstBigBuy05: 8,
    tradedBlkCountSinceFirstBigBuy05: 4,
    tradesPerSecSinceFirstBigBuy05: 0.625,
    minMaxBlockSpanSinceFirstBigBuy05: 4,
    launchToFirstBigBuy05Sec: 2,
    buyVolumeBnbSinceFirstBigBuy05: 1.45,
    tokenAgeSecSinceFirstBigBuy08: 7,
    tradedBlkCountSinceFirstBigBuy08: 3,
    tradesPerSecSinceFirstBigBuy08: 0.429,
    minMaxBlockSpanSinceFirstBigBuy08: 2,
    launchToFirstBigBuy08Sec: 3,
    buyVolumeBnbSinceFirstBigBuy08: 0.9,
  });
  assert.strictEqual(arm(f).hit, true, '4<5 / 3<5 → 命中');
  const r = viaArm(f);
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(triple(r), [true, true, true]);
});
check('D2 阈值边界：块买入 0.4999 不算大买入（05/08 均 null）；恰 0.5 只触发 05 锚、08 仍 null', () => {
  const below = feedDirect([mkTick(0, 200, 1, 'buy', 0.4999, 1e-8, '0xa')], 5);
  assert.deepStrictEqual(pick(below), {
    tokenAgeSecSinceFirstBigBuy05: null, tradedBlkCountSinceFirstBigBuy05: null,
    tradesPerSecSinceFirstBigBuy05: null, minMaxBlockSpanSinceFirstBigBuy05: null,
    launchToFirstBigBuy05Sec: null, buyVolumeBnbSinceFirstBigBuy05: null,
    tokenAgeSecSinceFirstBigBuy08: null, tradedBlkCountSinceFirstBigBuy08: null,
    tradesPerSecSinceFirstBigBuy08: null, minMaxBlockSpanSinceFirstBigBuy08: null,
    launchToFirstBigBuy08Sec: null, buyVolumeBnbSinceFirstBigBuy08: null,
  });
  assert.strictEqual(arm(below).hit, false, '无大买入 → fail-open');
  const exact = feedDirect([
    mkTick(0, 200, 1, 'buy', 0.4999, 1e-8, '0xa'),
    mkTick(1, 201, 1, 'buy', 0.5, 1e-8, '0xb'),
  ], 5);
  assert.strictEqual(exact.tradedBlkCountSinceFirstBigBuy05, 1);
  assert.strictEqual(exact.tokenAgeSecSinceFirstBigBuy05, 4);
  assert.strictEqual(exact.launchToFirstBigBuy05Sec, 1);
  assert.strictEqual(exact.buyVolumeBnbSinceFirstBigBuy05, 0.5);
  assert.strictEqual(exact.minMaxBlockSpanSinceFirstBigBuy05, null, '自锚起仅 1 个块 → 跨度 null');
  assert.strictEqual(exact.tradedBlkCountSinceFirstBigBuy08, null);
  assert.strictEqual(exact.tokenAgeSecSinceFirstBigBuy08, null);
  assert.strictEqual(arm(exact).hit, true);
});
check('D3 0.8 边界：0.7999 不触发 08（≥0.5 故 05 锚仍在）；恰 0.8 触发 08 锚（05 锚仍取更早的 0.5 块）', () => {
  const below = feedDirect([
    mkTick(0, 210, 1, 'buy', 0.7999, 1e-8, '0xa'),
    mkTick(1, 211, 1, 'buy', 0.1, 1e-8, '0xb'),
  ], 5);
  assert.strictEqual(below.tradedBlkCountSinceFirstBigBuy05, 2, '05 锚=块 210（0.7999≥0.5）');
  assert.strictEqual(below.tokenAgeSecSinceFirstBigBuy05, 5);
  assert.strictEqual(below.tradedBlkCountSinceFirstBigBuy08, null, '块 210 买入 0.7999 <0.8 不算 08 大买入');
  assert.strictEqual(below.tokenAgeSecSinceFirstBigBuy08, null);
  assert.strictEqual(below.buyVolumeBnbSinceFirstBigBuy08, null);
  const exact = feedDirect([
    mkTick(0, 210, 1, 'buy', 0.7999, 1e-8, '0xa'),
    mkTick(1, 211, 1, 'buy', 0.1, 1e-8, '0xb'),
    mkTick(2, 212, 1, 'buy', 0.8, 1e-8, '0xc'),
    mkTick(3, 213, 1, 'buy', 0.1, 1e-8, '0xd'),
  ], 5);
  assert.strictEqual(exact.tradedBlkCountSinceFirstBigBuy05, 4, '05 锚=块 210');
  assert.strictEqual(exact.tradedBlkCountSinceFirstBigBuy08, 2, '08 锚=块 212（恰 0.8）');
  assert.strictEqual(exact.tokenAgeSecSinceFirstBigBuy08, 3);
  assert.strictEqual(exact.launchToFirstBigBuy08Sec, 2);
  assert.strictEqual(exact.buyVolumeBnbSinceFirstBigBuy08, 0.9);
});
check('D4 放行场景：自两锚起有交易块数均 ≥5 → arm 不命中 / 早买真 policy 放行', () => {
  const ticks = [mkTick(0, 100, 1, 'buy', 0.1, 1e-8, '0xa'), mkTick(1, 101, 1, 'buy', 0.1, 1e-8, '0xa'),
    mkTick(2, 102, 1, 'buy', 0.8, 1e-8, '0xb')];
  for (let i = 3; i <= 7; i++) ticks.push(mkTick(i, 100 + i, 1, 'buy', 0.05, 1e-8, '0xc'));
  const f = feedDirect(ticks, 10);
  assert.strictEqual(f.tradedBlkCountSinceFirstBigBuy05, 6);
  assert.strictEqual(f.tradedBlkCountSinceFirstBigBuy08, 6);
  assert.strictEqual(arm(f).hit, false);
  const r = viaArm(f);
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(triple(r), [false, true, false]);
});
check('D5 两阶段喂食 defer（价格段先到 / 钱包段逆序回推）：12 键读数 ≡ 直推（块买入额求和与 min 锚序无关）', () => {
  const direct = pick(feedDirect(SCEN, 10));
  const fa = mkFA();
  for (const t of SCEN) fa.processTick({ ...t, sender_address: null }, { deferWallet: true, emitFactors: false });
  for (const t of SCEN.slice().reverse()) fa.applyWalletTick(t, {});
  const viaDefer = pick(fa.buildFactorMap(ADDR, T0 + 10000));
  assert.deepStrictEqual(viaDefer, direct);
});
check('D6 FactorBuilder 时序快照透传：12 键原值保留；缺失键回落 null', () => {
  const f = feedDirect(SCEN, 10);
  const snap = FB.buildFactorValuesForTimeSeries(f);
  for (const k of ALL_NEW_KEYS) assert.strictEqual(snap[k], f[k], k);
  const empty = FB.buildFactorValuesForTimeSeries({});
  for (const k of ALL_NEW_KEYS) assert.strictEqual(empty[k], null, `空快照 ${k}`);
});

console.log(`\n_test_mm_first_big_buy_blocks_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
