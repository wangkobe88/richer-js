#!/usr/bin/env node
'use strict';
// T313 续七：巨大购买块臂 mm_giant_buy_block（FP73）零 DB 零网络单测
// 案源 SAFUPILL 0x3c0e463c95e721df0bcc8267867dadab09287777（w2 实验 c45de7ca，做市首买 −0.0606 B）：
//   首笔后 1s 的同一区块里两笔大买单 1.9702B + 4.0000B（合计 5.9702B）把价格一口气拉 76%，
//   同块另两个钱包各三笔共六笔出货 3.7021B（原始 ticks 复核）→ 用户裁定「单块买额 >= 3 B，先干掉这种极端形态」。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const FA = require('../src/services/FourMemeFactorAggregator.js');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const GL = require('../src/trading-engine/core/gate-layer.js');
const { buildFactorValuesForTimeSeries } = require('../src/trading-engine/core/FactorBuilder.js');

const ARM = 'mm_giant_buy_block';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
function mkFA() {
  return new FA({ fourmemeWs: { maxTrackedTokens: 1000 }, maintainClassifierTracks: false }, null);
}
function tick(addr, { type = 'buy', blk, li = 1, ts, bnb = 0.2, w = '0xw1' } = {}) {
  return {
    token_address: addr, trade_type: type, trader_address: w, sender_address: w,
    price_bnb: 1e-8, bnb_amount: bnb, token_amount: bnb / 1e-8,
    block_number: blk, log_index: li, timestamp: ts, tx_hash: `0x${blk}_${li}`, platform: 'flap',
  };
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
const triple = (r, id) => { const row = r.gates.find((g) => g.id === id); return [row.hit, row.activated, row.blocked]; };

console.log('A. 纯函数真值表 armMmGiantBuyBlock');
check('A1 版本=FP75（本臂落地时 FP73；FP74=T313 续十 大单钱包出货臂、FP75=T313 续十三 前期买家已跑光臂在其后追加）/ 常量 3 + 注册三件（显式激活臂集第三位、门码、类别=组织性）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(FP.MM_GIANT_BUY_BLOCK_MIN_BNB, 3.2);
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-(85))[0], ARM, '显式激活臂集倒数第十一位（其后 FP83 mm_double_giant_block / FP74 mm_big_buyer_dumping / FP75 prior_buyers_gone / FP76 mm_pure_pair_share / FP77 两条点位形态臂 / FP78 steady_big_order / FP79 steady_low_density / FP80 mm_burst_then_dry / FP81 mm_holder_stall）');
});
check('A2 恰线边界（G3 线 3.2）：3.2 → 命中；3.19 → 不命中；旧线 3 → 不命中；案源 5.9702 → 命中；线附近最大 2.59 → 不命中', () => {
  assert.strictEqual(FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 3.2 }).hit, true);
  assert.strictEqual(FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 3.19 }).hit, false);
  assert.strictEqual(FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 3 }).hit, false);
  assert.strictEqual(FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 2.99 }).hit, false);
  assert.strictEqual(FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 5.9702 }).hit, true);
  assert.strictEqual(FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 2.59 }).hit, false);
});
check('A3 缺证据 fail-open：null / undefined / NaN / 字符串 / 无买入(0) → 不命中，读数如实 null', () => {
  for (const tf of [null, {}, { maxBlockBuyBnb: null }, { maxBlockBuyBnb: NaN }, { maxBlockBuyBnb: '5' }]) {
    const r = FP.armMmGiantBuyBlock(tf);
    assert.strictEqual(r.hit, false);
    assert.strictEqual(r.maxBlockBuyBnb, null);
  }
  const zero = FP.armMmGiantBuyBlock({ maxBlockBuyBnb: 0 });
  assert.strictEqual(zero.hit, false);
  assert.strictEqual(zero.maxBlockBuyBnb, 0, '0=有证据零值，读数保留');
});

