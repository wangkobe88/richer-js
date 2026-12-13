#!/usr/bin/env node
// 单测：做市币「买入后卖出占比」FA 键 postEntrySellSharePct + 卖腿 mmPostEntrySellShare（T313 续三十三）
//   FA 键 = 入场锚差值 latch：入场后累计卖 ÷ 入场后累计买卖 ×100（null=买入后无成交 fail-closed 不卖）
//   卖腿 = (boughtByPointType 做市) ∧ postEntrySellSharePct > 60 ∧ realHoldDuration >= 30 → 全清、立即卖
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));
const { ConditionEvaluator } = require(path.join(ROOT, 'src', 'strategies', 'ConditionEvaluator.js'));
const MM = require(path.join(ROOT, 'src/market-analysis/market-maker-types.js'));

let passed = 0, failed = 0;
function check(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); } }

const T0 = 1790802000000;
const A = '0xtoken';
const mkTick = (o) => Object.assign({
    token_address: A, trade_type: 'buy', trader_address: '0xa', sender_address: null,
    price_bnb: 1e-8, price_usd: 5, bnb_amount: 1, token_amount: 1000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
}, o);
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
let _li = 0;
const tk = (o) => Object.assign({}, mkTick(o), { tx_hash: '0xp' + (++_li), log_index: _li });

// ═══════════ A. FA 键 postEntrySellSharePct（入场锚差值 latch）═══════════
console.log('A. FA 键 postEntrySellSharePct');
check('A1 入场前买 1B、入场后卖 1B → 卖出占比 100（入场前的买卖不计入）', () => {
    const fa = newFA();
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 1000 }));            // 入场前买 1B
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    fa.processTick(tk({ trade_type: 'sell', bnb_amount: 1, timestamp: T0 + 3000 })); // 入场后卖 1B
    assert.strictEqual(fa.buildFactorMap(A, T0 + 3100).postEntrySellSharePct, 100);
});
check('A2 入场后再买 1B → 卖 1 / 买卖 2 = 50', () => {
    const fa = newFA();
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 1000 }));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    fa.processTick(tk({ trade_type: 'sell', bnb_amount: 1, timestamp: T0 + 3000 }));
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 4000 }));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 4100).postEntrySellSharePct, 50);
});
check('A3 买入后无成交 → null（fail-closed 不卖）', () => {
    const fa = newFA();
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 1000 }));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2100).postEntrySellSharePct, null);
});
check('A4 入场前买+卖都有、入场后无成交 → null（入场前的买卖都锚定掉）', () => {
    const fa = newFA();
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 1000 }));
    fa.processTick(tk({ trade_type: 'sell', bnb_amount: 0.5, timestamp: T0 + 1500 }));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2100).postEntrySellSharePct, null);
});
check('A5 补买轮各自重锚：第二次 setBuyState 后，只算第二次之后的买卖', () => {
    const fa = newFA();
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 1000 }));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    fa.processTick(tk({ trade_type: 'sell', bnb_amount: 1, timestamp: T0 + 3000 })); // 第一次入场后卖 1
    // 清仓后再买（补买轮）：重锚
    fa.clearBuyState(A);
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 10000 });
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 11000 })); // 第二次入场后买 1
    assert.strictEqual(fa.buildFactorMap(A, T0 + 11100).postEntrySellSharePct, 0, '第二次入场后只有买 1B → 卖出占比 0');
});
check('A6 探针收键（未知因子三防线自动认得）', () => {
    assert.ok(newFA().getFactorKeys().has('postEntrySellSharePct'));
});
check('A7 未持仓 → null（顶层映射 fail-closed）', () => {
    const fa = newFA();
    fa.processTick(tk({ bnb_amount: 1, timestamp: T0 + 1000 }));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2000).postEntrySellSharePct, null);
});

// ═══════════ B. 卖腿 mmPostEntrySellShare 形状 + 两层同文 ═══════════
console.log('B. 卖腿 mmPostEntrySellShare');
const LEG = PACK.sellLegs[PACK.sellLegs.length - 1];
const MM_BUY_TYPE = MM.marketMakerBuyTypeCondition();
check('B1 追加在卖腿数组末位（第 19 条）；id/action/priority/cards/bypassDebounce', () => {
    assert.strictEqual(PACK.sellLegs.length, 19);
    assert.strictEqual(LEG.id, 'mmPostEntrySellShare');
    assert.strictEqual(LEG.action, 'sell');
    assert.strictEqual(LEG.priority, 1);
    assert.strictEqual(LEG.cards, 'all');
    assert.strictEqual(LEG.bypassDebounce, true);
    assert.strictEqual(LEG.maxExecutions, null);
    assert.strictEqual(LEG.cooldownSec, 10);
});
check('B2 condition ≡ (做市类型 OR) ∧ postEntrySellSharePct > 60 ∧ realHoldDuration >= 30（两层同文）', () => {
    assert.strictEqual(LEG.condition, `(${MM_BUY_TYPE}) AND postEntrySellSharePct > 60 AND realHoldDuration >= 30`);
});
check('B3 condition 引用键都在 FA 键域（未知因子防线）', () => {
    const keys = new Set(newFA().getFactorKeys());
    for (const k of ['boughtByPointType', 'postEntrySellSharePct', 'realHoldDuration']) assert.ok(keys.has(k), `${k} 不在 FA 键域`);
});
check('B4 判据真值表：做市∧卖出占比>60∧持有≥30s → 真；任一不满足 → 假', () => {
    const ev = new ConditionEvaluator();
    const base = { boughtByPointType: 'market_maker_regular_pit', postEntrySellSharePct: 70, realHoldDuration: 40 };
    assert.strictEqual(ev.evaluate(LEG.condition, base), true);
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, postEntrySellSharePct: 60 }), false, '恰线 60 不过（严格 >）');
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, realHoldDuration: 29.99 }), false);
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, boughtByPointType: 'steady_trend_climb' }), false, '非做市类型不触发');
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, postEntrySellSharePct: null }), false, 'null fail-closed 不卖');
});
check('B4b realHoldDuration >= 30 的边界：恰 30 通过', () => {
    const ev = new ConditionEvaluator();
    const base = { boughtByPointType: 'market_maker_regular_pit', postEntrySellSharePct: 70, realHoldDuration: 30 };
    assert.strictEqual(ev.evaluate(LEG.condition, base), true, 'realHoldDuration >= 30 恰线应通过');
});
check('B5 主包校验通过（validatePack 含未知因子防线）', () => {
    const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
    assert.strictEqual(validatePack(PACK).valid, true);
});

console.log(`\n_test_mm_post_entry_sell_share: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
