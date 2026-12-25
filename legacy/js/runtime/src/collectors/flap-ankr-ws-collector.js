/**
 * Flap ankr WSS Collector
 *
 * 通过 ankr Advanced API WSS（标准 eth_subscribe）实时监控 flap.sh BSC 内盘事件。
 * 订阅 Portal 合约的全部 logs（发现 + 价格 + 毕业）+ newHeads（块时间回填）。
 *
 * ⚠️ 机制层（重连/心跳/块时间回填/pending RPC 兜底/去重/tickBuffer/毒 tick 二分/BNB-USD）
 * 复制自 fourmeme-ankr-ws-collector.js——改动任一份的机制逻辑须评估另一份。
 *
 * 功能：
 * 1. TokenCreated → 新代币发现：TokenPool.addToken(data_source='wss') + 回调 onTokenCreate（引擎负责落库 experiment_tokens）
 * 2. TokenBought/TokenSold → tick：postPrice 字段直接可用（18 decimals BNB/token）
 *    → tick 缓冲批量落库 wss_price_ticks + TokenPool.updatePrice + FactorAggregator.processTick
 * 3. LaunchedToDEX → 毕业：回调 onGraduation
 * 4. TokenQuoteSet → 计价币识别：非 BNB 计价（如 USD1/QQQB 等 meme quote）的代币照常发现记录，
 *    其 tick 按 quote→BNB 实时汇率换算后落库（2026-09-27 用户裁定覆盖：链上大量代币属此类，
 *    不换算=整类盲区）。汇率源 = PancakeSwap V2 quote/WBNB 池 reserves（TTL 缓存 +
 *    stale-while-revalidate + 无池负缓存），换算失败才跳过；wss_price_ticks.quote_token 留溯源。
 *    进程启动时回放最近 N 分钟 TokenQuoteSet 重建计价表（否则冷启动窗口会按 BNB 错采）。
 *    实测 TokenQuoteSet 的 logIndex 后于 TokenCreated，计价币在 create 之后才可知。
 *    回放缺口保护：回放完成前到达的 trade/graduation 事件（计价未知——无法区分「BNB 盘」
 *    与「映射未回放出来」）暂存内存队列，回放成功后按序重放（2026-09-27 0xcf91 冒充事故
 *    结构性修复：回放卡死窗口内 quote 价曾冒充 BNB 价落库虚高 22.6 倍）；TokenCreated/
 *    TokenQuoteSet 照常处理（create 不依赖计价，QuoteSet 实时事件是映射正源）
 *    映射持久化（2026-09-27 二次事故修复）：实时 QuoteSet 落 wss_events
 *    （kind='token_quote_set'，watcher 重试队列）；启动先从 DB 加载终态映射，回放窗
 *    缩为 [DB 水位-100, head] 增量补停机缺口——固定 120min 回放窗对「QuoteSet 早于
 *    窗口」的存量非 BNB 盘恒 miss（1319020 进程实测又开 10:34~10:39 冒充段）；回放
 *    结果不落库（水位驱动下次重启自动重拉停机期）；首启 DB 空 → fullBackfillMinutes
 *    全量窗（默认 30 天，一次性）
 *
 * 事件口径（2026-09 实测验证，90s 订阅 1851 事件 / 18 新币 / 254 买 / 177 卖）：
 * - 全部事件无 indexed 参数（topics 只有 topic0），业务参数全在 data
 * - TokenCreated(ts, creator, nonce, token, name, symbol, meta)
 *   ts 为秒级时间戳（仅存档，代币年龄统一用事件块时间）；totalSupply 固定 1e9
 * - TokenBought/TokenSold(ts, token, trader, amount, eth, fee, postPrice)
 *   postPrice 为「成交后」价格（four.meme 是成交时价）——作为 tick 序列等价
 *   （下一 tick 前价 ≈ 上一 postPrice），实时与回测同源同口径；
 *   eth 即该笔 BNB 金额（1% 协议费已含其中，与 four.meme cost 口径对齐）
 * - LaunchedToDEX(token, pool, amount, eth)：签名来自官方文档，尚无实测样本，上线自然验证
 * - TokenQuoteSet(token, quoteToken)：quoteToken 零地址 = BNB 计价；topic0 待 dry-run 实测确认
 * - 税币地址后缀 7777（标准币 8888）：eth/amount/postPrice 口径不受税结构影响，仅标记不过滤
 */

const WebSocket = require('ws');
const { ethers } = require('ethers');
const { ROUTER_EVENT_SUBSCRIPTION, extractRouterEventUsers } = require('./router-events.js');
const latencyTrace = require('../trading-engine/core/latency-trace');
const {
    normalizeTokenCreateBackfillConfig,
    resolveAnkrHttpFromEnv,
    backfillMissedTokenCreates,
} = require('./token-create-backfill.js');

// ── 事件签名（TokenCreated/Bought/Sold 实测验证；LaunchedToDEX/TokenQuoteSet 待大样本确认）──
const EVENT_SIGS = {
    TokenCreated: 'TokenCreated(uint256,address,uint256,address,string,string,string)',
    TokenBought: 'TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)',
    TokenSold: 'TokenSold(uint256,address,address,uint256,uint256,uint256,uint256)',
    LaunchedToDEX: 'LaunchedToDEX(address,address,uint256,uint256)',
    TokenQuoteSet: 'TokenQuoteSet(address,address)',
};

// topic0 → 事件名（模块加载时本地 keccak 计算）
const TOPIC0_MAP = new Map();
for (const [name, sig] of Object.entries(EVENT_SIGS)) {
    TOPIC0_MAP.set(ethers.id(sig), name);
}

const CREATE_DATA_TYPES = ['uint256', 'address', 'uint256', 'address', 'string', 'string', 'string'];
const TRADE_DATA_TYPES = ['uint256', 'address', 'address', 'uint256', 'uint256', 'uint256', 'uint256'];
const LAUNCHED_DEX_DATA_TYPES = ['address', 'address', 'uint256', 'uint256'];
const QUOTE_SET_DATA_TYPES = ['address', 'address'];

// flap 内盘代币固定总量 1B（与 four.meme 相同量级，供 marketCap 因子）
const FLAP_TOTAL_SUPPLY = 1e9;

// ── per-token tick 行环（cheat 门 memSource ②，2026-11-04）──
// 行对象与将 INSERT 的 DB 行同引用（_pushTickRow 咽喉点=sender 已定值）；环 =
// cheat 门拉数的内存源，miss 回落 DB。锚语义与 DB 路径逐位同构（pullTokenTicks）。
const RING_HEAD_LIMIT = 300;   // 出生最早段保底（满帽拼合用，永不滚出=DB head 300 同构）
const RING_TAIL_LIMIT = 3000;  // FIFO 最近段（=DB tail pullLimit 同构）
const RING_SWEEP_INTERVAL_MS = 5 * 60 * 1000; // 惰性清扫节流（挂 push，零 timer）
const RING_IDLE_MAX_MS = 60 * 60 * 1000;      // 无新 tick 超时清环（T253 D4：10min→60min——门层改纯内存取数后无 DB 兜底，断流复活的票须保全史；现行腿最大龄界 20min 的 3 倍；被清过环又复活的票=残缺环→门层按历史不完整拒）
const ZERO_ADDRESS = '0x' + '0'.repeat(40);