console.log('B. FA 因子 maxBlockBuyBnb（真实 FA，逐 tick 喂）');
const A1 = '0x3c0e00000000000000000000000000000007777';
check('B1 ★★案源现场复刻（SAFUPILL blk+1：同块 买 1.9702 + 4.0000 + 卖 0.67×…）：maxBlockBuyBnb = 5.9702，卖出不计入', () => {
  const fa = mkFA();
  const t0 = 1700000000000;
  fa.registerToken(A1, { createdAtMs: t0, totalSupply: 1e9, symbol: 'SAFUPILL', platform: 'flap' });
  fa.processTick(tick(A1, { blk: 100, ts: t0 + 1000, bnb: 0.2, w: '0xdev', li: 1 }), { emitFactors: false });
  // blk 101：案源大块（逐笔金额转写自真实 ticks）
  fa.processTick(tick(A1, { blk: 101, li: 1, ts: t0 + 2000, bnb: 1.9702, w: '0xf715', tx: '0xa' }), { emitFactors: false });
  fa.processTick(tick(A1, { blk: 101, li: 2, ts: t0 + 2000, bnb: 4.0000, w: '0xf91a', tx: '0xb' }), { emitFactors: false });
  fa.processTick(tick(A1, { blk: 101, li: 3, ts: t0 + 2000, type: 'sell', bnb: 0.6686, w: '0xc87e', tx: '0xc' }), { emitFactors: false });
  fa.processTick(tick(A1, { blk: 101, li: 4, ts: t0 + 2000, type: 'sell', bnb: 0.7098, w: '0x3919', tx: '0xd' }), { emitFactors: false });
  const f = fa.buildFactorMap(A1, t0 + 2000);
  assert.ok(Math.abs(f.maxBlockBuyBnb - 5.9702) < 1e-9, `实际 ${f.maxBlockBuyBnb}`);
  // 事故现场反证：若把卖出也算进「块买额」，值会是 5.9702+1.3784 —— 本键只计买入
  assert.ok(f.maxBlockBuyBnb < 7, '卖出不得计入');
});
check('B2 单块内累计：同块 4 笔 0.8B 合计 3.2B → 命中；拆成相邻 4 块各 0.8B → 最大 0.8 不命中', () => {
  const t0 = 1700000000000;
  const faSame = mkFA(); const S = '0xaa0000000000000000000000000000000007777';
  faSame.registerToken(S, { createdAtMs: t0, totalSupply: 1e9, symbol: 'S', platform: 'flap' });
  for (let i = 0; i < 4; i++) faSame.processTick(tick(S, { blk: 100, li: i + 1, ts: t0 + 1000, bnb: 0.8 }), { emitFactors: false });
  assert.ok(Math.abs(faSame.buildFactorMap(S, t0 + 1000).maxBlockBuyBnb - 3.2) < 1e-9);
  const faSplit = mkFA(); const P = '0xbb0000000000000000000000000000000007777';
  faSplit.registerToken(P, { createdAtMs: t0, totalSupply: 1e9, symbol: 'P', platform: 'flap' });
  for (let i = 0; i < 4; i++) faSplit.processTick(tick(P, { blk: 100 + i, ts: t0 + 1000, bnb: 0.8 }), { emitFactors: false });
  assert.ok(Math.abs(faSplit.buildFactorMap(P, t0 + 1000).maxBlockBuyBnb - 0.8) < 1e-9);
});
check('B3 ★单调锁存：大块出现后即使它的条目被滑窗淘汰、又来一堆小块，值仍是历史最大，不回落', () => {
  const fa = mkFA(); const M = '0xcc0000000000000000000000000000000007777';
  const t0 = 1700000000000;
  fa.registerToken(M, { createdAtMs: t0, totalSupply: 1e9, symbol: 'M', platform: 'flap' });
  fa.processTick(tick(M, { blk: 100, ts: t0 + 1000, bnb: 3.5 }), { emitFactors: false });
  // 之后很久（> 捆绑窗）来许多小块
  for (let i = 0; i < 80; i++) fa.processTick(tick(M, { blk: 200 + i, ts: t0 + 1000 + (i + 1) * 30000, bnb: 0.05 }), { emitFactors: false });
  const v = fa.buildFactorMap(M, t0 + 1000 + 81 * 30000).maxBlockBuyBnb;
  assert.ok(Math.abs(v - 3.5) < 1e-9, `实际 ${v}`);
});
check('B4 乱序（defer 回推）序无关：同一批 tick 乱序喂，最大块买额与链上序相同', () => {
  const build = (order) => {
    const fa = mkFA(); const O = '0xdd0000000000000000000000000000000007777';
    const t0 = 1700000000000;
    fa.registerToken(O, { createdAtMs: t0, totalSupply: 1e9, symbol: 'O', platform: 'flap' });
    const rows = [
      { blk: 300, li: 1, bnb: 1.2 }, { blk: 300, li: 2, bnb: 2.1 }, { blk: 301, li: 1, bnb: 0.3 },
      { blk: 302, li: 1, bnb: 0.9 }, { blk: 302, li: 2, bnb: 2.5 }, { blk: 299, li: 1, bnb: 0.4 },
    ];
    for (const r of order(rows)) fa.processTick(tick(O, { ...r, ts: t0 + 1000 }), { emitFactors: false });
    return fa.buildFactorMap(O, t0 + 1000).maxBlockBuyBnb;
  };
  const chain = build((x) => [...x].sort((a, b) => a.blk - b.blk || a.li - b.li));
  const shuffled = build((x) => [x[4], x[0], x[2], x[5], x[1], x[3]]);
  assert.ok(Math.abs(chain - 3.4) < 1e-9, `链上序 ${chain}`);
  assert.ok(Math.abs(shuffled - chain) < 1e-9, `乱序 ${shuffled}`);
});
check('B5 无买入 → 0（有证据零值）；两阶段喂食（deferWallet）下值与直推相同（写点在价格段，不依赖钱包段）', () => {
  const t0 = 1700000000000;
  const fa0 = mkFA(); const Z = '0xee0000000000000000000000000000000007777';
  fa0.registerToken(Z, { createdAtMs: t0, totalSupply: 1e9, symbol: 'Z', platform: 'flap' });
  fa0.processTick(tick(Z, { blk: 100, type: 'sell', ts: t0 + 1000, bnb: 2 }), { emitFactors: false });
  assert.strictEqual(fa0.buildFactorMap(Z, t0 + 1000).maxBlockBuyBnb, 0);

  const mk = (defer) => {
    const fa = mkFA(); const D = defer ? '0xff1000000000000000000000000000000007777' : '0xff2000000000000000000000000000000007777';
    fa.registerToken(D, { createdAtMs: t0, totalSupply: 1e9, symbol: 'D', platform: 'flap' });
    const rows = [tick(D, { blk: 100, li: 1, ts: t0 + 1000, bnb: 1.6, w: '0xa1' }), tick(D, { blk: 100, li: 2, ts: t0 + 1000, bnb: 1.7, w: '0xa2' })];
    for (const r of rows) fa.processTick(r, { emitFactors: false, deferWallet: defer });
    if (defer) for (const r of [...rows].reverse()) fa.applyWalletTick(r);
    return fa.buildFactorMap(D, t0 + 1000).maxBlockBuyBnb;
  };
  assert.ok(Math.abs(mk(false) - 3.3) < 1e-9);
  assert.ok(Math.abs(mk(true) - 3.3) < 1e-9, '两阶段喂食恰计一次');
});

