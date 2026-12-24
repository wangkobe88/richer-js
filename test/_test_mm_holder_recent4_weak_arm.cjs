#!/usr/bin/env node
'use strict';
// T422：做市买点帧门·最近 4 块持有者上涨步数不足臂 mm_holder_recent4_weak（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 新键 holderTrendRecent4RiseCount < 2（A1 K5 3→2；最近 4 次块间变更中 holderCount 严格上涨步数 ≤1 → 拒；
//   不足 5 个块点（4 步）→ null fail-open；显式激活臂，仅普通做市币 market_maker_regular_pit 激活）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');
const FourMemeFactorAggregator = require('../src/services/FourMemeFactorAggregator.js');

const ARM = 'mm_holder_recent4_weak';
const MM_ID = 'market_maker_regular_pit';
const EARLY_ID = 'mm_early_confirm';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmHolderRecent4Weak;
const pol = (id) => PTR.POINT_TYPES.find((t) => t.id === id).policy;
const cleanSnapshot = () => ({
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
const row = (r) => r.gates.find((g) => g.id === ARM);
const triple = (r) => { const g = row(r); return [g.hit, g.activated, g.blocked]; };
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: policy.factorCheckArmActivate, armExempt: policy.factorCheckArmExempt, trendFactors: tf });

console.log('A. 纯函数真值表 + 版本与注册');
check('A1 版本 FP140 / PT280；常量 2；显式激活臂集/门码表/类别/确认帧跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(FP.MM_HOLDER_RECENT4_WEAK_MIN_RISES, 2);
  assert.strictEqual(typeof FP.armMmHolderRecent4Weak, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM));
  assert.strictEqual(FP.stripConfirmGateSkipArms({ factorCheckArms: 'skip', factorCheckArmActivate: [ARM] }).factorCheckArmActivate.length, 0);
});
check('A2 真值表：<=1 命中；>=2 放行；返回读数原样；null/缺席/非有限数 fail-open 读数 null', () => {
  assert.deepStrictEqual(arm({ holderTrendRecent4RiseCount: 0 }), { hit: true, holderTrendRecent4RiseCount: 0 });
  assert.deepStrictEqual(arm({ holderTrendRecent4RiseCount: 1 }), { hit: true, holderTrendRecent4RiseCount: 1 });
  assert.deepStrictEqual(arm({ holderTrendRecent4RiseCount: 2 }), { hit: false, holderTrendRecent4RiseCount: 2 });
  assert.deepStrictEqual(arm({ holderTrendRecent4RiseCount: 3 }), { hit: false, holderTrendRecent4RiseCount: 3 });
  assert.deepStrictEqual(arm({ holderTrendRecent4RiseCount: 4 }), { hit: false, holderTrendRecent4RiseCount: 4 });
  for (const bad of [null, undefined, NaN, Infinity, -Infinity, '2']) {
    assert.deepStrictEqual(arm({ holderTrendRecent4RiseCount: bad }), { hit: false, holderTrendRecent4RiseCount: null });
  }
  for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, holderTrendRecent4RiseCount: null });
});