// BSC PancakeSwap V2 Router（BNB/USD 换算：WBNB→USDT getAmountsOut）
const PANCAKE_V2_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';
const WBNB_BSC = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const USDT_BSC = '0x55d398326f99059fF775485246999027B3197955'; // BSC 上 18 decimals
const ROUTER_ABI = ['function getAmountsOut(uint amountIn, address[] path) view returns (uint[] amounts)'];

// PancakeSwap V2 Factory（非 BNB 计价盘的 quote→BNB 汇率源：quote/WBNB 池 reserves；
// 实证 2026-09-27：QQQB 池毕业块汇率 0.9628，笑笑牛 1362 笔换算后 graduation 池资金
// 14.26 BNB 与 BNB 计价盘毕业线同量级）
const PCS_V2_FACTORY = '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73';
const FACTORY_ABI = ['function getPair(address,address) view returns (address)'];
const PAIR_ABI = [
    'function getReserves() view returns (uint112,uint112,uint32)',
    'function token0() view returns (address)',
];
// PancakeSwap V3 Factory（V2 无池时的 fallback 汇率源，2026-09-30 wTCENTx 案：
// 1295 token 家族 quote 币只上了 V3 USDT 对（$40 万深度），V2-only 换算源整族跳行盲区；
// 注意 liquidity=0 的挂价池不可信——同案 WBNB 对零流动性挂价偏离真值 20%，必须过流动性门）
const PCS_V3_FACTORY = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
const V3_FEE_TIERS = [100, 500, 2500, 10000];
const V3_FACTORY_ABI = ['function getPool(address,address,uint24) view returns (address)'];
const V3_POOL_ABI = [
    'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
    'function liquidity() view returns (uint128)',
    'function token0() view returns (address)',
];
const ERC20_DECIMALS_ABI = ['function decimals() view returns (uint8)'];
// BSC 出块 ~0.75s：120min ≈ 9600 块（TokenQuoteSet 回放窗口块深）
const QUOTE_BACKFILL_BLOCKS_PER_MIN = 80;

// logs 事件可能先于对应 newHeads 到达：未知块时间的 log 进 pending 队列，
// 由后续 head 回填；超过 15s 仍无 head 的走 RPC eth_getBlockByNumber 兜底
const PENDING_LOG_MAX_WAIT_MS = 300; // LAT-4：等 head 宽限（原 15000ms）；超宽限后由定时器/新 log 触发 RPC 查块时间（不改 block_time 语义）
const BLOCK_TIME_CACHE_SIZE = 600; // BSC ~0.75s/块 → 覆盖 ~7.5 分钟

function lowerAddr(a) {
    return (a || '').toLowerCase();
}

