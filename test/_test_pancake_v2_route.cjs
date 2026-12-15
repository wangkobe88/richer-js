#!/usr/bin/env node
/**
 * PancakeSwapV2Trader 多 quote 路由解析（移植 rich-js test-pancake-v2-route.js 核心用例）
 * 零 DB 零网络：原型实例 + stub factory/router。
 * 用法：node test/_test_pancake_v2_route.cjs
 */
'use strict';
const assert = require('assert');
const { ethers } = require('ethers');
const PancakeSwapV2Trader = require('../src/trading-engine/traders/implementations/PancakeSwapV2Trader');

let passed = 0, failed = 0;
async function test(name, fn) {
    try { await fn(); passed++; console.log(`  ✓ ${name}`); }
    catch (e) { failed++; console.error(`  ✗ ${name}\n     ${e.message}`); }
}

const WBNB = '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c';
const WBNB_CHECKSUM = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const SPCXB = '0xbe9d156892e55e7154bcd3cb0fea677f9d3103e1';
const QQQB = '0x205812cdbed920aff76c6580abd681a46d11efc7';
const TOKEN = '0xtoken11111111111111111111111111111111111';
const ZERO = '0x0000000000000000000000000000000000000000';

function makeFactory(pairs) {
    const map = new Map();
    for (const [a, b, p] of pairs) {
        const ka = a.toLowerCase(), kb = b.toLowerCase();
        map.set(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`, p);
    }
    let calls = 0;
    return {
        calls: () => calls,
        contract: {
            getPair: async (a, b) => {
                calls++;
                const ka = a.toLowerCase(), kb = b.toLowerCase();
                return map.get(ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`) || ethers.ZeroAddress;
            },
        },
    };
}

function makeRouter(outByPathLen) {
    let calls = 0;
    const paths = [];
    return {
        calls: () => calls,
        paths: () => paths,
        contract: {
            getAmountsOut: async (amountIn, path) => {
                calls++;
                paths.push([...path]);
                const out = outByPathLen[path.length];
                if (out === undefined) throw new Error(`stub: 未预设 ${path.length} 跳路径`);
                return [amountIn, out];
            },
        },
    };
}

function makeTrader(factory, router) {
    const t = Object.create(PancakeSwapV2Trader.prototype);
    t._routeCache = new Map();
    t._pairAddrCache = new Map();
    t.factoryContract = factory.contract;
    t.routerContract = router.contract;
    return t;
}

