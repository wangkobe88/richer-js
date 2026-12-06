/**
 * 单测：fourmeme collector ERC20 quote 盘换算（2026-12-03 44 BNCB→44 BNB 案）。
 *
 * 零 DB 零网络：打桩 _ensurePcsContracts / _getTokenQuote / _getQuoteConversion /
 * _fetchQuoteRateV2/V3/MultiHop / _emitTick，聚焦纯逻辑。
 *
 * 覆盖：
 *  A. isDustV2WbnbReserve 边界
 *  B. _getTokenQuote 缓存命中 / 失败 null / 小写化
 *  C. _fetchQuoteRateFromRpc 源①②③④顺序 + WBNB 特判 + 全 miss
 *  D. _processLog 交易分支：BNB 盘零换算 / quote 盘换算 / 盘型 null 跳过 / 汇率 null 跳过 / fundsBnb 换算 / quoteToken 透传
 *  E. _processLog 毕业分支：BNB 盘零换算 / quote 盘换算 / 汇率 null → fundsBnb null
 */
'use strict';

const assert = require('assert');
const { ethers } = require('ethers');
const { FourMemeAnkrWsCollector } = require('../src/collectors/fourmeme-ankr-ws-collector.js');

const USDT = '0x55d398326f99059fF775485246999027B3197955';
const USDT_LOWER = USDT.toLowerCase();
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const ZERO = '0x0000000000000000000000000000000000000000';

function makeCollector(config = {}) {
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    return new FourMemeAnkrWsCollector({ fourmemeWs: config }, logger, null, null, {}, null);
}

