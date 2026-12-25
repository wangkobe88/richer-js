#!/usr/bin/env node
'use strict';
// P-20261225-0551-late-famous-sell-pending（SolarCity live loss case / market_maker_late_pit）
// 新增原子显式激活臂 mm_late_famous_sell_pending = finite famousSellPendingSec <= 45（拒；dumping）
// 仅 market_maker_late_pit.policy.factorCheckArmActivate 末位激活（10→11 臂）；零新 FA 键；
// null/缺键/NaN/字符串/Infinity fail-open；FP183→FP184 / PT333→PT334；SPT8/主包 v185 不变。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

const ARM = 'mm_late_famous_sell_pending';
const ID_LATE = 'market_maker_late_pit';
const ID_HHR = 'high_hold_retail';
const LATE = R.POINT_TYPES.find((t) => t.id === ID_LATE);
const HHR = R.POINT_TYPES.find((t) => t.id === ID_HHR);
const LATE_ORIG_10 = ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'];
const LATE_ARMS_11 = [...LATE_ORIG_10, ARM];
const HHR_ORIG_20 = ['hhr_price_vs_mean180_low', 'high_hold_peak_dry', 'high_hold_long_gap', 'high_hold_60s_band', 'high_hold_mean180_premium', 'high_hold_thin_roundtrip', 'high_hold_thin_turnover', 'high_hold_ma60_deep_fall', 'high_hold_near_peak_high_cap', 'high_hold_holder_shrink', 'high_hold_gap90', 'high_hold_launch_mcap_dump', 'high_hold_sell_tick_heavy', 'high_hold_act90_heavy', 'high_hold_anchor_whale_buy', 'high_hold_net_buy_negative', 'high_hold_sybil_cluster_overhang', 'high_hold_burst_wave_sell_heavy', 'high_hold_launch_big_buy_thin', 'high_hold_rise_concentration_low'];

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

console.log('A. 版本 / 常量 / 注册 / 真值表 / 门行');
check('A1 版本 FP184 / PT334 / SPT8 不变；常量 45；臂函数导出；门 120 / 激活臂 118', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_LATE_FAMOUS_SELL_PENDING_MAX_SEC, 45);
  assert.strictEqual(typeof FP.armMmLateFamousSellPending, 'function');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  const actArr = [...FP.ACTIVATION_ONLY_ARM_CODES];
  assert.strictEqual(actArr[0], ARM, '激活臂集首位=新臂（与 FP183 同款前置登记，保留旧尾部顺序锁）');
  assert.strictEqual(actArr[1], 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM, '门码首位=新臂（与激活集同款前置登记）');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[1], 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual(FP.factorGateCategory(ARM), 'dumping');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'dumping');
});
check('A2 真值表：famousSellPendingSec <= 45 命中（恰线 45 / 44.999 / 28 / 15.8 / 3 / 0 / 负值）；>45 放过（45.1 / 61.4 / 91.5 / 107.2）；null/缺键/NaN/字符串/Infinity fail-open', () => {
  for (const v of [45, 44.999, 28, 15.8, 3, 0, -1]) {
    const r = FP.armMmLateFamousSellPending({ famousSellPendingSec: v });
    assert.strictEqual(r.hit, true, `v=${v}`);
    assert.strictEqual(r.famousSellPendingSec, v);
  }
  for (const v of [45.1, 45.0001, 46.1, 61.4, 91.5, 107.2]) {
    const r = FP.armMmLateFamousSellPending({ famousSellPendingSec: v });
    assert.strictEqual(r.hit, false, `v=${v}`);
    assert.strictEqual(r.famousSellPendingSec, v);
  }
  for (const tf of [{}, null, undefined, { famousSellPendingSec: null }, { famousSellPendingSec: undefined }, { famousSellPendingSec: NaN }, { famousSellPendingSec: Infinity }, { famousSellPendingSec: -Infinity }, { famousSellPendingSec: '28' }, { famousSellPendingSec: '45' }, { famousSellPendingSec: {} }, { famousSellPendingSec: [] }]) {
    const r = FP.armMmLateFamousSellPending(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.famousSellPendingSec, null, JSON.stringify(tf));
  }
});
check('A3 buildFactorGates 门行：第 5 行（FP183 四行之后）= 新臂；label/value/line/category 形状；缺键值 — / hit=false', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { famousSellPendingSec: 28 } });
  assert.strictEqual(r.gates.length, 120);
  assert.strictEqual(r.gates[4].id, ARM, '门行第 5 位=新臂（FP183 四行之后，保持旧门行距尾位置不变）');
  const g = row(r, ARM);
  assert.strictEqual(g.label, '砸盘出货·famous 卖出未回补派发窗');
  assert.ok(String(g.value).includes('28s'), g.value);
  assert.ok(g.line.includes('famousSellPendingSec <= 45') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'dumping');
  const r2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: {} });
  const g2 = row(r2, ARM);
  assert.ok(String(g2.value).includes('—'), g2.value);
  assert.strictEqual(g2.hit, false);
  const r3 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { famousSellPendingSec: 45.1 } });
  assert.strictEqual(row(r3, ARM).hit, false);
});

