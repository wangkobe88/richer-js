#!/usr/bin/env node
'use strict';
// loop-20261221-0635Z base-arms 公共对照臂单测（FP150 / PT292）：
//   2 条未激活显式激活臂：
//     high_hold_burst_wave_sell_heavy（burstWaveSellBnb >= 3.02；断流重启 burst 波内累计卖出金额高（派发/筹码松动））
//     mm_early_age_since_first_big_buy_recent（tokenAgeSecSinceFirstBigBuy05 <= 3.8；首个 ≥0.5 BNB 大买入块刚出现即追高）
// 覆盖：真值表逐字对提案 condition（恰线/缺键/null/NaN/Infinity/非数 fail-open）、未进任何 policy、
// 门行 label/value/line/hit 三元组、类别映射、信号页镜像/模板版本/源码接线锁、各臂可独立激活/拆除、
// 触发层/主包条件零改动、base-arms 相对 main 基线行为等价（休眠臂不拦）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));
const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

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
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

const ARM_HHR = 'high_hold_burst_wave_sell_heavy';
const ARM_EARLY = 'mm_early_age_since_first_big_buy_recent';
const ARMS = [ARM_HHR, ARM_EARLY];
const ARM_FNS = { [ARM_HHR]: FP.armHighHoldBurstWaveSellHeavy, [ARM_EARLY]: FP.armMmEarlyAgeSinceFirstBigBuyRecent };
const CATS = { [ARM_HHR]: 'dumping', [ARM_EARLY]: 'entry' };
const LABELS = {
  [ARM_HHR]: '砸盘出货·断流重启 burst 波内累计卖出金额高（派发/筹码松动）',
  [ARM_EARLY]: '点位形态·早买首个大买入块刚出现即追高（≤3.8s）',
};
const KEYS = { [ARM_HHR]: 'burstWaveSellBnb', [ARM_EARLY]: 'tokenAgeSecSinceFirstBigBuy05' };
const BI = [undefined, null, NaN, Infinity, -Infinity, '0', '3', 'x', {}];
const bad = (tf, k, v) => { const o = { ...tf }; if (v === undefined) delete o[k]; else o[k] = v; return o; };

check('A1 版本 FP150 / PT292；2 臂登记（显式激活/门码/类别/常量/导出/末位）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  for (const a of ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a + ' 显式激活');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
    assert.strictEqual(FP.factorGateCategory(a), CATS[a], a + ' 类别');
    assert.strictEqual(typeof ARM_FNS[a], 'function', a + ' 导出函数');
  }
  assert.strictEqual(FP.HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB, 3.02);
  assert.strictEqual(FP.MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC, 3.8);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 89);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 87);
  assert.deepStrictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-4, -2), ARMS);
  assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-4, -2), ARMS);
});

check('A2 G1 激活面：high_hold_burst_wave_sell_heavy 仅 high_hold_retail、mm_early_age_since_first_big_buy_recent 仅 mm_early_confirm；真 policy 各自拒、拆掉单臂即放行', () => {
  const want = { [ARM_HHR]: 'high_hold_retail', [ARM_EARLY]: 'mm_early_confirm' };
  for (const [a, tid] of Object.entries(want)) {
    const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(a)).map((t) => t.id);
    assert.deepStrictEqual(on, [tid], a + ' 仅由 ' + tid + ' 激活');
    const t = PTR.POINT_TYPES.find((x) => x.id === tid);
    const allow = t.policy.factorCheckArmActivate;
    assert.strictEqual(allow[allow.length - (tid === 'mm_early_confirm' ? 2 : 1)], a, tid + ' policy 末位=' + a);
    const tf = { burstWaveSellBnb: 4.242, tokenAgeSecSinceFirstBigBuy05: 3.4 };
    const r = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: tf });
    assert.strictEqual(r.pass, false, tid + '/' + a + ' 应拒');
    assert.strictEqual(r.reason, a, tid + '/' + a + ' 拒因');
    assert.deepStrictEqual(triple(r, a), [true, true, true], tid + '/' + a + ' 门行三元组');
    const r2 = FP.evaluateFactorPreBuy(clean(), { armAllow: allow.filter((x) => x !== a), trendFactors: tf });
    assert.deepStrictEqual([r2.pass, r2.reason], [true, null], tid + '/' + a + ' 拆掉后放行');
    assert.deepStrictEqual(triple(r2, a), [true, false, false], tid + '/' + a + ' 门行命中但未激活');
    for (const other of ARMS.filter((x) => x !== a)) {
      assert.deepStrictEqual(triple(r, other), [true, false, false], tid + '/' + other + ' 不应激活');
    }
  }
  const reg = PTR.POINT_TYPES.find((x) => x.id === 'market_maker_regular_pit');
  const rr = FP.evaluateFactorPreBuy(clean(), { armAllow: reg.policy.factorCheckArmActivate, trendFactors: { burstWaveSellBnb: 4.242, tokenAgeSecSinceFirstBigBuy05: 3.4 } });
  assert.deepStrictEqual([rr.pass, rr.reason], [true, null], '普通做市币不应被 G1 两臂拦');
  for (const a of ARMS) assert.deepStrictEqual(triple(rr, a), [true, false, false], 'regular/' + a + ' 门行命中但未激活');
});