class FlapAnkrWsCollector {
    /**
     * @param {Object} config - 全局配置（读取 config.flapWs 段）
     * @param {Object} logger - 引擎 logger（info/warn/error/debug）
     * @param {Object} tokenPool - TokenPool 实例
     * @param {Object|null} factorAggregator - FourMemeFactorAggregator 实例
     * @param {Object} callbacks - { onTokenCreate(info), onTick(tick), onGraduation(info) } 均可选
     * @param {Object|null} senderResolver - SenderResolver 实例（watcher 共享传入；null=不解析
     *        sender_address，行为与旧版完全一致——实验进程不跑 collector，dry-run 脚本传 null）
     */
    constructor(config, logger, tokenPool = null, factorAggregator = null, callbacks = {}, senderResolver = null) {
        this.config = config.flapWs || {};
        this.logger = logger;
        this.tokenPool = tokenPool;
        this._factorAggregator = factorAggregator;
        this._callbacks = callbacks || {};
        this._senderResolver = senderResolver;
        // dry-run：显式丢缓冲不写库（脚本真实流验证用；watcher/实验模式缺省写库，experiment_id 为 null）
        this._dryRun = this.config.dryRun === true;

        const contracts = this.config.contracts || {};
        this._portal = lowerAddr(contracts.portal);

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
        this._routerEventSubId = null; // GMGN 路由事件订阅（sender 回查加速 0b）
        this._rpcId = 100; // eth_getBlockByNumber 等请求 id；订阅请求用 1/2/3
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

        // 去重：(txHash, logIndex) —— 同 tx 可有多条同类型事件（聚合交易）
        this._processedTickKeys = new Set();

        // 非 BNB 计价代币（如 USD1/QQQB quote）：token → quoteToken 地址。
        // 仅记录已确认为非 BNB 的；未记录的默认按 BNB 处理（冷启动窗口由启动回放兜住）
        this._nonBnbQuoteTokens = new Map();
        // token → [blockNumber, logIndex]：已应用的最近一条 TokenQuoteSet 位置——
        // 启动回放与实时订阅存在块重叠，按 (block, logIndex) 单调去重，旧事件晚到不回退状态
        this._quoteSetBlocks = new Map();
        // quote→BNB 换算缓存（2026-09-27 覆盖裁定）：quote → {rate, fetchedAtMs, negative}
        this._quoteRates = new Map();
        this._quoteRateInflight = new Map(); // quote → Promise（并发去重；同 quote 的 tick 序列保序）
        this._quoteDecimalsCache = new Map(); // quote → decimals
        this._pcsFactoryContract = null;      // 惰性（首次换算时建）
        this._pcsV3FactoryContract = null;    // 惰性（V2 miss 时 V3 fallback 用）
        this._quoteBackfilled = false;        // 启动回放 TokenQuoteSet 只跑一次（重连不重跑）
        this._quoteBackfillRetryTimer = null; // 回放失败退避重试定时器（stop 清理）
        // TokenCreate 启动回填（T426）：首次 logs 订阅确认后按 DB 水位回放停机空窗事件，
        // 只补 wss_events 持久行（不注册 pool/FA、不播种行环）
        this._tokenCreateBackfillCfg = normalizeTokenCreateBackfillConfig(this.config.tokenCreateBackfill);
        this._tokenCreateBackfilled = false;
        // 回放缺口保护：settled=true 表示计价表状态可信（未启动，或回放已完成）。订阅确认
        // 触发回放时置 false——期间 trade/graduation 事件暂存 _pendingDuringBackfill，回放
        // 成功后按序重放（防 quote 价冒充 BNB 价）；BNB 盘 tick 也会暂存（回放完成前无法
        // 区分「BNB 盘」与「映射未回放出来」，统一延迟到可判定，稳态无影响）
        this._quoteBackfillSettled = true;
        this._pendingDuringBackfill = [];     // 回放窗口内暂存的 {logEntry, blockTimeSec}
        // 盲期暂存白名单：本进程实时见过的 TokenCreated token 集合（判定见
        // _stashExemptDuringBackfill）。量级=flap 日创建数百票，常驻数天仅百 KB 级，无淘汰
        this._sessionCreatedTokens = new Set();
        const qrCfg = this.config.quoteRate || {};
        this._quoteRateTtlMs = qrCfg.ttlMs ?? 30000;
        this._quoteRateStaleMaxMs = qrCfg.staleMaxMs ?? 300000;
        this._quoteRateNegTtlMs = qrCfg.negTtlMs ?? 60000;
        // V2 灰尘池防线（T111 2026-11-04 MAX/METAB 案）：WBNB 侧储备 < 该值（BNB）=
        // 残池挂价不可信，降级 V3（与「零流动性 V3 池挂价不可信必须拦」同一原则）
        this._v2MinWbnbReserve = qrCfg.v2MinWbnbReserve ?? 0.01;
        this._quoteFullBackfillMinutes = qrCfg.fullBackfillMinutes ?? 43200; // 首启 DB 无持久映射时的全量窗（30 天）
        this._quoteBackfillRpcUrl = qrCfg.backfillRpcUrl ?? null;
        this._pendingBackfillMax = qrCfg.pendingBackfillMax ?? 50000;

        this._tickBuffer = [];
        this._tickFlushTimer = null;
        this._flushInProgress = false;
        this._tickBufferHighWatermark = false; // 当前处于高水位告警态（回落一次性恢复）
        this._tickLastAlertAt = 0;

        // per-token tick 行环（cheat 门 memSource ②）：token → { head, tail, total, lastPushAt }
        this._tokenRing = new Map();
        this._ringLastSweepAt = 0;

        this._supabase = null;

        this._bnbUsd = 0;
        this._bnbUsdTimer = null;
        this._routerContract = null;

        this._experimentId = null;

        // 未知 topic0 计数分布（确认未验证事件签名用，dry-run 结束打印）
        this._unknownTopic0Counts = new Map();

        this.stats = {
            startTime: null,
            lastMessageAt: null,
            headsReceived: 0,
            logsReceived: 0,
            wssRpcRequests: 0,  // CD378 通用请求通道发起次数（resolver WSS 单笔主体）
            wssRpcErrors: 0,    // CD378 通用请求通道失败次数（error 帧/超时/断连 reject）
            tokenCreated: 0,
            tokenBought: 0,
            tokenSold: 0,
            launchedToDex: 0,
            quoteSetEvents: 0,
            nonBnbQuoteSkipped: 0,
            quoteConverted: 0,
            quoteRateUnavailable: 0,
            v2DustPairDowngraded: 0, // V2 灰尘池降级 V3 次数（T111 METAB 案防线）
            quoteSetBackfilled: 0,
            quoteSetPersistLoaded: 0,   // 启动时从 wss_events 加载的持久 QuoteSet 条数
            pendingDuringBackfill: 0,   // 回放窗口暂存队列当前长度
            pendingBackfillFlushed: 0,  // 回放完成后重放的事件数（累计）
            pendingBackfillDropped: 0,  // 暂存队列溢出丢弃数（累计；溢出=回放卡死超容量，error 告警）
            sessionBypassDuringBackfill: 0, // 盲期白名单放行即时处理数（累计；0xdf7a 案观察点）
            unknownEvents: 0,
            decodeFailed: 0,
            duplicateTicks: 0,
            tokensAddedToPool: 0,
            poolUpdates: 0,
            pendingLogsResolved: 0,
            pendingLogsFallbackRpc: 0,
            // LAT 埋点（纯进程统计）：pending log 等 head 时长 / quote 换算等待时长
            pendingWaitCount: 0,
            pendingWaitMsSum: 0,
            pendingWaitMsMax: 0,
            quoteConversionAwaitCount: 0,
            quoteConversionAwaitMsSum: 0,
            quoteConversionAwaitMsMax: 0,
            ticksBuffered: 0,
            ticksWritten: 0,
            ticksFlushFailed: 0,
            tickBufferHighWatermarkPeak: 0,
            tickBufferHighWatermarkAlerts: 0,
            bnbUsdUpdates: 0,
            reconnects: 0,
            routerEvents: 0,      // GMGN 路由事件条数（0b）
            routerEventUsers: 0,  // 从事件 topics 提取的用户 EOA 次数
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
            throw new Error('[FlapAnkrWsCollector] 缺少 ankr WSS 端点（config/.env ANKR_WS_URL 或 ANKR_API_KEY）');
        }
        this.stats.startTime = Date.now();
        this._connect();

        this._tickFlushTimer = setInterval(() => {
            this._flushTickBuffer();
        }, this._tickFlushIntervalMs);

        this._fetchBnbUsd();
        this._bnbUsdTimer = setInterval(() => this._fetchBnbUsd(), this._bnbUsdRefreshMs);

        this._startHeartbeat();
        this.logger.info('', 'FlapAnkrWsCollector', `已启动：Portal=${this._portal}`);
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
        for (const t of [this._pingTimer, this._heartbeatTimer, this._tickFlushTimer, this._bnbUsdTimer, this._reconnectTimer, this._quoteBackfillRetryTimer, this._pendingFallbackTimer]) {
            if (t) { clearInterval(t); clearTimeout(t); }
        }
        this._pingTimer = this._heartbeatTimer = this._tickFlushTimer = this._bnbUsdTimer = this._reconnectTimer = this._quoteBackfillRetryTimer = this._pendingFallbackTimer = null;

        await this._flushTickBuffer(); // 关闭前把缓冲写完
        // 回放仍未完成：暂存事件的计价不可判定，丢弃（重放=可能冒充 BNB 价；宁丢不污染）。
        // 丢弃量已在 stats.pendingDuringBackfill 留痕，人工可查
        if (!this._quoteBackfillSettled && this._pendingDuringBackfill.length) {
            this.logger.warn('', 'FlapAnkrWsCollector',
                `停止时 QuoteSet 回放未完成，丢弃暂存事件 ${this._pendingDuringBackfill.length} 条（计价未知，宁丢不污染）`);
            this._pendingDuringBackfill = [];
            this.stats.pendingDuringBackfill = 0;
        }
        this._tokenRing.clear(); // 行环随进程态清空（cheat 门 mem 源 miss 回落 DB）
        this.logger.info('', 'FlapAnkrWsCollector', '已停止', this.stats);
    }

    // ═══════════════ WSS 连接与订阅 ═══════════════

    _connect() {
        this.logger.info('', 'FlapAnkrWsCollector',
            `连接 ankr WSS: ${this._wsUrl.replace(/\/ws\/[^/?]+/, '/ws/***')}`);

        this._ws = new WebSocket(this._wsUrl);

        this._ws.on('open', () => {
            this.logger.info('', 'FlapAnkrWsCollector', 'WSS 已连接，发送订阅请求');
            this._send({ jsonrpc: '2.0', id: 1, method: 'eth_subscribe', params: ['newHeads'] });
            // topic0 白名单：ANKR WSS 按推送消息计费，Portal 全量 logs 中 unknown 事件占 ~74%
            // （stats.unknownEvents 实测，三个 PCS 高频 topic0 合计 ~49 万条/天）纯浪费——
            // 服务端只推 TOPIC0_MAP 内的事件。客户端行为零变化（unknown 本来就只计数丢弃）；
            // 取舍=合约升级新事件类型不再可发现（unknownTopic0 计数归零），需人工诊断时
            // 临时去 topics 重订阅一天
            this._send({ jsonrpc: '2.0', id: 2, method: 'eth_subscribe', params: ['logs', { address: [this._portal], topics: [Array.from(TOPIC0_MAP.keys())] }] });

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
                this.logger.error('', 'FlapAnkrWsCollector', `消息处理异常: ${err.message}`);
            }
        });

        this._ws.on('error', (err) => {
            this.logger.error('', 'FlapAnkrWsCollector', `WSS 错误: ${err.message}`);
        });

