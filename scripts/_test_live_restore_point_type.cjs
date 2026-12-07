#!/usr/bin/env node
/**
 * live 买入成交行落 metadata.pointType + 重启恢复透传 boughtByPointType 单测
 * （D3 2026-12-04 实盘 review 修复；零 DB 零网络）
 *
 * 事故现场：
 *   - virtual 买入（_executeBuy）往成交行 metadata 写了 pointType，但 live 买入
 *     （_executeBuyLive）没写；
 *   - _loadHoldingsLive 构造 entry.lastBuy 只带 { priceUsd, timeMs } 不带 metadata，
 *     导致 _restoreHeldTokenPoolState 读 lastBuy?.metadata?.pointType 恒为 undefined →
 *     重启后做市仓位 markBoughtByPointType(addr, null) → mmShapeBreak(T240) /
 *     mmStopLoss(T299 续三) 永不触发。
 *   - 另：virtual _loadHoldings 同样漏带 pointType 到 _restoreAnchors。
 *
 * 覆盖：
 *   A1 源码锁：virtual + live 写入 pointType 表达式各出现 1 次（共 2 次）
 *   A2 ★买入落库反证：真 live 引擎 _executeBuyLive 带 signal.metadata.pointType → 成交行带
 *      metadata.pointType='market_maker_rhythm_pit'；无 pointType 时键缺席不污染
 *   B1 ★重启恢复反证（_loadHoldingsLive）：getTrades 返回带 metadata.pointType 的买单 →
 *      传递给 _restoreHeldTokenPoolState 的 anchorSources[0].lastBuy.metadata.pointType === 'market_maker_rhythm_pit'
 *   B2 _restoreHeldTokenPoolState 真身：dbManager 打桩 + 真 FA → _restoreAnchors.get(TOK).pointType === 'market_maker_rhythm_pit'；
 *      首个可靠 tick 落锚 → FA boughtByPointType === 'market_maker_rhythm_pit'
 *   B3 源码锁：_restoreHeldTokenPoolState 保留 lastBuy?.metadata?.pointType ?? null；落锚段保留
 *      markBoughtByPointType(tokenAddress, anchor.pointType || null) 与 买入臂= 日志
 *
 * 用法：node scripts/_test_live_restore_point_type.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

// dbManager 打桩（必须在被测模块 require 前完成）
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const mockMetaRows = [];
dbManager.getClient = () => ({
    from: (table) => {
        const q = {
            select() { return q; },
            eq() { return q; },
            in() { return q; },
            order() { return q; },
            limit() { return q; },
            then(resolve) {
                if (table === 'experiment_tokens') resolve({ data: mockMetaRows, error: null });
                else resolve({ data: [], error: null });
            },
        };
        return q;
    },
});

const ENGINE_PATH = path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js');
const { FourMemeWssTradingEngine } = require(ENGINE_PATH);
const FourMemeFactorAggregator = require(path.join(ROOT, 'src/services/FourMemeFactorAggregator.js'));
const TokenPool = require(path.join(ROOT, 'src/core/token-pool.js'));
const entities = require(path.join(ROOT, 'src/trading-engine/entities'));

let passed = 0, failed = 0;
function check(name, fn) {
    return Promise.resolve().then(fn).then(() => {
        passed++;
        console.log(`  ✅ ${name}`);
    }).catch((e) => {
        failed++;
        console.error(`  ❌ ${name}\n     ${e.message}`);
    });
}

const TOK = '0xd300000000000000000000000000000000007777';
const silentLogger = { info() {}, warn() {}, error() {}, debug() {}, setExperimentId() {} };

(async () => {
    console.log('A. live 买入成交行写 metadata.pointType');
    await check('A1 源码锁：virtual 与 live 买入落库各写一次 pointType（共 2 处）', () => {
        const src = fs.readFileSync(ENGINE_PATH, 'utf8');
        const pat = '...(signal?.metadata?.pointType?.type ? { pointType: signal.metadata.pointType.type } : {}),';
        assert.strictEqual(src.split(pat).length - 1, 2);
    });

    await check('A2 ★买入事故现场反证：_executeBuyLive 把 signal.metadata.pointType.type 写入 Trade.metadata；无 pointType 不落空键', async () => {
        const captured = [];
        const RealTrade = entities.Trade;
        entities.Trade = class {
            constructor(d) { Object.assign(this, d); captured.push(this); }
            async save() { return 'trade-d3'; }
        };
        try {
            const engine = new FourMemeWssTradingEngine({ tradingMode: 'live', initialBalance: 100 });
            engine.logger = silentLogger;
            engine._experimentId = 'exp-d3';
            engine._getBnbUsd = () => 600;
            engine._liveRecordTrade = async () => {};
            engine._reserveNative = 0;
            const mockTrader = {
                async getNativeBalance() { return 10; },
                async buyToken() { return { success: true, actualAmountOut: '5000', transactionHash: '0xd3tx1' }; },
            };
            engine._trader = mockTrader;
            engine._liveTraderFor = () => mockTrader;

            const sigWithPt = {
                action: 'buy', symbol: 'MMTOK', tokenAddress: TOK, chain: 'bsc',
                price: 7e-6, manualAmountBnb: 0.01,
                metadata: { pointType: { type: 'market_maker_rhythm_pit', version: 'PT133' } },
            };
            const r1 = await engine._executeBuyLive(sigWithPt, 'sig-1', { signalId: 'sig-1' });
            assert.strictEqual(r1.success, true);
            assert.strictEqual(captured[0].metadata.pointType, 'market_maker_rhythm_pit');

            const sigNoPt = { action: 'buy', symbol: 'PLAIN', tokenAddress: TOK, chain: 'bsc', price: 7e-6, manualAmountBnb: 0.01 };
            const r2 = await engine._executeBuyLive(sigNoPt, 'sig-2', { signalId: 'sig-2' });
            assert.strictEqual(r2.success, true);
            assert.strictEqual('pointType' in captured[1].metadata, false);
        } finally {
            entities.Trade = RealTrade;
        }
    });

    console.log('B. 重启恢复链（_loadHoldingsLive → _restoreHeldTokenPoolState → _restoreAnchors → FA）');
    await check('B1 ★重启恢复反证：_loadHoldingsLive 把 trade.metadata.pointType 传给 _restoreHeldTokenPoolState（修复前 pointType=undefined）', async () => {
        let capturedSources = null;
        const fakeSelf = {
            _experimentId: 'exp-d3-restore',
            _portfolioId: 'pf-1',
            _tokenCards: new Map(),
            logger: silentLogger,
            dataService: {
                getTrades: async () => [{
                    success: true, tradeDirection: 'buy', tokenAddress: TOK,
                    outputAmount: 5000, unitPrice: 0.004,
                    createdAt: '2026-12-04T01:00:00.000Z',
                    metadata: { pointType: 'market_maker_rhythm_pit', cardTrade: { after: 4 } },
                }],
            },
            _getOnChainTokenBalance: async () => 5000,
            _reconcileLiveCash: async () => {},
            _getBnbUsd: () => 600,
            _portfolioManager: {
                setInitialPositions: () => {},
                getPortfolio: () => ({ cashBalance: 500 }),
            },
            _restoreHeldTokenPoolState: async (held) => { capturedSources = held; },
        };
        await FourMemeWssTradingEngine.prototype._loadHoldingsLive.call(fakeSelf);
        assert.ok(Array.isArray(capturedSources) && capturedSources.length === 1);
        assert.strictEqual(capturedSources[0].pointType, 'market_maker_rhythm_pit');
        assert.strictEqual(capturedSources[0].buyTime, new Date('2026-12-04T01:00:00.000Z').getTime());
        assert.strictEqual(fakeSelf._tokenCards.get(TOK), 4);
    });

    await check('B2 _restoreHeldTokenPoolState → _restoreAnchors.pointType 落位，首可靠 tick 后 FA boughtByPointType=market_maker_rhythm_pit', async () => {
        mockMetaRows.length = 0;
        mockMetaRows.push({
            token_address: TOK, token_symbol: 'MMTOK',
            created_at: '2026-12-04T00:59:00.000Z',
            raw_api_data: { totalSupply: 1e9, name: 'MM Token' },
            creator_address: '0xcreator', platform: 'fourmeme',
        });
        const fa = new FourMemeFactorAggregator({}, silentLogger);
        const pool = new TokenPool(silentLogger);
        const restoreAnchors = new Map();
        const fakeSelf = {
            _experimentId: 'exp-d3-rt',
            dataService: { getTokensMetaForRestore: async () => mockMetaRows },
            _factorAggregator: fa,
            _tokenPool: pool,
            _restoreAnchors: restoreAnchors,
            _wsPlatforms: () => ['fourmeme'],
            logger: silentLogger,
        };
        await FourMemeWssTradingEngine.prototype._restoreHeldTokenPoolState.call(fakeSelf, [{
            tokenAddress: TOK,
            buyPriceUsd: 0.004,
            buyTime: Date.parse('2026-12-04T01:00:00.000Z'),
            pointType: 'market_maker_rhythm_pit',
        }]);
        const anchor = restoreAnchors.get(TOK);
        assert.ok(anchor && anchor.pointType === 'market_maker_rhythm_pit');
        // 模拟重启后首个可靠 tick 到达并走落锚语句
        fa.processTick({
            token_address: TOK, trade_type: 'buy', trader_address: '0xa', sender_address: '0xa',
            price_bnb: 5e-6, price_usd: 0.003, bnb_amount: 0.1, token_amount: 20000,
            block_number: 500, timestamp: Date.parse('2026-12-04T01:01:00.000Z'),
            tx_hash: '0xt1', log_index: 0, platform: 'fourmeme',
        }, { emitFactors: false });
        fa.setBuyState(TOK, { buyPriceBnb: 5e-6, buyPriceUsd: anchor.buyPriceUsd, buyTime: anchor.buyTime });
        fa.markBoughtByPointType(TOK, anchor.pointType || null);
        const f = fa.buildFactorMap(TOK, Date.parse('2026-12-04T01:01:05.000Z'));
        assert.strictEqual(f.boughtByPointType, 'market_maker_rhythm_pit');
    });

    await check('B3 源码锁：_loadHoldingsLive 透传 pointType、_restoreHeldTokenPoolState 落锚、落锚段回填 markBoughtByPointType 且日志含 买入臂=', () => {
        const src = fs.readFileSync(ENGINE_PATH, 'utf8');
        assert.ok(src.includes('pointType: a.lastBuy?.metadata?.pointType ?? null'));
        assert.ok(src.includes('pointType: pointType ?? null'));
        assert.ok(src.includes('this._factorAggregator.markBoughtByPointType(tokenAddress, anchor.pointType || null);'));
        assert.ok(src.includes("买入臂=${anchor.pointType || '无'}"));
    });

    console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
