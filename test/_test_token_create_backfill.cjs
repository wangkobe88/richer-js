#!/usr/bin/env node
/**
 * TokenCreate 启动回填单测（2026-12-20 T426；零 DB 零网络）
 *
 * 覆盖：
 *   A 配置归一化 / 区间规划（重叠、maxBlocks 截断、水位缺失/异常）
 *   B backfillMissedTokenCreates：水位查询 → 分块 getLogs → 块时间 → 解码归一 →
 *     DB 已有去重（含批内重复/已存在票）→ callback 仅补缺口
 *   C 无水位 / disabled / dryRun / 无回调 → 零 RPC 跳过
 *   D maxBlocks 截断 warn
 *   E getLogs 失败重试耗尽 → 全量失败不写（避免半截写入后水位前移永久漏前段）
 *   F 解码异常记 decodeFailed 不抛
 *   G 真实 collector 解码器集成（fourmeme TokenCreate / flap TokenCreated）→ info 形状与实时一致
 *   H 订阅确认 id=2 只触发一次（重连/重复确认不重跑）
 *   I 引擎接线源码锁：onBackfillTokenCreate 只 enqueue('token_create')，不调 _handleNewToken
 *
 * 运行：node test/_test_token_create_backfill.cjs
 */

'use strict';
const path = require('path');
const fs = require('fs');
const { ethers } = require('ethers');
const ROOT = path.resolve(__dirname, '..');
const {
    TOKEN_CREATE_BACKFILL_DEFAULTS,
    normalizeTokenCreateBackfillConfig,
    planTokenCreateBackfillRange,
    backfillMissedTokenCreates,
} = require(path.join(ROOT, 'src/collectors/token-create-backfill.js'));

let passed = 0;
function ok(cond, label, detail) {
    if (!cond) throw new Error(`FAIL: ${label}${detail !== undefined ? ` | ${detail}` : ''}`);
    passed++;
    console.log(`  ✅ ${label}`);
}

const silentLogger = { info() {}, warn() {}, error() {}, debug() {} };
function makeLogger() {
    const logs = { info: [], warn: [], error: [] };
    return {
        logs,
        info: (...a) => logs.info.push(a.join(' ')),
        warn: (...a) => logs.warn.push(a.join(' ')),
        error: (...a) => logs.error.push(a.join(' ')),
        debug() {},
    };
}

function makeMockSupabase({ latestRow = null, existingAddresses = [], watermarkError = null, existingError = null } = {}) {
    const calls = [];
    return {
        calls,
        from(table) {
            const q = { table, select: null, ops: [] };
            const builder = {
                select(cols) { q.select = cols; return builder; },
                eq(col, v) { q.ops.push(['eq', col, v]); return builder; },
                in(col, vals) { q.ops.push(['in', col, vals]); return builder; },
                order(col, opts) { q.ops.push(['order', col, opts]); return builder; },
                limit(n) { q.ops.push(['limit', n]); return builder; },
                then(resolve, reject) {
                    try {
                        calls.push(q);
                        const inOp = q.ops.find((o) => o[0] === 'in');
                        if (inOp) {
                            if (existingError) return resolve({ data: null, error: { message: existingError } });
                            const vals = inOp[2];
                            const data = (existingAddresses || [])
                                .filter((a) => vals.includes(a))
                                .map((a) => ({ token_address: a }));
                            return resolve({ data, error: null });
                        }
                        if (watermarkError) return resolve({ data: null, error: { message: watermarkError } });
                        return resolve({ data: latestRow ? [latestRow] : [], error: null });
                    } catch (e) { reject(e); }
                },
            };
            return builder;
        },
    };
}

function makeMockProvider({ head = 1000, logs = [], blocks = {}, failChunk = null } = {}) {
    const calls = { getBlockNumber: 0, getLogs: [], getBlock: [] };
    return {
        calls,
        async getBlockNumber() { calls.getBlockNumber++; return head; },
        async getLogs({ address, fromBlock, toBlock, topics }) {
            calls.getLogs.push({ address, fromBlock, toBlock, topics });
            if (typeof failChunk === 'function' && failChunk(fromBlock, toBlock)) {
                throw new Error('rpc rate limited');
            }
            return logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock);
        },
        async getBlock(bn) {
            calls.getBlock.push(bn);
            if (!(bn in blocks)) throw new Error(`no block ${bn}`);
            return { number: bn, timestamp: blocks[bn] };
        },
    };
}

