'use strict';

/**
 * 本实验级 ANKR 外盘行情 watcher（PCS V2 primary；池发现/解码复用 rich-js swap-feed 纯模块）
 *
 * 铁律（2026-12-15 用户裁定，羊高 0xd1ad…7777 案）：
 *   - 只订阅本实验显式 watch() 的「持仓毕业票」的 PCS 主池日志；
 *   - 每个池单独 eth_subscribe('logs', { address: pair, topics: [Sync/Swap] })，
 *     绝不订阅 factory/router/全市场池；收到非 active pair 的日志直接丢弃并计数；
 *   - 价格不写 FA、不写 wss_price_ticks，只回调 onPrice 给引擎的外部回撤退出策略。
 *
 * 池发现优先级：
 *   1. 毕业事件给的 dexPool（flap LaunchedToDEX 事件 d[1]）— 直接校验/采用；
 *   2. 毕业事件/quote_set 的 quoteToken（缺省 WBNB）→ PCS V2 factory.getPair(token, quote)；
 *   3. 无 V2 池时用 rich-js chainConfigs 候选 quote 枚举；若发现仅 V3 主池（liquidity>0）
 *      抛出 code='V3_UNSUPPORTED'（引擎告警，不自动卖）。
 *
 * 订阅后重锚：ack 后读 latest blockNumber + getReserves 建游标 {blockNumber,-1}，
 * 只处理严格晚于游标的日志；重连重订阅后再次重锚。
 */

const { ethers } = require('ethers');
const {
    CHAINS,
    TOPIC0,
    ABI,
    NATIVE_TOKEN_ADDRESS,
    topicsForVersion,
    classifyTopic0,
    resolveAnkrUrls,
} = require('./external-market/chain-configs');
const {
    readV2State,
    readDecimals,
    resolveQuoteRateBnb,
    createProvider,
} = require('./external-market/pool-discovery');
const {
    Decimal,
    decodeV2Sync,
    decodeV2Swap,
    spotFromReserves,
    swapFromV2,
    parseBlockNumber,
    parseLogIndex,
} = require('./external-market/swap-decoder');
const { AnkrWsClient } = require('./external-market/ankr-ws-client');

const ZERO = ethers.ZeroAddress;
const lc = a => String(a || '').toLowerCase();

function makeError(code, message) {
    const e = new Error(message);
    e.code = code;
    return e;
}

