#!/usr/bin/env node
/**
 * 外盘行情 watcher 单测（零 DB 零网络）
 * 覆盖：V2/V3 解码与现货价；只订阅 active pair（绝不订阅 factory/router）；非 active 日志丢弃；
 *      游标/迟到日志过滤；Sync/Swap 价格回调与同 tx 去重；退订；重连后重锚；V3-only 告警错误。
 * 用法：node test/_test_external_market_watcher.cjs
 */
'use strict';
const assert = require('assert');
const { EventEmitter } = require('events');
const { ethers } = require('ethers');
const { ExternalMarketWatcher } = require('../src/collectors/external-market-watcher');
const {
    CHAINS, TOPIC0, ABI, topicsForVersion, classifyTopic0,
} = require('../src/collectors/external-market/chain-configs');
const {
    Decimal, decodeV2Sync, decodeV2Swap, decodeV3Swap,
    spotFromReserves, swapFromV2,
} = require('../src/collectors/external-market/swap-decoder');

let pass = 0, fail = 0;
async function t(name, fn) {
    try { await fn(); pass++; console.log(`  ✓ ${name}`); }
    catch (e) { fail++; console.log(`  ✗ ${name}\n     ${e.stack || e.message}`); }
}
const ok = (c, n, actual) => { if (!c) throw new Error(`${n}${actual !== undefined ? ' | ' + JSON.stringify(actual) : ''}`); };

const TOKEN = '0xd1ad9487454b67e8ed79124388d7e4ec994a7777';
const QUOTE = '0x9b8e987e6fec8cf1380c4dca7071e2c7853aeea1';
const WBNB = CHAINS.bsc.wbnb;
const PAIR = '0xf1ba6f2519c2b320def11994a936819b73636a5e';
const ZERO = ethers.ZeroAddress;

function mkClient() {
    const c = new EventEmitter();
    c.subs = [];
    c.removed = [];
    c.connected = false;
    c.connect = () => { c.connected = true; };
    c.stop = () => { c.connected = false; };
    c.isOpen = () => c.connected;
    c.addSubscription = async (name, params) => { c.subs.push({ name, params }); return 'sub-' + name; };
    c.removeSubscription = (name) => { c.removed.push(name); return true; };
    return c;
}
function mkLogger() {
    return { info() {}, warn() {}, error() {}, debug() {} };
}
function encodeSync(r0, r1) {
    return ethers.AbiCoder.defaultAbiCoder().encode(['uint112', 'uint112'], [r0, r1]);
}
function encodeSwap({ sender, recipient, a0in, a1in, a0out, a1out }) {
    return ethers.AbiCoder.defaultAbiCoder().encode(
        ['uint256', 'uint256', 'uint256', 'uint256'],
        [a0in, a1in, a0out, a1out],
    );
}