console.log('B. 真 policy 激活 / 门三元组 / 非目标类型零影响');
check('B1 late_pit policy 11 臂末位=新臂（原 10 臂逐位不变）；其余类型零激活；HHR policy 20 臂不变', () => {
  assert.strictEqual(LATE.policy.factorCheckArmActivate.length, 11);
  assert.deepStrictEqual(LATE.policy.factorCheckArmActivate, LATE_ARMS_11);
  assert.strictEqual(LATE.policy.factorCheckArms, 'skip');
  assert.strictEqual(LATE.policy.actFront, 'pass');
  assert.strictEqual(LATE.policy.cheatCheck, 'skip');
  assert.strictEqual(LATE.policy.buyPoint, 'stuffingOnly');
  assert.deepStrictEqual(activeOn(ARM), [ID_LATE]);
  assert.strictEqual(HHR.policy.factorCheckArmActivate.length, 20);
  assert.deepStrictEqual(HHR.policy.factorCheckArmActivate, HHR_ORIG_20);
  assert.strictEqual(FP.HIGH_HOLD_NET_BUY_NEGATIVE_MAX_PCT, 15, 'HHR 同键族臂阈值不变');
  assert.ok(HHR.policy.factorCheckArmActivate.includes('high_hold_net_buy_negative'));
});
check('B2 late_pit 命中拒：fsp=28 → pass=false reason=ARM、三元组 [true,true,true]、rawHits 含；45 命中 / 45.1 放行 / null 与缺键 fail-open', () => {
  let r = viaReg(LATE.policy, { famousSellPendingSec: 28 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(r.arms, [ARM]);
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
  assert.ok(r.rawHits.includes(ARM));
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
  r = viaReg(LATE.policy, { famousSellPendingSec: 45 });
  assert.deepStrictEqual([r.pass, r.reason], [false, ARM]);
  for (const tf of [{ famousSellPendingSec: 45.1 }, { famousSellPendingSec: 61.4 }, { famousSellPendingSec: null }, {}, { famousSellPendingSec: NaN }, { famousSellPendingSec: '28' }, { famousSellPendingSec: Infinity }]) {
    const rr = viaReg(LATE.policy, tf);
    assert.strictEqual(rr.pass, true, JSON.stringify(tf));
    assert.strictEqual(rr.reason, null);
    const g = row(rr, ARM);
    assert.strictEqual(g.activated, true);
    assert.strictEqual(g.blocked, false);
    assert.strictEqual(g.hit, false);
  }
});
check('B3 非目标类型：极端值 fsp=0 不命中不拦、决策/门三元组与无该键逐位一致（normal / HHR / regular / organic / HMCT / EPR / early_pullback / shakeout）', () => {
  const ids = ['normal', ID_HHR, 'market_maker_regular_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'epr_absorption', 'early_pullback_hold_refined', 'late_pit_shakeout_reclaim'];
  const tfs = [{ famousSellPendingSec: 0 }, { famousSellPendingSec: 45 }, { famousSellPendingSec: null }];
  for (const id of ids) {
    const pol = R.POINT_TYPES.find((t) => t.id === id).policy;
    assert.ok(!((pol || {}).factorCheckArmActivate || []).includes(ARM), `${id} 不得激活 ${ARM}`);
    for (const tf of tfs) {
      const a = viaReg(pol, tf);
      const b = viaReg(pol, {});
      assert.ok(!a.arms.includes(ARM), `${id} 不得命中 ${ARM}`);
      assert.notStrictEqual(a.reason, ARM, `${id} reason 不得为 ${ARM}`);
      assert.deepStrictEqual([a.pass, a.reason, a.arms], [b.pass, b.reason, b.arms], `${id} ${JSON.stringify(tf)} 决策须与无该键逐位一致`);
      const ga = row(a, ARM);
      assert.strictEqual(ga.activated, false, `${id} 门行不激活`);
      assert.strictEqual(ga.blocked, false, `${id} 门行不拦`);
    }
  }
});
check('B4 非目标类型政策逐位不变（除 late_pit 外零类型含新臂，且 late_pit 除末位外与旧 10 臂一致）', () => {
  for (const t of R.POINT_TYPES) {
    const list = ((t.policy || {}).factorCheckArmActivate) || [];
    if (t.id === ID_LATE) assert.deepStrictEqual(list, LATE_ARMS_11);
    else assert.ok(!list.includes(ARM), `${t.id} 不应含 ${ARM}`);
  }
  // late_pit 除新臂外的 10 臂顺序与旧版逐位一致
  assert.deepStrictEqual(LATE.policy.factorCheckArmActivate.slice(0, 10), LATE_ORIG_10);
});
check('B5 pruneInactiveArms：late_pit 仅 11 行（全 activated）；命中/放行三元组正确', () => {
  const o = { ...engineOpts(LATE.policy), pruneInactiveArms: true };
  const h = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o, trendFactors: { famousSellPendingSec: 28 } });
  assert.strictEqual(h.gates.length, 11);
  assert.deepStrictEqual(h.gates.map((g) => g.id), [ARM, ...LATE_ORIG_10]);
  assert.strictEqual(h.pass, false);
  assert.strictEqual(h.reason, ARM);
  assert.deepStrictEqual(triple(h, ARM), [true, true, true]);
  const k = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o, trendFactors: { famousSellPendingSec: 61.4 } });
  assert.strictEqual(k.pass, true);
  assert.strictEqual(k.gates.length, 11);
  assert.deepStrictEqual(triple(k, ARM), [false, true, false]);
});
check('B6 零新 FA 键：famousSellPendingSec 在 FA 键域；门行/臂不写进触发判据与主包买腿', () => {
  const keys = new FA({}).getFactorKeys();
  assert.ok(keys.has('famousSellPendingSec'), 'FA 缺键 famousSellPendingSec');
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  assert.ok(!PACK_DEFINITION.buyLegs.some((l) => typeof l.condition === 'string' && l.condition.includes(ARM)));
  for (const t of R.POINT_TYPES) assert.ok(!String(t.condition || '').includes(ARM), `${t.id} condition 不得含 ${ARM}`);
});

