/**
 * Token Pool
 *
 * Manages the pool of tokens being monitored for trading
 */

class TokenPool {
    constructor(logger, priceHistoryCache = null, holderHistoryCache = null, config = {}) {
        this.logger = logger;
        this.pool = new Map(); // tokenAddress -> TokenData

        // 从配置中读取观察窗口时长
        const observationWindowMinutes = config.observationWindowMinutes || 20;
        this.maxAge = observationWindowMinutes * 60 * 1000;
        this.observationWindowMs = observationWindowMinutes * 60 * 1000;

        // 价格停滞检测配置
        const stagnation = config.stagnationCheck || {};
        this.stagnationConfig = {
            enabled: stagnation.enabled !== false,
            minDurationMs: (stagnation.minDurationMinutes || 5) * 60 * 1000,
            minDataPoints: stagnation.minDataPoints || 15,
            priceChangeThreshold: stagnation.priceChangeThreshold !== undefined ? stagnation.priceChangeThreshold : 1.0
        };

        this.priceHistoryCache = priceHistoryCache; // 价格历史缓存（用于趋势检测）
        this.holderHistoryCache = holderHistoryCache; // 持有者历史缓存（用于持有者趋势检测）
    }

    /**
     * Add a token to the monitoring pool
     * @param {Object} tokenData - Token data from AVE API
     * @returns {boolean} True if added successfully
     */
    addToken(tokenData) {
        const key = this.getTokenKey(tokenData);

        if (this.pool.has(key)) {
            return false; // Already in pool
        }

        // 解析当前价格
        let currentPrice = null;
        if (tokenData.current_price_usd) {
            const price = parseFloat(tokenData.current_price_usd);
            if (!isNaN(price) && price > 0) {
                currentPrice = price;
            }
        }

        const collectionTime = Date.now();

        // 保存完整的原始 API 数据（用于后续分析）
        const rawApiData = { ...tokenData };

        const poolData = {
            token: tokenData.token,
            tokenAddress: tokenData.token,
            chain: tokenData.chain,
            name: tokenData.name,
            symbol: tokenData.symbol,
            platform: tokenData.platform || 'fourmeme',  // 平台标识: fourmeme, flap, etc.
            dataSource: tokenData.data_source || null,    // 数据来源: wss, ave_api, gmgn_api
            pairAddress: tokenData.pairAddress || null,   // 交易对地址（由 Collector 解析）
            createdAt: tokenData.created_at || Date.now() / 1000,  // 代币创建时间（用于计算 age）
            addedAt: collectionTime,  // 添加到监控池的时间
            klineData: [],
            status: tokenData.status || 'monitoring', // monitoring, bought, selling, sold, exited
            buyDecision: null,
            buyPrice: null,
            buyTime: null,
            currentPrice: currentPrice, // AVE API 返回的当前价格（会实时更新）
            firstPrice: currentPrice, // 首次获得的价格（earlyReturn 的基准）
            collectionTime: collectionTime, // 收集时间
            priceHistory: [], // 价格历史记录
            // 历史最高价格追踪
            highestPrice: currentPrice, // 历史最高价格
            highestPriceTimestamp: collectionTime, // 最高价发生时间
            // 最近一次购买后的最高价格追踪（用于止损/止盈）
            highestPriceSinceLastBuy: null, // 最近一次购买后的最高价格
            highestPriceSinceLastBuyTimestamp: null, // 最近一次购买后的最高价发生时间
            // 最近一次购买后的最高持有者数量追踪（用于持有者回撤检测）
            highestHolderCountSinceLastBuy: null, // 最近一次购买后的最高持有者数量
            highestHolderCountSinceLastBuyTimestamp: null, // 最近一次购买后的最高持有者数量发生时间
            entryMetrics: null,
            rawApiData: rawApiData, // 保存完整的原始 API 数据
            // 新增：AVE API 因子
            txVolumeU24h: parseFloat(tokenData.tx_volume_u_24h) || 0,
            holders: parseInt(tokenData.holders) || 0,
            tvl: parseFloat(tokenData.tvl) || 0,
            fdv: parseFloat(tokenData.fdv) || 0,
            marketCap: parseFloat(tokenData.market_cap) || 0,
            // 新增：合约安全数据（GMGN）
            contractSecurity: tokenData.contract_security_raw_data || null,
            creatorAddress: tokenData.creator_address || null,
            // 策略执行状态跟踪
            strategyExecutions: {},  // strategyId -> { count: number, lastExecuted: timestamp }
            // 多次交易轮数跟踪
            completedPairs: []  // 已完成的交易对 [{ buyTime, sellTime, returnRate, pnl }]
        };

        this.pool.set(key, poolData);

        // 初始化价格历史缓存（如果可用）
        if (this.priceHistoryCache && currentPrice) {
            this.priceHistoryCache.addPrice(key, currentPrice, collectionTime);
        }

        this.logger.debug(`Token added to pool`, {
            symbol: tokenData.symbol,
            address: tokenData.token,
            chain: tokenData.chain,
            currentPrice: currentPrice
        });

        return true;
    }

