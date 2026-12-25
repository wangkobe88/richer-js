#!/usr/bin/env node
'use strict';
// P-20261225-0931-late-smart-inflow-ready（live loss case HYbunny 0x6b5801ff / market_maker_late_pit）
// 新增原子显式激活臂 mm_late_smart_inflow_ready = smartInflowReady === 1（拒；participation）
// 仅 market_maker_late_pit.policy.factorCheckArmActivate 末位激活（10→11 臂）；零新 FA 键；
// 恒 0/1 整数无 null；缺键/null/NaN/非数值/非 1 fail-open；FP183→FP184 / PT333→PT334；SPT8/主包 v185 不变。
// 独立臂码/常量（目标值 1）——不复用其它臂；ALL-types 该键为正 → 严禁跨类型激活（仅 late_pit）。
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

const ARM = 'mm_late_smart_inflow_ready';
const ID_LATE = 'market_maker_late_pit';
const LATE = R.POINT_TYPES.find((t) => t.id === ID_LATE);
const LATE_ORIG_10 = ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant'];
const LATE_ARMS_11 = [...LATE_ORIG_10, ARM];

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
check('A1 版本 FP184 / PT334 / SPT8 不变；常量 1；臂函数导出；门 120 / 激活臂 118；注册位置（前置登记保留旧尾部顺序锁）', () => {
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP184');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT334');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(FP.MM_LATE_SMART_INFLOW_READY_TARGET, 1);
  assert.strictEqual(typeof FP.armMmLateSmartInflowReady, 'function');
  assert.deepStrictEqual(FP.GATE_ARM_CODES[ARM], [ARM]);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES).length, 120);
  assert.strictEqual(FP.ACTIVATION_ONLY_ARM_CODES.size, 118);
  const actArr = [...FP.ACTIVATION_ONLY_ARM_CODES];
  assert.strictEqual(actArr[0], ARM, '激活臂集首位=新臂（前置登记，保留旧尾部顺序锁）');
  assert.strictEqual(actArr[1], 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[0], ARM);
  assert.strictEqual(Object.keys(FP.GATE_ARM_CODES)[1], 'quiet_hold_post_bigbuy_churn_high');
  assert.strictEqual(FP.factorGateCategory(ARM), 'participation');
  assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID[ARM], 'participation');
});
check('A2 真值表：smartInflowReady === 1 命中；0 不命中；null/缺键/undefined/NaN/Infinity/字符串/布尔/非 1 数值 fail-open', () => {
  for (const tf of [{ smartInflowReady: 1 }, { smartInflowReady: Number(1) }]) {
    const r = FP.armMmLateSmartInflowReady(tf);
    assert.strictEqual(r.hit, true, JSON.stringify(tf));
    assert.strictEqual(r.smartInflowReady, 1);
  }
  {
    const r = FP.armMmLateSmartInflowReady({ smartInflowReady: 0 });
    assert.strictEqual(r.hit, false, '0 不命中');
    assert.strictEqual(r.smartInflowReady, 0, '0 有证据零值（仍记录原值）');
  }
  for (const tf of [{}, null, undefined, { smartInflowReady: null }, { smartInflowReady: undefined }, { smartInflowReady: NaN }, { smartInflowReady: Infinity }, { smartInflowReady: -Infinity }, { smartInflowReady: '1' }, { smartInflowReady: '0' }, { smartInflowReady: true }, { smartInflowReady: false }, { smartInflowReady: {} }, { smartInflowReady: [] }]) {
    const r = FP.armMmLateSmartInflowReady(tf);
    assert.strictEqual(r.hit, false, JSON.stringify(tf));
    assert.strictEqual(r.smartInflowReady, null, JSON.stringify(tf));
  }
  for (const v of [2, 1.5, -1, 0.5]) {
    const r = FP.armMmLateSmartInflowReady({ smartInflowReady: v });
    assert.strictEqual(r.hit, false, '非 1 有限数值不命中 v=' + v);
    assert.strictEqual(r.smartInflowReady, v, '有限数值如实记录原值 v=' + v);
  }
});
check('A3 buildFactorGates 门行：第 5 行（FP183 四行之后）= 新臂；label/value/line/category 形状；缺键值 — / hit=false', () => {
  const r = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { smartInflowReady: 1 } });
  assert.strictEqual(r.gates.length, 120);
  assert.strictEqual(r.gates[4].id, ARM);
  const g = row(r, ARM);
  assert.strictEqual(g.label, '参与结构·后段坑落在接力涌入 60s 尾段');
  assert.ok(String(g.value).includes('1'), g.value);
  assert.ok(g.line.includes('smartInflowReady === 1') && g.line.includes('fail-open'), g.line);
  assert.strictEqual(g.hit, true);
  assert.strictEqual(g.category, 'participation');
  const r2 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: {} });
  const g2 = row(r2, ARM);
  assert.ok(String(g2.value).includes('—'), g2.value);
  assert.strictEqual(g2.hit, false);
  const r3 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { smartInflowReady: 0 } });
  const g3 = row(r3, ARM);
  assert.ok(String(g3.value).includes('0'), g3.value);
  assert.strictEqual(g3.hit, false);
  const r4 = FP.evaluateFactorPreBuy(cleanSnapshot(), { trendFactors: { smartInflowReady: '1' } });
  assert.strictEqual(row(r4, ARM).hit, false, '字符串 1 fail-open');
});
check('A4 CONFIRM_GATE_SKIP_ARM_CODES 登记：含新臂；对普通做市币 policy 零影响（普通 policy 不含新臂 → 剥离结果与旧 12 臂集逐位一致）', () => {
  assert.ok(FP.CONFIRM_GATE_SKIP_ARM_CODES.has(ARM));
  const reg = R.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
  assert.ok(!(reg.policy.factorCheckArmActivate || []).includes(ARM));
  const oldSkip = new Set([...FP.CONFIRM_GATE_SKIP_ARM_CODES].filter((c) => c !== ARM));
  const expected = { ...reg.policy, factorCheckArmActivate: reg.policy.factorCheckArmActivate.filter((c) => !oldSkip.has(c)) };
  assert.deepStrictEqual(FP.stripConfirmGateSkipArms(reg.policy), expected, '新增臂不在普通 policy → 剥离结果逐位不变');
});