class ExternalMarketWatcher {
    /**
     * @param {Object} opts
     * @param {Object} opts.config - externalMarket 配置段
     * @param {Object} opts.logger
     * @param {string} opts.experimentId
     * @param {Function} opts.onPrice - ({ tokenAddress, pair, quoteToken, platform, priceQuote, priceBnb, ... }) => void
     * @param {Object} [opts.chain] - default CHAINS.bsc
     * @param {Object} [opts.provider] - 注入（单测用；缺省用 Ankr HTTP RPC）
     * @param {Object} [opts.wsClient] - 注入（单测用；缺省用 AnkrWsClient）
     */
    constructor(opts = {}) {
        const config = opts.config || {};
        this.config = config;
        this.logger = opts.logger || { info() {}, warn() {}, error() {}, debug() {} };
        this.experimentId = opts.experimentId || 'external-watcher';
        this.chain = opts.chain || CHAINS.bsc;
        this.onPrice = typeof opts.onPrice === 'function' ? opts.onPrice : () => {};
        this._fetchTimeoutMs = config.fetchTimeoutMs ?? 8000;
        this._quoteRateTtlMs = config.quoteRateTtlMs ?? 30000;
        this._pingIntervalMs = config.pingIntervalMs ?? 10000;

        this._watches = new Map();       // token(lower) → watch
        this._pairToToken = new Map();   // pair(lower) → token(lower)
        this._quoteRateCache = new Map(); // quote(lower) → { rate: Decimal, atMs }
        this._decimalsCache = new Map();
        this._started = false;
        this._stopped = false;
        this.stats = {
            watchRequests: 0,
            watched: 0,
            unwatched: 0,
            logsReceived: 0,
            droppedForeignLogs: 0,
            staleLogs: 0,
            decodeErrors: 0,
            priceEvents: 0,
            anchorCount: 0,
            subscribeFailures: 0,
        };

        if (opts.wsClient && opts.provider) {
            this._client = opts.wsClient;
            this._provider = opts.provider;
        } else {
            const explicitWs = config.wsUrl || config.endpoint || null;
            const urls = explicitWs && opts.provider
                ? { wsUrl: explicitWs, httpUrl: null }
                : resolveAnkrUrls(this.chain);
            this._client = opts.wsClient || new AnkrWsClient({
                url: explicitWs || urls.wsUrl,
                pingIntervalMs: this._pingIntervalMs,
                ...(config.heartbeatMs != null ? { heartbeatMs: config.heartbeatMs } : {}),
                ...(config.rpcTimeoutMs != null ? { rpcTimeoutMs: config.rpcTimeoutMs } : {}),
                ...(config.subAckMs != null ? { subAckMs: config.subAckMs } : {}),
                ...(config.reconnectMinMs != null ? { reconnectMinMs: config.reconnectMinMs } : {}),
                ...(config.reconnectMaxMs != null ? { reconnectMaxMs: config.reconnectMaxMs } : {}),
            });
            this._provider = opts.provider || createProvider(
                config.httpUrl || urls.httpUrl,
                this.chain,
                { fetchTimeoutMs: this._fetchTimeoutMs },
            );
        }
        this._factoryV2 = new ethers.Contract(this.chain.v2Factory, ABI.FACTORY_V2, this._provider);
        this._bindClientEvents();
    }

    _bindClientEvents() {
        this._client.on('subscribed', (name) => {
            const pair = this._pairFromSubName(name);
            const watch = pair ? this._watches.get(this._pairToToken.get(pair)) : null;
            if (!watch) return;
            // 每次（重）订阅 ack 后重锚（重连后游标重建）
            this._anchorWatch(watch).catch(err => this._log('error', `重锚失败 ${watch.pair}: ${err.message}`));
        });
        this._client.on('notification', (name, log) => {
            this._onNotification(name, log).catch(err => {
                this.stats.decodeErrors++;
                this._log('warn', `外盘日志处理异常 ${name}: ${err.message}`);
            });
        });
        this._client.on('error', (err) => this._log('warn', `外盘 WSS 错误: ${err.message}`));
        this._client.on('close', (why) => this._log('warn', `外盘 WSS 关闭: ${why || 'unknown'}`));
    }

    _log(level, msg) {
        try {
            const fn = this.logger[level] || this.logger.info;
            if (typeof fn === 'function') fn.call(this.logger, this.experimentId, 'ExternalMarket', msg);
        } catch {
            // logger 故障不影响行情
        }
    }

    _subName(pair) {
        return `pool:${pair}`;
    }

    _pairFromSubName(name) {
        return typeof name === 'string' && name.startsWith('pool:') ? name.slice(5) : null;
    }

    start() {
        if (this._stopped) return;
        this._started = true;
        this._client.connect();
    }

    stop() {
        if (this._stopped) return;
        this._stopped = true;
        this._started = false;
        try { this._client.stop(); } catch { /* best effort */ }
        this._watches.clear();
        this._pairToToken.clear();
    }

    isWatching(tokenAddress) {
        const w = this._watches.get(lc(tokenAddress));
        return !!(w && w.active);
    }

    getStats() {
        return {
            ...this.stats,
            activeWatches: [...this._watches.values()].filter(w => w.active).length,
            subscribedPairs: [...this._watches.values()].filter(w => w.active).map(w => w.pair),
            lastLogAt: this._lastLogAt || null,
        };
    }

    getWatch(tokenAddress) {
        return this._watches.get(lc(tokenAddress)) || null;
    }