check('B1 high_hold_burst_wave_sell_heavy：burstWaveSellBnb >= 3.02（恰线命中；下方略过；fail-open）', () => {
  const fn = FP.armHighHoldBurstWaveSellHeavy;
  assert.strictEqual(fn({ burstWaveSellBnb: 3.02 }).hit, true, '恰线 3.02 命中');
  assert.strictEqual(fn({ burstWaveSellBnb: 3.0199 }).hit, false, '下方 3.0199 略过');
  assert.strictEqual(fn({ burstWaveSellBnb: 0 }).hit, false, '未断流票=0 不命中');
  assert.strictEqual(fn({ burstWaveSellBnb: 2.9034 }).hit, false, 'モエ 2.9034 放行');
  assert.strictEqual(fn({ burstWaveSellBnb: 3.1495 }).hit, true, 'GDOG 3.1495 命中');
  assert.strictEqual(fn({ burstWaveSellBnb: 4.2422 }).hit, true, 'INUTILITY 4.2422 命中');
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'burstWaveSellBnb', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.burstWaveSellBnb, null);
  }
});

check('B2 mm_early_age_since_first_big_buy_recent：tokenAgeSecSinceFirstBigBuy05 <= 3.8（恰线命中；上方略过；fail-open）', () => {
  const fn = FP.armMmEarlyAgeSinceFirstBigBuyRecent;
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 3.8 }).hit, true, '恰线 3.8 命中');
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 3.8001 }).hit, false, '上方 3.8001 略过');
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 3.5 }).hit, true, 'ENERGY 3.5 命中');
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 3.4 }).hit, true, '小胖 3.4 命中');
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 2.55 }).hit, true, '零 2.55 命中');
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 4.05 }).hit, false, '羊命 4.05 放行');
  assert.strictEqual(fn({ tokenAgeSecSinceFirstBigBuy05: 0 }).hit, true);
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'tokenAgeSecSinceFirstBigBuy05', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.tokenAgeSecSinceFirstBigBuy05, null);
  }
});

check('C1 未激活只展示；armAllow 单臂激活才拦；各臂可独立拆；classfiy 不命中（触发层无新 key）', () => {
  const tf = { burstWaveSellBnb: 4.25, tokenAgeSecSinceFirstBigBuy05: 3.4 };
  for (const id of ARMS) {
    const a = FP.evaluateFactorPreBuy(clean(), { trendFactors: tf });
    assert.deepStrictEqual([a.pass, a.reason], [true, null], id + ' 未激活放行');
    assert.deepStrictEqual(triple(a, id), [true, false, false], id + ' 门行未激活');
    const b = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: tf });
    assert.strictEqual(b.pass, false, id + ' armAllow 激活拒');
    assert.strictEqual(b.reason, id, id + ' 拒因即该臂');
    assert.deepStrictEqual(triple(b, id), [true, true, true], id + ' 门行激活拦');
    const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: [id], trendFactors: {} });
    assert.deepStrictEqual([miss.pass, miss.reason], [true, null]);
    assert.deepStrictEqual(triple(miss, id), [false, true, false]);
  }
  const all = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: tf });
  assert.strictEqual(all.pass, false);
  assert.ok(ARMS.every((a) => row(all, a).hit === true && row(all, a).blocked === true));
  for (const drop of ARMS) {
    const rest = ARMS.filter((a) => a !== drop);
    const onlyDropHit = FP.evaluateFactorPreBuy(clean(), { armAllow: rest, trendFactors: { [KEYS[drop]]: tf[KEYS[drop]] } });
    assert.deepStrictEqual([onlyDropHit.pass, onlyDropHit.reason], [true, null], `拆掉 ${drop} 后该条件不再拦`);
  }
  for (const id of ARMS) {
    const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: { [KEYS[id]]: id === ARM_HHR ? 3.02 : 3.8 } });
    assert.strictEqual(r.reason, id, `单键因果 ${id}`);
  }
  // 两键都不进 HHR / mm_early_confirm 判据（触发层零改动）
  const hhr = PTR.POINT_TYPES.find((t) => t.id === 'high_hold_retail');
  const early = PTR.POINT_TYPES.find((t) => t.id === 'mm_early_confirm');
  assert.ok(!hhr.condition.includes('burstWaveSellBnb'));
  assert.ok(!early.condition.includes('tokenAgeSecSinceFirstBigBuy05'));
});

