#!/usr/bin/env node
'use strict';
// P-20261220-11：高点站住-浮亏12%硬止损即刻全清卖腿 hhrHardStop12（位置 id sell_22_0）零 DB 零网络单测
const assert = require('assert');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
const { normalizeSellLegDebounce } = require(path.join(ROOT, 'src/strategies/StrategyEngine.js'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src/strategies/ConditionEvaluator.js'));

let pass = 0, fail = 0;
function check(name, fn) { try { fn(); pass++; console.log('  ✓', name); } catch (e) { fail++; console.error('  ✗', name, '→', e.message); } }

check('A1 卖腿末位追加（index 22 → 位置 id sell_22_0）；既有 22 腿位置零漂移', () => {
  const legs = PACK.sellLegs;
  assert.strictEqual(legs.length, 23);
  assert.strictEqual(legs[22].id, 'hhrHardStop12');
  assert.strictEqual(`sell_${22}_${legs[22].priority}`, 'sell_22_0');
  assert.strictEqual(legs[21].id, 'mmInnerTradesExit');
  assert.strictEqual(legs[19].id, 'dipBounceExit');
  assert.strictEqual(legs[20].id, 'mmStrongShapeLostExit');
  assert.strictEqual(PACK.buyLegs.length, 11);
});

check('A2 腿字段逐字：name / action / priority / condition / cards / maxExecutions / cooldownSec / bypassDebounce / 无 sellDebounce', () => {
  const l = PACK.sellLegs[22];
  assert.strictEqual(l.name, '高点站住-浮亏12%硬止损即刻全清');
  assert.strictEqual(l.action, 'sell');
  assert.strictEqual(l.priority, 0);
  assert.strictEqual(l.condition, "boughtByPointType == 'high_hold_retail' AND profitPercent <= -12");
  assert.strictEqual(l.cards, 'all');
  assert.strictEqual(l.maxExecutions, null);
  assert.strictEqual(l.cooldownSec, null);
  assert.strictEqual(l.bypassDebounce, true);
  assert.strictEqual(l.sellDebounce, undefined);
  assert.ok(l.description.includes('high_hold_retail') && l.description.includes('fail-closed') && l.description.includes('sell_22_0'), l.description);
});

check('A3 validatePack 通过；去抖归一为立即卖（bypass）且合规', () => {
  const v = validatePack(PACK);
  assert.strictEqual(v.valid, true, JSON.stringify(v.errors));
  const n = normalizeSellLegDebounce(PACK.sellLegs[22]);
  assert.deepStrictEqual(n, { bypass: true, params: null, error: null });
});

check('A4 条件真值表：仅 high_hold_retail ∧ profitPercent <= -12；缺值/null fail-closed；其它类型不触发', () => {
  const ev = new ConditionEvaluator();
  const c = PACK.sellLegs[22].condition;
  assert.strictEqual(ev.evaluate(c, { boughtByPointType: 'high_hold_retail', profitPercent: -12 }), true);
  assert.strictEqual(ev.evaluate(c, { boughtByPointType: 'high_hold_retail', profitPercent: -12.01 }), true);
  assert.strictEqual(ev.evaluate(c, { boughtByPointType: 'high_hold_retail', profitPercent: -11.99 }), false);
  assert.strictEqual(ev.evaluate(c, { boughtByPointType: 'high_hold_retail', profitPercent: 5 }), false);
  assert.strictEqual(ev.evaluate(c, { boughtByPointType: 'high_hold_retail', profitPercent: null }), false);
  assert.strictEqual(ev.evaluate(c, { boughtByPointType: 'high_hold_retail' }), false);
  for (const t of ['mm_early_confirm', 'market_maker_regular_pit', 'market_maker_late_pit', 'normal', null]) {
    assert.strictEqual(ev.evaluate(c, { boughtByPointType: t, profitPercent: -50 }), false, String(t));
  }
});

console.log(`\n_test_hhr_hard_stop_12_leg: ${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