    /**
     * 开始订阅一个持仓毕业票的外盘行情（幂等）。未毕业/未持仓不应调用（引擎调用点负责）。
     * @param {Object} p
     * @param {string} p.token
     * @param {string|null} [p.quoteToken]
     * @param {string|null} [p.dexPool]
     * @param {string|null} [p.platform]
     */
    async watch({ token, quoteToken = null, dexPool = null, platform = null }) {
        if (!token) throw new Error('watch: token 必填');
        if (this._stopped) throw new Error('watcher 已停止');
        const tokenLc = lc(token);
        const existing = this._watches.get(tokenLc);
        if (existing && existing.active && existing.pair) return existing;
        this.stats.watchRequests++;

        const disc = await this._discoverV2Pair({ token: tokenLc, quoteToken, dexPool });
        const { pair, quote } = disc;
        if (!pair || !quote) throw makeError('NO_PAIR', `未找到 ${tokenLc} 的可路由 V2 主池`);

        const state = await this._readV2State(pair);
        const member0 = lc(state.token0);
        const member1 = lc(state.token1);
        if (member0 !== tokenLc && member1 !== tokenLc) {
            throw makeError('PAIR_MISMATCH', `池 ${pair} 不含目标代币 ${tokenLc} (token0=${member0}, token1=${member1})`);
        }
        const actualQuote = member0 === tokenLc ? member1 : member0;
        if (quote && lc(quote) !== actualQuote) {
            throw makeError('QUOTE_MISMATCH', `池 ${pair} 配对币 ${actualQuote} ≠ 预期 quote ${lc(quote)}`);
        }
        const [d0, d1] = await Promise.all([
            this._readDecimals(state.token0),
            this._readDecimals(state.token1),
        ]);
        const pool = {
            address: lc(pair),
            version: 2,
            token: tokenLc,
            quote: actualQuote,
            token0: member0,
            token1: member1,
            decimals0: d0,
            decimals1: d1,
        };

        const watchObj = {
            token: tokenLc,
            pair: lc(pair),
            quote: actualQuote,
            platform: platform || null,
            pool,
            reserve0: state.reserve0,
            reserve1: state.reserve1,
            cursor: null,
            active: false,
            lastEmitTx: null,
            lastPriceQuote: null,
            lastPriceBnb: null,
            lastEventAt: null,
            lastError: null,
        };
        this._watches.set(tokenLc, watchObj);
        this._pairToToken.set(watchObj.pair, tokenLc);

        const subName = this._subName(watchObj.pair);
        try {
            await this._client.addSubscription(subName, ['logs', {
                address: watchObj.pair,
                topics: [topicsForVersion(2)],
            }]);
            watchObj.active = true;
            await this._anchorWatch(watchObj);
        } catch (err) {
            watchObj.active = false;
            this.stats.subscribeFailures++;
            this._watches.delete(tokenLc);
            this._pairToToken.delete(watchObj.pair);
            try { this._client.removeSubscription(subName); } catch { /* ignore */ }
            throw makeError(err.code || 'SUBSCRIBE_FAILED', `订阅 ${watchObj.pair} 失败: ${err.message}`);
        }
        this.stats.watched++;
        this._log('info', `外盘订阅就绪 | ${tokenLc} pair=${watchObj.pair} quote=${watchObj.quote === this.chain.wbnb ? 'WBNB' : watchObj.quote} platform=${watchObj.platform || '?'}`);
        return watchObj;
    }

    /** 退订并清理状态（清仓/停止时） */
    unwatch(tokenAddress) {
        const tokenLc = lc(tokenAddress);
        const w = this._watches.get(tokenLc);
        if (!w) return false;
        if (w.pair && this._pairToToken.get(w.pair) === tokenLc) this._pairToToken.delete(w.pair);
        this._watches.delete(tokenLc);
        try { this._client.removeSubscription(this._subName(w.pair)); } catch { /* ignore */ }
        this.stats.unwatched++;
        this._log('info', `外盘退订 | ${tokenLc} pair=${w.pair}`);
        return true;
    }

    async _readV2State(pair, blockTag) {
        return readV2State(this._provider, pair, blockTag);
    }

