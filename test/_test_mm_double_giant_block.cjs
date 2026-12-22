#!/usr/bin/env node
// 单测：做市币「两个最大单块买入额之和」FA 键 top2BlockBuyBnb + 门臂 mm_double_giant_block（T313 续三十六）
//   FA 键 = 买点前两个最大块的买入额之和（块号去重，同块多笔累加只算一个块）
//   门臂 = top2BlockBuyBnb >= 2.6 → 拒买（普通做市币显式激活）
'use strict';
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const FP = require(path.join(ROOT, 'src/market-analysis/factor-pre-buy-check.js'));
const PTR = require(path.join(ROOT, 'src/market-analysis/point-type-router.js'));

let passed = 0, failed = 0;
function check(name, fn) { try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { failed++; console.error(`  ✗ ${name}\n    ${e.message}`); } }

const T0 = 1790802000000;
const A = '0xtoken';
let _li = 0;
const mkTick = (o) => Object.assign({
    token_address: A, trade_type: 'buy', trader_address: '0xa', sender_address: '0xw',
    price_bnb: 1e-8, price_usd: 5, bnb_amount: 1, token_amount: 100,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: 0,
}, o, { tx_hash: '0xd' + (++_li), log_index: _li });
function newFA() {
    const fa = new FourMemeFactorAggregator({}, { info() {}, warn() {}, error() {} });
    fa.registerToken(A, { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
const buy = (blk, bnb, li) => mkTick({ block_number: blk, bnb_amount: bnb, log_index: li ?? _li });

// ═══════════ A. FA 键 top2BlockBuyBnb（两个最大块之和，块号去重）═══════════
console.log('A. FA 键 top2BlockBuyBnb');
check('A1 两个块各 1.5B → 3.0', () => {
    const fa = newFA();
    fa.processTick(buy(100, 1.5));
    fa.processTick(buy(101, 1.5));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2000).top2BlockBuyBnb, 3.0);
});
check('A2 一个块 3B + 另一个块 0.5B → 3.5', () => {
    const fa = newFA();
    fa.processTick(buy(100, 3.0));
    fa.processTick(buy(101, 0.5));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 2000).top2BlockBuyBnb, 3.5);
});
check('A3 ★块号去重：同一块多笔累加（1+1=2B）只算一个块，不把中间值当第二块 → 2+1=3.0', () => {
    const fa = newFA();
    fa.processTick(buy(100, 1.0));
    fa.processTick(buy(100, 1.0));  // 同块累计 2B（中间值 1B 不能当第二块）
    fa.processTick(buy(101, 1.0));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 3000).top2BlockBuyBnb, 3.0);
});
check('A4 三个块 3/2/1 → top2 = 3+2 = 5.0', () => {
    const fa = newFA();
    fa.processTick(buy(100, 3.0));
    fa.processTick(buy(101, 2.0));
    fa.processTick(buy(102, 1.0));
    assert.strictEqual(fa.buildFactorMap(A, T0 + 3000).top2BlockBuyBnb, 5.0);
});
check('A5 后到的大块把 top2 顶掉：3/1 后到 2 → 3+2=5.0', () => {
    const fa = newFA();
    fa.processTick(buy(100, 3.0));
    fa.processTick(buy(101, 1.0));  // top2=1
    fa.processTick(buy(102, 2.0));  // 2 > 1，顶掉 top2
    assert.strictEqual(fa.buildFactorMap(A, T0 + 3000).top2BlockBuyBnb, 5.0);
});
check('A6 无买入 → 0（有证据零值）', () => {
    const fa = newFA();
    assert.strictEqual(fa.buildFactorMap(A, T0 + 1000).top2BlockBuyBnb, 0);
});
check('A7 探针收键（未知因子三防线自动认得）', () => {
    assert.ok(newFA().getFactorKeys().has('top2BlockBuyBnb'));
});
check('A8 ★事故现场反证：token 量最大块 ≠ BNB 额最大块（块100 低价 0.5B 大量 token、块101 高价 1.0B 少量 token）→ top1=1.0(块101)、top2=0.5(块100)、top2BlockBuyBnb=1.5（复用 token 量的 _maxBlockBuyBlk 会算出 2.0）', () => {
    const fa = newFA();
    fa.processTick(mkTick({ block_number: 100, bnb_amount: 0.5, token_amount: 100000 }));
    fa.processTick(mkTick({ block_number: 101, bnb_amount: 1.0, token_amount: 1 }));
    const f = fa.buildFactorMap(A, T0 + 2000);
    assert.strictEqual(f.maxBlockBuyBnb, 1.0);
    assert.strictEqual(f.top2BlockBuyBnb, 1.5);
});

// ═══════════ B. 门臂 mm_double_giant_block ═══════════
console.log('B. 门臂 mm_double_giant_block');
check('B1 判据 top2BlockBuyBnb >= 2.6：恰线 2.6 命中、2.59 不命中', () => {
    assert.strictEqual(FP.armMmDoubleGiantBlock({ top2BlockBuyBnb: 2.6 }).hit, true);
    assert.strictEqual(FP.armMmDoubleGiantBlock({ top2BlockBuyBnb: 2.59 }).hit, false);
    assert.strictEqual(FP.armMmDoubleGiantBlock({ top2BlockBuyBnb: 3.0 }).hit, true);
});
check('B2 键缺席/非有限数 → fail-open 不命中', () => {
    assert.strictEqual(FP.armMmDoubleGiantBlock({}).hit, false);
    assert.strictEqual(FP.armMmDoubleGiantBlock({ top2BlockBuyBnb: null }).hit, false);
    assert.strictEqual(FP.armMmDoubleGiantBlock(null).hit, false);
});
check('B3 在显式激活臂码清单（ACTIVATION_ONLY）', () => {
    assert.ok(FP.ACTIVATION_ONLY_ARM_CODES.has('mm_double_giant_block'));
});
check('B4 ★普通做市币激活清单含本臂（T325 起十一条），链序在 T325 臂之前、holder_stall 之后', () => {
    const mm = PTR.POINT_TYPES.find((t) => t.id === 'market_maker_regular_pit');
    assert.ok(mm.policy.factorCheckArmActivate.includes('mm_double_giant_block'));
    assert.strictEqual(mm.policy.factorCheckArmActivate.length, 28);
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 21], 'mm_burst_then_dry');
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 20], 'mm_holder_stall');
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 19], 'mm_multi_wallet_bundle');
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 18], 'mm_exact_roundtrip');
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 17], 'mm_big_block_buy');
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 16], 'mm_first_block_pump_fade');
    assert.strictEqual(mm.policy.factorCheckArmActivate[mm.policy.factorCheckArmActivate.length - 15], 'mm_thin_main_blocks');
});
check('B4b 门码 [本臂] + 类别=组织性（与巨大购买块 / 同块成对同族）', () => {
    assert.deepStrictEqual(FP.GATE_ARM_CODES['mm_double_giant_block'], ['mm_double_giant_block']);
    assert.strictEqual(FP.factorGateCategory('mm_double_giant_block'), 'organized');
    assert.strictEqual(FP.FACTOR_GATE_CATEGORY_BY_ID['mm_double_giant_block'], 'organized');
});
check('B5 版本：FP83 / PT161', () => {
    assert.strictEqual(FP.FACTOR_PREBUY_VERSION, 'FP162');
    assert.strictEqual(PTR.POINT_TYPE_VERSION, 'PT304');
});

console.log(`\n_test_mm_double_giant_block: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
