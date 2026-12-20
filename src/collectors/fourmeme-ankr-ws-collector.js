/**
 * FourMeme ankr WSS Collector
 *
 * 通过 ankr Advanced API WSS（标准 eth_subscribe）实时监控 four.meme BSC 内盘事件。
 * 订阅 TokenManager2 合约的全部 logs（发现 + 价格 + 毕业）+ newHeads（块时间回填）。
 *
 * 功能：
 * 1. TokenCreate  → 新代币发现：TokenPool.addToken(data_source='wss') + 回调 onTokenCreate（引擎负责落库 experiment_tokens）
 * 2. TokenPurchase/TokenSale → tick：事件 price 字段直接是成交价（BNB wei）
 *    → tick 缓冲批量落库 wss_price_ticks + TokenPool.updatePrice + FactorAggregator.processTick
 * 3. LiquidityAdded → 毕业：回调 onGraduation
 *
 * 事件口径（Phase 0 实测验证，docs/fourmeme-events.md）：
 * - 全部事件无 indexed 参数（topics 只有 topic0），业务参数全在 data
 * - TokenCreate(creator, token, requestId, name, symbol, totalSupply, launchTime, launchFee)
 *   launchTime/launchFee 实测恒 0 —— 代币年龄用事件块时间
 * - TokenPurchase/TokenSale(token, account, price, amount, cost, fee, offers, funds)
 *   price 为每 token 的 BNB 价（18 decimals wei）；fee = cost 的 1%
 *
 * 模式参考 pumpfun-wss-trader 的 pumpfun-ws-collector（去重/重连/毒 tick 二分/批量缓冲）。
 */

const WebSocket = require('ws');
const { ethers } = require('ethers');
const { ROUTER_EVENT_SUBSCRIPTION, extractRouterEventUsers } = require('./router-events.js');
const { p0BnbFromMaxRaising } = require('../market-analysis/launch-price');
const latencyTrace = require('../trading-engine/core/latency-trace');
const {
    normalizeTokenCreateBackfillConfig,
    backfillMissedTokenCreates,
} = require('./token-create-backfill.js');

// ── 事件签名（Phase 0 验证，全 data 无 indexed）──
const EVENT_SIGS = {
    TokenCreate: 'TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)',
    TokenPurchase: 'TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)',
    TokenSale: 'TokenSale(address,address,uint256,uint256,uint256,uint256,uint256,uint256)',
    LiquidityAdded: 'LiquidityAdded(address,uint256,address,uint256)',
    TradeStop: 'TradeStop(address)',
};

// topic0 → 事件名（模块加载时本地 keccak 计算，与 Phase 0 实测值一致）
const TOPIC0_MAP = new Map();
for (const [name, sig] of Object.entries(EVENT_SIGS)) {
    TOPIC0_MAP.set(ethers.id(sig), name);
}