    async _readDecimals(address) {
        return readDecimals(this._provider, address, this._decimalsCache);
    }

    async _discoverV2Pair({ token, quoteToken, dexPool }) {
        const tokenLc = lc(token);
        const zeroLc = lc(ZERO);
        const normQuote = quoteToken && lc(quoteToken) !== zeroLc && lc(quoteToken) !== NATIVE_TOKEN_ADDRESS
            ? lc(quoteToken) : null;

        // 1) 毕业事件给的 dexPool：读 token0/token1 反推 quote
        if (dexPool && lc(dexPool) !== zeroLc) {
            try {
                const s = await this._readV2State(lc(dexPool));
                const m0 = lc(s.token0);
                const m1 = lc(s.token1);
                if (m0 === tokenLc || m1 === tokenLc) {
                    const quote = m0 === tokenLc ? m1 : m0;
                    if (normQuote && quote !== normQuote) {
                        throw makeError('QUOTE_MISMATCH', `dexPool ${dexPool} 配对币 ${quote} ≠ 毕业事件 quote ${normQuote}`);
                    }
                    return { pair: lc(dexPool), quote };
                }
            } catch (err) {
                if (err.code === 'QUOTE_MISMATCH') throw err;
                // dexPool 读取失败则继续标准发现
            }
        }

        // 2) 权威 quote（毕业事件/quote_set）/ WBNB
        const preferredQuotes = [];
        if (normQuote) preferredQuotes.push(normQuote);
        if (!preferredQuotes.includes(this.chain.wbnb)) preferredQuotes.push(this.chain.wbnb);
        for (const q of preferredQuotes) {
            const pair = await this._factoryV2.getPair(tokenLc, q);
            if (pair && pair !== ZERO) return { pair: lc(pair), quote: q };
        }

        // 3) 候选 quote 枚举（rich-js chainConfigs.v2Quotes：含长尾 quote 常见集）
        for (const q of this.chain.v2Quotes) {
            if (preferredQuotes.includes(q)) continue;
            const pair = await this._factoryV2.getPair(tokenLc, q);
            if (pair && pair !== ZERO) return { pair: lc(pair), quote: q };
        }

        // 4) 只有 V3 池 → 明确报 V3_UNSUPPORTED（执行层首期仅 V2，告警不盲卖）
        const v3quotes = normQuote ? [normQuote, ...this.chain.v3Quotes.filter(q => q !== normQuote)] : this.chain.v3Quotes;
        for (const fa of this.chain.v3Factories) {
            const f3 = new ethers.Contract(fa, ABI.FACTORY_V3, this._provider);
            for (const q of new Set(v3quotes)) {
                const [a, b] = lc(tokenLc) < lc(q) ? [tokenLc, q] : [q, tokenLc];
                for (const fee of this.chain.v3FeeTiers) {
                    const pool = await f3.getPool(a, b, fee);
                    if (pool && pool !== ZERO) {
                        try {
                            const liq = await new ethers.Contract(lc(pool), ABI.POOL_V3, this._provider).liquidity();
                            if (liq > 0n) {
                                throw makeError('V3_UNSUPPORTED', `主池仅在 PCS V3（pool=${lc(pool)} quote=${q} fee=${fee}）— 暂不自动卖`);
                            }
                        } catch (err) {
                            if (err.code === 'V3_UNSUPPORTED') throw err;
                        }
                    }
                }
            }
        }
        throw makeError('NO_V2_POOL', `未找到 ${tokenLc} 的 PCS V2 交易对（quote=${normQuote || 'WBNB/候选枚举'}）`);
    }

    async _anchorWatch(watch) {
        if (!watch || this._stopped) return;
        if (watch._anchoring) return watch._anchoring;
        watch._anchoring = (async () => {
            const blockNumber = await this._provider.getBlockNumber();
            const state = await this._readV2State(watch.pair, blockNumber);
            watch.reserve0 = state.reserve0;
            watch.reserve1 = state.reserve1;
            watch.cursor = { blockNumber: Number(blockNumber), logIndex: -1 };
            this.stats.anchorCount++;
            this._log('debug', `重锚 ${watch.pair} @block ${blockNumber} reserve0=${state.reserve0} reserve1=${state.reserve1}`);
        })().finally(() => { watch._anchoring = null; });
        return watch._anchoring;
    }