        this._ws.on('close', (code, reason) => {
            this.logger.warn('', 'FlapAnkrWsCollector', `WSS 关闭: ${code} ${reason?.toString() || ''}`);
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
                // 首次订阅成功后回放最近 N 分钟 TokenQuoteSet 重建计价表——否则冷启动
                // 窗口内非 BNB 盘的 tick 会按 BNB 错采（污染 price_bnb 口径）。只跑一次
                //（重连不重跑）；失败仅告警，已回放部分与实时事件继续维持状态。
                // 置 settled=false：回放完成前 trade/graduation 事件暂存（见 _processLog）
                if (!this._quoteBackfilled) {
                    this._quoteBackfilled = true;
                    this._quoteBackfillSettled = false;
                    this._scheduleQuoteBackfill();
                }
                if (!this._tokenCreateBackfilled) {
                    this._tokenCreateBackfilled = true;
                    this._scheduleTokenCreateBackfill();
                }
            }
            if (msg.id === 1 || msg.id === 2) {
                this.logger.info('', 'FlapAnkrWsCollector', `订阅确认 id=${msg.id} subId=${msg.result}`);
            }
            if (msg.id === 3) this._routerEventSubId = msg.result;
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
            this.logger.warn('', 'FlapAnkrWsCollector', `RPC 错误帧: ${JSON.stringify(msg.error).slice(0, 200)}`);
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
                    this._processLog(item.logEntry, this._blockTimes.get(item.blockNumber));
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
            this._unknownTopic0Counts.set(topic0, (this._unknownTopic0Counts.get(topic0) || 0) + 1);
            return; // 未知伴随事件（实测确认 Portal 大量配置类事件，安全忽略并计数）
        }

        const blockNumber = logEntry.blockNumber != null ? parseInt(logEntry.blockNumber, 16) : null;
        const arrivalKey = blockNumber != null ? this._logArrivalKey(logEntry) : null;
        if (arrivalKey) {
            this._logArrivals.set(arrivalKey, Date.now());
            if (this._logArrivals.size > 50000) {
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
        this._processLog(logEntry, blockTimeSec);
    }

    async _processLog(logEntry, blockTimeSec) {
        const eventName = TOPIC0_MAP.get(logEntry.topics[0]);
        if (!eventName) return;
        const wsLogAt = this._takeLogArrival(logEntry);

        const data = logEntry.data || '0x';

        // 回放缺口保护：QuoteSet 回放未完成期间，trade/graduation 事件的计价无法判定
        //（映射缺失 ≠ BNB 盘）——暂存待回放成功后重放，绝不以 quote 价冒充 BNB 价落库。
        // TokenCreated/TokenQuoteSet 不暂存：create 不依赖计价（延迟反而阻碍发现），
        // QuoteSet 实时事件是映射正源（新 token 立即 apply，后续 tick 即不受影响）
        //
        // 盲期白名单（2026-10-28 0xdf7a 案）：QuoteSet 持久映射 362 万行加载 ~3 分钟，
        // 盲期内新创建票的 trade/graduation 整段被推迟（叙事发起/买点全延迟）。白名单票
        // （本进程 Created 或实时 QuoteSet 已 apply）计价当下即为链上真值，即时处理不暂存。
        // 已知暴露面：QuoteSet tx 与依赖它的 trade tx 之间恰好断连卡缝丢前者的低概率形状
        //（WSS 重连不重发）——与历史票回放缺口共享同一风险面，不加兜底
        if (!this._quoteBackfillSettled
            && (eventName === 'TokenBought' || eventName === 'TokenSold' || eventName === 'LaunchedToDEX')) {
            if (this._stashExemptDuringBackfill(eventName, data)) {
                this.stats.sessionBypassDuringBackfill++;
            } else {
                this._pendingDuringBackfill.push({ logEntry, blockTimeSec });
                if (this._pendingDuringBackfill.length > this._pendingBackfillMax) {
                    // 溢出丢最老（保序 + 保留贴近回放完成点的最新数据）；溢出即回放卡死超容量，
                    // fail-loud 人工介入（退避重试会继续，成功后仍重放余下暂存）
                    this._pendingDuringBackfill.splice(0, this._pendingDuringBackfill.length - this._pendingBackfillMax);
                    this.stats.pendingBackfillDropped++;
                    if (this.stats.pendingBackfillDropped === 1 || this.stats.pendingBackfillDropped % 1000 === 0) {
                        this.logger.error('', 'FlapAnkrWsCollector',
                            `回放缺口暂存队列溢出（上限 ${this._pendingBackfillMax}）：已丢弃 ${this.stats.pendingBackfillDropped} 条最老事件——QuoteSet 回放持续失败，请检查回放 RPC`);
                    }
                }
                this.stats.pendingDuringBackfill = this._pendingDuringBackfill.length;
                return;
            }
        }

        const blockNumber = parseInt(logEntry.blockNumber, 16);
        const blockTimeMs = blockTimeSec * 1000;

        try {
            if (eventName === 'TokenCreated') {
                this.stats.tokenCreated++;
                const info = this._parseTokenCreatedInfo(data, blockNumber, blockTimeMs, logEntry.transactionHash);
                this._sessionCreatedTokens.add(info.token); // 盲期白名单正源（见 _stashExemptDuringBackfill）
                // TokenQuoteSet 的 logIndex 后于 TokenCreated（实测），create 时无法预知计价币：
                // 一律入池落库（用户决策：非 BNB 币照常发现记录），仅 tick 层按计价币跳过
                this._handleTokenCreate(info);
                return;
            }

            if (eventName === 'TokenBought' || eventName === 'TokenSold') {
                const d = ethers.AbiCoder.defaultAbiCoder().decode(TRADE_DATA_TYPES, data);
                const token = lowerAddr(d[1]);
                // postPrice = 成交后价格（18 decimals 计价币/token）；eth 即该笔计价币金额（1% fee 已含）
                let priceBnb = Number(ethers.formatEther(d[6]));
                let bnbAmount = Number(ethers.formatEther(d[4]));
                let quoteToken = null;
                const quote = this._nonBnbQuoteTokens.get(token);
                if (quote !== undefined) {
                    const conv = await this._getQuoteConversion(quote);
                    if (!conv) {
                        this.stats.nonBnbQuoteSkipped++;
                        return; // 无池/汇率不可得：跳过（宁漏不污染 price_bnb 口径）
                    }
                    priceBnb *= conv.rate;
                    bnbAmount *= conv.rate;
                    quoteToken = quote;
                    this.stats.quoteConverted++;
                }
                if (eventName === 'TokenBought') this.stats.tokenBought++;
                else this.stats.tokenSold++;

                const tokenAmount = Number(ethers.formatEther(d[3]));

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
                    tradeType: eventName === 'TokenBought' ? 'buy' : 'sell',
                    trader: lowerAddr(d[2]),
                    priceBnb,
                    tokenAmount,
                    bnbAmount,
                    quoteToken,
                    // flap 事件无 offers/funds 字段：不传（FA 的 `> 0` 守卫容忍 undefined，tvl 因子恒 0）
                    blockNumber,
                    blockTimeMs,
                    txHash: logEntry.transactionHash,
                    logIndex: parseInt(logEntry.logIndex, 16),
                    wsLogAt,
                });
                return;
            }

            if (eventName === 'TokenQuoteSet') {
                const d = ethers.AbiCoder.defaultAbiCoder().decode(QUOTE_SET_DATA_TYPES, data);
                this.stats.quoteSetEvents++;
                const token = lowerAddr(d[0]);
                const quoteToken = lowerAddr(d[1]);
                const logIndex = parseInt(logEntry.logIndex, 16);
                const applied = this._applyQuoteSet(token, quoteToken, blockNumber, logIndex);
                // 持久化（仅实时事件；回放路径不落库——水位驱动下次重启自动重拉）：实际应用
                // 的状态变更经 onQuoteSet 回调由 watcher 落 wss_events（重试队列保证不丢）
                if (applied && this._callbacks.onQuoteSet) {
                    this._callbacks.onQuoteSet({
                        token, quoteToken, blockNumber, logIndex,
                        blockTimeMs, txHash: logEntry.transactionHash,
                    });
                }
                if (applied && quoteToken !== ZERO_ADDRESS) {
                    // LAT-3：非 BNB 盘创建即预热 quote→BNB 汇率（fire-and-forget；首笔 tick 换算命中缓存）
                    if (!this._quoteRates.has(quoteToken) && !this._quoteRateInflight.has(quoteToken)) {
                        this._refreshQuoteRate(quoteToken).catch(() => {});
                    }
                    this.logger.info('', 'FlapAnkrWsCollector',
                        `非 BNB 计价代币: token=${token} quote=${quoteToken} tx=${logEntry.transactionHash}`);
                }
                return;
            }

            if (eventName === 'LaunchedToDEX') {
                const d = ethers.AbiCoder.defaultAbiCoder().decode(LAUNCHED_DEX_DATA_TYPES, data);
                this.stats.launchedToDex++;
                // ⚠ 签名来自官方文档，尚无实测样本；上线自然验证
                // 非 BNB 计价盘：eth 是 quote 币金额——换算成 BNB 落 fundsBnb；
                // 换算不可得时 fundsBnb=null + fundsQuote 留原值（诚实语义，不冒充 BNB）
                const gradToken = lowerAddr(d[0]);
                let fundsBnb = Number(ethers.formatEther(d[3]));
                let fundsQuote = null;
                let quoteToken = null;
                const quote = this._nonBnbQuoteTokens.get(gradToken);
                if (quote !== undefined) {
                    fundsQuote = fundsBnb;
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
                    : `${fundsQuote} ${quoteToken}(未换算)`;
                this.logger.info('', 'FlapAnkrWsCollector',
                    `毕业事件: token=${gradToken} pool=${lowerAddr(d[1])} funds=${fundsDesc} tx=${logEntry.transactionHash}`);
                if (this._callbacks.onGraduation) {
                    this._callbacks.onGraduation({
                        token: gradToken,
                        dexPool: lowerAddr(d[1]),
                        tokenAmount: Number(ethers.formatEther(d[2])),
                        fundsBnb,
                        fundsQuote,
                        quoteToken,
                        blockNumber,
                        blockTimeMs,
                        txHash: logEntry.transactionHash,
                    });
                }
                return;
            }
        } catch (err) {
            this.stats.decodeFailed++;
            this.logger.error('', 'FlapAnkrWsCollector',
                `[${eventName}] 解码失败: ${err.message} tx=${logEntry.transactionHash}`);
        }
    }