(async () => {
    console.log('🧪 ExternalMarketWatcher 测试\n');

    await t('纯函数：V2 Sync/Swap、V3 Swap 解码与现货价', async () => {
        assert.strictEqual(classifyTopic0(TOPIC0.V2_SYNC), 'v2-sync');
        assert.strictEqual(classifyTopic0(TOPIC0.V2_SWAP), 'v2-swap');
        assert.strictEqual(classifyTopic0(TOPIC0.V3_SWAP), 'v3-swap');
        assert.strictEqual(classifyTopic0(TOPIC0.V3_SWAP_EXT), 'v3-swap');
        assert.deepStrictEqual([...topicsForVersion(2)].sort(), [TOPIC0.V2_SWAP, TOPIC0.V2_SYNC].sort());
        const sync = decodeV2Sync({ data: encodeSync(1000n, 2000n) });
        ok(sync.reserve0 === 1000n && sync.reserve1 === 2000n, 'decodeV2Sync');
        const swapped = decodeV2Swap({
            topics: [TOPIC0.V2_SWAP, ethers.zeroPadValue(TOKEN, 32), ethers.zeroPadValue(TOKEN, 32)],
            data: encodeSwap({ a0in: 10n, a1in: 0n, a0out: 0n, a1out: 5n }),
        });
        ok(swapped.amount0In === 10n && swapped.amount1Out === 5n, 'decodeV2Swap');
        const pool = { token: TOKEN, quote: QUOTE, token0: TOKEN, token1: QUOTE, decimals0: 18, decimals1: 18 };
        const spot = spotFromReserves(pool, 1000n * 10n ** 18n, 2n * 10n ** 18n);
        ok(spot.toString() === '0.002', 'spotFromReserves quote/token', spot.toString());
        const sw = swapFromV2(swapped, pool);
        ok(sw.side === 'sell', 'swapFromV2 方向=sell（token in / quote out）', sw.side);
        const v3 = decodeV3Swap({
            topics: [TOPIC0.V3_SWAP, ethers.zeroPadValue(TOKEN, 32), ethers.zeroPadValue(TOKEN, 32)],
            data: ethers.AbiCoder.defaultAbiCoder().encode(
                ['int256', 'int256', 'uint160', 'uint128', 'int24'],
                [10n, -5n, (2n ** 96n), 1000n, 0],
            ),
        });
        ok(v3.amount0 === 10n && v3.amount1 === -5n && v3.sqrtPriceX96 === 2n ** 96n, 'decodeV3Swap');
    });

    // 真实 watcher（stub 网络层与读池状态）
    const client = mkClient();
    const provider = { getBlockNumber: async () => 100 };
    const prices = [];
    const watcher = new ExternalMarketWatcher({
        config: { quoteRateTtlMs: 30000 },
        logger: mkLogger(),
        experimentId: 'exp-test',
        chain: CHAINS.bsc,
        provider,
        wsClient: client,
        onPrice: (evt) => prices.push(evt),
    });
    watcher._discoverV2Pair = async ({ quoteToken }) => ({ pair: PAIR, quote: (quoteToken || WBNB).toLowerCase() });
    watcher._readDecimals = async () => 18;
    watcher._readV2State = async () => ({
        token0: TOKEN.toUpperCase(), token1: QUOTE, reserve0: 1000n * 10n ** 18n, reserve1: 2n * 10n ** 18n,
    });
    watcher._getQuoteRate = async () => new Decimal('0.5'); // 测试用固定 1 quote=0.5 BNB

    await t('watch：只订阅 active pair 的 logs（Sync/Swap topics），不订阅 factory/router', async () => {
        watcher.start();
        const w = await watcher.watch({ token: TOKEN, quoteToken: QUOTE, dexPool: PAIR, platform: 'flap' });
        ok(w.active && w.pair === PAIR && w.quote === QUOTE, 'watch 激活', w);
        ok(client.subs.length === 1, '仅一个订阅', client.subs);
        const sub = client.subs[0];
        ok(sub.name === `pool:${PAIR}` && sub.params[0] === 'logs', '订阅方法=logs', sub);
        ok(sub.params[1].address === PAIR, '订阅 address 仅=active pair（非 factory/router）', sub.params[1].address);
        ok(Array.isArray(sub.params[1].topics[0]) && sub.params[1].topics[0].includes(TOPIC0.V2_SYNC) && sub.params[1].topics[0].includes(TOPIC0.V2_SWAP),
            'topics 过滤仅 Sync/Swap', sub.params[1].topics);
        ok(watcher.stats.anchorCount === 1 && w.cursor && w.cursor.blockNumber === 100 && w.cursor.logIndex === -1, '订阅后重锚游标', w.cursor);
    });

    await t('Sync 日志 → 更新储备并回调 priceBnb（quote rate 0.5）', async () => {
        // reserves: token0=TOKEN 2000e18, token1=QUOTE 10e18 → spot=0.005 quote → ×0.5=0.0025 BNB
        client.emit('notification', `pool:${PAIR}`, {
            address: PAIR, blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xtx1',
            topics: [TOPIC0.V2_SYNC], data: encodeSync(2000n * 10n ** 18n, 10n * 10n ** 18n),
        });
        await new Promise(r => setTimeout(r, 5));
        ok(prices.length === 1, '收到 1 次价格回调', prices.length);
        ok(prices[0].tokenAddress === TOKEN && prices[0].pair === PAIR && prices[0].kind === 'v2-sync', '回调 token/pair/kind', prices[0]);
        ok(Math.abs(Number(prices[0].priceQuote.toString()) - 0.005) < 1e-12, 'priceQuote=0.005', prices[0].priceQuote.toString());
        ok(Math.abs(Number(prices[0].priceBnb.toString()) - 0.0025) < 1e-12, 'priceBnb=0.0025', prices[0].priceBnb.toString());
        const w = watcher.getWatch(TOKEN);
        ok(w.cursor.blockNumber === 101 && w.cursor.logIndex === 1, '游标推进', w.cursor);
    });

    await t('非 active 地址日志 → 丢弃并计数；迟到/同位日志 → stale 丢弃', async () => {
        const before = prices.length;
        client.emit('notification', `pool:${PAIR}`, {
            address: '0x000000000000000000000000000000000000dEaD', blockNumber: '0x66', logIndex: '0x1',
            transactionHash: '0xforeign', topics: [TOPIC0.V2_SYNC], data: encodeSync(1n, 1n),
        });
        client.emit('notification', `pool:${PAIR}`, {
            address: PAIR, blockNumber: '0x65', logIndex: '0x1', transactionHash: '0xstale',
            topics: [TOPIC0.V2_SYNC], data: encodeSync(1n, 1n),
        });
        client.emit('notification', `pool:${PAIR}`, {
            address: PAIR, blockNumber: '0x64', logIndex: '0x9', transactionHash: '0xstale2',
            topics: [TOPIC0.V2_SYNC], data: encodeSync(1n, 1n),
        });
        await new Promise(r => setTimeout(r, 5));
        ok(prices.length === before, '异地址/迟到日志不产生价格', prices.length);
        ok(watcher.stats.droppedForeignLogs >= 1, 'foreign 日志计数', watcher.stats.droppedForeignLogs);
        ok(watcher.stats.staleLogs >= 2, 'stale 日志计数', watcher.stats.staleLogs);
    });

    await t('同 tx 的 Sync+Swap 不重复发价；新 tx Swap 可发价', async () => {
        const before = prices.length;
        client.emit('notification', `pool:${PAIR}`, {
            address: PAIR, blockNumber: '0x67', logIndex: '0x1', transactionHash: '0xtx2',
            topics: [TOPIC0.V2_SYNC], data: encodeSync(3000n * 10n ** 18n, 12n * 10n ** 18n),
        });
        await new Promise(r => setTimeout(r, 5));
        ok(prices.length === before + 1, 'Sync 发价一次', prices.length - before);
        client.emit('notification', `pool:${PAIR}`, {
            address: PAIR, blockNumber: '0x67', logIndex: '0x2', transactionHash: '0xtx2',
            topics: [TOPIC0.V2_SWAP, ethers.zeroPadValue(TOKEN, 32), ethers.zeroPadValue(TOKEN, 32)],
            data: encodeSwap({ a0in: 0n, a1in: 5n, a0out: 10n, a1out: 0n }),
        });
        await new Promise(r => setTimeout(r, 5));
        ok(prices.length === before + 1, '同 tx Swap 去重', prices.length - before);
    });

    await t('重连/重订阅 subscribed → 重新重锚（anchorCount 递增）', async () => {
        const before = watcher.stats.anchorCount;
        client.emit('subscribed', `pool:${PAIR}`, 'sub-new');
        await new Promise(r => setTimeout(r, 10));
        ok(watcher.stats.anchorCount === before + 1, 'subscribed 后重锚', watcher.stats.anchorCount);
    });

    await t('unwatch → 退订 active pair 并停止处理该票日志', async () => {
        watcher.unwatch(TOKEN);
        ok(client.removed.includes(`pool:${PAIR}`), '调用 removeSubscription', client.removed);
        ok(!watcher.isWatching(TOKEN), 'isWatching=false');
        const before = prices.length;
        client.emit('notification', `pool:${PAIR}`, {
            address: PAIR, blockNumber: '0x68', logIndex: '0x1', transactionHash: '0xtx3',
            topics: [TOPIC0.V2_SYNC], data: encodeSync(100n, 100n),
        });
        await new Promise(r => setTimeout(r, 5));
        ok(prices.length === before, '退订后不再发价', prices.length);
    });

    await t('无 V2 池但存在 V3 池（liquidity>0）→ watch 抛 V3_UNSUPPORTED 且不订阅', async () => {
        const ifaceFactoryV2 = new ethers.Interface(ABI.FACTORY_V2);
        const ifaceFactoryV3 = new ethers.Interface(ABI.FACTORY_V3);
        const ifacePoolV3 = new ethers.Interface(ABI.POOL_V3);
        const v3Pool = '0x00000000000000000000000000000000000000a3';
        const v2Factory = CHAINS.bsc.v2Factory;
        const v3Factories = CHAINS.bsc.v3Factories;
        const rpcProvider = {
            getBlockNumber: async () => 100,
            call: async (tx) => {
                const to = tx.to.toLowerCase();
                if (to === v2Factory) return ifaceFactoryV2.encodeFunctionResult('getPair', [ZERO]);
                if (v3Factories.includes(to)) {
                    const parsed = ifaceFactoryV3.parseTransaction({ data: tx.data });
                    const hit = parsed.args[2] === 500n;
                    return ifaceFactoryV3.encodeFunctionResult('getPool', [hit ? v3Pool : ZERO]);
                }
                if (to === v3Pool) return ifacePoolV3.encodeFunctionResult('liquidity', [1000n]);
                throw new Error(`unexpected call to ${to}`);
            },
        };
        const c2 = mkClient();
        const w2 = new ExternalMarketWatcher({
            config: {}, logger: mkLogger(), experimentId: 'exp-v3', chain: CHAINS.bsc,
            provider: rpcProvider, wsClient: c2, onPrice: () => {},
        });
        w2.start();
        let err = null;
        try { await w2.watch({ token: TOKEN, quoteToken: QUOTE }); } catch (e) { err = e; }
        ok(err && err.code === 'V3_UNSUPPORTED' && /PCS V3/.test(err.message), 'V3-only → V3_UNSUPPORTED 错误', err && { code: err.code, msg: err.message });
        ok(c2.subs.length === 0, 'V3-only 不建立任何订阅', c2.subs);
    });

    console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
    process.exit(fail > 0 ? 1 : 0);
})();
