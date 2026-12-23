#!/usr/bin/env node
'use strict';
// loop-20261221-0237Z base-arms 公共对照臂单测（FP150 / PT292）：
//   4 条未激活显式激活臂：
//     mm_early_block_liq_uniform（blockLiquidityCv <= 0.423）
//     mm_early_first_block_share_high（firstBlockBuyAmountSharePct >= 37.62）
//     high_hold_sybil_cluster_overhang（sybilClusterHolderCircPct >= 40，FP175 名单刷新重校准）
//     high_hold_block_liquidity_heavy（blockLiquidityMedBnb >= 0.1988）
// 覆盖：真值表逐字对提案 condition（恰线/缺键/null/NaN/Infinity/非数 fail-open）、未进任何 policy、
// 门行 label/value/line/hit 三元组、类别映射、信号页镜像/模板版本/源码接线锁、各臂可独立激活/拆除。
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
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };

const ARMS = ['mm_early_block_liq_uniform', 'mm_early_first_block_share_high', 'high_hold_sybil_cluster_overhang', 'high_hold_block_liquidity_heavy'];
const ARM_FNS = {
  mm_early_block_liq_uniform: FP.armMmEarlyBlockLiqUniform,
  mm_early_first_block_share_high: FP.armMmEarlyFirstBlockShareHigh,
  high_hold_sybil_cluster_overhang: FP.armHighHoldSybilClusterOverhang,
  high_hold_block_liquidity_heavy: FP.armHighHoldBlockLiquidityHeavy,
};
const CATS = {
  mm_early_block_liq_uniform: 'liquidity',
  mm_early_first_block_share_high: 'entry',
  high_hold_sybil_cluster_overhang: 'participation',
  high_hold_block_liquidity_heavy: 'liquidity',
};
const LABELS = {
  mm_early_block_liq_uniform: '流动性·早买各块成交额过于均匀',
  mm_early_first_block_share_high: '点位形态·早买首块买盘前置占比过高',
  high_hold_sybil_cluster_overhang: '参与结构·Sybil 大簇持仓过重',
  high_hold_block_liquidity_heavy: '流动性·每块成交额中位过高（高位频繁换手/派发）',
};
const KEYS = {
  mm_early_block_liq_uniform: 'blockLiquidityCv',
  mm_early_first_block_share_high: 'firstBlockBuyAmountSharePct',
  high_hold_sybil_cluster_overhang: 'sybilClusterHolderCircPct',
  high_hold_block_liquidity_heavy: 'blockLiquidityMedBnb',
};
const BI = [undefined, null, NaN, Infinity, -Infinity, '0', '1', 'x', {}];
const bad = (tf, k, v) => { const o = { ...tf }; if (v === undefined) delete o[k]; else o[k] = v; return o; };

check('A1 版本 FP150 / PT292；4 臂登记（显式激活/门码/类别/常量/导出）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP176');
  assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT323');
  for (const a of ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a + ' 显式激活');
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
    assert.strictEqual(FP.factorGateCategory(a), CATS[a], a + ' 类别');
    assert.strictEqual(typeof ARM_FNS[a], 'function', a + ' 导出函数');
  }
  assert.strictEqual(FP.MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV, 0.423);
  assert.strictEqual(FP.MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT, 37.62);
  assert.strictEqual(FP.HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT, 40);
  assert.strictEqual(FP.HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB, 0.1988);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 89);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 87);
  assert.deepStrictEqual(Object.keys(FP.GATE_ARM_CODES).slice(-8, -4), ARMS);
  assert.deepStrictEqual([...FP.ACTIVATION_ONLY_ARM_CODES].slice(-8, -4), ARMS);
});

check('A2 G1 激活面：mm_early_block_liq_uniform 仅 mm_early_confirm、high_hold_sybil_cluster_overhang 仅 high_hold_retail；另两臂未激活', () => {
  const want = {
    mm_early_block_liq_uniform: 'mm_early_confirm',
    high_hold_sybil_cluster_overhang: 'high_hold_retail',
  };
  for (const [a, tid] of Object.entries(want)) {
    const on = PTR.POINT_TYPES.filter((t) => ((t.policy && t.policy.factorCheckArmActivate) || []).includes(a)).map((t) => t.id);
    assert.deepStrictEqual(on, [tid], a + ' 仅由 ' + tid + ' 激活');
  }
  for (const a of ['mm_early_first_block_share_high', 'high_hold_block_liquidity_heavy']) {
    for (const t of PTR.POINT_TYPES) {
      const act = (t.policy && t.policy.factorCheckArmActivate) || [];
      assert.ok(!act.includes(a), `${t.id} 不应激活未纳入 G1 的 ${a}`);
    }
  }
});