// 构造交易 logEntry（TokenPurchase/TokenSale，TRADE_DATA_TYPES 8 元组）
function makeTradeLog({ eventName = 'TokenPurchase', token, account, price, amount, cost, fee = 0n, offers = 0n, funds = 0n, txHash = '0xabc', logIndex = '0x0' }) {
    const data = ethers.AbiCoder.defaultAbiCoder().encode(
        ['address', 'address', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256'],
        [token, account, price, amount, cost, fee, offers, funds],
    );
    return {
        topics: [ethers.id(`${eventName}(address,address,uint256,uint256,uint256,uint256,uint256,uint256)`)],
        data,
        transactionHash: txHash,
        logIndex,
        blockNumber: '0x10',
    };
}

// 构造毕业 logEntry（LiquidityAdded 4 元组：token, offers, quote, funds）
function makeGradLog({ token, offers = 0n, quote = ZERO, funds = 0n, txHash = '0xdef', logIndex = '0x0' }) {
    const data = ethers.AbiCoder.defaultAbiCoder().encode(
        ['address', 'uint256', 'address', 'uint256'],
        [token, offers, quote, funds],
    );
    return {
        topics: [ethers.id('LiquidityAdded(address,uint256,address,uint256)')],
        data,
        transactionHash: txHash,
        logIndex,
        blockNumber: '0x20',
    };
}

async function runProcessLog(c, logEntry, blockTimeSec = 1000) {
    c._emitTick = (decoded) => { c.__lastEmitted = decoded; };
    c._callbacks = { onGraduation: (info) => { c.__lastGrad = info; } };
    await c._processLog(logEntry, blockTimeSec);
    return { emitted: c.__lastEmitted, grad: c.__lastGrad };
}

function approx(actual, expected, eps = 1e-12, msg) {
    assert.ok(Math.abs(actual - expected) < eps, `${msg}（actual=${actual} expected=${expected}）`);
}

// ── A. isDustV2WbnbReserve 边界 ──
function testDustReserve() {
    const min = 0.01; // BNB → 1e16 wei
    const minWei = BigInt(Math.round(0.01 * 1e18));
    assert.strictEqual(FourMemeAnkrWsCollector.isDustV2WbnbReserve(minWei - 1n, min), true, '低于门槛=灰尘');
    assert.strictEqual(FourMemeAnkrWsCollector.isDustV2WbnbReserve(minWei, min), false, '恰线=非灰尘');
    assert.strictEqual(FourMemeAnkrWsCollector.isDustV2WbnbReserve(minWei + 1n, min), false, '高于门槛=非灰尘');
    console.log('A. isDustV2WbnbReserve 边界 ✓');
}

// ── B. _getTokenQuote 缓存 / 失败 / 小写化 / 创建块竞态 ──
async function testGetTokenQuote() {
    const c = makeCollector();
    c._ensurePcsContracts = () => {}; // no-op，_helperContract 手动打桩
    const TM = '0x5c952063c7fc8610FFDB798152D69F0B9550762b';
    c._helperContract = { getTokenInfo: async () => ({ quote: USDT, tokenManager: TM }) };

    const q1 = await c._getTokenQuote('0xtoken1');
    assert.strictEqual(q1, USDT_LOWER, 'quote 小写化');

    // 缓存命中：第二次不调 getTokenInfo
    let calls = 0;
    c._helperContract = { getTokenInfo: async () => { calls++; return { quote: ZERO, tokenManager: TM }; } };
    const q2 = await c._getTokenQuote('0xtoken1');
    assert.strictEqual(q2, USDT_LOWER, '缓存命中返回原值');
    assert.strictEqual(calls, 0, '缓存命中不再查 getTokenInfo');

    // 失败 → null（不缓存，下笔重试）
    c._helperContract = { getTokenInfo: async () => { throw new Error('rpc down'); } };
    const q3 = await c._getTokenQuote('0xtoken2');
    assert.strictEqual(q3, null, '查询失败返回 null');
    assert.strictEqual(c._tokenQuote.has('0xtoken2'), false, '失败不缓存');

    // ★创建块竞态（2026-12-06 抗量子攻击 660 USDT→660 BNB 案）：tokenManager=0x0（全零默认结构）
    // = RPC 落后于 WSS、token 尚未可见 → null 不缓存，下笔 tick 重查（绝不把 0x0 永久缓存成 BNB 盘终态）
    c._helperContract = { getTokenInfo: async () => ({ quote: ZERO, tokenManager: ZERO, version: 0n }) };
    const q4 = await c._getTokenQuote('0xtoken3');
    assert.strictEqual(q4, null, 'tokenManager=0x0 返回 null（跳过不缓存）');
    assert.strictEqual(c._tokenQuote.has('0xtoken3'), false, '竞态不缓存');
    assert.strictEqual(c.stats.quoteTokenNotVisible, 1, 'quoteTokenNotVisible 计数');
    assert.strictEqual(c.stats.quoteTokenQueried, 1, 'quoteTokenQueried 不增（token1 只查一次）');

    // 下笔 tick 重查：RPC 追上后返回真实 quote → 正常缓存
    c._helperContract = { getTokenInfo: async () => ({ quote: USDT, tokenManager: TM }) };
    const q5 = await c._getTokenQuote('0xtoken3');
    assert.strictEqual(q5, USDT_LOWER, '竞态后重查正确查到 USDT 盘');
    console.log('B. _getTokenQuote 缓存/失败/小写化/创建块竞态 ✓');
}

// ── C. _fetchQuoteRateFromRpc 源顺序 + WBNB 特判 + 全 miss ──
async function testRateSources() {
    const c = makeCollector();
    c._ensurePcsContracts = () => {};
    c._fetchQuoteRateV2 = async () => null;
    c._fetchQuoteRateV3 = async () => null;
    c._fetchQuoteRateMultiHop = async () => null;
    c._bnbUsd = 0;

    // WBNB 特判 → 1
    assert.strictEqual(await c._fetchQuoteRateFromRpc(WBNB), 1, 'WBNB 计价盘 rate=1');

    // 源①命中优先
    c._fetchQuoteRateV2 = async () => 0.9;
    assert.strictEqual(await c._fetchQuoteRateFromRpc(USDT_LOWER), 0.9, '源① V2 优先');
    c._fetchQuoteRateV2 = async () => null;

    // 源② V3 WBNB
    c._fetchQuoteRateV3 = async (quote, other) => (other === WBNB ? 0.8 : null);
    assert.strictEqual(await c._fetchQuoteRateFromRpc(USDT_LOWER), 0.8, '源② V3 WBNB');
    c._fetchQuoteRateV3 = async () => null;

    // 源③ V3 USDT ÷ bnbUsd（_fetchQuoteRateFromRpc 传 USDT_BSC=checksummed 大写）
    c._fetchQuoteRateV3 = async (quote, other) => (other === USDT ? 600 : null);
    c._bnbUsd = 600; // 1 BNB = 600 USDT → 1 USDT = 1/600 BNB
    assert.strictEqual(await c._fetchQuoteRateFromRpc(USDT_LOWER), 1, '源③ USDT 中转 600/600=1');
    c._fetchQuoteRateV3 = async () => null;

    // 源③ bnbUsd<=0 跳过 → 源④多跳
    c._bnbUsd = 0;
    c._fetchQuoteRateMultiHop = async () => 0.5;
    assert.strictEqual(await c._fetchQuoteRateFromRpc(USDT_LOWER), 0.5, '源④多跳兜底');

    // 全 miss → null
    c._fetchQuoteRateMultiHop = async () => null;
    assert.strictEqual(await c._fetchQuoteRateFromRpc(USDT_LOWER), null, '全 miss → null');
    console.log('C. _fetchQuoteRateFromRpc 源顺序 ✓');
}

// ── D. 交易分支换算/跳过/透传 ──
async function testTradeBranch() {
    // D1 BNB 盘零换算
    {
        const c = makeCollector();
        c._getTokenQuote = async () => ZERO;
        c._getQuoteConversion = async () => { throw new Error('不应调用'); };
        const log = makeTradeLog({
            token: '0xaaaa000000000000000000000000000000000000',
            account: '0xbbbb000000000000000000000000000000000000',
            price: ethers.parseEther('0.000000001'),   // 1e-9 BNB
            amount: ethers.parseEther('1000'),          // 1000 token
            cost: ethers.parseEther('0.001'),           // 0.001 BNB
            funds: ethers.parseEther('2'),
        });
        const { emitted } = await runProcessLog(c, log);
        assert.strictEqual(emitted.priceBnb, 1e-9, 'BNB 盘 priceBnb 原样');
        assert.strictEqual(emitted.bnbAmount, 0.001, 'BNB 盘 bnbAmount 原样');
        assert.strictEqual(emitted.quoteToken, null, 'BNB 盘 quoteToken=null');
        assert.strictEqual(c.stats.quoteConverted, 0, 'BNB 盘不计数换算');
    }

    // D2 quote 盘换算（rate=0.01：1 USDT=0.01 BNB）
    {
        const c = makeCollector();
        c._getTokenQuote = async () => USDT_LOWER;
        c._getQuoteConversion = async () => ({ rate: 0.01 });
        const log = makeTradeLog({
            token: '0xaaaa000000000000000000000000000000000000',
            account: '0xbbbb000000000000000000000000000000000000',
            price: ethers.parseEther('0.000000001'),   // 1e-9 USDT → 1e-11 BNB
            amount: ethers.parseEther('1000'),
            cost: ethers.parseEther('44'),              // 44 USDT → 0.44 BNB
            funds: ethers.parseEther('92'),             // 92 USDT → 0.92 BNB
        });
        const { emitted } = await runProcessLog(c, log);
        approx(emitted.priceBnb, 1e-11, 1e-16, 'quote 盘 priceBnb × rate');
        approx(emitted.bnbAmount, 0.44, 1e-12, 'quote 盘 bnbAmount × rate（44 BNCB→0.44 BNB）');
        approx(emitted.fundsBnb, 0.92, 1e-12, 'quote 盘 fundsBnb × rate');
        assert.strictEqual(emitted.tokenAmount, 1000, 'tokenAmount 不换算');
        assert.strictEqual(emitted.quoteToken, USDT_LOWER, 'quoteToken 透传');
        assert.strictEqual(c.stats.quoteConverted, 1, '换算计数');
    }

    // D3 盘型查询失败（null）→ 跳过（不 emitTick）
    {
        const c = makeCollector();
        c._getTokenQuote = async () => null;
        const log = makeTradeLog({
            token: '0xaaaa000000000000000000000000000000000000',
            account: '0xbbbb000000000000000000000000000000000000',
            price: ethers.parseEther('0.000000001'),
            amount: ethers.parseEther('1000'),
            cost: ethers.parseEther('44'),
        });
        const { emitted } = await runProcessLog(c, log);
        assert.strictEqual(emitted, undefined, '盘型未知跳过');
        assert.strictEqual(c.stats.nonBnbQuoteSkipped, 1, '跳过计数');
    }

    // D4 汇率不可得 → 跳过
    {
        const c = makeCollector();
        c._getTokenQuote = async () => USDT_LOWER;
        c._getQuoteConversion = async () => null;
        const log = makeTradeLog({
            token: '0xaaaa000000000000000000000000000000000000',
            account: '0xbbbb000000000000000000000000000000000000',
            price: ethers.parseEther('0.000000001'),
            amount: ethers.parseEther('1000'),
            cost: ethers.parseEther('44'),
        });
        const { emitted } = await runProcessLog(c, log);
        assert.strictEqual(emitted, undefined, '汇率不可得跳过');
        assert.strictEqual(c.stats.quoteRateUnavailable, 1, '汇率不可得计数');
    }
    console.log('D. 交易分支换算/跳过/透传 ✓');
}

// ── E. 毕业分支换算 ──
async function testGradBranch() {
    // E1 BNB 盘零换算（quote=0x0）
    {
        const c = makeCollector();
        c._getQuoteConversion = async () => { throw new Error('不应调用'); };
        const log = makeGradLog({ token: '0xaaaa000000000000000000000000000000000000', funds: ethers.parseEther('5'), quote: ZERO });
        const { grad } = await runProcessLog(c, log);
        assert.strictEqual(grad.fundsBnb, 5, 'BNB 盘 fundsBnb 原样');
        assert.strictEqual(grad.quote, ZERO, 'BNB 盘 quote=0x0');
    }
    // E2 quote 盘换算
    {
        const c = makeCollector();
        c._getQuoteConversion = async () => ({ rate: 0.01 });
        const log = makeGradLog({ token: '0xaaaa000000000000000000000000000000000000', funds: ethers.parseEther('200'), quote: USDT });
        const { grad } = await runProcessLog(c, log);
        approx(grad.fundsBnb, 2, 1e-12, 'quote 盘 fundsBnb × rate（200 USDT→2 BNB）');
        assert.strictEqual(grad.quote, USDT_LOWER, 'quote 小写化');
    }
    // E3 quote 盘汇率不可得 → fundsBnb null（诚实语义）
    {
        const c = makeCollector();
        c._getQuoteConversion = async () => null;
        const log = makeGradLog({ token: '0xaaaa000000000000000000000000000000000000', funds: ethers.parseEther('200'), quote: USDT });
        const { grad } = await runProcessLog(c, log);
        assert.strictEqual(grad.fundsBnb, null, '汇率不可得 fundsBnb=null（不冒充 BNB）');
    }
    console.log('E. 毕业分支换算 ✓');
}

// ── 同步测试 ──
testDustReserve();

// ── async 测试统一等待（失败 exit 非零）──
Promise.all([
    testGetTokenQuote(),
    testRateSources(),
    testTradeBranch(),
    testGradBranch(),
]).then(() => {
    console.log('\n✅ _test_fourmeme_quote_conversion 全部通过');
}).catch((e) => {
    console.error(e);
    process.exit(1);
});