console.log('B. FA 新键口径（真实聚合器逐块喂，直推与两阶段 defer 一致）');
const T0 = Date.parse('2026-12-19T00:00:00Z');
function feedSeries(seq, deferMode) {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  const addr = '0x' + (deferMode ? 'defer' : 'direct') + seq.length;
  fa.registerToken(addr, { createdAtMs: T0, totalSupply: 1e9, symbol: 'X', creatorAddress: null });
  let blk = 1000, li = 0;
  for (const arr of seq) {
    for (const [type, w] of arr) {
      li++;
      const t = { token_address: addr, trade_type: type, trader_address: w, sender_address: w, price_bnb: 1e-8, price_usd: 1e-5,
        bnb_amount: 0.01, token_amount: 1e6, block_number: blk, timestamp: T0 + blk * 450, tx_hash: '0xt' + li, log_index: li };
      if (!deferMode) fa.processTick(t, { emitFactors: false });
      else { fa.processTick(t, { emitFactors: false, deferWallet: true }); fa.applyWalletTick(t, { emitFactors: false }); }
    }
    blk++;
  }
  return fa.buildFactorMap(addr, T0 + blk * 450 + 10);
}
check('B1 全升 5 块 → riseCount=4（放行）；含 2 个非升步 → 2（放行，新线 <2）；仅 1 个升步 → 1（命中）', () => {
  const up = feedSeries([[['buy', 'w0']], [['buy', 'w1']], [['buy', 'w2']], [['buy', 'w3']], [['buy', 'w4']]], false);
  assert.strictEqual(up.holderTrendDataPoints, 5);
  assert.strictEqual(up.holderTrendRecent4RiseCount, 4);
  assert.strictEqual(arm(up).hit, false);
  const flat2 = feedSeries([[['buy', 'w0'], ['buy', 'w1']], [['buy', 'w2']], [['buy', 'w3'], ['sell', 'w0']], [['buy', 'w4'], ['sell', 'w1']], [['buy', 'w5']]], false);
  assert.strictEqual(flat2.holderTrendDataPoints, 5);
  assert.strictEqual(flat2.holderTrendRiseRatio, 0.5);
  assert.strictEqual(flat2.holderTrendRecent4RiseCount, 2);
  assert.strictEqual(arm(flat2).hit, false);
  const one = feedSeries([[['buy', 'w0']], [['buy', 'w1'], ['sell', 'w0']], [['buy', 'w2'], ['sell', 'w1']], [['buy', 'w3'], ['sell', 'w2']], [['buy', 'w4']]], false);
  assert.strictEqual(one.holderTrendRecent4RiseCount, 1);
  assert.strictEqual(arm(one).hit, true);
});
check('B2 不足 5 个块点 → null fail-open；恰 5 个块点才算最近 4 步', () => {
  const short = feedSeries([[['buy', 'w0']], [['buy', 'w1']], [['buy', 'w2']], [['buy', 'w3']]], false);
  assert.strictEqual(short.holderTrendDataPoints, 4);
  assert.strictEqual(short.holderTrendRecent4RiseCount, null);
  assert.strictEqual(arm(short).hit, false);
});
check('B3 两阶段 defer（价格段+钱包段）读数与直推一致', () => {
  const seq = [[['buy', 'w0'], ['buy', 'w1']], [['buy', 'w2']], [['buy', 'w3'], ['sell', 'w0']], [['buy', 'w4'], ['sell', 'w1']], [['buy', 'w5']]];
  const d = feedSeries(seq, false), def = feedSeries(seq, true);
  assert.strictEqual(def.holderTrendRecent4RiseCount, d.holderTrendRecent4RiseCount);
  assert.strictEqual(def.holderTrendRiseRatio, d.holderTrendRiseRatio);
  assert.strictEqual(def.holderTrendRecent4RiseCount, 2);
});
check('B4 键在 getFactorKeys 探针；FactorBuilder 序列快照与可用因子白名单均接线', () => {
  const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
  assert.ok(new Set(fa.getFactorKeys()).has('holderTrendRecent4RiseCount'));
  const fb = fs.readFileSync(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'), 'utf8');
  assert.ok(fb.includes('holderTrendRecent4RiseCount: factorResults.holderTrendRecent4RiseCount ?? null'));
  assert.ok(fb.includes("'holderTrendRiseRatio', 'holderTrendRecent4RiseCount', 'holderTrendSlope'"));
});

console.log('C. 注册与激活面');
check('C1 仅普通做市币激活（末位）；早买确认/强势/低位/后段做市不激活；condition 触发层不引用新键', () => {
  assert.strictEqual(pol(MM_ID).factorCheckArmActivate.slice(-6)[0], ARM);
  assert.strictEqual(pol(MM_ID).factorCheckArmActivate.length, 26);
  assert.strictEqual(pol(MM_ID).factorCheckArmActivate.filter((a) => a === ARM).length, 1);
  for (const id of ['mm_early_confirm', 'market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_late_pit']) {
    assert.ok(!(pol(id).factorCheckArmActivate || []).includes(ARM), `${id} 不应激活`);
  }
  const reg = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.ok(!reg.condition.includes('holderTrendRecent4RiseCount'));
});
check('C2 前端镜像与模板版本', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_holder_recent4_weak:\s*'participation'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 494, `模板版本 ${v}`);
});