check('B1 mm_early_block_liq_uniform：blockLiquidityCv <= 0.423（恰线命中；上方略过；fail-open）', () => {
  const fn = FP.armMmEarlyBlockLiqUniform;
  assert.strictEqual(fn({ blockLiquidityCv: 0.423 }).hit, true, '恰线 0.423 命中');
  assert.strictEqual(fn({ blockLiquidityCv: 0.36 }).hit, true);
  assert.strictEqual(fn({ blockLiquidityCv: 0 }).hit, true);
  assert.strictEqual(fn({ blockLiquidityCv: 0.424 }).hit, false, '上方 0.424 略过');
  assert.strictEqual(fn({ blockLiquidityCv: 0.439 }).hit, false, 'PQS 0.439 放行');
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'blockLiquidityCv', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.blockLiquidityCv, null);
  }
});

check('B2 mm_early_first_block_share_high：firstBlockBuyAmountSharePct >= 37.62（恰线命中；下方略过；fail-open）', () => {
  const fn = FP.armMmEarlyFirstBlockShareHigh;
  assert.strictEqual(fn({ firstBlockBuyAmountSharePct: 37.62 }).hit, true, '恰线 37.62 命中');
  assert.strictEqual(fn({ firstBlockBuyAmountSharePct: 37.63 }).hit, true);
  assert.strictEqual(fn({ firstBlockBuyAmountSharePct: 100 }).hit, true);
  assert.strictEqual(fn({ firstBlockBuyAmountSharePct: 37.61 }).hit, false, '下方 37.61 略过');
  assert.strictEqual(fn({ firstBlockBuyAmountSharePct: 37.58 }).hit, false, 'GEORGE 37.58 放行');
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'firstBlockBuyAmountSharePct', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.firstBlockBuyAmountSharePct, null);
  }
});

check('B3 high_hold_sybil_cluster_overhang：sybilClusterHolderCircPct >= 40（恰线命中；下方略过；fail-open）', () => {
  const fn = FP.armHighHoldSybilClusterOverhang;
  assert.strictEqual(fn({ sybilClusterHolderCircPct: 40 }).hit, true, '恰线 40 命中');
  assert.strictEqual(fn({ sybilClusterHolderCircPct: 40.01 }).hit, true);
  assert.strictEqual(fn({ sybilClusterHolderCircPct: 100 }).hit, true);
  assert.strictEqual(fn({ sybilClusterHolderCircPct: 39.99 }).hit, false, '下方 39.99 略过');
  assert.strictEqual(fn({ sybilClusterHolderCircPct: 18.8 }).hit, false, '旧线 18.8 放行');
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'sybilClusterHolderCircPct', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.sybilClusterHolderCircPct, null);
  }
});

check('B4 high_hold_block_liquidity_heavy：blockLiquidityMedBnb >= 0.1988（恰线命中；下方略过；fail-open）', () => {
  const fn = FP.armHighHoldBlockLiquidityHeavy;
  assert.strictEqual(fn({ blockLiquidityMedBnb: 0.1988 }).hit, true, '恰线 0.1988 命中');
  assert.strictEqual(fn({ blockLiquidityMedBnb: 0.1989 }).hit, true);
  assert.strictEqual(fn({ blockLiquidityMedBnb: 1 }).hit, true);
  assert.strictEqual(fn({ blockLiquidityMedBnb: 0.1987 }).hit, false, '下方 0.1987 略过');
  assert.strictEqual(fn({ blockLiquidityMedBnb: 0.1982 }).hit, false, 'モエ 0.1982 放行');
  assert.strictEqual(fn({ blockLiquidityMedBnb: 0 }).hit, false, '有证据零值不命中');
  assert.strictEqual(fn(null).hit, false);
  for (const v of BI) {
    const r = fn(bad({}, 'blockLiquidityMedBnb', v));
    assert.strictEqual(r.hit, false, `fail-open ${String(v)}`);
    assert.strictEqual(r.blockLiquidityMedBnb, null);
  }
});