console.log('C. 镜像 / 源码锁 / 模板');
check('C1 前端镜像类别一致（dumping）；模板 ?v=532', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
  assert.ok(m, '缺前端镜像标记块');
  const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
  const jsMap = Function(`"use strict"; return (${expr});`)();
  assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
  assert.strictEqual(jsMap[ARM], 'dumping');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出/路由 policy 字面', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const MM_LATE_FAMOUS_SELL_PENDING_MAX_SEC = 45;'));
  assert.ok(fp.includes('function armMmLateFamousSellPending(tf)'));
  assert.ok(fp.includes("const mmLateFamousSellPending = evalArm('mm_late_famous_sell_pending', () => armMmLateFamousSellPending(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (mmLateFamousSellPendingCode.length) onlyHits.push(...mmLateFamousSellPendingCode);'));
  assert.ok(fp.includes("id: 'mm_late_famous_sell_pending', label: '砸盘出货·famous 卖出未回补派发窗'"));
  assert.ok(fp.includes("mm_late_famous_sell_pending: ['mm_late_famous_sell_pending']"));
  assert.ok(fp.includes('MM_LATE_FAMOUS_SELL_PENDING_MAX_SEC, armMmLateFamousSellPending,'));
  assert.ok(fp.includes("new Set(['mm_late_famous_sell_pending', 'quiet_hold_post_bigbuy_churn_high',"));
  assert.ok(fp.includes("mm_late_famous_sell_pending: 'dumping'"));
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_late_famous_sell_pending'],"));
  assert.strictEqual((rs.match(/'mm_late_famous_sell_pending'/g) || []).length, 1, '路由源码新臂仅出现在 late_pit policy 一处');
});

console.log(`\n_test_mm_late_famous_sell_pending_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