    // ═══════════════ 非 BNB 计价：quote→BNB 换算 + 启动回放（2026-09-27） ═══════════════

    /**
     * 盲期暂存白名单（2026-10-28 0xdf7a 案）：QuoteSet 回放完成前，两类 token 的计价
     * 即为已知——① _nonBnbQuoteTokens 命中（实时 TokenQuoteSet 事件已 apply=正源，
     * 链上当前真值）；② 本进程 Created（TokenCreated 实时已见；BNB 盘票从无 QuoteSet
     * 事件，quote 盘票的 QuoteSet 事件按链上 log 序必先于依赖它的 trade 到达）。
     * 其余（重启前创建且映射未加载完成的历史票）维持暂存。decode 失败按未命中（保守暂存）。
     */
    _stashExemptDuringBackfill(eventName, data) {
        try {
            const d = ethers.AbiCoder.defaultAbiCoder().decode(
                eventName === 'LaunchedToDEX' ? LAUNCHED_DEX_DATA_TYPES : TRADE_DATA_TYPES, data);
            const token = lowerAddr(eventName === 'LaunchedToDEX' ? d[0] : d[1]);
            return this._nonBnbQuoteTokens.has(token) || this._sessionCreatedTokens.has(token);
        } catch {
            return false;
        }
    }

    /**
     * 应用一条 TokenQuoteSet（实时/回放共用）。按 (blockNumber, logIndex) 单调去重：
     * 启动回放与实时订阅存在块重叠窗口，旧事件晚到不得回退新状态。
     * @returns {boolean} 是否实际应用（false=旧事件被忽略）
     */
    _applyQuoteSet(token, quoteToken, blockNumber, logIndex) {
        const last = this._quoteSetBlocks.get(token);
        if (last && (blockNumber < last[0] || (blockNumber === last[0] && logIndex <= last[1]))) {
            return false;
        }
        this._quoteSetBlocks.set(token, [blockNumber, logIndex]);
        if (quoteToken === ZERO_ADDRESS) {
            this._nonBnbQuoteTokens.delete(token); // BNB 计价
        } else {
            this._nonBnbQuoteTokens.set(token, quoteToken);
        }
        return true;
    }

    /**
     * 取 quote→BNB 汇率（TTL 缓存 + stale-while-revalidate + 负缓存 + inflight 去重）。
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
                // stale-while-revalidate：旧值先用（容忍一个 TTL 的汇率滞后），后台刷新；
                // 刷新失败只落负缓存（负缓存过期前后续 tick 跳过，不影响本次返回）
                this._refreshQuoteRate(quote).catch(() => {});
                return { rate: cached.rate };
            }
        }
        return this._awaitQuoteWithStats(this._refreshQuoteRate(quote));
    }

    /** LAT：等待 quote 换算的墙钟时长（TTL 未命中路径；进程统计）。 */
    async _awaitQuoteWithStats(p) {
        const t0 = Date.now();
        try {
            return await p;
        } finally {
            const ms = Math.max(0, Date.now() - t0);
            this.stats.quoteConversionAwaitCount++;
            this.stats.quoteConversionAwaitMsSum += ms;
            if (ms > this.stats.quoteConversionAwaitMsMax) this.stats.quoteConversionAwaitMsMax = ms;
        }
    }

    /**
     * 刷新汇率（inflight 去重；同 quote 并发共享同一 Promise——注册序即完成序，
     * 同 token 的 tick 序列在换算点保序）。内部全 catch 绝不 reject：
     * _processLog 的 await 段需要这层保护（unhandled rejection 会崩 watcher）。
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
                this.logger.warn('', 'FlapAnkrWsCollector',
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
     * 链上汇率三级源（2026-09-30 wTCENTx 案前仅 V2）：
     * ① PancakeSwap V2 quote/WBNB getPair → getReserves（不变，主源）
     * ② V3 quote/WBNB 各 fee 档 → liquidity>0 中最深池 slot0（零流动性挂价池不可信）
     * ③ V3 quote/USDT 各 fee 档（同上门槛）→ USDT 价 ÷ bnbUsd → BNB 价
     * rate = 1 quote 值多少 BNB；三级全 miss → null。
     */
    async _fetchQuoteRateFromRpc(quote) {
        this._ensurePcsContracts();
        const rateV2 = await this._fetchQuoteRateV2(quote);
        if (rateV2 != null) return rateV2;
        const rateV3Wbnb = await this._fetchQuoteRateV3(quote, WBNB_BSC);
        if (rateV3Wbnb != null) return rateV3Wbnb;
        const bnbUsd = this._bnbUsd;
        if (bnbUsd <= 0) return null; // USDT 中转依赖 bnbUsd；未就绪走负缓存，下周期重试
        const usdtPerQuote = await this._fetchQuoteRateV3(quote, USDT_BSC);
        if (usdtPerQuote == null) return null;
        return usdtPerQuote / bnbUsd;
    }