(async () => {
    console.log('🧪 PancakeSwapV2Trader 多 quote 路由测试\n');

    await test('权威 quoteAddress：无 WBNB 池但有 SPCXB 主池 → 二跳 [token,SPCXB,WBNB]，零试算', async () => {
        const f = makeFactory([[TOKEN, SPCXB, '0xpairSPCXB'], [WBNB, SPCXB, '0xlegSPCXB']]);
        const r = makeRouter({});
        const t = makeTrader(f, r);
        const route = await t._resolveRoute(TOKEN, 10n ** 16n, { quoteAddress: SPCXB.toUpperCase() });
        assert.strictEqual(route.pair, '0xpairSPCXB');
        assert.strictEqual(route.quote, SPCXB);
        assert.deepStrictEqual(route.buyPath, [WBNB_CHECKSUM, SPCXB, TOKEN]);
        assert.deepStrictEqual(route.sellPath, [TOKEN, SPCXB, WBNB_CHECKSUM]);
        assert.strictEqual(r.calls(), 0, '权威 quote 不试算（零 getAmountsOut）');
    });

    await test('quoteToken 兼容别名：options.quoteToken 同走权威 quote', async () => {
        const f = makeFactory([[TOKEN, SPCXB, '0xpairSPCXB'], [WBNB, SPCXB, '0xlegSPCXB']]);
        const r = makeRouter({});
        const t = makeTrader(f, r);
        const route = await t._resolveRoute(TOKEN, 10n ** 16n, { quoteToken: SPCXB });
        assert.strictEqual(route.quote, SPCXB);
        assert.strictEqual(r.calls(), 0);
    });

    await test('枚举选优：WBNB 废池 vs SPCXB 深池 → 试算选输出大的多跳', async () => {
        const f = makeFactory([
            [TOKEN, WBNB, '0xpairWbnb'],
            [TOKEN, SPCXB, '0xpairSPCXB'],
            [WBNB, SPCXB, '0xlegSPCXB'],
        ]);
        const r = makeRouter({ 2: 100n, 3: 9000n });
        const t = makeTrader(f, r);
        const route = await t._resolveRoute(TOKEN, 10n ** 16n);
        assert.strictEqual(route.pair, '0xpairSPCXB');
        assert.strictEqual(route.buyPath.length, 3);
        assert.ok(r.calls() >= 2, '两条可行路径各试算一次');
    });

    await test('A 型修复：完全无 WBNB 池只有 QQQB 池 → 枚举发现多跳可达', async () => {
        const f = makeFactory([[TOKEN, QQQB, '0xpairQQQB'], [WBNB, QQQB, '0xlegQQQB']]);
        const r = makeRouter({ 3: 5000n });
        const t = makeTrader(f, r);
        const route = await t._resolveRoute(TOKEN);
        assert.strictEqual(route.pair, '0xpairQQQB');
        assert.deepStrictEqual(route.buyPath, [WBNB_CHECKSUM, QQQB, TOKEN]);
    });

    await test('无任何候选池 → throw 未找到交易对', async () => {
        const f = makeFactory([]);
        const t = makeTrader(f, makeRouter({}));
        await assert.rejects(() => t._resolveRoute(TOKEN), /未找到代币.*与任何候选 quote/);
    });

    await test('quote 有池但无 WBNB 中转 → 该路径跳过；唯一池无中转 → throw', async () => {
        const f = makeFactory([[TOKEN, SPCXB, '0xpairSPCXB']]);
        const t = makeTrader(f, makeRouter({}));
        await assert.rejects(() => t._resolveRoute(TOKEN, undefined, { quoteAddress: SPCXB }), /均无 WBNB 中转池/);
    });

    await test('权威 quote 无池 → 回落枚举（WBNB 池存在则单跳选中）', async () => {
        const f = makeFactory([[TOKEN, WBNB, '0xpairWbnb']]);
        const r = makeRouter({ 2: 123n });
        const t = makeTrader(f, r);
        const route = await t._resolveRoute(TOKEN, undefined, { quoteAddress: SPCXB });
        assert.strictEqual(route.quote, WBNB);
        assert.deepStrictEqual(route.sellPath, [TOKEN, WBNB_CHECKSUM]);
    });

    await test('零地址 quoteAddress 视为未传，走枚举', async () => {
        const f = makeFactory([[TOKEN, WBNB, '0xpairWbnb']]);
        const router = makeRouter({ 2: 55n });
        const t = makeTrader(f, router);
        const route = await t._resolveRoute(TOKEN, undefined, { quoteAddress: ZERO });
        assert.strictEqual(route.quote, WBNB);
    });

    await test('路由缓存：同 token 第二次解析零 getPair 零试算', async () => {
        const f = makeFactory([[TOKEN, WBNB, '0xpairWbnb']]);
        const r = makeRouter({ 2: 77n });
        const t = makeTrader(f, r);
        const a = await t._resolveRoute(TOKEN);
        const cf = f.calls(), cr = r.calls();
        const b = await t._resolveRoute(TOKEN);
        assert.strictEqual(f.calls(), cf);
        assert.strictEqual(r.calls(), cr);
        assert.strictEqual(a.pair, b.pair);
    });

    await test('缓存后 quoteAddress 变化 → 作废旧缓存重解析', async () => {
        const f = makeFactory([[TOKEN, WBNB, '0xpairWbnb'], [TOKEN, SPCXB, '0xpairSPCXB'], [WBNB, SPCXB, '0xlegSPCXB']]);
        const r = makeRouter({ 2: 221n, 3: 999n });
        const t = makeTrader(f, r);
        const first = await t._resolveRoute(TOKEN, undefined, { quoteAddress: WBNB });
        assert.strictEqual(first.quote, WBNB);
        const second = await t._resolveRoute(TOKEN, undefined, { quoteAddress: SPCXB });
        assert.strictEqual(second.quote, SPCXB);
        const cf = f.calls(), cr = r.calls();
        const third = await t._resolveRoute(TOKEN, undefined, { quoteAddress: SPCXB });
        assert.strictEqual(f.calls(), cf);
        assert.strictEqual(r.calls(), cr);
        assert.strictEqual(third.quote, SPCXB);
    });

    await test('全部路径试算失败 → throw（不静默选空路由）', async () => {
        const f = makeFactory([[TOKEN, WBNB, '0xpairWbnb']]);
        const t = makeTrader(f, makeRouter({}));
        await assert.rejects(() => t._resolveRoute(TOKEN), /getAmountsOut 均失败/);
    });

    console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
    process.exit(failed > 0 ? 1 : 0);
})();
