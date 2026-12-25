#!/usr/bin/env node
/**
 * 外盘回撤 25% 退出策略单测（零 DB 零网络）
 * 覆盖：纯函数真值表（首笔为峰/继续涨不卖/恰线25%卖出/峰值只增不减）；
 *      引擎接线源码锁；端到端桩流程（价格回调→涨不卖→跌25%触发全清→清仓退订）；
 *      失败保留接管态并由周期检查重试；旧卖腿抑制；仅 live 接线。
 * 用法：node test/_test_external_trailing_exit.cjs
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const Decimal = require('decimal.js');
const {
    DEFAULT_DRAWDOWN_PCT, evaluateExternalTrailingExit,
} = require('../src/trading-engine/core/external-trailing-exit');

let pass = 0, fail = 0;
async function t(name, fn) {
    try { await fn(); pass++; console.log(`  ✓ ${name}`); }
    catch (e) { fail++; console.log(`  ✗ ${name}\n     ${e.stack || e.message}`); }
}
const ok = (c, n, actual) => { if (!c) throw new Error(`${n}${actual !== undefined ? ' | ' + JSON.stringify(actual) : ''}`); };

(async () => {
    console.log('🧪 外盘回撤 25% 退出策略测试\n');

    await t('纯函数真值表：首笔为峰、继续涨不卖、峰值只增不减', async () => {
        assert.strictEqual(DEFAULT_DRAWDOWN_PCT, 25);
        let st = {};
        let r = evaluateExternalTrailingExit(st, '100', { drawdownPct: 25, nowMs: 1000 });
        ok(!r.shouldSell && r.isNewPeak && r.state.peakPriceBnb === '100', '首笔外盘价设为峰且不卖', r);
        st = r.state;
        r = evaluateExternalTrailingExit(st, '120', { drawdownPct: 25, nowMs: 2000 });
        ok(!r.shouldSell && r.isNewPeak && r.state.peakPriceBnb === '120', '继续上涨刷新峰值且不卖', r);
        st = r.state;
        r = evaluateExternalTrailingExit(st, '110', { drawdownPct: 25, nowMs: 3000 });
        ok(!r.shouldSell && !r.isNewPeak && r.state.peakPriceBnb === '120', '回落未到线不卖、峰值不变', r);
        ok(Math.abs(r.drawdownPct - 8.333333333333332) < 1e-9, 'drawdown 计算正确', r.drawdownPct);
        st = r.state;
        r = evaluateExternalTrailingExit(st, '130', { drawdownPct: 25, nowMs: 4000 });
        ok(!r.shouldSell && r.state.peakPriceBnb === '130', '再创新高更新峰值', r);
        st = r.state;
        r = evaluateExternalTrailingExit(st, '97.5', { drawdownPct: 25, nowMs: 5000 });
        ok(r.shouldSell && Math.abs(r.drawdownPct - 25) < 1e-9, '恰线 25% 必须卖出（Decimal 边界）', r);
        ok(r.state.peakPriceBnb === '130', '触发后峰值不丢', r.state);
    });

    await t('纯函数真值表：未上涨直接跌 25% 卖、>25% 卖、参数校验', async () => {
        let r = evaluateExternalTrailingExit({}, '1', { drawdownPct: 25, nowMs: 1 });
        r = evaluateExternalTrailingExit(r.state, '0.75', { drawdownPct: 25, nowMs: 2 });
        ok(r.shouldSell === true, '从未上涨（峰=首笔）直接跌 25% 卖', r);
        r = evaluateExternalTrailingExit({ peakPriceBnb: '100' }, '74', { drawdownPct: 25, nowMs: 3 });
        ok(r.shouldSell === true && Math.abs(r.drawdownPct - 26) < 1e-9, '>25% 卖', r);
        assert.throws(() => evaluateExternalTrailingExit({}, '0'), /必须为正有限数/);
        assert.throws(() => evaluateExternalTrailingExit({}, '100', { drawdownPct: 0 }), /drawdownPct 非法/);
        assert.throws(() => evaluateExternalTrailingExit({}, '100', { drawdownPct: 100 }), /drawdownPct 非法/);
    });

    await t('峰值只增不减：100→90→99（未破峰）峰值仍 100', async () => {
        let r = evaluateExternalTrailingExit({}, '100', { drawdownPct: 25, nowMs: 1 });
        r = evaluateExternalTrailingExit(r.state, '90', { drawdownPct: 25, nowMs: 2 });
        ok(r.state.peakPriceBnb === '100' && !r.shouldSell, '跌后峰不变');
        r = evaluateExternalTrailingExit(r.state, '99', { drawdownPct: 25, nowMs: 3 });
        ok(r.state.peakPriceBnb === '100' && !r.shouldSell && r.isNewPeak === false, '未破峰不算新高', r);
        ok(Math.abs(r.drawdownPct - 1) < 1e-9, 'drawdown=1%');
    });

    await t('引擎接线源码锁：仅 live + 接管闸 + 退订 + 默认配置', async () => {
        const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
        ok(/_initExternalMarketWatcher\(\)/.test(src), '存在 _initExternalMarketWatcher');
        ok(/this\._createCollectors\(\);[\s\S]{0,200}this\._initExternalMarketWatcher\(\);/.test(src), '_initializeDataSources 在 collectors 后初始化 watcher');
        ok(/if \(!this\._isLive\) return;/.test(src), 'watcher 仅 live 初始化');
        ok(/platforms\.some\(p => p === 'fourmeme' \|\| p === 'flap'\)/.test(src), 'gang 不启用');
        ok(/this\._armExternalMarketWatch\(info\.token[\s\S]{0,200}quoteToken: info\.quoteToken \|\| info\.quote/.test(src), 'graduation live 分支挂 watcher');
        ok(/await this\._registerGraduatedHoldingsForExternalMarket\(\);/.test(src), '_loadHoldingsLive 恢复已毕业持仓订阅');
        ok(/外盘回撤策略接管中（原自动卖腿抑制）/.test(src), '_emitSellSignal/_evaluateSellPath 接管闸');
        ok(/strategy\?\.id !== 'externalTrailingExit'/.test(src), 'externalTrailingExit 是唯一放行策略');
        ok(/await this\._externalMarketWatcher\.stop\(\);/.test(src), 'stop() 关闭 watcher');
        ok(/this\._intervals\.externalMarketRetry = setInterval/.test(src), '周期重试 interval');
        ok(/_disarmExternalMarketWatch\(signal\.tokenAddress\)/.test(src), '全清成功后 disarm');
        const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/default.json'), 'utf8'));
        for (const sec of ['fourmemeWs', 'flapWs']) {
            ok(cfg[sec].externalMarket && cfg[sec].externalMarket.enabled === true
                && cfg[sec].externalMarket.drawdownSellPct === 25, `${sec}.externalMarket 默认 enabled:true/25%`, cfg[sec].externalMarket);
        }
        const bt = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/BacktestEngine.js'), 'utf8');
        ok(!/ExternalMarketWatcher|externalTrailingExit/.test(bt), 'BacktestEngine 零接线');
    });

    // 端到端桩：价格回调 → 涨不卖 → 恰跌 25% 触发全清 → 清空接管态
    const { FourMemeWssTradingEngine } = require('../src/trading-engine/implementations/FourMemeWssTradingEngine');
    const TOKEN = '0xd1ad9487454b67e8ed79124388d7e4ec994a7777';

    await t('端到端：首笔峰值/继续涨不卖/跌 25% 全清并退订（strategy cards:all）', async () => {
        const calls = { emit: [], unwatch: [], logs: [] };
        let holdingAmount = 335368.43;
        const eng = Object.assign(Object.create(FourMemeWssTradingEngine.prototype), {
            _isLive: true,
            _experimentId: 'exp-ext-test',
            logger: { info: (...a) => calls.logs.push(a), warn() {}, error() {}, debug() {} },
            _externalMarketEnabled: true,
            _externalDrawdownSellPct: 25,
            _externalManagedTokens: new Set([TOKEN]),
            _externalTrailingStates: new Map([[TOKEN, { peakPriceBnb: null, lastPriceBnb: null, drawdownPct: null }]]),
            _externalWatchInfo: new Map([[TOKEN, { quoteToken: '0xquote', platform: 'flap' }]]),
            _externalAlerted: new Map(),
            _externalMarketWatcher: {
                chain: { wbnb: '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c' },
                isWatching: () => true,
                getWatch: () => ({ pair: '0xpair', quote: '0xquote', platform: 'flap' }),
                unwatch: (t) => { calls.unwatch.push(t); return true; },
            },
            _sellingTokens: new Set(),
            _buyingTokens: new Set(),
            _sellCooldownUntil: new Map(),
            _tokenPool: {
                getToken: () => ({ token: TOKEN, symbol: '羊高', status: 'bought', buyPrice: 4.8e-6, chain: 'bsc', buyTime: Date.now() - 10000 }),
            },
            _getHolding: () => (holdingAmount > 0 ? { amount: holdingAmount } : null),
            _factorAggregator: { buildFactorMap: () => ({ currentPrice: 4.8e-6 }) },
            _getBnbUsd: () => 440,
            _notifyLiveAlert: async () => {},
            _emitSellSignal: async (token, strategy, factors, tick, gate, debounce, meta) => {
                calls.emit.push({ token, strategy, factors, tick, gate, debounce, meta: strategy.emitMetadata });
                holdingAmount = 0; // 模拟全清成交
                return { success: true };
            },
        });

        await eng._onExternalMarketPrice({ tokenAddress: TOKEN, pair: '0xpair', quoteToken: '0xquote', platform: 'flap', priceBnb: new Decimal('0.0001'), kind: 'v2-sync', eventTsMs: 1000 });
        ok(calls.emit.length === 0, '首笔外盘价只设峰不卖', calls.emit.length);
        ok(eng._externalTrailingStates.get(TOKEN).peakPriceBnb === '0.0001', '首笔价为峰');

        await eng._onExternalMarketPrice({ tokenAddress: TOKEN, pair: '0xpair', quoteToken: '0xquote', platform: 'flap', priceBnb: new Decimal('0.00012'), kind: 'v2-sync', eventTsMs: 2000 });
        ok(calls.emit.length === 0, '继续创新高不卖');
        ok(eng._externalTrailingStates.get(TOKEN).peakPriceBnb === '0.00012', '峰值更新为新高');

        await eng._onExternalMarketPrice({ tokenAddress: TOKEN, pair: '0xpair', quoteToken: '0xquote', platform: 'flap', priceBnb: new Decimal('0.00009'), kind: 'v2-sync', eventTsMs: 3000, txHash: '0xhash', blockNumber: 123, logIndex: 4 });
        ok(calls.emit.length === 1, '从峰值跌恰 25% → 触发 1 次全清', calls.emit.length);
        const call = calls.emit[0];
        ok(call.strategy.id === 'externalTrailingExit' && call.strategy.cards === 'all' && call.strategy.sellPercentage === 1
            && call.strategy.bypassDebounce === true, '硬出口策略全清/bypass', call.strategy);
        ok(call.factors.currentPrice === 0.00009 * 440, 'factors.currentPrice=外部价×BNB-USD', call.factors.currentPrice);
        ok(call.meta && call.meta.externalMarket
            && call.meta.externalMarket.source === 'ankr_wss'
            && call.meta.externalMarket.peakPriceBnb === '0.00012'
            && Math.abs(call.meta.externalMarket.drawdownPct - 25) < 1e-9
            && call.meta.externalMarket.txHash === '0xhash', 'metadata.externalMarket 留痕', call.meta);
        ok(!eng._externalManagedTokens.has(TOKEN), '清仓成功后解除接管态');
        ok(calls.unwatch.includes(TOKEN), '清仓成功后调用 watcher.unwatch 退订', calls.unwatch);
        ok(eng._externalTrailingStates.size === 0, '清仓后清空 trailing state');
    });

    await t('失败保留接管态：周期检查在条件仍满足时重试', async () => {
        const emits = [];
        const eng = Object.assign(Object.create(FourMemeWssTradingEngine.prototype), {
            _isLive: true,
            _experimentId: 'exp-ext-retry',
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            _externalMarketEnabled: true,
            _externalDrawdownSellPct: 25,
            _externalManagedTokens: new Set([TOKEN]),
            _externalTrailingStates: new Map([[TOKEN, {
                peakPriceBnb: '100', lastPriceBnb: '75', drawdownPct: 25, pair: '0xpair', quoteToken: '0xquote', platform: 'flap',
            }]]),
            _externalWatchInfo: new Map([[TOKEN, { quoteToken: '0xquote', platform: 'flap' }]]),
            _externalAlerted: new Map(),
            _externalMarketWatcher: {
                isWatching: () => true,
                getWatch: () => ({ pair: '0xpair', quote: '0xquote', platform: 'flap' }),
                unwatch: () => {},
            },
            _sellingTokens: new Set(),
            _buyingTokens: new Set(),
            _sellCooldownUntil: new Map(),
            _tokenPool: { getToken: () => ({ token: TOKEN, symbol: '羊高', status: 'bought', buyPrice: 1, buyTime: Date.now() }) },
            _getHolding: () => ({ amount: 100 }),
            _factorAggregator: { buildFactorMap: () => ({}) },
            _getBnbUsd: () => 100,
            _notifyLiveAlert: async () => {},
            _emitSellSignal: async (token, strategy, factors, tick, gate, debounce, meta) => {
                emits.push(strategy.id);
                return { success: false, reason: '卖出冷却中' };
            },
        });
        await eng._retryExternalMarketWatcher();
        ok(emits.length === 1 && emits[0] === 'externalTrailingExit', '周期检查重试触发 externalTrailingExit', emits);
        ok(eng._externalManagedTokens.has(TOKEN), '失败后仍保持接管态（不解除抑制）');
        ok(eng._externalTrailingStates.get(TOKEN).peakPriceBnb === '100', '失败后峰值保留');
    });

    await t('旧卖腿抑制：_emitSellSignal 与 _evaluateSellPath 拦截 managed token', async () => {
        const eng = Object.assign(Object.create(FourMemeWssTradingEngine.prototype), {
            _isLive: true,
            _experimentId: 'exp-ext-gate',
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            _sellingTokens: new Set(),
            _manualSellLocks: new Set(),
            _externalManagedTokens: new Set([TOKEN]),
            _tokenPool: { getToken: () => ({ token: TOKEN, symbol: '羊高', status: 'bought', chain: 'bsc' }) },
        });
        const r1 = await eng._emitSellSignal({ token: TOKEN, symbol: '羊高', chain: 'bsc' }, { id: 'stall', name: '断流止损' }, {}, null);
        ok(r1.success === false && /外盘回撤策略接管中/.test(r1.reason), '_emitSellSignal 拦非 externalTrailingExit', r1);
        const r2 = await eng._evaluateSellPath(TOKEN, {}, null);
        ok(r2.success === false && /外盘回撤策略接管中/.test(r2.reason), '_evaluateSellPath 入口拦截', r2);
        // 非 managed token / 非 live 不拦（旧行为零变化）
        eng._externalManagedTokens.clear();
        eng._strategyEngine = { evaluate: () => null };
        eng._sellConfirmDebouncer = { clear() {} };
        const r3 = await eng._evaluateSellPath(TOKEN, {}, null);
        ok(r3.success === false && r3.reason === '无触发卖出策略', '解除接管后恢复原卖腿评估', r3);
    });

    await t('_armExternalMarketWatch 失败：保留接管态 + 告警一次 + 重试可成功', async () => {
        let alertCount = 0;
        const watchCalls = [];
        let shouldFail = true;
        const eng = Object.assign(Object.create(FourMemeWssTradingEngine.prototype), {
            _isLive: true,
            _experimentId: 'exp-ext-arm',
            logger: { info() {}, warn() {}, error() {}, debug() {} },
            _externalManagedTokens: new Set(),
            _externalTrailingStates: new Map(),
            _externalWatchInfo: new Map(),
            _externalAlerted: new Map(),
            _tokenPool: { getToken: () => ({ symbol: '羊高' }) },
            _notifyLiveAlert: async () => { alertCount++; },
            _externalMarketWatcher: {
                chain: { wbnb: '0xbb4' },
                isWatching: () => false,
                watch: async (p) => {
                    watchCalls.push(p);
                    if (shouldFail) { const e = new Error('主池仅在 PCS V3'); e.code = 'V3_UNSUPPORTED'; throw e; }
                    return { pair: '0xpair', quote: '0xquote', platform: p.platform };
                },
            },
        });
        const ok1 = await eng._armExternalMarketWatch(TOKEN, { quoteToken: '0xquote', platform: 'flap' });
        ok(ok1 === false, '订阅失败返回 false');
        ok(eng._externalManagedTokens.has(TOKEN), '订阅失败仍保留接管态（抑制旧卖腿）');
        ok(alertCount === 1, '失败告警一次', alertCount);
        await eng._armExternalMarketWatch(TOKEN, { quoteToken: '0xquote', platform: 'flap' });
        ok(alertCount === 1, '同类失败不重复刷告警', alertCount);
        shouldFail = false;
        const ok2 = await eng._armExternalMarketWatch(TOKEN, { quoteToken: '0xquote', platform: 'flap' });
        ok(ok2 === true && eng._externalTrailingStates.get(TOKEN).pair === '0xpair', '重试成功写入 pair', ok2);
        ok(watchCalls.length === 3, '重试调用 watcher.watch', watchCalls.length);
    });

    console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
    process.exit(fail > 0 ? 1 : 0);
})();