    /** 惰性创建换算用 provider + V2/V3 factory 合约 */
    _ensurePcsContracts() {
        if (this._pcsFactoryContract) return;
        const { BlockchainConfig } = require('../utils/BlockchainConfig');
        const rpcUrl = BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl;
        this._pcsProvider = new ethers.JsonRpcProvider(rpcUrl);
        this._pcsFactoryContract = new ethers.Contract(PCS_V2_FACTORY, FACTORY_ABI, this._pcsProvider);
        this._pcsV3FactoryContract = new ethers.Contract(PCS_V3_FACTORY, V3_FACTORY_ABI, this._pcsProvider);
    }

    /**
     * 源①：PancakeSwap V2 quote/WBNB 池 reserves。
     * rate = WBNB 储备 / quote 储备（各自按 decimals 归一到 whole-token 单位）。
     * 无池（零地址）/储备为 0 → null。
     */
    /**
     * V2 池 WBNB 侧储备（wei）是否低于灰尘门槛（minBnb 单位 BNB）。纯函数，单测锁边界。
     * T111 MAX/METAB 案：事故池 WBNB 储备 1.4e-5 BNB，挂价 rate=2.0966（真实 ≈0.87），
     * 虚高 2.4 倍污染全部同 quote 盘 tick——储备过小的池挂价无市场意义，不可当主源。
     */
    static isDustV2WbnbReserve(wbnbReserveWei, minBnb = 0.01) {
        const minWei = BigInt(Math.round(Number(minBnb) * 1e18));
        return BigInt(wbnbReserveWei) < minWei;
    }

    async _fetchQuoteRateV2(quote) {
        const pair = await this._pcsFactoryContract.getPair(quote, WBNB_BSC);
        if (!pair || pair === ethers.ZeroAddress) return null; // quote 未上 PCS V2 对 WBNB 池
        const pairContract = new ethers.Contract(pair, PAIR_ABI, this._pcsProvider);
        const [reserves, token0] = await Promise.all([pairContract.getReserves(), pairContract.token0()]);
        const [reserve0, reserve1] = reserves; // bigint（uint112）
        if (reserve0 === 0n || reserve1 === 0n) return null; // 无流动性
        const quoteIsToken0 = lowerAddr(token0) === quote;
        const wbnbReserve = quoteIsToken0 ? reserve1 : reserve0;
        if (FlapAnkrWsCollector.isDustV2WbnbReserve(wbnbReserve, this._v2MinWbnbReserve)) {
            this.stats.v2DustPairDowngraded++;
            this.logger.debug('', 'FlapAnkrWsCollector',
                `V2 pair WBNB 储备过小（灰尘池挂价不可信，降级 V3）: quote=${quote} wbnbReserve=${ethers.formatEther(wbnbReserve)}`);
            return null;
        }
        const decimals = await this._quoteDecimalsOf(quote);
        const decExp = 10n ** BigInt(decimals);
        const rate = quoteIsToken0
            ? Number(reserve1 * decExp) / Number(reserve0 * 10n ** 18n) // token0=quote → r1 是 WBNB
            : Number(reserve0 * decExp) / Number(reserve1 * 10n ** 18n); // token0=WBNB → r0 是 WBNB
        return rate > 0 ? rate : null;
    }

    /**
     * 源②③：PancakeSwap V3 quote/other（WBNB 或 USDT）各 fee 档。
     * liquidity>0 的池中取 liquidity 最大者（同一对 token 的 L 量纲可比），
     * slot0 sqrtPriceX96 换算 other-per-quote（decimals 归一）。
     * @returns {Promise<number|null>} other 计价的 1 quote 价格；无可用池 → null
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
        // V3 价格 = (sqrtP/2^96)^2 = token1_raw/token0_raw（sqrtP ~2e26，Number 相对误差 1e-16 级）
        const raw = Math.pow(Number(sqrtP) / Math.pow(2, 96), 2);
        const decimals = await this._quoteDecimalsOf(quote);
        const otherDecimals = 18; // WBNB 恒 18；BSC USDT(0x55d3…) 也是 18
        let otherPerQuote;
        if (lowerAddr(token0) === quote) {
            otherPerQuote = raw * Math.pow(10, decimals - otherDecimals); // token1=other
        } else {
            otherPerQuote = 1 / (raw * Math.pow(10, otherDecimals - decimals)); // token0=other，raw=quote_per_other
        }
        if (!(otherPerQuote > 0)) return null;
        this.logger.info('', 'FlapAnkrWsCollector',
            `quote 汇率源=PCS V3 ${other === USDT_BSC ? 'USDT 中转' : 'WBNB'}: quote=${quote} pool=${best.pool} fee=${best.fee} rate(other)=${otherPerQuote}`);
        return otherPerQuote;
    }

    /** quote 币 decimals（缓存；provider 由 _fetchQuoteRateFromRpc 先行创建） */
    async _quoteDecimalsOf(quote) {
        let dec = this._quoteDecimalsCache.get(quote);
        if (dec !== undefined) return dec;
        const erc20 = new ethers.Contract(quote, ERC20_DECIMALS_ABI, this._pcsProvider);
        dec = Number(await erc20.decimals());
        this._quoteDecimalsCache.set(quote, dec);
        return dec;
    }

    /**
     * 启动回放调度：失败退避重试（30s 起 ×2 上限 5min，不设轮次上限）。
     * 回放缺失不是无害缺口——窗口内 trade 事件计价无法判定，一律暂存（见 _processLog
     * 的回放缺口保护）；重试到成功后 _flushPendingDuringBackfill 按序重放，数据不丢。
     * _applyQuoteSet 的 (block,logIndex) 单调去重保证重跑幂等（182 实测 ankr getLogs
     * 批量限流 -32005 即此设计依据）。成功即静默（完成日志在 _backfillQuoteSets 内）。
     */
    _scheduleQuoteBackfill(retryDelayMs = 0) {
        this._backfillQuoteSets().catch((err) => {
            const nextDelayMs = retryDelayMs === 0 ? 30000 : Math.min(retryDelayMs * 2, 300000);
            this.logger.warn('', 'FlapAnkrWsCollector',
                `TokenQuoteSet 启动回放失败(${Math.round(nextDelayMs / 1000)}s 后重试): ${err.message}`);
            this._quoteBackfillRetryTimer = setTimeout(
                () => this._scheduleQuoteBackfill(nextDelayMs), nextDelayMs);
        });
    }

    /**
     * 回放 RPC 端点解析：config `backfillRpcUrl` = 'ankrFromEnv'（从 ANKR_WS_URL /
     * ANKR_API_KEY 推导 ankr HTTP 端点）| 显式 url | null（回退主 rpcUrl）。
     * 182 实证：主 rpcUrl（binance dataseed）对 eth_getLogs 恒 -32005 限流
     * （batch 与单发都拒），ankr 带 key 323ms/2000 块。
     */
    _resolveBackfillRpcUrl() {
        if (this._quoteBackfillRpcUrl === 'ankrFromEnv') {
            const wsUrl = process.env.ANKR_WS_URL || '';
            const wsKey = wsUrl.split('/').pop();
            // 无 key 的 wss://rpc.ankr.com/bsc/ws 尾段 'ws' 不是 key——合格才用，否则回退 ANKR_API_KEY
            const key = (wsKey && wsKey.length >= 20 ? wsKey : '')
                || (process.env.ANKR_API_KEY && process.env.ANKR_API_KEY.length >= 20 ? process.env.ANKR_API_KEY : '');
            if (key) return `https://rpc.ankr.com/bsc/${key}`;
            return null;
        }
        return this._quoteBackfillRpcUrl || null;
    }

