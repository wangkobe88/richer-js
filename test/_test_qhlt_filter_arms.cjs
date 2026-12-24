#!/usr/bin/env node
'use strict';
// P-20261224-0440Z-sellside A1 Round2 · quiet_hold_low_turnover 因子过滤三臂（FP182 / PT331）
//   quiet_hold_mcap_low = finite marketCap <= 15（拒；仅 quiet_hold_low_turnover 激活）
//   quiet_hold_top2_concentrated = finite top2HolderCircPct >= 20（拒；仅 quiet_hold_low_turnover 激活）
//   hhr_weak_rebound_low = finite reboundFromLow5sPct <= 7（拒；仅 high_hold_retail 激活）
//   三臂均 ACTIVATION_ONLY、单因子单阈值、null/缺键/非有限 fail-open；零新 FA 键；主包/触发层零改动。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

const ARM_MCAP = 'quiet_hold_mcap_low';
const ARM_TOP2 = 'quiet_hold_top2_concentrated';
const ARM_REB = 'hhr_weak_rebound_low';
const ID_QHLT = 'quiet_hold_low_turnover';
const ID_HHR = 'high_hold_retail';
const QHLT = R.POINT_TYPES.find((t) => t.id === ID_QHLT);
const HHR = R.POINT_TYPES.find((t) => t.id === ID_HHR);
const HHR_ORIG_20 = ['hhr_price_vs_mean180_low', 'high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'];
const ALL_ARMS = [ARM_MCAP, ARM_TOP2, ARM_REB];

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
check('A1 版本 FP182 / PT331 / SPT8 不变；常量 15 / 20 / 7；臂函数导出', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP182');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT331');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.QUIET_HOLD_MCAP_LOW_MAX_BNB, 15);
  assert.strictEqual(FP.QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, 20);
  assert.strictEqual(FP.HHR_WEAK_REBOUND_LOW_MAX_PCT, 7);
  assert.strictEqual(typeof FP.armQuietHoldMcapLow, 'function');
  assert.strictEqual(typeof FP.armQuietHoldTop2Concentrated, 'function');
  assert.strictEqual(typeof FP.armHhrWeakReboundLow, 'function');
});
check('A2 注册：三臂均在 ACTIVATION_ONLY / GATE_ARM_CODES 单码；首位依序 mcap/top2/hhr → organic_max；类别 liquidity/participation/entry', () => {
  for (const a of ALL_ARMS) {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has(a), a);
    assert.deepStrictEqual(FP.GATE_ARM_CODES[a], [a]);
  }
  const actArr = [...FP.ACTIVATION_ONLY_ARM_CODES];
  assert.deepStrictEqual(actArr.slice(0, 4), [ARM_MCAP, ARM_TOP2, ARM_REB, 'organic_max_block_buy_wallets_low']);
  const gateArr = Object.keys(FP.GATE_ARM_CODES);
  assert.deepStrictEqual(gateArr.slice(0, 4), [ARM_MCAP, ARM_TOP2, ARM_REB, 'organic_max_block_buy_wallets_low']);
  assert.strictEqual(FP.factorGateCategory(ARM_MCAP), 'liquidity');
  assert.strictEqual(FP.factorGateCategory(ARM_TOP2), 'participation');
  assert.strictEqual(FP.factorGateCategory(ARM_REB), 'entry');
  for (const a of ALL_ARMS) assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[a], FP.factorGateCategory(a));
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 118);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 116);
});
check('A3 mcap 真值表：<=15 命中（恰线 15 / 0 / 负数）；>15 放过；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [15, 14.99, 12, 0, -1]) {
    const r = FP.armQuietHoldMcapLow({ marketCap: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.marketCap, v);
  }
  for (const v of [15.01, 16.13, 20, 23.7]) {
    const r = FP.armQuietHoldMcapLow({ marketCap: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.marketCap, v);
  }
  for (const tf of [{}, null, { marketCap: null }, { marketCap: undefined }, { marketCap: NaN }, { marketCap: Infinity }, { marketCap: -Infinity }, { marketCap: '15' }, { marketCap: {} }]) {
    const r = FP.armQuietHoldMcapLow(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.marketCap, null);
  }
});
check('A4 top2 真值表：>=20 命中（恰线 20 / 25 / 100）；<20 放过；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [20, 20.01, 25, 100]) {
    const r = FP.armQuietHoldTop2Concentrated({ top2HolderCircPct: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.top2HolderCircPct, v);
  }
  for (const v of [19.99, 17.8, 9.0, 0]) {
    const r = FP.armQuietHoldTop2Concentrated({ top2HolderCircPct: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.top2HolderCircPct, v);
  }
  for (const tf of [{}, null, { top2HolderCircPct: null }, { top2HolderCircPct: undefined }, { top2HolderCircPct: NaN }, { top2HolderCircPct: Infinity }, { top2HolderCircPct: -Infinity }, { top2HolderCircPct: '20' }, { top2HolderCircPct: {} }]) {
    const r = FP.armQuietHoldTop2Concentrated(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.top2HolderCircPct, null);
  }
});
check('A5 rebound 真值表：<=7 命中（恰线 7 / 0 / 6.99）；>7 放过（含金狗我是羊 10.34）；null/缺键/NaN/非有限 fail-open', () => {
  for (const v of [7, 6.99, 3, 0]) {
    const r = FP.armHhrWeakReboundLow({ reboundFromLow5sPct: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.reboundFromLow5sPct, v);
  }
  for (const v of [7.01, 10.34, 15, 50]) {
    const r = FP.armHhrWeakReboundLow({ reboundFromLow5sPct: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.reboundFromLow5sPct, v);
  }
  for (const tf of [{}, null, { reboundFromLow5sPct: null }, { reboundFromLow5sPct: undefined }, { reboundFromLow5sPct: NaN }, { reboundFromLow5sPct: Infinity }, { reboundFromLow5sPct: -Infinity }, { reboundFromLow5sPct: '7' }, { reboundFromLow5sPct: {} }]) {
    const r = FP.armHhrWeakReboundLow(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.reboundFromLow5sPct, null);
  }
});
check('A6 buildFactorGates 门行：前三行依序三臂；label/value/line/hit/category 形状正确；总门行 118', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { marketCap: 15, top2HolderCircPct: 20, reboundFromLow5sPct: 7 } });
  assert.strictEqual(r.gates.length, 118);
  assert.deepStrictEqual(r.gates.slice(0, 3).map((g) => g.id), [ARM_MCAP, ARM_TOP2, ARM_REB]);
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
  // 缺键门值 '-'、hit=false
  const r2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: {} });
  assert.ok(row(r2, ARM_MCAP).value.includes('—'));
  assert.strictEqual(row(r2, ARM_MCAP).hit, false);
});

