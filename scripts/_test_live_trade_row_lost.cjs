#!/usr/bin/env node
/**
 * live 链上成交后 trade.save() 失败语义单测（D5 2026-12-04 实盘 review 修复；零 DB 零网络）
 *
 * 事故现场（长名 / zalgo symbol 票触发 trades.token_symbol / input_currency / output_currency
 * varchar 溢出，或 Supabase 瞬时超时）：
 *   - 卖出：_executeSellLive 无 try/catch，trade.save() 抛异常穿透到 _executeSell 外层 catch →
 *     返回 {success:false} → 跳过 _executeSell 成功簿记（markAsSold / 卡账本 / 轮账本 /
 *     clearBuyState）与 _emitSellSignal 成功分支 → 链上已卖、PM 已扣，但池状态仍 bought = 僵尸仓；
 *   - 买入：_executeBuyLive 的 try 包住 trade.save()，失败进 catch → 调 _registerBuyFailure +
 *     返回 {success:false} → 上层不 markAsBought / 不 setBuyState → 仓位无人看管，下个信号继续
 *     重复买入（连续 3 次真金白银买入后误触发「买入熔断」告警）。
 *
 * 修复（用户裁定：链上事实优先 + 大声报错不静默）：
 *   - 模块级辅助 _liveSaveTradeRow(self, trade, direction, signal, txHash)：save() 失败只打
 *     logger.error 专属标签 [LIVE_TRADE_ROW_LOST][buy|sell|dust]（附 token/txHash/异常全文/
 *     「需人工核对」及后果说明）并返回 null，不抛——调用方按成功收口，上层成功簿记照常执行。
 *
 * 覆盖：
 *   S1 ★卖出事故现场反证：经真 _executeSell，链上成功+save() 抛 → success:true、tradeId:null、
 *      PM 删仓、markAsSold + updateTokenStatus('sold') + clearBuyState 全执行、连败/冷却零写入
 *   S2 卖出错误日志精确：恰 1 条 error 含 [LIVE_TRADE_ROW_LOST][sell] + token + txHash + 需人工核对；
 *      无「live 卖出失败」warn
 *   S3 直调 _executeSellLive：返回 success:true 且 qtySold/bnbReceived/priceUsd 完好
 *   S4 粉尘清账 _closeDustPosition：save() 抛 → 仍 success:true + [LIVE_TRADE_ROW_LOST][dust]
 *   B1 ★买入事故现场反证：真 live 引擎连续 3 笔买入链上成功 + save() 全抛 → 3 笔均 success:true、
 *      _buyFailStreak 空、_buyBlockedTokens 空、0 熔断告警；error 日志 3 条含 [LIVE_TRADE_ROW_LOST][buy]
 *      + txHash + 重启恢复看不到该仓位
 *   B2 源码锁：_liveSaveTradeRow 恰定义一次、三处调用（buy/sell/dust）、_registerBuyFailure( 仍 2 处、
 *      成功 return 行未改
 *
 * 用法：node scripts/_test_live_trade_row_lost.cjs
 */
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

// dbManager 打桩（构造器 ExperimentDataService 初始化需要 getClient）
const { dbManager } = require(path.join(ROOT, 'src/services/dbManager'));
const stubChain = {
    select() { return stubChain; }, eq() { return stubChain; }, order() { return stubChain; },
    limit() { return stubChain; }, then(resolve) { resolve({ data: [], error: null }); },
};
dbManager.getClient = () => stubChain;

const Decimal = require(path.join(ROOT, 'node_modules/decimal.js'));
const { PortfolioManager } = require(path.join(ROOT, 'src/portfolio/core/PortfolioManager'));
const ENGINE_PATH = path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js');
const { FourMemeWssTradingEngine } = require(ENGINE_PATH);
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

const SAVE_ERR = '保存交易失败: value too long for type character varying(50)';
const RealTrade = entities.Trade;
function patchThrowingTrade() {
    entities.Trade = class {
        constructor(d) { Object.assign(this, new RealTrade(d)); }
        async save() { throw new Error(SAVE_ERR); }
    };
    return () => { entities.Trade = RealTrade; };
}