console.log('B. 真 policy 激活 / 门三元组 / 非目标类型零影响');
check('B1 late_pit policy 11 臂末位=新臂（原 10 臂逐位不变）；其余类型零激活', () => {
  assert.strictEqual(LATE.policy.factorCheckArmActivate.length, 11);
  assert.deepStrictEqual(LATE.policy.factorCheckArmActivate, LATE_ARMS_11);
  assert.strictEqual(LATE.policy.factorCheckArms, 'skip');
  assert.strictEqual(LATE.policy.actFront, 'pass');
  assert.strictEqual(LATE.policy.cheatCheck, 'skip');
  assert.strictEqual(LATE.policy.buyPoint, 'stuffingOnly');
  assert.deepStrictEqual(activeOn(ARM), [ID_LATE]);
});
check('B2 late_pit 命中拒：ready=1 → pass=false reason=ARM、三元组 [true,true,true]、rawHits 含；0 放行；null/缺键/NaN/非数值 fail-open', () => {
  let r = viaReg(LATE.policy, { smartInflowReady: 1 });
  assert.strictEqual(r.pass, false);
  assert.strictEqual(r.reason, ARM);
  assert.deepStrictEqual(r.arms, [ARM]);
  assert.deepStrictEqual(triple(r, ARM), [true, true, true]);
  assert.ok(r.rawHits.includes(ARM));
  assert.strictEqual(r.pass, !r.gates.some((g) => g.blocked));
  for (const tf of [{ smartInflowReady: 0 }, { smartInflowReady: null }, {}, { smartInflowReady: NaN }, { smartInflowReady: '1' }, { smartInflowReady: true }, { smartInflowReady: 2 }, { smartInflowReady: Infinity }]) {
    const rr = viaReg(LATE.policy, tf);
    assert.strictEqual(rr.pass, true, JSON.stringify(tf));
    assert.strictEqual(rr.reason, null);
    const g = row(rr, ARM);
    assert.strictEqual(g.activated, true, '门激活（在本类型 policy 内）');
    assert.strictEqual(g.blocked, false);
    assert.strictEqual(g.hit, false);
  }
});
check('B3 非目标类型：smartInflowReady=1 不命中不拦、决策/门三元组与无该键逐位一致（normal / regular / organic / HMCT / EPR / early_pullback / shakeout / HHR / early_confirm）', () => {
  const ids = ['normal', 'market_maker_regular_pit', 'mm_early_organic_momentum', 'high_momentum_cool_turnover', 'epr_absorption', 'early_pullback_hold_refined', 'late_pit_shakeout_reclaim', 'high_hold_retail', 'mm_early_confirm'];
  const tfs = [{ smartInflowReady: 1 }, { smartInflowReady: 0 }, { smartInflowReady: null }];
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
      if (ga) {
        assert.strictEqual(ga.activated, false, `${id} 门行不激活`);
        assert.strictEqual(ga.blocked, false, `${id} 门行不拦`);
      }
    }
  }
});
check('B4 非目标类型政策逐位不变（除 late_pit 外零类型含新臂）', () => {
  for (const t of R.POINT_TYPES) {
    const list = ((t.policy || {}).factorCheckArmActivate) || [];
    if (t.id === ID_LATE) assert.deepStrictEqual(list, LATE_ARMS_11);
    else assert.ok(!list.includes(ARM), `${t.id} 不应含 ${ARM}`);
  }
  assert.deepStrictEqual(LATE.policy.factorCheckArmActivate.slice(0, 10), LATE_ORIG_10);
});
check('B5 pruneInactiveArms：late_pit 仅 11 行（全 activated；新臂居首）；命中/放行三元组正确', () => {
  const o = { ...engineOpts(LATE.policy), pruneInactiveArms: true };
  const h = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o, trendFactors: { smartInflowReady: 1 } });
  assert.strictEqual(h.gates.length, 11);
  assert.deepStrictEqual(h.gates.map((g) => g.id), [ARM, ...LATE_ORIG_10]);
  assert.strictEqual(h.pass, false);
  assert.strictEqual(h.reason, ARM);
  assert.deepStrictEqual(triple(h, ARM), [true, true, true]);
  const k = FP.evaluateFactorPreBuy(cleanSnapshot(), { ...o, trendFactors: { smartInflowReady: 0 } });
  assert.strictEqual(k.pass, true);
  assert.strictEqual(k.gates.length, 11);
  assert.deepStrictEqual(triple(k, ARM), [false, true, false]);
});
check('B6 零新 FA 键：smartInflowReady 在 FA 键域；门行/臂不写进触发判据与主包买腿', () => {
  const keys = new FA({}).getFactorKeys();
  assert.ok(keys.has('smartInflowReady'), 'FA 缺键 smartInflowReady');
  const { PACK_DEFINITION } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  assert.ok(!PACK_DEFINITION.buyLegs.some((l) => typeof l.condition === 'string' && l.condition.includes(ARM)));
  assert.ok(!PACK_DEFINITION.sellLegs.some((l) => typeof l.condition === 'string' && l.condition.includes(ARM)));
  for (const t of R.POINT_TYPES) assert.ok(!String(t.condition || '').includes(ARM), `${t.id} condition 不得含 ${ARM}`);
});

