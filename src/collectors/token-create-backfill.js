/**
 * TokenCreate 启动回填（重启/切换空窗补录，2026-12-20 T426）
 *
 * 背景：four.meme TokenManager2 / flap 内盘 Portal 的 collector 只在进程运行期间实时写
 * wss_events kind='token_create'（启动不回放 TokenCreate/TokenCreated）。进程停机/重启
 * 空窗内创建的代币永远缺 token_create 行——回测窗口通道（wss_events token_create 派生
 * token 集）会漏票、覆盖统计会少票。
 *
 * 方案：collector 首次收到 logs 订阅确认后，按 wss_events 里本平台最新 token_create 行的
 * payload.blockNumber 作水位，用 eth_getLogs 回放 [水位 - overlapBlocks, head] 区间的
 * TokenCreate/TokenCreated，解码后对 wss_events 已有 token_address 去重，只把缺口票经
 * callback（引擎侧只做 eventWriter.enqueue('token_create') 持久化）补写 wss_events。
 *
 * 边界（刻意不做）：
 *   - 只补 wss_events 持久行——不注册 tokenPool/FA、不写 experiment_tokens、不播种行环
 *     （空窗期 tick 缺失，历史不完整不能冒充完整；D4 partial 防线不碰）
 *   - 只补 token_create，不补空窗 tick/graduation
 *   - DB 无历史水位时跳过（不拉全史）；区间超 maxBlocks 截断并 warn
 *   - 任何失败只 warn，不阻断 collector 实时订阅
 */

'use strict';

