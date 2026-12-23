#!/usr/bin/env node
'use strict';
// T424：做市买点帧门·买前机器钱包净买入过重臂 mm_machine_net_buy_heavy（FP140 / PT280）零 DB 零网络单测
// 判据 = FA 既有键 machineNetBuy180 >= 0.45（买前 180s 机器钱包静态名单净买入 BNB，买 + 卖 −）→ 拒；
//   键缺席 / 非有限数 fail-open；显式激活臂，仅 market_maker_regular_pit 激活。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require('../src/market-analysis/factor-pre-buy-check.js');
const PTR = require('../src/market-analysis/point-type-router.js');

const ARM = 'mm_machine_net_buy_heavy';
const MM_ID = 'market_maker_regular_pit';
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const arm = FP.armMmMachineNetBuyHeavy;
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
check('A1 版本 FP140 / PT280；常量 0.45；显式激活臂集/门码表/类别/确认帧跳过', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  assert.strictEqual(FP.MM_MACHINE_NET_BUY_HEAVY_MIN_BNB, 0.45);
  assert.strictEqual(typeof FP.armMmMachineNetBuyHeavy, 'function');
  assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(ARM));
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(FP.factorGateCategory(ARM), 'organized');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'organized');
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM));
  assert.strictEqual(FP.stripConfirmGateSkipArms({ factorCheckArms: 'skip', factorCheckArmActivate: [ARM] }).factorCheckArmActivate.length, 0);
});
check('A2 真值表：恰线 0.45 命中；0.4499 放行；负值/零放行；缺席/非有限数 fail-open 读数 null', () => {
  assert.deepStrictEqual(arm({ machineNetBuy180: 0.45 }), { hit: true, machineNetBuy180: 0.45 });
  assert.deepStrictEqual(arm({ machineNetBuy180: 0.451 }), { hit: true, machineNetBuy180: 0.451 });
  assert.deepStrictEqual(arm({ machineNetBuy180: 0.4499 }), { hit: false, machineNetBuy180: 0.4499 });
  assert.deepStrictEqual(arm({ machineNetBuy180: 0 }), { hit: false, machineNetBuy180: 0 });
  assert.deepStrictEqual(arm({ machineNetBuy180: -0.5 }), { hit: false, machineNetBuy180: -0.5 });
  for (const bad of [null, undefined, NaN, Infinity, -Infinity, '0.5']) {
    assert.deepStrictEqual(arm({ machineNetBuy180: bad }), { hit: false, machineNetBuy180: null });
  }
  for (const tf of [null, undefined, {}]) assert.deepStrictEqual(arm(tf), { hit: false, machineNetBuy180: null });
});

console.log('B. 注册与激活面');
check('B1 仅普通做市币激活（末位）；早买确认/强势/低位/后段做市不激活', () => {
  assert.strictEqual(pol(MM_ID).factorCheckArmActivate.slice(-5)[0], ARM);
  assert.strictEqual(pol(MM_ID).factorCheckArmActivate.length, 26);
  assert.strictEqual(pol(MM_ID).factorCheckArmActivate.filter((a) => a === ARM).length, 1);
  for (const id of ['mm_early_confirm', 'market_maker_rhythm_pit', 'market_maker_low_pit', 'market_maker_late_pit']) {
    assert.ok(!(pol(id).factorCheckArmActivate || []).includes(ARM), `${id} 不应激活`);
  }
  const reg = PTR.POINT_TYPES.find((t) => t.id === MM_ID);
  assert.ok(!reg.condition.includes('machineNetBuy180'));
});
check('B2 前端镜像与模板版本；机器名单 v3 快照', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_signals.js'), 'utf8');
  assert.ok(/mm_machine_net_buy_heavy:\s*'organized'/.test(js));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_signals.html'), 'utf8');
  const v = Number((html.match(/experiment_signals\.js\?v=(\d+)/) || [])[1]);
  assert.ok(v >= 496, `模板版本 ${v}`);
  const roster = JSON.parse(fs.readFileSync(path.join(ROOT, 'config', 'rosters', 'machine-wallets.json'), 'utf8'));
  assert.strictEqual(roster.version, 3);
  assert.strictEqual(roster.wallets.length, 1734);
});

