#!/usr/bin/env node
/**
 * TokenCreate 显式区间回填（2026-12-20 T426；182 跑，service key）
 *
 * 用途：补录历史停机空窗内漏掉的 wss_events token_create 行（collector 启动自动回填只覆盖
 * 「启动时刻 → DB 水位」的未来空窗；本脚本可对任意已知块区间补历史缺口）。
 *
 * 用法：
 *   node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]
 *   （--dry 只打印将补录的票，不写库）
 *
 * 只写 wss_events kind='token_create' 行（row 形状同 WssEventWriter：kind/platform/
 * token_address/block_time/payload）；不注册 tokenPool/FA/experiment_tokens、不补 tick。
 */

'use strict';
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../config/.env') });
const { ethers } = require('ethers');
const { backfillMissedTokenCreates, resolveAnkrHttpFromEnv } = require('../src/collectors/token-create-backfill.js');
const { FourMemeAnkrWsCollector } = require('../src/collectors/fourmeme-ankr-ws-collector.js');
const { FlapAnkrWsCollector } = require('../src/collectors/flap-ankr-ws-collector.js');
const { dbManager } = require('../src/services/dbManager');

const args = process.argv.slice(2);
const argVal = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const FROM = argVal('--from-block');
const TO = argVal('--to-block');
const DRY = args.includes('--dry');
const PLATFORMS = (argVal('--platforms') || 'fourmeme,flap').split(',').map((s) => s.trim()).filter(Boolean);
if (FROM == null || TO == null) {
    console.error('用法: node scripts/backfill-token-creates.cjs --from-block <n> --to-block <n> [--platforms fourmeme,flap] [--dry]');
    process.exit(1);
}
const FROM_BLOCK = Number(FROM);
const TO_BLOCK = Number(TO);
if (!Number.isInteger(FROM_BLOCK) || !Number.isInteger(TO_BLOCK) || FROM_BLOCK < 0 || FROM_BLOCK > TO_BLOCK) {
    console.error(`FATAL --from-block/--to-block 非法: ${FROM} ~ ${TO}`);
    process.exit(1);
}
for (const p of PLATFORMS) {
    if (p !== 'fourmeme' && p !== 'flap') {
        console.error(`FATAL 未知平台: ${p}（仅支持 fourmeme/flap）`);
        process.exit(1);
    }
}

const logger = {
    info: (...a) => console.log('[INFO]', ...a.slice(1)),
    warn: (...a) => console.warn('[WARN]', ...a.slice(1)),
    error: (...a) => console.error('[ERROR]', ...a.slice(1)),
    debug() {},
};

async function main() {
    const supabase = dbManager.getClient();
    const rpcUrl = resolveAnkrHttpFromEnv()
        || require('../src/utils/BlockchainConfig').BlockchainConfig.CHAIN_CONFIGS.bsc.network.rpcUrl;
    const provider = new ethers.JsonRpcProvider(rpcUrl, 56, { batchMaxCount: 1 });
    const head = await provider.getBlockNumber();
    console.log(`块区间 ${FROM_BLOCK}→${TO_BLOCK}（当前 head=${head}，dry=${DRY}，platforms=${PLATFORMS.join(',')}）`);

    const fmCfg = require('../config/default.json').fourmemeWs.contracts;
    const flCfg = require('../config/default.json').flapWs.contracts;
    const fm = new FourMemeAnkrWsCollector({ fourmemeWs: { contracts: fmCfg, endpointFrom: 'env' } }, logger);
    const fl = new FlapAnkrWsCollector({ flapWs: { contracts: flCfg, endpointFrom: 'env' } }, logger);

    const rows = [];
    const cfg = { enabled: true, maxBlocks: 20000, overlapBlocks: 0, chunkBlocks: 5000, rpcUrl };
    if (PLATFORMS.includes('fourmeme')) {
        const res = await backfillMissedTokenCreates({
            platform: 'fourmeme',
            moduleName: 'backfill-token-creates',
            addresses: [fmCfg.tokenManagerV2],
            topic0: ethers.id('TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)'),
            decodeLog: (logLike, blockTimeMs) => fm._parseTokenCreateInfo(
                logLike.data || '0x', parseInt(logLike.blockNumber, 16), blockTimeMs, logLike.transactionHash),
            callbacks: {
                onBackfillTokenCreate: (info) => rows.push({
                    kind: 'token_create', platform: 'fourmeme', token_address: info.token,
                    block_time: info.blockTimeMs ? new Date(info.blockTimeMs).toISOString() : null, payload: info,
                }),
            },
            logger, config: cfg, provider, supabase,
            rangeOverride: { fromBlock: FROM_BLOCK, toBlock: TO_BLOCK },
        });
        console.log('fourmeme:', JSON.stringify(res));
    }
    if (PLATFORMS.includes('flap')) {
        const res = await backfillMissedTokenCreates({
            platform: 'flap',
            moduleName: 'backfill-token-creates',
            addresses: [flCfg.portal],
            topic0: ethers.id('TokenCreated(uint256,address,uint256,address,string,string,string)'),
            decodeLog: (logLike, blockTimeMs) => fl._parseTokenCreatedInfo(
                logLike.data || '0x', parseInt(logLike.blockNumber, 16), blockTimeMs, logLike.transactionHash),
            callbacks: {
                onBackfillTokenCreate: (info) => rows.push({
                    kind: 'token_create', platform: 'flap', token_address: info.token,
                    block_time: info.blockTimeMs ? new Date(info.blockTimeMs).toISOString() : null, payload: info,
                }),
            },
            logger, config: cfg, provider, supabase,
            rangeOverride: { fromBlock: FROM_BLOCK, toBlock: TO_BLOCK },
        });
        console.log('flap:', JSON.stringify(res));
    }
    for (const r of rows) {
        console.log(`  + ${r.platform} ${r.block_time} ${r.token_address} ${r.payload.symbol || r.payload.name || ''}`);
    }
    if (DRY) {
        console.log(`[dry] 将补录 ${rows.length} 条，未写库`);
        process.exit(0);
    }
    if (!rows.length) {
        console.log('无需补录（全部已存在）');
        process.exit(0);
    }
    for (let i = 0; i < rows.length; i += 100) {
        const batch = rows.slice(i, i + 100);
        const { error } = await supabase.from('wss_events').insert(batch);
        if (error) throw new Error(`wss_events 写入失败: ${error.message}`);
    }
    // 回读确认
    const addrs = rows.map((r) => r.token_address);
    let back = 0;
    for (let i = 0; i < addrs.length; i += 50) {
        const { data, error } = await supabase.from('wss_events')
            .select('token_address').eq('kind', 'token_create').in('token_address', addrs.slice(i, i + 50));
        if (error) throw new Error(`回读失败: ${error.message}`);
        back += (data || []).length;
    }
    console.log(`WROTE ${rows.length} 条；回读 token_address 命中 ${back} 行`);
    process.exit(0);
}

main().catch((e) => { console.error('FATAL', e.stack || e.message); process.exit(1); });