check('C2 门行 label / value / line / hit / category（机制口径按 skeptic 补正；键缺席显示 —）', () => {
  const tf = { burstWaveSellBnb: 4.242, tokenAgeSecSinceFirstBigBuy05: 3.4 };
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: tf });
  const bw = row(r, ARM_HHR);
  assert.strictEqual(bw.category, 'dumping');
  assert.strictEqual(bw.label, LABELS[ARM_HHR]);
  assert.ok(bw.value.includes('4.242'), bw.value);
  assert.ok(bw.line.includes('burstWaveSellBnb >= 3.02'), bw.line);
  assert.ok(bw.line.includes('断流重启 burst 波内累计卖出金额高（派发/筹码松动）'), bw.line);
  assert.ok(!bw.line.includes('卖压远大于买盘'), '不得写「卖压远大于买盘」');
  assert.ok(bw.line.includes('≥30s 断流') && bw.line.includes('未断流票=0'), bw.line);
  assert.ok(bw.line.includes('fail-open') && bw.line.includes('factorCheckArmActivate'), bw.line);
  const ae = row(r, ARM_EARLY);
  assert.strictEqual(ae.category, 'entry');
  assert.strictEqual(ae.label, LABELS[ARM_EARLY]);
  assert.ok(ae.value.includes('3.4s'), ae.value);
  assert.ok(ae.line.includes('tokenAgeSecSinceFirstBigBuy05 <= 3.8'), ae.line);
  assert.ok(ae.line.includes('5~6 个有交易块') && ae.line.includes('mm_first_big_buy_blocks'), '机制文案按 skeptic 补正');
  assert.ok(ae.line.includes('fail-open') && ae.line.includes('factorCheckArmActivate'), ae.line);
  const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: {} });
  for (const id of ARMS) assert.ok(row(miss, id).value.includes('—'), id + ' 缺键显示 —');
});

check('D1 信号页镜像 / 模板版本 / 源码接线锁 / 触发层与主包零改动', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  for (const a of ARMS) assert.ok(new RegExp(`${a}:\\s*'${CATS[a]}'`).test(js), 'js 镜像 ' + a);
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=505'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  for (const fnName of ['armHighHoldBurstWaveSellHeavy', 'armMmEarlyAgeSinceFirstBigBuyRecent']) {
    assert.ok(fp.includes(`function ${fnName}(tf)`), '存在函数 ' + fnName);
  }
  assert.ok(fp.includes('...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('HIGH_HOLD_BURST_WAVE_SELL_HEAVY_MIN_BNB, armHighHoldBurstWaveSellHeavy,'));
  assert.ok(fp.includes('MM_EARLY_AGE_SINCE_FIRST_BIG_BUY_RECENT_MAX_SEC, armMmEarlyAgeSinceFirstBigBuyRecent,'));
  assert.ok(fp.includes("high_hold_burst_wave_sell_heavy: 'dumping',"));
  assert.ok(fp.includes("mm_early_age_since_first_big_buy_recent: 'entry',"));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
  // 主包买腿 condition 与注册表不含两臂新键（触发层/主包零改动）
  for (const leg of PACK_DEFINITION.buyLegs) {
    assert.ok(!String(leg.condition || '').includes('burstWaveSellBnb'));
    assert.ok(!String(leg.condition || '').includes('tokenAgeSecSinceFirstBigBuy05'));
  }
});

console.log(`\n_test_loop0635_base_arms: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