const TOK_SELL = '0xd55e110000000000000000000000000000007777';
const TOK_BUY = '0xd5b0010000000000000000000000000000007777';

async function mkSellSelf({ onChainQty = 1000, dustLine = 0.0001 } = {}) {
    const pm = new PortfolioManager();
    const portfolioId = await pm.createPortfolio(1e8, { blockchain: 'bsc' });
    await pm.executeTrade(portfolioId, TOK_SELL, 'buy', String(onChainQty), 0.01, 0);

    const logs = { info: [], warn: [], error: [] };
    const calls = { markAsSold: [], statusUpdates: [], clearBuyState: [], completedPairs: [], alerts: [] };
    const trader = {
        sellToken: async () => ({
            success: true, actualReceived: '0.02', transactionHash: '0xselltx999',
            gasUsed: '150000', gasPrice: '50000000',
        }),
    };
    const self = {
        _isLive: true,
        _experimentId: 'exp-d5-sell',
        _portfolioManager: pm,
        _portfolioId: portfolioId,
        _dustCloseValueBnb: dustLine,
        _liveSlippagePct: 20,
        _liveMaxGasPriceGwei: 10,
        _liveMinOutRatio: 0.5,
        _sellCbFailures: 5,
        _sellFailureCooldownMs: 60000,
        _sellCbCooldownMs: 1800000,
        _sellCooldownUntil: new Map(),
        _sellFailStreak: new Map(),
        _tokenCards: new Map([[TOK_SELL, 4]]),
        _roundLedger: new Map([[TOK_SELL, { buyUsd: 10, sellUsdGross: 0, buyTime: Date.now() - 5000, legCount: 0 }]]),
        _getHolding: (addr) => pm.getPortfolio(portfolioId)?.positions?.get(addr.toLowerCase()) || null,
        _liveRecordTrade: FourMemeWssTradingEngine.prototype._liveRecordTrade,
        _executeSellLive: FourMemeWssTradingEngine.prototype._executeSellLive,
        _closeDustPosition: FourMemeWssTradingEngine.prototype._closeDustPosition,
        _reconcileLiveCash: async () => {},
        _getOnChainTokenBalance: async () => onChainQty,
        _getBnbUsd: () => 600,
        _liveGraduatedInfo: async () => ({ graduated: false, quoteToken: null }),
        _liveTraderFor: () => trader,
        _notifyLiveAlert: (title, msg) => { calls.alerts.push({ title, msg }); },
        _tokenPool: {
            getToken: () => ({ token: TOK_SELL, symbol: 'ZALGO_SELL', chain: 'bsc', status: 'bought' }),
            markAsSold: (a) => calls.markAsSold.push(a),
            addCompletedPair: (a, c, info) => calls.completedPairs.push({ a, c, info }),
        },
        dataService: {
            updateTokenStatus: async (expId, addr, status) => { calls.statusUpdates.push({ expId, addr, status }); },
        },
        _factorAggregator: {
            clearBuyState: (a, slot) => calls.clearBuyState.push({ a, slot }),
        },
        logger: {
            info: (...a) => logs.info.push(a.join(' ')),
            warn: (...a) => logs.warn.push(a.join(' ')),
            error: (...a) => logs.error.push(a.join(' ')),
        },
    };
    return { self, pm, portfolioId, logs, calls };
}