const DEFAULTS = Object.freeze({
    enabled: true,
    maxBlocks: 20000,      // ≈2.5h（BSC 0.45s/块）——覆盖常规重启/切换空窗
    overlapBlocks: 50,     // 水位重叠防边界/同块后到
    chunkBlocks: 5000,     // eth_getLogs 单次块范围（ANKR 实测 5000 可用）
    rpcUrl: null,          // null=由 collector 解析（ANKR HTTP env 优先）
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 配置归一化（缺省/true → 缺省开；false/对象 enabled:false → 关） */
function normalizeTokenCreateBackfillConfig(raw) {
    if (raw === false) return { ...DEFAULTS, enabled: false };
    if (raw === undefined || raw === null || raw === true) return { ...DEFAULTS };
    if (typeof raw !== 'object' || Array.isArray(raw)) {
        throw new Error('tokenCreateBackfill 配置须为对象、boolean 或 false');
    }
    const cfg = { ...DEFAULTS, ...raw };
    if (cfg.enabled !== true && cfg.enabled !== false) {
        throw new Error(`tokenCreateBackfill.enabled 须为 boolean，实际 ${JSON.stringify(cfg.enabled)}`);
    }
    for (const k of ['maxBlocks', 'chunkBlocks']) {
        if (!Number.isInteger(cfg[k]) || cfg[k] <= 0) {
            throw new Error(`tokenCreateBackfill.${k} 须为正整数，实际 ${JSON.stringify(cfg[k])}`);
        }
    }
    if (!Number.isInteger(cfg.overlapBlocks) || cfg.overlapBlocks < 0) {
        throw new Error(`tokenCreateBackfill.overlapBlocks 须为非负整数，实际 ${JSON.stringify(cfg.overlapBlocks)}`);
    }
    if (cfg.rpcUrl !== null && cfg.rpcUrl !== undefined && typeof cfg.rpcUrl !== 'string') {
        throw new Error('tokenCreateBackfill.rpcUrl 须为字符串或 null');
    }
    if (cfg.rpcUrl === undefined) cfg.rpcUrl = null;
    return cfg;
}

/** 回填区块区间规划（纯函数）：[watermark-overlap, head]，超 maxBlocks 截断尾部保留 */
function planTokenCreateBackfillRange({ watermarkBlock, headBlock, overlapBlocks, maxBlocks }) {
    if (!Number.isFinite(watermarkBlock) || watermarkBlock < 0) return null;
    if (!Number.isFinite(headBlock) || headBlock < 0) return null;
    let fromBlock = Math.max(0, Math.floor(watermarkBlock) - overlapBlocks);
    const toBlock = Math.floor(headBlock);
    if (fromBlock > toBlock) return null;
    let truncated = false;
    if (toBlock - fromBlock + 1 > maxBlocks) {
        fromBlock = toBlock - maxBlocks + 1;
        truncated = true;
    }
    return { fromBlock, toBlock, truncated };
}

/** ANKR HTTP 端点推导（ANKR_WS_URL 尾段 key 合格优先，否则 ANKR_API_KEY） */
function resolveAnkrHttpFromEnv() {
    const wsUrl = process.env.ANKR_WS_URL || '';
    const wsKey = wsUrl.split('/').pop();
    const key = (wsKey && wsKey.length >= 20 ? wsKey : '')
        || (process.env.ANKR_API_KEY && process.env.ANKR_API_KEY.length >= 20 ? process.env.ANKR_API_KEY : '');
    return key ? `https://rpc.ankr.com/bsc/${key}` : null;
}

/** 读本平台最新 token_create 的块号水位（DB 空/缺 blockNumber → null 跳过） */
async function loadTokenCreateWatermark(supabase, platform) {
    const { data, error } = await supabase.from('wss_events')
        .select('payload, block_time')
        .eq('kind', 'token_create')
        .eq('platform', platform)
        .order('block_time', { ascending: false })
        .limit(1);
    if (error) throw new Error(`读取 token_create 水位失败: ${error.message}`);
    const row = data && data[0];
    if (!row) return null;
    const bn = row.payload && Number(row.payload.blockNumber);
    if (!Number.isFinite(bn) || bn <= 0) return null;
    return Math.floor(bn);
}

async function mapWithConcurrency(items, concurrency, fn) {
    let idx = 0;
    const workers = [];
    const n = Math.min(concurrency, items.length);
    for (let w = 0; w < n; w++) {
        workers.push((async () => {
            while (idx < items.length) {
                const i = idx++;
                await fn(items[i], i);
            }
        })());
    }
    await Promise.all(workers);
}

/**
 * 执行 TokenCreate 启动回填。
 * @param {Object} opts
 * @param {string} opts.platform  'fourmeme' | 'flap'
 * @param {string} opts.moduleName  日志模块名
 * @param {string[]} opts.addresses  事件合约地址
 * @param {string} opts.topic0  TokenCreate/TokenCreated topic0
 * @param {(log:Object, blockTimeMs:number)=>Object|null} opts.decodeLog  返回 info 形状（同实时回调）
 * @param {{onBackfillTokenCreate:Function}} opts.callbacks
 * @param {Object} opts.logger
 * @param {Object} opts.config  normalize 后的配置
 * @param {Object} opts.provider  ethers Provider（getBlockNumber/getLogs/getBlock）
 * @param {Object} opts.supabase  Supabase client
 * @param {boolean} [opts.dryRun]
 * @returns {Promise<Object>} 汇总 / {skipped}
 */
async function backfillMissedTokenCreates(opts) {
    const {
        platform, moduleName, addresses, topic0, decodeLog, callbacks, logger,
        config, provider, supabase, dryRun,
    } = opts;
    if (dryRun) return { skipped: 'dry_run' };
    const cfg = config || DEFAULTS;
    if (!cfg.enabled) return { skipped: 'disabled' };
    if (!Array.isArray(addresses) || !addresses.length) return { skipped: 'no_address' };
    if (!callbacks || typeof callbacks.onBackfillTokenCreate !== 'function') return { skipped: 'no_callback' };
    if (!provider) throw new Error('TokenCreate 回填缺少 provider');
    if (!supabase) throw new Error('TokenCreate 回填缺少 supabase client');

    let watermark = null;
    let head;
    let range;
    if (opts.rangeOverride) {
        const fromBlock = Math.floor(Number(opts.rangeOverride.fromBlock));
        const toBlock = Math.floor(Number(opts.rangeOverride.toBlock));
        if (!Number.isFinite(fromBlock) || !Number.isFinite(toBlock) || fromBlock < 0 || fromBlock > toBlock) {
            throw new Error(`TokenCreate 回填 rangeOverride 非法: ${JSON.stringify(opts.rangeOverride)}`);
        }
        head = toBlock;
        range = { fromBlock, toBlock, truncated: false };
    } else {
        watermark = await loadTokenCreateWatermark(supabase, platform);
        if (watermark == null) {
            logger.info('', moduleName, 'TokenCreate 启动回填跳过：DB 无历史 token_create 水位');
            return { skipped: 'no_watermark' };
        }
        head = await provider.getBlockNumber();
        range = planTokenCreateBackfillRange({
            watermarkBlock: watermark,
            headBlock: head,
            overlapBlocks: cfg.overlapBlocks,
            maxBlocks: cfg.maxBlocks,
        });
        if (!range) {
            logger.info('', moduleName, `TokenCreate 启动回填跳过：无回填区间（水位=${watermark} head=${head}）`);
            return { skipped: 'empty_range', watermark, head };
        }
    }
    if (range.truncated) {
        logger.warn('', moduleName,
            `TokenCreate 启动回填区间超过 maxBlocks=${cfg.maxBlocks}，已截断: blocks ${range.fromBlock}→${range.toBlock}（水位=${watermark} head=${head}）`);
    }

    // getLogs 分块（全量成功才写，避免半截写入后水位前移永久漏前段）
    const logs = [];
    for (let s = range.fromBlock; s <= range.toBlock; s += cfg.chunkBlocks) {
        const e = Math.min(range.toBlock, s + cfg.chunkBlocks - 1);
        let chunk = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                chunk = await provider.getLogs({ address: addresses, fromBlock: s, toBlock: e, topics: [topic0] });
                lastErr = null;
                break;
            } catch (err) {
                lastErr = err;
                if (attempt < 3) await sleep(250 * attempt);
            }
        }
        if (lastErr) throw new Error(`getLogs ${s}-${e} 失败: ${lastErr.message}`);
        if (Array.isArray(chunk) && chunk.length) logs.push(...chunk);
    }

    if (!logs.length) {
        logger.info('', moduleName,
            `TokenCreate 启动回填完成: blocks ${range.fromBlock}→${range.toBlock}${range.truncated ? '（截断）' : ''} ${watermark != null ? `水位=${watermark}` : '区间覆写'} 链上事件=0 回填补写=0`);
        return { fromBlock: range.fromBlock, toBlock: range.toBlock, truncated: range.truncated, watermark, logs: 0, decoded: 0, existing: 0, inserted: 0, decodeFailed: 0 };
    }

    // 块时间戳（每唯一块一次 getBlock，有限并发）
    const blockNumbers = [...new Set(logs.map((l) => Number(l.blockNumber)).filter((n) => Number.isFinite(n)))];
    const blockTs = new Map();
    await mapWithConcurrency(blockNumbers, 8, async (bn) => {
        let blk = null;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try { blk = await provider.getBlock(bn); lastErr = null; break; }
            catch (err) { lastErr = err; if (attempt < 3) await sleep(200 * attempt); }
        }
        if (lastErr || !blk) throw new Error(`getBlock ${bn} 失败: ${lastErr ? lastErr.message : 'empty'}`);
        blockTs.set(bn, Number(blk.timestamp));
    });

    // 解码（归一成与 WSS logEntry 一致的 hex 字段形状，复用 collector 解码器）
    const decoded = [];
    const seenToken = new Set();
    let decodeFailed = 0;
    for (const raw of logs) {
        const bn = Number(raw.blockNumber);
        const ts = blockTs.get(bn);
        if (!Number.isFinite(ts)) { decodeFailed++; continue; }
        const logLike = {
            address: raw.address,
            topics: raw.topics,
            data: raw.data,
            blockNumber: '0x' + bn.toString(16),
            logIndex: '0x' + Number(raw.logIndex || 0).toString(16),
            transactionHash: raw.transactionHash,
        };
        let info = null;
        try {
            info = decodeLog(logLike, ts * 1000);
        } catch (err) {
            decodeFailed++;
            logger.warn('', moduleName, `TokenCreate 回填解码失败 block=${bn} tx=${raw.transactionHash}: ${err.message}`);
            continue;
        }
        if (!info || !info.token) { decodeFailed++; continue; }
        const key = String(info.token).toLowerCase();
        if (seenToken.has(key)) continue;
        seenToken.add(key);
        decoded.push(info);
    }

    // DB 已有 token_create 去重（幂等：与实时写入重叠/重跑不产生重复行）
    const existing = new Set();
    const tokenList = decoded.map((i) => String(i.token).toLowerCase());
    for (let i = 0; i < tokenList.length; i += 50) {
        const batch = tokenList.slice(i, i + 50);
        const { data, error } = await supabase.from('wss_events')
            .select('token_address')
            .eq('kind', 'token_create')
            .in('token_address', batch);
        if (error) throw new Error(`查询已有 token_create 失败: ${error.message}`);
        for (const r of data || []) existing.add(String(r.token_address).toLowerCase());
    }
    const missing = decoded.filter((i) => !existing.has(String(i.token).toLowerCase()));
    for (const info of missing) {
        await callbacks.onBackfillTokenCreate(info);
    }
    const summary = {
        fromBlock: range.fromBlock,
        toBlock: range.toBlock,
        truncated: range.truncated,
        watermark,
        logs: logs.length,
        decoded: decoded.length,
        existing: decoded.length - missing.length,
        inserted: missing.length,
        decodeFailed,
    };
    logger.info('', moduleName,
        `TokenCreate 启动回填完成: blocks ${range.fromBlock}→${range.toBlock}${range.truncated ? '（截断）' : ''} ${watermark != null ? `水位=${watermark}` : '区间覆写'} 链上事件=${logs.length} 已存在=${summary.existing} 回填补写=${summary.inserted} 解码失败=${decodeFailed}`);
    return summary;
}

module.exports = {
    TOKEN_CREATE_BACKFILL_DEFAULTS: DEFAULTS,
    normalizeTokenCreateBackfillConfig,
    planTokenCreateBackfillRange,
    resolveAnkrHttpFromEnv,
    loadTokenCreateWatermark,
    backfillMissedTokenCreates,
};