console.log('C. 镜像 / 源码锁 / 模板');
check('C1 前端镜像类别一致（participation）；模板 ?v=532', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src/web/static/js/experiment_signals.js'), 'utf8');
  const m = js.match(/\/\* FACTOR_GATE_CATEGORY_BY_ID:BEGIN \*\/([\s\S]*?)\/\* FACTOR_GATE_CATEGORY_BY_ID:END \*\//);
  assert.ok(m, '缺前端镜像标记块');
  const expr = m[1].slice(m[1].indexOf('=') + 1).trim().replace(/;$/, '');
  const jsMap = Function(`"use strict"; return (${expr});`)();
  assert.deepStrictEqual(jsMap, { ...FP.FACTOR_GATE_CATEGORY_BY_ID });
  assert.strictEqual(jsMap[ARM], 'participation');
  const html = fs.readFileSync(path.join(ROOT, 'src/web/templates/experiment_signals.html'), 'utf8');
  assert.ok(html.includes('experiment_signals.js?v=532'));
});
check('C2 源码锁：常量/臂函数/evalArm/onlyHits/门行/注册/导出/路由 policy 字面（仅 late_pit 一处）', () => {
  const fp = fs.readFileSync(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'), 'utf8');
  assert.ok(fp.includes('const MM_LATE_SMART_INFLOW_READY_TARGET = 1;'));
  assert.ok(fp.includes('function armMmLateSmartInflowReady(tf)'));
  assert.ok(fp.includes("const mmLateSmartInflowReady = evalArm('mm_late_smart_inflow_ready', () => armMmLateSmartInflowReady(opts.trendFactors || null));"));
  assert.ok(fp.includes('if (mmLateSmartInflowReadyCode.length) onlyHits.push(...mmLateSmartInflowReadyCode);'));
  assert.ok(fp.includes("id: 'mm_late_smart_inflow_ready', label: '参与结构·后段坑落在接力涌入 60s 尾段'"));
  assert.ok(fp.includes("mm_late_smart_inflow_ready: ['mm_late_smart_inflow_ready']"));
  assert.ok(fp.includes('MM_LATE_SMART_INFLOW_READY_TARGET, armMmLateSmartInflowReady,'));
  assert.ok(fp.includes("new Set(['mm_late_smart_inflow_ready', 'quiet_hold_post_bigbuy_churn_high',"));
  assert.ok(fp.includes("mm_late_smart_inflow_ready: 'participation'"));
  assert.ok(fp.includes("'mm_machine_net_buy_heavy', 'mm_late_smart_inflow_ready']);"), 'CONFIRM_GATE_SKIP_ARM_CODES 登记');
  const rs = fs.readFileSync(path.join(ROOT, 'src/market-analysis/point-type-router.js'), 'utf8');
  assert.ok(rs.includes("const POINT_TYPE_VERSION = 'PT334';"));
  assert.ok(rs.includes("factorCheckArmActivate: ['mm_late_no_pit_drop', 'mm_exact_roundtrip', 'mm_micro_bundle_streak', 'mm_uniform_buy_amount', 'mm_dev_partial_sell', 'mm_recent_block_rise', 'mm_top2_bundle_hold_low', 'mm_late_weak_rebound_pit', 'mm_small_bundle_share_high', 'mm_post_peak_small_buy_dominant', 'mm_late_smart_inflow_ready'],"));
  assert.strictEqual((rs.match(/'mm_late_smart_inflow_ready'/g) || []).length, 1, '路由源码新臂仅出现在 late_pit policy 一处');
});

console.log(`\n_test_mm_late_smart_inflow_ready_arm: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
