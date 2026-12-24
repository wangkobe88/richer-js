#!/usr/bin/env node
'use strict';
// P-20261224-0440Z-r2a A1 refine R2-A · quiet_hold_low_turnover 因子过滤单臂（FP183 / PT333）
//   quiet_hold_post_bigbuy_churn_high = finite tradesPerSecSinceFirstBigBuy05 >= 0.33（拒；仅 quiet_hold_low_turnover 激活）
//   原 RH1/RH2（quiet_hold_mcap_low / quiet_hold_top2_concentrated）与 hhr_weak_rebound_low 臂代码/门码留档 dormant 不激活。
//   单因子单阈值、ACTIVATION_ONLY、null/缺键/非有限 fail-open；零新 FA 键；主包/触发层零改动。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

const ARM_CHURN = 'quiet_hold_post_bigbuy_churn_high';
const ARM_MCAP = 'quiet_hold_mcap_low';
const ARM_TOP2 = 'quiet_hold_top2_concentrated';
const ARM_REB = 'hhr_weak_rebound_low';
const ID_QHLT = 'quiet_hold_low_turnover';
const ID_HHR = 'high_hold_retail';
const QHLT = R.POINT_TYPES.find((t) => t.id === ID_QHLT);
const HHR = R.POINT_TYPES.find((t) => t.id === ID_HHR);
const HHR_ORIG_20 = ['hhr_price_vs_mean180_low', 'high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'];
const ALL_ARMS = [ARM_CHURN, ARM_MCAP, ARM_TOP2, ARM_REB];
const DORMANT_ARMS = [ARM_MCAP, ARM_TOP2, ARM_REB];

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.log('  ✗ ' + name + ' → ' + (e && e.message)); }
}
const cleanSnapshot = () => ({ ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} });
const row = (r, id) => r.gates.find((g) => g.id === id);
const triple = (r, id) => { const g = row(r, id); return [g.hit, g.activated, g.blocked]; };
const engineOpts = (policy) => {
  const a = GL.resolveGateActivation(policy);
  const o = { ...(policy.factorCheckArmExempt ? { armExempt: policy.factorCheckArmExempt } : {}) };
  if (a.fp === 'skip') o.armAllow = a.fpActiveArms; else o.armAdd = a.fpActiveArms;
  return o;
};
const viaReg = (policy, tf) => FP.evaluateFactorPreBuy(cleanSnapshot(), { ...engineOpts(policy), trendFactors: tf });
const activeOn = (arm) => R.POINT_TYPES.filter((t) => ((t.policy || {}).factorCheckArmActivate || []).includes(arm)).map((t) => t.id);