(async () => {
    const restore = patchThrowingTrade();
    try {
        console.log('S. 卖出侧（_executeSell / _executeSellLive / _closeDustPosition）');
        await check('S1 ★卖出事故现场反证：链上成功 + trade.save() 抛 → _executeSell 仍 success:true、PM 删仓、markAsSold/updateTokenStatus/clearBuyState 全执行、无连败冷却', async () => {
            const { self, pm, portfolioId, calls } = await mkSellSelf();
            const sig = {
                action: 'sell', symbol: 'ZALGO_SELL', tokenAddress: TOK_SELL, chain: 'bsc',
                price: 0.012, sellPercentage: 1, cardTrade: { cards: 4, before: 4, after: 0 },
            };
            const res = await FourMemeWssTradingEngine.prototype._executeSell.call(self, sig, 'sig-s1', { signalId: 'sig-s1' });
            assert.strictEqual(res.success, true);
            assert.strictEqual(res.tradeId, null);
            assert.strictEqual(res.txHash, '0xselltx999');
            assert.strictEqual(pm.getPortfolio(portfolioId).positions.has(TOK_SELL), false, 'PM 仓位应已删除');
            assert.strictEqual(self._tokenCards.has(TOK_SELL), false, '卡账本应已清零删除');
            assert.strictEqual(self._roundLedger.has(TOK_SELL), false, '轮账本应已结清删除');
            assert.deepStrictEqual(calls.markAsSold, [TOK_SELL]);
            assert.strictEqual(calls.statusUpdates.length, 1);
            assert.strictEqual(calls.statusUpdates[0].status, 'sold');
            assert.strictEqual(calls.clearBuyState.length, 1);
            assert.strictEqual(self._sellFailStreak.size, 0, '绝不能记入卖出连败');
            assert.strictEqual(self._sellCooldownUntil.size, 0, '绝不能进入卖出失败冷却');
            assert.strictEqual(calls.alerts.length, 0, '绝不能误报卖出熔断');
        });

        await check('S2 卖出报错日志：恰 1 条 error 含 [LIVE_TRADE_ROW_LOST][sell] + token + txHash + 需人工核对；无「live 卖出失败」warn', async () => {
            const { self, logs } = await mkSellSelf();
            const sig = { action: 'sell', symbol: 'ZALGO_SELL', tokenAddress: TOK_SELL, chain: 'bsc', price: 0.012, sellPercentage: 1 };
            await FourMemeWssTradingEngine.prototype._executeSell.call(self, sig, 'sig-s2', {});
            assert.strictEqual(logs.error.length, 1);
            const msg = logs.error[0];
            assert.ok(msg.includes('[LIVE_TRADE_ROW_LOST][sell]'), msg);
            assert.ok(msg.includes(TOK_SELL), msg);
            assert.ok(msg.includes('0xselltx999'), msg);
            assert.ok(msg.includes('需人工核对'), msg);
            assert.ok(msg.includes('value too long'), msg);
            assert.strictEqual(logs.warn.filter((w) => w.includes('live 卖出失败')).length, 0);
        });

        await check('S3 直调 _executeSellLive：返回 success:true 且 qtySold/bnbReceived/priceUsd 完好', async () => {
            const { self, pm, portfolioId } = await mkSellSelf();
            const holding = pm.getPortfolio(portfolioId).positions.get(TOK_SELL);
            const sig = { action: 'sell', symbol: 'ZALGO_SELL', tokenAddress: TOK_SELL, chain: 'bsc', price: 0.012 };
            const res = await FourMemeWssTradingEngine.prototype._executeSellLive.call(self, sig, 'sig-s3', {}, holding, 1);
            assert.strictEqual(res.success, true);
            assert.strictEqual(res.tradeId, null);
            assert.strictEqual(res.txHash, '0xselltx999');
            assert.strictEqual(res.qtySold, 1000);
            assert.strictEqual(res.bnbReceived, 0.02);
            assert.ok(res.priceUsd > 0);
        });

        await check('S4 粉尘清账 _closeDustPosition：save() 抛 → 仍 success:true + [LIVE_TRADE_ROW_LOST][dust]', async () => {
            const { self, pm, portfolioId, logs } = await mkSellSelf({ onChainQty: 1, dustLine: 1 });
            const holding = pm.getPortfolio(portfolioId).positions.get(TOK_SELL);
            const sig = { action: 'sell', symbol: 'ZALGO_DUST', tokenAddress: TOK_SELL, chain: 'bsc', price: 0.0001 };
            const res = await FourMemeWssTradingEngine.prototype._closeDustPosition.call(self, sig, 'sig-s4', {}, holding, 0.00001);
            assert.strictEqual(res.success, true);
            assert.strictEqual(res.dustClose, true);
            assert.strictEqual(res.tradeId, null);
            assert.strictEqual(pm.getPortfolio(portfolioId).positions.has(TOK_SELL), false);
            assert.strictEqual(logs.error.length, 1);
            assert.ok(logs.error[0].includes('[LIVE_TRADE_ROW_LOST][dust]'), logs.error[0]);
            assert.ok(logs.error[0].includes('需人工核对'), logs.error[0]);
        });

        console.log('B. 买入侧（_executeBuyLive 镜像缺陷）+ 源码锁');
        await check('B1 ★买入事故现场反证：连续 3 次链上买入成功 + save() 全抛 → 均 success:true、无连败/不拉黑/0 熔断告警、3 条 error 含 [LIVE_TRADE_ROW_LOST][buy] + txHash + 重启恢复看不到该仓位', async () => {
            const engine = new FourMemeWssTradingEngine({ tradingMode: 'live', initialBalance: 100 });
            const logs = { info: [], warn: [], error: [] };
            const alerts = [];
            engine.logger = {
                info: (...a) => logs.info.push(a.join(' ')),
                warn: (...a) => logs.warn.push(a.join(' ')),
                error: (...a) => logs.error.push(a.join(' ')),
                debug() {}, setExperimentId() {},
            };
            engine._experimentId = 'exp-d5-buy';
            engine._notifyLiveAlert = async (t, m) => alerts.push({ t, m });
            engine._getBnbUsd = () => 600;
            engine._liveRecordTrade = async () => {};
            engine._reserveNative = 0;
            let n = 0;
            const mockTrader = {
                async getNativeBalance() { return 10; },
                async buyToken() { n++; return { success: true, actualAmountOut: '1000', transactionHash: `0xbuytx${n}` }; },
            };
            engine._trader = mockTrader;
            engine._liveTraderFor = () => mockTrader;

            const sig = { action: 'buy', symbol: 'ZALGO_BUY', tokenAddress: TOK_BUY, chain: 'bsc', price: 7e-6, manualAmountBnb: 0.01 };
            for (let i = 1; i <= 3; i++) {
                const r = await engine._executeBuyLive(sig, `sig-b${i}`, {});
                assert.strictEqual(r.success, true, `第 ${i} 笔应按成功收口`);
                assert.strictEqual(r.tradeId, null);
                assert.strictEqual(r.txHash, `0xbuytx${i}`);
            }
            assert.strictEqual(engine._buyFailStreak.size, 0, '绝不能记入买入连败');
            assert.strictEqual(engine._buyBlockedTokens.size, 0, '绝不能拉黑');
            assert.strictEqual(alerts.length, 0, '绝不能误报买入熔断');
            assert.strictEqual(logs.error.length, 3);
            for (let i = 0; i < 3; i++) {
                assert.ok(logs.error[i].includes('[LIVE_TRADE_ROW_LOST][buy]'), logs.error[i]);
                assert.ok(logs.error[i].includes(`0xbuytx${i + 1}`), logs.error[i]);
                assert.ok(logs.error[i].includes('重启恢复看不到该仓位'), logs.error[i]);
                assert.ok(logs.error[i].includes('需人工核对'), logs.error[i]);
            }
        });

        await check('B2 源码锁：_liveSaveTradeRow 定义 1 次、三处调用（buy/sell/dust）、_registerBuyFailure( 保持 2 处、成功 return 行不变', () => {
            const src = fs.readFileSync(ENGINE_PATH, 'utf8');
            const cnt = (s) => src.split(s).length - 1;
            assert.strictEqual(cnt('async function _liveSaveTradeRow('), 1);
            assert.strictEqual(cnt('await _liveSaveTradeRow(this, trade, \'buy\''), 1);
            assert.strictEqual(cnt('await _liveSaveTradeRow(this, trade, \'sell\''), 1);
            assert.strictEqual(cnt('await _liveSaveTradeRow(this, trade, \'dust\''), 1);
            assert.strictEqual(cnt('this._registerBuyFailure('), 2);
            assert.ok(src.includes('return { success: true, tradeId, txHash: trade.txHash, trade, priceUsd: actualPriceUsd, priceBnb: actualPriceBnb };'));
        });
    } finally {
        restore();
    }

    console.log(`\n结果: ${passed} 通过, ${failed} 失败`);
    process.exit(failed ? 1 : 0);
})();
