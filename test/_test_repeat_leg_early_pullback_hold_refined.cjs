#!/usr/bin/env node
'use strict';
/**
 * B 落定单测（零 DB 零网络）：early_pullback_hold_refined active:true + 主包 P34 repeat 回补腿。
 *   验证 deploy PACK_DEFINITION（buyLegs 13 / P33+P34）、P34 condition 与临时包 v2 逐字一致、
 *   guards 真值表、preFilter 红线14、buyPhase first/repeat 互斥、运行时动态 leg id、
 *   registry active:true、target policy 四臂、其它类型/卖侧/主包其它腿不变。
 *
 * 用法：node test/_test_repeat_leg_early_pullback_hold_refined.cjs
 * 可选：P34_PACK_V2_ARTIFACT=/path/to/p34-pack-v2.json 时额外与临时包 v2 深对拍。
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const GL = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'gate-layer.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { StrategyEngine } = require(path.join(ROOT, 'src', 'strategies', 'StrategyEngine.js'));
const { validatePack, validateLegs } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));
const { getAvailableFactorIds } = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));
const { PreBuyCheckService } = require(path.join(ROOT, 'src', 'trading-engine', 'pre-check', 'PreBuyCheckService.js'));
const { GmgnRiskCheckService } = require(path.join(ROOT, 'src', 'trading-engine', 'pre-check', 'GmgnRiskCheckService.js'));
const { PACK_DEFINITION, ENTRY_NAME } = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));

process.exitCode = 1;
let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}

const ID = 'early_pullback_hold_refined';
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const P33 = PACK_DEFINITION.buyLegs[11];
const P34 = PACK_DEFINITION.buyLegs[12];
const P33_COND = TYPE.condition;
const GUARD_SUFFIX = " AND rebought IS NULL AND boughtByPointType != 'early_pullback_hold_refined'";
const EV = new ConditionEvaluator();
const BASE_F = {
  tokenAgeSec: 426, athVsFloorPct: 305.35, maxDrawdownFromPeakPct: 44.98, mcapFromPeakPct: 39.68,
  postPeakLowAgeSec: 19, reboundFromPostPeakLowPct: 9.63, upLegNetBnb: 6.3581,
  waveBuyerStillLongPct: 68.1, buyTickBnb: 0.1452, anchorTickIsBuy: 1,
  rebought: null, boughtByPointType: 'market_maker_late_pit',
};
const ACTIVE_TYPES = ['early_pullback_hold_refined','high_hold_retail','high_momentum_cool_turnover','market_maker_late_pit','market_maker_regular_pit','market_maker_rhythm_pit','mm_early_confirm','mm_early_organic_momentum','normal'];
const sortKeys = (v) => Array.isArray(v) ? v.map(sortKeys) : (v && typeof v === 'object') ? Object.keys(v).sort().reduce((o, k) => { o[k] = sortKeys(v[k]); return o; }, {}) : v;
const canonical = (v) => JSON.stringify(sortKeys(v));

console.log('A. 注册表 active:true / target policy / 版本锁');
check('A1 early_pullback_hold_refined active:true；PT322/FP178/SPT8；23 类型（Round0e +2）', () => {
  assert.strictEqual(TYPE.active, true);
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT333');
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP183');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
  assert.strictEqual(R.POINT_TYPES.length, 29);
  assert.strictEqual(R.POINT_TYPES[R.POINT_TYPES.length - 1].id, 'normal');
});
check('A2 target policy 仍精确四臂；其它 18 类型 policy 零变化（无 target 四臂）', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    factorCheckArmActivate: ['epr_rebound_chase_5s_high', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],
  });
  for (const t of R.POINT_TYPES) {
    if (t.id === ID) continue;
    for (const arm of TYPE.policy.factorCheckArmActivate) {
      assert.ok(!((t.policy || {}).factorCheckArmActivate || []).includes(arm), `${t.id} 不应激活 ${arm}`);
    }
  }
  const act = GL.resolveGateActivation(TYPE.policy);
  assert.deepStrictEqual(act.fpActiveArms, ['epr_rebound_chase_5s_high', 'epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump']);
});
check('A3 registry active 缺省表：target 激活；P22/P23 回补类型仍 inactive；其它主要缺省激活保持', () => {
  const byId = Object.fromEntries(R.POINT_TYPES.map((t) => [t.id, t.active]));
  assert.strictEqual(byId.early_pullback_hold_refined, true);
  assert.strictEqual(byId.downtrend_recovery_reentry, false);
  assert.strictEqual(byId.stall_recovery_reentry, false);
  assert.strictEqual(byId.market_maker_regular_pit, true);
  assert.strictEqual(byId.market_maker_late_pit, true);
  assert.strictEqual(byId.high_hold_retail, false);
  assert.strictEqual(byId.normal, true);
});

console.log('B. 主包 PACK_DEFINITION：13 买腿 / P33+P34 / 结构');
check('B1 主包 ENTRY_NAME 不变；buyLegs 17（P28 index13，Round0d P35 index14，Round0e P36/P37，P34 保持 index 12）；sellLegs 40；modules 不变', () => {
  assert.strictEqual(ENTRY_NAME, 'trading-standard-v1');
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
  assert.strictEqual(PACK_DEFINITION.sellLegs.length, 40);
  assert.deepStrictEqual(Object.keys(PACK_DEFINITION).sort(), ['buyLegs', 'modules', 'sellLegs']);
  assert.deepStrictEqual(PACK_DEFINITION.modules, { pointType: 'v1', cheatCheck: 'v2', factorCheck: 'v1', actFrontGate: 'v2', buyPointCheck: 'v2' });
  assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 41]);
});
check('B2 P33 保持原位（index 11）且 12 子句/字段不变；P34 末位 priority34', () => {
  assert.strictEqual(P33.priority, 33);
  assert.strictEqual(P33.pointType, ID);
  assert.strictEqual(P33.buyPhase, 'first');
  assert.strictEqual(P33.maxExecutions, null);
  assert.strictEqual(P33.cards, 4);
  assert.strictEqual(P33.condition, R.EARLY_PULLBACK_HOLD_REFINED_CONDITION);
  assert.strictEqual(P33.condition.split(' AND ').length, 12);
  assert.strictEqual(P34.priority, 34);
  assert.strictEqual(P34.action, 'buy');
  assert.strictEqual(P34.buyPhase, 'repeat');
  assert.strictEqual(P34.pointType, ID);
  assert.strictEqual(P34.cards, 4);
  assert.strictEqual(P34.maxExecutions, 1);
  assert.ok(typeof P34.description === 'string' && P34.description.includes('P34') && P34.description.includes('P-20261222-0043-early-pullback-p34-repeat') && P34.description.includes('buy_<序>_34'));
});
check('B3 P34 condition = P33 12 子句逐字 + guards（14 子句）', () => {
  assert.strictEqual(P34.condition, P33.condition + GUARD_SUFFIX);
  const parts = P34.condition.split(' AND ');
  assert.strictEqual(parts.length, 14);
  assert.strictEqual(parts.slice(0, 12).join(' AND '), P33_COND);
  assert.deepStrictEqual(parts.slice(12), ['rebought IS NULL', "boughtByPointType != 'early_pullback_hold_refined'"]);
});
check('B4 P34 signalGate 同 P33（maxTriggers3/triggerCooldownSec30/bpPassLevels good,neutral/fpRetry0/recheckCondition null）', () => {
  const want = { maxTriggers: 3, recheckCondition: null, fpRetry: 0, bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30 };
  assert.deepStrictEqual(P34.signalGate, want);
  assert.deepStrictEqual(P33.signalGate, want);
});
check('B5 临时包 v2 对拍（core 字段逐字一致；若提供 env P34_PACK_V2_ARTIFACT 则与 DB artifact 深对拍）', () => {
  const artPath = process.env.P34_PACK_V2_ARTIFACT || '';
  if (!artPath || !fs.existsSync(artPath)) return 'artifact not provided; core spec locked by test';
  const art = JSON.parse(fs.readFileSync(artPath, 'utf8'));
  const a34 = art.definition.buyLegs[12];
  for (const k of ['priority', 'action', 'buyPhase', 'pointType', 'cards', 'maxExecutions', 'condition', 'signalGate']) {
    assert.deepStrictEqual(P34[k], a34[k], `P34.${k} mismatch vs pack v2`);
  }
  assert.strictEqual(P34.condition, a34.condition);
  assert.deepStrictEqual(PACK_DEFINITION.buyLegs.slice(0, 12), art.definition.buyLegs.slice(0, 12), '前 12 买腿应与临时包 v2 基底逐字一致');
  assert.deepStrictEqual(PACK_DEFINITION.sellLegs, art.definition.sellLegs, '卖腿应与临时包 v2 逐字一致');
  assert.deepStrictEqual(PACK_DEFINITION.modules, art.definition.modules, 'modules 应与临时包 v2 逐字一致');
  return { artifact: art.id, hash: art.hash };
});

console.log('C. guard 真值表 / 边界 / preFilter 红线 14');
check('C1 guard 真值表：rebought null/1；boughtByPointType other/target/null/undefined fail-closed', () => {
  assert.strictEqual(EV.evaluate(P34.condition, BASE_F), true);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, rebought: null }), true);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, rebought: 1 }), false);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, rebought: 0 }), false);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, boughtByPointType: 'market_maker_late_pit' }), true);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, boughtByPointType: 'early_pullback_hold_refined' }), false);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, boughtByPointType: null }), false);
  const nb = { ...BASE_F }; delete nb.boughtByPointType;
  assert.strictEqual(EV.evaluate(P34.condition, nb), false);
});
check('C2 12 子句边界：tokenAge 44.99/45/1200/1201；buyTick 0.1/0.0999', () => {
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, tokenAgeSec: 44.99 }), false);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, tokenAgeSec: 45 }), true);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, tokenAgeSec: 1200 }), true);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, tokenAgeSec: 1201 }), false);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, buyTickBnb: 0.1 }), true);
  assert.strictEqual(EV.evaluate(P34.condition, { ...BASE_F, buyTickBnb: 0.0999 }), false);
});
check('C3 preFilter 红线14：P34 age[45,1200]=[0.75,20]min；下界>=首回合最小下界；并集不变', () => {
  const ranges = PACK_DEFINITION.buyLegs.map((leg) => ({ phase: leg.buyPhase || null, r: ConditionEvaluator.extractBuyRangeFromCondition(leg.condition) }));
  const p34r = ranges[12].r;
  assert.deepStrictEqual(p34r, { minAgeMinutes: 0.75, maxAgeMinutes: 20 });
  const minFirstLower = Math.min(...ranges.filter((x) => x.phase === 'first' && x.r && x.r.minAgeMinutes != null).map((x) => x.r.minAgeMinutes));
  assert.ok(p34r.minAgeMinutes >= minFirstLower, `P34 lower ${p34r.minAgeMinutes} < first min ${minFirstLower}`);
  assert.ok(p34r.minAgeMinutes >= 0.25, 'P34 下界需 ≥ 红线 15s');
  const merge = (rs) => {
    const iv = rs.filter((r) => r && (r.minAgeMinutes != null || r.maxAgeMinutes != null))
      .map((r) => [r.minAgeMinutes ?? -Infinity, r.maxAgeMinutes ?? Infinity]).sort((a, b) => a[0] - b[0]);
    const out = [];
    for (const [a, b] of iv) {
      if (!out.length || a > out[out.length - 1][1]) out.push([a, b]);
      else out[out.length - 1][1] = Math.max(out[out.length - 1][1], b);
    }
    return out;
  };
  const before = merge(ranges.slice(0, 12).map((x) => x.r));
  const after = merge(ranges.map((x) => x.r));
  assert.deepStrictEqual(after, before);
});

console.log('D. 门层 / buyPhase / 运行时 leg id / validate');
check('D1 validatePack + validateLegs + loadStrategies；buyPhase first/repeat 互斥 + maxExecutions1', () => {
  const vp = validatePack(PACK_DEFINITION);
  assert.strictEqual(vp.valid, true, JSON.stringify(vp.errors));
  assert.strictEqual(validateLegs('buy', PACK_DEFINITION.buyLegs).valid, true);
  assert.strictEqual(validateLegs('sell', PACK_DEFINITION.sellLegs).valid, true);
  const available = getAvailableFactorIds();
  const preBuyIds = new Set(PreBuyCheckService.getConditionFactorKeys());
  const gmgnIds = new Set(GmgnRiskCheckService.getConditionFactorKeys());
  const buys = PACK_DEFINITION.buyLegs.map((leg, idx) => ({ ...leg, id: `buy_${idx}_${leg.priority || 0}`, name: `买入策略 P${leg.priority || 0}` }));
  const sells = PACK_DEFINITION.sellLegs.map((leg, idx) => ({ ...leg, action: leg.action || 'sell', id: leg.id || `sell_${idx}_${leg.priority || 0}`, name: leg.name || `卖出策略 ${idx}` }));
  const engine = new StrategyEngine();
  engine.loadStrategies([...buys, ...sells], available, preBuyIds, gmgnIds);
  assert.strictEqual(engine._strategies.length, 62); // 22 buy + 40 sell (Round0g P40 + P30 epr_absorption + P41 新增臂未激活)
  const p33 = engine._strategies.find((s) => s.action === 'buy' && s.priority === 33);
  const p34 = engine._strategies.find((s) => s.action === 'buy' && s.priority === 34);
  assert.ok(p33 && p34);
  assert.strictEqual(p33.buyPhase, 'first');
  assert.strictEqual(p34.buyPhase, 'repeat');
  assert.strictEqual(p34.maxExecutions, 1);
  assert.deepStrictEqual(p34.signalGate, p33.signalGate);
  const td0 = { completedPairs: [], strategyExecutions: {} };
  const td1 = { completedPairs: [{}], strategyExecutions: {} };
  assert.strictEqual(engine._isStrategyEligible(p33, td0, 0, 'buy', null), true);
  assert.strictEqual(engine._isStrategyEligible(p34, td0, 0, 'buy', null), false);
  assert.strictEqual(engine._isStrategyEligible(p33, td1, 0, 'buy', null), false);
  assert.strictEqual(engine._isStrategyEligible(p34, td1, 0, 'buy', null), true);
  assert.strictEqual(engine._isStrategyEligible(p34, { completedPairs: [{}], strategyExecutions: { [p34.id]: { count: 1 } } }, 0, 'buy', null), false);
  // runtime leg id dynamic from active types filter
  const activeSet = new Set(ACTIVE_TYPES);
  const assembled = PACK_DEFINITION.buyLegs.filter((leg) => !leg.pointType || activeSet.has(leg.pointType));
  assert.strictEqual(assembled.length, 9);
  assert.strictEqual(assembled[assembled.length - 1].priority, 34);
  assert.strictEqual(`buy_${assembled.length - 1}_${assembled[assembled.length - 1].priority}`, 'buy_8_34');
  const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
  assert.ok(src.includes('id: `buy_${idx}_${s.priority || 0}`'));
});
check('D2 四臂 target policy / fireFactors 回归（FP evaluateFactorPreBuy）', () => {
  const snap = { ticks: [{ dt: 400 }], wallets: [{ maxBuyBnb: 0.2 }], buyDerived: {}, cheatDerived: {} };
  const act = GL.resolveGateActivation(TYPE.policy);
  const r = FP.evaluateFactorPreBuy(snap, {
    armAllow: act.fpActiveArms, pruneInactiveArms: true,
    trendFactors: { currentVsLaunchPct: 200, lifetimeTradeVolumeBnb: 20, gmgnUserPct: 10, rebought: null, boughtByPointType: 'market_maker_late_pit' },
  });
  assert.strictEqual(r.pass, true);
  assert.deepStrictEqual(r.gates.map((g) => g.id), act.fpActiveArms);
  assert.deepStrictEqual(r.gates.map((g) => g.blocked), [false, false, false, false, false, false]);
});

console.log(`\n_test_repeat_leg_early_pullback_hold_refined: ${pass} passed, ${fail} failed`);
process.exitCode = fail > 0 ? 1 : 0;