async function main() {
    // ============ A 配置 / 区间规划 ============
    console.log('\n[A] 配置归一化与区间规划');
    {
        const d = normalizeTokenCreateBackfillConfig(undefined);
        ok(d.enabled === true && d.maxBlocks === TOKEN_CREATE_BACKFILL_DEFAULTS.maxBlocks
            && d.overlapBlocks === TOKEN_CREATE_BACKFILL_DEFAULTS.overlapBlocks
            && d.chunkBlocks === TOKEN_CREATE_BACKFILL_DEFAULTS.chunkBlocks
            && d.rpcUrl === null, 'A1 缺省 enabled=true + 默认窗口/分块/重叠');
        ok(normalizeTokenCreateBackfillConfig(false).enabled === false, 'A2 false → 关');
        ok(normalizeTokenCreateBackfillConfig({ enabled: false }).enabled === false, 'A3 对象 enabled:false → 关');
        ok(normalizeTokenCreateBackfillConfig(true).enabled === true, 'A4 true → 开');
        let threw = false;
        try { normalizeTokenCreateBackfillConfig({ maxBlocks: 0 }); } catch { threw = true; }
        ok(threw, 'A5 maxBlocks=0 → throw');
        threw = false;
        try { normalizeTokenCreateBackfillConfig({ overlapBlocks: -1 }); } catch { threw = true; }
        ok(threw, 'A6 overlapBlocks<0 → throw');
        threw = false;
        try { normalizeTokenCreateBackfillConfig({ enabled: 'yes' }); } catch { threw = true; }
        ok(threw, 'A7 enabled 非 boolean → throw');

        const r1 = planTokenCreateBackfillRange({ watermarkBlock: 1000, headBlock: 1100, overlapBlocks: 50, maxBlocks: 20000 });
        ok(r1.fromBlock === 950 && r1.toBlock === 1100 && r1.truncated === false, 'A8 水位-重叠 → [950,1100]');
        const r2 = planTokenCreateBackfillRange({ watermarkBlock: 1000, headBlock: 1100, overlapBlocks: 50, maxBlocks: 100 });
        ok(r2.fromBlock === 1001 && r2.toBlock === 1100 && r2.truncated === true, 'A9 超 maxBlocks → 截断尾部 [1001,1100]');
        ok(planTokenCreateBackfillRange({ watermarkBlock: null, headBlock: 1100, overlapBlocks: 50, maxBlocks: 100 }) === null, 'A10 水位 null → null');
        ok(planTokenCreateBackfillRange({ watermarkBlock: 100, headBlock: 1100, overlapBlocks: 50, maxBlocks: 20000 }).fromBlock === 50, 'A11 水位<重叠 → 钳 0 以上');
        ok(planTokenCreateBackfillRange({ watermarkBlock: 5, headBlock: 1100, overlapBlocks: 50, maxBlocks: 20000 }).fromBlock === 0, 'A12 watermark-overlap 负 → 0');
        ok(planTokenCreateBackfillRange({ watermarkBlock: 1200, headBlock: 1100, overlapBlocks: 10, maxBlocks: 20000 }) === null,
            'A13 水位超前（fromBlock>head）→ null');
        ok(planTokenCreateBackfillRange({ watermarkBlock: 2000, headBlock: 1100, overlapBlocks: 10, maxBlocks: 20000 }) === null, 'A14 区间倒挂 → null');
    }

    // ============ B 回填主流程 ============
    console.log('\n[B] 回填主流程：分块 / 块时间 / 去重 / 只补缺口');
    {
        const TOKEN_A = '0x' + 'aa'.repeat(20);
        const TOKEN_B = '0x' + 'bb'.repeat(20);
        const TOKEN_C = '0x' + 'cc'.repeat(20);
        const logger = makeLogger();
        const supabase = makeMockSupabase({
            latestRow: { payload: { blockNumber: 1000 }, block_time: '2026-12-20T01:00:00+00:00' },
            existingAddresses: [TOKEN_A.toLowerCase()],
        });
        const logData = (tag) => ethers.AbiCoder.defaultAbiCoder().encode(['uint256'], [tag]);
        const logs = [
            { address: '0xcontract', topics: ['0xtopic'], data: logData(1), blockNumber: 995, logIndex: 1, transactionHash: '0xtxA' },
            { address: '0xcontract', topics: ['0xtopic'], data: logData(2), blockNumber: 1000, logIndex: 2, transactionHash: '0xtxB' },
            { address: '0xcontract', topics: ['0xtopic'], data: logData(2), blockNumber: 1001, logIndex: 3, transactionHash: '0xtxBdup' },
            { address: '0xcontract', topics: ['0xtopic'], data: logData(3), blockNumber: 1005, logIndex: 4, transactionHash: '0xtxC' },
        ];
        const blocks = { 995: 1700000995, 1000: 1700001000, 1001: 1700001001, 1005: 1700001005 };
        const provider = makeMockProvider({ head: 1010, logs, blocks });
        const seenDecodeCalls = [];
        const inserted = [];
        const res = await backfillMissedTokenCreates({
            platform: 'fourmeme',
            moduleName: 'TestModule',
            addresses: ['0xcontract'],
            topic0: '0xtopic',
            decodeLog: (logLike, blockTimeMs) => {
                seenDecodeCalls.push(logLike);
                const tag = Number(BigInt(logLike.data));
                const map = { 1: TOKEN_A, 2: TOKEN_B, 3: TOKEN_C };
                return { token: map[tag], blockNumber: parseInt(logLike.blockNumber, 16), blockTimeMs, txHash: logLike.transactionHash };
            },
            callbacks: { onBackfillTokenCreate: (info) => { inserted.push(info); } },
            logger,
            config: { enabled: true, maxBlocks: 20000, overlapBlocks: 10, chunkBlocks: 5, rpcUrl: null },
            provider,
            supabase,
        });
        ok(res.fromBlock === 990 && res.toBlock === 1010 && res.truncated === false, 'B1 区间 = [990,1010]（水位 1000-10）');
        ok(provider.calls.getLogs.length === 5, `B2 分块 chunk=5 → 5 次 getLogs（实际 ${provider.calls.getLogs.length}）`);
        ok(provider.calls.getLogs[0].fromBlock === 990 && provider.calls.getLogs[0].toBlock === 994
            && provider.calls.getLogs[4].fromBlock === 1010 && provider.calls.getLogs[4].toBlock === 1010, 'B3 块区间逐段正确');
        ok(provider.calls.getLogs.every((c) => c.address[0] === '0xcontract' && c.topics[0] === '0xtopic'), 'B4 getLogs 带合约地址与 topic0');
        ok(provider.calls.getBlock.length === 4, 'B5 每唯一块 getBlock 一次（4 个唯一块）');
        ok(seenDecodeCalls.length === 4 && seenDecodeCalls.every((l) => /^0x[0-9a-f]+$/.test(l.blockNumber)
            && /^0x[0-9a-f]+$/.test(l.logIndex)), 'B6 传给解码器的 log 归一为 hex blockNumber/logIndex（同 WSS 形状）');
        ok(inserted.length === 2 && inserted.map((i) => i.token).sort().join(',') === [TOKEN_B, TOKEN_C].sort().join(','),
            'B7 只回调缺口票 B/C（A 已存在跳过、B 批内重复去重）');
        ok(inserted.find((i) => i.token === TOKEN_B).blockTimeMs === 1700001000 * 1000, 'B8 blockTimeMs = 块时间戳×1000');
        ok(res.logs === 4 && res.decoded === 3 && res.existing === 1 && res.inserted === 2 && res.decodeFailed === 0,
            'B9 汇总计数正确', JSON.stringify(res));
        ok(logger.logs.info.some((l) => l.includes('TokenCreate 启动回填完成') && l.includes('回填补写=2')), 'B10 完成日志含回填数');
        // DB 查询：1 次水位 + 1 次去重（token 数 3 ≤ 50）
        const inQueries = supabase.calls.filter((q) => q.ops.some((o) => o[0] === 'in'));
        ok(inQueries.length === 1 && inQueries[0].ops.find((o) => o[0] === 'eq' && o[1] === 'kind')[2] === 'token_create',
            'B11 去重查询按 kind=token_create + in(token_address)');
    }

    // ============ C 跳过条件 ============
    console.log('\n[C] 跳过条件（零 RPC / 零 DB 访问）');
    {
        const logger = makeLogger();
        const mkProvider = () => makeMockProvider({ head: 100, logs: [], blocks: {} });
        let p = mkProvider();
        const r1 = await backfillMissedTokenCreates({
            platform: 'flap', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
            decodeLog: () => null, callbacks: { onBackfillTokenCreate: () => {} }, logger,
            config: { enabled: false, maxBlocks: 10, overlapBlocks: 0, chunkBlocks: 5, rpcUrl: null },
            provider: p, supabase: makeMockSupabase(),
        });
        ok(r1.skipped === 'disabled' && p.calls.getBlockNumber === 0, 'C1 disabled → 跳过零 RPC');

        p = mkProvider();
        const r2 = await backfillMissedTokenCreates({
            platform: 'flap', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
            decodeLog: () => null, callbacks: { onBackfillTokenCreate: () => {} }, logger,
            config: { enabled: true, maxBlocks: 10, overlapBlocks: 0, chunkBlocks: 5, rpcUrl: null },
            provider: p, supabase: makeMockSupabase(), dryRun: true,
        });
        ok(r2.skipped === 'dry_run' && p.calls.getBlockNumber === 0, 'C2 dryRun → 跳过零 RPC');

        p = mkProvider();
        const r3 = await backfillMissedTokenCreates({
            platform: 'flap', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
            decodeLog: () => null, callbacks: {}, logger,
            config: { enabled: true, maxBlocks: 10, overlapBlocks: 0, chunkBlocks: 5, rpcUrl: null },
            provider: p, supabase: makeMockSupabase(),
        });
        ok(r3.skipped === 'no_callback' && p.calls.getBlockNumber === 0, 'C3 无回调 → 跳过零 RPC');

        p = mkProvider();
        const r4 = await backfillMissedTokenCreates({
            platform: 'flap', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
            decodeLog: () => null, callbacks: { onBackfillTokenCreate: () => {} }, logger,
            config: { enabled: true, maxBlocks: 10, overlapBlocks: 0, chunkBlocks: 5, rpcUrl: null },
            provider: p, supabase: makeMockSupabase({ latestRow: null }),
        });
        ok(r4.skipped === 'no_watermark' && p.calls.getBlockNumber === 0 && p.calls.getLogs.length === 0,
            'C4 DB 无水位 → 跳过零 RPC');
        ok(logger.logs.info.some((l) => l.includes('无历史 token_create 水位')), 'C5 无水位 info 留痕');
    }

    // ============ D maxBlocks 截断 ============
    console.log('\n[D] 超 maxBlocks 截断 + warn');
    {
        const logger = makeLogger();
        const provider = makeMockProvider({ head: 2000, logs: [], blocks: {} });
        const res = await backfillMissedTokenCreates({
            platform: 'flap', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
            decodeLog: () => null, callbacks: { onBackfillTokenCreate: () => {} }, logger,
            config: { enabled: true, maxBlocks: 100, overlapBlocks: 50, chunkBlocks: 1000, rpcUrl: null },
            provider, supabase: makeMockSupabase({ latestRow: { payload: { blockNumber: 1000 } } }),
        });
        ok(res.fromBlock === 1901 && res.toBlock === 2000 && res.truncated === true, 'D1 截断至尾部 [1901,2000]');
        ok(provider.calls.getLogs.length === 1 && provider.calls.getLogs[0].fromBlock === 1901, 'D2 getLogs 区间随截断');
        ok(logger.logs.warn.some((l) => l.includes('超过 maxBlocks')), 'D3 truncate warn 留痕');
    }

    // ============ E getLogs 失败全量失败 ============
    console.log('\n[E] getLogs 失败重试耗尽 → 不写半截');
    {
        const logger = makeLogger();
        const provider = makeMockProvider({
            head: 1010, logs: [], blocks: {}, failChunk: (s, e) => s === 1000,
        });
        let threw = false;
        let errMsg = '';
        try {
            await backfillMissedTokenCreates({
                platform: 'fourmeme', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
                decodeLog: () => ({ token: '0x' + '11'.repeat(20) }),
                callbacks: { onBackfillTokenCreate: () => { throw new Error('MUST NOT CALL'); } }, logger,
                config: { enabled: true, maxBlocks: 20000, overlapBlocks: 10, chunkBlocks: 5, rpcUrl: null },
                provider, supabase: makeMockSupabase({ latestRow: { payload: { blockNumber: 1000 } } }),
            });
        } catch (e) { threw = true; errMsg = e.message; }
        ok(threw && /getLogs/.test(errMsg), 'E1 失败抛错（含 getLogs 上下文）', errMsg);
        ok(provider.calls.getLogs.length === 5
            && provider.calls.getLogs.slice(2).every((c) => c.fromBlock === 1000)
            && !provider.calls.getLogs.some((c) => c.fromBlock > 1000),
            'E2 失败块重试 3 次且不继续后续块（2 成功块 + 3 重试 = 5 次）');
    }

    // ============ F 解码异常记数不抛 ============
    console.log('\n[F] 解码异常/空结果记 decodeFailed 不抛');
    {
        const logger = makeLogger();
        const logs = [
            { address: '0xa', topics: ['0xt'], data: '0x01', blockNumber: 1000, logIndex: 1, transactionHash: '0x1' },
            { address: '0xa', topics: ['0xt'], data: '0x02', blockNumber: 1000, logIndex: 2, transactionHash: '0x2' },
            { address: '0xa', topics: ['0xt'], data: '0x03', blockNumber: 1000, logIndex: 3, transactionHash: '0x3' },
        ];
        const provider = makeMockProvider({ head: 1000, logs, blocks: { 1000: 1700001000 } });
        const inserted = [];
        const res = await backfillMissedTokenCreates({
            platform: 'flap', moduleName: 'M', addresses: ['0xa'], topic0: '0xt',
            decodeLog: (logLike) => {
                const v = Number(BigInt(logLike.data));
                if (v === 1) throw new Error('bad data');
                if (v === 2) return null;
                return { token: '0x' + 'dd'.repeat(20) };
            },
            callbacks: { onBackfillTokenCreate: (i) => inserted.push(i) },
            logger, config: { enabled: true, maxBlocks: 20000, overlapBlocks: 0, chunkBlocks: 100, rpcUrl: null },
            provider, supabase: makeMockSupabase({ latestRow: { payload: { blockNumber: 1000 } } }),
        });
        ok(res.decodeFailed === 2 && res.inserted === 1 && inserted.length === 1, 'F1 2 条解码失败 + 1 条写入');
        ok(logger.logs.warn.some((l) => l.includes('回填解码失败')), 'F2 解码失败 warn 留痕');
    }

    // ============ G 真实 collector 解码器集成 ============
    console.log('\n[G] 真实 collector 回填解码（fourmeme / flap info 形状与实时一致）');
    {
        const { FourMemeAnkrWsCollector } = require(path.join(ROOT, 'src/collectors/fourmeme-ankr-ws-collector.js'));
        const { FlapAnkrWsCollector } = require(path.join(ROOT, 'src/collectors/flap-ankr-ws-collector.js'));
        const coder = ethers.AbiCoder.defaultAbiCoder();
        const TOKEN_7777 = '0x' + '77'.repeat(19) + '77';

        // fourmeme
        {
            const creator = '0x' + '12'.repeat(20);
            const token = '0x' + '34'.repeat(20);
            const data = coder.encode(
                ['address', 'address', 'uint256', 'string', 'string', 'uint256', 'uint256', 'uint256'],
                [creator, token, 987654n, 'FmName', 'FMSYM', ethers.parseUnits('1000000000', 18), 0n, 0n]);
            const log = { address: '0x5c952063c7fc8610FFDB798152D69F0B9550762b', topics: [ethers.id('TokenCreate(address,address,uint256,string,string,uint256,uint256,256)')], data, blockNumber: 1005, logIndex: 7, transactionHash: '0xfmTx' };
            const logs = [{ ...log, topics: [ethers.id('TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)')] }];
            const got = [];
            const fm = new FourMemeAnkrWsCollector({
                fourmemeWs: {
                    contracts: { tokenManagerV2: '0x5c952063c7fc8610FFDB798152D69F0B9550762b' },
                    endpointFrom: 'env',
                    tokenCreateBackfill: { enabled: true, maxBlocks: 20000, overlapBlocks: 5, chunkBlocks: 1000 },
                },
            }, silentLogger, null, null, { onBackfillTokenCreate: (info) => got.push(info) });
            fm._supabase = makeMockSupabase({ latestRow: { payload: { blockNumber: 1000 } } });
            const provider = makeMockProvider({ head: 1010, logs, blocks: { 1005: 1700001005 } });
            fm._makeTokenCreateBackfillProvider = () => provider;
            const res = await fm._backfillMissedTokenCreates();
            ok(res.inserted === 1 && got.length === 1, 'G1 fourmeme 回填 1 条');
            const info = got[0];
            ok(info.token === token.toLowerCase() && info.creator === creator.toLowerCase()
                && info.requestId === '987654' && info.name === 'FmName' && info.symbol === 'FMSYM'
                && info.totalSupply === 1000000000 && info.blockNumber === 1005
                && info.blockTimeMs === 1700001005 * 1000 && info.txHash === '0xfmTx',
                'G2 fourmeme info 字段逐键 = 实时 TokenCreate 形状', JSON.stringify(info));
        }

        // flap
        {
            const creator = '0x' + '56'.repeat(20);
            const data = coder.encode(
                ['uint256', 'address', 'uint256', 'address', 'string', 'string', 'string'],
                [1790000000n, creator, 3977243n, TOKEN_7777, 'FlapName', 'FLP', 'bafyMeta']);
            const log = {
                address: '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0',
                topics: [ethers.id('TokenCreated(uint256,address,uint256,address,string,string,string)')],
                data, blockNumber: 1006, logIndex: 9, transactionHash: '0xflapTx',
            };
            const got = [];
            const fl = new FlapAnkrWsCollector({
                flapWs: {
                    contracts: { portal: '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0' },
                    endpointFrom: 'env',
                    tokenCreateBackfill: { enabled: true, maxBlocks: 20000, overlapBlocks: 5, chunkBlocks: 1000 },
                },
            }, silentLogger, null, null, { onBackfillTokenCreate: (info) => got.push(info) });
            fl._supabase = makeMockSupabase({ latestRow: { payload: { blockNumber: 1000 } } });
            const provider = makeMockProvider({ head: 1010, logs: [log], blocks: { 1006: 1700001006 } });
            fl._makeTokenCreateBackfillProvider = () => provider;
            const res = await fl._backfillMissedTokenCreates();
            ok(res.inserted === 1 && got.length === 1, 'G3 flap 回填 1 条');
            const info = got[0];
            ok(info.token === TOKEN_7777.toLowerCase() && info.creator === creator.toLowerCase()
                && info.nonce === '3977243' && info.name === 'FlapName' && info.symbol === 'FLP'
                && info.meta === 'bafyMeta' && info.taxToken === true && info.eventTsSec === 1790000000
                && info.blockNumber === 1006 && info.blockTimeMs === 1700001006 * 1000 && info.txHash === '0xflapTx',
                'G4 flap info 字段逐键 = 实时 TokenCreated 形状（taxToken 后缀 / 块时间非事件 ts）', JSON.stringify(info));
        }

        // H 订阅确认 id=2 只触发一次
        const fm2 = new FourMemeAnkrWsCollector({
            fourmemeWs: { contracts: { tokenManagerV2: '0x' + '11'.repeat(20) }, endpointFrom: 'env' },
        }, silentLogger, null, null, { onBackfillTokenCreate: () => {} });
        let fmTrig = 0;
        fm2._scheduleTokenCreateBackfill = () => { fmTrig++; };
        fm2._onMessage(JSON.stringify({ jsonrpc: '2.0', id: 2, result: '0xsub1' }));
        fm2._onMessage(JSON.stringify({ jsonrpc: '2.0', id: 2, result: '0xsub2' }));
        ok(fmTrig === 1, 'H1 fourmeme 订阅确认 id=2 只触发一次回填');

        const fl2 = new FlapAnkrWsCollector({
            flapWs: { contracts: { portal: '0x' + '22'.repeat(20) }, endpointFrom: 'env' },
        }, silentLogger, null, null, { onBackfillTokenCreate: () => {} });
        let flTrig = 0;
        fl2._scheduleQuoteBackfill = () => {}; // 隔离 QuoteSet 回放（本测只验证 token_create 触发）
        fl2._scheduleTokenCreateBackfill = () => { flTrig++; };
        fl2._onMessage(JSON.stringify({ jsonrpc: '2.0', id: 2, result: '0xsub1' }));
        fl2._onMessage(JSON.stringify({ jsonrpc: '2.0', id: 2, result: '0xsub2' }));
        ok(flTrig === 1, 'H2 flap 订阅确认 id=2 只触发一次回填');

        // 配置关闭 / dryRun 时 wrapper 跳过
        const fm3 = new FourMemeAnkrWsCollector({
            fourmemeWs: { contracts: { tokenManagerV2: '0x' + '11'.repeat(20) }, endpointFrom: 'env', tokenCreateBackfill: { enabled: false } },
        }, silentLogger, null, null, { onBackfillTokenCreate: () => {} });
        ok((await fm3._backfillMissedTokenCreates()).skipped === 'disabled', 'H3 fourmeme tokenCreateBackfill.enabled=false → 跳过');
    }

    // ============ I 引擎接线源码锁 ============
    console.log('\n[I] 引擎 onBackfillTokenCreate 接线源码锁');
    {
        const src = fs.readFileSync(path.join(ROOT, 'src/trading-engine/implementations/FourMemeWssTradingEngine.js'), 'utf8');
        const idx = src.indexOf('onBackfillTokenCreate: (info) => {');
        ok(idx > 0, 'I1 引擎存在 onBackfillTokenCreate 回调');
        const seg = src.slice(idx, src.indexOf('},', idx) + 2);
        ok(seg.includes("this._eventWriter.enqueue('token_create', platform, info)"), 'I2 回调只 enqueue token_create 到 wss_events');
        ok(!seg.includes('_handleNewToken') && !seg.includes('_handleTokenCreate'), 'I3 回调不注册 tokenPool/FA/experiment_tokens（不冒充完整历史）');
        const fmSrc = fs.readFileSync(path.join(ROOT, 'src/collectors/fourmeme-ankr-ws-collector.js'), 'utf8');
        const flSrc = fs.readFileSync(path.join(ROOT, 'src/collectors/flap-ankr-ws-collector.js'), 'utf8');
        ok(fmSrc.includes("onBackfillTokenCreate") && flSrc.includes("onBackfillTokenCreate"), 'I4 双 collector 均已接线');
        ok(fmSrc.includes('_tokenCreateBackfilled') && flSrc.includes('_tokenCreateBackfilled'), 'I5 双 collector 均有只跑一次标志');
    }

    console.log(`\n✅ 全部通过（${passed} 断言）`);
}

main().catch((e) => {
    console.error('\n❌ ' + (e.stack || e.message));
    process.exit(1);
});