console.log('C. 真门层分派（普通做市币 policy）');
check('C1 0.45 拒 reason=mm_machine_net_buy_heavy；0.4499/缺席/null 放行；未激活只展示不拦；cheatOnly 不激活', () => {
  const hit = viaReg(pol(MM_ID), { machineNetBuy180: 0.45 });
  assert.deepStrictEqual([hit.pass, hit.reason, hit.arms], [false, ARM, [ARM]]);
  assert.deepStrictEqual(triple(hit), [true, true, true]);
  for (const tf of [{ machineNetBuy180: 0.4499 }, { machineNetBuy180: null }, {}]) {
    const ok = viaReg(pol(MM_ID), tf);
    assert.deepStrictEqual([ok.pass, ok.reason], [true, null], JSON.stringify(tf));
    assert.deepStrictEqual(triple(ok), [false, true, false], JSON.stringify(tf));
  }
  const off = FP.evaluateFactorPreBuy(cleanSnapshot(), { armAllow: ['mm_holder_stall'], trendFactors: { machineNetBuy180: 0.9 } });
  assert.deepStrictEqual([off.pass, off.reason], [true, null]);
  assert.deepStrictEqual(triple(off), [true, false, false]);
  const cheatOnly = FP.evaluateFactorPreBuy(cleanSnapshot(), { armClass: 'cheat', trendFactors: { machineNetBuy180: 0.9 } });
  assert.deepStrictEqual([cheatOnly.pass, cheatOnly.reason], [true, null]);
});
check('C2 门行 label / value / line / category；缺席值如实「—」；更前臂同命中时领拒因=更前臂', () => {
  const r = viaReg(pol(MM_ID), { machineNetBuy180: 0.4713 });
  const g = row(r);
  assert.strictEqual(g.label, '组织性协同·买前机器净买过重');
  assert.ok(g.value.includes('0.4713B'), g.value);
  assert.ok(g.line.includes('machineNetBuy180 >= 0.45B'));
  assert.strictEqual(g.category, 'organized');
  const miss = viaReg(pol(MM_ID), {});
  assert.ok(row(miss).value.includes('—'));
  assert.strictEqual(row(miss).hit, false);
  const both = viaReg(pol(MM_ID), { machineNetBuy180: 0.9, blkNetBuyRatioPct: -20, currentVsLaunchPct: 150 });
  assert.strictEqual(both.reason, 'mm_heavy_sell_pressure');
  assert.ok(both.arms.includes(ARM));
});

console.log('D. 接线源码锁');
check('D1 因子门源码：臂函数 / 评估调用 / onlyHits / buildFactorGates / 门行 / 导出', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';") && fp.includes('T424'));
  assert.ok(fp.includes('function armMmMachineNetBuyHeavy(tf)'));
  assert.ok(fp.includes("const mmMachineNetBuyHeavy = evalArm('mm_machine_net_buy_heavy', () => armMmMachineNetBuyHeavy(opts.trendFactors || null));"));
  assert.ok(fp.includes('...mmMachineNetBuyHeavyCode, ...mmEarlyRealHoldersThinCode, ...highHoldSellTickHeavyCode, ...highHoldAct90HeavyCode, ...mmRegBlkNetBuyWeakCode, ...mmRegAct15sOverheatedCode, ...mmRegPostGapBuyThinCode, ...mmEarlyWaveCrowdCode, ...mmEarlyFirstBlockPumpCode, ...mmEarlyWeakMomentumCode, ...mmEarlyNeverDippedFloorCode, ...mmEarlyLowBlockNetBuyCode, ...mmEarlyHoldersCrowdedCode, ...highHoldAnchorWhaleBuyCode, ...mmLateWeakReboundPitCode, ...highHoldNetBuyNegativeCode, ...mmEarlyPostPeakLiqHighCode, ...mmEarlyMicroBundleSingleCode, ...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmMachineNetBuyHeavy, mmEarlyRealHoldersThin, highHoldSellTickHeavy, highHoldAct90Heavy, mmRegBlkNetBuyWeak, mmRegAct15sOverheated, mmRegPostGapBuyThin, mmEarlyWaveCrowd, mmEarlyFirstBlockPump, mmEarlyWeakMomentum, mmEarlyNeverDippedFloor, mmEarlyLowBlockNetBuy, mmEarlyHoldersCrowded, highHoldAnchorWhaleBuy, mmLateWeakReboundPit, highHoldNetBuyNegative, mmEarlyPostPeakLiqHigh, mmEarlyMicroBundleSingle, mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes("id: 'mm_machine_net_buy_heavy', label: '组织性协同·买前机器净买过重',"));
  assert.ok(fp.includes("mm_machine_net_buy_heavy: ['mm_machine_net_buy_heavy'],"));
  assert.ok(fp.includes("mm_machine_net_buy_heavy: 'organized'"));
  assert.ok(fp.includes('MM_MACHINE_NET_BUY_HEAVY_MIN_BNB, armMmMachineNetBuyHeavy,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc) && /T424/.test(rsrc));
  assert.ok(rsrc.includes("'mm_dev_partial_sell', 'mm_holder_recent4_weak', 'mm_machine_net_buy_heavy', 'mm_reg_blk_net_buy_weak', 'mm_reg_act15s_overheated', 'mm_reg_post_gap_buy_thin', 'mm_reg_effective_buyers_thin', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_reg_launch_bundle_cluster_dom'],"));});

console.log(`\n_test_mm_machine_net_buy_heavy_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