check('C1 未激活只展示；armAllow 单臂激活才拦；各臂可独立拆（多臂同命中拆一臂其余仍拦）', () => {
  const tf = {
    blockLiquidityCv: 0.3,
    firstBlockBuyAmountSharePct: 50,
    sybilClusterHolderCircPct: 25,
    blockLiquidityMedBnb: 0.5,
  };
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
    const one = opts(id);
    const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: one });
    assert.strictEqual(r.reason, id, `单键因果 ${id}`);
  }
  function opts(id) {
    if (id === 'mm_early_block_liq_uniform') return { blockLiquidityCv: 0.423 };
    if (id === 'mm_early_first_block_share_high') return { firstBlockBuyAmountSharePct: 37.62 };
    if (id === 'high_hold_sybil_cluster_overhang') return { sybilClusterHolderCircPct: 40 };
    return { blockLiquidityMedBnb: 0.1988 };
  }
});

check('C2 门行 label / value / line / hit / category（键缺席值如实 —）', () => {
  const tf = { blockLiquidityCv: 0.36, firstBlockBuyAmountSharePct: 42.5, sybilClusterHolderCircPct: 20.5, blockLiquidityMedBnb: 0.25 };
  const r = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: tf });
  const bl = row(r, 'mm_early_block_liq_uniform');
  assert.strictEqual(bl.category, 'liquidity');
  assert.strictEqual(bl.label, LABELS.mm_early_block_liq_uniform);
  assert.ok(bl.value.includes('0.36'), bl.value);
  assert.ok(bl.line.includes('blockLiquidityCv <= 0.423'), bl.line);
  const fsr = row(r, 'mm_early_first_block_share_high');
  assert.strictEqual(fsr.category, 'entry');
  assert.strictEqual(fsr.label, LABELS.mm_early_first_block_share_high);
  assert.ok(fsr.value.includes('42.5%'), fsr.value);
  assert.ok(fsr.line.includes('firstBlockBuyAmountSharePct >= 37.62'), fsr.line);
  const sy = row(r, 'high_hold_sybil_cluster_overhang');
  assert.strictEqual(sy.category, 'participation');
  assert.strictEqual(sy.label, LABELS.high_hold_sybil_cluster_overhang);
  assert.ok(sy.value.includes('20.5%'), sy.value);
  assert.ok(sy.line.includes('sybilClusterHolderCircPct >= 40'), sy.line);
  const bh = row(r, 'high_hold_block_liquidity_heavy');
  assert.strictEqual(bh.category, 'liquidity');
  assert.strictEqual(bh.label, LABELS.high_hold_block_liquidity_heavy);
  assert.ok(bh.value.includes('0.25B'), bh.value);
  assert.ok(bh.line.includes('blockLiquidityMedBnb >= 0.1988'), bh.line);
  for (const id of ARMS) {
    assert.ok(row(r, id).line.includes('fail-open'), id + ' line 写明 fail-open');
    assert.ok(row(r, id).line.includes('factorCheckArmActivate'), id + ' line 写明激活方式');
  }
  const miss = FP.evaluateFactorPreBuy(clean(), { armAllow: ARMS, trendFactors: {} });
  for (const id of ARMS) assert.ok(row(miss, id).value.includes('—'), id + ' 缺键显示 —');
});

check('C3 G1 两臂经目标类型真 policy 各自拒、拆掉单臂即放行（独立可拆）；非目标臂不拦', () => {
  const tf = { blockLiquidityCv: 0.3, firstBlockBuyAmountSharePct: 50, sybilClusterHolderCircPct: 25, blockLiquidityMedBnb: 0.5 };
  const cases = [
    ['mm_early_confirm', 'mm_early_block_liq_uniform'],
    ['high_hold_retail', 'high_hold_sybil_cluster_overhang'],
  ];
  for (const [tid, arm] of cases) {
    const t = PTR.POINT_TYPES.find((x) => x.id === tid);
    const allow = t.policy.factorCheckArmActivate;
    assert.strictEqual(allow[allow.length - (tid === 'mm_early_confirm' ? 3 : 2)], arm, tid + ' policy 倒数第二=' + arm);
    const r = FP.evaluateFactorPreBuy(clean(), { armAllow: allow, trendFactors: tf });
    assert.strictEqual(r.pass, false, tid + '/' + arm + ' 应拒');
    assert.strictEqual(r.reason, arm, tid + '/' + arm + ' 拒因');
    assert.deepStrictEqual(triple(r, arm), [true, true, true], tid + '/' + arm + ' 门行三元组');
    const r2 = FP.evaluateFactorPreBuy(clean(), { armAllow: allow.filter((a) => a !== arm), trendFactors: tf });
    assert.deepStrictEqual([r2.pass, r2.reason], [true, null], tid + '/' + arm + ' 拆掉后放行');
    assert.deepStrictEqual(triple(r2, arm), [true, false, false], tid + '/' + arm + ' 门行命中但未激活');
    for (const other of ARMS.filter((a) => a !== arm)) {
      assert.deepStrictEqual(triple(r, other), [true, false, false], tid + '/' + other + ' 不应激活');
    }
  }
  const reg = PTR.POINT_TYPES.find((x) => x.id === 'market_maker_regular_pit');
  const rr = FP.evaluateFactorPreBuy(clean(), { armAllow: reg.policy.factorCheckArmActivate, trendFactors: tf });
  assert.deepStrictEqual([rr.pass, rr.reason], [true, null], '普通做市币不应被 G1 两臂拦');
  for (const a of ARMS) assert.deepStrictEqual(triple(rr, a), [true, false, false], 'regular/' + a + ' 门行命中但未激活');
});