    /**
     * 启动回放：先从 wss_events 加载持久 QuoteSet 终态映射（水位），再 getLogs 增量补
     * [水位-100, head] 的停机缺口。DB 无持久映射（首启）→ fullBackfillMinutes 全量窗。
     * 只补表不补 tick——历史缺口不回填（WSS 本就不回放），回放只为让后续实时 tick 判对计价。
     * 成功后置 settled 并重放回放窗口内暂存的 trade/graduation 事件（此时映射已完整）。
     */
    async _backfillQuoteSets() {
        const { BlockchainConfig } = require('../utils/BlockchainConfig');
        const rpcUrl = this._resolveBackfillRpcUrl() || BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl;
        const provider = this._makeBackfillProvider(rpcUrl);
        const toBlock = await provider.getBlockNumber();
        let watermark = null;
        try {
            watermark = await this._loadQuoteMapFromDb();
        } catch (err) {
            throw new Error(`QuoteSet 持久映射加载失败: ${err.message}`); // 走退避重试（不带着空表回放冒充）
        }
        const fromBlock = watermark != null
            ? Math.max(0, watermark - 100) // 增量：水位-100 重叠防边界（_applyQuoteSet 单调去重兜底）
            : Math.max(0, toBlock - Math.ceil(this._quoteFullBackfillMinutes * QUOTE_BACKFILL_BLOCKS_PER_MIN));
        const logs = await this._fetchQuoteSetLogs(provider, fromBlock, toBlock);
        this._applyQuoteSetLogs(logs);
        this.logger.info('', 'FlapAnkrWsCollector',
            `TokenQuoteSet 启动回放完成: blocks ${fromBlock}→${toBlock}${watermark != null ? `（水位=${watermark} 增量）` : '（DB空·全量窗）'} events=${logs.length} applied后非BNB计价=${this._nonBnbQuoteTokens.size} rpc=${new URL(rpcUrl).host}`);
        await this._flushPendingDuringBackfill();
    }

    /** 回放 provider 工厂（单测打桩点）——batchMaxCount=1：RPC 请求不打 JSON-RPC batch
     *  （getLogs in batch 是独立限流面）；staticNetwork 56 免网络 detect 往返 */
    _makeBackfillProvider(rpcUrl) {
        return new ethers.JsonRpcProvider(rpcUrl, 56, { batchMaxCount: 1 });
    }