console.log('A. 版本 / 常量 / 注册 / 门行');
check('A1 版本 FP183 / PT333 / SPT8 不变；常量（新 0.33 + 休眠 15/20/7）；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS, 0.33);
  assert.strictEqual(FP.QUIET_HOLD_MCAP_LOW_MAX_BNB, 15);
  assert.strictEqual(FP.QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, 20);
  assert.strictEqual(FP.HHR_WEAK_REBOUND_LOW_MAX_PCT, 7);
  assert.strictEqual(typeof FP.armQuietHoldPostBigbuyChurnHigh, 'function');
  assert.strictEqual(typeof FP.armQuietHoldMcapLow, 'function');
  assert.strictEqual(typeof FP.armQuietHoldTop2Concentrated, 'function');
  assert.strictEqual(typeof FP.armHhrWeakReboundLow, 'function');
});
check('A2 注册：四臂均在 ACTIVATION_ONLY / GATE_ARM_CODES 单码；首位依序 churn/mcap/top2/hhr → organic_max；类别 liquidity/liquidity/participation/entry', () => {
  for (const a of ALL_ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
  }
  const actArr = [...FP.ACTIVATION_ONLY_ARM_CODES];
  assert.deepStrictEqual(actArr.slice(0, 6), ['mm_early_launch_bundle_cluster_dom', ARM_CHURN, ARM_MCAP, ARM_TOP2, ARM_REB, 'organic_max_block_buy_wallets_low']);
  const gateArr = Object.keys(FP.GATE_ARM_CODES);
  assert.deepStrictEqual(gateArr.slice(0, 6), ['mm_early_launch_bundle_cluster_dom', ARM_CHURN, ARM_MCAP, ARM_TOP2, ARM_REB, 'organic_max_block_buy_wallets_low']);
  assert.strictEqual(FP.factorGateCategory(ARM_CHURN), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_MCAP), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_TOP2), 'participation');
  assert.strictEqual(FP.factorGateCategory(ARM_REB), 'entry');
  for (const a of ALL_ARMS) assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[a], FP.factorGateCategory(a));
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
});
check('A3 churn 真值表：>=0.33 命中（恰线 0.33 / 1 / 10）；<0.33 放过（含 mustKeep 0.29 / 0.2 / 0.05 / 0）；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [0.33, 0.3300001, 0.5, 1, 10]) {
    const r = FP.armQuietHoldPostBigbuyChurnHigh({ tradesPerSecSinceFirstBigBuy05: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.tradesPerSecSinceFirstBigBuy05, v);
  }
  for (const v of [0.3299, 0.29, 0.2, 0.05, 0]) {
    const r = FP.armQuietHoldPostBigbuyChurnHigh({ tradesPerSecSinceFirstBigBuy05: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.tradesPerSecSinceFirstBigBuy05, v);
  }
  for (const tf of [{}, null, { tradesPerSecSinceFirstBigBuy05: null }, { tradesPerSecSinceFirstBigBuy05: undefined }, { tradesPerSecSinceFirstBigBuy05: NaN }, { tradesPerSecSinceFirstBigBuy05: Infinity }, { tradesPerSecSinceFirstBigBuy05: -Infinity }, { tradesPerSecSinceFirstBigBuy05: '0.33' }, { tradesPerSecSinceFirstBigBuy05: {} }]) {
    const r = FP.armQuietHoldPostBigbuyChurnHigh(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.tradesPerSecSinceFirstBigBuy05, null);
  }
});
check('A4 休眠臂真值不发生漂移：mcap<=15 / top2>=20 / rebound<=7 各自仍可命中（仅留档）', () => {
  assert.strictEqual(FP.armQuietHoldMcapLow({ marketCap: 15 }).hit, true);
  assert.strictEqual(FP.armQuietHoldMcapLow({ marketCap: 15.01 }).hit, false);
  assert.strictEqual(FP.armQuietHoldTop2Concentrated({ top2HolderCircPct: 20 }).hit, true);
  assert.strictEqual(FP.armQuietHoldTop2Concentrated({ top2HolderCircPct: 19.99 }).hit, false);
  assert.strictEqual(FP.armHhrWeakReboundLow({ reboundFromLow5sPct: 7 }).hit, true);
  assert.strictEqual(FP.armHhrWeakReboundLow({ reboundFromLow5sPct: 7.01 }).hit, false);
});
check('A5 buildFactorGates 门行：前四行依序四臂；label/value/line/hit/category 形状正确；总门行 119', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { tradesPerSecSinceFirstBigBuy05: 0.33, marketCap: 15, top2HolderCircPct: 20, reboundFromLow5sPct: 7 } });
  assert.strictEqual(r.gates.length, 120);
  assert.deepStrictEqual(r.gates.slice(0, 5).map((g) => g.id), ['mm_early_launch_bundle_cluster_dom', ARM_CHURN, ARM_MCAP, ARM_TOP2, ARM_REB]);
  const g0 = row(r, ARM_CHURN);
  assert.strictEqual(g0.label, '活跃度流动性·首个大买单后换手仍高');
  assert.ok(String(g0.value).includes('0.33'), g0.value);
  assert.ok(g0.line.includes('tradesPerSecSinceFirstBigBuy05 >= 0.33') && g0.line.includes('fail-open'), g0.line);
  assert.strictEqual(g0.hit, true);
  assert.strictEqual(g0.category, 'liquidity');
  const g1 = row(r, ARM_MCAP);
  assert.strictEqual(g1.label, '活跃度流动性·安静站住买点市值过小');
  assert.ok(String(g1.value).includes('15'), g1.value);
  assert.ok(g1.line.includes('marketCap <= 15') && g1.line.includes('fail-open'), g1.line);
  assert.strictEqual(g1.hit, true);
  assert.strictEqual(g1.category, 'liquidity');
  const g2 = row(r, ARM_TOP2);
  assert.strictEqual(g2.label, '参与结构·前两大持币集中度过高');
  assert.ok(String(g2.value).includes('20'), g2.value);
  assert.ok(g2.line.includes('top2HolderCircPct >= 20') && g2.line.includes('fail-open'), g2.line);
  assert.strictEqual(g2.hit, true);
  assert.strictEqual(g2.category, 'participation');
  const g3 = row(r, ARM_REB);
  assert.strictEqual(g3.label, '点位形态·买点前5秒自低点弱反弹');
  assert.ok(String(g3.value).includes('7'), g3.value);
  assert.ok(g3.line.includes('reboundFromLow5sPct <= 7') && g3.line.includes('fail-open'), g3.line);
  assert.strictEqual(g3.hit, true);
  assert.strictEqual(g3.category, 'entry');
  // 缺键门值 '—'、hit=false
  const r2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: {} });
  assert.ok(row(r2, ARM_CHURN).value.includes('—'));
  assert.strictEqual(row(r2, ARM_CHURN).hit, false);
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 qhlt policy 仅新单臂（保持 skip/pass/skip/skip）；RH1/RH2/hhr_weak 均休眠；HHR policy 20 臂不变', () => {
  assert.deepStrictEqual(QHLT.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_CHURN],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'skip',
  });
  assert.strictEqual(QHLT.policy.buyPoint, 'skip');
  assert.strictEqual(HHR.policy.factorCheckArms, 'skip');
  assert.strictEqual(HHR.policy.actFront, 'pass');
  assert.strictEqual(HHR.policy.cheatCheck, 'skip');
  assert.strictEqual(HHR.policy.buyPoint, 'stuffingOnly');
  assert.strictEqual(HHR.policy.factorCheckArmActivate.length, 20);
  assert.deepStrictEqual(HHR.policy.factorCheckArmActivate, HHR_ORIG_20);
});
check('B2 每臂激活面：churn 仅在 qhlt；RH1/RH2/hhr_weak 全注册表零激活（dormant）', () => {
  assert.deepStrictEqual(activeOn(ARM_CHURN), [ID_QHLT]);
  for (const a of DORMANT_ARMS) {
    assert.deepStrictEqual(activeOn(a), [], `${a} 应 dormant 零激活`);
    for (const t of R.POINT_TYPES) {
      assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(a), `非目标 ${t.id} 不得激活 ${a}`);
    }
  }
});
check('B3 qhlt 命中拒：tradesPerSecSinceFirstBigBuy05=0.33 reason=churn、三元组 [true,true,true]；旧 RH1/RH2 值不拦', () => {
  let r = viaReg(QHLT.policy, { tradesPerSecSinceFirstBigBuy05: 0.33, marketCap: 5, top2HolderCircPct: 50, reboundFromLow5sPct: 0 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_CHURN);
  assert.ok(r.arms.includes(ARM_CHURN));
  assert.deepStrictEqual(triple(r, ARM_CHURN), [true, true, true]);
  for (const a of DORMANT_ARMS) {
    assert.strictEqual(row(r, a).activated, false, `${a} 在 qhlt 下不激活`);
    assert.strictEqual(row(r, a).blocked, false, `${a} 在 qhlt 下不拦`);
  }
  // 旧 RH1/RH2 极端值 + 低换手 → 放行（不再误杀大赢家）
  r = viaReg(QHLT.policy, { tradesPerSecSinceFirstBigBuy05: 0.29, marketCap: 12.48, top2HolderCircPct: 41.07 });
  assert.strictEqual(r.pass, true);
  assert.strictEqual(r.reason, null);
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
});
check('B4 qhlt 放行：低换手 / 金狗 mustKeep（0.05~0.29）/ null fail-open 不拦且读数 null', () => {
  for (const tf of [
    { tradesPerSecSinceFirstBigBuy05: 0.29, marketCap: 12.48, top2HolderCircPct: 41.07 },
    { tradesPerSecSinceFirstBigBuy05: 0.2, marketCap: 15.42, top2HolderCircPct: 27.05 },
    { tradesPerSecSinceFirstBigBuy05: 0.05, marketCap: 20.04, top2HolderCircPct: 23.28 },
    { tradesPerSecSinceFirstBigBuy05: 0, marketCap: 20.41, top2HolderCircPct: 20.19 },
    {},
    { tradesPerSecSinceFirstBigBuy05: null },
    { tradesPerSecSinceFirstBigBuy05: NaN },
  ]) {
    const r = viaReg(QHLT.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g0 = row(r, ARM_CHURN);
    assert.strictEqual(g0.hit, false);
    assert.strictEqual(g0.activated, true);
    assert.strictEqual(g0.blocked, false);
    if (tf.tradesPerSecSinceFirstBigBuy05 === null || Number.isNaN(tf.tradesPerSecSinceFirstBigBuy05)) {
      assert.ok(String(g0.value).includes('—'), g0.value);
    }
  }
});
check('B5 hhr_weak_rebound_low 休眠：HHR rebound=7 不拦；high_hold_peak_dry 原 20 臂仍可命中；HHR 不激活 qhlt 臂', () => {
  let r = viaReg(HHR.policy, { reboundFromLow5sPct: 7 });
  assert.strictEqual(r.pass, true);
  { const g = row(r, ARM_REB); assert.strictEqual(g.hit, true); assert.strictEqual(g.activated, false); assert.strictEqual(g.blocked, false); }
  r = viaReg(HHR.policy, { reboundFromLow5sPct: 10.34, postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 15 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, 'high_hold_peak_dry');
  for (const a of [ARM_CHURN, ARM_MCAP, ARM_TOP2]) {
    const rr = viaReg(HHR.policy, { tradesPerSecSinceFirstBigBuy05: 99, marketCap: 5, top2HolderCircPct: 50, reboundFromLow5sPct: 10 });
    assert.strictEqual(rr.pass, true, a);
    assert.ok(!rr.arms.includes(a), a);
  }
});
check('B6 非目标类型不激活：其它 policy 下四臂极端值不拦（normal / organic / regular / HMCT / EPR / early_pullback）', () => {
  const tf = { tradesPerSecSinceFirstBigBuy05: 99, marketCap: 1, top2HolderCircPct: 99, reboundFromLow5sPct: 0 };
  for (const id of ['normal', 'mm_early_organic_momentum', 'market_maker_regular_pit', 'high_momentum_cool_turnover', 'epr_absorption', 'early_pullback_hold_refined']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = viaReg(pol, tf);
    for (const a of ALL_ARMS) {
      assert.ok(!r.arms.includes(a), `${id} 不得命中 ${a}`);
      assert.notStrictEqual(r.reason, a, `${id} reason 不得为 ${a}`);
    }
  }
});
check('B7 pruneInactiveArms：qhlt 仅 1 行（activated=true）；命中/放行三元组正确；HHR 仅 20 行', () => {
  const o1 = { ...engineOpts(QHLT.policy), pruneInactiveArms: true };
  const h1 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o1, trendFactors: { tradesPerSecSinceFirstBigBuy05: 0.33 } });
  assert.strictEqual(h1.gates.length, 1);
  assert.deepStrictEqual(h1.gates.map((g) => g.id), [ARM_CHURN]);
  assert.strictEqual(h1.pass, false);
  assert.strictEqual(h1.reason, ARM_CHURN);
  assert.deepStrictEqual(triple(h1, ARM_CHURN), [true, true, true]);
  const k1 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o1, trendFactors: { tradesPerSecSinceFirstBigBuy05: 0.29, marketCap: 3, top2HolderCircPct: 80 } });
  assert.strictEqual(k1.pass, true);
  assert.strictEqual(k1.gates.length, 1);
  assert.deepStrictEqual(triple(k1, ARM_CHURN), [false, true, false]);
  const o2 = { ...engineOpts(HHR.policy), pruneInactiveArms: true };
  const h2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o2, trendFactors: { reboundFromLow5sPct: 0 } });
  assert.strictEqual(h2.gates.length, 20);
  assert.strictEqual(h2.pass, true);
  assert.strictEqual(h2.reason, null);
});
check('B8 onlyHits：四臂未激活时只展示（rawHits 含、pass=true、activated=false）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { tradesPerSecSinceFirstBigBuy05: 99, marketCap: 5, top2HolderCircPct: 50, reboundFromLow5sPct: 0 } });
  for (const a of ALL_ARMS) assert.ok(r.rawHits.includes(a), a);
  assert.strictEqual(r.pass, true);
  for (const a of ALL_ARMS) assert.deepStrictEqual(triple(r, a), [true, false, false]);
});
check('B9 因子键均在 FA 键域（零新键）：tradesPerSecSinceFirstBigBuy05 / marketCap / top2HolderCircPct / reboundFromLow5sPct', () => {
  const keys = new FA({}).getFactorKeys();
  for (const k of ['tradesPerSecSinceFirstBigBuy05', 'marketCap', 'top2HolderCircPct', 'reboundFromLow5sPct']) assert.ok(keys.has(k), `FA 缺键 ${k}`);
});
check('B10 qhlt gateUsage/decideGateLayer：fp 激活单臂（usage.fp=true）/ af pass / cheat skip / bp skip 不变', () => {
  const act = GL.resolveGateActivation(QHLT.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, [ARM_CHURN]);
  assert.strictEqual(act.af, 'pass');
  assert.strictEqual(act.cheat, 'skip');
  assert.strictEqual(act.bp, 'skip');
  const u = GL.gateUsage(act);
  assert.strictEqual(u.fp, true);
  assert.strictEqual(u.af, false);
  assert.strictEqual(u.cheat, false);
  assert.strictEqual(u.bp, false);
});