check('D1 信号页镜像 / 模板版本 / 源码接线锁', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  for (const a of ARMS) assert.ok(new RegExp(`${a}:\\s*'${CATS[a]}'`).test(js), 'js 镜像 ' + a);
  const cats = ['participation', 'organized', 'anti_cheat', 'dumping', 'liquidity', 'entry', 'famous', 'pathway', 'trend'];
  for (const a of ARMS) assert.ok(cats.includes(CATS[a]), a + ' 类别在既有九类内（无新类别）');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('/static/js/experiment_signals.js?v=505'));
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes("const FACTOR_PREBUY_VERSION = 'FP176';"));
  for (const fnName of ['armMmEarlyBlockLiqUniform', 'armMmEarlyFirstBlockShareHigh', 'armHighHoldSybilClusterOverhang', 'armHighHoldBlockLiquidityHeavy']) {
    assert.ok(fp.includes(`function ${fnName}(tf)`), '存在函数 ' + fnName);
  }
  assert.ok(fp.includes('...mmRegEffectiveBuyersThinCode, ...mmEarlyBlockLiqUniformCode, ...mmEarlyFirstBlockShareHighCode, ...highHoldSybilClusterOverhangCode, ...highHoldBlockLiquidityHeavyCode, ...highHoldBurstWaveSellHeavyCode, ...mmEarlyAgeSinceFirstBigBuyRecentCode, ...mmEarlySameWalletRoundtripCode, ...mmEarlyHugeBlockBuyCode, ...mmSmallBundleShareHighCode, ...mmPostPeakSmallBuyDominantCode, ...eprGmgnCrowdHighCode, ...eprLaunchBelow140Code, ...eprLaunchAbove240Code, ...eprLifetimeVolumeHighCode, ...eprFirstBlockPumpCode, ...mmRegLaunchBundleClusterDomCode, ...highHoldLaunchBigBuyThinCode, ...highHoldRiseConcentrationLowCode, ...hmctSybilClusterThinCode, ...hmctChg30OverextendedCode];'));
  assert.ok(fp.includes('mmRegEffectiveBuyersThin, mmEarlyBlockLiqUniform, mmEarlyFirstBlockShareHigh, highHoldSybilClusterOverhang, highHoldBlockLiquidityHeavy, highHoldBurstWaveSellHeavy, mmEarlyAgeSinceFirstBigBuyRecent, mmEarlySameWalletRoundtrip, mmEarlyHugeBlockBuy, mmSmallBundleShareHigh, mmPostPeakSmallBuyDominant, eprGmgnCrowdHigh, eprLaunchBelow140, eprLaunchAbove240, eprLifetimeVolumeHigh, eprFirstBlockPump, mmRegLaunchBundleClusterDom, highHoldLaunchBigBuyThin, highHoldRiseConcentrationLow, hmctSybilClusterThin, hmctChg30Overextended, hmctLowQualityLiquidityHeavy, holderTrendLoss,'));
  assert.ok(fp.includes('MM_EARLY_BLOCK_LIQ_UNIFORM_MAX_CV, armMmEarlyBlockLiqUniform,'));
  assert.ok(fp.includes('MM_EARLY_FIRST_BLOCK_SHARE_HIGH_MIN_PCT, armMmEarlyFirstBlockShareHigh,'));
  assert.ok(fp.includes('HIGH_HOLD_SYBIL_CLUSTER_OVERHANG_MIN_PCT, armHighHoldSybilClusterOverhang,'));
  assert.ok(fp.includes('HIGH_HOLD_BLOCK_LIQUIDITY_HEAVY_MIN_BNB, armHighHoldBlockLiquidityHeavy,'));
  const rsrc = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(/const POINT_TYPE_VERSION = 'PT323';/.test(rsrc));
});

console.log(`\n_test_loop0237_base_arms: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