const TRADE_DATA_TYPES = ['address', 'address', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256'];
const CREATE_DATA_TYPES = ['address', 'address', 'uint256', 'string', 'string', 'uint256', 'uint256', 'uint256'];
const LIQ_ADDED_DATA_TYPES = ['address', 'uint256', 'address', 'uint256'];
const TRADE_STOP_DATA_TYPES = ['address'];

// ── per-token tick 行环（cheat 门 memSource ②，2026-11-04）──
// 行对象与将 INSERT 的 DB 行同引用（_pushTickRow 咽喉点=sender 已定值）；环 =
// cheat 门拉数的内存源，miss 回落 DB。锚语义与 DB 路径逐位同构（pullTokenTicks）。
const RING_HEAD_LIMIT = 300;   // 出生最早段保底（满帽拼合用，永不滚出=DB head 300 同构）
const RING_TAIL_LIMIT = 3000;  // FIFO 最近段（=DB tail pullLimit 同构）
const RING_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 惰性清扫节流（挂 push，零 timer）
const RING_IDLE_MAX_MS = 60 * 60 * 1000;      // 无新 tick 超时清环（T253 D4：10min→60min——门层改纯内存取数后无 DB 兜底，断流复活的票须保全史；现行腿最大龄界 20min 的 3 倍；被清过环又复活的票=残缺环→门层按历史不完整拒）

// BSC PancakeSwap V2 Router（BNB/USD 换算：WBNB→USDT getAmountsOut）
const PANCAKE_V2_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';
const WBNB_BSC = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const USDT_BSC = '0x55d398326f99059fF775485246999027B3197955'; // BSC 上 18 decimals
const ROUTER_ABI = ['function getAmountsOut(uint amountIn, address[] path) view returns (uint[] amounts)'];

// ── four.meme ERC20 quote 盘换算（2026-12-03 44 BNCB→44 BNB 案）──
// TokenManager2 支持 ERC20 quote 盘：quote=0x0 为 BNB 盘（事件 price/amount/cost 是 BNB），
// quote=非零为 ERC20 quote 盘（事件 price/amount/cost 是 quote 币单位）。TokenCreate 事件
// 不含 quote，盘型必须经 TokenManagerHelper3.getTokenInfo 按需查；quote 盘 tick 须 quote→BNB
// 换算后再落库（对齐 flap collector 三级源 + 多跳源④，见 [[fourmeme-quote-pool-semantics]]）。
const TOKEN_MANAGER_HELPER3 = '0xF251F83e40a78868FcfA3FA4599Dad6494E46034'; // live trader 同源
const HELPER_GET_TOKEN_INFO_ABI = [
    'function getTokenInfo(address token) view returns (uint256 version, address tokenManager, address quote, uint256 lastPrice, uint256 tradingFeeRate, uint256 minTradingFee, uint256 launchTime, uint256 offers, uint256 maxOffers, uint256 funds, uint256 maxFunds, bool liquidityAdded)',
];
// TokenManager2 _tokenInfos：逐票 curve 参数（maxRaising=发行价反解原料，P₀=maxRaising×3.1888e-10）。
// 与 live 交易器 FourMemeDirectTrader 同 ABI；maxRaising 创建后不变 → 任何时刻读=历史真值。
const TM2_TOKEN_INFOS_ABI = [
    'function _tokenInfos(address) view returns (address base, address quote, uint256 template, uint256 totalSupply, uint256 maxOffers, uint256 maxRaising, uint256 launchTime, uint256 offers, uint256 funds, uint256 lastPrice, uint256 K, uint256 T, uint256 status)',
];
const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';
// PancakeSwap V2/V3 汇率源（复制自 flap collector，机制层同款；见 [[flap-usd-bnb-denomination]]）
const PCS_V2_FACTORY = '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73';
const FACTORY_ABI = ['function getPair(address,address) view returns (address)'];
const PAIR_ABI = [
    'function getReserves() view returns (uint112,uint112,uint32)',
    'function token0() view returns (address)',
];
const PCS_V3_FACTORY = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
const V3_FEE_TIERS = [100, 500, 2500, 10000];
const V3_FACTORY_ABI = ['function getPool(address,address,uint24) view returns (address)'];
const V3_POOL_ABI = [
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
    'function liquidity() view returns (uint128)',
    'function token0() view returns (address)',
];
const ERC20_DECIMALS_ABI = ['function decimals() view returns (uint8)'];

// logs 事件可能先于对应 newHeads 到达：未知块时间的 log 进 pending 队列，
// 由后续 head 回填；超过 15s 仍无 head 的走 RPC eth_getBlockByNumber 兜底
const PENDING_LOG_MAX_WAIT_MS = 300; // LAT-4：等 head 宽限（原 15000ms）；超宽限后由定时器/新 log 触发 RPC 查块时间（不改 block_time 语义）
const BLOCK_TIME_CACHE_SIZE = 600; // BSC ~0.75s/块 → 覆盖 ~7.5 分钟

function lowerAddr(a) {
    return (a || '').toLowerCase();
}

class FourMemeAnkrWsCollector {
    /**
     * @param {Object} config - 全局配置（读取 config.fourmemeWs 段）
     * @param {Object} logger - 引擎 logger（info/warn/error/debug）
     * @param {Object} tokenPool - TokenPool 实例
     * @param {Object|null} factorAggregator - FourMemeFactorAggregator 实例
     * @param {Object} callbacks - { onTokenCreate(info), onTick(tick), onGraduation(info) } 均可选
     * @param {Object|null} senderResolver - SenderResolver 实例（watcher 共享传入；null=不解析
     *        sender_address，行为与旧版完全一致——实验进程不跑 collector，dry-run 脚本传 null）
     */
    constructor(config, logger, tokenPool = null, factorAggregator = null, callbacks = {}, senderResolver = null) {
        this.config = config.fourmemeWs || {};
        this.logger = logger;
        this.tokenPool = tokenPool;
        this._factorAggregator = factorAggregator;
        this._callbacks = callbacks || {};
        this._senderResolver = senderResolver;
        // dry-run：显式丢缓冲不写库（脚本真实流验证用；watcher/实验模式缺省写库，experiment_id 为 null）
        this._dryRun = this.config.dryRun === true;

        const contracts = this.config.contracts || {};
        this._tokenManagerV2 = lowerAddr(contracts.tokenManagerV2);
        this._tokenManagerV1 = lowerAddr(contracts.tokenManagerV1);
        this._subscribeV1 = this.config.subscribeV1 === true;

        // WSS 端点：env 优先
        this._wsUrl = this.config.endpointFrom === 'env'
            ? (process.env.ANKR_WS_URL || (process.env.ANKR_API_KEY ? `wss://rpc.ankr.com/bsc/ws/${process.env.ANKR_API_KEY}` : null))
            : this.config.endpoint || null;

        this._pingIntervalMs = this.config.pingIntervalMs || 10000;
        this._reconnectMinDelay = this.config.reconnect?.minDelayMs || 2000;
        this._reconnectMaxDelay = this.config.reconnect?.maxDelayMs || 60000;
        this._tickBufferCfg = this.config.tickBuffer || {};
        this._tickFlushIntervalMs = this._tickBufferCfg.flushIntervalMs || 2000;
        this._tickFlushThreshold = this._tickBufferCfg.flushThreshold || 100;
        this._tickBatchSize = this._tickBufferCfg.batchSize || 500;
        // 水位监控（绝不丢行）：超阈告警节流 + 回落恢复 info；默认 10 万行 / 10min 重告
        this._tickAlertThresholdRows = this._tickBufferCfg.alertThresholdRows ?? 100_000;
        this._tickAlertReAlertMs = this._tickBufferCfg.alertReAlertMs ?? 600_000;
        this._bnbUsdRefreshMs = this.config.bnbUsd?.refreshMs || 60000;

        // 小额 tick 过滤：低于阈值的交易仍落表但不参与因子计算（尘价污染防护）
        this._minTickBnb = this.config.minTickBnb ?? 0.001;

        this._ws = null;
        this._logSubId = null;
        this._headSubId = null;
        this._rpcId = 100; // eth_getBlockByNumber 等请求 id；订阅请求用 1/2
        this._blockTimeRequests = new Map(); // rpcId → blockNumber
        // CD378 通用 WSS 请求通道（resolver eth_getTransactionByHash 主路径）：
        // rpcId → { resolve, reject, timer }；断连/超时 reject 全表（Promise 化必须，
        // 现有 blockTime fire-and-forget 先例不处理 in-flight）
        this._rpcPending = new Map();

        this._reconnectDelay = this._reconnectMinDelay;
        this._reconnectTimer = null;
        this._pingTimer = null;
        this._heartbeatTimer = null;

        // 块时间缓存：blockNumber → 秒级时间戳
        this._blockTimes = new Map();
        // 未知块时间的待处理 log
        this._pendingLogs = [];
        // LAT 埋点：log 到达（_handleLog）时刻表（key=txHash:logIndex）与最近 head 到达时刻
        this._logArrivals = new Map();
        this._lastHeadAt = null;
        this._pendingFallbackTimer = null;

        // GMGN 路由事件订阅 subId（sender 回查加速 0b；resolver 存在且开关开才订阅）
        this._routerEventSubId = null;

        // 去重：(txHash, logIndex) —— 同 tx 可有多条同类型事件（聚合交易）
        this._processedTickKeys = new Set();

        this._tickBuffer = [];
        this._tickFlushTimer = null;
        this._flushInProgress = false;
        this._tickBufferHighWatermark = false; // 当前处于高水位告警态（回落一次性恢复）
        this._tickLastAlertAt = 0;

        // per-token tick 行环（cheat 门 memSource ②）：token → { head, tail, total, lastPushAt }
        this._tokenRing = new Map();
        this._ringLastSweepAt = 0;

        this._supabase = null;
        // TokenCreate 启动回填（T426）：首次 logs 订阅确认后按 DB 水位回放停机空窗事件，
        // 只补 wss_events 持久行（不注册 pool/FA、不播种行环）
        this._tokenCreateBackfillCfg = normalizeTokenCreateBackfillConfig(this.config.tokenCreateBackfill);
        this._tokenCreateBackfilled = false;

        this._bnbUsd = 0;
        this._bnbUsdTimer = null;
        this._routerContract = null;

        // quote 盘换算状态（2026-12-03）：token → quote 币地址（quote=0x0 也缓存=BNB 盘终态；
        // 永久缓存，quote 终态定终身）。查询/换算 provider 与 PCS 合约惰性建（_ensurePcsContracts）
        this._tokenQuote = new Map();
        this._tokenQuoteInflight = new Map(); // token → Promise（同 token 并发共享，注册序即完成序）
        this._tokenCreateBlock = new Map();   // token → 创建块号（C：盘型按创建块归档查询，确定性无竞态）
        this._quoteRates = new Map();         // quote → {rate, fetchedAtMs, negative}
        this._quoteRateInflight = new Map();  // quote → Promise（同 quote 的 tick 序列保序）
        this._quoteDecimalsCache = new Map(); // quote → decimals
        this._pcsProvider = null;
        this._pcsFactoryContract = null;      // 惰性（首次换算时建）
        this._pcsV3FactoryContract = null;    // 惰性（V2 miss 时 V3 fallback 用）
        this._helperProvider = null;          // 惰性（盘型查询独立走 Ankr HTTP 归档，与 WSS 同源）
        this._helperContract = null;          // 惰性（首次查 quote 时建）
        this._pcsRouterContract = null;       // 惰性（多跳源④ quote→WBNB）
        const qrCfg = this.config.quoteRate || {};
        this._quoteRateTtlMs = qrCfg.ttlMs ?? 30000;
        this._quoteRateStaleMaxMs = qrCfg.staleMaxMs ?? 300000;
        this._quoteRateNegTtlMs = qrCfg.negTtlMs ?? 60000;
        // V2 灰尘池防线（T111 同款）：WBNB 侧储备 < 该值（BNB）= 残池挂价不可信，降级 V3
        this._v2MinWbnbReserve = qrCfg.v2MinWbnbReserve ?? 0.01;
        // A：盘型创建块竞态短时重试（RPC/归档尚未见刚创建的 token 时，等待后重查，首笔 tick 不丢）
        this._quoteRetryDelayMs = qrCfg.retryDelayMs ?? 1000;
        this._quoteRetryMaxAttempts = qrCfg.retryMaxAttempts ?? 3;

        this._experimentId = null;

        this.stats = {
            startTime: null,
            lastMessageAt: null,
            headsReceived: 0,
            logsReceived: 0,
            wssRpcRequests: 0,  // CD378 通用请求通道发起次数（resolver WSS 单笔主体）
            wssRpcErrors: 0,    // CD378 通用请求通道失败次数（error 帧/超时/断连 reject）
            createDecoded: 0,
            purchaseDecoded: 0,
            saleDecoded: 0,
            liquidityAdded: 0,
            tradeStop: 0,
            unknownEvents: 0,
            decodeFailed: 0,
            duplicateTicks: 0,
            tokensAddedToPool: 0,
            poolUpdates: 0,
            pendingLogsResolved: 0,
            pendingLogsFallbackRpc: 0,
            // LAT 埋点（纯进程统计）：pending log 等 head 时长 / quote 查询等待时长
            pendingWaitCount: 0,
            pendingWaitMsSum: 0,
            pendingWaitMsMax: 0,
            tokenQuoteAwaitCount: 0,
            tokenQuoteAwaitMsSum: 0,
            tokenQuoteAwaitMsMax: 0,
            ticksBuffered: 0,
            ticksWritten: 0,
            ticksFlushFailed: 0,
            tickBufferHighWatermarkPeak: 0,
            tickBufferHighWatermarkAlerts: 0,
            bnbUsdUpdates: 0,
            quoteTokenQueried: 0,      // getTokenInfo 成功查得盘型的 token 数（含 0x0=BNB 盘）
            quoteTokenQueryFailed: 0,   // getTokenInfo eth_call 失败（RPC 故障，tick 跳过）
            quoteTokenQueryRetried: 0,  // getTokenInfo 竞态/瞬时失败后短时重试次数（A）
            quoteTokenNotVisible: 0,    // getTokenInfo 返回全零结构（tokenManager=0x0）=创建块竞态 RPC 尚不可见，tick 跳过
            quoteConverted: 0,          // quote 盘 tick 成功换算成 BNB
            quoteRateUnavailable: 0,    // 换算汇率不可得（三级源+多跳全 miss / 负缓存期内）
            nonBnbQuoteSkipped: 0,      // 盘型未知或汇率不可得被跳过的 tick（宁漏不污染）
            reconnects: 0,
            routerEvents: 0,
            routerEventUsers: 0,
            ringTokens: 0,        // 行环当前 token 数（memSource ②）
            ringSwept: 0,         // 惰性清扫清除的断流票环数（累计）
            ringPartialPulls: 0,  // T253 D4：残缺环被拉数次数（断流复活/未播种票——门层按历史不完整拒）
        };
    }

    setExperimentId(experimentId) {
        this._experimentId = experimentId;
    }

    getLastMessageAt() {
        return this.stats.lastMessageAt;
    }

    getBnbUsd() {
        return this._bnbUsd;
    }

    // ═══════════════ 生命周期 ═══════════════

    start() {
        if (!this._wsUrl) {
            throw new Error('[FourMemeAnkrWsCollector] 缺少 ankr WSS 端点（config/.env ANKR_WS_URL 或 ANKR_API_KEY）');
        }
        this.stats.startTime = Date.now();
        this._connect();

        this._tickFlushTimer = setInterval(() => {
            this._flushTickBuffer();
        }, this._tickFlushIntervalMs);

        this._fetchBnbUsd();
        this._bnbUsdTimer = setInterval(() => this._fetchBnbUsd(), this._bnbUsdRefreshMs);

        this._startHeartbeat();
        this.logger.info('', 'FourMemeAnkrWsCollector', `已启动：TokenManager2=${this._tokenManagerV2} 订阅V1=${this._subscribeV1}`);
    }

    async stop() {
        // CD378：残余通用请求 in-flight reject（stop 不走 _scheduleReconnect——
        // listeners 已摘无 close 路径，不 reject=timer 挂到 8s 超时阻进程退出）
        if (this._rpcPending.size > 0) {
            this.stats.wssRpcErrors += this._rpcPending.size;
            for (const entry of this._rpcPending.values()) {
                clearTimeout(entry.timer);
                entry.reject(new Error('wss_stopped'));
            }
            this._rpcPending.clear();
        }
        if (this._ws) {
            this._ws.removeAllListeners();
            // CONNECTING 态 close() 会 emit 'error'（监听器已摘 → 未捕获崩进程），改 terminate
            if (this._ws.readyState === WebSocket.CONNECTING) {
                this._ws.terminate();
            } else {
                this._ws.close();
            }
            this._ws = null;
        }
        for (const t of [this._pingTimer, this._heartbeatTimer, this._tickFlushTimer, this._bnbUsdTimer, this._reconnectTimer, this._pendingFallbackTimer]) {
            if (t) { clearInterval(t); clearTimeout(t); }
        }
        this._pingTimer = this._heartbeatTimer = this._tickFlushTimer = this._bnbUsdTimer = this._reconnectTimer = null;

        await this._flushTickBuffer(); // 关闭前把缓冲写完
        this._tokenRing.clear(); // 行环随进程态清空（cheat 门 mem 源 miss 回落 DB）
        this.logger.info('', 'FourMemeAnkrWsCollector', '已停止', this.stats);
    }

    // ═══════════════ WSS 连接与订阅 ═══════════════

    _connect() {
        this.logger.info('', 'FourMemeAnkrWsCollector',
            `连接 ankr WSS: ${this._wsUrl.replace(/\/ws\/[^/?]+/, '/ws/***')}`);

        this._ws = new WebSocket(this._wsUrl);

        this._ws.on('open', () => {
            this.logger.info('', 'FourMemeAnkrWsCollector', 'WSS 已连接，发送订阅请求');
            this._send({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['newHeads'] });

            const logAddresses = this._subscribeV1 && this._tokenManagerV1
                ? [this._tokenManagerV2, this._tokenManagerV1]
                : [this._tokenManagerV2];
            // topic0 白名单：ANKR WSS 按推送消息计费，全量 logs 中 unknown 事件占 ~42%
            // （stats.unknownEvents 实测）纯浪费——服务端只推 TOPIC0_MAP 内的事件。
            // 客户端行为零变化（unknown 本来就只计数丢弃）；取舍=合约升级新事件类型
            // 不再可发现（unknownTopic0 计数归零），需人工诊断时临时去 topics 重订阅一天
            this._send({ jsonrpc: '2.0', id: 2, method: 'eth_subscribe', params: ['logs', { address: logAddresses, topics: [Array.from(TOPIC0_MAP.keys())] }] });

            // GMGN 路由事件订阅（sender 回查加速 0b）：Swap/FeeCollected topics 带
            // indexed 用户 EOA → resolver 内存映射 txHash→user（GMGN 行 sender 零 RPC
            // 定值；miss 不等待走块预取 join——事件晚于 trade 事件几十 ms 到达）
            if (this._senderResolver && this._senderResolver.routerEventMapEnabled) {
                this._routerEventSubId = null;
                this._send({ jsonrpc: '2.0', id: 3, method: 'eth_subscribe', params: ['logs', ROUTER_EVENT_SUBSCRIPTION] });
            }

            // CD378 sender 解析主路径：WSS 单笔查询通道挂入（重连再 open 天然重挂=
            // 清零 resolver 侧冷却；both 实验双 collector last-writer-wins）
            if (this._senderResolver && typeof this._senderResolver.attachWss === 'function') {
                this._senderResolver.attachWss(this._rpcRequest.bind(this));
            }

            this._pingTimer = setInterval(() => {
                if (this._ws && this._ws.readyState === WebSocket.OPEN) {
                    this._ws.ping();
                }
            }, this._pingIntervalMs);
        });

        this._ws.on('message', (data) => {
            try {
                this._onMessage(data);
            } catch (err) {
                this.stats.decodeFailed++;
                this.logger.error('', 'FourMemeAnkrWsCollector', `消息处理异常: ${err.message}`);
            }
        });

        this._ws.on('error', (err) => {
            this.logger.error('', 'FourMemeAnkrWsCollector', `WSS 错误: ${err.message}`);
        });

        this._ws.on('close', (code, reason) => {
            this.logger.warn('', 'FourMemeAnkrWsCollector', `WSS 关闭: ${code} ${reason?.toString() || ''}`);
            this._scheduleReconnect();
        });
    }

    _send(payload) {
        if (this._ws && this._ws.readyState === WebSocket.OPEN) {
            this._ws.send(JSON.stringify(payload));
        }
    }

    /**
     * CD378 通用 WSS 请求通道：同连接 JSON-RPC 请求/应答（Promise 化）。
     * resolver 挂入（'open' → senderResolver.attachWss(this._rpcRequest.bind(this))）
     * 作 sender 解析主路径 eth_getTransactionByHash——ankr 是刚推这条 log 的节点必
     * 已持有该 tx，实测 104ms 极稳（dataseed HTTP 往返几百 ms + lag 行 3s 重试尾巴）。
     * id 复用 _rpcId++ 发号器（与 blockTime 兜底共享，分派仲裁见 _onMessage）；
     * 非 OPEN / 超时 / error 帧 / 断连（_scheduleReconnect reject 全表）均 reject。
     */
    _rpcRequest(method, params, timeoutMs = 8000) {
        return new Promise((resolve, reject) => {
            if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
                this.stats.wssRpcErrors++;
                reject(new Error('wss_not_open'));
                return;
            }
            const id = this._rpcId++;
            const entry = { resolve, reject, timer: null };
            entry.timer = setTimeout(() => {
                this._rpcPending.delete(id);
                this.stats.wssRpcErrors++;
                entry.reject(new Error(`wss_rpc_timeout: ${method}`));
            }, timeoutMs);
            this._rpcPending.set(id, entry);
            this.stats.wssRpcRequests++;
            this._send({ jsonrpc: '2.0', id, method, params });
        });
    }

    _onMessage(data) {
        let msg;
        try {
            msg = JSON.parse(data.toString());
        } catch {
            this.stats.decodeFailed++;
            return;
        }
        this.stats.lastMessageAt = Date.now();

        // 订阅确认帧
        if (msg.id !== undefined && msg.result !== undefined && typeof msg.result === 'string') {
            if (msg.id === 1) this._headSubId = msg.result;
            if (msg.id === 2) {
                this._logSubId = msg.result;
                if (!this._tokenCreateBackfilled) {
                    this._tokenCreateBackfilled = true;
                    this._scheduleTokenCreateBackfill();
                }
            }
            if (msg.id === 3) this._routerEventSubId = msg.result;
            if (msg.id === 1 || msg.id === 2 || msg.id === 3) {
                this.logger.info('', 'FourMemeAnkrWsCollector', `订阅确认 id=${msg.id} subId=${msg.result}`);
            }
            return;
        }

        // RPC 响应（eth_getBlockByNumber 兜底 + CD378 通用请求通道）——
        // 分派仲裁：旧表 blockTime 优先（fire-and-forget 先例不动），miss 走 _rpcPending
        if (msg.id !== undefined && msg.id >= 100) {
            if (this._blockTimeRequests.has(msg.id)) {
                this._onBlockTimeResponse(msg);
                return;
            }
            const entry = this._rpcPending.get(msg.id);
            if (entry) {
                this._rpcPending.delete(msg.id);
                clearTimeout(entry.timer);
                if (msg.error) {
                    this.stats.wssRpcErrors++;
                    entry.reject(new Error(`wss_rpc_error: ${JSON.stringify(msg.error).slice(0, 200)}`));
                } else {
                    entry.resolve(msg);
                }
            }
            return;
        }

        if (msg.method === 'eth_subscription' && msg.params) {
            if (msg.params.subscription === this._headSubId) {
                this._handleHead(msg.params.result);
            } else if (msg.params.subscription === this._logSubId) {
                this._handleLog(msg.params.result);
            } else if (this._routerEventSubId && msg.params.subscription === this._routerEventSubId) {
                this._handleRouterEvent(msg.params.result);
            }
            return;
        }

        if (msg.error) {
            this.logger.warn('', 'FourMemeAnkrWsCollector', `RPC 错误帧: ${JSON.stringify(msg.error).slice(0, 200)}`);
        }
    }

    // ═══════════════ GMGN 路由事件 → sender 映射（阶段 0b） ═══════════════

    /**
     * 只写 resolver 内存映射（txHash→user EOA），零业务副作用。
     * 消费点=resolver `_processItem` 最前（命中零 RPC 定值）；miss 不等待——
     * 同 tx 内路由事件 logIndex 晚于 trade 事件几十 ms 到达，等不起也不必等，
     * 直接走块预取 join 兜底（互补不互斥）。
     */
    _handleRouterEvent(log) {
        this.stats.routerEvents++;
        const extracted = extractRouterEventUsers(log);
        if (!extracted) return;
        this.stats.routerEventUsers += extracted.users.length;
        for (const user of extracted.users) {
            this._senderResolver.setRouterEventUser(extracted.txHash, user);
        }
    }

    // ═══════════════ newHeads：块时间缓存 + pending log 回填 ═══════════════

    _handleHead(head) {
        this.stats.headsReceived++;
        this._lastHeadAt = Date.now();
        const blockNumber = parseInt(head.number, 16);
        const ts = parseInt(head.timestamp, 16);
        if (Number.isNaN(blockNumber) || Number.isNaN(ts)) return;

        this._blockTimes.set(blockNumber, ts);
        if (this._blockTimes.size > BLOCK_TIME_CACHE_SIZE) {
            const keys = [...this._blockTimes.keys()].sort((a, b) => a - b);
            for (const k of keys.slice(0, keys.length - BLOCK_TIME_CACHE_SIZE)) {
                this._blockTimes.delete(k);
            }
        }

        // 回填 pending logs
        if (this._pendingLogs.length > 0) {
            const remain = [];
            for (const item of this._pendingLogs) {
                if (this._blockTimes.has(item.blockNumber)) {
                    this.stats.pendingLogsResolved++;
                    this._recordPendingWait(item);
                    this._processLog(item.logEntry, this._blockTimes.get(item.blockNumber)).catch((err) => {
                        this.logger.error('', 'FourMemeAnkrWsCollector', `pending log 回放处理异常: ${err.message}`);
                    });
                } else {
                    remain.push(item);
                }
            }
            this._pendingLogs = remain;
            this._maybeFallbackPendingBlocks();
        }
    }

    /** LAT-4：pending 队列非空时按宽限定时检查（不依赖后续流量；空队列/断连不排） */
    _schedulePendingFallback() {
        if (this._pendingFallbackTimer || this._pendingLogs.length === 0) return;
        this._pendingFallbackTimer = setTimeout(() => {
            this._pendingFallbackTimer = null;
            this._maybeFallbackPendingBlocks();
            if (this._pendingLogs.length > 0 && this._ws && this._ws.readyState === 1) {
                this._schedulePendingFallback();
            }
        }, PENDING_LOG_MAX_WAIT_MS);
        if (this._pendingFallbackTimer.unref) this._pendingFallbackTimer.unref();
    }

    /** pending 超时的 log 用 RPC eth_getBlockByNumber 主动查块时间 */
    _maybeFallbackPendingBlocks() {
        const now = Date.now();
        for (const item of this._pendingLogs) {
            if (now - item.receivedAt < PENDING_LOG_MAX_WAIT_MS) continue;
            if (item.rpcRequested) continue;
            item.rpcRequested = true;
            this.stats.pendingLogsFallbackRpc++;
            const rpcId = this._rpcId++;
            this._blockTimeRequests.set(rpcId, item.blockNumber);
            this._send({
                jsonrpc: '2.0', id: rpcId, method: 'eth_getBlockByNumber',
                params: [`0x${item.blockNumber.toString(16)}`, false],
            });
        }
    }

    _onBlockTimeResponse(msg) {
        const blockNumber = this._blockTimeRequests.get(msg.id);
        this._blockTimeRequests.delete(msg.id);
        if (blockNumber === undefined) return;
        const ts = msg.result?.timestamp ? parseInt(msg.result.timestamp, 16) : NaN;
        if (Number.isNaN(ts)) return;

        this._blockTimes.set(blockNumber, ts);
        const remain = [];
        for (const item of this._pendingLogs) {
            if (this._blockTimes.has(item.blockNumber)) {
                this.stats.pendingLogsResolved++;
                this._recordPendingWait(item);
                this._processLog(item.logEntry, this._blockTimes.get(item.blockNumber));
            } else {
                remain.push(item);
            }
        }
        this._pendingLogs = remain;
    }

    // ═══════════════ logs：事件解码与分发 ═══════════════

    /** LAT：pending log 等块时间的等待时长（receivedAt → 解析出块时间）。 */
    _recordPendingWait(item) {
        if (!item || !Number.isFinite(item.receivedAt)) return;
        const ms = Math.max(0, Date.now() - item.receivedAt);
        this.stats.pendingWaitCount++;
        this.stats.pendingWaitMsSum += ms;
        if (ms > this.stats.pendingWaitMsMax) this.stats.pendingWaitMsMax = ms;
    }

    _logArrivalKey(logEntry) {
        const h = logEntry && logEntry.transactionHash;
        const li = logEntry && logEntry.logIndex != null ? parseInt(logEntry.logIndex, 16) : null;
        if (!h || li == null || Number.isNaN(li)) return null;
        return `${String(h).toLowerCase()}:${li}`;
    }

    _takeLogArrival(logEntry) {
        const key = this._logArrivalKey(logEntry);
        if (!key) return null;
        const at = this._logArrivals.get(key);
        if (at !== undefined) this._logArrivals.delete(key);
        return at !== undefined ? at : null;
    }

    _handleLog(logEntry) {
        this.stats.logsReceived++;
        const topic0 = (logEntry.topics && logEntry.topics[0]) || null;
        const eventName = topic0 ? TOPIC0_MAP.get(topic0) : null;
        if (!eventName) {
            this.stats.unknownEvents++;
            return; // 未知伴随事件（Phase 0 已确认存在，安全忽略并计数）
        }

        const blockNumber = logEntry.blockNumber != null ? parseInt(logEntry.blockNumber, 16) : null;
        const arrivalKey = blockNumber != null ? this._logArrivalKey(logEntry) : null;
        if (arrivalKey) {
            this._logArrivals.set(arrivalKey, Date.now());
            if (this._logArrivals.size > 50000) {
                // 防未知路径残留（正常每条 log 只在 _processLog 取走一次）
                const keys = [...this._logArrivals.keys()];
                for (let i = 0; i < keys.length - 25000; i++) this._logArrivals.delete(keys[i]);
            }
        }
        if (blockNumber == null) {
            this.stats.decodeFailed++;
            return;
        }

        const blockTimeSec = this._blockTimes.get(blockNumber);
        if (blockTimeSec === undefined) {
            // 块时间未知：进 pending 队列等 head 回填
            this._pendingLogs.push({ logEntry, blockNumber, receivedAt: Date.now() });
            if (this._pendingLogs.length > 2000) {
                this._pendingLogs.splice(0, this._pendingLogs.length - 2000);
            }
            this._maybeFallbackPendingBlocks();
            this._schedulePendingFallback();
            return;
        }
        this._processLog(logEntry, blockTimeSec).catch((err) => {
            // _processLog 内部全 catch；此为防御层（async 换算段的 unhandled rejection 兜底）
            this.logger.error('', 'FourMemeAnkrWsCollector', `log 处理异常: ${err.message}`);
        });
    }

    async _processLog(logEntry, blockTimeSec) {
        const eventName = TOPIC0_MAP.get(logEntry.topics[0]);
        if (!eventName) return;
        const wsLogAt = this._takeLogArrival(logEntry);
        const data = logEntry.data || '0x';
        const blockNumber = parseInt(logEntry.blockNumber, 16);
        const blockTimeMs = blockTimeSec * 1000;

        try {
            if (eventName === 'TokenCreate') {
                this.stats.createDecoded++;
                this._handleTokenCreate(this._parseTokenCreateInfo(data, blockNumber, blockTimeMs, logEntry.transactionHash));
                return;
            }

            if (eventName === 'TokenPurchase' || eventName === 'TokenSale') {
                const d = ethers.AbiCoder.defaultAbiCoder().decode(TRADE_DATA_TYPES, data);
                if (eventName === 'TokenPurchase') this.stats.purchaseDecoded++;
                else this.stats.saleDecoded++;

                const token = lowerAddr(d[0]);
                let priceBnb = Number(ethers.formatEther(d[2]));
                const tokenAmount = Number(ethers.formatEther(d[3]));
                let bnbAmount = Number(ethers.formatEther(d[4]));
                let fundsBnb = Number(ethers.formatEther(d[7]));

                // ERC20 quote 盘换算（2026-12-03 44 BNCB→44 BNB 案）：盘型未知（eth_call 失败）或
                // 汇率不可得 → 跳过该 tick（宁漏不污染 price_bnb/bnb_amount 口径）
                let quoteToken = null;
                const quote = await this._getTokenQuote(token);
                if (quote == null) {
                    this.stats.nonBnbQuoteSkipped++;
                    return;
                }
                if (quote !== ZERO_ADDRESS) {
                    const conv = await this._getQuoteConversion(quote);
                    if (!conv) {
                        this.stats.quoteRateUnavailable++;
                        this.stats.nonBnbQuoteSkipped++;
                        return;
                    }
                    priceBnb *= conv.rate;
                    bnbAmount *= conv.rate;
                    fundsBnb *= conv.rate;
                    quoteToken = quote;
                    this.stats.quoteConverted++;
                }

                const tickKey = `${logEntry.transactionHash}-${parseInt(logEntry.logIndex, 16)}`;
                if (this._processedTickKeys.has(tickKey)) {
                    this.stats.duplicateTicks++;
                    return;
                }
                this._processedTickKeys.add(tickKey);
                if (this._processedTickKeys.size > 200000) {
                    const entries = [...this._processedTickKeys];
                    this._processedTickKeys = new Set(entries.slice(entries.length / 2));
                }

                this._emitTick({
                    token,
                    tradeType: eventName === 'TokenPurchase' ? 'buy' : 'sell',
                    trader: lowerAddr(d[1]),
                    priceBnb,
                    tokenAmount,
                    bnbAmount,
                    offers: Number(ethers.formatEther(d[6])),
                    fundsBnb,
                    quoteToken,
                    blockNumber,
                    blockTimeMs,
                    txHash: logEntry.transactionHash,
                    logIndex: parseInt(logEntry.logIndex, 16),
                    wsLogAt,
                });
                return;
            }

            if (eventName === 'LiquidityAdded') {
                const d = ethers.AbiCoder.defaultAbiCoder().decode(LIQ_ADDED_DATA_TYPES, data);
                this.stats.liquidityAdded++;
                // ⚠ Phase 0 未观察到样本，签名来自官方文档；上线后自然验证
                // ERC20 quote 盘毕业：funds（d[3]）是 quote 币金额，换算成 BNB；不可得 → null（诚实语义）
                const gradToken = lowerAddr(d[0]);
                const quote = lowerAddr(d[2]); // 事件自带 quote（address(0)=BNB 计价）
                let fundsBnb = Number(ethers.formatEther(d[3]));
                let quoteToken = null;
                if (quote !== ZERO_ADDRESS) {
                    quoteToken = quote;
                    const conv = await this._getQuoteConversion(quote);
                    if (conv) {
                        fundsBnb *= conv.rate;
                        this.stats.quoteConverted++;
                    } else {
                        fundsBnb = null;
                        this.stats.quoteRateUnavailable++;
                    }
                }
                const fundsDesc = fundsBnb != null
                    ? `${fundsBnb.toFixed(6)} BNB`
                    : `${ethers.formatEther(d[3])} ${quoteToken}(未换算)`;
                this.logger.info('', 'FourMemeAnkrWsCollector',
                    `毕业事件: token=${gradToken} funds=${fundsDesc} tx=${logEntry.transactionHash}`);
                if (this._callbacks.onGraduation) {
                    this._callbacks.onGraduation({
                        token: gradToken,
                        offers: Number(ethers.formatEther(d[1])),
                        quote,
                        fundsBnb,
                        blockNumber,
                        blockTimeMs,
                        txHash: logEntry.transactionHash,
                    });
                }
                return;
            }

            if (eventName === 'TradeStop') {
                this.stats.tradeStop++;
                const d = ethers.AbiCoder.defaultAbiCoder().decode(TRADE_STOP_DATA_TYPES, data);
                this.logger.info('', 'FourMemeAnkrWsCollector', `交易停止: token=${lowerAddr(d[0])} tx=${logEntry.transactionHash}`);
                return;
            }
        } catch (err) {
            this.stats.decodeFailed++;
            this.logger.error('', 'FourMemeAnkrWsCollector',
                `[${eventName}] 解码失败: ${err.message} tx=${logEntry.transactionHash}`);
        }
    }

    // ═══════════════ TokenCreate：发现 ═══════════════

    /** TokenCreate data → info（实时订阅与启动回填共用同一形状） */
    _parseTokenCreateInfo(data, blockNumber, blockTimeMs, txHash) {
        const d = ethers.AbiCoder.defaultAbiCoder().decode(CREATE_DATA_TYPES, data);
        return {
            creator: lowerAddr(d[0]),
            token: lowerAddr(d[1]),
            requestId: d[2].toString(),
            name: d[3],
            symbol: d[4],
            totalSupply: Number(ethers.formatEther(d[5])), // 18 decimals → UI 数量
            // d[6]=launchTime 恒 0，d[7]=launchFee 恒 0（Phase 0 实测，不用）
            blockNumber,
            blockTimeMs,
            txHash,
        };
    }

    /** TokenCreate 启动回填（T426）：首次 logs 订阅确认触发一次，失败只 warn 不阻断实时流 */
    _scheduleTokenCreateBackfill() {
        if (this._dryRun || !this._tokenCreateBackfillCfg.enabled) return;
        if (!this._callbacks || typeof this._callbacks.onBackfillTokenCreate !== 'function') return;
        this._backfillMissedTokenCreates().catch((err) => {
            this.logger.warn('', 'FourMemeAnkrWsCollector',
                `TokenCreate 启动回填失败（不影响实时采集）: ${err.message}`);
        });
    }

    _resolveTokenCreateBackfillRpcUrl() {
        if (this._tokenCreateBackfillCfg.rpcUrl) return this._tokenCreateBackfillCfg.rpcUrl;
        const ankr = this._resolveAnkrHttpUrl();
        if (ankr) return ankr;
        const { BlockchainConfig } = require('../utils/BlockchainConfig');
        return BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl;
    }

    /** 回填 provider 工厂（单测打桩点）：batchMaxCount=1 避开 getLogs batch 限流 */
    _makeTokenCreateBackfillProvider(rpcUrl) {
        return new ethers.JsonRpcProvider(rpcUrl, 56, { batchMaxCount: 1 });
    }

    async _backfillMissedTokenCreates() {
        if (this._dryRun) return { skipped: 'dry_run' };
        if (!this._tokenCreateBackfillCfg.enabled) return { skipped: 'disabled' };
        if (!this._callbacks || typeof this._callbacks.onBackfillTokenCreate !== 'function') return { skipped: 'no_callback' };
        const rpcUrl = this._resolveTokenCreateBackfillRpcUrl();
        const provider = this._makeTokenCreateBackfillProvider(rpcUrl);
        let supabase = this._supabase;
        if (!supabase) {
            const { dbManager } = require('../services/dbManager');
            supabase = dbManager.getClient();
        }
        const addresses = [this._tokenManagerV2];
        if (this._subscribeV1 && this._tokenManagerV1) addresses.push(this._tokenManagerV1);
        return await backfillMissedTokenCreates({
            platform: 'fourmeme',
            moduleName: 'FourMemeAnkrWsCollector',
            addresses,
            topic0: ethers.id(EVENT_SIGS.TokenCreate),
            decodeLog: (logLike, blockTimeMs) => this._parseTokenCreateInfo(
                logLike.data || '0x', parseInt(logLike.blockNumber, 16), blockTimeMs, logLike.transactionHash),
            callbacks: this._callbacks,
            logger: this.logger,
            config: this._tokenCreateBackfillCfg,
            provider,
            supabase,
            dryRun: this._dryRun,
        });
    }

    _handleTokenCreate(info) {
        // C：记录创建块号——盘型按创建块归档查询（quote 在创建块即不可变终态，确定性无竞态）
        if (info.blockNumber != null) {
            this._tokenCreateBlock.set(String(info.token || '').toLowerCase(), Number(info.blockNumber));
        }
        // T253 D4 行环播种：由 TokenCreate 建的条目=历史完整（partial:false）。完整性规则
        // 「条目完整 ⇔ 由 TokenCreate 播种且未被清扫」——非播种条目（重启前出生的票 /
        // 断流被清扫后复活的票，由 _ringPush 惰性新建）一律 partial:true，门层不拿残缺
        // 历史冒充完整（用户裁定「复活票拒」）。
        if (this._tokenRing && !this._tokenRing.has(String(info.token || '').toLowerCase())) {
            this._tokenRing.set(String(info.token || '').toLowerCase(), { head: [], tail: [], total: 0, lastPushAt: Date.now(), partial: false });
            this.stats.ringTokens = this._tokenRing.size;
        }
        // 注册到 FactorAggregator（代币年龄基准 = 创建事件块时间；totalSupply 供 marketCap）
        if (this._factorAggregator) {
            this._factorAggregator.registerToken(info.token, {
                createdAtMs: info.blockTimeMs,
                totalSupply: info.totalSupply,
                name: info.name,
                symbol: info.symbol,
                creatorAddress: info.creator,
                // T304 dev 筹码两键识别锚：创建交易哈希（创建交易内买入 tick 的钱包=dev 钱包）
                createTxHash: info.txHash || null,
                // 平台维度（factors.platform 路由门 / FA per-token 毕业锚判 state.platform）：
                // watcher 时代由 SharedTickConsumer._applyEvent 注入，collector 直喂 FA 后自带
                platform: 'fourmeme',
            });
        }

        const existing = this.tokenPool ? this.tokenPool.getToken(info.token, 'bsc') : null;
        if (!existing && this.tokenPool) {
            const added = this.tokenPool.addToken({
                token: info.token,
                chain: 'bsc',
                platform: 'fourmeme',
                data_source: 'wss',
                name: info.name || '',
                symbol: info.symbol || '',
                created_at: Math.floor(info.blockTimeMs / 1000),
                current_price_usd: null,
                creator_address: info.creator,
            });
            if (added) {
                this.stats.tokensAddedToPool++;
                this.logger.info('', 'FourMemeAnkrWsCollector',
                    `新代币入池: ${info.symbol || info.name || ''} ${info.token} creator=${info.creator} block=${info.blockNumber}`);
            }
        }

        if (this._callbacks.onTokenCreate) {
            this._callbacks.onTokenCreate(info);
        }

        // 每票真实发行价 P₀：链上读 maxRaising（fire-and-forget，不阻塞 tick 处理；失败静默回落平台常量）
        this._fetchLaunchPriceBnb(info.token).catch(() => {});
        // LAT-3：创建即预热盘型（quote）查询（fire-and-forget；首笔 trade 的
        // `_getTokenQuote` 命中缓存或 join 同一 inflight，不再同步等 RPC）
        if (info.token) this._getTokenQuote(String(info.token).toLowerCase()).catch(() => {});
    }

    /**
     * 每票真实发行价 P₀（BNB 域）：TokenManager2 `_tokenInfos` 读 maxRaising，quote 盘再按
     * quote→BNB 汇率折算（复用 `_fetchQuoteRateFromRpc`）。写 FA state（write-once）。
     * 读失败/汇率不可得 → 静默（FA `_perTokenLaunch` 回落平台常量，非致命路径）。
     */
    async _fetchLaunchPriceBnb(token) {
        try {
            this._ensurePcsContracts();
            const info = await this._tm2Contract._tokenInfos(token);
            const quote = (info.quote || ZERO_ADDRESS).toLowerCase();
            // LAT-3：顺带回填盘型缓存（quote 在创建块即不可变终态；与 _getTokenQuote 同值）
            const tk = String(token).toLowerCase();
            if (!this._tokenQuote.has(tk)) this._tokenQuote.set(tk, quote);
            const maxRaisingWei = info.maxRaising;
            if (!(Number(maxRaisingWei) > 0)) return;
            let quoteBnbRate = 1;
            if (quote !== ZERO_ADDRESS) {
                const rate = await this._fetchQuoteRateFromRpc(quote);
                if (rate == null || !(rate > 0)) return; // 汇率不可得：回落常量
                quoteBnbRate = rate;
            }
            const p0 = p0BnbFromMaxRaising(maxRaisingWei, quoteBnbRate);
            if (p0 != null && this._factorAggregator) {
                this._factorAggregator.setLaunchPriceBnb(String(token).toLowerCase(), p0);
            }
        } catch (err) {
            this.logger.debug('', 'FourMemeAnkrWsCollector',
                `发行价反解失败(回落常量): token=${token} ${err.message}`);
        }
    }

    // ═══════════════ tick：单一咽喉点三路输出 ═══════════════

    _emitTick(decoded) {
        // WSS 快速回执信号（2026-10-15 live 提速①）：成交 tick 到达即通知——先于
        // tokenPool/resolver 一切后续处理，恒同步零延迟。live 引擎注册（TxSeenSignal
        // notify→trader._awaitReceipt 快路径）；未注册时零成本 no-op
        if (this._onTickEmitted) this._onTickEmitted(decoded.txHash);

        const bnbUsd = this._bnbUsd;
        const priceUsd = bnbUsd > 0 ? decoded.priceBnb * bnbUsd : null;
        const receivedAt = Date.now();
        latencyTrace.noteTick(decoded.token, {
            blockTimeMs: decoded.blockTimeMs,
            wsLogAt: decoded.wsLogAt ?? null,
            emitAt: receivedAt,
            platform: 'fourmeme',
        });

        // 1) TokenPool 价格更新（只对已在池中的代币；USD 价有效才更新。
        //    AVE 专属因子 txVolumeU24h/holders/tvl/fdv 不再由价格轮询注入，由 FA 从 tick 自建）
        if (this.tokenPool && priceUsd && priceUsd > 0) {
            const token = this.tokenPool.getToken(decoded.token, 'bsc');
            if (token) {
                this.tokenPool.updatePrice(decoded.token, 'bsc', priceUsd, receivedAt, {});
                this.stats.poolUpdates++;
            }
        }

        // 2) tick 缓冲落库（行对象引用交给 FA 标记 price_outlier 后再 flush）
        const tickRow = {
            experiment_id: this._experimentId ?? null,
            token_address: decoded.token,
            tx_hash: decoded.txHash,
            log_index: decoded.logIndex,
            trade_type: decoded.tradeType,
            trader_address: decoded.trader,
            // 真实交易发起者 tx.from（BSC 恒 EOA）。trader_address 是事件 msg.sender——公共路由
            // 交易时是 router 合约（flap 0x1de460 同病）。resolver 未启用/反查耗尽 → NULL；
            // EOA 快路 = trader 零延迟；合约行 resolve 完成后回推 _pushTickRow（FA 因子
            // 路径不受影响）
            sender_address: null,
            price_bnb: decoded.priceBnb,
            price_usd: priceUsd,
            bnb_amount: decoded.bnbAmount,
            token_amount: decoded.tokenAmount,
            price_outlier: false,
            block_number: decoded.blockNumber,
            block_time: new Date(decoded.blockTimeMs).toISOString(),
            received_at: new Date(receivedAt).toISOString(),
            platform: 'fourmeme',
            quote_token: decoded.quoteToken ?? null,
        };
        if (this._senderResolver) {
            // 两阶段喂食（2026-10-14 鸡蛋案）：价格段 WSS 到达即喂（零回查依赖——fire 价/
            // lastTickAt 不再被 RPC 回查延迟与乱序污染，迟到旧价由 FA chainLate 判据拦）；
            // wallet 段等 sender 定值后补喂（holders/K 组/holderTrend/GMGN routedBuy 用真
            // sender 精确计数）。EOA 缓存命中在 submit 内同步回推——两段同 tick 先后执行，
            // 与旧单段零时序差；合约行按回查完成序回推，wallet 段乱序无害（holderCount
            // 任意序重放收敛同终值——P2a 归纳等价）
            const priceFa = this._feedFa(decoded, tickRow, priceUsd, { deferWallet: true });
            this._senderResolver.submit({
                tickRow,
                trader: decoded.trader,
                txHash: decoded.txHash,
                // 回推统一经 _feedWallet→_pushTickRow：sender_address 已定值；price_outlier
                // 价格段已定值回写行上 → INSERT 携带最终 flag（优于「落库 false + 事后 UPDATE」）
                pushRow: (row) => { this._feedWallet(decoded, row, priceUsd, priceFa); this._pushTickRow(row); },
            });
        } else {
            this._feedFa(decoded, tickRow, priceUsd);
            this._pushTickRow(tickRow);
        }

        if (this._callbacks.onTick) {
            this._callbacks.onTick({
                token_address: decoded.token,
                trade_type: decoded.tradeType,
                price_bnb: decoded.priceBnb,
                price_usd: priceUsd,
                timestamp: decoded.blockTimeMs,
            });
        }
    }

    /**
     * FA 喂食价格段 + 离群价回写（自 _emitTick 抽取，resolver 回推与直推共用）。
     * opts.deferWallet=true（两阶段喂食 2026-10-14 鸡蛋案）：只喂价格/流量段，wallet 聚合段
     * 由 _feedWallet 在 sender 定值后补——本阶段行 sender 未定（NULL 回退 trader 假值），
     * 价格段无 wallet 依赖（smartBot 除外，defer 时跳过由补喂段还原）。
     * 直推路径（无 resolver/回测）不 defer：sender=null 回退 trader（= 旧 collector 行为）。
     * 尘 tick（< minTickBnb）不进因子计算，仍照常落表。
     * ⚠ 刻意不传 offers/funds_bnb：对齐 DB 行/回测口径（行无这两列，tvl 恒 0）——
     * 若重新传入会造成虚拟/回测 tvl 因子分叉。
     */
    _feedFa(decoded, tickRow, priceUsd, opts = {}) {
        if (!this._factorAggregator || decoded.bnbAmount < this._minTickBnb) return null;
        const faResult = this._factorAggregator.processTick({
            token_address: decoded.token,
            trade_type: decoded.tradeType,
            trader_address: decoded.trader,
            sender_address: tickRow.sender_address || null,
            price_bnb: decoded.priceBnb,
            price_usd: priceUsd,
            bnb_amount: decoded.bnbAmount,
            token_amount: decoded.tokenAmount,
            // offers/funds_bnb 刻意不传（见方法头注）
            block_number: decoded.blockNumber,
            timestamp: decoded.blockTimeMs,
            tx_hash: decoded.txHash,
            log_index: decoded.logIndex,
            quote_token: decoded.quoteToken || null,
        }, opts);
        // FA 离群价判定回写落表行（行入 buffer 前定值 → INSERT 携带最终 flag）
        if (faResult && faResult.priceOutlier) {
            tickRow.price_outlier = true;
        }
        return faResult;
    }

    /**
     * FA 喂食 wallet 段（两阶段喂食第二段，2026-10-14 鸡蛋案）：sender 定值后补喂
     * holders/K 组/holderTrend/GMGN routedBuy。priceFa=价格段 faResult（priceAccepted
     * 透传，smartBot 补跑资格 priceReliable 等价重算的原料）；price_outlier 价格段已
     * 回写行上；尘 tick 与价格段同口径跳过。state 缺失 FA 侧 fail-loud throw（时序错乱）。
     */
    _feedWallet(decoded, tickRow, priceUsd, priceFa) {
        if (!this._factorAggregator || decoded.bnbAmount < this._minTickBnb) return null;
        return this._factorAggregator.applyWalletTick({
            token_address: decoded.token,
            trade_type: decoded.tradeType,
            trader_address: decoded.trader,
            sender_address: tickRow.sender_address || null,
            price_bnb: decoded.priceBnb,
            price_usd: priceUsd,
            bnb_amount: decoded.bnbAmount,
            token_amount: decoded.tokenAmount,
            // offers/funds_bnb 刻意不传（对齐 _feedFa/回测口径）
            block_number: decoded.blockNumber,
            timestamp: decoded.blockTimeMs,
            tx_hash: decoded.txHash,
            log_index: decoded.logIndex,
            quote_token: decoded.quoteToken || null,
            price_accepted: priceFa ? priceFa.priceAccepted === true : false,
        });
    }

    /** tick 行进缓冲（resolver 回推与直推共用的单一咽喉点） */
    _pushTickRow(tickRow) {
        this.stats.ticksBuffered++;
        this._ringPush(tickRow);
        this._tickBuffer.push(tickRow);
        // TPA live 缓冲钩子（pumpfun 同款）：行 push 后同步喂，此时 sender_address 已定值
        if (this._onTickBuffered) this._onTickBuffered(tickRow);
        if (this._tickBuffer.length >= this._tickFlushThreshold) {
            this._flushTickBuffer();
        }
        this._checkTickBufferWatermark();
    }

    // ═══════════════ per-token tick 行环（cheat 门 memSource ②） ═══════════════

    /**
     * 行入环（挂 _pushTickRow 咽喉点，四路全经此：EOA 快路/合约回推/无 resolver 直推/尘 tick）。
     * 环内行与将 INSERT 的 DB 行同引用（sender 恒终态）；head=出生最早 300 保底永不滚出，
     * tail=FIFO 最近 3000；total 全量计数（锚语义源，不因淘汰减少）。
     * 引用语义：行先入环后进 buffer，flush 失败批 unshift 回 buffer 不影响环。
     */
    _ringPush(tickRow) {
        const tok = tickRow.token_address;
        if (!tok) return;
        let e = this._tokenRing.get(tok);
        if (!e) {
            // T253 D4：非播种条目（未经 _handleTokenCreate）=历史可能不完整 → partial
            e = { head: [], tail: [], total: 0, lastPushAt: 0, partial: true };
            this._tokenRing.set(tok, e);
            this.stats.ringTokens = this._tokenRing.size;
        }
        e.total++;
        e.lastPushAt = Date.now();
        if (e.head.length < RING_HEAD_LIMIT) e.head.push(tickRow);
        e.tail.push(tickRow);
        if (e.tail.length > RING_TAIL_LIMIT) e.tail.splice(0, e.tail.length - RING_TAIL_LIMIT);
        const now = e.lastPushAt;
        if (now - this._ringLastSweepAt >= RING_SWEEP_INTERVAL_MS) {
            this._ringLastSweepAt = now;
            this._sweepTokenRing(now);
        }
    }

    /**
     * 惰性清扫（push 时节流触发，零 timer 零 stop 管理）：清 lastPushAt 超时的断流票环。
     * T253 D4 起保留窗 60min（门层纯内存取数、无 DB 兜底）：多数买腿无龄上界，断流复活的
     * 票（0x4509 案断流 12 分 10 秒）须保全史；超窗被清后复活=残缺环（partial:true），
     * 门层按历史不完整拒买并计数（ringPartialPulls / insufficientHistory）——不冒充完整。
     * 内存上限=最近 60min 活跃票的环（重票封顶 head300+tail3000）。
     */
    _sweepTokenRing(now) {
        for (const [tok, e] of this._tokenRing) {
            if (now - e.lastPushAt > RING_IDLE_MAX_MS) {
                this._tokenRing.delete(tok);
                this.stats.ringSwept++;
            }
        }
        this.stats.ringTokens = this._tokenRing.size;
    }

    /**
     * 环拉数（cheat 门 mem 源；锚语义与 service._pullTicks DB 路径逐位同构）：
     *   total ≤ pullLimit → rows=tail 全量（链上真序），anchorTickCount=total，capped=false
     *   total > pullLimit → 满帽：anchorTickCount=pullLimit 帽值（真总数未知=DB 满帽同构），
     *     rows=head 最早段去重拼 tail（head 保底不滚出=DB head 300 同构），capped=true
     * 重叠窗（pullLimit < total ≤ pullLimit+headLimit）head 与 tail 有交集 → seen 去重
     * （与 DB 路径同款）；行到达序无关——排序链上真序（resolver 乱序回推防御）。
     * @returns {{ rows, anchorTickCount, capped } | null} 环无该票（重启后/断流清扫后）→ null
     */
    pullTokenTicks(token, pullLimit = RING_TAIL_LIMIT, headLimit = RING_HEAD_LIMIT) {
        const e = this._tokenRing.get(token);
        if (!e || e.total === 0) return null;
        // T253 D4：残缺环（未播种/清扫后复活）如实透出 partial——门层按历史不完整处理
        if (e.partial === true) this.stats.ringPartialPulls++;
        const cmp = (a, b) => {
            const ab = a.block_number ?? Number.MAX_SAFE_INTEGER;
            const bb = b.block_number ?? Number.MAX_SAFE_INTEGER;
            if (ab !== bb) return ab - bb;
            return (a.log_index ?? 0) - (b.log_index ?? 0);
        };
        const tail = e.tail.slice().sort(cmp);
        const partial = e.partial === true;
        if (e.total <= pullLimit) {
            return { rows: tail, anchorTickCount: e.total, capped: false, partial };
        }
        const seen = new Set(tail.map((r) => `${r.block_number}:${r.log_index}`));
        const headOnly = e.head.filter((r) => !seen.has(`${r.block_number}:${r.log_index}`));
        return { rows: headOnly.concat(tail), anchorTickCount: tail.length, capped: true, partial };
    }

    /**
     * tickBuffer 水位监控（O(1)，绝不丢行）：落库速度跟不上时 buffer 无界增长——
     * 超阈 error 告警（节流重告）+ 峰值/计数入 stats；回落阈值下一次 push 时恢复 info 恰一次。
     * 引擎可选回调 _onTickBufferHighWatermark(len)（缺省不传=零变化，live 转发 Telegram）。
     */
    _checkTickBufferWatermark() {
        const len = this._tickBuffer.length;
        if (len >= this._tickAlertThresholdRows) {
            const now = Date.now();
            if (now - this._tickLastAlertAt >= this._tickAlertReAlertMs) {
                this._tickLastAlertAt = now;
                this._tickBufferHighWatermark = true;
                this.stats.tickBufferHighWatermarkPeak = Math.max(this.stats.tickBufferHighWatermarkPeak, len);
                this.stats.tickBufferHighWatermarkAlerts++;
                this.logger.error('', 'FourMemeAnkrWsCollector',
                    `[TickBuffer高水位] buffer=${len} 阈值=${this._tickAlertThresholdRows} 累计写失败=${this.stats.ticksFlushFailed}——落库速度跟不上，绝不丢行`);
                if (this._onTickBufferHighWatermark) {
                    try { this._onTickBufferHighWatermark(len); } catch { /* 回调失败不影响采集 */ }
                }
            }
        } else if (this._tickBufferHighWatermark) {
            this._tickBufferHighWatermark = false;
            this.logger.info('', 'FourMemeAnkrWsCollector',
                `[TickBuffer高水位恢复] buffer=${len} 已回落至阈值 ${this._tickAlertThresholdRows} 以下`);
        }
    }

    // ═══════════════ tick 批量落库 ═══════════════

    /**
     * upsert 一批 tick。成功/duplicate 返回 written=batch.length。
     * 「数据错误」（字段溢出/类型非法）二分降级定位并丢弃坏 tick——避免单条坏 tick 卡死整批写入。
     * 非「数据错误」（网络/未知）throw，交由上层 unshift 重试。
     */
    async _upsertTickBatch(batch) {
        if (batch.length === 0) return { written: 0, failed: 0 };
        const { error } = await this._supabase
            .from('wss_price_ticks')
            .upsert(batch, { onConflict: 'tx_hash,log_index', ignoreDuplicates: true });
        if (!error) return { written: batch.length, failed: 0 };
        if (error.code === '23505' || (error.message || '').includes('duplicate')) {
            return { written: batch.length, failed: 0 };
        }
        const isDataError = /out of range|invalid input syntax|does not exist|bad value/i.test(error.message || '');
        if (isDataError) {
            if (batch.length === 1) {
                const t = batch[0];
                this.logger.warn('', 'FourMemeAnkrWsCollector',
                    `tick 字段非法已丢弃: token=${t.token_address} price_bnb=${t.price_bnb} block=${t.block_number} tx=${t.tx_hash} err=${error.message}`);
                this.stats.ticksFlushFailed++;
                return { written: 0, failed: 1 };
            }
            const mid = Math.floor(batch.length / 2);
            const r1 = await this._upsertTickBatch(batch.slice(0, mid));
            const r2 = await this._upsertTickBatch(batch.slice(mid));
            return { written: r1.written + r2.written, failed: r1.failed + r2.failed };
        }
        throw error;
    }

    async _flushTickBuffer() {
        if (this._tickBuffer.length === 0) return;
        if (this._flushInProgress) return;
        // dry-run 模式（config dryRun=true）：不写库，丢弃缓冲
        if (this._dryRun) {
            this._tickBuffer = [];
            return;
        }
        this._flushInProgress = true;

        if (!this._supabase) {
            try {
                const { dbManager } = require('../services/dbManager');
                this._supabase = dbManager.getClient();
            } catch {
                this._flushInProgress = false;
                return;
            }
        }

        let totalWritten = 0;
        while (this._tickBuffer.length > 0) {
            const batch = this._tickBuffer.splice(0, this._tickBatchSize);
            if (batch.length === 0) break;
            try {
                const r = await this._upsertTickBatch(batch);
                totalWritten += r.written;
            } catch (err) {
                this.logger.warn('', 'FourMemeAnkrWsCollector',
                    `tick 写入失败(将重试): ${err.message} batchSize=${batch.length}`);
                this.stats.ticksFlushFailed += batch.length;
                this._tickBuffer.unshift(...batch);
                break;
            }
        }

        this.stats.ticksWritten += totalWritten;
        this._flushInProgress = false;
    }

    // ═══════════════ BNB/USD ═══════════════

    async _fetchBnbUsd() {
        try {
            if (!this._routerContract) {
                const { BlockchainConfig } = require('../utils/BlockchainConfig');
                const rpcUrl = BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl;
                const provider = new ethers.JsonRpcProvider(rpcUrl);
                this._routerContract = new ethers.Contract(PANCAKE_V2_ROUTER, ROUTER_ABI, provider);
            }
            const amounts = await this._routerContract.getAmountsOut(ethers.parseEther('1'), [WBNB_BSC, USDT_BSC]);
            const price = Number(ethers.formatEther(amounts[1])); // BSC USDT 18 decimals
            if (price > 0) {
                this._bnbUsd = price;
                this.stats.bnbUsdUpdates++;
            }
        } catch (err) {
            this.logger.warn('', 'FourMemeAnkrWsCollector', `BNB/USD 获取失败(沿用缓存 ${this._bnbUsd}): ${err.message}`);
        }
    }

    // ═══════════════ ERC20 quote 盘换算 ═══════════════

    /** V2 池 WBNB 侧储备（wei）是否低于灰尘门槛（minBnb 单位 BNB）。纯函数，单测锁边界（flap 同款）。 */
    static isDustV2WbnbReserve(wbnbReserveWei, minBnb = 0.01) {
        const minWei = BigInt(Math.round(Number(minBnb) * 1e18));
        return BigInt(wbnbReserveWei) < minWei;
    }

    /** 惰性创建换算用 provider + V2/V3 factory + helper + router（单测打桩点） */
    _ensurePcsContracts() {
        if (this._pcsProvider) return;
        const { BlockchainConfig } = require('../utils/BlockchainConfig');
        const rpcUrl = BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl;
        // batchMaxCount=1：不打 JSON-RPC batch——dataseed 对 batch eth_call 限流（-32005），
        // 并发回填/换算时单发 eth_call 走独立请求不被合并限流（flap 回放 provider 同款）
        this._pcsProvider = new ethers.JsonRpcProvider(rpcUrl, 56, { batchMaxCount: 1 });
        this._pcsFactoryContract = new ethers.Contract(PCS_V2_FACTORY, FACTORY_ABI, this._pcsProvider);
        this._pcsV3FactoryContract = new ethers.Contract(PCS_V3_FACTORY, V3_FACTORY_ABI, this._pcsProvider);
        this._tm2Contract = new ethers.Contract(this._tokenManagerV2, TM2_TOKEN_INFOS_ABI, this._pcsProvider);
        // B：盘型查询独立走 Ankr HTTP（与 WSS 同源 + 归档能力）——getTokenInfo 需按创建块查
        // 历史状态（C），dataseed 无归档（历史 blockTag eth_call 恒「missing revert data」）。
        // 汇率换算（V2/V3/router）仍走 dataseed（不涉及竞态，避免吃 Ankr 配额）。
        const helperRpcUrl = this._resolveAnkrHttpUrl() || rpcUrl;
        this._helperProvider = new ethers.JsonRpcProvider(helperRpcUrl, 56, { batchMaxCount: 1 });
        this._helperContract = new ethers.Contract(TOKEN_MANAGER_HELPER3, HELPER_GET_TOKEN_INFO_ABI, this._helperProvider);
        this._pcsRouterContract = new ethers.Contract(PANCAKE_V2_ROUTER, ROUTER_ABI, this._pcsProvider);
    }

    /**
     * 从 ANKR_WS_URL / ANKR_API_KEY 推导 Ankr HTTP 端点（与 WSS 同源；flap _resolveBackfillRpcUrl 同款）。
     * @returns {string|null} https://rpc.ankr.com/bsc/<key>；无 key 时 null（回落主 rpcUrl）
     */
    _resolveAnkrHttpUrl() {
        const wsUrl = process.env.ANKR_WS_URL || '';
        const wsKey = wsUrl.split('/').pop();
        // 无 key 的 wss://rpc.ankr.com/bsc/ws 尾段 'ws' 不是 key——合格才用，否则回退 ANKR_API_KEY
        const key = (wsKey && wsKey.length >= 20 ? wsKey : '')
            || (process.env.ANKR_API_KEY && process.env.ANKR_API_KEY.length >= 20 ? process.env.ANKR_API_KEY : '');
        if (key) return `https://rpc.ankr.com/bsc/${key}`;
        return null;
    }

    /**
     * 查 token 盘型（惰性首笔查 + 永久缓存 + inflight 去重 + 创建块竞态三重根治 A/B/C）。
     * @returns {Promise<string|null>} quote 币地址（0x0=BNB 盘）；null=盘型不可得（调用方跳过该 tick
     *          宁漏不污染；不缓存失败，下笔 tick 重试）
     *
     * 2026-12-06 抗量子攻击 660 USDT→660 BNB 案：TokenCreate 与首笔 TokenPurchase 同块时，
     * WSS 日志先到而「latest」RPC 尚未见该 token，getTokenInfo 对未注册 token 不 revert 而是返回
     * 全零默认结构（version=0/tokenManager=0x0/quote=0x0），旧逻辑把 quote=0x0 永久缓存成「BNB 盘
     * 终态」→ 该 token 后续所有 tick 按 BNB 盘落库、USDT 金额冒充 BNB。
     *
     * 三重根治：
     *   B 统一数据源——盘型查询走 Ankr HTTP（与 WSS 同源，非 dataseed），压缩跨供应商时滞；
     *   C 按创建块归档查询——quote 在创建块即不可变终态，用 { blockTag: 创建块 } 确定性取到正确值；
     *   A 短时重试——归档块尚未就绪 / tokenManager=0x0 时 wait retryDelayMs 重查（首笔 tick 不丢）。
     */
    async _getTokenQuote(token) {
        const cached = this._tokenQuote.get(token);
        if (cached !== undefined) return cached;
        const inflight = this._tokenQuoteInflight.get(token);
        if (inflight) return this._awaitQuoteWithStats(inflight);

        const p = (async () => {
            this._ensurePcsContracts();
            const createBlock = this._tokenCreateBlock.get(token);
            const maxAttempts = 1 + this._quoteRetryMaxAttempts;
            for (let attempt = 0; attempt < maxAttempts; attempt++) {
                try {
                    // C：有创建块则按创建块归档查询；无则 latest（不显式传 undefined——ethers v6 会
                    // 把显式 undefined 当第二实参解析成 overrides 触发「no matching fragment」）
                    const info = createBlock != null
                        ? await this._helperContract.getTokenInfo(token, { blockTag: createBlock })
                        : await this._helperContract.getTokenInfo(token);
                    const tokenManager = lowerAddr(info.tokenManager);
                    if (tokenManager === ZERO_ADDRESS) {
                        // A：RPC/归档尚未见该 token（全零默认）→ 短时重试，首笔 tick 不丢
                        this.stats.quoteTokenNotVisible++;
                        if (attempt + 1 < maxAttempts) {
                            this.logger.debug('', 'FourMemeAnkrWsCollector',
                                `盘型查询 token 尚未可见(第${attempt + 1}次，${this._quoteRetryDelayMs}ms 后重试): token=${token}`);
                            await this._sleep(this._quoteRetryDelayMs);
                            continue;
                        }
                        this.logger.debug('', 'FourMemeAnkrWsCollector',
                            `盘型查询 token 重试耗尽仍不可见(本 tick 跳过): token=${token}`);
                        return null;
                    }
                    const quote = lowerAddr(info.quote); // 第 3 字段（getTokenInfo 13 元组）
                    this._tokenQuote.set(token, quote);
                    this.stats.quoteTokenQueried++;
                    return quote;
                } catch (err) {
                    // A：瞬时失败（归档块未就绪 / 网络抖动）→ 重试；重试耗尽才落失败计数
                    if (attempt + 1 < maxAttempts) {
                        this.stats.quoteTokenQueryRetried++;
                        await this._sleep(this._quoteRetryDelayMs);
                        continue;
                    }
                    this.stats.quoteTokenQueryFailed++;
                    this.logger.warn('', 'FourMemeAnkrWsCollector',
                        `盘型查询失败(tick 将跳过): token=${token} ${err.message}`);
                    return null;
                }
            }
        })();

        this._tokenQuoteInflight.set(token, p);
        try {
            return await this._awaitQuoteWithStats(p);
        } finally {
            this._tokenQuoteInflight.delete(token);
        }
    }

    /** LAT：等待盘型查询/换算的墙钟时长（cache miss 路径；进程统计）。 */
    async _awaitQuoteWithStats(p) {
        const t0 = Date.now();
        try {
            return await p;
        } finally {
            const ms = Math.max(0, Date.now() - t0);
            this.stats.tokenQuoteAwaitCount++;
            this.stats.tokenQuoteAwaitMsSum += ms;
            if (ms > this.stats.tokenQuoteAwaitMsMax) this.stats.tokenQuoteAwaitMsMax = ms;
        }
    }

    /** 短时等待（A 重试用；抽出便于单测打桩）。 */
    _sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    /**
     * 取 quote→BNB 汇率（TTL 缓存 + stale-while-revalidate + 负缓存 + inflight 去重；flap 同款）。
     * @returns {Promise<{rate:number}|null>} null=无池/无储备/负缓存期内（调用方跳过该 tick）
     */
    async _getQuoteConversion(quote) {
        const now = Date.now();
        const cached = this._quoteRates.get(quote);
        if (cached) {
            const age = now - cached.fetchedAtMs;
            if (cached.negative) {
                if (age < this._quoteRateNegTtlMs) return null;
            } else if (age < this._quoteRateTtlMs) {
                return { rate: cached.rate };
            } else if (age < this._quoteRateStaleMaxMs) {
                this._refreshQuoteRate(quote).catch(() => {});
                return { rate: cached.rate };
            }
        }
        return this._refreshQuoteRate(quote);
    }

    /**
     * 刷新汇率（inflight 去重；同 quote 并发共享同一 Promise——注册序即完成序，
     * 同 token 的 tick 序列在换算点保序）。内部全 catch 绝不 reject。
     */
    async _refreshQuoteRate(quote) {
        const inflight = this._quoteRateInflight.get(quote);
        if (inflight) return inflight;

        const p = (async () => {
            try {
                const rate = await this._fetchQuoteRateFromRpc(quote);
                this._quoteRates.set(quote, { rate, fetchedAtMs: Date.now(), negative: rate == null });
                return rate == null ? null : { rate };
            } catch (err) {
                this.logger.warn('', 'FourMemeAnkrWsCollector',
                    `quote 汇率获取失败(负缓存${Math.round(this._quoteRateNegTtlMs / 1000)}s): quote=${quote} ${err.message}`);
                this._quoteRates.set(quote, { rate: null, fetchedAtMs: Date.now(), negative: true });
                return null;
            }
        })();

        this._quoteRateInflight.set(quote, p);
        try {
            return await p;
        } finally {
            this._quoteRateInflight.delete(quote);
        }
    }

    /**
     * 链上汇率三级源 + 多跳源④（复制自 flap，加源④）：
     * ① PancakeSwap V2 quote/WBNB getPair → getReserves（灰尘池降级）
     * ② V3 quote/WBNB 各 fee 档 → liquidity>0 中最深池 slot0
     * ③ V3 quote/USDT 各 fee 档（同上门槛）→ USDT 价 ÷ bnbUsd → BNB 价
     * ④ PCS V2 Router getAmountsOut(1 quote → WBNB)（覆盖 BNCB 等无直连池的 quote 币）
     * rate = 1 quote 值多少 BNB；全 miss → null。
     */
    async _fetchQuoteRateFromRpc(quote) {
        if (quote === WBNB_BSC) return 1; // WBNB 计价盘等价 BNB（防御；four.meme BNB 盘实际用 0x0）
        this._ensurePcsContracts();
        const rateV2 = await this._fetchQuoteRateV2(quote);
        if (rateV2 != null) return rateV2;
        const rateV3Wbnb = await this._fetchQuoteRateV3(quote, WBNB_BSC);
        if (rateV3Wbnb != null) return rateV3Wbnb;
        const bnbUsd = this._bnbUsd;
        if (bnbUsd > 0) {
            const usdtPerQuote = await this._fetchQuoteRateV3(quote, USDT_BSC);
            if (usdtPerQuote != null) return usdtPerQuote / bnbUsd;
        }
        const rateMultiHop = await this._fetchQuoteRateMultiHop(quote);
        if (rateMultiHop != null) return rateMultiHop;
        return null;
    }

    /**
     * 源①：PancakeSwap V2 quote/WBNB 池 reserves。
     * rate = WBNB 储备 / quote 储备（各自按 decimals 归一）。无池/储备 0/灰尘池 → null。
     */
    async _fetchQuoteRateV2(quote) {
        const pair = await this._pcsFactoryContract.getPair(quote, WBNB_BSC);
        if (!pair || pair === ethers.ZeroAddress) return null;
        const pairContract = new ethers.Contract(pair, PAIR_ABI, this._pcsProvider);
        const [reserves, token0] = await Promise.all([pairContract.getReserves(), pairContract.token0()]);
        const [reserve0, reserve1] = reserves;
        if (reserve0 === 0n || reserve1 === 0n) return null;
        const quoteIsToken0 = lowerAddr(token0) === quote;
        const wbnbReserve = quoteIsToken0 ? reserve1 : reserve0;
        if (FourMemeAnkrWsCollector.isDustV2WbnbReserve(wbnbReserve, this._v2MinWbnbReserve)) {
            this.logger.debug('', 'FourMemeAnkrWsCollector',
                `V2 pair WBNB 储备过小（灰尘池降级 V3）: quote=${quote} wbnbReserve=${ethers.formatEther(wbnbReserve)}`);
            return null;
        }
        const decimals = await this._quoteDecimalsOf(quote);
        const decExp = 10n ** BigInt(decimals);
        const rate = quoteIsToken0
            ? Number(reserve1 * decExp) / Number(reserve0 * 10n ** 18n)
            : Number(reserve0 * decExp) / Number(reserve1 * 10n ** 18n);
        return rate > 0 ? rate : null;
    }

    /**
     * 源②③：PancakeSwap V3 quote/other（WBNB 或 USDT）各 fee 档。
     * liquidity>0 的池中取 liquidity 最大者，slot0 sqrtPriceX96 换算 other-per-quote。
     */
    async _fetchQuoteRateV3(quote, other) {
        const candidates = [];
        for (const fee of V3_FEE_TIERS) {
            const pool = await this._pcsV3FactoryContract.getPool(quote, other, fee);
            if (!pool || pool === ethers.ZeroAddress) continue;
            const poolContract = new ethers.Contract(pool, V3_POOL_ABI, this._pcsProvider);
            const liq = await poolContract.liquidity();
            if (liq > 0n) candidates.push({ pool, fee, liq, poolContract });
        }
        if (candidates.length === 0) return null;
        candidates.sort((a, b) => (b.liq > a.liq ? 1 : b.liq < a.liq ? -1 : 0));
        const best = candidates[0];
        const [slot0, token0] = await Promise.all([best.poolContract.slot0(), best.poolContract.token0()]);
        const sqrtP = slot0.sqrtPriceX96;
        if (!sqrtP || sqrtP <= 0n) return null;
        const raw = Math.pow(Number(sqrtP) / Math.pow(2, 96), 2);
        const decimals = await this._quoteDecimalsOf(quote);
        const otherDecimals = 18; // WBNB 恒 18；BSC USDT(0x55d3…) 也是 18
        let otherPerQuote;
        if (lowerAddr(token0) === quote) {
            otherPerQuote = raw * Math.pow(10, decimals - otherDecimals);
        } else {
            otherPerQuote = 1 / (raw * Math.pow(10, otherDecimals - decimals));
        }
        if (!(otherPerQuote > 0)) return null;
        return otherPerQuote;
    }

    /** 源④：PCS V2 Router getAmountsOut 多跳（quote→WBNB），覆盖无直连池的 quote 币（如 BNCB）。 */
    async _fetchQuoteRateMultiHop(quote) {
        try {
            const quoteDecimals = await this._quoteDecimalsOf(quote);
            const oneQuote = 10n ** BigInt(quoteDecimals);
            const amounts = await this._pcsRouterContract.getAmountsOut(oneQuote, [quote, WBNB_BSC]);
            if (!amounts || amounts.length < 2) return null;
            const wbnbOut = Number(ethers.formatEther(amounts[amounts.length - 1])); // WBNB 18 decimals
            return wbnbOut > 0 ? wbnbOut : null;
        } catch (err) {
            // PancakeRouter getAmountsOut 对无 pair 路径 revert → 视为无路径（null，全 miss 下次重试）
            return null;
        }
    }

    /** quote 币 decimals（缓存；provider 由 _ensurePcsContracts 先行创建） */
    async _quoteDecimalsOf(quote) {
        let dec = this._quoteDecimalsCache.get(quote);
        if (dec !== undefined) return dec;
        const erc20 = new ethers.Contract(quote, ERC20_DECIMALS_ABI, this._pcsProvider);
        dec = Number(await erc20.decimals());
        this._quoteDecimalsCache.set(quote, dec);
        return dec;
    }

    // ═══════════════ 心跳与重连 ═══════════════

    _startHeartbeat() {
        this._heartbeatTimer = setInterval(() => {
            if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
                this.logger.warn('', 'FourMemeAnkrWsCollector', 'WebSocket 未连接，触发重连');
                this._scheduleReconnect();
                return;
            }
            // 连接正常，重置退避
            this._reconnectDelay = this._reconnectMinDelay;
        }, 30000);
    }

    _ensureIntervals() {
        if (!this._heartbeatTimer) this._startHeartbeat();
        if (!this._tickFlushTimer) {
            this._tickFlushTimer = setInterval(() => this._flushTickBuffer(), this._tickFlushIntervalMs);
        }
        if (!this._bnbUsdTimer) {
            this._fetchBnbUsd();
            this._bnbUsdTimer = setInterval(() => this._fetchBnbUsd(), this._bnbUsdRefreshMs);
        }
    }

    /**
     * [wss-down-guard 自愈] 强制重连：静默僵尸连接（无 close 也无消息）由此复活。幂等。
     */
    forceReconnect() {
        if (this._reconnectTimer) return false; // 已在重连循环中
        this.logger.warn('', 'FourMemeAnkrWsCollector', '强制重连（断流守护触发）');
        this._ensureIntervals();
        this._scheduleReconnect();
        return true;
    }

    _scheduleReconnect() {
        if (this._reconnectTimer) return; // 已在重连中

        // CD378：通用请求通道 in-flight 全表 reject（连接已死，不 reject=Promise 挂死
        // 到 8s 超时——resolver 侧走 dataseed 回退，重连 open 后 attachWss 重挂恢复）
        if (this._rpcPending.size > 0) {
            this.stats.wssRpcErrors += this._rpcPending.size;
            for (const entry of this._rpcPending.values()) {
                clearTimeout(entry.timer);
                entry.reject(new Error('wss_connection_closed'));
            }
            this._rpcPending.clear();
        }

        this.stats.reconnects++;

        if (this._ws) {
            this._ws.removeAllListeners();
            if (this._ws.readyState === WebSocket.CONNECTING) {
                this._ws.terminate();
            } else {
                this._ws.close();
            }
            this._ws = null;
        }
        if (this._pingTimer) {
            clearInterval(this._pingTimer);
            this._pingTimer = null;
        }
        this._logSubId = null;
        this._headSubId = null;
        this._routerEventSubId = null;

        this.logger.info('', 'FourMemeAnkrWsCollector',
            `计划重连: delay=${this._reconnectDelay}ms attempt=${this.stats.reconnects}`);

        this._reconnectTimer = setTimeout(() => {
            this._reconnectTimer = null;
            this._connect();
        }, this._reconnectDelay);

        this._reconnectDelay = Math.min(this._reconnectDelay * 2, this._reconnectMaxDelay);
    }

    getStats() {
        return {
            ...this.stats,
            connected: this._ws?.readyState === WebSocket.OPEN,
            bnbUsd: this._bnbUsd,
            tickBufferLength: this._tickBuffer.length,
            pendingLogs: this._pendingLogs.length,
            blockTimeCacheSize: this._blockTimes.size,
            dedupeSetSize: this._processedTickKeys.size,
            uptimeSeconds: this.stats.startTime
                ? Math.floor((Date.now() - this.stats.startTime) / 1000)
                : 0,
        };
    }
}

module.exports = { FourMemeAnkrWsCollector, TOPIC0_MAP };