    /**
     * Get token data from pool
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Object|null} Token data or null if not found
     */
    getToken(tokenAddress, chain) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        return this.pool.get(key) || null;
    }

    /**
     * Enrich token with additional data (e.g., from AVE API after WS discovery)
     * Only updates fields that have non-null/undefined values in enrichedData
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {Object} enrichedData - Data to merge into the token
     * @returns {boolean} True if enrichment succeeded
     */
    enrichToken(tokenAddress, chain, enrichedData) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);
        if (!token) return false;

        // 字段映射：enrichedData 字段名 -> pool 内部字段名
        const fieldMap = {
            name: 'name',
            symbol: 'symbol',
            pairAddress: 'pairAddress',
            creatorAddress: 'creator_address',
            creator_address: 'creatorAddress',
        };

        // 直接映射的字段
        for (const [srcKey, destKey] of Object.entries(fieldMap)) {
            if (enrichedData[srcKey] != null && enrichedData[srcKey] !== '') {
                token[destKey] = enrichedData[srcKey];
            }
        }

        // 价格字段：需要解析
        if (enrichedData.current_price_usd != null) {
            const price = parseFloat(enrichedData.current_price_usd);
            if (!isNaN(price) && price > 0) {
                if (token.currentPrice === null) {
                    token.currentPrice = price;
                    token.firstPrice = price;
                    token.highestPrice = price;
                    token.highestPriceTimestamp = Date.now();
                }
            }
        }

        if (enrichedData.launch_price != null) {
            // AVE launch_price 保留在 rawApiData 中供参考，不参与计算
        }

        // AVE API 因子
        const numericFields = {
            tx_volume_u_24h: 'txVolumeU24h',
            txVolumeU24h: 'txVolumeU24h',
            holders: 'holders',
            tvl: 'tvl',
            fdv: 'fdv',
            market_cap: 'marketCap',
            marketCap: 'marketCap',
        };

        for (const [srcKey, destKey] of Object.entries(numericFields)) {
            if (enrichedData[srcKey] != null) {
                const val = destKey === 'holders'
                    ? parseInt(enrichedData[srcKey])
                    : parseFloat(enrichedData[srcKey]);
                if (!isNaN(val)) {
                    token[destKey] = val;
                }
            }
        }

        // 合并 rawApiData
        if (enrichedData.rawApiData || enrichedData.raw_api_data) {
            const incoming = enrichedData.rawApiData || enrichedData.raw_api_data;
            token.rawApiData = { ...token.rawApiData, ...incoming };
        } else if (typeof enrichedData === 'object') {
            // 如果传入的是 AVE API 原始数据，直接作为 rawApiData 保存
            token.rawApiData = { ...token.rawApiData, ...enrichedData };
        }

        // 合约安全数据
        if (enrichedData.contract_security_raw_data != null) {
            token.contractSecurity = enrichedData.contract_security_raw_data;
        }

        return true;
    }

    /**
     * Update token's K-line data
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {Array} klineData - New K-line data points
     */
    updateKlineData(tokenAddress, chain, klineData) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            // Merge new data, avoid duplicates
            const existingTimestamps = new Set(token.klineData.map(k => k.timestamp));
            const newPoints = klineData.filter(k => !existingTimestamps.has(k.timestamp));
            token.klineData.push(...newPoints);
            // Sort by timestamp
            token.klineData.sort((a, b) => a.timestamp - b.timestamp);
        }
    }

    /**
     * Mark token as bought
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {Object} buyDecision - Buy decision details
     */
    markAsBought(tokenAddress, chain, buyDecision) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            token.status = 'bought';
            token.buyDecision = buyDecision;
            token.buyPrice = buyDecision.buyPrice;
            // buyTime 尊重调用方传入（回测传虚拟时钟；缺省回退墙钟=旧行为）。
            // 曾写死 Date.now()：回测 token.buyTime 落墙钟 → 卖信号 holdDuration =
            // 虚拟 now − 墙钟 buyTime = 负 4 天级脏值（case 0xcc4d7275…7777）
            token.buyTime = buyDecision.buyTime ?? Date.now();
            token.currentPrice = buyDecision.buyPrice;
            // 重置最近一次购买后的最高价（用于止损/止盈）
            token.highestPriceSinceLastBuy = buyDecision.buyPrice;
            token.highestPriceSinceLastBuyTimestamp = Date.now();
            // 重置最近一次购买后的最高持有者数量
            token.highestHolderCountSinceLastBuy = token.holders || 0;
            token.highestHolderCountSinceLastBuyTimestamp = Date.now();
        }
    }

    /**
     * Update current price for a bought token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {number} price - Current price
     */
    updateCurrentPrice(tokenAddress, chain, price) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            token.currentPrice = price;
        }
    }

    /**
     * Update price with timestamp
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {number} price - Current price
     * @param {number} timestamp - Update timestamp
     * @param {Object} extraData - Extra data from API (txVolumeU24h, holders, tvl, fdv, marketCap)
     */
    updatePrice(tokenAddress, chain, price, timestamp, extraData = {}) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            token.currentPrice = price;

            // 首次价格更新：设置 firstPrice
            if (price > 0 && token.firstPrice === null) {
                token.firstPrice = price;
            }

            // 更新 AVE API 因子
            if (extraData.txVolumeU24h !== undefined) {
                token.txVolumeU24h = extraData.txVolumeU24h;
            }
            if (extraData.holders !== undefined) {
                token.holders = extraData.holders;
            }
            if (extraData.tvl !== undefined) {
                token.tvl = extraData.tvl;
            }
            if (extraData.fdv !== undefined) {
                token.fdv = extraData.fdv;
            }
            if (extraData.marketCap !== undefined) {
                token.marketCap = extraData.marketCap;
            }

            // 更新历史最高价格
            if (price > (token.highestPrice || 0)) {
                token.highestPrice = price;
                token.highestPriceTimestamp = timestamp;
            }

            // 记录价格历史（最多保留100条）
            token.priceHistory.push({
                price: price,
                timestamp: timestamp
            });
            if (token.priceHistory.length > 100) {
                token.priceHistory.shift();
            }

            // 更新价格历史缓存（用于趋势检测）
            if (this.priceHistoryCache) {
                this.priceHistoryCache.addPrice(key, price, timestamp);
            }

            // 更新持有者历史缓存（用于持有者趋势检测）
            if (this.holderHistoryCache && extraData.holders !== undefined) {
                this.holderHistoryCache.addHolderCount(key, extraData.holders, timestamp);
            }

            // 更新最近一次购买后的最高持有者数量（如果已买入）
            if (token.buyTime && extraData.holders !== undefined) {
                const currentHolderCount = extraData.holders;
                if (token.highestHolderCountSinceLastBuy === null || currentHolderCount > token.highestHolderCountSinceLastBuy) {
                    token.highestHolderCountSinceLastBuy = currentHolderCount;
                    token.highestHolderCountSinceLastBuyTimestamp = timestamp;
                }
            }
        }
    }

    /**
     * Get price history for a token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Array} Price history
     */
    getPriceHistory(tokenAddress, chain) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);
        return token ? token.priceHistory : [];
    }

    /**
     * Mark token as exited
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     */
    markAsExited(tokenAddress, chain) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            token.status = 'exited';
        }
    }

    /**
     * 直接设置代币状态
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {string} status - Target status
     */
    markTokenStatus(tokenAddress, chain, status) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            token.status = status;
        }
    }

    /**
     * Mark token as sold (交易后观察状态)
     * 卖出后将状态设为 'sold'，继续收集价格信息30分钟后才移除
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     */
    markAsSold(tokenAddress, chain) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        const token = this.pool.get(key);

        if (token) {
            token.status = 'sold';
            token.soldAt = Date.now(); // 记录卖出时间
        }
    }

    /**
     * Remove token from pool
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     */
    removeToken(tokenAddress, chain) {
        const key = this.getTokenKey({ token: tokenAddress, chain });
        this.pool.delete(key);
    }

    /**
     * Get all tokens in pool
     * @returns {Array} Array of token data
     */
    getAllTokens() {
        return Array.from(this.pool.values());
    }

    /**
     * Get tokens by status
     * @param {string} status - Status to filter by
     * @returns {Array} Array of token data
     */
    getTokensByStatus(status) {
        return this.getAllTokens().filter(t => t.status === status);
    }

    /**
     * Get monitoring tokens (status = 'monitoring', 'bought', 'sold')
     * - monitoring: 监控中
     * - bought: 已买入
     * - sold: 已卖出，继续观察30分钟用于分析交易效果
     * @returns {Array} Array of token data
     */
    getMonitoringTokens() {
        return this.getAllTokens().filter(t =>
            t.status === 'monitoring' ||
            t.status === 'bought' ||
            t.status === 'sold'
        );
    }

    /**
     * 清理低收益且无交易的代币（节约存储资源）
     *
     * 规则：
     * - 在监控池中 ≥ 5分钟 (使用 addedAt 判断)
     * - earlyReturn < 5%
     * - status = 'monitoring' (未发生交易)
     *
     * @param {Map} factorResultsMap - tokenAddress -> { earlyReturn, ... }
     * @returns {Array} 被标记为不活跃的代币列表 [{ address, symbol, chain, reason, poolTimeMinutes, earlyReturn }]
     */
    cleanupInactiveTokens(factorResultsMap) {
        const now = Date.now();
        const MIN_POOL_TIME = 5 * 60 * 1000; // 5分钟
        const MAX_EARLY_RETURN = 5; // 5%
        const removed = [];

        for (const [key, token] of this.pool.entries()) {
            // 只处理监控中的代币（已买入的不清理）
            if (token.status !== 'monitoring') {
                continue;
            }

            // 条件1: 在池中 ≥ 5分钟
            const poolTime = now - token.addedAt;
            if (poolTime < MIN_POOL_TIME) {
                continue;
            }

            // 条件2: earlyReturn < 5%
            const factors = factorResultsMap.get(token.token);
            if (!factors || factors.earlyReturn >= MAX_EARLY_RETURN) {
                continue;
            }

            // 条件3: 没有交易行为 (status = 'monitoring' 已保证)

            // 满足条件，标记为不活跃
            token.status = 'inactive'; // 标记状态
            removed.push({
                address: token.token,
                symbol: token.symbol,
                chain: token.chain,
                reason: 'low_return_no_trade',
                poolTimeMinutes: Math.floor(poolTime / 60000),
                earlyReturn: factors.earlyReturn
            });

            this.logger.debug(`Token marked as inactive`, {
                symbol: token.symbol,
                address: token.token,
                poolTimeMinutes: Math.floor(poolTime / 60000),
                earlyReturn: factors.earlyReturn
            });
        }

        return removed;
    }

    /**
     * 检查已卖出代币的价格是否停滞
     * 卖出后价格长时间不变或归零，可提前淘汰以节省资源
     * @param {Object} token - Token data from pool
     * @returns {boolean} True if price is stagnant
     */
    _isPriceStagnant(token) {
        if (!token.soldAt) return false;

        // 筛选卖出后的价格历史
        const postSalePrices = token.priceHistory.filter(
            entry => entry.timestamp >= token.soldAt
        );

        // 至少需要 minDataPoints 个数据点才判断
        if (postSalePrices.length < this.stagnationConfig.minDataPoints) {
            return false;
        }

        const firstPrice = postSalePrices[0].price;
        const lastPrice = postSalePrices[postSalePrices.length - 1].price;

        // 价格归零场景：卖出后所有价格都接近零
        if (firstPrice === 0 || firstPrice < 1e-15) {
            const allZero = postSalePrices.every(p => p.price === 0 || p.price < 1e-15);
            if (allZero) return true;
        }

        // 常规场景：首个与末个价格变化幅度 <= threshold
        if (firstPrice > 0) {
            const pctChange = Math.abs((lastPrice - firstPrice) / firstPrice * 100);
            if (pctChange <= this.stagnationConfig.priceChangeThreshold) {
                return true;
            }
        }

        // 额外检查：最近 10 个价格几乎一致（捕捉震荡回落的场景）
        const recentN = postSalePrices.slice(-10);
        if (recentN.length >= 10) {
            const allSame = recentN.every(p =>
                Math.abs(p.price - recentN[0].price) / Math.max(recentN[0].price, 1e-15) < 0.001
            );
            if (allSame) return true;
        }

        return false;
    }

    /**
     * 获取需要从池中移除的代币列表
     *
     * 移除条件：
     * - status = 'inactive' (新标记的不活跃代币)
     * - 或 超过30分钟的未交易代币 (status = 'monitoring')
     * - 或 已退出超过30分钟的代币 (status = 'exited'，保留时间向后兼容)
     * - 或 已卖出超过30分钟的代币 (status = 'sold'，交易后观察期结束)
     *
     * 不移除：
     * - status = 'bought' (已买入，需要持续监控到卖出)
     * - status = 'selling' (正在卖出中)
     * - status = 'sold' 且未超过30分钟 (交易后观察期)
     *
     * @returns {Array} 需要移除的代币列表
     */
    getTokensToRemove() {
        const toRemove = [];
        const now = Date.now();

        for (const [key, token] of this.pool.entries()) {
            let shouldRemove = false;
            let reason = '';

            // 已买入或正在卖出的代币，不移除（需要持续监控）
            if (token.status === 'bought' || token.status === 'selling') {
                continue;
            }

            if (token.status === 'inactive') {
                shouldRemove = true;
                reason = '低收益无交易';
            } else if (token.status === 'sold') {
                const elapsed = token.soldAt ? (now - token.soldAt) : Infinity;

                // 价格停滞提前淘汰
                if (this.stagnationConfig.enabled && elapsed >= this.stagnationConfig.minDurationMs) {
                    if (this._isPriceStagnant(token)) {
                        shouldRemove = true;
                        reason = `价格停滞提前结束(观察${(elapsed / 60000).toFixed(1)}分钟)`;
                    }
                }

                // 标准超时：观察窗口到期
                if (!shouldRemove && elapsed >= this.observationWindowMs) {
                    shouldRemove = true;
                    reason = `交易后观察结束(${(elapsed / 60000).toFixed(1)}分钟)`;
                }
            } else if (token.status === 'exited') {
                // 已退出的代币立即移除（向后兼容）
                shouldRemove = true;
                reason = '已退出交易';
            } else if (token.status === 'monitoring') {
                // 只有未交易的监控中代币才按时间淘汰
                const age = now - token.createdAt * 1000;
                if (age > this.maxAge) {
                    shouldRemove = true;
                    reason = `监控超时(${(age / 60000).toFixed(1)}分钟)`;
                }
            }

            if (shouldRemove) {
                toRemove.push({ key, reason, symbol: token.symbol });
            }
        }

        return toRemove;
    }

    /**
     * Clean up old tokens (exceeded max age or marked inactive)
     *
     * 移除规则：
     * - status = 'inactive' 的代币：立即移除（低收益无交易）
     * - status = 'monitoring' 的代币：30分钟后移除（未交易，仅观察）
     * - status = 'exited' 的代币：立即移除（已完成交易）
     *
     * 不移除（需要持续监控）：
     * - status = 'bought' 的代币：已买入，需要监控到卖出
     * - status = 'selling' 的代币：正在卖出中
     *
     * @returns {Array} Array of removed token keys
     */
    cleanup() {
        const toRemove = this.getTokensToRemove();

        for (const { key, reason, symbol } of toRemove) {
            const token = this.pool.get(key);
            this.logger.debug(`Token removed from pool`, {
                symbol: symbol,
                address: token.token,
                reason: reason
            });
            this.pool.delete(key);

            // 清理价格历史缓存
            if (this.priceHistoryCache) {
                this.priceHistoryCache.clear(key);
            }

            // 清理持有者历史缓存
            if (this.holderHistoryCache) {
                this.holderHistoryCache.clear(key);
            }
        }

        return toRemove.map(t => t.key);
    }

    /**
     * Get pool statistics
     * @returns {Object} Statistics
     */
    getStats() {
        const tokens = this.getAllTokens();
        return {
            total: tokens.length,
            monitoring: tokens.filter(t => t.status === 'monitoring').length,
            bought: tokens.filter(t => t.status === 'bought').length,
            selling: tokens.filter(t => t.status === 'selling').length,
            sold: tokens.filter(t => t.status === 'sold').length,
            exited: tokens.filter(t => t.status === 'exited').length
        };
    }

    /**
     * Generate unique token key
     * @param {Object} tokenData - Token data
     * @returns {string} Unique key
     */
    getTokenKey(tokenData) {
        return `${tokenData.token}-${tokenData.chain || 'bsc'}`;
    }

    /**
     * Get K-line data for a token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Array} K-line data
     */
    getKlineData(tokenAddress, chain) {
        const token = this.getToken(tokenAddress, chain);
        return token ? token.klineData : [];
    }

    /**
     * Initialize strategy execution tracking for a token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {Array} strategyIds - Array of strategy IDs to track
     */
    initStrategyExecutions(tokenAddress, chain, strategyIds) {
        const token = this.getToken(tokenAddress, chain);
        if (token) {
            token.strategyExecutions = {};
            for (const strategyId of strategyIds) {
                token.strategyExecutions[strategyId] = {
                    count: 0,
                    lastExecuted: null
                };
            }
        }
    }

    /**
     * Record strategy execution for a token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {string} strategyId - Strategy ID
     * @param {number} [timestamp=Date.now()] - 执行时刻（ms）。回测引擎传虚拟时钟的
     *        评估时点（cooldownSec 冷却判据用它比较），实时引擎缺省墙钟
     * @returns {boolean} True if recorded successfully
     */
    recordStrategyExecution(tokenAddress, chain, strategyId, timestamp = Date.now()) {
        const token = this.getToken(tokenAddress, chain);
        if (token && token.strategyExecutions) {
            if (!token.strategyExecutions[strategyId]) {
                token.strategyExecutions[strategyId] = {
                    count: 0,
                    lastExecuted: null
                };
            }
            token.strategyExecutions[strategyId].count++;
            token.strategyExecutions[strategyId].lastExecuted = timestamp;
            return true;
        }
        return false;
    }

    /**
     * 只起卖腿冷却、不计执行次数（T265 2026-11-30 用户裁定「断流……每 10 秒发出一次全卖信号，
     * 这个信号可能被后续的因子过滤拒绝」）：卖腿被卖出过滤门拦截 = 一次已发出的卖信号——
     * 引擎调用本方法写 lastExecuted，StrategyEngine.evaluate 在 cooldownSec 内跳过该腿
     * （低优先级腿可顶上），期满重试。count 不动：maxExecutions 仍只数成交。
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {string} strategyId - Strategy ID
     * @param {number} [timestamp=Date.now()] - 评估时点（ms）。回测引擎传虚拟时钟，实时引擎缺省墙钟
     * @returns {boolean} True if recorded successfully
     */
    touchStrategyCooldown(tokenAddress, chain, strategyId, timestamp = Date.now()) {
        const token = this.getToken(tokenAddress, chain);
        if (token && token.strategyExecutions) {
            if (!token.strategyExecutions[strategyId]) {
                token.strategyExecutions[strategyId] = {
                    count: 0,
                    lastExecuted: null
                };
            }
            token.strategyExecutions[strategyId].lastExecuted = timestamp;
            return true;
        }
        return false;
    }

    /**
     * Get strategy execution info for a token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {string} strategyId - Strategy ID
     * @returns {Object|null} Strategy execution info { count, lastExecuted }
     */
    getStrategyExecution(tokenAddress, chain, strategyId) {
        const token = this.getToken(tokenAddress, chain);
        if (token && token.strategyExecutions) {
            return token.strategyExecutions[strategyId] || null;
        }
        return null;
    }

    /**
     * Check if strategy can be executed (based on max executions limit)
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {string} strategyId - Strategy ID
     * @param {number} maxExecutions - Maximum allowed executions
     * @returns {boolean} True if strategy can be executed
     */
    canExecuteStrategy(tokenAddress, chain, strategyId, maxExecutions) {
        if (!maxExecutions) return true; // No limit

        const execution = this.getStrategyExecution(tokenAddress, chain, strategyId);
        if (!execution) return true; // Never executed, can execute

        return execution.count < maxExecutions;
    }

    /**
     * Get all strategy executions for a token
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Object} All strategy executions
     */
    getAllStrategyExecutions(tokenAddress, chain) {
        const token = this.getToken(tokenAddress, chain);
        return token ? (token.strategyExecutions || {}) : {};
    }

    /**
     * Initialize TokenPool (async initialization method)
     * @returns {Promise<void>}
     */
    async initialize() {
        // 异步初始化方法（兼容 TradingEngine 的要求）
        if (this.logger && typeof this.logger.info === 'function') {
            this.logger.info('TokenPool initialized', { poolSize: this.pool.size });
        }
        return Promise.resolve();
    }

    /**
     * 获取代币的价格历史（用于趋势检测）
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Array<number>} 价格数组
     */
    getTokenPrices(tokenAddress, chain) {
        if (this.priceHistoryCache) {
            const key = this.getTokenKey({ token: tokenAddress, chain });
            return this.priceHistoryCache.getPriceArray(key);
        }
        return [];
    }

    /**
     * 获取代币的数据点数量
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {number} 数据点数量
     */
    getDataPointCount(tokenAddress, chain) {
        if (this.priceHistoryCache) {
            const key = this.getTokenKey({ token: tokenAddress, chain });
            return this.priceHistoryCache.getDataPointCount(key);
        }
        return 0;
    }

    /**
     * 检查代币是否有足够的数据点
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {number} minPoints - 最小数据点数
     * @returns {boolean}
     */
    hasEnoughData(tokenAddress, chain, minPoints = 6) {
        if (this.priceHistoryCache) {
            const key = this.getTokenKey({ token: tokenAddress, chain });
            return this.priceHistoryCache.hasEnoughData(key, minPoints);
        }
        return false;
    }

    /**
     * 获取价格历史缓存的统计信息
     * @returns {{tokenCount: number, totalPriceRecords: number}|null}
     */
    getPriceHistoryStats() {
        if (this.priceHistoryCache) {
            return this.priceHistoryCache.getStats();
        }
        return null;
    }

    /**
     * 获取代币的持有者历史（用于持有者趋势检测）
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Array<number>} 持有者数量数组
     */
    getTokenHolderCounts(tokenAddress, chain) {
        if (this.holderHistoryCache) {
            const key = this.getTokenKey({ token: tokenAddress, chain });
            return this.holderHistoryCache.getHolderCountArray(key);
        }
        return [];
    }

    /**
     * 获取持有者历史缓存的统计信息
     * @returns {{tokenCount: number, totalRecords: number}|null}
     */
    getHolderHistoryStats() {
        if (this.holderHistoryCache) {
            return this.holderHistoryCache.getStats();
        }
        return null;
    }

    // ==================== 多次交易轮数跟踪 ====================

    /**
     * 获取代币当前交易轮数（已完成交易对数）
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {number} 当前轮数
     */
    getCurrentRound(tokenAddress, chain) {
        const token = this.getToken(tokenAddress, chain);
        return token && token.completedPairs ? token.completedPairs.length : 0;
    }

    /**
     * 获取上一对交易收益率（%）
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {number|null} 上一对收益率，如果没有返回null
     */
    getLastPairReturnRate(tokenAddress, chain) {
        const token = this.getToken(tokenAddress, chain);
        if (!token || !token.completedPairs || token.completedPairs.length === 0) {
            return null;
        }
        return token.completedPairs[token.completedPairs.length - 1].returnRate;
    }

    /**
     * 撤回「前提未确认离场」这一轮的已完成交易对（T319 续二 续，2026-12-15）——买入前提没成立 = 这一轮不算数，该票对
     * 首买腿（buyPhase 'first'：仅 completedPairs 为空可见）须重新可见。前提腿是首买腿 → 前提离场只可能是该票**唯一的**
     * 一个回合，所以只认这一种形状：恰好一个回合 ∧ 其卖出时刻 ≤ sellTimeMs ∧ 距 sellTimeMs 不超过 5 分钟（回测 = 同一虚拟
     * 时刻；实时卖出成交时刻早于引擎成交后调入的时刻）。形状不符（不止一个回合 / 是更早的旧回合 / 已被撤过）→ 不动，返回 false。
     * @param {string} tokenAddress
     * @param {string} chain
     * @param {number} sellTimeMs 引擎此刻的时钟（回测=虚拟时刻、实时=墙钟）
     * @returns {boolean} 是否撤回
     */
    removeLastCompletedPair(tokenAddress, chain, sellTimeMs) {
        const token = this.getToken(tokenAddress, chain);
        const pairs = token && Array.isArray(token.completedPairs) ? token.completedPairs : null;
        if (!pairs || pairs.length !== 1) return false;
        const last = pairs[0];
        if (!last || typeof sellTimeMs !== 'number' || !Number.isFinite(sellTimeMs)
            || !(last.sellTime <= sellTimeMs && sellTimeMs - last.sellTime <= 300000)) return false;
        pairs.pop();
        return true;
    }

    /**
     * 记录已完成的交易对
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @param {Object} pairData - 交易对数据
     * @param {number} pairData.buyTime - 买入时间戳
     * @param {number} pairData.sellTime - 卖出时间戳
     * @param {number} pairData.returnRate - 收益率（%）
     * @param {number} pairData.pnl - 盈亏金额（BNB）
     */
    addCompletedPair(tokenAddress, chain, pairData) {
        const token = this.getToken(tokenAddress, chain);
        if (token) {
            if (!token.completedPairs) {
                token.completedPairs = [];
            }
            token.completedPairs.push({
                buyTime: pairData.buyTime,
                sellTime: pairData.sellTime,
                returnRate: pairData.returnRate,
                pnl: pairData.pnl
            });
            this.logger.debug('[TokenPool] 记录已完成交易对', {
                symbol: token.symbol,
                address: tokenAddress,
                round: token.completedPairs.length,
                returnRate: pairData.returnRate
            });
        }
    }

    /**
     * 获取代币的所有已完成交易对
     * @param {string} tokenAddress - Token address
     * @param {string} chain - Chain
     * @returns {Array} 已完成交易对列表
     */
    getCompletedPairs(tokenAddress, chain) {
        const token = this.getToken(tokenAddress, chain);
        return token && token.completedPairs ? token.completedPairs : [];
    }
}

module.exports = TokenPool;