    async _onNotification(name, log) {
        if (!log || !log.address) return;
        const pairFromName = this._pairFromSubName(name);
        const token = this._pairToToken.get(lc(log.address));
        if (!pairFromName || lc(log.address) !== pairFromName || !token) {
            this.stats.droppedForeignLogs++;
            return;
        }
        this.stats.logsReceived++;
        const watch = this._watches.get(token);
        if (!watch || !watch.active) return;

        const blockNumber = parseBlockNumber(log);
        const logIndex = parseLogIndex(log);
        if (watch.cursor) {
            if (blockNumber < watch.cursor.blockNumber
                || (blockNumber === watch.cursor.blockNumber && logIndex <= watch.cursor.logIndex)) {
                this.stats.staleLogs++;
                return;
            }
        }
        const kind = classifyTopic0(lc(log.topics && log.topics[0]));
        if (!kind) return;

        let swapInfo = null;
        if (kind === 'v2-sync') {
            const dec = decodeV2Sync(log);
            watch.reserve0 = dec.reserve0;
            watch.reserve1 = dec.reserve1;
        } else if (kind === 'v2-swap') {
            const dec = decodeV2Swap(log);
            try {
                swapInfo = swapFromV2(dec, watch.pool);
            } catch (err) {
                this.stats.decodeErrors++;
                this._log('warn', `Swap 解码失败 ${watch.pair}: ${err.message}`);
                return;
            }
        } else {
            return;
        }

        watch.cursor = { blockNumber, logIndex };
        watch.lastEventAt = Date.now();
        this._lastLogAt = watch.lastEventAt;

        // Sync 更新储备后立即发价；同一 tx 的 Swap 不重复发价（避免同价两次触发）
        const txHash = lc(log.transactionHash);
        if (kind === 'v2-swap' && watch.lastEmitTx === txHash) return;

        const spot = spotFromReserves(watch.pool, watch.reserve0, watch.reserve1);
        if (!spot || !spot.isFinite() || spot.lte(0)) {
            this._log('warn', `池储备为 0，跳过价格 ${watch.pair}`);
            return;
        }
        const quoteRate = await this._getQuoteRate(watch.quote);
        const priceBnb = spot.times(quoteRate);
        if (!priceBnb.isFinite() || priceBnb.lte(0)) {
            this._log('warn', `quote→BNB 汇率非法，跳过价格 ${watch.pair} quote=${watch.quote}`);
            return;
        }
        watch.lastPriceQuote = spot;
        watch.lastPriceBnb = priceBnb;
        watch.lastEmitTx = txHash;
        this.stats.priceEvents++;
        this.onPrice({
            tokenAddress: watch.token,
            pair: watch.pair,
            quoteToken: watch.quote,
            platform: watch.platform,
            priceQuote: spot,
            priceBnb,
            kind,
            swap: swapInfo,
            txHash,
            blockNumber,
            logIndex,
            eventTsMs: watch.lastEventAt,
        });
    }

    async _getQuoteRate(quote) {
        const q = lc(quote);
        if (q === this.chain.wbnb) return new Decimal(1);
        const now = Date.now();
        const cached = this._quoteRateCache.get(q);
        if (cached && now - cached.atMs < this._quoteRateTtlMs) return cached.rate;
        const rate = await resolveQuoteRateBnb(this._provider, this.chain, q, new Map());
        if (rate == null || !rate.isFinite() || rate.lte(0)) {
            throw new Error(`quote→BNB 汇率不可得: ${q}`);
        }
        this._quoteRateCache.set(q, { rate, atMs: now });
        return rate;
    }
}

module.exports = { ExternalMarketWatcher };