console.log('C. 显式激活约束 + 与做市双门联调');
const HIT = { maxBlockBuyBnb: 5.9702 };
check('C1 常规模式（无 armAllow）：只算展示 hit=true / activated=false / blocked=false；加不加本臂键，结论逐位不变', () => {
  const withKey = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT });
  assert.deepStrictEqual(triple(withKey, ARM), [true, false, false]);
  assert.ok(!withKey.arms.includes(ARM));
  // ★正确的「零行为变化」锁：常规模式下本臂命中与否不得改变 pass / reason / arms
  // （夹具在常规臂链下本来就被 pvp_no_big_participation 拒——不断言 pass=true，那测的是夹具不是本臂）
  const noKey = FP.evaluateFactorPreBuy(cleanSnapshot(), {});
  assert.deepStrictEqual([withKey.pass, withKey.reason, withKey.arms], [noKey.pass, noKey.reason, noKey.arms]);
});
check('C2 cheatOnly 不激活（显式激活臂不进常规臂链）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: HIT });
  assert.deepStrictEqual(triple(r, ARM), [true, false, false]);
  assert.strictEqual(r.pass, true);
});
check('C3 armed 模式（armAllow 含本臂）：命中 → 拒 reason=mm_giant_buy_block；线附近 2.59 → 放行；门行 hit/activated/blocked 全真', () => {
  const rHit = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  assert.strictEqual(rHit.pass, false);
  assert.strictEqual(rHit.reason, ARM);
  assert.deepStrictEqual(rHit.arms, [ARM]);
  assert.deepStrictEqual(triple(rHit, ARM), [true, true, true]);
  const rOk = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { maxBlockBuyBnb: 2.59 }, armAllow: [ARM] });
  assert.strictEqual(rOk.pass, true);
  assert.deepStrictEqual(triple(rOk, ARM), [false, true, false]);
});
check('C4 与做市卖压门 / 臭名钱包门同清单：链序=卖压门 → 臭名门 → 本臂；差集可撤', () => {
  const allow = ['mm_heavy_sell_pressure', 'mm_notorious_holder', ARM];
  const both = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: { ...HIT, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150, notoriousWalletCircPct: 15, notoriousWalletSupplyPct: 10 } });
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure', '领拒因=链序在前的臂');
  assert.deepStrictEqual(both.arms, allow);
  const only = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, trendFactors: HIT });
  assert.strictEqual(only.reason, ARM, '前两门未命中时本臂领拒');
  // 差集撤掉本臂 → 命中也只展示
  const ex = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: allow, armExempt: [ARM], trendFactors: HIT });
  assert.strictEqual(ex.pass, true);
  assert.deepStrictEqual(triple(ex, ARM), [true, false, false]);
});
check('C5 resolveGateActivation 透传：做市 policy 三臂清单原样进 fpActiveArms', () => {
  const act = GL.resolveGateActivation({ factorCheckArms: 'skip', factorCheckArmActivate: ['mm_heavy_sell_pressure', 'mm_notorious_holder', ARM], actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly' });
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, ['mm_heavy_sell_pressure', 'mm_notorious_holder', ARM]);
});

console.log('D. 门行展示 / 探针 / 透传 / 镜像');
check('D1 门行第三位=mm_giant_buy_block（FP74 起末位=大单钱包出货臂、FP75 起=前期买家已跑光臂；recent_buy_surge 之后）；label / 值保留两位小数 / 判据线含 >=3.2B 且写明口径 / 类别=组织性', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: HIT, armAllow: [ARM] });
  const ids = r.gates.map((g) => g.id);
  assert.strictEqual(ids[ids.length - (83)], 'mm_big_buyer_dumping');
  assert.strictEqual(ids[ids.length - (84)], 'mm_double_giant_block');
  assert.strictEqual(ids[ids.length - (85)], ARM);
  assert.strictEqual(ids[ids.length - (86)], 'mm_notorious_holder');
  assert.strictEqual(ids[ids.length - (82)], 'prior_buyers_gone');
  assert.strictEqual(ids[ids.length - (81)], 'mm_pure_pair_share');
  assert.strictEqual(ids[ids.length - (80)], 'mm_fast_block_pull');
  assert.strictEqual(ids[ids.length - (79)], 'mm_pulse_leg');
  assert.strictEqual(ids[ids.length - (78)], 'mm_burst_then_dry');
  assert.strictEqual(ids[ids.length - (77)], 'mm_holder_stall');
  assert.strictEqual(ids[ids.length - (74)], 'mm_multi_wallet_bundle');
  const row = r.gates.find((g) => g.id === ARM);
  assert.strictEqual(row.label, '组织性·巨大购买块');
  assert.ok(row.value.includes('5.97'), row.value);
  assert.ok(row.line.includes('>=3.2B') && row.line.includes('单个区块内的买入总额'), row.line);
  assert.strictEqual(row.category, 'organized');
});
check('D2 键缺席时门行读数如实「-」而非 0（不冒充有证据）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: [ARM] });
  const row = r.gates.find((g) => g.id === ARM);
  assert.strictEqual(row.hit, false);
  assert.ok(/最大单块买额\s*-/.test(row.value) || row.value.includes('最大单块买额-'), row.value);
});
check('D3 getFactorKeys 探针含 maxBlockBuyBnb / FactorBuilder 透传 / ConditionEvaluator 可用于条件串', () => {
  const { ConditionEvaluator } = require('../src/strategies/ConditionEvaluator.js');
  const keys = mkFA().getFactorKeys();
  assert.ok(keys.has('maxBlockBuyBnb'));
  assert.strictEqual(buildFactorValuesForTimeSeries({ maxBlockBuyBnb: 5.9702 }).maxBlockBuyBnb, 5.9702);
  assert.strictEqual(buildFactorValuesForTimeSeries({}).maxBlockBuyBnb, null);
  const ev = new ConditionEvaluator();
  const cond = 'maxBlockBuyBnb >= 3';
  assert.strictEqual(ev.validateCondition(cond, keys).valid, true);
  assert.strictEqual(ev.evaluate(cond, { maxBlockBuyBnb: 3 }), true);
  assert.strictEqual(ev.evaluate(cond, { maxBlockBuyBnb: null }), false, 'null 裸比较恒假=fail-open 方向（不命中）');
});
check('D4 信号页类别镜像对锁 + 接线源码锁', () => {
  const js = fs.readFileSync(path.join(__dirname, '..', 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_giant_buy_block:\s*'organized'/.test(js));
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(src.includes('...mmGiantBuyBlockCode, ...mmDoubleGiantBlockCode, ...mmBigBuyerDumpingCode, ...priorBuyersGoneCode, ...mmPurePairShareCode, ...mmFastBlockPullCode, ...mmPulseLegCode, ...mmBurstThenDryCode, ...mmHolderStallCode, ...highHoldPeakDryCode, ...highHoldLongGapCode, ...mmMultiWalletBundleCode, ...highHoldChg60BandCode, ...mmExactRoundtripCode, ...mmBigBlockBuyCode, ...highHoldMean180PremiumCode, ...mmFirstBlockPumpFadeCode, ...mmFamousHeavyCode, ...highHoldMachineNetBuyCode, ...mmEarlyHighAthCode, ...mmEarlyLowExactSellCode, ...marketNewbornHotCode, ...highHoldThinRoundtripCode, ...highHoldThinTurnoverCode, ...highHoldMa60DeepFallCode, ...highHoldNearPeakHighCapCode, ...highHoldHolderShrinkCode, ...mmThinMainBlocksCode, ...mmTailQuietCode, ...mmLowBlockLiquidityCode, ...mmMicroBundleStreakCode, ...mmFirstBlockSmallBundleCode, ...mmUniformBuyAmountCode, ...mmDevPartialSellCode, ...mmNoBuyerAfterFirstWaveCode, ...mmRecentBlockRiseCode, ...mmPostPeakDryCode, ...mmFirstBigBuyBlocksCode, ...mmFirstBigBuyStaleCode, ...mmLaunchBreakBigAgeCode, ...mmHolderRecent4NoGrowthCode, ...mmHolderFastDrawdownReboundCode, ...highHoldGap90Code, ...highHoldLaunchMcapDumpCode, ...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'), 'onlyHits 接线');
  assert.ok(src.includes('mmGiantBuyBlock, mmDoubleGiantBlock, mmBigBuyerDumping') && src.includes('mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'), 'buildFactorGates 接线');
  assert.ok(src.includes("const mmGiantBuyBlock = evalArm('mm_giant_buy_block', () => armMmGiantBuyBlock(opts.trendFactors || null));"), '臂读 fire 因子表');
  const faSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(faSrc.includes('state._maxBlockBuyBnb = _curBnbB;'), 'FA 写点（top1/top2 块号去重）');
  assert.ok(faSrc.includes('maxBlockBuyBnb: state._maxBlockBuyBnb > 0'), 'FA 读点');
});

console.log(`_test_mm_giant_buy_block_arm: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