console.log('D. 真门层分派（普通做市币 policy）');
check('D1 读数 2 → 拒 reason=mm_holder_recent4_weak；3/4/缺席/null → 放行；未激活时只展示不拦', () => {
  const r2 = viaReg(pol(MM_ID), { holderTrendRecent4RiseCount: 1 });
  assert.deepStrictEqual([r2.pass, r2.reason, r2.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(r2), [true, true, true]);
  const r3 = viaReg(pol(MM_ID), { holderTrendRecent4RiseCount: 2 });
  assert.deepStrictEqual([r3.pass, r3.reason], [true, null]);
  assert.deepStrictEqual(triple(r3), [false, true, false]);
  for (const tf of [{ holderTrendRecent4RiseCount: 2 }, { holderTrendRecent4RiseCount: 3 }, { holderTrendRecent4RiseCount: 4 }, { holderTrendRecent4RiseCount: null }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
  const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['mm_holder_stall'], trendFactors: { holderTrendRecent4RiseCount: 1 } });
  assert.deepStrictEqual([off.pass, off.reason], [true, null]);
  assert.deepStrictEqual(triple(off), [true, false, false]);
  const cheatOnly = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { holderTrendRecent4RiseCount: 1 } });
  assert.deepStrictEqual([cheatOnly.pass, cheatOnly.reason], [true, null]);
});
check('D2 门行 label / value / line / category；缺席值如实「—」', () => {
  const r = viaReg(pol(MM_ID), { holderTrendRecent4RiseCount: 2 });
  const g = row(r);
  assert.strictEqual(g.label, '参与结构·最近4块持有者上涨步数不足');
  assert.strictEqual(g.value, '最近4块上涨步数 2/4');
  assert.ok(g.line.includes('holderTrendRecent4RiseCount < 2'));
  assert.strictEqual(g.category, 'participation');
  const miss = viaReg(pol(MM_ID), {});
  assert.ok(row(miss).value.includes('—'));
  assert.strictEqual(row(miss).hit, false);
});
check('D3 链序末位：更前臂同命中时领拒因=更前臂，本臂仍计入拦截集', () => {
  const r = viaReg(pol(MM_ID), { holderTrendRecent4RiseCount: 1, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150 });
  assert.strictEqual(r.reason, 'mm_heavy_sell_pressure');
  assert.ok(r.arms.includes(ARM));
});

console.log('E. 接线源码锁');
check('E1 因子门源码：臂函数 / 评估调用 / onlyHits / buildFactorGates / 门行 / 导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP184';") && fp.includes('T422'));
  assert.ok(fp.includes('function armMmHolderRecent4Weak(tf)'));
  assert.ok(fp.includes("const mmHolderRecent4Weak = evalArm('mm_holder_recent4_weak', () => armMmHolderRecent4Weak(opts.trendFactors || null));"));
  assert.ok(fp.includes('...mmHolderRecent4WeakCode, ...mmTop2BundleHoldLowCode, ...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmHolderRecent4Weak, mmTop2BundleHoldLow, mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'mm_holder_recent4_weak', label: '参与结构·最近4块持有者上涨步数不足',"));
  assert.ok(fp.includes("mm_holder_recent4_weak: ['mm_holder_recent4_weak'],"));
  assert.ok(fp.includes("mm_holder_recent4_weak: 'participation'"));
  assert.ok(fp.includes('MM_HOLDER_RECENT4_WEAK_MIN_RISES, armMmHolderRecent4Weak,'));
  const fa = fs.readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
  assert.ok(fa.includes("'holderTrendSlopeExSniper', 'holderTrendRecent4RiseCount'"));
  assert.ok(fa.includes('if (holderCounts.length >= 5) {'));
  assert.ok(fa.includes('factors.holderTrendRecent4RiseCount = recent4Rise;'));
  assert.ok(fa.includes('factors.holderTrendRecent4RiseCount = null;'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT334';/.test(rsrc) && /T422/.test(rsrc));
  assert.ok(rsrc.includes("'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom', 'mm_reg_chase_5s_high'],"));});

console.log(`\n_test_mm_holder_recent4_weak_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