    /**
     * 从 wss_events 加载持久 QuoteSet（kind='token_quote_set', platform='flap'）重建终态
     * 映射。DB 行序不保证块序——内存按 (blockNumber, logIndex) 排序后逐条应用（排序后
     * 天然单调，终态=最后一条）。零地址（BNB 计价）行也参与排序（压制更早的非零记录）但
     * 不进映射表。@returns {Promise<number|null>} 水位块（无行则 null）
     */
    async _loadQuoteMapFromDb() {
        let supabase = this._supabase;
        if (!supabase) {
            const { dbManager } = require('../services/dbManager');
            supabase = dbManager.getClient();
        }
        const rows = [];
        let afterId = 0;
        for (;;) {
            const { data: page, error } = await supabase.from('wss_events')
                .select('id, payload')
                .eq('kind', 'token_quote_set')
                .eq('platform', 'flap')
                .gt('id', afterId)
                .order('id', { ascending: true })
                .limit(1000);
            if (error) throw new Error(error.message);
            if (!page || !page.length) break;
            rows.push(...page);
            afterId = page[page.length - 1].id;
            if (page.length < 1000) break;
        }
        if (!rows.length) return null;
        const sorted = rows
            .map((r) => r.payload || {})
            .filter((p) => p.token && p.quoteToken && Number.isFinite(p.blockNumber) && Number.isFinite(p.logIndex))
            .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex);
        for (const p of sorted) {
            this._applyQuoteSet(lowerAddr(p.token), lowerAddr(p.quoteToken), p.blockNumber, p.logIndex);
        }
        this.stats.quoteSetPersistLoaded = sorted.length;
        const watermark = sorted.length ? sorted[sorted.length - 1].blockNumber : null;
        this.logger.info('', 'FlapAnkrWsCollector',
            `QuoteSet 持久映射加载: ${sorted.length} 条 → 非BNB计价=${this._nonBnbQuoteTokens.size} 水位=${watermark}`);
        return watermark;
    }

    /**
     * 重放回放窗口内暂存的事件（_backfillQuoteSets 成功后调用；此时计价映射已重建，
     * _processLog 走正常管线：换算/去重/emitTick 全生效）。串行按暂存序重放保 tick 顺序。
     * settled 置位在此处（early return 前）：调 flush 即意味着回放已成功——无论窗口内
     * 是否有暂存事件，此后实时事件都不再暂存。独立 catch：回放本身已成功，重放失败
     * 不应触发回放重试（重试只是再跑一遍 getLogs）。
     */
    async _flushPendingDuringBackfill() {
        this._quoteBackfillSettled = true;
        if (!this._pendingDuringBackfill.length) return;
        const pending = this._pendingDuringBackfill;
        this._pendingDuringBackfill = [];
        this.stats.pendingDuringBackfill = 0;
        this.logger.info('', 'FlapAnkrWsCollector',
            `回放缺口暂存重放开始: ${pending.length} 条（含 BNB 盘/非 BNB 盘 trade 与 graduation）`);
        try {
            for (const item of pending) {
                await this._processLog(item.logEntry, item.blockTimeSec);
            }
            this.stats.pendingBackfillFlushed += pending.length;
            this.logger.info('', 'FlapAnkrWsCollector',
                `回放缺口暂存重放完成: ${pending.length} 条（换算=${this.stats.quoteConverted}）`);
        } catch (err) {
            this.logger.error('', 'FlapAnkrWsCollector',
                `回放缺口暂存重放中断: ${err.message}（已重放条数不计入 flushed，剩余丢弃——单条 _processLog 内部有全 catch，此为防御层）`);
        }
    }

    /** 分块 getLogs（规避 RPC 单次块深上限）；按块序拼接；chunk 间 500ms 摊开（ankr 批量限流） */
    async _fetchQuoteSetLogs(provider, fromBlock, toBlock) {
        const CHUNK = 2000;
        const topic0 = ethers.id(EVENT_SIGS.TokenQuoteSet);
        const out = [];
        for (let start = fromBlock; start <= toBlock; start += CHUNK) {
            const end = Math.min(start + CHUNK - 1, toBlock);
            const logs = await provider.getLogs({
                address: this._portal,
                topics: [topic0],
                fromBlock: start,
                toBlock: end,
            });
            out.push(...logs);
            if (end < toBlock) await new Promise((r) => setTimeout(r, 500));
        }
        return out;
    }

    /** 应用回放日志（与实时共用 _applyQuoteSet 的单调去重） */
    _applyQuoteSetLogs(logs) {
        let applied = 0;
        for (const log of logs) {
            const d = ethers.AbiCoder.defaultAbiCoder().decode(QUOTE_SET_DATA_TYPES, log.data);
            if (this._applyQuoteSet(lowerAddr(d[0]), lowerAddr(d[1]),
                parseInt(log.blockNumber, 16), parseInt(log.logIndex, 16))) {
                applied++;
            }
        }
        this.stats.quoteSetBackfilled = applied;
    }

    // ═══════════════ TokenCreated：发现 ═══════════════


    /** TokenCreated data → info（实时订阅与启动回填共用同一形状） */
    _parseTokenCreatedInfo(data, blockNumber, blockTimeMs, txHash) {
        const d = ethers.AbiCoder.defaultAbiCoder().decode(CREATE_DATA_TYPES, data);
        const token = lowerAddr(d[3]);
        return {
            eventTsSec: Number(d[0]), // 事件自带秒级时间戳，仅存档（年龄统一用块时间）
            creator: lowerAddr(d[1]),
            nonce: d[2].toString(),
            token,
            name: d[4],
            symbol: d[5],
            meta: d[6], // IPFS 元数据 URL
            taxToken: token.endsWith('7777'), // 税币地址后缀 7777（标准币 8888）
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
            this.logger.warn('', 'FlapAnkrWsCollector',
                `TokenCreate 启动回填失败（不影响实时采集）: ${err.message}`);
        });
    }

    _resolveTokenCreateBackfillRpcUrl() {
        if (this._tokenCreateBackfillCfg.rpcUrl) return this._tokenCreateBackfillCfg.rpcUrl;
        const ankr = resolveAnkrHttpFromEnv();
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
        return await backfillMissedTokenCreates({
            platform: 'flap',
            moduleName: 'FlapAnkrWsCollector',
            addresses: [this._portal],
            topic0: ethers.id(EVENT_SIGS.TokenCreated),
            decodeLog: (logLike, blockTimeMs) => this._parseTokenCreatedInfo(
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
                totalSupply: FLAP_TOTAL_SUPPLY,
                name: info.name,
                symbol: info.symbol,
                creatorAddress: info.creator,
                // T304 dev 筹码两键识别锚：创建交易哈希（创建交易内买入 tick 的钱包=dev 钱包）
                createTxHash: info.txHash || null,
                // 平台维度（factors.platform 路由门 / FA per-token 毕业锚判 state.platform==='flap'）：
                // watcher 时代由 SharedTickConsumer._applyEvent 注入，collector 直喂 FA 后自带
                platform: 'flap',
            });
        }

        const existing = this.tokenPool ? this.tokenPool.getToken(info.token, 'bsc') : null;
        if (!existing && this.tokenPool) {
            const added = this.tokenPool.addToken({
                token: info.token,
                chain: 'bsc',
                platform: 'flap',
                data_source: 'wss',
                name: info.name || '',
                symbol: info.symbol || '',
                created_at: Math.floor(info.blockTimeMs / 1000),
                current_price_usd: null,
                creator_address: info.creator,
            });
            if (added) {
                this.stats.tokensAddedToPool++;
                this.logger.info('', 'FlapAnkrWsCollector',
                    `新代币入池: ${info.symbol || info.name || ''} ${info.token}${info.taxToken ? ' [税币]' : ''} creator=${info.creator} block=${info.blockNumber}`);
            }
        }

        if (this._callbacks.onTokenCreate) {
            this._callbacks.onTokenCreate(info);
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
            platform: 'flap',
        });

        // 1) TokenPool 价格更新（只对已在池中的代币；USD 价有效才更新）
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
            // （0x1de460…）场景下是 router 合约。resolver 未启用/反查耗尽 → NULL；EOA 快路 =
            // trader 零延迟；合约行 resolve 完成后回推 _pushTickRow（FA 因子路径不受影响）
            sender_address: null,
            price_bnb: decoded.priceBnb,
            price_usd: priceUsd,
            bnb_amount: decoded.bnbAmount,
            token_amount: decoded.tokenAmount,
            price_outlier: false,
            block_number: decoded.blockNumber,
            block_time: new Date(decoded.blockTimeMs).toISOString(),
            received_at: new Date(receivedAt).toISOString(),
            platform: 'flap',
            // 非 BNB 计价盘的计价币（price_bnb/bnb_amount 已按 quote→BNB 汇率换算；BNB 盘 null）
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
     * 尘 tick（< minTickBnb）不进因子计算，仍照常落表；flap 事件无 offers/funds
     * 字段不传（tvl 恒 0，与回测口径一致）。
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
            block_number: decoded.blockNumber,
            timestamp: decoded.blockTimeMs,
            tx_hash: decoded.txHash,
            log_index: decoded.logIndex,
            // flap 非 BNB 计价盘标记（T127）：FA state.quoteToken write-once 捕获 →
            // 毕业阈值学习（per-quote）/PCS 二跳路由消费；curVs 常量锚 2026-11-09 起
            // quote 盘同 FL 常量不再分流。断链事故（2026-11-09）：decoded.quoteToken
            // 在场但此处漏透传 → 实时链 quote 盘票口径失真——与回测 _loadWssTicks
            // 同款断链，单测 _test_backtest_quote_token_passthrough 锁死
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
            block_number: decoded.blockNumber,
            timestamp: decoded.blockTimeMs,
            tx_hash: decoded.txHash,
            log_index: decoded.logIndex,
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
                this.logger.error('', 'FlapAnkrWsCollector',
                    `[TickBuffer高水位] buffer=${len} 阈值=${this._tickAlertThresholdRows} 累计写失败=${this.stats.ticksFlushFailed}——落库速度跟不上，绝不丢行`);
                if (this._onTickBufferHighWatermark) {
                    try { this._onTickBufferHighWatermark(len); } catch { /* 回调失败不影响采集 */ }
                }
            }
        } else if (this._tickBufferHighWatermark) {
            this._tickBufferHighWatermark = false;
            this.logger.info('', 'FlapAnkrWsCollector',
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
                this.logger.warn('', 'FlapAnkrWsCollector',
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
                this.logger.warn('', 'FlapAnkrWsCollector',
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
            this.logger.warn('', 'FlapAnkrWsCollector', `BNB/USD 获取失败(沿用缓存 ${this._bnbUsd}): ${err.message}`);
        }
    }

    // ═══════════════ 心跳与重连 ═══════════════

    _startHeartbeat() {
        this._heartbeatTimer = setInterval(() => {
            if (!this._ws || this._ws.readyState !== WebSocket.OPEN) {
                this.logger.warn('', 'FlapAnkrWsCollector', 'WebSocket 未连接，触发重连');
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
        this.logger.warn('', 'FlapAnkrWsCollector', '强制重连（断流守护触发）');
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

        this.logger.info('', 'FlapAnkrWsCollector',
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
            nonBnbQuoteTracked: this._nonBnbQuoteTokens.size,
            quoteRateCacheSize: this._quoteRates.size,
            uptimeSeconds: this.stats.startTime
                ? Math.floor((Date.now() - this.stats.startTime) / 1000)
                : 0,
            // 未匹配 topic0 的分布（dry-run 验证事件签名覆盖用）
            unknownTopic0: Object.fromEntries(this._unknownTopic0Counts),
        };
    }
}

module.exports = { FlapAnkrWsCollector, TOPIC0_MAP, FLAP_TOTAL_SUPPLY };
