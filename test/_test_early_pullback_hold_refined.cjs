#!/usr/bin/env node
'use strict';
/**
 * T447 P-20261221-1208-early-pullback-hold-refined 新 pointType early_pullback_hold_refined 单测（零 DB 零网络）：
 *   A. 注册表：PT320/active:true/label/12 子句纯 AND condition/policy/排位 high_hold_retail 之后 normal 之前
 *   B. condition 真值表：12 子句临界（恰/越界）与 anchorTickIsBuy==1 必填/NULL fail-closed
 *   C. 两层同文：注册表 condition ≡ 主包 P33 condition 逐字；P33 位置/priority 33/buyPhase first/cards 4/
 *      maxExecutions null/signalGate maxTriggers3·triggerCooldownSec30·fpRetry0·bpPassLevels[good,neutral]；
 *      validatePack 通过；买腿总数 12；既有 11 腿位置不变
 *   D. 红线 14：新腿 age 区间提取 {minAgeMinutes:0.75,maxAgeMinutes:20}；首回合并集仍 [3s,∞) 不变
 *   E. 未知因子 fail-fast / assertPointTypesValid / 短名「回落再启」/ 模板版本
 *
 * 用法：node test/_test_early_pullback_hold_refined.cjs
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const R = require(path.join(ROOT, 'src', 'market-analysis', 'point-type-router.js'));
const FP = require(path.join(ROOT, 'src', 'market-analysis', 'factor-pre-buy-check.js'));
const SPTR = require(path.join(ROOT, 'src', 'market-analysis', 'sell-point-type-router.js'));
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const { PACK_DEFINITION, validatePack } = (() => {
  const d = require(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'));
  const { validatePack: vp } = require(path.join(ROOT, 'src', 'web', 'services', 'StrategyLibraryService.js'));
  return { PACK_DEFINITION: d.PACK_DEFINITION, validatePack: vp };
})();

const ID = 'early_pullback_hold_refined';
const COND = 'tokenAgeSec >= 45 AND tokenAgeSec <= 1200 AND athVsFloorPct >= 100 '
  + 'AND maxDrawdownFromPeakPct >= 25 AND maxDrawdownFromPeakPct <= 60 '
  + 'AND mcapFromPeakPct >= 20 AND postPeakLowAgeSec >= 15 AND reboundFromPostPeakLowPct >= 2 '
  + 'AND upLegNetBnb >= 6 AND waveBuyerStillLongPct >= 65 AND buyTickBnb >= 0.1 '
  + 'AND anchorTickIsBuy == 1';
const NEW_KEYS = ['postPeakLowAgeSec', 'reboundFromPostPeakLowPct', 'maxDrawdownFromPeakPct', 'upLegNetBnb', 'waveBuyerStillLongPct', 'buyTickBnb'];

let pass = 0, fail = 0;
function check(name, fn) {
  try { fn(); pass++; console.log('  ✓', name); }
  catch (e) { fail++; console.error('  ✗', name, '→', e.message); }
}
const TYPE = R.POINT_TYPES.find((t) => t.id === ID);
const ce = new ConditionEvaluator();
const GOOD = {
  tokenAgeSec: 100, athVsFloorPct: 200, maxDrawdownFromPeakPct: 40, mcapFromPeakPct: 30,
  postPeakLowAgeSec: 20, reboundFromPostPeakLowPct: 5, upLegNetBnb: 8,
  waveBuyerStillLongPct: 80, buyTickBnb: 0.2, anchorTickIsBuy: 1,
};

console.log('A. 注册表');
check('A1 类型存在 / active:true / label 逐字 / PT320; FP173; SPT8 不变', () => {
  assert.ok(TYPE, '注册表缺 early_pullback_hold_refined');
  assert.strictEqual(TYPE.active, true);
  assert.strictEqual(TYPE.label, '首波后回落站住再启（强化）：强首波→回撤不破关键价格线/筹码留存/资金结构成立→再启买入');
  assert.strictEqual(R.POINT_TYPE_VERSION, 'PT320');
  assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP173');
  assert.strictEqual(SPTR.SELL_POINT_TYPE_VERSION, 'SPT8');
});
check('A2 condition 逐字 = 12 子句纯 AND（含 anchorTickIsBuy == 1）且无 OR', () => {
  assert.strictEqual(TYPE.condition, COND);
  assert.strictEqual(R.EARLY_PULLBACK_HOLD_REFINED_CONDITION, COND);
  assert.ok(!/ OR /.test(TYPE.condition), '不得含 OR');
  const clauses = TYPE.condition.split(' AND ');
  assert.strictEqual(clauses.length, 12);
  assert.ok(clauses.includes('anchorTickIsBuy == 1'));
});
check('A3 policy = 全豁 + 塞单门 + C1/band/vol 四显式激活臂（其余维度不变）', () => {
  assert.deepStrictEqual(TYPE.policy, {
    factorCheckArms: 'skip', actFront: 'pass', cheatCheck: 'skip', buyPoint: 'stuffingOnly',
    factorCheckArmActivate: ['epr_gmgn_crowd_high', 'epr_launch_below_140', 'epr_launch_above_240', 'epr_lifetime_volume_high', 'epr_first_block_pump'],
  });
  assert.ok(!('factorCheckArmExempt' in TYPE.policy));
});
check('A4 排位：high_hold_retail 之后、normal 之前；全部既有激活类型均在其前；normal 恒末位', () => {
  const ids = R.POINT_TYPES.map((t) => t.id);
  assert.strictEqual(ids[ids.indexOf('high_hold_retail') + 1], 'epr_sellpoint');
  assert.strictEqual(ids[ids.indexOf('epr_sellpoint') + 1], 'epr_sellpoint_broad');
  assert.strictEqual(ids[ids.indexOf('epr_sellpoint_broad') + 1], ID);
  assert.strictEqual(ids[ids.indexOf(ID) + 1], 'early_sell_absorption_rebound');
  assert.strictEqual(ids[ids.indexOf('early_sell_absorption_rebound') + 1], 'normal');
  assert.strictEqual(ids[ids.length - 1], 'normal');
  for (const t of R.POINT_TYPES) {
    if (t.active !== false && t.id !== ID && t.id !== 'normal') {
      assert.ok(ids.indexOf(t.id) < ids.indexOf(ID), `既有激活类型 ${t.id} 须排在 ${ID} 之前`);
    }
  }
  assert.strictEqual(ids.filter((x) => x === 'normal').length, 1);
});

console.log('B. condition 真值表');
check('B1 全满足（恰在阈值）→ true；范围边界各 +1 步越界 → false', () => {
  assert.strictEqual(ce.evaluate(COND, GOOD), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, tokenAgeSec: 45 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, tokenAgeSec: 44.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, tokenAgeSec: 1200 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, tokenAgeSec: 1200.01 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, athVsFloorPct: 100 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, athVsFloorPct: 99.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, maxDrawdownFromPeakPct: 25 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, maxDrawdownFromPeakPct: 24.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, maxDrawdownFromPeakPct: 60 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, maxDrawdownFromPeakPct: 60.01 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, mcapFromPeakPct: 20 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, mcapFromPeakPct: 19.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, postPeakLowAgeSec: 15 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, postPeakLowAgeSec: 14.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, reboundFromPostPeakLowPct: 2 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, reboundFromPostPeakLowPct: 1.99 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, upLegNetBnb: 6 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, upLegNetBnb: 5.9999 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, waveBuyerStillLongPct: 65 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, waveBuyerStillLongPct: 64.9 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, buyTickBnb: 0.1 }), true);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, buyTickBnb: 0.09995 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, anchorTickIsBuy: 1 }), true);
});
check('B2 anchorTickIsBuy == 1 必填：0 / null / 键缺席 → false（不能靠 buyTickBnb 冒充）', () => {
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, anchorTickIsBuy: 0 }), false);
  assert.strictEqual(ce.evaluate(COND, { ...GOOD, anchorTickIsBuy: null }), false);
  const noAnchor = { ...GOOD }; delete noAnchor.anchorTickIsBuy;
  assert.strictEqual(ce.evaluate(COND, noAnchor), false);
});
check('B3 任一子句键 null/缺席 → fail-closed false', () => {
  for (const k of Object.keys(GOOD)) {
    assert.strictEqual(ce.evaluate(COND, { ...GOOD, [k]: null }), false, `${k}=null`);
    const missing = { ...GOOD }; delete missing[k];
    assert.strictEqual(ce.evaluate(COND, missing), false, `${k} 缺席`);
  }
});
check('B4 默认 active:true：满足条件帧分类归本类型且 snapshot 含 10 引用键；显式停用后落 normal', () => {
  const r = R.classifyPointType(GOOD);
  const disabled = { ...R.effectivePointTypeActive(null), [ID]: false };
  assert.strictEqual(R.classifyPointType(GOOD, disabled).type, 'normal');
  assert.strictEqual(r.type, ID);
  assert.strictEqual(r.version, 'PT320');
  assert.deepStrictEqual(r.policy, TYPE.policy);
  for (const k of [...NEW_KEYS, 'tokenAgeSec', 'athVsFloorPct', 'mcapFromPeakPct', 'anchorTickIsBuy']) {
    assert.ok(Object.prototype.hasOwnProperty.call(r.snapshot, k), `snapshot 缺 ${k}`);
    assert.strictEqual(r.snapshot[k], GOOD[k]);
  }
});

console.log('C. 主包 P33 两层同文与形状');
const L33 = PACK_DEFINITION.buyLegs.find((l) => l.priority === 33);
check('C1 主包买腿 17 条；P33 保持 index 11、P34 index 12、P28 index 13、Round0d P35 index 14、Round0e P36/P37；既有 12 腿优先级顺序不变', () => {
  assert.strictEqual(PACK_DEFINITION.buyLegs.length, 22);
  assert.strictEqual(PACK_DEFINITION.buyLegs[11], L33);
  assert.strictEqual(PACK_DEFINITION.buyLegs[12].priority, 34);
  assert.strictEqual(PACK_DEFINITION.buyLegs[13].priority, 28);
  assert.strictEqual(PACK_DEFINITION.buyLegs[14].priority, 35);
  assert.deepStrictEqual(PACK_DEFINITION.buyLegs.map((l) => l.priority), [20, 22, 23, 26, 27, 29, 31, 32, 21, 24, 25, 33, 34, 28, 35, 36, 37, 38, 39, 40, 30, 30]);
  assert.ok(L33, '缺 P33');
});
check('C2 P33 形状：buy / pointType / condition ≡ 注册表逐字 / first / cards 4 / maxExecutions null / signalGate', () => {
  assert.strictEqual(L33.action, 'buy');
  assert.strictEqual(L33.pointType, ID);
  assert.strictEqual(L33.condition, TYPE.condition);
  assert.strictEqual(L33.condition, COND);
  assert.strictEqual(L33.buyPhase, 'first');
  assert.strictEqual(L33.cards, 4);
  assert.strictEqual(L33.maxExecutions, null);
  assert.deepStrictEqual(L33.signalGate, {
    maxTriggers: 3, recheckCondition: null, fpRetry: 0,
    bpPassLevels: ['good', 'neutral'], triggerCooldownSec: 30,
  });
  assert.strictEqual(validatePack(PACK_DEFINITION).valid, true);
});
check('C3 未知因子 fail-fast：注册表启动防线 / 条件验证器认新六键并拒未知键', () => {
  const keys = new FA({}).getFactorKeys();
  assert.doesNotThrow(() => R.assertPointTypesValid(keys));
  for (const k of NEW_KEYS) assert.ok(keys.has(k), `FA 键集缺 ${k}`);
  assert.strictEqual(ce.validateCondition(ce.parseCondition(TYPE.condition), keys).valid, true);
  const bad = TYPE.condition.replace('postPeakLowAgeSec', 'noSuchFactorKey');
  const v = ce.validateCondition(ce.parseCondition(bad), keys);
  assert.strictEqual(v.valid, false);
});

console.log('D. 红线 14 preFilter age 区间');
check('D1 新腿提取 {minAgeMinutes:0.75, maxAgeMinutes:20}；首回合买腿并集仍 [3s,∞) 不变', () => {
  assert.deepStrictEqual(ConditionEvaluator.extractBuyRangeFromCondition(L33.condition), { minAgeMinutes: 0.75, maxAgeMinutes: 20 });
  const first = PACK_DEFINITION.buyLegs.filter((l) => l.buyPhase === 'first');
  const ranges = first.map((l) => ConditionEvaluator.extractBuyRangeFromCondition(l.condition)).filter(Boolean);
  const minLo = Math.min(...ranges.map((r) => r.minAgeMinutes ?? -Infinity));
  const maxHi = Math.max(...ranges.map((r) => r.maxAgeMinutes ?? Infinity));
  assert.strictEqual(minLo, 0.05, '并集下界须仍=3s（新类型 45s 不得抬高首回合下界）');
  assert.strictEqual(maxHi, Infinity, '并集上界须仍=∞（新类型 20min 不得封顶首回合）');
  // 新腿区间 ⊂ [3s, ∞)（不改变并集）
  const r33 = ConditionEvaluator.extractBuyRangeFromCondition(L33.condition);
  assert.ok(r33.minAgeMinutes >= 0.05 && r33.maxAgeMinutes === 20);
});

console.log('E. UI 短名 / 模板版本');
check('E1 POINT_TYPE_SHORT[id] = 回落再启（≤4 全角宽、无拉丁、与注册表一一对应）；模板版本 bump 6.20', () => {
  const js = fs.readFileSync(path.join(ROOT, 'src', 'web', 'static', 'js', 'experiment_token_returns.js'), 'utf8');
  const m = js.match(new RegExp(`${ID}:\\s*'([^']+)'`));
  assert.ok(m, 'POINT_TYPE_SHORT 缺条目');
  assert.strictEqual(m[1], '回落再启');
  const fw = [...m[1]].reduce((n, ch) => n + (ch.charCodeAt(0) > 0x2e7f ? 1 : 0.55), 0);
  assert.ok(fw <= 4 && !/[A-Za-z]/.test(m[1]));
  const html = fs.readFileSync(path.join(ROOT, 'src', 'web', 'templates', 'experiment_token_returns.html'), 'utf8');
  assert.ok(html.includes('experiment_token_returns.js?v=6.25'), '模板脚本版本须 bump 到 6.20');
});

console.log(`\n_test_early_pullback_hold_refined: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