console.log('B. 真 policy 激活 / 门三元组 / 其它类型不激活');
check('B1 qhlt policy 两臂（保持 skip/pass/skip/skip）；HHR policy 21 臂（原 20 臂顺序逐字不变 + 本臂末位）', () => {
  assert.deepStrictEqual(QHLT.policy, {
    factorCheckArms: 'skip',
    factorCheckArmActivate: [ARM_MCAP, ARM_TOP2],
    actFront: 'pass',
    cheatCheck: 'skip',
    buyPoint: 'skip',
  });
  assert.strictEqual(HHR.policy.factorCheckArms, 'skip');
  assert.strictEqual(HHR.policy.actFront, 'pass');
  assert.strictEqual(HHR.policy.cheatCheck, 'skip');
  assert.strictEqual(HHR.policy.buyPoint, 'stuffingOnly');
  assert.strictEqual(HHR.policy.factorCheckArmActivate.length, 21);
  assert.deepStrictEqual(HHR.policy.factorCheckArmActivate.slice(0, 20), HHR_ORIG_20);
  assert.strictEqual(HHR.policy.factorCheckArmActivate[20], ARM_REB);
});
check('B2 每臂仅目标 policy 激活：qhlt 两臂仅在 quiet_hold_low_turnover；hhr 臂仅在 high_hold_retail', () => {
  assert.deepStrictEqual(activeOn(ARM_MCAP), [ID_QHLT]);
  assert.deepStrictEqual(activeOn(ARM_TOP2), [ID_QHLT]);
  assert.deepStrictEqual(activeOn(ARM_REB), [ID_HHR]);
  for (const t of R.POINT_TYPES) {
    if (t.id === ID_QHLT) continue;
    const pol = t.policy || {};
    assert.ok(!((pol.factorCheckArmActivate || []).includes(ARM_MCAP)), `非目标 ${t.id} 不得激活 mcap_low`);
    assert.ok(!((pol.factorCheckArmActivate || []).includes(ARM_TOP2)), `非目标 ${t.id} 不得激活 top2_concentrated`);
  }
});
check('B3 qhlt 命中拒：mcap=15 / top2=20 各自 reason=本臂、三元组 [true,true,true]；30/20 时 reason=mcap_low（链序靠前）', () => {
  let r = viaReg(QHLT.policy, { marketCap: 15, top2HolderCircPct: 9 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_MCAP);
  assert.ok(r.arms.includes(ARM_MCAP));
  assert.deepStrictEqual(triple(r, ARM_MCAP), [true, true, true]);
  assert.deepStrictEqual(triple(r, ARM_TOP2), [false, true, false]);
  r = viaReg(QHLT.policy, { marketCap: 20, top2HolderCircPct: 20 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_TOP2);
  assert.deepStrictEqual(triple(r, ARM_TOP2), [true, true, true]);
  r = viaReg(QHLT.policy, { marketCap: 15, top2HolderCircPct: 20 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_MCAP);
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
});
check('B4 qhlt 放行：金狗因子（mcap 16.13~23.70 / top2 9.0~17.8）不拦；缺键/null/NaN fail-open 不拦且读数 null', () => {
  for (const tf of [
    { marketCap: 16.13, top2HolderCircPct: 17.8 },
    { marketCap: 23.7, top2HolderCircPct: 9.0 },
    { marketCap: 15.01, top2HolderCircPct: 19.99 },
    {},
    { marketCap: null, top2HolderCircPct: null },
    { marketCap: NaN, top2HolderCircPct: NaN },
  ]) {
    const r = viaReg(QHLT.policy, tf);
    assert.strictEqual(r.pass, true, JSON.stringify(tf));
    assert.strictEqual(r.reason, null);
    const g1 = row(r, ARM_MCAP);
    assert.strictEqual(g1.hit, false);
    assert.strictEqual(g1.activated, true);
    assert.strictEqual(g1.blocked, false);
    assert.strictEqual(row(r, ARM_TOP2).activated, true);
    assert.strictEqual(row(r, ARM_REB).activated, false, 'hhr 臂不在 qhlt policy');
  }
});
check('B5 HHR 命中拒：rebound=7 拒 reason=本臂；10.34（我是羊）放行；HHR 原 20 臂行为不变（high_hold_peak_dry 仍可命中）', () => {
  let r = viaReg(HHR.policy, { reboundFromLow5sPct: 7 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM_REB);
  assert.deepStrictEqual(triple(r, ARM_REB), [true, true, true]);
  r = viaReg(HHR.policy, { reboundFromLow5sPct: 10.34 });
  assert.strictEqual(r.pass, true);
  assert.strictEqual(row(r, ARM_REB).hit, false);
  assert.strictEqual(row(r, ARM_REB).activated, true);
  r = viaReg(HHR.policy, { reboundFromLow5sPct: 10.34, postPeakLiqPct: 8, athVsLaunchPct: 100, relTrades60s: 15 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, 'high_hold_peak_dry');
  // HHR 不激活 qhlt 两臂
  for (const a of [ARM_MCAP, ARM_TOP2]) {
    const rr = viaReg(HHR.policy, { marketCap: 5, top2HolderCircPct: 50, reboundFromLow5sPct: 10 });
    assert.strictEqual(rr.pass, true, a);
    assert.ok(!rr.arms.includes(a), a);
  }
});
check('B6 非目标类型不激活：其它 policy 下三臂极端值不拦（normal / organic / regular / HMCT / EPR / early_pullback）', () => {
  const tf = { marketCap: 1, top2HolderCircPct: 99, reboundFromLow5sPct: 0 };
  for (const id of ['normal', 'mm_early_organic_momentum', 'market_maker_regular_pit', 'high_momentum_cool_turnover', 'epr_absorption', 'early_pullback_hold_refined']) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    const r = viaReg(pol, tf);
    for (const a of ALL_ARMS) {
      assert.ok(!r.arms.includes(a), `${id} 不得命中 ${a}`);
      assert.notStrictEqual(r.reason, a, `${id} reason 不得为 ${a}`);
    }
  }
});
check('B7 pruneInactiveArms：qhlt 仅 2 行（activated=true）；命中/放行三元组正确；HHR 仅 21 行', () => {
  const o1 = { ...engineOpts(QHLT.policy), pruneInactiveArms: true };
  const h1 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o1, trendFactors: { marketCap: 15 } });
  assert.strictEqual(h1.gates.length, 2);
  assert.deepStrictEqual(h1.gates.map((g) => g.id), [ARM_MCAP, ARM_TOP2]);
  assert.strictEqual(h1.pass, false);
  assert.strictEqual(h1.reason, ARM_MCAP);
  assert.deepStrictEqual(triple(h1, ARM_MCAP), [true, true, true]);
  const k1 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o1, trendFactors: { marketCap: 16, top2HolderCircPct: 10 } });
  assert.strictEqual(k1.pass, true);
  assert.strictEqual(k1.gates.length, 2);
  assert.deepStrictEqual(triple(k1, ARM_MCAP), [false, true, false]);
  const o2 = { ...engineOpts(HHR.policy), pruneInactiveArms: true };
  const h2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o2, trendFactors: { reboundFromLow5sPct: 0 } });
  assert.strictEqual(h2.gates.length, 21);
  assert.strictEqual(h2.pass, false);
  assert.strictEqual(h2.reason, ARM_REB);
});
check('B8 onlyHits：三臂未激活时只展示（rawHits 含、pass=true、activated=false）', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { marketCap: 5, top2HolderCircPct: 50, reboundFromLow5sPct: 0 } });
  assert.ok(r.rawHits.includes(ARM_MCAP) && r.rawHits.includes(ARM_TOP2) && r.rawHits.includes(ARM_REB));
  assert.strictEqual(r.pass, true);
  for (const a of ALL_ARMS) assert.deepStrictEqual(triple(r, a), [true, false, false]);
});
check('B9 因子键均在 FA 键域（零新键）：marketCap / top2HolderCircPct / reboundFromLow5sPct', () => {
  const keys = new FA({}).getFactorKeys();
  for (const k of ['marketCap', 'top2HolderCircPct', 'reboundFromLow5sPct']) assert.ok(keys.has(k), `FA 缺键 ${k}`);
});
check('B10 qhlt gateUsage/decideGateLayer：fp 激活两臂（usage.fp=true）/ af pass / cheat skip / bp skip 不变', () => {
  const act = GL.resolveGateActivation(QHLT.policy);
  assert.strictEqual(act.fp, 'skip');
  assert.deepStrictEqual(act.fpActiveArms, [ARM_MCAP, ARM_TOP2]);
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
check('C1 前端镜像类别与后端逐项一致；模板 ?v=530', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
  assert.ok(m, '缺前端镜像标记块');
  const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
  const jsMap = Function(`"use strict"; return (${expr});`)();
  assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
  assert.strictEqual(jsMap[ARM_MCAP], 'liquidity');
  assert.strictEqual(jsMap[ARM_TOP2], 'participation');
  assert.strictEqual(jsMap[ARM_REB], 'entry');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=530'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出/路由 policy 字面', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const QUIET_HOLD_MCAP_LOW_MAX_BNB = 15;'));
  assert.ok(fp.includes('const QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT = 20;'));
  assert.ok(fp.includes('const HHR_WEAK_REBOUND_LOW_MAX_PCT = 7;'));
  assert.ok(fp.includes('function armQuietHoldMcapLow(tf)'));
  assert.ok(fp.includes('function armQuietHoldTop2Concentrated(tf)'));
  assert.ok(fp.includes('function armHhrWeakReboundLow(tf)'));
  assert.ok(fp.includes("const quietHoldMcapLow = evalArm('quiet_hold_mcap_low', () => armQuietHoldMcapLow(opts.trendFactors || null));"));
  assert.ok(fp.includes("const quietHoldTop2Concentrated = evalArm('quiet_hold_top2_concentrated', () => armQuietHoldTop2Concentrated(opts.trendFactors || null));"));
  assert.ok(fp.includes("const hhrWeakReboundLow = evalArm('hhr_weak_rebound_low', () => armHhrWeakReboundLow(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (quietHoldMcapLowCode.length) onlyHits.push(...quietHoldMcapLowCode);'));
  assert.ok(fp.includes('if (quietHoldTop2ConcentratedCode.length) onlyHits.push(...quietHoldTop2ConcentratedCode);'));
  assert.ok(fp.includes('if (hhrWeakReboundLowCode.length) onlyHits.push(...hhrWeakReboundLowCode);'));
  assert.ok(fp.includes("id: 'quiet_hold_mcap_low', label: '活跃度流动性·安静站住买点市值过小'"));
  assert.ok(fp.includes("id: 'quiet_hold_top2_concentrated', label: '参与结构·前两大持币集中度过高'"));
  assert.ok(fp.includes("id: 'hhr_weak_rebound_low', label: '点位形态·买点前5秒自低点弱反弹'"));
  assert.ok(fp.includes("quiet_hold_mcap_low: ['quiet_hold_mcap_low']"));
  assert.ok(fp.includes("quiet_hold_top2_concentrated: ['quiet_hold_top2_concentrated']"));
  assert.ok(fp.includes("hhr_weak_rebound_low: ['hhr_weak_rebound_low']"));
  assert.ok(fp.includes('QUIET_HOLD_MCAP_LOW_MAX_BNB, armQuietHoldMcapLow,'));
  assert.ok(fp.includes('QUIET_HOLD_TOP2_CONCENTRATED_MIN_PCT, armQuietHoldTop2Concentrated,'));
  assert.ok(fp.includes('HHR_WEAK_REBOUND_LOW_MAX_PCT, armHhrWeakReboundLow,'));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT331';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['quiet_hold_mcap_low', 'quiet_hold_top2_concentrated'],"));
  assert.ok(rs.includes("'high_hold_rise_concentration_low', 'hhr_weak_rebound_low'],"));
});
check('C3 主包无新专属买腿 / 触发层零改动（三臂仅 policy 激活，非触发条件）', () => {
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  for (const a of ALL_ARMS) {
    assert.ok(!PACK_DEFINITION.buyLegs.some((l) => typeof l.condition === 'string' && l.condition.includes(a)), a);
  }
  for (const t of R.POINT_TYPES) {
    assert.ok(!String(t.condition || '').includes('quiet_hold_mcap_low'));
    assert.ok(!String(t.condition || '').includes('quiet_hold_top2_concentrated'));
    assert.ok(!String(t.condition || '').includes('hhr_weak_rebound_low'));
  }
});

console.log(`\n_test_qhlt_filter_arms: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