console.log('C. 镜像 / 源码锁 / 主包零改动');
check('C1 前端镜像类别与后端逐项一致；模板 ?v=531', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
  assert.ok(m, '缺前端镜像标记块');
  const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
  const jsMap = Function(`"use strict"; return (${expr});`)();
  assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
  assert.strictEqual(jsMap[ARM_CHURN], 'liquidity');
  assert.strictEqual(jsMap[ARM_MCAP], 'liquidity');
  assert.strictEqual(jsMap[ARM_TOP2], 'participation');
  assert.strictEqual(jsMap[ARM_REB], 'entry');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出/路由 policy 字面', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS = 0.33;'));
  assert.ok(fp.includes('function armQuietHoldPostBigbuyChurnHigh(tf)'));
  assert.ok(fp.includes("const quietHoldPostBigbuyChurnHigh = evalArm('quiet_hold_post_bigbuy_churn_high', () => armQuietHoldPostBigbuyChurnHigh(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (quietHoldPostBigbuyChurnHighCode.length) onlyHits.push(...quietHoldPostBigbuyChurnHighCode);'));
  assert.ok(fp.includes("id: 'quiet_hold_post_bigbuy_churn_high', label: '活跃度流动性·首个大买单后换手仍高'"));
  assert.ok(fp.includes("quiet_hold_post_bigbuy_churn_high: ['quiet_hold_post_bigbuy_churn_high']"));
  assert.ok(fp.includes('QUIET_HOLD_POST_BIGBUY_CHURN_HIGH_MIN_TPS, armQuietHoldPostBigbuyChurnHigh,'));
  // 休眠臂代码/门码留档仍在
  assert.ok(fp.includes('const QUIET_HOLD_MCAP_LOW_MAX_BNB = 15;'));
  assert.ok(fp.includes('const QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT = 20;'));
  assert.ok(fp.includes('const HHR_WEAK_REBOUND_LOW_MAX_PCT = 7;'));
  assert.ok(fp.includes('QUIET_HOLD_MCAP_LOW_MAX_BNB, armQuietHoldMcapLow,'));
  assert.ok(fp.includes('QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, armQuietHoldTop2Concentrated,'));
  assert.ok(fp.includes('HHR_WEAK_REBOUND_LOW_MAX_PCT, armHhrWeakReboundLow,'));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['quiet_hold_post_bigbuy_churn_high'],"));
  assert.ok(!rs.includes("factorCheckArmActivate: ['quiet_hold_mcap_low', 'quiet_hold_top2_concentrated'],"));
  assert.ok(rs.includes("'high_hold_rise_concentration_low'],"));
  assert.ok(!rs.includes("'high_hold_rise_concentration_low', 'hhr_weak_rebound_low'],"));
});
check('C3 主包无新专属买腿 / 触发层零改动（四臂仅 policy 激活，非触发条件）', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  for (const a of ALL_ARMS) {
    assert.ok(!PACK_DEFINITION.buyLegs.some((l) => typeof l.condition === 'string' && l.condition.includes(a)), a);
  }
  for (const t of R.POINT_TYPES) {
    for (const a of ALL_ARMS) assert.ok(!String(t.condition || '').includes(a), `${t.id} condition 不得含 ${a}`);
  }
});

console.log(`\n_test_qhlt_filter_arms: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
