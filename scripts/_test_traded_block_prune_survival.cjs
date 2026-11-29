#!/usr/bin/env node
/**
 * T259b T249 块链跨 prune 存活单测（2026-11-29 0xab53f52e 案）——零 DB 零网络。
 *   事故现场：开盘 4 块入链 → 112min 静默 → P17 prune 清 state → 复流重注册 →
 *   链/计数清零 → 引擎快照 tradedBlkCount=5/blk5=null（FA 重放应有 9 块 blk5=51.14）。
 *   修复=模块级 Map 跨 prune 存活（registerToken 回填 + 写点同步计数）。
 *   决策级影响：steady 腿 T249/T250 三门（bc<60 / c5∈[0,40) / c5≥40∧bc≥60）
 *   在复流票上吃残缺链。
 */
'use strict';

const assert = require('assert');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FA = require(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'));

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

console.log('A. 事故现场反证（未修复形状=链清零）语义与修复后行为');
{
    const fa = new FA({}, { info() {}, warn() {}, error() {} });
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    // 开盘 4 块（价格逐块抬升）
    const launch = [
        { block_number: 100, timestamp: T0 + 1000, price_bnb: 1e-9 },
        { block_number: 101, timestamp: T0 + 2000, price_bnb: 1.1e-9 },
        { block_number: 102, timestamp: T0 + 3000, price_bnb: 1.2e-9 },
        { block_number: 103, timestamp: T0 + 4000, price_bnb: 1.3e-9 },
    ];
    for (const x of launch) fa.processTick(mkTick(x));
    let f = fa.buildFactorMap('0xtoken', T0 + 5000);
    check('A1 开盘 4 块后：tradedBlkCount=4、blk5=null（块不足 6）',
        () => assert.deepStrictEqual([f.tradedBlkCount, f.tradedBlkChg5Pct], [4, null]));
    // 112min 静默 → prune（maxAge 30min；token 无持仓、非 held）
    const pruned = fa.pruneStaleTokens(30 * 60000, new Set(), T0 + 5000 + 112 * 60000);
    check('A2 prune 清掉 state：pruned=1、getTokenState null',
        () => assert.deepStrictEqual([pruned, fa.getTokenState('0xtoken')], [1, null]));
    // 复流重锚（引擎 _registerToken 分支：meta createdAtMs 权威锚）
    fa.registerToken('0xtoken', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T', creatorAddress: null });
    f = fa.buildFactorMap('0xtoken', T0 + 5000 + 112 * 60000 + 1000);
    check('A3 复流重注册后：块链/计数跨 prune 存活（tradedBlkCount=4 不回零）',
        () => assert.deepStrictEqual([f.tradedBlkCount, f.tradedBlkChg5Pct], [4, null]));
    // 再喂 5 个拉升块 → 链 9 → blk5 可算（事故现场修复：51.14 形状）
    let blk = 104, ts = T0 + 5000 + 112 * 60000 + 2000;
    for (const p of [2e-9, 3e-9, 4e-9, 5e-9, 6e-9]) {
        fa.processTick(mkTick({ block_number: blk++, timestamp: ts, price_bnb: p }));
        ts += 1000;
    }
    f = fa.buildFactorMap('0xtoken', ts);
    // 链 9：blk5 = 链[8] 6e-9 vs 链[3] 1.3e-9 → +361.54%
    check('A4 复流后再加 5 块：tradedBlkCount=9、blk5=361.54（全史链参与计算，非残缺 5 块）',
        () => assert.deepStrictEqual([f.tradedBlkCount, f.tradedBlkChg5Pct], [9, 361.54]));
}

console.log('B. 幂等 / 首注 / 同块更新语义');
{
    // 模块 Map 跨实例共享（设计语义）——用独立地址避免 A 段残留
    const fa2 = new FA({}, { info() {}, warn() {}, error() {} });
    fa2.registerToken('0xtoken2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T2', creatorAddress: null });
    fa2.processTick(mkTick({ token_address: '0xtoken2', block_number: 100, timestamp: T0 + 1000, price_bnb: 1e-9 }));
    fa2.processTick(mkTick({ token_address: '0xtoken2', block_number: 100, timestamp: T0 + 1500, price_bnb: 1.5e-9 })); // 同块只更新末价
    fa2.processTick(mkTick({ token_address: '0xtoken2', block_number: 101, timestamp: T0 + 2000, price_bnb: 2e-9 }));
    fa2.registerToken('0xtoken2', { createdAtMs: T0, totalSupply: 1e9, symbol: 'T2', creatorAddress: null }); // 重复注册幂等
    let f = fa2.buildFactorMap('0xtoken2', T0 + 3000);
    check('B1 同块末价更新不新增块 + 重复注册不重置：tradedBlkCount=2、blk5=null（<6）',
        () => assert.deepStrictEqual([f.tradedBlkCount, f.tradedBlkChg5Pct], [2, null]));
}

console.log('C. 源码口径');
{
    const src = require('fs').readFileSync(path.join(ROOT, 'src', 'services', 'FourMemeFactorAggregator.js'), 'utf8');
    check('C1 模块级 Map 在场（_tradedBlockChainsByToken/_tradedBlockCountsByToken）+ registerToken 回填 + 写点同步',
        () => {
            assert.ok(src.includes('const _tradedBlockChainsByToken = new Map();'));
            assert.ok(src.includes('const _tradedBlockCountsByToken = new Map();'));
            assert.ok(src.includes('state._tradedBlockPrices = saved;'));
            assert.ok(src.includes('_tradedBlockCountsByToken.set(tokenAddress, state._tradedBlockCount);'));
        });
}

console.log(`\nT249 块链跨 prune 存活单测：${passed} 通过，${failed} 失败`);
process.exit(failed > 0 ? 1 : 0);
