#!/usr/bin/env node
// 单测：做市币「买入后持有者净变化」FA 键 postEntryHolderDelta + 卖腿 mmPostEntryHolderDrop（T313 续三十四）
//   FA 键 = 入场锚差值 latch：当前 holderCount − 入场快照 entryHolderCount（死单净流出负、大涨净涌入正）
//   卖腿 = (做市类型) ∧ postEntryHolderDelta <= 0 ∧ realHoldDuration >= 60 → 全清、立即卖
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
let _li = 0;
const mkTick = (o) => Object.assign({
    token_address: A, trade_type: 'buy', trader_address: '0xa', sender_address: null,
    price_bnb: 1e-8, price_usd: 5, bnb_amount: 1, token_amount: 100,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
}, o, { tx_hash: '0xh' + (++_li), log_index: _li });
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
const buy = (w, ts, tok = 100) => mkTick({ sender_address: w, trade_type: 'buy', token_amount: tok, timestamp: ts });
const sell = (w, ts, tok = 100) => mkTick({ sender_address: w, trade_type: 'sell', token_amount: tok, timestamp: ts });

// ═══════════ A. FA 键 postEntryHolderDelta（入场锚差值 latch）═══════════
console.log('A. FA 键 postEntryHolderDelta');
check('A1 入场时 2 持有者、入场后 1 人卖光 → 持有者净变化 −1', () => {
    const fa = newFA();
    fa.processTick(buy('0xw1', T0 + 1000));  // 持有者 1
    fa.processTick(buy('0xw2', T0 + 1200));  // 持有者 2
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 }); // 锚 holderCount=2
    fa.processTick(sell('0xw1', T0 + 3000)); // w1 卖光 → holderCount=1
    assert.strictEqual(fa.buildFactorMap(A, T0 + 3100).postEntryHolderDelta, -1);
});
check('A2 入场后新钱包买入 → 持有者净变化 +1', () => {
    const fa = newFA();
    fa.processTick(buy('0xw1', T0 + 1000));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 }); // 锚 holderCount=1
    fa.processTick(buy('0xw2', T0 + 3000)); // 新钱包买入 → holderCount=2
    assert.strictEqual(fa.buildFactorMap(A, T0 + 3100).postEntryHolderDelta, 1);
});
check('A3 入场后无变化 → 0（有证据零值）', () => {
    const fa = newFA();
    fa.processTick(buy('0xw1', T0 + 1000));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2100).postEntryHolderDelta, 0);
});
check('A4 未持仓 → null（顶层映射 fail-closed）', () => {
    const fa = newFA();
    fa.processTick(buy('0xw1', T0 + 1000));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2000).postEntryHolderDelta, null);
});
check('A5 补买轮各自重锚：第二次 setBuyState 后按第二次锚算', () => {
    const fa = newFA();
    fa.processTick(buy('0xw1', T0 + 1000));
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 2000 });
    fa.processTick(buy('0xw2', T0 + 3000)); // 第一次入场后 +1
    fa.clearBuyState(A);
    fa.setBuyState(A, { buyPriceBnb: 1e-8, buyPriceUsd: 5, buyTime: T0 + 10000 }); // 重锚 holderCount=2
    fa.processTick(sell('0xw1', T0 + 11000)); // 第二次入场后 −1
    assert.strictEqual(fa.buildFactorMap(A, T0 + 11100).postEntryHolderDelta, -1, '第二次入场后只算第二次之后的净变化');
});
check('A6 探针收键（未知因子三防线自动认得）', () => {
    assert.ok(newFA().getFactorKeys().has('postEntryHolderDelta'));
});

// ═══════════ B. 卖腿 mmPostEntryHolderDrop 形状 + 两层同文 ═══════════
console.log('B. 卖腿 mmPostEntryHolderDrop');
const LEG = PACK.sellLegs[PACK.sellLegs.length - 1];
const MM_BUY_TYPE = MM.marketMakerBuyTypeCondition();
check('B1 追加在卖腿数组末位（第 19 条）；id/action/priority/cards/bypassDebounce', () => {
    assert.strictEqual(PACK.sellLegs.length, 19);
    assert.strictEqual(LEG.id, 'mmPostEntryHolderDrop');
    assert.strictEqual(LEG.action, 'sell');
    assert.strictEqual(LEG.priority, 1);
    assert.strictEqual(LEG.cards, 'all');
    assert.strictEqual(LEG.bypassDebounce, true);
    assert.strictEqual(LEG.maxExecutions, null);
    assert.strictEqual(LEG.cooldownSec, 10);
});
check('B2 condition ≡ (做市类型 OR) ∧ postEntryHolderDelta <= 0 ∧ realHoldDuration >= 60（两层同文）', () => {
    assert.strictEqual(LEG.condition, `(${MM_BUY_TYPE}) AND postEntryHolderDelta <= 0 AND realHoldDuration >= 60`);
});
check('B3 condition 引用键都在 FA 键域（未知因子防线）', () => {
    const keys = new Set(newFA().getFactorKeys());
    for (const k of ['boughtByPointType', 'postEntryHolderDelta', 'realHoldDuration']) assert.ok(keys.has(k), `${k} 不在 FA 键域`);
});
check('B4 判据真值表：做市∧持有者≤0∧持有≥60s → 真；任一不满足 → 假', () => {
    const ev = new ConditionEvaluator();
    const base = { boughtByPointType: 'market_maker_regular_pit', postEntryHolderDelta: 0, realHoldDuration: 70 };
    assert.strictEqual(ev.evaluate(LEG.condition, base), true);
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, postEntryHolderDelta: -5 }), true, '净流出更该卖');
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, postEntryHolderDelta: 1 }), false, '持有者增加不卖');
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, realHoldDuration: 60 }), true, '恰线 60s 通过');
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, realHoldDuration: 59.99 }), false);
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, boughtByPointType: 'steady_trend_climb' }), false, '非做市类型不触发');
    assert.strictEqual(ev.evaluate(LEG.condition, { ...base, postEntryHolderDelta: null }), false, 'null fail-closed 不卖');
});
check('B5 主包校验通过（validatePack 含未知因子防线）', () => {
    const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
    assert.strictEqual(validatePack(PACK).valid, true);
});

console.log(`\n_test_mm_post_entry_holder_drop: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
