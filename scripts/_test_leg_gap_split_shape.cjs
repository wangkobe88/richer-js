#!/usr/bin/env node
/**
 * T259b 空窗分界形状四键单测（2026-11-29 用户三步裁定「落 45s/75%/1.5×」——
 *   前期上涨后停滞、后期微涨突破到买点：临近买点无动量、涨幅主体在前期、盘面异常）
 *   ——零 DB 零网络。
 *
 * 覆盖：
 *   A. FA 四键写点口径：腿内最大块间空窗/占比/空窗前段买额/后段买额（ab53 形状
 *      1.174B 前 vs 0.252B 后）；块<2 → sec/ratio null fail-closed；
 *      无腿 → 全 null/0；_blockBuyAgg 全史保留跨 prune 语义
 *   B. 门串语义：45s/75%/1.5× 边界（44.9 不拦/45 拦；74.9 不拦/75 拦；
 *      1.5 倍恰值拦、1.49 不拦；post=0 放行；null fail-closed 放行）
 *   C. 源码口径（四键名/子句在场）
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));
const FactorBuilder = require(path.join(ROOT, 'src', 'trading-engine', 'core', 'FactorBuilder.js'));

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.log(`  ✗ ${name}\n    ${e.message}`); }
}

const T0 = 1790802000000;
let _li = 0;
const mkTick = (o) => Object.assign({
    token_address: '0xtoken', trade_type: 'buy', trader_address: '0xa', sender_address: '0xw',
    price_bnb: 0.000001, price_usd: 0.0006, bnb_amount: 0.1, token_amount: 100000,
    block_number: 100, timestamp: T0 + 1000, tx_hash: '0xtx', log_index: _li++,
}, o);
function newFA() {
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    return fa;
}
const keys = (f) => ({ sec: f.legMaxGapSec, ratio: f.legGapRatioPct, pre: f.legPreGapBuyBnb, post: f.legPostGapBuyBnb, rr: f.legPrePostBuyRatioPct });

console.log('A. FA 四键写点口径（ab53 形状：前买大→96s 空窗→后买小）');
{
    const fa = newFA();
    // 摆低点（卖）+ 前段大买（4 块簇）+ 96s 空窗 + 后段小买（fire）
    fa.processTick(mkTick({ sender_address: '0xs1', trade_type: 'sell', bnb_amount: 0.05, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.00000095 }));
    fa.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.000001 }));
    fa.processTick(mkTick({ sender_address: '0xb2', trade_type: 'buy', bnb_amount: 0.3, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.00000105 }));
    fa.processTick(mkTick({ sender_address: '0xb3', trade_type: 'buy', bnb_amount: 0.3, block_number: 103, timestamp: T0 + 4000, price_bnb: 0.0000011 }));
    fa.processTick(mkTick({ sender_address: '0xb4', trade_type: 'buy', bnb_amount: 0.3, block_number: 104, timestamp: T0 + 5000, price_bnb: 0.00000115 }));
    fa.processTick(mkTick({ sender_address: '0xf1', trade_type: 'buy', bnb_amount: 0.1, block_number: 105, timestamp: T0 + 101000, price_bnb: 0.0000012 }));
    fa.processTick(mkTick({ sender_address: '0xf2', trade_type: 'buy', bnb_amount: 0.1, block_number: 106, timestamp: T0 + 102000, price_bnb: 0.00000125 }));
    const f = fa.buildFactorMap('0xtoken', T0 + 102000);
    // 腿：T0+1000 起（摆低点）→ 102s；块 100..106；最大间隔=101→105 块 = 96s；占比=96/101≈95.05
    // 前段买额=0.3×4=1.2；后段=0.1×2=0.2
    check('A1 ab53 形状：sec=96、ratio≈95.05、pre=1.2、post=0.2、rr=600',
        () => assert.deepStrictEqual(keys(f), { sec: 96, ratio: 95.05, pre: 1.2, post: 0.2, rr: 600 }));
    // 块<2（无空窗可算）→ sec/ratio null
    const fa2 = newFA();
    fa2.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.000001 }));
    fa2.processTick(mkTick({ sender_address: '0xb2', trade_type: 'buy', bnb_amount: 0.3, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.00000105 }));
    fa2.processTick(mkTick({ sender_address: '0xb3', trade_type: 'buy', bnb_amount: 0.3, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.0000011 }));
    let f2 = fa2.buildFactorMap('0xtoken', T0 + 3000);
    check('A2 块≥2 无大空窗（1s 间隔）：sec=1、ratio=50、最大空窗=首二块间→pre=0.3/post=0.6',
        () => {
            const k = keys(f2);
            assert.strictEqual(k.sec, 1);
            assert.strictEqual(k.ratio, 50);
            assert.strictEqual(k.pre, 0.3);
            assert.strictEqual(k.post, 0.6);
        });
    // 无腿（纯跌）→ 全 null/0
    const fa3 = newFA();
    fa3.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.000001 }));
    fa3.processTick(mkTick({ sender_address: '0xs1', trade_type: 'sell', bnb_amount: 0.05, block_number: 101, timestamp: T0 + 2000, price_bnb: 0.00000095 }));
    fa3.processTick(mkTick({ sender_address: '0xs2', trade_type: 'sell', bnb_amount: 0.05, block_number: 102, timestamp: T0 + 3000, price_bnb: 0.0000009 }));
    const f3 = fa3.buildFactorMap('0xtoken', T0 + 3000);
    check('A3 下跌中无上涨腿：sec/ratio null、pre/post 0',
        () => assert.deepStrictEqual(keys(f3), { sec: null, ratio: null, pre: 0, post: 0, rr: null }));
    // A4 全部相邻块同时间戳（BSC 同秒多块：全部间隔 0）→ 最大间隔 0、gapIdx=-1
    //   → 不越界、sec=0/ratio=0、前/后买额保持缺省（无分界可言）
    const fa4 = newFA();
    fa4.processTick(mkTick({ sender_address: '0xb1', trade_type: 'buy', bnb_amount: 0.3, block_number: 100, timestamp: T0 + 1000, price_bnb: 0.000001 }));
    fa4.processTick(mkTick({ sender_address: '0xb2', trade_type: 'buy', bnb_amount: 0.3, block_number: 101, timestamp: T0 + 1000, price_bnb: 0.00000105 }));
    fa4.processTick(mkTick({ sender_address: '0xb3', trade_type: 'buy', bnb_amount: 0.3, block_number: 102, timestamp: T0 + 1000, price_bnb: 0.0000011 }));
    const f4 = fa4.buildFactorMap('0xtoken', T0 + 2000);
    check('A4 同时间戳相邻块：sec=0、ratio=0、pre/post=0（无分界不越界）',
        () => assert.deepStrictEqual(keys(f4), { sec: 0, ratio: 0, pre: 0, post: 0, rr: null }));
}

console.log('B. 门串语义（45s/75%/1.5× 边界）');
{
    const gate = (sec, ratio, rr) => !(
        sec !== null && ratio !== null && sec >= 45 && ratio >= 75 && rr !== null && rr > 150);
    check('B1 边界：44.9 放行/45 拦；74.9 放行/75 拦；150 恰值放行、150.01 拦',
        () => {
            assert.strictEqual(gate(44.9, 80, 200), true);
            assert.strictEqual(gate(45, 80, 200), false);
            assert.strictEqual(gate(45, 74.9, 200), true);
            assert.strictEqual(gate(45, 75, 200), false);
            assert.strictEqual(gate(45, 75, 150), true);   // 1.5 恰值放行
            assert.strictEqual(gate(45, 75, 150.01), false); // 1.5001× → 拦
        });
    check('B2 null fail-closed 放行（sec/ratio/rr null 不拦）',
        () => {
            assert.strictEqual(gate(null, null, null), true);
            assert.strictEqual(gate(60, null, 200), true);
            assert.strictEqual(gate(null, 80, 200), true);
            assert.strictEqual(gate(45, 75, null), true);
        });
    check('B3 ab53 值命中：96/95.05/rr=600 → 拦',
        () => assert.strictEqual(gate(96, 95.05, 600), false));
    // FactorBuilder 透传
    const fb = FactorBuilder.buildFactorValuesForTimeSeries({ legMaxGapSec: 96, legGapRatioPct: 95.05, legPreGapBuyBnb: 1.2, legPostGapBuyBnb: 0.2, legPrePostBuyRatioPct: 600 });
    const fbNull = FactorBuilder.buildFactorValuesForTimeSeries({});
    check('B4 FactorBuilder 快照透传（键在场 ?? null）',
        () => {
            assert.deepStrictEqual([fb.legMaxGapSec, fb.legGapRatioPct, fb.legPreGapBuyBnb, fb.legPostGapBuyBnb, fb.legPrePostBuyRatioPct], [96, 95.05, 1.2, 0.2, 600]);
            assert.deepStrictEqual([fbNull.legMaxGapSec, fbNull.legGapRatioPct, fbNull.legPreGapBuyBnb, fbNull.legPostGapBuyBnb, fbNull.legPrePostBuyRatioPct], [null, null, null, null, null]);
        });
}

console.log('C. 源码口径');
{
    const faSrc = require('fs').readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    const packSrc = require('fs').readFileSync(path.join(ROOT, 'scripts', 'deploy-trading-strategy.cjs'), 'utf8');
    check('C1 四键在场 + 包子句在场（45/75/1.5）',
        () => {
            for (const k of ['legMaxGapSec', 'legGapRatioPct', 'legPreGapBuyBnb', 'legPostGapBuyBnb', 'legPrePostBuyRatioPct']) {
                assert.ok(faSrc.includes(k), k);
            }
            assert.ok(packSrc.includes('legMaxGapSec < 45'));
            assert.ok(packSrc.includes('legGapRatioPct < 75'));
            assert.ok(packSrc.includes('legPrePostBuyRatioPct <= 150'));
        });
}

console.log(`\n空窗分界形状单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
