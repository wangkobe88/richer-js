#!/usr/bin/env node
// 单测：做市币「买入后持有者净变化」FA 键 postEntryHolderDelta（T313 续三十四）
//   FA 键 = 入场锚差值 latch：当前 holderCount − 入场快照 entryHolderCount（死单净流出负、大涨净涌入正）
//   ★卖腿 mmPostEntryHolderDrop 已回退（三窗 +0.053B 微正但触发面仅 5 条、增量被 mm_holder_stall+现有卖腿吃光）——FA 键保留留档，本文件只锁键。
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const { PACK_DEFINITION: PACK } = require(path.join(ROOT, 'scripts/deploy-trading-strategy.cjs'));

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

// ═══════════ B. 卖腿 mmPostEntryHolderDrop 已回退（增量被买入帧门+现有卖腿吃光）；FA 键保留留档 ═══════════
console.log('B. 卖腿 mmPostEntryHolderDrop 已回退；FA 键 postEntryHolderDelta 保留');
check('B1 mmPostEntryHolderDrop 腿已回退不在包（三窗 +0.053B 微正但触发面仅 5 条、增量被 mm_holder_stall+断流+下跌止损吃光；2026-12-13 用户裁定回退）', () => {
    assert.ok(!PACK.sellLegs.some((l) => l.id === 'mmPostEntryHolderDrop'), '腿应已回退');
    assert.strictEqual(PACK.sellLegs.length, 18);
});
check('B2 FA 键 postEntryHolderDelta 保留（getFactorKeys 仍收，无腿引用=零行为影响；后续卖出优化可复用）', () => {
    assert.ok(newFA().getFactorKeys().has('postEntryHolderDelta'));
});
check('B3 主包校验通过（validatePack 含未知因子防线）', () => {
    const { validatePack } = require(path.join(ROOT, 'src/web/services/StrategyLibraryService.js'));
    assert.strictEqual(validatePack(PACK).valid, true);
});

console.log(`\n_test_mm_post_entry_holder_drop: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
