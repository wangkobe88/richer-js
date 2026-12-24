#!/usr/bin/env node
'use strict';
/**
 * M4 collector-core（FM/FL/SR/RE/WR/BF/CLI）JS oracle fixtures 录制器。零 DB 零网络。
 *
 * 用法：
 *   node scripts/rust-parity/record-m4-collector-fixtures.cjs [--out <dir>] [--only <file|module>]
 *        [--self-check] [--timeout-ms N]
 * 输出：rust/fixtures/collector/collector-core/<file>.json + index.json
 *
 * 期望值全部来自真实 JS 模块执行（harness = scripts/rust-parity/m4-collector-harness.cjs），
 * 编码沿用 scripts/rust-parity/core-fixture-codec.cjs（$jsNumber/$jsUndefined/$jsSet/$jsMap/$jsThrow/$jsBigInt；
 * 不自造 $nonFinite/$bigint，见 index.json encodingNote）。
 * 详见 docs/rust-migration/specs/richer-collector/collector-core.md §3-§11 / §13.3 / §14。
 */
process.env.TZ = 'UTC';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..', '..');
const H = require('./m4-collector-harness.cjs');
const { encode, decode, validateEncoded, sha256Hex } = H;
const E = H.realEthers;
const coder = E.AbiCoder.defaultAbiCoder();

const GENERATED_BY = 'scripts/rust-parity/record-m4-collector-fixtures.cjs';
const BASELINE_COMMIT = H.BASELINE_COMMIT;
const SPEC_REL = H.SPEC_REL;
const DEFAULT_OUT = path.join(ROOT, 'rust', 'fixtures', 'collector', 'collector-core');
const SPEC_SHA256 = sha256Hex(fs.readFileSync(path.join(ROOT, SPEC_REL)));
const NODE_VERSION = process.version;
const DEFAULT_START_MS = H.DEFAULT_START_MS;

const SOURCE_FILES = [
    'src/collectors/fourmeme-ankr-ws-collector.js',
    'src/collectors/flap-ankr-ws-collector.js',
    'src/collectors/sender-resolver.js',
    'src/collectors/router-events.js',
    'src/collectors/wss-event-writer.js',
    'src/collectors/token-create-backfill.js',
    'scripts/backfill-token-creates.cjs',
    'config/default.json',
    'src/market-analysis/launch-price.js',
];
const SOURCE_SHA256 = {};
for (const rel of SOURCE_FILES) SOURCE_SHA256[rel] = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));

// ───────────── 共用常量 / 编码工具 ─────────────

const ZERO = '0x' + '0'.repeat(40);
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const WBNB_LOWER = WBNB.toLowerCase();
const USDT = '0x55d398326f99059fF775485246999027B3197955';
const USDT_LOWER = USDT.toLowerCase();
const PANCAKE_ROUTER = '0x10ED43C718714eb63d5aA57B78B54704E256024E';
const PANCAKE_ROUTER_LOWER = PANCAKE_ROUTER.toLowerCase();
const PCS_V2_FACTORY = '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73';
const PCS_V3_FACTORY = '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865';
const TM2_DEFAULT = '0x5c952063c7fc8610FFDB798152D69F0B9550762b';
const TM2_LOWER = TM2_DEFAULT.toLowerCase();
const HELPER3 = '0xF251F83e40a78868FcfA3FA4599Dad6494E46034';
const HELPER3_LOWER = HELPER3.toLowerCase();
const FLAP_PORTAL = '0xe2cE6ab80874Fa9Fa2aAE65D277Dd6B8e65C9De0';
const FLAP_PORTAL_LOWER = FLAP_PORTAL.toLowerCase();
const DEFAULT_JSON = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/default.json'), 'utf8'));

const SIG = {
    FM: {
        TokenCreate: 'TokenCreate(address,address,uint256,string,string,uint256,uint256,uint256)',
        TokenPurchase: 'TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)',
        TokenSale: 'TokenSale(address,address,uint256,uint256,uint256,uint256,uint256,uint256)',
        LiquidityAdded: 'LiquidityAdded(address,uint256,address,uint256)',
        TradeStop: 'TradeStop(address)',
    },
    FL: {
        TokenCreated: 'TokenCreated(uint256,address,uint256,address,string,string,string)',
        TokenBought: 'TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)',
        TokenSold: 'TokenSold(uint256,address,address,uint256,uint256,uint256,uint256)',
        LaunchedToDEX: 'LaunchedToDEX(address,address,uint256,uint256)',
        TokenQuoteSet: 'TokenQuoteSet(address,address)',
    },
};
const TOPIC = {
    FM: Object.fromEntries(Object.entries(SIG.FM).map(([k, v]) => [k, E.id(v)])),
    FL: Object.fromEntries(Object.entries(SIG.FL).map(([k, v]) => [k, E.id(v)])),
};

function addr(hex) { return '0x' + String(hex).replace(/^0x/, '').padStart(40, '0'); }
function txh(hex) { return '0x' + String(hex).replace(/^0x/, '').padEnd(64, '0'); }
function hex(n) { return '0x' + Number(n).toString(16); }
function padAddr(a) { return '0x' + '0'.repeat(24) + a.replace(/^0x/, '').toLowerCase(); }
function addrWord(a) { return '0'.repeat(24) + a.replace(/^0x/, '').toLowerCase(); }
function wordOfBig(n) { return BigInt(n).toString(16).padStart(64, '0'); }
function fd(addrStr) { return addr(addrStr); }

function fmCreateLog({ creator = addr('c1'), token = addr('11'), requestId = 1n, name = 'Tok', symbol = 'TK', totalSupply = 1e9, block = 100, logIndex = 0, txHash = txh('1'), topic0 = TOPIC.FM.TokenCreate, data } = {}) {
    const d = data !== undefined ? data : coder.encode(
        ['address', 'address', 'uint256', 'string', 'string', 'uint256', 'uint256', 'uint256'],
        [creator, token, requestId, name, symbol, E.parseEther(String(totalSupply)), 0n, 0n],
    );
    return { topics: [topic0], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}
function fmTradeLog({ eventName = 'TokenPurchase', token = addr('11'), account = addr('d1'), price = E.parseEther('0.000000001'), amount = E.parseEther('1000'), cost = E.parseEther('0.001'), fee = 0n, offers = E.parseEther('10'), funds = E.parseEther('2'), block = 100, logIndex = 0, txHash = txh('2'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(
        ['address', 'address', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256', 'uint256'],
        [token, account, price, amount, cost, fee, offers, funds],
    );
    return { topics: [TOPIC.FM[eventName]], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}
function fmGradLog({ token = addr('11'), offers = E.parseEther('10'), quote = ZERO, funds = E.parseEther('15'), block = 100, logIndex = 0, txHash = txh('3'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(['address', 'uint256', 'address', 'uint256'], [token, offers, quote, funds]);
    return { topics: [TOPIC.FM.LiquidityAdded], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}
function fmTradeStopLog({ token = addr('11'), block = 100, logIndex = 0, txHash = txh('4'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(['address'], [token]);
    return { topics: [TOPIC.FM.TradeStop], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}

function flCreatedLog({ ts = 1790000000n, creator = addr('c1'), nonce = 1n, token = addr('11'), name = 'Flap', symbol = 'FLP', meta = 'ipfs://x', block = 100, logIndex = 0, txHash = txh('11'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(
        ['uint256', 'address', 'uint256', 'address', 'string', 'string', 'string'],
        [ts, creator, nonce, token, name, symbol, meta],
    );
    return { topics: [TOPIC.FL.TokenCreated], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}
function flTradeLog({ eventName = 'TokenBought', ts = 1790000000n, token = addr('11'), trader = addr('d1'), amount = E.parseEther('100'), eth = E.parseEther('0.1'), fee = 0n, postPrice = E.parseEther('0.01'), block = 100, logIndex = 0, txHash = txh('12'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(
        ['uint256', 'address', 'address', 'uint256', 'uint256', 'uint256', 'uint256'],
        [ts, token, trader, amount, eth, fee, postPrice],
    );
    return { topics: [TOPIC.FL[eventName]], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}
function flLaunchedLog({ token = addr('11'), pool = addr('44'), tokenAmount = E.parseEther('1000000000'), eth = E.parseEther('15'), block = 100, logIndex = 0, txHash = txh('13'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(['address', 'address', 'uint256', 'uint256'], [token, pool, tokenAmount, eth]);
    return { topics: [TOPIC.FL.LaunchedToDEX], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}
function flQuoteSetLog({ token = addr('11'), quote = addr('22'), block = 100, logIndex = 0, txHash = txh('14'), data } = {}) {
    const d = data !== undefined ? data : coder.encode(['address', 'address'], [token, quote]);
    return { topics: [TOPIC.FL.TokenQuoteSet], data: d, blockNumber: hex(block), logIndex: hex(logIndex), transactionHash: txHash };
}

function fmConfig(ws = {}) { return { fourmemeWs: { endpoint: 'wss://fake/ws', contracts: { tokenManagerV2: TM2_DEFAULT, tokenManagerV1: '0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC' }, ...ws } }; }
function flapConfig(ws = {}) { return { flapWs: { endpoint: 'wss://fake/ws', contracts: { portal: FLAP_PORTAL }, ...ws } }; }

function wsFrame(subId, result) {
    return { jsonrpc: '2.0', method: 'eth_subscription', params: { subscription: subId, result } };
}
function subAck(id, result = '0xsub') { return { jsonrpc: '2.0', id, result }; }

function sc(id, description, sourceTest, ops, opts = {}) {
    return { id, description, sourceTest, clock: opts.clock || { startMs: DEFAULT_START_MS }, ops };
}
function op(o) { return o; }

// 常用 RPC 规则（FM 创建预热：helper getTokenInfo / TM2 _tokenInfos）
function fmDefaultPreheatRules(token, quote = ZERO) {
    return [
        op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: token }, response: { tokenManager: TM2_DEFAULT, quote, version: 1n } }),
        op({ op: 'rpc_canned', match: { to: TM2_LOWER, method: '_tokenInfos', arg0: token }, response: { quote, maxRaising: E.parseEther('14.1') } }),
    ];
}
function bnbUsdRule(price = 600) {
    return op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut' }, response: [E.parseEther('1'), E.parseEther(String(price))] });
}

// ───────────── 文档组装 ─────────────

function buildDoc(def, scenarioResults) {
    const fixtures = [];
    const expectIds = [];
    const jsOnlyExpectIds = [];
    const jsOnlySet = new Set(def.jsOnlyExpectIds || []);
    for (let i = 0; i < def.scenarios.length; i++) {
        const s = def.scenarios[i];
        const raw = scenarioResults[i];
        const opsEnc = [];
        const expectEnc = {};
        const opExpectIds = [];
        for (const rawOp of s.ops) {
            const enc = encode(rawOp);
            validateEncoded(enc);
            opsEnc.push(enc);
            if (rawOp.expectId !== undefined) {
                opExpectIds.push(rawOp.expectId);
                if (!expectIds.includes(rawOp.expectId)) expectIds.push(rawOp.expectId);
                if (rawOp.jsOnly === true || jsOnlySet.has(rawOp.expectId)) {
                    if (!jsOnlyExpectIds.includes(rawOp.expectId)) jsOnlyExpectIds.push(rawOp.expectId);
                }
            }
        }
        for (const id of opExpectIds) {
            if (!Object.prototype.hasOwnProperty.call(raw.expect, id)) throw new Error(`${def.file}/${s.id}: 缺少期望 ${id}`);
            const enc = encode(H.cloneJS(raw.expect[id]));
            validateEncoded(enc);
            expectEnc[id] = enc;
        }
        const extraMeta = {};
        for (const k of ['pathDependent', 'notes', 'clockNote']) {
            if (s[k] !== undefined) extraMeta[k] = s[k];
        }
        fixtures.push({
            id: s.id,
            description: s.description,
            sourceTest: s.sourceTest,
            clock: s.clock,
            ops: opsEnc,
            expect: expectEnc,
            ...extraMeta,
        });
    }
    const doc = {
        schemaVersion: 1,
        file: def.file,
        module: def.module,
        jsModule: def.jsModule,
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: NODE_VERSION,
        generatedBy: GENERATED_BY,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        sourceSha256: SOURCE_SHA256,
        clock: { tz: 'UTC', defaultStartMs: DEFAULT_START_MS, note: '场景 clock.startMs 起，Date.now/setTimeout/setInterval/setImmediate 注入虚拟时钟；clock_advance_ms 逐步触发到期定时器' },
        tolerance: { nonFloat: 'exact', floatAbs: 1e-9, floatRel: 1e-9, note: '自检逐位比对 encoded JSON；Rust compare 按 abs/rel ≤1e-9；缺失 ≠ null ≠ undefined' },
        encoding: 'scripts/rust-parity/core-fixture-codec.cjs',
        encodingNote: '统一使用既有 codec：NaN/±Infinity/-0→$jsNumber；undefined→$jsUndefined；Set→$jsSet；Map→$jsMap；Error→$jsThrow；BigInt→$jsBigInt；不自造 $nonFinite/$bigint',
        largeFixtures: [],
        expectIds,
        jsOnlyExpectIds,
        notes: def.notes || null,
        fixtures,
        ...(def.extra || {}),
    };
    return doc;
}

// ───────────── 1. collector-router-events.json ─────────────

function buildRouterEventsScenarios() {
    const GMGN = '0x1de460f363af910f51726def188f9004276bf4bc';
    const R3508 = '0x3508dca95a64c9378cb07ef6f40553a50905372a';
    const R01A2 = '0x01a21c857a3219991fba2b1a2824b1b758966b54';
    const RD36B = '0xd36b6d646ac6e23672e9eedec558164c7f2d6deb';
    const R296B = '0x296b00198dc7ec3410e12da814d9267bb8df506a';
    const F5994 = '0x5994814f2c4040b863a0125a45de152a8c2a4dec';
    const T_SWAP = '0x8619026a40d38bedb4002fe511cea4bc4a9b336710efe8f21a61869a7ee0f02a';
    const T_FEE = '0x205442d60b70af1203d43cab62352c3b69b94f091be32fe683198057282b5c92';
    const T_01A2_1 = '0xb4ebd56706d27fa01a1b393765021ba216f704b12bb50a87bf257d3ba6cd7bdc';
    const T_01A2_2 = '0xb948f731b5e342e038ab722853f67007c439a74137633184c1d0513b21bf5a64';
    const T_01A2_3 = '0x21b6fec1f2802e62136bec4c68f458c7ca5573dbc108f9e80233f840f0ff1587';
    const T_ANON = '0x20efd6d5195b7b50273f01cd79a27989255356f9f13293edc53ee142accfdb75';
    const T_5994 = '0x1bb43f2da90e35f7b0cf38521ca95a49e68eb42fac49924930a5bd73cdf7576c';
    const uAA = '0x' + 'aa'.repeat(20);
    const uBB = '0x' + 'bb'.repeat(20);
    const uCC = '0x' + 'cc'.repeat(20);
    const uDD = '0x' + 'dd'.repeat(20);
    const tx = '0x' + '12'.repeat(32);
    const dataAddr = (a) => addrWord(a);
    const dataAnon = (word0, word1 = dataAddr(addr('1111')), word2 = dataAddr(addr('2222')), word3 = dataAddr(uCC)) => {
        // 6 words; word0/3 candidates for d36b/296b; word2 candidate for 5994; word1 never candidate
        return '0x' + word0 + word1 + word2 + word3 + wordOfBig(0n) + wordOfBig(0n);
    };
    return [
        sc('re_constants', 'RE 常量/6 源×7 topic0 表/subscription 逐字', 'spec §8.1 / _test_sender_resolver C1-C6',
            [op({ op: 'constants', name: 'RE', expectId: 're_constants' })]),
        sc('re_extract_gmgn_swap_double', 'GMGN Swap 双槽 topics[1]/[2] + txHash lower', 'spec §8.2 / §11.1 B11.1',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [T_SWAP, padAddr(uAA), padAddr(uBB)], transactionHash: tx, data: '0x' }], expectId: 'gmgn_swap_double' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN.toUpperCase().replace('0X', '0x'), topics: [T_SWAP.toUpperCase().replace('0X', '0x'), padAddr(uAA), padAddr(uBB)], transactionHash: tx.toUpperCase().replace('0X', '0x') }], expectId: 'gmgn_swap_upper_addr' })]),
        sc('re_extract_fee_single_slot', 'GMGN FeeCollected 单槽 topics[2]（topics[1] 收费方不取）', 'spec §8.1 / B11.2',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [T_FEE, padAddr(addr('9999')), padAddr(uCC)], transactionHash: tx }], expectId: 'gmgn_fee' })]),
        sc('re_extract_3508_same', '3508 与 GMGN 同款双事件同槽位', 'spec §8.1',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R3508, topics: [T_SWAP, padAddr(uAA), padAddr(uBB)], transactionHash: tx }], expectId: 'r3508_swap' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R3508, topics: [T_FEE, padAddr(addr('9999')), padAddr(uCC)], transactionHash: tx }], expectId: 'r3508_fee' })]),
        sc('re_extract_01a2_three', '01a2 三事件均 topics[1]', 'spec §8.1 / B11.3',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R01A2, topics: [T_01A2_1, padAddr(uAA)], transactionHash: tx }], expectId: 'r01a2_1' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R01A2, topics: [T_01A2_2, padAddr(uBB)], transactionHash: tx }], expectId: 'r01a2_2' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R01A2, topics: [T_01A2_3, padAddr(uCC)], transactionHash: tx }], expectId: 'r01a2_3' })]),
        sc('re_extract_data_d36b_296b', 'd36b/296b data 候选序 word0→word3；word1/2 token 槽跳过', 'spec §8.2 / B11.4-B11.6',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: dataAnon(dataAddr(uAA)) }], expectId: 'd36b_word0' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R296B, topics: [T_ANON], transactionHash: tx, data: dataAnon(wordOfBig(0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee), dataAddr(uBB), dataAddr(uCC), dataAddr(uDD)) }], expectId: 'r296b_word0_sentinel_to_word3' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: dataAnon(dataAddr(uAA), 'ff'.repeat(32) + '00'.repeat(32), dataAddr(uBB), wordOfBig('0x' + 'ee'.repeat(20))) }], expectId: 'd36b_word3_invalid_word0' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: '0x' + dataAddr(addr('1111')) + dataAddr(addr('2222')) + dataAddr(addr('3333')) + dataAddr(addr('4444')) }], expectId: 'd36b_words_are_tokens_no_user' })]),
        sc('re_extract_5994_sentinel', '5994 前置合约 word0=0xEeee 哨兵排除 → 取 word2', 'spec §8.2 / B11.7-B11.8',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: F5994, topics: [T_5994], transactionHash: tx, data: '0x' + 'e'.repeat(40).padStart(64, '0') + dataAddr(addr('1111')) + dataAddr(uDD) + wordOfBig(0n) + wordOfBig(0n) + wordOfBig(0n) }], expectId: 'f5994_sentinel_word2' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: F5994, topics: [T_5994], transactionHash: tx, data: '0x' + dataAddr(addr('1234')) + dataAddr(addr('1111')) + '00'.repeat(32) + '00'.repeat(32) + '00'.repeat(32) + '00'.repeat(32) }], expectId: 'f5994_word0_normal_address_skipped' })]),
        sc('re_extract_null_shape', '畸形/缺失字段：安全 null 路径', 'spec §8.2 / B11 B11.9',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [null], expectId: 'log_null' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{}], expectId: 'log_empty_obj' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [], transactionHash: tx }], expectId: 'topics_empty' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: 'not-array', transactionHash: tx }], expectId: 'topics_not_array' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [T_SWAP], transactionHash: '' }], expectId: 'txhash_empty' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: '', topics: [T_SWAP], transactionHash: tx }], expectId: 'address_empty' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: 123, topics: [T_SWAP], transactionHash: tx }], expectId: 'address_nonstring' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [T_SWAP, padAddr(uAA), null], transactionHash: tx }], expectId: 'swap_second_slot_null' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: '0x' + 'ff'.repeat(20), topics: [T_SWAP, padAddr(uAA)], transactionHash: tx }], expectId: 'unknown_address' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: ['0x' + '00'.repeat(32), padAddr(uAA)], transactionHash: tx }], expectId: 'unknown_topic0' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: 'not-0x' + dataAddr(uAA) }], expectId: 'data_not_0x' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: '0x' + dataAddr(uAA).slice(0, 64) }], expectId: 'data_short' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: '0x' + '01'.repeat(12) + uAA.slice(2) + '00'.repeat(32) + dataAddr(uBB) + dataAddr(uCC) + '00'.repeat(32) + '00'.repeat(32) }], expectId: 'data_high_bytes_nonzero' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: RD36B, topics: [T_ANON], transactionHash: tx, data: '0x' + '00'.repeat(32) + dataAddr(uBB) }], expectId: 'data_all_zero_candidates' })]),
        sc('re_extract_throw_topics_null', '已知地址 + topics=[null] → TypeError（真实 JS throw）', 'spec §8.2 B11',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [null], transactionHash: tx }], expectId: 'throw_null' })]),
        sc('re_extract_throw_topics_undefined', '已知地址 + topics=[undefined] → TypeError', 'spec §8.2 B11',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [undefined], transactionHash: tx }], expectId: 'throw_undefined' })]),
        sc('re_extract_throw_topics_number', '已知地址 + topics=[123] → TypeError', 'spec §8.2 B11',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [123], transactionHash: tx }], expectId: 'throw_number' })]),
        sc('re_extract_malformed_null_safe', '已知地址 validTopic + 次槽 null → null；未知地址 [null] → null（短路）', 'spec §8.2 B11',
            [op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: GMGN, topics: [T_SWAP, null], transactionHash: tx }], expectId: 'valid_topic_second_null_for_swap' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: R01A2, topics: [T_01A2_1, null], transactionHash: tx }], expectId: 'valid_topic_second_null_for_01a2' }),
             op({ op: 'call', target: 'RE.extractRouterEventUsers', args: [{ address: '0x' + 'ff'.repeat(20), topics: [null], transactionHash: tx }], expectId: 'unknown_address_topics_null' })]),
        sc('re_collector_router_malformed_catch', 'collector _handleRouterEvent 畸形 topics 落入 message try/catch（routerEvents++/decodeFailed++，不中断后续帧）', 'spec §3.2 / §8.2 / B11',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tickBuffer: { flushIntervalMs: 500 }, tokenCreateBackfill: false }), use_resolver: 'new', resolver_config: { concurrency: 1 }, expectId: 'new_fm' }),
                op({ op: 'start' }),
                op({ op: 'ws_open', expectId: 'open' }),
                op({ op: 'ws_frame', raw: subAck(1, '0xhead') }),
                op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }),
                op({ op: 'ws_frame', raw: subAck(3, '0xrouter') }),
                op({ op: 'ws_frame', raw: wsFrame('0xrouter', { address: GMGN, topics: [null], transactionHash: tx, blockNumber: hex(500), logIndex: '0x0', data: '0x' }), expectId: 'malformed_frame' }),
                op({ op: 'ws_frame', raw: wsFrame('0xrouter', { address: GMGN, topics: [T_SWAP, padAddr(uAA), padAddr(uBB)], transactionHash: tx, blockNumber: hex(501), logIndex: '0x1', data: '0x' }), expectId: 'good_frame' }),
                op({ op: 'snapshot', expectId: 'snap' }),
            ]),
    ];
}

// ───────────── 2. collector-backfill-core.json ─────────────

function buildBackfillScenarios() {
    const TOKEN_A = addr('aa11');
    const TOKEN_B = addr('bb22');
    const TOKEN_C = addr('cc33');
    const baseCfg = { enabled: true, maxBlocks: 20000, overlapBlocks: 10, chunkBlocks: 5, rpcUrl: null };
    const tagData = (tag) => coder.encode(['uint256'], [BigInt(tag)]);
    const rawLog = (tag, bn, li = 1, addrStr = '0xcontract') => ({
        address: addrStr, topics: ['0xtopic'], data: tagData(tag), blockNumber: bn, logIndex: li,
        transactionHash: '0xtx' + tag + '_' + bn,
    });
    const logs = [rawLog(1, 995, 1), rawLog(2, 1000, 2), rawLog(2, 1001, 3), rawLog(3, 1005, 4)];
    const blocks = { 995: 1700000995, 1000: 1700001000, 1001: 1700001001, 1005: 1700001005 };
    return [
        sc('bf_constants', 'BF DEFAULTS 精确值', 'spec §10.1 / _test_token_create_backfill A1',
            [op({ op: 'constants', name: 'BF_DEFAULTS', expectId: 'defaults' })]),
        sc('bf_normalize_ok', 'normalize 全合法分支（undefined/null/true/false/对象/缺键/rpcUrl）', 'spec §10.1',
            [
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [undefined], expectId: 'undef' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [null], expectId: 'null' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [true], expectId: 'true' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [false], expectId: 'false' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ enabled: false }], expectId: 'obj_disabled' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: 100, overlapBlocks: 0, chunkBlocks: 10, rpcUrl: '' }], expectId: 'obj_full' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ rpcUrl: undefined }], expectId: 'rpc_undef_to_null' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ extraKey: 7 }], expectId: 'extra_key_preserved' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: 1.0, overlapBlocks: 0 }], expectId: 'float_integer_ok' }),
            ]),
        sc('bf_normalize_throws', 'normalize 全 throw 分支（类型/负数/0/小数/非bool/rpcUrl）', 'spec §10.1',
            [
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: ['yes'], expectId: 'throw_string' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [1], expectId: 'throw_number' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [[]], expectId: 'throw_array' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ enabled: 'yes' }], expectId: 'throw_enabled_str' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ enabled: 1 }], expectId: 'throw_enabled_num' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ enabled: null }], expectId: 'throw_enabled_null' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ enabled: undefined }], expectId: 'throw_enabled_undef' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: 0 }], expectId: 'throw_max_0' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: -1 }], expectId: 'throw_max_neg' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: 1.5 }], expectId: 'throw_max_float' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: '5' }], expectId: 'throw_max_str' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ maxBlocks: NaN }], expectId: 'throw_max_nan' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ chunkBlocks: 0 }], expectId: 'throw_chunk_0' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ chunkBlocks: -2 }], expectId: 'throw_chunk_neg' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ chunkBlocks: 2.5 }], expectId: 'throw_chunk_float' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ overlapBlocks: -1 }], expectId: 'throw_overlap_neg' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ overlapBlocks: 1.5 }], expectId: 'throw_overlap_float' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ overlapBlocks: '0' }], expectId: 'throw_overlap_str' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ rpcUrl: 123 }], expectId: 'throw_rpc_num' }),
                op({ op: 'call', target: 'BF.normalizeTokenCreateBackfillConfig', args: [{ rpcUrl: {} }], expectId: 'throw_rpc_obj' }),
            ]),
        sc('bf_plan', 'planTokenCreateBackfillRange 4 例 + 边界（NaN/负/floor/截断恰等/倒挂）', 'spec §10.2 / §11.1',
            [
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1000, headBlock: 1100, overlapBlocks: 50, maxBlocks: 20000 }], expectId: 'p1' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1000, headBlock: 1100, overlapBlocks: 50, maxBlocks: 100 }], expectId: 'p2' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 5, headBlock: 1100, overlapBlocks: 50, maxBlocks: 20000 }], expectId: 'p3' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1200, headBlock: 1100, overlapBlocks: 10, maxBlocks: 20000 }], expectId: 'p4' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: NaN, headBlock: 1100, overlapBlocks: 0, maxBlocks: 100 }], expectId: 'nan_wm' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1000, headBlock: Infinity, overlapBlocks: 0, maxBlocks: 100 }], expectId: 'inf_head' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: -1, headBlock: 1100, overlapBlocks: 0, maxBlocks: 100 }], expectId: 'neg_wm' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1000.9, headBlock: 1100.7, overlapBlocks: 0, maxBlocks: 1000 }], expectId: 'floors' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1000, headBlock: 1099, overlapBlocks: 0, maxBlocks: 100 }], expectId: 'exact_max_not_trunc' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 1000, headBlock: 1100, overlapBlocks: 0, maxBlocks: 100 }], expectId: 'one_over_trunc' }),
                op({ op: 'call', target: 'BF.planTokenCreateBackfillRange', args: [{ watermarkBlock: 0, headBlock: 0, overlapBlocks: 50, maxBlocks: 1 }], expectId: 'zero_range' }),
            ]),
        sc('bf_resolve_ankr_env', 'resolveAnkrHttpFromEnv 各 env 组合（尾段长度≥20 / API key 回退）', 'spec §1.2 / §10.1',
            [
                op({ op: 'set_env', env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/' + 'k'.repeat(20), ANKR_API_KEY: undefined } }),
                op({ op: 'call', target: 'BF.resolveAnkrHttpFromEnv', args: [], expectId: 'ws_key_ok' }),
                op({ op: 'set_env', env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws', ANKR_API_KEY: 'a'.repeat(19) } }),
                op({ op: 'call', target: 'BF.resolveAnkrHttpFromEnv', args: [], expectId: 'ws_tail_short_api_short' }),
                op({ op: 'set_env', env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws', ANKR_API_KEY: 'b'.repeat(20) } }),
                op({ op: 'call', target: 'BF.resolveAnkrHttpFromEnv', args: [], expectId: 'ws_tail_not_key_api_ok' }),
                op({ op: 'set_env', env: { ANKR_WS_URL: 'wss://host/' + 'c'.repeat(20), ANKR_API_KEY: undefined } }),
                op({ op: 'call', target: 'BF.resolveAnkrHttpFromEnv', args: [], expectId: 'generic_ws_tail_ok' }),
                op({ op: 'set_env', env: { ANKR_WS_URL: undefined, ANKR_API_KEY: undefined } }),
                op({ op: 'call', target: 'BF.resolveAnkrHttpFromEnv', args: [], expectId: 'both_missing' }),
            ]),
        sc('bf_load_watermark', 'loadTokenCreateWatermark 查询形状 + 行解析（正常/无行/null payload/异常 blockNumber/error）', 'spec §10.3 / §14 Q10',
            [
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'fourmeme' }, rows: [{ payload: { blockNumber: 1000.9 }, block_time: '2026-12-20T01:00:00+00:00' }] }),
                op({ op: 'backfill_load_watermark', platform: 'fourmeme', expectId: 'wm_1000' }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'flap' }, rows: [] }),
                op({ op: 'backfill_load_watermark', platform: 'flap', expectId: 'wm_no_rows' }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'flap' }, rows: [{ payload: { blockNumber: 0 }, block_time: null }] }),
                op({ op: 'backfill_load_watermark', platform: 'flap', expectId: 'wm_zero_bn' }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'fourmeme' }, rows: [{ payload: null, block_time: null }] }),
                op({ op: 'backfill_load_watermark', platform: 'fourmeme', expectId: 'wm_null_payload' }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'flap' }, error: { message: 'db down' } }),
                op({ op: 'backfill_load_watermark', platform: 'flap', expectId: 'wm_error' }),
                op({ op: 'snapshot', expectId: 'snap_queries' }),
            ]),
        sc('bf_skip_order', 'skip 次序（dry_run/disabled/no_address/no_callback/provider/supabase throw）', 'spec §10.4',
            [
                op({ op: 'bf_needs', dryRun: true, config: { enabled: false }, addresses: [], no_callback: true, missing_provider: true, missing_supabase: true, expectId: 'skip_dry' }),
                op({ op: 'bf_needs', config: { enabled: false }, addresses: [], no_callback: true, missing_provider: true, missing_supabase: true, expectId: 'skip_disabled' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: [], no_callback: true, missing_provider: true, missing_supabase: true, expectId: 'skip_no_address' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], no_callback: true, missing_provider: true, missing_supabase: true, expectId: 'skip_no_callback' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], no_callback: false, missing_provider: true, expectId: 'throw_provider' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], no_callback: false, missing_supabase: true, expectId: 'throw_supabase' }),
            ]),
        sc('bf_range_override_throws', 'rangeOverride 非法 throw（NaN/负/from>to/缺字段）', 'spec §10.4',
            [
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], decode: { mode: 'tag', map: {} }, rangeOverride: { fromBlock: 'abc', toBlock: 10 }, expectId: 'ro_nan' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], decode: { mode: 'tag', map: {} }, rangeOverride: { fromBlock: -1, toBlock: 10 }, expectId: 'ro_neg' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], decode: { mode: 'tag', map: {} }, rangeOverride: { fromBlock: 11, toBlock: 10 }, expectId: 'ro_inverted' }),
                op({ op: 'bf_needs', config: baseCfg, addresses: ['0xcontract'], decode: { mode: 'tag', map: {} }, rangeOverride: { fromBlock: 1 }, expectId: 'ro_missing_to' }),
            ]),
        sc('bf_flow_main', '主流程：水位→head→分块 getLogs→getBlock→解码→批内去重→DB 去重（不按 platform）→串行回调→汇总', 'spec §10.4 / _test_token_create_backfill B',
            [
                op({ op: 'db_seed', table: 'wss_events', rows: [{ kind: 'token_create', platform: 'fourmeme', token_address: TOKEN_A, payload: {} }, { kind: 'token_create', platform: 'flap', token_address: TOKEN_B, payload: {} }] }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'fourmeme' }, rows: [{ payload: { blockNumber: 1000 }, block_time: '2026-12-20T01:00:00+00:00' }] }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: baseCfg, decode: { mode: 'tag', map: { 1: TOKEN_A, 2: TOKEN_B, 3: TOKEN_C } }, rpc: { head: 1010, logs, blockTimestamps: blocks }, expectId: 'run_main' }),
                op({ op: 'snapshot', expectId: 'snap_db' }),
            ]),
        sc('bf_no_watermark_and_empty_range', '无水位 / 区间空 / 无日志早返回 / truncated warn', 'spec §10.4',
            [
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'fourmeme' }, rows: [] }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: baseCfg, decode: { mode: 'tag', map: {} }, rpc: { head: 1000 }, expectId: 'no_watermark' }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'fourmeme' }, rows: [{ payload: { blockNumber: 1200 }, block_time: 'x' }] }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, overlapBlocks: 1 }, decode: { mode: 'tag', map: {} }, rpc: { head: 1100 }, expectId: 'empty_range' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, overlapBlocks: 1, chunkBlocks: 1000 }, decode: { mode: 'tag', map: {} }, rpc: { head: 1210, logs: [] }, expectId: 'empty_logs' }),
                op({ op: 'db_select_canned', table: 'wss_events', filters: { kind: 'token_create', platform: 'fourmeme' }, rows: [{ payload: { blockNumber: 1000 }, block_time: 'x' }] }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, overlapBlocks: 0, maxBlocks: 50, chunkBlocks: 100 }, decode: { mode: 'tag', map: {} }, rpc: { head: 1100, logs: [] }, expectId: 'truncated' }),
            ]),
        sc('bf_retry_and_fail', 'getLogs 3 次重试失败 throw 全不写 / getBlock 失败 throw / 分块重试成功 / 块去重', 'spec §10.4',
            [
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 10 }, decode: { mode: 'tag', map: {} }, rangeOverride: { fromBlock: 100, toBlock: 109 }, rpc: { head: 200, logs, blockTimestamps: blocks, chunkFailures: { '100-109': { failTimes: 3, message: 'rpc limited' } } }, expectId: 'getlogs_3_fail' }),
                op({ op: 'snapshot', expectId: 'snap_no_callbacks_after_fail' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'tag', map: { 1: TOKEN_A } }, rangeOverride: { fromBlock: 995, toBlock: 995 }, rpc: { head: 200, logs: [rawLog(1, 995, 1)], blockTimestamps: blocks, blockFailures: { '995': { failTimes: 3, message: 'block down' } } }, expectId: 'getblock_3_fail' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 5 }, decode: { mode: 'tag', map: { 1: TOKEN_A } }, rangeOverride: { fromBlock: 100, toBlock: 109 }, rpc: { head: 200, logs: [rawLog(1, 102, 1)], blockTimestamps: { 102: 1700000102 }, chunkFailures: { '100-104': { failTimes: 2, message: 'transient' } } }, expectId: 'getlogs_retry_ok' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'tag', map: { 1: TOKEN_A, 2: TOKEN_B } }, rangeOverride: { fromBlock: 995, toBlock: 1010 }, rpc: { head: 200, logs: [rawLog(1, 1000, 1), rawLog(2, 1000, 2), rawLog(1, 1000, 3)], blockTimestamps: { 1000: 1700001000 } }, expectId: 'same_block_dedup_block_fetch' }),
            ]),
        sc('bf_decode_and_db_dedupe', '解码失败计数/批内重复/DB 去重（不按 platform）/多批 50/回调串行序', 'spec §10.4 / §11.3 T426',
            [
                op({ op: 'db_seed', table: 'wss_events', rows: [{ kind: 'token_create', platform: 'flap', token_address: TOKEN_C, payload: {} }] }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'tag', map: { 1: TOKEN_A, 2: TOKEN_B, 3: TOKEN_C } }, rangeOverride: { fromBlock: 1000, toBlock: 1010 }, rpc: { head: 200, logs: [rawLog(1, 1000, 1), rawLog(2, 1001, 2), rawLog(2, 1002, 3), rawLog(3, 1003, 4), { address: '0xcontract', topics: ['0xtopic'], data: '0xdeadbeef', blockNumber: 1004, logIndex: 5, transactionHash: '0xbad' }], blockTimestamps: { 1000: 1700001000, 1001: 1700001001, 1002: 1700001002, 1003: 1700001003, 1004: 1700001004 } }, expectId: 'decode_dedupe' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'throw', message: 'decode boom' }, rangeOverride: { fromBlock: 1000, toBlock: 1001 }, rpc: { head: 200, logs: [rawLog(1, 1000, 1), { address: '0xcontract', topics: ['0xtopic'], data: '0x', blockNumber: 1001, logIndex: 2, transactionHash: '0xt2' }], blockTimestamps: { 1000: 1700001000, 1001: 1700001001 } }, expectId: 'decode_throw_all_failed' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'null' }, rangeOverride: { fromBlock: 1000, toBlock: 1001 }, rpc: { head: 200, logs: [rawLog(1, 1000, 1)], blockTimestamps: { 1000: 1700001000 } }, expectId: 'decode_null' }),
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: '0xtopic', config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'no_token' }, rangeOverride: { fromBlock: 1000, toBlock: 1000 }, rpc: { head: 200, logs: [rawLog(1, 1000, 1)], blockTimestamps: { 1000: 1700001000 } }, expectId: 'decode_no_token' }),
            ]),
        sc('bf_decode_real_fm_fl', '真实 FM TokenCreate / FL TokenCreated 解码器集成（info 形状与实时一致）', 'spec §10.5 / _test_token_create_backfill G',
            [
                op({ op: 'backfill_run', platform: 'fourmeme', addresses: ['0xcontract'], topic0: TOPIC.FM.TokenCreate, config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'fm' }, rangeOverride: { fromBlock: 100, toBlock: 100 }, rpc: { head: 200, logs: [fmCreateLog({ token: addr('aa55'), creator: addr('c9'), block: 100, logIndex: 2, txHash: txh('9'), data: coder.encode(['address', 'address', 'uint256', 'string', 'string', 'uint256', 'uint256', 'uint256'], [addr('c9'), addr('aa55'), 77n, 'MyName', 'MN', E.parseEther('1000000'), 0n, 0n]) })], blockTimestamps: { 100: 1700000100 } }, expectId: 'real_fm' }),
                op({ op: 'backfill_run', platform: 'flap', addresses: ['0xcontract'], topic0: TOPIC.FL.TokenCreated, config: { ...baseCfg, chunkBlocks: 100 }, decode: { mode: 'flap' }, rangeOverride: { fromBlock: 200, toBlock: 200 }, rpc: { head: 300, logs: [flCreatedLog({ token: addr('bb66'), creator: addr('c8'), block: 200, logIndex: 3, txHash: txh('8'), data: coder.encode(['uint256', 'address', 'uint256', 'address', 'string', 'string', 'string'], [1790000000n, addr('c8'), 5n, addr('bb66'), 'FlapName', 'FN', 'ipfs://Qm']) })], blockTimestamps: { 200: 1700000200 } }, expectId: 'real_fl' }),
            ]),
    ];
}

// ───────────── 3. collector-cli-backfill.json ─────────────

function buildCliScenarios() {
    const dryGen = (platform, count, blockBase) => ({
        platform, count, blockBase, rangeFrom: blockBase, rangeTo: blockBase + count - 1,
        blockTsBase: 1700000000, tokenBase: platform === 'flap' ? 0x400000 : 0x300000,
        head: blockBase + count + 10,
    });
    return [
        sc('cli_missing_args', 'CLI 缺 --from/--to → usage exit 1', 'spec §10.6',
            [op({ op: 'cli_run', args: [], expectId: 'missing' })]),
        sc('cli_bad_from', 'CLI --from-block 非整数 → FATAL exit 1', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', 'abc', '--to-block', '10'], expectId: 'bad_from' })]),
        sc('cli_neg_and_inverted', 'CLI 负块/from>to → FATAL exit 1', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', '-1', '--to-block', '10'], expectId: 'neg' }),
             op({ op: 'cli_run', args: ['--from-block', '11', '--to-block', '10'], expectId: 'inverted' })]),
        sc('cli_unknown_platform', 'CLI 未知平台 → FATAL exit 1', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', '1', '--to-block', '2', '--platforms', 'solana'], expectId: 'unknown_platform' })]),
        sc('cli_dry_fm', 'CLI --dry fourmeme：真实构造 collector 解析 + getLogs/getBlock，打印将补录数，不写库', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', '100', '--to-block', '101', '--platforms', 'fourmeme', '--dry'], generate: dryGen('fourmeme', 2, 100), expectId: 'dry_fm' })]),
        sc('cli_dry_fl', 'CLI --dry flap：真实 TokenCreated 解析 + rows 打印', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', '200', '--to-block', '200', '--platforms', 'flap', '--dry'], generate: dryGen('flap', 1, 200), expectId: 'dry_fl' })]),
        sc('cli_write_fm_batches', 'CLI 写库：101 行 → 100 批 insert（100+1）+ 50 批回读（3 次 select）', 'spec §10.6 / §14 Q23',
            [op({ op: 'cli_run', args: ['--from-block', '500', '--to-block', '600', '--platforms', 'fourmeme'], generate: dryGen('fourmeme', 101, 500), expectId: 'write_fm' })]),
        sc('cli_write_fail_insert', 'CLI insert 失败 → FATAL exit 1', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', '500', '--to-block', '500', '--platforms', 'fourmeme'], generate: dryGen('fourmeme', 1, 500), db_errors: [{ kind: 'insert', table: 'wss_events', error: { message: 'insert down' } }], expectId: 'write_fail' })]),
        sc('cli_readback_fail', 'CLI 回读 select 失败 → FATAL exit 1', 'spec §10.6',
            [op({ op: 'cli_run', args: ['--from-block', '500', '--to-block', '500', '--platforms', 'fourmeme'], generate: dryGen('fourmeme', 1, 500), db_errors: [{ kind: 'fail_table', table: 'wss_events', error: { message: 'select down' } }], expectId: 'readback_fail' })]),
    ];
}

// ───────────── 4. collector-config.json ─────────────

function buildConfigScenarios() {
    const fmDef = DEFAULT_JSON.fourmemeWs;
    const flDef = DEFAULT_JSON.flapWs;
    const srDef = DEFAULT_JSON.senderResolve;
    return [
        sc('cfg_default_json', 'default.json 三平台相关段全键（fourmemeWs/flapWs/senderResolve）；gangWs 标 jsOnly', 'spec §1.1 / Q6 / §13.3',
            [op({ op: 'config_probe', kind: 'default_json', sections: ['fourmemeWs', 'flapWs', 'senderResolve'], expectId: 'sections' }),
             op({ op: 'config_probe', kind: 'default_json', sections: ['gangWs'], expectId: 'gang_sections_jsOnly', jsOnly: true })]),
        sc('cfg_fm_default_json_env', 'FM 读 default.json + env 端点：字段归一（flushInterval=500 等）', 'spec §1.1 / §1.2',
            [
                op({ op: 'set_env', env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/' + 'k'.repeat(20) } }),
                op({ op: 'new_collector', platform: 'fourmeme', config: { fourmemeWs: fmDef } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fm_probe' }),
            ]),
        sc('cfg_fl_default_json_env', 'FL 读 default.json + env 端点：quoteRate/fullBackfill/pendingBackfill 等', 'spec §1.1 / §1.2',
            [
                op({ op: 'set_env', env: { ANKR_API_KEY: 'a'.repeat(20) } }),
                op({ op: 'new_collector', platform: 'flap', config: { flapWs: flDef } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fl_probe' }),
            ]),
        sc('cfg_code_fallbacks', '配置对象/键缺失走代码回退：flushInterval 2000、ping/reconnect/bnbUsd/quoteRate/|| 与 ?? 边界', 'spec §1.1 / Q6',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: { fourmemeWs: { contracts: { tokenManagerV2: '0xABC' } } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fm_fallback' }),
                op({ op: 'new_collector', platform: 'flap', config: { flapWs: { contracts: { portal: '0xDEF' } } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fl_fallback' }),
                op({ op: 'new_collector', platform: 'fourmeme', config: { fourmemeWs: {
                    contracts: {}, pingIntervalMs: 0, reconnect: { minDelayMs: 0, maxDelayMs: 0 }, bnbUsd: { refreshMs: 0 },
                    tickBuffer: { flushIntervalMs: 0, flushThreshold: 0, batchSize: 0, alertThresholdRows: 0, alertReAlertMs: 0 },
                    minTickBnb: 0, dryRun: 'true',
                    quoteRate: { ttlMs: 0, staleMaxMs: 0, negTtlMs: 0, v2MinWbnbReserve: 0, retryDelayMs: 0, retryMaxAttempts: 0 },
                } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fm_zero_boundaries' }),
                op({ op: 'new_collector', platform: 'flap', config: { flapWs: { contracts: {}, tickBuffer: { alertThresholdRows: null, alertReAlertMs: null, flushThreshold: null, batchSize: null, flushIntervalMs: null }, minTickBnb: null, quoteRate: { ttlMs: null, staleMaxMs: null, negTtlMs: null, v2MinWbnbReserve: null, fullBackfillMinutes: null, backfillRpcUrl: undefined, pendingBackfillMax: null } } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fl_null_boundaries' }),
            ]),
        sc('cfg_experiment_shallow_merge', '实验级覆盖 per-platform 浅合并（minTickBnb 生效；tickBuffer 整对象替换不深合并）', 'spec §1.3 / 架构单测 A4',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: { fourmemeWs: { ...fmDef, ...{ minTickBnb: 0.777, tickBuffer: { flushThreshold: 7, flushIntervalMs: 500 } } } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'merged_explicit' }),
                op({ op: 'new_collector', platform: 'fourmeme', config: { fourmemeWs: { ...fmDef, ...{ minTickBnb: 0.777, tickBuffer: { flushThreshold: 7 } } } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'merged_shallow_replace' }),
                op({ op: 'new_collector', platform: 'flap', config: { flapWs: { ...flDef, ...{ minTickBnb: 0.888, quoteRate: { ...flDef.quoteRate, ttlMs: 1234 } } } } }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'merged_flap' }),
            ]),
        sc('cfg_start_endpoint_missing', 'start 端点为空 FM/FL 各自 throw 逐字消息', 'spec §1.2',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: { fourmemeWs: { contracts: {} } } }),
                op({ op: 'start', expectId: 'fm_throw' }),
                op({ op: 'new_collector', platform: 'flap', config: { flapWs: { contracts: {} } } }),
                op({ op: 'start', expectId: 'fl_throw' }),
            ]),
        sc('cfg_subscribe_v1_and_ws_subscriptions', 'FM subscribeV1 true/false 订阅地址数组；FL portal 地址数组；topic0 白名单顺序', 'spec §3.1 / §4.1 / §5.1',
            [
                op(bnbUsdRule()),
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ subscribeV1: true, contracts: { tokenManagerV2: TM2_DEFAULT, tokenManagerV1: '0xEC4549caDcE5DA21Df6E6422d448034B5233bFbC' } }) }),
                op({ op: 'start' }), op({ op: 'ws_open' }),
                op({ op: 'ws_snapshot_sent', expectId: 'fm_open_frames' }),
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ subscribeV1: false }) }),
                op({ op: 'start' }), op({ op: 'ws_open' }),
                op({ op: 'ws_snapshot_sent', expectId: 'fm_nov1_frames' }),
                op({ op: 'new_collector', platform: 'flap', config: flapConfig() }),
                op({ op: 'start' }), op({ op: 'ws_open' }),
                op({ op: 'ws_snapshot_sent', expectId: 'fl_frames' }),
                op({ op: 'constants', name: 'FM_TOPIC0_MAP', expectId: 'fm_topic0' }),
                op({ op: 'constants', name: 'FL_TOPIC0_MAP', expectId: 'fl_topic0' }),
            ]),
        sc('cfg_token_create_backfill_dirty_throw', 'collector 构造期 tokenCreateBackfill 脏配置 fail-fast（FM/FL）', 'spec §10.1',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: { maxBlocks: 0 } }), expectId: 'fm_throw' }),
                op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: 'bad' }), expectId: 'fl_throw' }),
            ]),
        sc('cfg_sender_resolve_defaults', 'SenderResolver 配置默认值/URL 池/ankrFromEnv/rpcUrls 空数组', 'spec §1.1 / §1.2 / SR:96-128',
            [
                op({ op: 'new_sender_resolver', config: {} }),
                op({ op: 'config_probe', kind: 'resolver', expectId: 'sr_empty' }),
                op({ op: 'call', target: 'resolver._resolveRpcUrls', args: [], expectId: 'sr_urls_default' }),
                op({ op: 'new_sender_resolver', config: srDef }),
                op({ op: 'config_probe', kind: 'resolver', expectId: 'sr_default_json' }),
                op({ op: 'new_sender_resolver', config: { rpcUrls: [], routerEventMap: false } }),
                op({ op: 'call', target: 'resolver._resolveRpcUrls', args: [], expectId: 'sr_empty_urls_default' }),
                op({ op: 'config_probe', kind: 'resolver', expectId: 'sr_router_disabled' }),
                op({ op: 'new_sender_resolver', config: { rpcMode: 'ankrFromEnv' } }),
                op({ op: 'call', target: 'resolver._resolveRpcUrls', args: [], expectId: 'sr_ankr_missing_throw' }),
                op({ op: 'set_env', env: { ANKR_WS_URL: 'wss://rpc.ankr.com/bsc/ws/' + 'z'.repeat(20) } }),
                op({ op: 'call', target: 'resolver._resolveRpcUrls', args: [], expectId: 'sr_ankr_ok' }),
                op({ op: 'new_sender_resolver', config: { rpcUrls: ['https://a.example/', 'https://b.example/'], concurrency: '8', backlogLimit: 0, retryLimit: 0, retryDelayMs: 0 } }),
                op({ op: 'config_probe', kind: 'resolver', expectId: 'sr_boundaries' }),
            ]),
    ];
}

// ───────────── 5. collector-watermark.json ─────────────

function makeRowForPush(token, i, base = 100, extra = {}) {
    return {
        experiment_id: null,
        token_address: token,
        tx_hash: txh((0x9000 + i).toString(16)),
        log_index: i,
        trade_type: 'buy',
        trader_address: addr('d1'),
        sender_address: null,
        price_bnb: 1e-9,
        price_usd: null,
        bnb_amount: 0.1,
        token_amount: 100,
        price_outlier: false,
        block_number: base + i,
        block_time: new Date(DEFAULT_START_MS).toISOString(),
        received_at: new Date(DEFAULT_START_MS).toISOString(),
        platform: 'fourmeme',
        quote_token: null,
        ...extra,
    };
}

function watermarkCoreScenarios(platform) {
    const cfg = platform === 'flap' ? flapConfig({ tokenCreateBackfill: false }) : fmConfig({ tokenCreateBackfill: false });
    const cfgObj = cfg[platform === 'flap' ? 'flapWs' : 'fourmemeWs'];
    cfgObj.tickBuffer = { flushIntervalMs: 500, flushThreshold: 100, batchSize: 500, alertThresholdRows: 5, alertReAlertMs: 150 };
    const tok = addr('aa01');
    const snaps = [
        op({ op: 'new_collector', platform, config: cfg, hooks: true }),
        op({ op: 'push_ticks', token: tok, count: 5, block_base: 100 }),
        op({ op: 'snapshot', expectId: platform + '_s1_alert1', slim_collectors: true, omit: ['rowsPushed'] }),
        op({ op: 'push_ticks', token: tok, count: 20, start_index: 5, block_base: 100 }),
        op({ op: 'snapshot', expectId: platform + '_s2_throttled', slim_collectors: true, omit: ['rowsPushed', 'tickRows'] }),
        op({ op: 'clock_advance_ms', ms: 160 }),
        op({ op: 'push_ticks', token: tok, count: 1, start_index: 25, block_base: 100 }),
        op({ op: 'snapshot', expectId: platform + '_s3_alert2', slim_collectors: true, omit: ['rowsPushed', 'tickRows'] }),
        op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
        op({ op: 'push_ticks', token: tok, count: 1, start_index: 26, block_base: 100 }),
        op({ op: 'snapshot', expectId: platform + '_s4_recovered', slim_collectors: true, omit: ['rowsPushed', 'tickRows'] }),
        op({ op: 'clock_advance_ms', ms: 200 }),
        op({ op: 'push_ticks', token: tok, count: 5, start_index: 27, block_base: 100 }),
        op({ op: 'snapshot', expectId: platform + '_s5_alert3', slim_collectors: true, omit: ['rowsPushed', 'tickRows'] }),
    ];
    return sc('wm_sequence_' + platform, platform.toUpperCase() + ' 水位告警 1→2→3 + 节流峰值 + 回落恰一次 + 绝不丢行', 'spec §6.4 / §11.1 / _test_tick_buffer_watermark', snaps);
}

function buildWatermarkScenarios() {
    const tok = addr('bb02');
    return [
        watermarkCoreScenarios('fourmeme'),
        watermarkCoreScenarios('flap'),
        sc('wm_defaults_fm_fl', '水位/flush 缺省值（阈值 100000 / reAlert 600000）FM+FL', 'spec §6.4 / §1.1',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fm_cfg' }),
                op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false }) }),
                op({ op: 'config_probe', kind: 'collector', expectId: 'fl_cfg' }),
            ]),
        sc('wm_alert_threshold_zero_and_realert_zero', 'alertThresholdRows=0 / reAlert=0 边界（?? 保留 0 → 每次 push 都告警）', 'spec §6.4 / §1.1',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false, tickBuffer: { alertThresholdRows: 0, alertReAlertMs: 0 } }) }),
                op({ op: 'push_ticks', token: tok, count: 3, block_base: 10 }),
                op({ op: 'snapshot', expectId: 'snap' }),
            ]),
        sc('wm_callback_throw_swallowed', '_onTickBufferHighWatermark 抛错被吞：告警计数/峰值照常、不崩', 'spec §6.4 / §11.3',
            [
                op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, tickBuffer: { alertThresholdRows: 2, alertReAlertMs: 600000 } }), hooks: true, hookWatermarkThrows: true }),
                op({ op: 'push_ticks', token: tok, count: 2, block_base: 20 }),
                op({ op: 'snapshot', expectId: 'snap' }),
            ]),
        sc('wm_flush_success_duplicates_batch', 'tickBuffer flush：batchSize=2 分批 upsert（onConflict/ignoreDuplicates）+ 23505/duplicate message 视同成功', 'spec §2.1 / §6.4',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false, tickBuffer: { batchSize: 2, flushThreshold: 100, flushIntervalMs: 500 } }) }),
                op({ op: 'push_ticks', token: tok, count: 5, block_base: 100 }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_batches' }),
                op({ op: 'db_upsert_result', table: 'wss_price_ticks', error: { code: '23505', message: 'duplicate key value violates unique constraint' } }),
                op({ op: 'push_ticks', token: tok, count: 2, start_index: 5, block_base: 100 }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_23505' }),
                op({ op: 'db_clear_errors', upsert: true }),
                op({ op: 'db_upsert_result', table: 'wss_price_ticks', error: { message: 'possible duplicate row' } }),
                op({ op: 'push_ticks', token: tok, count: 2, start_index: 7, block_base: 100 }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_duplicate_msg' }),
            ]),
        sc('wm_flush_data_error_bisect', '数据错误单行丢弃+多行二分定位（bad tick 丢弃、好行写出、ticksFlushFailed 计数）', 'spec §2.1 / §11.3',
            [
                op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, tickBuffer: { batchSize: 10, flushIntervalMs: 500 } }) }),
                op({ op: 'db_upsert_result', table: 'wss_price_ticks', error: { message: 'invalid input syntax for type numeric' }, matchRows: { field: 'token_address', equals: '0xbad' } }),
                op({ op: 'push_tick', row: makeRowForPush(addr('good1'), 0, 100, { token_address: '0xgood1' }) }),
                op({ op: 'push_tick', row: makeRowForPush('0xbad', 1, 100, { token_address: '0xbad' }) }),
                op({ op: 'push_tick', row: makeRowForPush('0xgood2', 2, 100, { token_address: '0xgood2' }) }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_bisect' }),
                op({ op: 'db_clear_errors', upsert: true }),
                op({ op: 'push_tick', row: makeRowForPush('0xbad', 3, 100, { token_address: '0xbad' }) }),
                op({ op: 'db_upsert_result', table: 'wss_price_ticks', error: { message: 'out of range value' }, matchRows: { field: 'token_address', equals: '0xbad' } }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_single_bad' }),
            ]),
        sc('wm_flush_network_error_no_drop', '非数据错误整批 unshift 回 buffer（顺序不变、绝不丢行）+ 下轮恢复写出', 'spec §2.1 / §11.3',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false, tickBuffer: { batchSize: 2, flushThreshold: 100, flushIntervalMs: 500 } }) }),
                op({ op: 'db_upsert_result', table: 'wss_price_ticks', error: { message: 'network timeout' } }),
                op({ op: 'push_ticks', token: tok, count: 3, block_base: 200 }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_failed_kept' }),
                op({ op: 'db_clear_errors', upsert: true }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap_recovered' }),
            ]),
        sc('wm_dry_run_discard', 'dryRun=true：tickBuffer flush 丢弃不写库', 'spec §2.1 / §1.1',
            [
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false, dryRun: true }) }),
                op({ op: 'push_ticks', token: tok, count: 3, block_base: 300 }),
                op({ op: 'call', target: 'collector._flushTickBuffer', args: [] }),
                op({ op: 'snapshot', expectId: 'snap' }),
            ]),
        sc('wm_flush_interval_timer', 'flushIntervalMs=500 定时器到点自动 _flushTickBuffer；stop 清定时器', 'spec §3.8 / §6.4',
            [
                op(bnbUsdRule()),
                op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false, tickBuffer: { flushIntervalMs: 500, batchSize: 500 } }) }),
                op({ op: 'start' }),
                op({ op: 'push_ticks', token: tok, count: 3, block_base: 400 }),
                op({ op: 'clock_advance_ms', ms: 500 }),
                op({ op: 'snapshot', expectId: 'snap_written' }),
                op({ op: 'stop' }),
                op({ op: 'timers_snapshot', expectId: 'timers_after_stop' }),
            ]),
    ];
}

// ───────────── 6. collector-wss-event-writer.json ─────────────

function buildWriterScenarios() {
    const infoTok = (token, extra = {}) => ({ token, blockTimeMs: DEFAULT_START_MS, blockNumber: 100, txHash: txh('1'), ...extra });
    const cfg = (eventRetryMs, thr, re) => ({ eventRetryMs, eventAlertThresholdRows: thr, eventAlertReAlertMs: re });
    return [
        sc('wr_defaults_config_probe', 'WssEventWriter 默认参数与 || / ?? 边界', 'spec §9 / _test_wss_event_writer_retry F',
            [
                op({ op: 'new_writer', config: {} }),
                op({ op: 'config_probe', kind: 'writer', expectId: 'default' }),
                op({ op: 'new_writer', config: { eventRetryMs: 0, eventAlertThresholdRows: 0, eventAlertReAlertMs: 0 } }),
                op({ op: 'config_probe', kind: 'writer', expectId: 'zeros' }),
                op({ op: 'new_writer', config: { eventRetryMs: 5000, eventAlertThresholdRows: null, eventAlertReAlertMs: null } }),
                op({ op: 'config_probe', kind: 'writer', expectId: 'custom_null' }),
                op({ op: 'call', target: 'writer.getStats', args: [], expectId: 'stats' }),
            ]),
        sc('wr_row_shape_and_immediate_write', 'enqueue 行形状 4 类 kind + token 缺失/blockTimeMs 0 边界；立即单行 insert；start 幂等', 'spec §2.2 / §9',
            [
                op({ op: 'new_writer', config: cfg(30000, 1000, 600000) }),
                op({ op: 'writer_start' }),
                op({ op: 'writer_start' }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'fourmeme', info: infoTok(addr('aa01'), { symbol: 'S', blockTimeMs: 0 }) }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'flap', info: { blockNumber: 5 } }),
                op({ op: 'writer_enqueue', kind: 'graduation', platform: 'fourmeme', info: infoTok(addr('aa02'), { fundsBnb: 15 }) }),
                op({ op: 'writer_enqueue', kind: 'token_quote_set', platform: 'flap', info: { token: addr('aa03'), quoteToken: addr('bb03'), blockNumber: 7, logIndex: 2, blockTimeMs: DEFAULT_START_MS, txHash: txh('7') } }),
                op({ op: 'snapshot', expectId: 'snap' }),
                op({ op: 'call', target: 'writer.getStats', args: [], expectId: 'stats' }),
                op({ op: 'timers_snapshot', expectId: 'timers_one_interval' }),
            ]),
        sc('wr_fail_queue_then_recover', '写失败进队（eventsWritten 不计、queuePeak）+ warn；DB 恢复 _flush 清空', 'spec §9 / _test_wss_event_writer_retry C',
            [
                op({ op: 'new_writer', config: {} }),
                op({ op: 'writer_start' }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'db down' } }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'fourmeme', info: infoTok(addr('f1')) }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'fourmeme', info: infoTok(addr('f2')) }),
                op({ op: 'snapshot', expectId: 'snap_queued' }),
                op({ op: 'db_clear_errors', insert: true }),
                op({ op: 'writer_flush' }),
                op({ op: 'snapshot', expectId: 'snap_recovered' }),
            ]),
        sc('wr_bad_head_not_blocking', 'per-row 独立重试：队头坏行不堵好行、失败行保相对序、下轮全清', 'spec §9 / _test_wss_event_writer_retry A',
            [
                op({ op: 'new_writer', config: {} }),
                op({ op: 'writer_start' }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [
                    { kind: 'token_create', platform: 'fourmeme', token_address: '0xbad1', payload: { token: '0xbad1' }, block_time: null },
                    { kind: 'token_create', platform: 'fourmeme', token_address: '0xgood1', payload: { token: '0xgood1' }, block_time: null },
                    { kind: 'graduation', platform: 'fourmeme', token_address: '0xbad2', payload: { token: '0xbad2' }, block_time: null },
                    { kind: 'graduation', platform: 'fourmeme', token_address: '0xgood2', payload: { token: '0xgood2' }, block_time: null },
                ] }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'row bad' }, matchRows: { field: 'token_address', equals: '0xbad1' } }),
                op({ op: 'db_insert_result', table: 'wss_events', error: null }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'row bad' }, matchRows: { field: 'token_address', equals: '0xbad2' } }),
                op({ op: 'writer_flush' }),
                op({ op: 'snapshot', expectId: 'snap_after_flush1' }),
                op({ op: 'db_clear_errors', insert: true }),
                op({ op: 'writer_flush' }),
                op({ op: 'snapshot', expectId: 'snap_after_flush2' }),
            ]),
        sc('wr_flush_in_progress_enqueue_late', 'flush 进行中 enqueue 失败 push 进同一 _queue 被同轮 while 消费（不丢）', 'spec §9 / _test_wss_event_writer_retry B',
            [
                op({ op: 'new_writer', config: {} }),
                op({ op: 'writer_start' }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'late bad' }, matchRows: { field: 'token_address', equals: '0xlate' } }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [{ kind: 'token_create', platform: 'fourmeme', token_address: '0xgood', payload: {}, block_time: null }] }),
                op({ op: 'writer_flush_with_late_enqueue', kind: 'token_create', platform: 'fourmeme', info: { token: '0xlate', blockTimeMs: DEFAULT_START_MS } }),
                op({ op: 'snapshot', expectId: 'snap' }),
            ]),
        sc('wr_watermark_throttle_recover_realert', '队列水位：超阈告警节流/queuePeak/回落恰一次 info/跨窗再告', 'spec §9 / _test_wss_event_writer_retry D',
            [
                op({ op: 'new_writer', config: cfg(30000, 5, 120) }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [1, 2, 3, 4].map((i) => ({ kind: 'k', token_address: 'a' + i, payload: {} })) }),
                op({ op: 'writer_watermark' }),
                op({ op: 'snapshot', expectId: 's1_below' }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [1, 2, 3, 4, 5, 6].map((i) => ({ kind: 'k', token_address: 'a' + i, payload: {} })) }),
                op({ op: 'writer_watermark' }),
                op({ op: 'writer_watermark' }),
                op({ op: 'writer_watermark' }),
                op({ op: 'snapshot', expectId: 's2_alerted_throttled' }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [1, 2].map((i) => ({ kind: 'k', token_address: 'b' + i, payload: {} })) }),
                op({ op: 'writer_watermark' }),
                op({ op: 'writer_watermark' }),
                op({ op: 'snapshot', expectId: 's3_recovered_once' }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ kind: 'k', token_address: 'c' + i, payload: {} })) }),
                op({ op: 'clock_advance_ms', ms: 130 }),
                op({ op: 'writer_watermark' }),
                op({ op: 'snapshot', expectId: 's4_realert' }),
            ]),
        sc('wr_stop_residual_and_idempotent', 'stop：flush 失败残余 kind 去重 error 日志；二次 stop 幂等；_retryTimer 清理', 'spec §9 / _test_wss_event_writer_retry E',
            [
                op({ op: 'new_writer', config: {} }),
                op({ op: 'writer_start' }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'stop fail' } }),
                op({ op: 'set_field', target: 'writer', path: '_queue', value: [
                    { kind: 'token_create', token_address: 'b1', payload: {} }, { kind: 'token_create', token_address: 'b2', payload: {} }, { kind: 'graduation', token_address: 'g1', payload: {} },
                ] }),
                op({ op: 'writer_stop' }),
                op({ op: 'snapshot', expectId: 'snap_stop1' }),
                op({ op: 'writer_stop' }),
                op({ op: 'snapshot', expectId: 'snap_stop2' }),
            ]),
        sc('wr_start_before_enqueue_Q7', 'Q7 生命周期边界：start 前 enqueue（_supabase=null→TypeError→入队）；start 后定时 flush 写出', 'spec §9 / §14 Q7',
            [
                op({ op: 'new_writer', config: { eventRetryMs: 30000 } }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'fourmeme', info: infoTok(addr('e1')) }),
                op({ op: 'snapshot', expectId: 's1_queued' }),
                op({ op: 'writer_start' }),
                op({ op: 'clock_advance_ms', ms: 30000 }),
                op({ op: 'snapshot', expectId: 's2_flushed_by_timer' }),
            ]),
        sc('wr_stop_after_enqueue_Q7', 'Q7 生命周期边界：stop 后 enqueue 仍尝试写，成功/失败入队但定时器已清（需手动 flush）', 'spec §9 / §14 Q7',
            [
                op({ op: 'new_writer', config: { eventRetryMs: 30000 } }),
                op({ op: 'writer_start' }),
                op({ op: 'writer_stop' }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'fourmeme', info: infoTok(addr('g1')) }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'after stop fail' } }),
                op({ op: 'writer_enqueue', kind: 'token_create', platform: 'fourmeme', info: infoTok(addr('g2')) }),
                op({ op: 'snapshot', expectId: 's1_after_stop' }),
                op({ op: 'db_clear_errors', insert: true }),
                op({ op: 'writer_flush' }),
                op({ op: 'snapshot', expectId: 's2_manual_flush' }),
            ]),
        sc('wr_custom_retry_timer', 'eventRetryMs=5000 到点自动重试 flush 清空队列', 'spec §9 / §3.8',
            [
                op({ op: 'new_writer', config: { eventRetryMs: 5000 } }),
                op({ op: 'writer_start' }),
                op({ op: 'db_insert_result', table: 'wss_events', error: { message: 'tmp fail' } }),
                op({ op: 'writer_enqueue', kind: 'graduation', platform: 'flap', info: infoTok(addr('h1')) }),
                op({ op: 'db_clear_errors', insert: true }),
                op({ op: 'clock_advance_ms', ms: 4999 }),
                op({ op: 'snapshot', expectId: 's1_not_yet' }),
                op({ op: 'clock_advance_ms', ms: 1 }),
                op({ op: 'snapshot', expectId: 's2_flushed' }),
            ]),
    ];
}

// ───────────── 7. collector-ring.json ─────────────

function ringCfg(platform) {
    return platform === 'flap' ? flapConfig({ tokenCreateBackfill: false }) : fmConfig({ tokenCreateBackfill: false });
}
function ringOps(platform, token, extra = {}) {
    const cfg = ringCfg(platform);
    const ops = [];
    if (platform === 'fourmeme') for (const r of fmDefaultPreheatRules(token.toLowerCase(), ZERO)) ops.push(r);
    ops.push(op({ op: 'new_collector', platform, config: cfg, ...extra }));
    return ops;
}
function ringScenario(id, desc, platform, steps) {
    const ops = (steps.constructor === Function ? steps : () => steps);
    return sc(id, desc, 'spec §6.3 / _test_cheat_mem_pull_ticks A1-A14', (typeof ops === 'function' ? ops() : ops));
}

function buildRingScenarios() {
    const out = [];
    const pullSmall = (id, platform) => {
        const tok = addr('11');
        out.push(sc(id + '_' + platform, platform.toUpperCase() + ' 行环：TokenCreate 播种 partial:false + 10 行全量拉取（引用相同）', 'spec §6.3 / §11.1', [
            ...ringOps(platform, tok),
            op({ op: 'ring_bulk', token: tok, seed_create: true, count: 10, block_base: 100 }),
            op({ op: 'ring_pull', token: tok, include_rows: true, expectId: 'pull' }),
            op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }),
        ]));
    };
    pullSmall('ring_seed_small', 'fourmeme');
    pullSmall('ring_seed_small', 'flap');

    for (const platform of ['fourmeme', 'flap']) {
        const tok = addr('12');
        const ops = [];
        if (platform === 'fourmeme') for (const r of fmDefaultPreheatRules(tok, ZERO)) ops.push(r);
        ops.push(op({ op: 'new_collector', platform, config: ringCfg(platform) }));
        ops.push(op({ op: 'ring_bulk', token: tok, seed_create: true, count: 0 }));
        ops.push(op({ op: 'ring_push_one', token: tok, block_number: 5, log_index: 2, tx_hash: 'z', expectId: 'push_z' }));
        ops.push(op({ op: 'ring_push_one', token: tok, block_number: 5, log_index: 1, tx_hash: 'a', expectId: 'push_a' }));
        ops.push(op({ op: 'ring_push_one', token: tok, block_number: 4, log_index: 9, tx_hash: 'b', expectId: 'push_b' }));
        ops.push(op({ op: 'ring_pull', token: tok, include_rows: true, expectId: 'pull_sorted' }));
        ops.push(op({ op: 'ring_push_one', token: tok, block_number: undefined, log_index: undefined, tx_hash: 'nobn', expectId: 'push_nobn' }));
        ops.push(op({ op: 'ring_push_one', token: tok, block_number: 6, log_index: 0, tx_hash: 'last', expectId: 'push_last' }));
        ops.push(op({ op: 'ring_pull', token: tok, indices: [0, 1, 2, 3, 4, 5], expectId: 'pull_missing_keys' }));
        out.push(sc('ring_unsorted_' + platform, platform.toUpperCase() + ' 行环乱序 push 链上真序排序 + 缺 block/log 排序键', 'spec §6.3 / §11.1 / A9', ops));

        const tokU = addr('13');
        const opsU = [];
        opsU.push(op({ op: 'new_collector', platform, config: ringCfg(platform) }));
        opsU.push(op({ op: 'ring_bulk', token: tokU, count: 10, block_base: 50 }));
        opsU.push(op({ op: 'ring_pull', token: tokU, include_rows: true, expectId: 'pull_unseeded_1' }));
        opsU.push(op({ op: 'ring_pull', token: tokU, indices: [0, 9], expectId: 'pull_unseeded_2' }));
        opsU.push(op({ op: 'ring_pull', token: '0xunknown', expectId: 'unknown_null' }));
        opsU.push(op({ op: 'stop' }));
        opsU.push(op({ op: 'ring_pull', token: tokU, expectId: 'after_stop_null' }));
        opsU.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('ring_unseeded_partial_stop_' + platform, platform.toUpperCase() + ' 未播种 partial:true + ringPartialPulls + stop 清环', 'spec §6.3 / §11.1 / D4', opsU));
    }

    // 满帽/重叠/head 保底（FM/FL 交错覆盖）
    const capCases = [
        ['ring_cap_3500_fm', 'fourmeme', 3500, [0, 299, 300, 3299], '0x0', '0x299', '0x500', '0x3499'],
        ['ring_cap_3400_fl', 'flap', 3400, [0, 299, 300, 3299], '0x0', '0x299', '0x400', '0x3399'],
        ['ring_cap_3200_overlap_fm', 'fourmeme', 3200, [0, 199, 200, 2199, 2200], '0x0', '0xc7', '0xc8', '0xc7f'],
        ['ring_cap_4000_head_fl', 'flap', 4000, [0, 299, 300, 3299], '0x0', '0x299', '0x1000', '0x3e7'],
    ];
    // 注：tx_hash 生成：idx<4096 为 0x + hex(idx)，>=4096 也 hex 无 padding；比较用实际值
    for (const [id, platform, count, indices, ...txs] of capCases) {
        const tok = addr('14');
        const ops = [];
        if (platform === 'fourmeme') for (const r of fmDefaultPreheatRules(tok, ZERO)) ops.push(r);
        ops.push(op({ op: 'new_collector', platform, config: ringCfg(platform) }));
        ops.push(op({ op: 'ring_bulk', token: tok, seed_create: true, count, block_base: 0 }));
        ops.push(op({ op: 'ring_pull', token: tok, indices, first_last_tx: true, expectId: 'pull' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc(id, platform.toUpperCase() + ' 行环满帽 ' + count + ' 行：head300+tail3000 拼接去重/capped/anchorTickCount/引用', 'spec §6.3 / §11.1 / A1-A6', ops));
    }

    // 清扫 59 vs 61 min + 复活 partial + Q14 迟到 create 不升级 + 重复 create 不重置 + 小写 key + 尘 tick
    {
        const base = 1760000000000;
        const A = addr('a1'), B = addr('b2'), C = addr('c3'), D = addr('d4'), E = '0xAbCdEf0000000000000000000000000000007777';
        const EL = E.toLowerCase();
        out.push(sc('ring_sweep_59_61_resurrect_q14', '行环惰性清扫 59min 保留 / 61min 清除 / 复活 partial / 迟到 TokenCreate 不升级（Q14）/ 重复 create 不重置 / 小写键 / 尘 tick 入环', 'spec §6.3 / §14 Q14 / A10-A13', [
            ...fmDefaultPreheatRules(A, ZERO), ...fmDefaultPreheatRules(B, ZERO), ...fmDefaultPreheatRules(C, ZERO), ...fmDefaultPreheatRules(D, ZERO), ...fmDefaultPreheatRules(E, ZERO), ...fmDefaultPreheatRules(EL, ZERO),
            op({ op: 'new_collector', platform: 'fourmeme', config: ringCfg('fourmeme') }),
            op({ op: 'ring_bulk', token: A, seed_create: true, count: 1, block_base: 1 }),
            op({ op: 'clock_advance_ms', ms: 59 * 60 * 1000 }),
            op({ op: 'ring_bulk', token: B, seed_create: true, count: 1, block_base: 2 }),
            op({ op: 'snapshot', expectId: 'at59min', slim_collectors: true, omit: ['rowsPushed'] }),
            op({ op: 'clock_advance_ms', ms: 6 * 60 * 1000 }),
            op({ op: 'ring_bulk', token: C, seed_create: true, count: 1, block_base: 3 }),
            op({ op: 'ring_pull', token: A, expectId: 'A_swept_null' }),
            op({ op: 'snapshot', expectId: 'at61min_swept', slim_collectors: true, omit: ['rowsPushed'] }),
            op({ op: 'ring_bulk', token: A, count: 1, block_base: 4 }),
            op({ op: 'ring_pull', token: A, include_rows: true, expectId: 'A_resurrected_partial' }),
            // D: trade first (lazy partial), late create does not upgrade (Q14)
            op({ op: 'ring_push_one', token: D, block_number: 10, log_index: 0, tx_hash: 'd1' }),
            op({ op: 'ring_bulk', token: D, seed_create: true, count: 0 }),
            op({ op: 'ring_pull', token: D, include_rows: true, expectId: 'D_late_create_stays_partial' }),
            // duplicate create does not reset
            op({ op: 'ring_bulk', token: C, seed_create: true, count: 0 }),
            op({ op: 'ring_pull', token: C, expectId: 'C_dup_create_no_reset' }),
            // mixed-case TokenCreate token key lower
            op({ op: 'call', target: 'collector._handleTokenCreate', args: [{ creator: addr('cc'), token: E, requestId: '1', name: 'E', symbol: 'E', totalSupply: 1e9, blockNumber: 19, blockTimeMs: DEFAULT_START_MS, txHash: txh('e1') }] }),
            op({ op: 'ring_bulk', token: EL, count: 2, block_base: 20 }),
            op({ op: 'ring_pull', token: EL, include_rows: true, expectId: 'E_lower_key_seed' }),
            op({ op: 'ring_pull', token: E, expectId: 'E_upper_pull_null' }),
            // dust tick enters ring
            op({ op: 'push_tick', row: makeRowForPush(EL, 0, 30, { bnb_amount: 0.0001, platform: 'fourmeme', price_bnb: 1e-9 }) }),
            op({ op: 'ring_pull', token: EL, include_rows: true, expectId: 'E_dust_in_ring' }),
            op({ op: 'snapshot', expectId: 'final_snap', slim_collectors: true, omit: ['rowsPushed'] }),
        ]));
    }
    return out;
}

// ───────────── 8. collector-quote-math.json ─────────────

const PCS_V2_FACTORY_LOWER = PCS_V2_FACTORY.toLowerCase();
const PCS_V3_FACTORY_LOWER = PCS_V3_FACTORY.toLowerCase();

function isqrtBig(n) {
    if (n < 2n) return n;
    let x = n;
    let y = (x + 1n) / 2n;
    while (y < x) { x = y; y = (x + n / x) / 2n; }
    return x;
}
function sqrtPForRatio(num, den = 1n) {
    return isqrtBig((BigInt(num) << 192n) / BigInt(den));
}

function qContractRule(to, method, args, response, extra = {}) {
    return op({ op: 'rpc_canned', match: { to: to.toLowerCase(), method, ...(args !== undefined ? { args } : {}) }, response, ...extra });
}
function addV2Rules(ops, { quote, pair, r0, r1, token0, dec }) {
    ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [quote, WBNB] }, response: pair }));
    if (pair && pair !== ZERO) {
        ops.push(qContractRule(pair, 'getReserves', [], [r0, r1, 0n]));
        ops.push(qContractRule(pair, 'token0', [], token0));
        if (dec !== undefined) ops.push(qContractRule(quote, 'decimals', [], BigInt(dec)));
    }
}
function addV3Rules(ops, { quote, other, pools, dec, token0ForPool, sqrtForPool }) {
    // pools: {fee: {pool, liq, token0, sqrtP}}
    for (const [feeStr, p] of Object.entries(pools)) {
        const fee = Number(feeStr);
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V3_FACTORY_LOWER, method: 'getPool', args: [quote, other, fee] }, response: p.pool }));
        if (p.pool && p.pool !== ZERO) {
            ops.push(qContractRule(p.pool, 'liquidity', [], p.liq));
            if (p.sqrtP !== undefined) {
                ops.push(qContractRule(p.pool, 'slot0', [], { sqrtPriceX96: p.sqrtP, tick: 0n, observationIndex: 0n, observationCardinality: 0n, observationCardinalityNext: 0n, feeProtocol: 0n, unlocked: true }));
                ops.push(qContractRule(p.pool, 'token0', [], p.token0));
            }
        }
    }
    if (dec !== undefined) ops.push(qContractRule(quote, 'decimals', [], BigInt(dec)));
}

function buildQuoteMathScenarios() {
    const out = [];
    // 1) dust 边界
    out.push(sc('qm_dust_boundary', 'isDustV2WbnbReserve FM/FL 边界 ±1wei/自定义阈值/0', 'spec §4.3 / §5.7 / §11.1', [
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [9999999999999999n, 0.01], expectId: 'fm_below' }),
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [10000000000000000n, 0.01], expectId: 'fm_exact' }),
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [10000000000000001n, 0.01], expectId: 'fm_above' }),
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [14201060353170n], expectId: 'fm_t111' }),
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [499999999999999999n, 0.5], expectId: 'fm_custom_below' }),
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [500000000000000000n, 0.5], expectId: 'fm_custom_exact' }),
        op({ op: 'call', target: 'FM.isDustV2WbnbReserve', args: [0n, 0], expectId: 'fm_zero_min_zero' }),
        op({ op: 'call', target: 'FL.isDustV2WbnbReserve', args: [9999999999999999n, 0.01], expectId: 'fl_below' }),
        op({ op: 'call', target: 'FL.isDustV2WbnbReserve', args: [10000000000000000n, 0.01], expectId: 'fl_exact' }),
        op({ op: 'call', target: 'FL.isDustV2WbnbReserve', args: [14201060353170n], expectId: 'fl_t111' }),
    ]));

    const v2Cases = [
        ['token0_quote_dec6', { dec: 6, token0: null, r0: 1000n * 10n ** 6n, r1: 2n * 10n ** 18n }],
        ['token0_wbnb_dec6', { dec: 6, token0: WBNB, r0: 2n * 10n ** 18n, r1: 1000n * 10n ** 6n }],
        ['token0_quote_dec18', { dec: 18, token0: null, r0: 1000n * 10n ** 18n, r1: 2n * 10n ** 18n }],
    ];
    for (const platform of ['fourmeme', 'flap']) {
        const qA = addr('a001'), qB = addr('a002'), qC = addr('a003'), qD = addr('a004'), qE = addr('a005'), qF = addr('a006');
        const ops = [];
        const rules = [];
        const mk = (quote, pair, c) => addV2Rules(rules, { quote, pair, r0: c.r0, r1: c.r1, token0: c.token0 === null ? quote : c.token0, dec: c.dec });
        mk(qA, addr('f001'), v2Cases[0][1]);
        mk(qB, addr('f002'), v2Cases[1][1]);
        mk(qC, addr('f003'), v2Cases[2][1]);
        rules.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [qD, WBNB] }, response: ZERO }));
        // zero reserve qE
        rules.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [qE, WBNB] }, response: addr('f005') }));
        rules.push(qContractRule(addr('f005'), 'getReserves', [], [0n, 2n * 10n ** 18n, 0n]));
        rules.push(qContractRule(addr('f005'), 'token0', [], qE));
        rules.push(qContractRule(qE, 'decimals', [], 6n));
        // dust boundary qF: r1 = minWei-1
        const minWei = 10n ** 16n;
        rules.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [qF, WBNB] }, response: addr('f006') }));
        rules.push(qContractRule(addr('f006'), 'getReserves', [], [1000n * 10n ** 6n, minWei - 1n, 0n]));
        rules.push(qContractRule(addr('f006'), 'token0', [], qF));
        rules.push(qContractRule(qF, 'decimals', [], 6n));
        ops.push(...rules);
        ops.push(op({ op: 'new_collector', platform, config: platform === 'flap' ? flapConfig({ tokenCreateBackfill: false }) : fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call', target: 'collector._ensurePcsContracts', args: [] }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qA], expectId: 'v2_token0_quote_dec6' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qB], expectId: 'v2_token0_wbnb_dec6' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qC], expectId: 'v2_token0_quote_dec18' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qD], expectId: 'v2_no_pair' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qE], expectId: 'v2_zero_reserve' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qF], expectId: 'v2_dust_downgrade' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qB], expectId: 'v2_repeat_cached_decimals' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('qm_v2_formula_' + platform, platform.toUpperCase() + ' V2 汇率公式：dec6/18、token0 双向、无池、零储备、灰尘降级（FL 计数）', 'spec §4.3 / §5.7 / §11.1', ops));

        // custom threshold 0.5
        const qG = addr('a0f1'), qH = addr('a0f2');
        const opsT = [];
        addV2Rules(opsT, { quote: qG, pair: addr('f0f1'), r0: 1000n * 10n ** 6n, r1: 499999999999999999n, token0: qG, dec: 6 });
        addV2Rules(opsT, { quote: qH, pair: addr('f0f2'), r0: 1000n * 10n ** 6n, r1: 500000000000000000n, token0: qH, dec: 6 });
        opsT.push(op({ op: 'new_collector', platform, config: (platform === 'flap' ? flapConfig({ tokenCreateBackfill: false, quoteRate: { v2MinWbnbReserve: 0.5 } }) : fmConfig({ tokenCreateBackfill: false, quoteRate: { v2MinWbnbReserve: 0.5 } })) }));
        opsT.push(op({ op: 'call', target: 'collector._ensurePcsContracts', args: [] }));
        opsT.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qG], expectId: 'custom_below' }));
        opsT.push(op({ op: 'call', target: 'collector._fetchQuoteRateV2', args: [qH], expectId: 'custom_exact' }));
        opsT.push(op({ op: 'snapshot', expectId: 'snap_stats', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('qm_v2_custom_dust_threshold_' + platform, platform.toUpperCase() + ' V2 自定义灰尘阈值 0.5 边界 ±1wei', 'spec §4.3 / §5.7', opsT));

        // V3 formula cases
        const q1 = addr('b001'), q2 = addr('b002'), q3 = addr('b003'), q4 = addr('b004'), q5 = addr('b005');
        const sqrt2 = sqrtPForRatio(2);
        const ops3 = [];
        // depth selection for q1: fee100 pool zero-liq, fee500 poolB liq100, fee2500 poolC liq100 tie, fee10000 ZERO
        addV3Rules(ops3, { quote: q1, other: WBNB, dec: 18, pools: {
            100: { pool: addr('d001'), liq: 0n },
            500: { pool: addr('d002'), liq: 100n, sqrtP: sqrtPForRatio(2), token0: q1 },
            2500: { pool: addr('d003'), liq: 100n, sqrtP: sqrtPForRatio(3), token0: q1 },
            10000: { pool: ZERO },
        } });
        // all liq zero q2
        addV3Rules(ops3, { quote: q2, other: WBNB, dec: 18, pools: { 100: { pool: addr('d011'), liq: 0n }, 500: { pool: ZERO }, 2500: { pool: ZERO }, 10000: { pool: ZERO } } });
        // all zero pools q3
        addV3Rules(ops3, { quote: q3, other: WBNB, dec: 18, pools: { 100: { pool: ZERO }, 500: { pool: ZERO }, 2500: { pool: ZERO }, 10000: { pool: ZERO } } });
        // sqrtP=0 q4
        addV3Rules(ops3, { quote: q4, other: WBNB, dec: 18, pools: { 100: { pool: addr('d004'), liq: 5n, sqrtP: 0n, token0: q4 }, 500: { pool: ZERO }, 2500: { pool: ZERO }, 10000: { pool: ZERO } } });
        // spec cases: q5 dec18 token0=quote; q6 dec6 token0=quote; q7 dec6 token0=other
        const q6 = addr('b006'), q7 = addr('b007');
        addV3Rules(ops3, { quote: q5, other: WBNB, dec: 18, pools: { 100: { pool: ZERO }, 500: { pool: addr('d005'), liq: 10n, sqrtP: sqrt2, token0: q5 }, 2500: { pool: ZERO }, 10000: { pool: ZERO } } });
        addV3Rules(ops3, { quote: q6, other: WBNB, dec: 6, pools: { 100: { pool: addr('d006'), liq: 10n, sqrtP: sqrt2, token0: q6 }, 500: { pool: ZERO }, 2500: { pool: ZERO }, 10000: { pool: ZERO } } });
        addV3Rules(ops3, { quote: q7, other: WBNB, dec: 6, pools: { 100: { pool: addr('d007'), liq: 10n, sqrtP: sqrt2, token0: WBNB }, 500: { pool: ZERO }, 2500: { pool: ZERO }, 10000: { pool: ZERO } } });
        ops3.push(op({ op: 'new_collector', platform, config: platform === 'flap' ? flapConfig({ tokenCreateBackfill: false }) : fmConfig({ tokenCreateBackfill: false }) }));
        ops3.push(op({ op: 'call', target: 'collector._ensurePcsContracts', args: [] }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q1, WBNB], expectId: 'v3_deepest_tie_stable' }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q2, WBNB], expectId: 'v3_all_liq_zero' }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q3, WBNB], expectId: 'v3_all_pools_zero' }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q4, WBNB], expectId: 'v3_sqrt_zero' }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q5, WBNB], expectId: 'v3_dec18_token0_quote' }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q6, WBNB], expectId: 'v3_dec6_token0_quote' }));
        ops3.push(op({ op: 'call', target: 'collector._fetchQuoteRateV3', args: [q7, WBNB], expectId: 'v3_dec6_token0_other' }));
        ops3.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('qm_v3_formula_' + platform, platform.toUpperCase() + ' V3 汇率：全 fee 档/零流动性过滤/最深池+稳定 tie/sqrtP 边界/token0 双向/dec6·18', 'spec §4.3 / §5.7 / §11.1', ops3));
    }

    // 汇率源顺序 / WBNB 大小写 / bnbUsd=0 FM vs FL / 多跳
    const sourceCases = [];
    {
        // FM bnbUsd=0 continues multihop
        const q = addr('c001');
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [q, WBNB] }, response: ZERO }));
        for (const fee of [100, 500, 2500, 10000]) ops.push(op({ op: 'rpc_canned', match: { to: PCS_V3_FACTORY_LOWER, method: 'getPool', args: [q, WBNB, fee] }, response: ZERO }));
        ops.push(qContractRule(q, 'decimals', [], 6n));
        ops.push(op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut', args: [1000000n, [q, WBNB]] }, response: [1000000n, 500000000000000000n] }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_bnbUsd', value: 0 }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateFromRpc', args: [q], expectId: 'rate_multihop' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'calls' }));
        out.push(sc('qm_source_order_fm_bnb0_multihop', 'FM 源顺序：V2 miss → V3 WBNB miss → bnbUsd=0 跳过源③ → 源④多跳 getAmountsOut', 'spec §4.3 / §5.8', ops));
    }
    {
        // FM bnbUsd>0 source③
        const q = addr('c002'); const pool = addr('e002');
        const sqrtP = sqrtPForRatio(1200);
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [q, WBNB] }, response: ZERO }));
        for (const fee of [100, 500, 2500, 10000]) ops.push(op({ op: 'rpc_canned', match: { to: PCS_V3_FACTORY_LOWER, method: 'getPool', args: [q, WBNB, fee] }, response: ZERO }));
        for (const fee of [100, 500, 2500, 10000]) ops.push(op({ op: 'rpc_canned', match: { to: PCS_V3_FACTORY_LOWER, method: 'getPool', args: [q, USDT, fee] }, response: fee === 500 ? pool : ZERO }));
        ops.push(qContractRule(pool, 'liquidity', [], 10n));
        ops.push(qContractRule(pool, 'slot0', [], { sqrtPriceX96: sqrtP, tick: 0n, observationIndex: 0n, observationCardinality: 0n, observationCardinalityNext: 0n, feeProtocol: 0n, unlocked: true }));
        ops.push(qContractRule(pool, 'token0', [], q));
        ops.push(qContractRule(q, 'decimals', [], 18n));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_bnbUsd', value: 600 }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateFromRpc', args: [q], expectId: 'rate_usdt_div_bnbUsd' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'calls' }));
        out.push(sc('qm_source_order_fm_usdt_bridge', 'FM 源③：V3 quote/USDT ÷ bnbUsd（1200/600=2）', 'spec §4.3 / §11.1', ops));
    }
    {
        // FM WBNB mixed-case special returns 1 without any RPC; lower-case goes sources
        const ops = [];
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateFromRpc', args: [WBNB], expectId: 'mixed_case_returns_1' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'calls_after_mixed' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.providers', expectId: 'providers_after_mixed' }));
        // lower-case WBNB goes V2
        const pair = addr('e003');
        addV2Rules(ops, { quote: WBNB_LOWER, pair, r0: 1000n * 10n ** 18n, r1: 900n * 10n ** 18n, token0: WBNB_LOWER, dec: 18 });
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateFromRpc', args: [WBNB_LOWER], expectId: 'lower_case_goes_v2' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls.length', expectId: 'calls_after_lower_count' }));
        out.push(sc('qm_wbnb_case_fm', 'FM Q3：WBNB 混合大小写常量特判立即 1（零 RPC/零合约）；小写 WBNB 走 V2/V3/multihop', 'spec §4.3 / §14 Q3', ops));
    }
    {
        // FL bnbUsd=0 returns null early (no multihop, no USDT call)
        const q = addr('c004');
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [q, WBNB] }, response: ZERO }));
        for (const fee of [100, 500, 2500, 10000]) ops.push(op({ op: 'rpc_canned', match: { to: PCS_V3_FACTORY_LOWER, method: 'getPool', args: [q, WBNB, fee] }, response: ZERO }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_bnbUsd', value: 0 }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateFromRpc', args: [q], expectId: 'rate_null' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'calls' }));
        out.push(sc('qm_bnb0_fl_no_multihop', 'FL 三级源：V2 miss → V3 WBNB miss → bnbUsd<=0 直接 null（无源④多跳/不查 USDT）', 'spec §5.7 / §5.8 / §11.3', ops));
    }
    {
        // FL WBNB mixed-case goes V2 -> 0.9
        const pair = addr('e004');
        const ops = [];
        addV2Rules(ops, { quote: WBNB, pair, r0: 1000n * 10n ** 18n, r1: 900n * 10n ** 18n, token0: WBNB, dec: 18 });
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateFromRpc', args: [WBNB], expectId: 'fl_wbnb_no_special' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls.length', expectId: 'calls_count' }));
        out.push(sc('qm_wbnb_case_fl', 'FL 无 WBNB 特判：混合大小写 WBNB 也走三级源（V2 命中 0.9）', 'spec §5.7 / §5.8', ops));
    }
    {
        // FM multihop edge cases
        const q1 = addr('c011'), q2 = addr('c012'), q3 = addr('c013'), q4 = addr('c014');
        const ops = [];
        ops.push(qContractRule(q1, 'decimals', [], 6n));
        ops.push(qContractRule(q2, 'decimals', [], 6n));
        ops.push(qContractRule(q3, 'decimals', [], 6n));
        ops.push(qContractRule(q4, 'decimals', [], 18n));
        ops.push(op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut', args: [1000000n, [q1, WBNB]] }, response: [1000000n, 500000000000000000n] }));
        ops.push(op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut', args: [1000000n, [q2, WBNB]] }, response: [1000000n] }));
        ops.push(op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut', args: [1000000n, [q3, WBNB]] }, response: null }));
        ops.push(op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut', args: [1000000000000000000n, [q4, WBNB]] }, response: [1000000000000000000n, 0n] }));
        ops.push(op({ op: 'rpc_fail', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut', args: [1000000n, [q2, WBNB]] }, error: 'revert no pair' }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call', target: 'collector._ensurePcsContracts', args: [] }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateMultiHop', args: [q1], expectId: 'multihop_ok' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateMultiHop', args: [q2], expectId: 'multihop_length1' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateMultiHop', args: [q3], expectId: 'multihop_null' }));
        ops.push(op({ op: 'call', target: 'collector._fetchQuoteRateMultiHop', args: [q4], expectId: 'multihop_zero_out' }));
        out.push(sc('qm_multihop_fm_edges', 'FM 源④多跳边缘：正常/长度1/null/末端0/异常 revert→null', 'spec §4.3 / §5.8', ops));
    }

    // _getTokenQuote FM
    {
        const TOK_HIT = addr('d101'), TOK_A = addr('d102'), TOK_B = addr('d103'), TOK_C = addr('d104'), TOK_D = addr('d105'), TOK_E = addr('d106');
        const ops = [];
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_tokenQuote', value: new Map([[TOK_HIT, USDT_LOWER]]) }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [TOK_HIT], expectId: 'cache_hit' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls.length', expectId: 'cache_hit_calls' }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_tokenCreateBlock', value: new Map([[TOK_A, 137732139]]) }));
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: TOK_A }, response: { tokenManager: TM2_DEFAULT, quote: USDT, version: 1n } }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [TOK_A], expectId: 'blocktag_query' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'blocktag_last_call' }));
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: TOK_B }, sequence: [{ response: { tokenManager: ZERO, quote: ZERO } }, { response: { tokenManager: ZERO, quote: ZERO } }, { response: { tokenManager: TM2_DEFAULT, quote: USDT } }] }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [TOK_B], expectId: 'retry_not_visible_then_ok' }));
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: TOK_C }, sequence: [{ response: { tokenManager: ZERO, quote: ZERO } }] }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [TOK_C], expectId: 'exhausted_zero_null' }));
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: TOK_D }, sequence: [{ error: 'rpc down' }] }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [TOK_D], expectId: 'query_throw_retry_exhausted' }));
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: TOK_E }, sequence: [{ error: 'transient' }, { response: { tokenManager: TM2_DEFAULT, quote: USDT } }] }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [TOK_E], expectId: 'retry_then_success' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('qm_get_token_quote_fm', '_getTokenQuote：缓存命中/inflight/创建块 blockTag/A 重试/耗尽 null 不缓存/异常重试计数/异常后成功', 'spec §4.3 / §11.3 事故', ops));
    }

    // launch price + Q21
    {
        const t1 = addr('e101'), t2 = addr('e102'), t3 = addr('e103'), t4 = addr('e104');
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { to: TM2_LOWER, method: '_tokenInfos', arg0: t1 }, response: { quote: ZERO, maxRaising: 0n } }));
        ops.push(op({ op: 'rpc_canned', match: { to: TM2_LOWER, method: '_tokenInfos', arg0: t2 }, response: { quote: ZERO, maxRaising: E.parseEther('14.1') } }));
        ops.push(op({ op: 'rpc_canned', match: { to: TM2_LOWER, method: '_tokenInfos', arg0: t3 }, response: { quote: USDT, maxRaising: E.parseEther('14.1') } }));
        const pair3 = addr('e203');
        addV2Rules(ops, { quote: USDT_LOWER, pair: pair3, r0: 1000n * 10n ** 18n, r1: 10n * 10n ** 18n, token0: USDT_LOWER, dec: 18 });
        ops.push(op({ op: 'rpc_fail', match: { to: TM2_LOWER, method: '_tokenInfos', arg0: t4 }, error: 'tm2 down' }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call', target: 'collector._fetchLaunchPriceBnb', args: [t1], expectId: 'zero_struct' }));
        ops.push(op({ op: 'call', target: 'collector._getTokenQuote', args: [t1], expectId: 'q21_cache_hit_zero' }));
        ops.push(op({ op: 'call', target: 'collector._fetchLaunchPriceBnb', args: [t2], expectId: 'bnb_launch_price' }));
        ops.push(op({ op: 'call', target: 'collector._fetchLaunchPriceBnb', args: [t3], expectId: 'quote_launch_price' }));
        ops.push(op({ op: 'call', target: 'collector._fetchLaunchPriceBnb', args: [t4], expectId: 'tm2_throw_silent' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('qm_launch_price_bnb_q21', '_fetchLaunchPriceBnb：maxRaising 反解/quote 盘折算/异常静默 + Q21 全零结构 quote=0x0 永久缓存且后续 _getTokenQuote 命中不建合约调用', 'spec §4.3 / §14 Q21', ops));
    }

    // conversion TTL/SWR/negative for FM and FL
    for (const platform of ['fourmeme', 'flap']) {
        const Q = addr('f201');
        const ops = [];
        ops.push(op({ op: 'new_collector', platform, config: platform === 'flap' ? flapConfig({ tokenCreateBackfill: false }) : fmConfig({ tokenCreateBackfill: false }) }));
        const setCache = (rate, ageMs, negative = false) => op({ op: 'set_field', target: 'collector', path: '_quoteRates', value: new Map([[Q, { rate, fetchedAtMs: DEFAULT_START_MS - ageMs, negative }]]) });
        ops.push(setCache(0.4, 10000), op({ op: 'quote_rate_stub', value: 9 }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'ttl_fresh' }), op({ op: 'get_field', target: 'collector', path: '__quoteRateStubCalls', expectId: 'ttl_fresh_stub_calls' }));
        ops.push(setCache(0.4, 30000), op({ op: 'quote_rate_stub', value: 0.6 }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'swr_old_first' }), op({ op: 'flush_microtasks' }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'swr_new_after' }), op({ op: 'get_field', target: 'collector', path: '__quoteRateStubCalls.length', expectId: 'swr_stub_calls' }));
        ops.push(setCache(0.4, 300001), op({ op: 'quote_rate_stub', value: 0.7 }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'stale_max_blocking_refresh' }));
        ops.push(setCache(null, 59999, true), op({ op: 'quote_rate_stub', value: 0.8 }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'neg_within_ttl_null' }), op({ op: 'get_field', target: 'collector', path: '__quoteRateStubCalls', expectId: 'neg_within_stub_calls' }));
        ops.push(setCache(null, 60000, true), op({ op: 'quote_rate_stub', value: 0.8 }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'neg_expired_refresh' }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_quoteRates', value: new Map() }), op({ op: 'quote_rate_stub', throwError: 'rpc boom' }), op({ op: 'call', target: 'collector._getQuoteConversion', args: [Q], expectId: 'refresh_throw_null' }), op({ op: 'snapshot', expectId: 'snap_throw', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('qm_conversion_ttl_swr_neg_' + platform, platform.toUpperCase() + ' _getQuoteConversion：TTL/SWR/staleMax 阻塞/负缓存/刷新异常负缓存/LAT await 计数差异', 'spec §4.3 / §5.7 / T1-T16', ops));
    }

    // inflight join
    for (const platform of ['fourmeme', 'flap']) {
        const Q = addr('f301'); const pair = addr('f302');
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [Q, WBNB] }, defer: 'pair1' }));
        ops.push(qContractRule(pair, 'getReserves', [], [1000n * 10n ** 18n, 900n * 10n ** 18n, 0n]));
        ops.push(qContractRule(pair, 'token0', [], Q));
        ops.push(qContractRule(Q, 'decimals', [], 18n));
        ops.push(op({ op: 'new_collector', platform, config: platform === 'flap' ? flapConfig({ tokenCreateBackfill: false }) : fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call_async_start', id: 'c1', target: 'collector._getQuoteConversion', args: [Q] }));
        ops.push(op({ op: 'call_async_start', id: 'c2', target: 'collector._getQuoteConversion', args: [Q] }));
        ops.push(op({ op: 'rpc_resolve', key: 'pair1', value: pair }));
        ops.push(op({ op: 'call_async_wait', id: 'c1', expectId: 'conv1' }));
        ops.push(op({ op: 'call_async_wait', id: 'c2', expectId: 'conv2' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('qm_conversion_inflight_join_' + platform, platform.toUpperCase() + ' 同 quote 并发 _getQuoteConversion join 同一 inflight（只发一次 getPair）+ FL await 计数 2', 'spec §4.3 / §5.7 T13', ops));
    }
    return out;
}

// ───────────── 9. collector-ws-transport.json ─────────────

function buildWsTransportScenarios() {
    const out = [];
    const flBackfillRules = () => [
        op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, response: 1000 }),
        op({ op: 'rpc_canned', match: { method: 'getLogs' }, response: [] }),
    ];
    const fmt = (platform) => platform === 'flap' ? flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) : fmConfig({ tokenCreateBackfill: false });

    // A. ack/dispatch/invalid JSON/lastMessageAt/error frame/id arbitration
    out.push(sc('wst_ack_dispatch_fm', 'FM 订阅确认 id1/2/3、无效 JSON decodeFailed、lastMessageAt 只在解析成功帧更新、未知订阅忽略、错误帧 warn', 'spec §3.2 / §3.4', [
        op(bnbUsdRule()),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'start' }), op({ op: 'ws_open' }),
        op({ op: 'ws_snapshot_sent', expectId: 'open_frames_no_resolver' }),
        op({ op: 'ws_frame', raw: 'not-json' }),
        op({ op: 'snapshot', expectId: 'after_invalid_json', slim_collectors: true, omit: ['rowsPushed'] }),
        op({ op: 'ws_frame', raw: subAck(1, '0xh1') }),
        op({ op: 'snapshot', expectId: 'after_ack1', slim_collectors: true, omit: ['rowsPushed'] }),
        op({ op: 'ws_frame', raw: subAck(2, '0xl1') }),
        op({ op: 'ws_frame', raw: subAck(3, '0xr1') }),
        op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 99, result: '0xs99' } }),
        op({ op: 'ws_frame', raw: wsFrame('0xunknown', { foo: 1 }) }),
        op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 99, error: { code: 1, message: 'errframe' } } }),
        op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 500, result: { untouched: true } } }),
        op({ op: 'call', target: 'collector.getStats', args: [], expectId: 'stats' }),
        op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }),
    ]));

    // B. _rpcRequest success/error/timeout/connection_closed/stop/not_open (FM/FL)
    for (const platform of ['fourmeme', 'flap']) {
        const ops = [];
        if (platform === 'flap') ops.push(...flBackfillRules());
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'new_collector', platform, config: fmt(platform) }));
        ops.push(op({ op: 'call', target: 'collector._rpcRequest', args: ['eth_test', [], 5000], expectId: 'not_open_throw' }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'call_async_start', id: 'r1', target: 'collector._rpcRequest', args: ['eth_getTransactionByHash', ['0xabc'], 8000] }));
        ops.push(op({ op: 'ws_snapshot_sent', expectId: 'sent_after_r1' }));
        ops.push(op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 100, result: { from: '0xEoa', hash: '0xabc' } } }));
        ops.push(op({ op: 'call_async_wait', id: 'r1', expectId: 'r1_resolved_frame' }));
        ops.push(op({ op: 'call_async_start', id: 'r2', target: 'collector._rpcRequest', args: ['eth_call', [], 8000] }));
        ops.push(op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 101, error: { code: -32000, message: 'boom' } } }));
        ops.push(op({ op: 'call_async_wait', id: 'r2', expectId: 'r2_error' }));
        ops.push(op({ op: 'call_async_start', id: 'r3', target: 'collector._rpcRequest', args: ['eth_getBlockNumber', [], 5000] }));
        ops.push(op({ op: 'clock_advance_ms', ms: 4999 }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_rpcPending.size', expectId: 'pending_before_timeout' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 1 }));
        ops.push(op({ op: 'call_async_wait', id: 'r3', expectId: 'r3_timeout' }));
        ops.push(op({ op: 'call_async_start', id: 'r4', target: 'collector._rpcRequest', args: ['eth_blockNumber', [], 8000] }));
        ops.push(op({ op: 'ws_close', code: 1006, reason: 'peer' }));
        ops.push(op({ op: 'call_async_wait', id: 'r4', expectId: 'r4_connection_closed' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_after_close', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'stop' }));
        // stop rejects pending wss_stopped (new collector)
        if (platform === 'flap') ops.push(...flBackfillRules());
        ops.push(op({ op: 'new_collector', platform, config: fmt(platform) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'call_async_start', id: 'r5', target: 'collector._rpcRequest', args: ['eth_gasPrice', [], 8000] }));
        ops.push(op({ op: 'stop' }));
        ops.push(op({ op: 'call_async_wait', id: 'r5', expectId: 'r5_stopped' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_stop', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('wst_rpc_request_' + platform, platform.toUpperCase() + ' CD378 通用 WSS 请求通道：not_open/resolve 整帧/error 帧/timeout/断连 reject/stop reject', 'spec §3.3 / B12', ops));
    }

    // C. id>=100 arbitration: blockTimeRequests 优先
    {
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_rpcId', value: 100 }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_blockTimeRequests', value: new Map([[100, 500]]) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_pendingLogs', value: [{ logEntry: fmCreateLog({ block: 500, logIndex: 1, txHash: txh('77') }), blockNumber: 500, receivedAt: DEFAULT_START_MS, rpcRequested: true }] }));
        ops.push(op({ op: 'call_async_start', id: 'arb', target: 'collector._rpcRequest', args: ['eth_test', [], 8000] }));
        ops.push(op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 100, result: { timestamp: '0x6553f100' } } }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_rpcPending.size', expectId: 'pending_still_1' }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_blockTimeRequests.size', expectId: 'btr_cleared' }));
        ops.push(op({ op: 'stop' }));
        ops.push(op({ op: 'call_async_wait', id: 'arb', expectId: 'arb_rejected_by_stop' }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_rpcPending.size', expectId: 'pending_cleared' }));
        out.push(sc('wst_id_arbitration', 'id>=100 响应分派：旧 _blockTimeRequests 优先于通用 _rpcPending', 'spec §3.2 / §3.3 / B12', ops));
    }

    // D. LAT-4 pending fallback + Q8（response 缺 timestamp/NaN/WS 非 OPEN/队列 2000）
    {
        const tok = addr('9101');
        const tokB = addr('9102');
        const ops = [];
        ops.push(...fmDefaultPreheatRules(tok, ZERO));
        ops.push(...fmDefaultPreheatRules(tokB, ZERO));
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xhead', { number: hex(200), timestamp: hex(1700000200) }) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', fmCreateLog({ token: tok, block: 201, logIndex: 1, txHash: txh('a1') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'pending_after_log', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'clock_advance_ms', ms: 299 }));
        ops.push(op({ op: 'call', target: 'collector._pendingLogs.slice', args: [0, 1], expectId: 'pending_at_299' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 1 }));
        ops.push(op({ op: 'snapshot', expectId: 'fallback_sent', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 100, result: { timestamp: hex(1700000201) } } }));
        ops.push(op({ op: 'snapshot', expectId: 'resolved_after_response', slim_collectors: true, omit: ['rowsPushed'] }));
        // Q8: missing timestamp leaves pending, rpcRequested true, no retry RPC
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', fmCreateLog({ token: tokB, block: 202, logIndex: 2, txHash: txh('a2') })) }));
        ops.push(op({ op: 'clock_advance_ms', ms: 300 }));
        ops.push(op({ op: 'snapshot', expectId: 'second_fallback_sent', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 101, result: {} } }));
        ops.push(op({ op: 'clock_advance_ms', ms: 900 }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_pendingLogs.length', expectId: 'pending_still_1_after_missing_ts' }));
        ops.push(op({ op: 'ws_snapshot_sent', expectId: 'no_extra_rpc_after_q8' }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xhead', { number: hex(202), timestamp: hex(1700000202) }) }));
        ops.push(op({ op: 'snapshot', expectId: 'head_backfill_resolves_q8', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'pending_fill', count: 1, block_base: 203 }));
        ops.push(op({ op: 'clock_advance_ms', ms: 300 }));
        ops.push(op({ op: 'ws_frame', raw: { jsonrpc: '2.0', id: 102, result: { timestamp: '0xZZ' } } }));
        ops.push(op({ op: 'clock_advance_ms', ms: 600 }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_pendingLogs.length', expectId: 'pending_still_1_after_nan_ts' }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_pendingLogs.0.rpcRequested', expectId: 'nan_ts_rpc_requested' }));
        ops.push(op({ op: 'ws_snapshot_sent', expectId: 'frames_after_nan_ts' }));
        ops.push(op({ op: 'stop' }));
        out.push(sc('wst_lat4_pending_fallback_fm', 'FM LAT-4：300ms 定时兜底 RPC / 响应回填 / Q8 缺 timestamp 与 NaN 不重试 / 后续 head 回填仍解析', 'spec §3.5 / §14 Q8', ops));
    }
    {
        // non-OPEN drop but rpcRequested true
        const tok = addr('9201');
        const ops = [];
        ops.push(...fmDefaultPreheatRules(tok, ZERO));
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', fmCreateLog({ token: tok, block: 300, logIndex: 1, txHash: txh('b1') })) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_ws.readyState', value: 0 }));
        ops.push(op({ op: 'clock_advance_ms', ms: 300 }));
        ops.push(op({ op: 'snapshot', expectId: 'non_open_dropped', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xhead', { number: hex(300), timestamp: hex(1700000300) }) }));
        ops.push(op({ op: 'snapshot', expectId: 'head_backfill_after_nonopen', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('wst_lat4_non_open_drop_fm', 'LAT-4/Q8：WS 非 OPEN 时 _send 丢弃但 rpcRequested 已置 true（不重试）；后续 head 回填仍解析', 'spec §3.5 / §14 Q8', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }));
        ops.push(op({ op: 'pending_fill', count: 2001, block_base: 900000 }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_pendingLogs.length', expectId: 'pending_cap_len' }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_pendingLogs.0.blockNumber', expectId: 'pending_cap_first' }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_pendingLogs.1999.blockNumber', expectId: 'pending_cap_last' }));
        ops.push(op({ op: 'stop' }));
        out.push(sc('wst_pending_queue_cap_2000', 'pending 队列 >2000 丢最老（splice 0,len-2000）', 'spec §3.5', ops));
    }

    // E. blockTime cache 600 eviction + head NaN
    out.push(sc('wst_block_time_cache_600', '块时间缓存 >600 按块号删最小 + head NaN 不缓存', 'spec §3.5', [
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'call', target: 'collector._handleHead', args: [{ number: '0xZZ', timestamp: '0x1' }] }),
        op({ op: 'call', target: 'collector._handleHead', args: [{ number: '0x1', timestamp: '0xZZ' }] }),
        op({ op: 'get_field', target: 'collector', path: '_blockTimes.size', expectId: 'cache_after_nan' }),
        op({ op: 'head_bulk', count: 601, start_block: 1, start_ts: 1000 }),
        op({ op: 'get_field', target: 'collector', path: '_blockTimes.size', expectId: 'cache_size' }),
        op({ op: 'call', target: 'collector._blockTimes.get', args: [1], expectId: 'evicted_1' }),
        op({ op: 'call', target: 'collector._blockTimes.get', args: [2], expectId: 'kept_2' }),
        op({ op: 'call', target: 'collector._blockTimes.get', args: [601], expectId: 'kept_601' }),
        op({ op: 'call', target: 'collector.getStats', args: [], expectId: 'stats' }),
    ]));

    // F. unknownTopic0 FM/FL + getStats
    for (const platform of ['fourmeme', 'flap']) {
        const ops = [];
        if (platform === 'flap') ops.push(...flBackfillRules());
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'new_collector', platform, config: fmt(platform) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        const unk = '0x' + 'ab'.repeat(32);
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', { topics: [unk], data: '0x', blockNumber: hex(100), logIndex: '0x1', transactionHash: txh('u1') }) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', { topics: [], data: '0x', blockNumber: hex(101), logIndex: '0x2', transactionHash: txh('u2') }) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', { topics: [platform === 'flap' ? TOPIC.FL.TokenCreated : TOPIC.FM.TokenCreate], data: '0x', transactionHash: txh('u3') }) }));
        ops.push(op({ op: 'call', target: 'collector.getStats', args: [], expectId: 'stats' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('wst_unknown_topic0_' + platform, platform.toUpperCase() + ' unknownTopic0 计数（FM 仅计数 / FL Map含 null）+ 缺 blockNumber known topic → decodeFailed', 'spec §3.4 / §5.8', ops));
    }

    // G. timers: ping/heartbeat/reconnect backoff/subId清空/backfill只跑一次/stop清定时器/terminate CONNECTING
    for (const platform of ['fourmeme', 'flap']) {
        const ops = [];
        if (platform === 'flap') ops.push(...flBackfillRules());
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'new_collector', platform, config: fmt(platform) }));
        ops.push(op({ op: 'start' }));
        ops.push(op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xh') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xl') }));
        ops.push(op({ op: 'config_probe', kind: 'collector', include_internal: true, expectId: 'probe_after_first_ack' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 10000 }));
        ops.push(op({ op: 'clock_advance_ms', ms: 20000 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_30s_ping_heartbeat', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'ws_close', code: 1006, reason: 'lost' }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_after_close_2s' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 2000 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_reconnect_ws2', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xh2') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xl2') }));
        ops.push(op({ op: 'snapshot', expectId: 'after_reconnect_open', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'ws_close', code: 1006, reason: 'lost2' }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_after_close2_4s' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 4000 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_reconnect_ws3', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'stop' }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_after_stop' }));
        out.push(sc('wst_timers_reconnect_' + platform, platform.toUpperCase() + ' ping 10s/heartbeat 30s/重连退避 2→4s/subId 清空/backfill 标志不重置/stop 清全部定时器', 'spec §3.6 / §3.8', ops));
    }
    out.push(sc('wst_heartbeat_not_open_triggers_reconnect', '心跳 30s 时未连接 → 触发重连', 'spec §3.6', [
        op(bnbUsdRule()),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'start' }),
        op({ op: 'clock_advance_ms', ms: 30000 }),
        op({ op: 'snapshot', expectId: 'after_heartbeat', slim_collectors: true, omit: ['rowsPushed'] }),
        op({ op: 'clock_advance_ms', ms: 2000 }),
        op({ op: 'snapshot', expectId: 'after_reconnect_timer', slim_collectors: true, omit: ['rowsPushed'] }),
        op({ op: 'stop' }),
    ]));
    out.push(sc('wst_force_reconnect_and_ensure_intervals', 'forceReconnect 幂等/ensureIntervals 恢复/stop CONNECTING terminate', 'spec §3.6 / §1.4', [
        op(bnbUsdRule()),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'start' }), op({ op: 'ws_open' }),
        op({ op: 'call', target: 'collector.forceReconnect', args: [], expectId: 'force_true' }),
        op({ op: 'call', target: 'collector.forceReconnect', args: [], expectId: 'force_false_again' }),
        op({ op: 'timers_snapshot', expectId: 'timers_force' }),
        op({ op: 'clock_advance_ms', ms: 2000 }),
        op({ op: 'snapshot', expectId: 'ws2_after_force', slim_collectors: true, omit: ['rowsPushed'] }),
        op({ op: 'stop' }),
        // forceReconnect after stop -> ensureIntervals 恢复
        op({ op: 'call', target: 'collector.forceReconnect', args: [], expectId: 'force_after_stop_true' }),
        op({ op: 'timers_snapshot', expectId: 'timers_after_ensure' }),
        op({ op: 'stop' }),
        // CONNECTING terminate: new collector start then stop
        op({ op: 'new_collector', platform: 'flap', config: fmt('flap') }),
        op({ op: 'start' }),
        op({ op: 'stop' }),
        op({ op: 'snapshot', expectId: 'flap_after_terminate_stop', slim_collectors: true, omit: ['rowsPushed'] }),
    ]));
    out.push(sc('wst_stop_connecting_terminate', 'stop 时 WS CONNECTING → terminate()（不是 close）', 'spec §1.4 / §3.6', [
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'start' }),
        op({ op: 'stop' }),
        op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }),
    ]));

    // H. router subscription condition + attachWss clear
    out.push(sc('wst_router_subscription_condition', '路由事件订阅 id3：仅 resolver && routerEventMapEnabled 时发送；routerEventMap:false 不发', 'spec §3.1 / §7.5 / C6', [
        op(bnbUsdRule()),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'start' }), op({ op: 'ws_open' }),
        op({ op: 'ws_snapshot_sent', expectId: 'no_resolver_frames' }),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme'), use_resolver: 'new', resolver_config: { routerEventMap: false } }),
        op({ op: 'start' }), op({ op: 'ws_open' }),
        op({ op: 'ws_snapshot_sent', expectId: 'router_disabled_frames' }),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme'), use_resolver: 'new', resolver_config: {} }),
        op({ op: 'start' }), op({ op: 'ws_open' }),
        op({ op: 'ws_snapshot_sent', expectId: 'router_enabled_frames' }),
    ]));

    // I. bnbUsd fetch/refresh/failure + getStats
    out.push(sc('wst_bnb_usd_fetch_and_get_stats', '_fetchBnbUsd 成功/定时刷新/失败沿用缓存 + getStats 字段', 'spec §3.8 / §5.8 / §11', [
        op({ op: 'rpc_canned', match: { to: PANCAKE_ROUTER_LOWER, method: 'getAmountsOut' }, sequence: [{ response: [E.parseEther('1'), E.parseEther('600')] }, { response: [E.parseEther('1'), E.parseEther('650')] }, { error: 'rpc down' }] }),
        op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }),
        op({ op: 'start' }),
        op({ op: 'call', target: 'collector.getStats', args: [], expectId: 'stats_after_start' }),
        op({ op: 'clock_advance_ms', ms: 60000 }),
        op({ op: 'call', target: 'collector.getStats', args: [], expectId: 'stats_after_refresh' }),
        op({ op: 'clock_advance_ms', ms: 60000 }),
        op({ op: 'call', target: 'collector.getStats', args: [], expectId: 'stats_after_failure' }),
        op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed'] }),
    ]));
    out.push(sc('wst_reconnect_backoff_cap_and_reset', '重连退避 2→4→8→16→32→60s 封顶；OPEN 后心跳重置回 minDelay；reconnects 计数', 'spec §3.6', [
        op(bnbUsdRule()),
        op({ op: 'new_collector', platform: 'fourmeme', config: fmt('fourmeme') }),
        op({ op: 'start' }),
        op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close1' }), op({ op: 'timers_snapshot', active_only: true, expectId: 'timer_due1' }),
        op({ op: 'clock_advance_ms', ms: 2000 }), op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close2' }),
        op({ op: 'clock_advance_ms', ms: 4000 }), op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close3' }),
        op({ op: 'clock_advance_ms', ms: 8000 }), op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close4' }),
        op({ op: 'clock_advance_ms', ms: 16000 }), op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close5' }),
        op({ op: 'clock_advance_ms', ms: 32000 }), op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close6' }),
        op({ op: 'clock_advance_ms', ms: 60000 }), op({ op: 'ws_close', code: 1006 }), op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_after_close7_cap' }),
        op({ op: 'timers_snapshot', active_only: true, expectId: 'timer_due_cap_60s' }),
        op({ op: 'clock_advance_ms', ms: 60000 }),
        // OPEN + heartbeat 30s resets backoff to minDelay
        op({ op: 'ws_open', expectId: 'ws_open_after_cap_reconnect' }),
        op({ op: 'clock_advance_ms', ms: 30000 }),
        op({ op: 'get_field', target: 'collector', path: '_reconnectDelay', expectId: 'delay_reset_by_heartbeat_open' }),
        op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }),
        op({ op: 'stop' }),
    ]));
    return out;
}

// ───────────── 10. collector-e2e-fourmeme.json ─────────────

function fmHeadTs(block, tsSec) { return wsFrame('0xhead', { number: hex(block), timestamp: hex(tsSec) }); }
function fmLogsFrame(log) { return wsFrame('0xlogs', log); }

function buildE2eFmScenarios() {
    const out = [];
    const baseOpen = (platform, extraOps = []) => {
        const ops = [bnbUsdRule(), ...extraOps];
        ops.push(op({ op: 'new_collector', platform, config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        return ops;
    };

    // 1) 5 events valid + LAUNCH price + pool/FA/ring/callbacks
    {
        const token = addr('a000'), creator = addr('c0'), trader = addr('d0'), trader2 = addr('d1');
        const ops = baseOpen('fourmeme', fmDefaultPreheatRules(token, ZERO));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmCreateLog({ creator, token, requestId: 42n, name: 'FourName', symbol: 'FN', totalSupply: 1e9, block: 100, logIndex: 0, txHash: txh('e1') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ eventName: 'TokenPurchase', token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.001'), fee: 1n, offers: E.parseEther('10'), funds: E.parseEther('2'), block: 100, logIndex: 1, txHash: txh('e2') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ eventName: 'TokenSale', token, account: trader2, price: E.parseEther('0.000000002'), amount: E.parseEther('750'), cost: E.parseEther('0.0015'), fee: 0n, offers: E.parseEther('9'), funds: E.parseEther('1.5'), block: 100, logIndex: 2, txHash: txh('e3') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmGradLog({ token, offers: E.parseEther('10'), quote: ZERO, funds: E.parseEther('15'), block: 100, logIndex: 3, txHash: txh('e4') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeStopLog({ token, block: 100, logIndex: 4, txHash: txh('e5') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: false, omit: ['rowsPushed'] }));
        out.push(sc('e2e_fm_events_valid', 'FM 5 事件合法：TokenCreate/Purchase/Sale/LiquidityAdded/TradeStop → ticks/FA/TokenPool/ring/callbacks/launchPrice', 'spec §4.1-§4.5 / §6.1', ops));
    }

    // 2) malformed data per event stats order (B3)
    {
        const ops = baseOpen('fourmeme', []);
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        const bad = (topic0, tx, li) => fmLogsFrame({ topics: [topic0], data: '0xdeadbeef', blockNumber: hex(100), logIndex: hex(li), transactionHash: txh(tx) });
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FM.TokenCreate, 'f1', 0) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FM.TokenPurchase, 'f2', 1) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FM.TokenSale, 'f3', 2) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FM.LiquidityAdded, 'f4', 3) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FM.TradeStop, 'f5', 4) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame({ topics: ['0x' + '12'.repeat(32)], data: '0x', blockNumber: hex(100), logIndex: hex(5), transactionHash: txh('f6') }) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs', 'errors'] }));
        out.push(sc('e2e_fm_event_malformed_stats', 'FM 畸形 data 逐事件 stats 计数顺序（B3）：TokenCreate 先计 createDecoded、Purchase/Sale/LiquidityAdded decode 后计、TradeStop 先计 tradeStop；unknownEvents', 'spec §4.1 / §11.3 / QA B3', ops));
    }

    // 3) quote盘换算 / 跳过 / 毕业 fundsBnb null / 去重 key 大小写（Q5）
    {
        const tokBnb = addr('a010'), tokQ = addr('a011'), tokUnavail = addr('a012'), tokNull = addr('a013'), tokCase = addr('a014');
        const USDT2 = addr('9991'), USDT3 = addr('9992');
        const ops = baseOpen('fourmeme', [
            op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokBnb }, response: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }),
            op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokQ }, response: { tokenManager: TM2_DEFAULT, quote: USDT, version: 1n } }),
            op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokUnavail }, response: { tokenManager: TM2_DEFAULT, quote: USDT2, version: 1n } }),
            op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokNull }, sequence: [{ response: { tokenManager: ZERO, quote: ZERO } }] }),
            op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokCase }, response: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }),
        ]);
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        // BNB 盘
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokBnb, account: addr('d5'), price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.001'), offers: 0n, funds: E.parseEther('2'), block: 100, logIndex: 1, txHash: txh('q1') })) }));
        // quote 盘换算 rate=0.01
        ops.push(op({ op: 'quote_rate_stub', value: 0.01 }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokQ, account: addr('d6'), price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('44'), offers: 0n, funds: E.parseEther('92'), block: 100, logIndex: 2, txHash: txh('q2') })) }));
        // quote unavailable -> skip（转化前不落 dedupe）；恢复后同 log 可落库
        ops.push(op({ op: 'quote_rate_stub', value: null }));
        const unavailLog = fmTradeLog({ token: tokUnavail, account: addr('d7'), price: E.parseEther('0.000000001'), amount: E.parseEther('100'), cost: E.parseEther('2'), offers: 0n, funds: 0n, block: 100, logIndex: 3, txHash: txh('q3') });
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(unavailLog) }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.5 }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(unavailLog) }));
        // quote null (盘型不可得) -> skip；用 call 驱动重试 sleep 定时器（与 call _getTokenQuote 同 drivePromise 语义）
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [fmTradeLog({ token: tokNull, account: addr('d8'), price: E.parseEther('0.000000001'), amount: E.parseEther('100'), cost: E.parseEther('2'), offers: 0n, funds: 0n, block: 100, logIndex: 4, txHash: txh('q4') }), 1700000100] }));
        // dedupe key 大小写 Q5: 同 tx 不同大小写 + 同 logIndex 双计
        const txMix = '0xAbCdEf' + '0'.repeat(58);
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokCase, account: addr('d9'), price: E.parseEther('0.000000001'), amount: E.parseEther('10'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 5, txHash: txMix })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokCase, account: addr('d9'), price: E.parseEther('0.000000002'), amount: E.parseEther('10'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 5, txHash: txMix.toLowerCase() })) }));
        // 毕业：quote 盘换算（USDT 缓存 0.01）；quote 盘失败 fundsBnb null；BNB 盘 fundsBnb 原值
        ops.push(op({ op: 'quote_rate_stub', value: 0.01 }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmGradLog({ token: tokQ, offers: 1n, quote: USDT, funds: E.parseEther('44'), block: 100, logIndex: 6, txHash: txh('q6') })) }));
        ops.push(op({ op: 'quote_rate_stub', value: null }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmGradLog({ token: tokQ, offers: 1n, quote: USDT3, funds: E.parseEther('55'), block: 100, logIndex: 7, txHash: txh('q7') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmGradLog({ token: tokBnb, offers: 1n, quote: ZERO, funds: E.parseEther('15'), block: 100, logIndex: 8, txHash: txh('q8') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('e2e_fm_quote_conversion_and_q5', 'FM 盘型换算/跳过/毕业 fundsBnb null/报价汇率缓存；Q5 去重键大小写敏感双计；TokenPurchase/Sale 换算口径', 'spec §4.4-§4.5 / §14 Q5 / §11.3', ops));
    }

    // 4) direct feed shapes / outlier writeback / dust / duplicate / hooks
    {
        const token = addr('a020');
        const ops = baseOpen('fourmeme', [
            op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: token }, response: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }),
        ]);
        // replace new_collector to add fa outlier + hooks: easiest rebuild? baseOpen already created one; use fa_stub + hooks? hooks cannot attach after; rebuild ops manually below
        // We'll construct this scenario separately below instead of using baseOpen.
    }
    {
        const token = addr('a020'), trader = addr('d20');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: token }, response: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }), fa: { outlierTokens: [token] }, hooks: true }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.002'), offers: E.parseEther('5'), funds: E.parseEther('1'), block: 100, logIndex: 1, txHash: txh('o1') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.0005'), offers: 0n, funds: 0n, block: 100, logIndex: 2, txHash: txh('o2') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: txh('o1') })) }));
        const mix = '0x' + 'AA'.repeat(32);
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000009'), amount: E.parseEther('10'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: mix })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000009'), amount: E.parseEther('10'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: mix.toLowerCase() })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: false, omit: ['rowsPushed'] }));
        out.push(sc('e2e_fm_feed_direct_outlier_dust_q5', 'FM 直推：FA tick 13 键（无 offers/funds）priceOutlier 回写落表行先于入 buffer；尘 tick 入 buffer/环但不喂 FA；重复 log 去重；Q5 大小写双计', 'spec §6.1 / §6.2 / §2.3 / §14 Q5', ops));
    }

    // 5) two-phase resolver EOA fast + contract deferred (WSS join) 14-key feedWallet
    {
        const token = addr('a030'), trader = addr('d30');
        const USDTQ = addr('9981');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: token }, response: { tokenManager: TM2_DEFAULT, quote: USDTQ, version: 1n } }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }), use_resolver: 'new', resolver_config: { concurrency: 1, rpcUrls: ['https://a.example/'] }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.01 }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: [trader, 'eoa'] }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('2'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: txh('p1') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_eoa_fast', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('e2e_fm_two_phase_eoa_fast', 'FM 两阶段（resolver EOA 快路）：价格段 deferWallet:true → 同步 wallet 段 14 键（带 quote_token/price_accepted）+ sender 回填 + price_outlier 已定值', 'spec §6.1 / §2.3 / §11.3', ops));
    }
    {
        const token = addr('a031'), trader = addr('d31');
        const USDTQ = addr('9982');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: token }, response: { tokenManager: TM2_DEFAULT, quote: USDTQ, version: 1n } }));
        ops.push(op({ op: 'wss_canned', match: { method: 'eth_getTransactionByHash', params: [txh('p2')] }, defer: 'txq' }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }), use_resolver: 'new', resolver_config: { concurrency: 1, rpcUrls: ['https://a.example/'] }, fa: { priceAccepted: true }, hooks: true }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.01 }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('2'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: txh('p2') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_before_release', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        ops.push(op({ op: 'wss_release', key: 'txq', response: { from: '0x' + 'E0'.repeat(20), hash: txh('p2') } }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_after_release', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('e2e_fm_two_phase_contract_deferred', 'FM 两阶段（合约行 WSS 单笔 join 挂起→释放）：先喂价格段并 onTick 同步；sender 定值后 _feedWallet 14 键补齐再入 buffer', 'spec §6.1 / §7.3 CD378 / §2.3', ops));
    }

    // 6) dedupe 200000 trim + backfill wiring only enqueue
    {
        const token = addr('a040');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: token }, response: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'dedupe_fill', count: 200000, prefix: '0xseed-' }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: addr('d40'), price: E.parseEther('0.000000001'), amount: E.parseEther('10'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: txh('t1') })) }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '_processedTickKeys.size', expectId: 'dedupe_size_after_trim' }));
        ops.push(op({ op: 'call', target: 'collector._processedTickKeys.has', args: ['0xseed-199999'], expectId: 'kept_last_seed' }));
        ops.push(op({ op: 'call', target: 'collector._processedTickKeys.has', args: ['0xseed-0'], expectId: 'dropped_first_seed' }));
        ops.push(op({ op: 'call', target: 'collector._processedTickKeys.has', args: [txh('t1') + '-1'], expectId: 'has_new_key' }));
        out.push(sc('e2e_fm_dedupe_trim_200000', '去重 Set >200000 裁剪保留后一半（+新键）', 'spec §4.4 / §6.1', ops));
    }
    {
        const token = addr('a050');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, response: 1010 }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs' }, response: [fmCreateLog({ token, creator: addr('c5'), name: 'BackfillTok', symbol: 'BT', block: 1005, logIndex: 1, txHash: txh('bf1') })] }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlock', blockNumber: 1005 }, response: { number: 1005, timestamp: 1700001005 } }));
        ops.push(op({ op: 'db_seed', table: 'wss_events', rows: [{ kind: 'token_create', platform: 'fourmeme', token_address: addr('old'), payload: { blockNumber: 1000 }, block_time: '2026-12-20T00:00:00.000Z' }] }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({}) , label: 'fm' }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xh') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xl') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 12 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites'] }));
        out.push(sc('e2e_fm_backfill_wiring_only_enqueue', 'T426 collector 侧接线：首次 logs 订阅确认触发回填，回调只 onBackfillTokenCreate（不注册 FA/TokenPool、不播种行环/不调 onTokenCreate）', 'spec §10.5 / §11.3 T426', ops));
    }
    return out;
}

// ───────────── 11. collector-e2e-flap.json ─────────────

function flBaseRules(ops, head = 1000) {
    ops.push(bnbUsdRule());
    ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, response: head }));
    ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs' }, response: [] }));
}
function flBaseOpen(ops, { quoteRateCfg = { fullBackfillMinutes: 0 }, extraConfig = {}, preCollector = [], postCollector = [], collectorOpts = {} } = {}) {
    flBaseRules(ops);
    ops.push(...preCollector);
    ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: quoteRateCfg, ...extraConfig }), ...collectorOpts }));
    ops.push(...postCollector);
    ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
    ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
    ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
    ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
    return ops;
}

function buildE2eFlScenarios() {
    const out = [];
    const taxToken = '0x' + '1'.repeat(36) + '7777';
    // 1) 5 events valid + taxToken + info shapes
    {
        const token = addr('a100');
        const QUOTE = addr('b100');
        const ops = [];
        flBaseOpen(ops, { postCollector: [op({ op: 'quote_rate_stub', value: 0.5 })] });
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flCreatedLog({ ts: 1700000099n, creator: addr('c1'), nonce: 7n, token, name: 'FlapName', symbol: 'FL', meta: 'ipfs://Qm1', block: 100, logIndex: 0, txHash: txh('f1') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flCreatedLog({ ts: 1700000099n, creator: addr('c2'), nonce: 8n, token: taxToken, name: 'TaxName', symbol: 'TX', meta: 'ipfs://Qm2', block: 100, logIndex: 1, txHash: txh('f2') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token, quote: QUOTE, block: 100, logIndex: 2, txHash: txh('f3') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token, trader: addr('d1'), amount: E.parseEther('100'), eth: E.parseEther('2'), postPrice: E.parseEther('0.001'), block: 100, logIndex: 3, txHash: txh('f4') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenSold', token, trader: addr('d2'), amount: E.parseEther('50'), eth: E.parseEther('1'), postPrice: E.parseEther('0.0005'), block: 100, logIndex: 4, txHash: txh('f5') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flLaunchedLog({ token, pool: addr('e1'), tokenAmount: E.parseEther('1000000000'), eth: E.parseEther('20'), block: 100, logIndex: 5, txHash: txh('f6') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: false, omit: ['rowsPushed'] }));
        out.push(sc('e2e_fl_events_valid', 'FL 5 事件合法：TokenCreated（含 7777 税币标记）/QuoteSet/Bought/Sold/LaunchedToDEX + info 字段/totalSupply 1e9/换算/graduation', 'spec §5.1-§5.5', ops));
    }

    // 2) malformed stats
    {
        const ops = [];
        flBaseOpen(ops);
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        const bad = (topic0, tx, li) => wsFrame('0xlogs', { topics: [topic0], data: '0xdeadbeef', blockNumber: hex(100), logIndex: hex(li), transactionHash: txh(tx) });
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FL.TokenCreated, 'g1', 0) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FL.TokenBought, 'g2', 1) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FL.TokenSold, 'g3', 2) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FL.LaunchedToDEX, 'g4', 3) }));
        ops.push(op({ op: 'ws_frame', raw: bad(TOPIC.FL.TokenQuoteSet, 'g5', 4) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', { topics: ['0x' + '34'.repeat(32)], data: '0x', blockNumber: hex(100), logIndex: hex(5), transactionHash: txh('g6') }) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs', 'errors'] }));
        out.push(sc('e2e_fl_event_malformed_stats', 'FL 畸形 data 逐事件 stats 计数顺序：TokenCreated 先计 tokenCreated、其余 decode 后计；unknownEvents', 'spec §5.1-§5.5 / QA B3', ops));
    }

    // 3) QuoteSet realtime monotonic/zero/prewarm layers
    {
        const tok = addr('a101'), tok2 = addr('a102'), tok3 = addr('a103');
        const Q1 = addr('b101'), Q2 = addr('b102');
        const ops = [];
        flBaseOpen(ops, { preCollector: [op({ op: 'quote_rate_stub', value: 0.5 })] });
        // preCollector stub runs before new_collector -> will throw; instead place stub after new_collector by custom ops; easiest rebuild below
        out.push(sc('_placeholder', '', '', []));
        out.pop();
    }
    {
        const tok = addr('a101'), tok2 = addr('a102'), tok3 = addr('a103');
        const Q1 = addr('b101'), Q2 = addr('b102');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.5 }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok, quote: Q1, block: 100, logIndex: 5, txHash: txh('qs1') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'after_apply', slim_collectors: true, omit: ['rowsPushed'] }));
        // stale lower (block same logIndex lower) + duplicate reject
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok, quote: Q2, block: 100, logIndex: 4, txHash: txh('qs2') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok, quote: Q2, block: 100, logIndex: 5, txHash: txh('qs3') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'after_stale_dup', slim_collectors: true, omit: ['rowsPushed'] }));
        // zero address deletes mapping
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok, quote: ZERO, block: 100, logIndex: 6, txHash: txh('qs4') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'after_zero', slim_collectors: true, omit: ['rowsPushed'] }));
        // new token quote nonzero -> prewarm Q2; cached Q1 on tok2 -> no extra prewarm
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok2, quote: Q2, block: 100, logIndex: 7, txHash: txh('qs5') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok3, quote: Q1, block: 100, logIndex: 8, txHash: txh('qs6') })) }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '__quoteRateStubCalls', expectId: 'stub_calls' }));
        ops.push(op({ op: 'snapshot', expectId: 'final_snap', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('e2e_fl_quoteset_realtime_monotonic_zero_prewarm', 'FL QuoteSet 实时：apply/回调/持久化回调、单调去重拒绝旧事件、零地址删除、LAT-3 预热仅首次（缓存跳过）、两层信息日志', 'spec §5.3 / §5.6 / T1-T16', ops));
    }

    // 4) blind stash whitelist T1-T9
    {
        const HIST = addr('d101'), HIST2 = addr('d102');
        const QUOTE = addr('c101');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.5 }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_quoteBackfilled', value: true }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_quoteBackfillSettled', value: false }));
        // T1 history trade stashed
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: HIST, trader: addr('d9'), amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 1000, logIndex: 1, txHash: txh('t1') }), 1700000000] }));
        ops.push(op({ op: 'snapshot', expectId: 'T1_history_stash', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        // T2 session-created BNB bypass
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flCreatedLog({ token: HIST, creator: addr('d8'), block: 1000, logIndex: 2, txHash: txh('t2') }), 1700000000] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: HIST, trader: addr('d9'), amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 1000, logIndex: 3, txHash: txh('t3') }), 1700000001] }));
        ops.push(op({ op: 'snapshot', expectId: 'T2_session_bypass', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        // T3 session-created quote: QuoteSet realtime apply -> trade conversion immediate
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flCreatedLog({ token: HIST2, creator: addr('d8'), block: 1000, logIndex: 4, txHash: txh('t4') }), 1700000001] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flQuoteSetLog({ token: HIST2, quote: QUOTE, block: 1000, logIndex: 5, txHash: txh('t5') }), 1700000001] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: HIST2, trader: addr('d9'), amount: E.parseEther('100'), eth: E.parseEther('2'), postPrice: E.parseEther('0.001'), block: 1000, logIndex: 6, txHash: txh('t6') }), 1700000002] }));
        ops.push(op({ op: 'snapshot', expectId: 'T3_session_quote_bypass', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        // T5 graduation dual: session immediate / history stashed
        const SESS = addr('d103');
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flCreatedLog({ token: SESS, creator: addr('d8'), block: 1001, logIndex: 0, txHash: txh('t7') }), 1700000001] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flLaunchedLog({ token: SESS, pool: addr('e9'), amount: E.parseEther('1000000000'), eth: E.parseEther('15'), block: 1001, logIndex: 1, txHash: txh('t8') }), 1700000002] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flLaunchedLog({ token: addr('d104'), pool: addr('e9'), amount: E.parseEther('1000000000'), eth: E.parseEther('15'), block: 1001, logIndex: 2, txHash: txh('t9') }), 1700000002] }));
        ops.push(op({ op: 'snapshot', expectId: 'T5_grad_dual', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        // T8 decode fail conservative stash
        const badTrade = flTradeLog({ token: addr('d105'), trader: addr('d9'), amount: E.parseEther('1'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 1001, logIndex: 3, txHash: txh('t10') });
        badTrade.data = '0xdeadbeef';
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [badTrade, 1700000002] }));
        ops.push(op({ op: 'snapshot', expectId: 'T8_decode_fail_stash', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        // T6 flush replays in order; settled=true; dedupe兜底
        ops.push(op({ op: 'call', target: 'collector._flushPendingDuringBackfill', args: [] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: HIST, trader: addr('d9'), amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 1000, logIndex: 1, txHash: txh('t1') }), 1700000000] }));
        ops.push(op({ op: 'snapshot', expectId: 'T6_flush_replay', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        // T7 settled: history new token immediate, bypass counter unchanged
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: addr('d106'), trader: addr('d9'), amount: E.parseEther('1'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 1002, logIndex: 0, txHash: txh('t11') }), 1700000003] }));
        ops.push(op({ op: 'snapshot', expectId: 'T7_settled_immediate', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('e2e_fl_blind_stash_whitelist', 'FL 盲期暂存白名单 T1-T9：历史暂存/session BNB 即时/QuoteSet 实时换算即时/graduation 双态/decode 失败暂存/flush 串行重放+去重/settled 即时', 'spec §5.6 / T1-T9 / 0xdf7a', ops));
    }
    {
        // T9 0xdf7a full sequence all blind zero stash
        const TOKEN = addr('d201'), QUOTE = addr('c201');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.9628 }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_quoteBackfilled', value: true }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_quoteBackfillSettled', value: false }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flCreatedLog({ token: TOKEN, creator: addr('d8'), block: 51780900, logIndex: 10, txHash: txh('61') }), 1700000000] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flQuoteSetLog({ token: TOKEN, quote: QUOTE, block: 51780900, logIndex: 11, txHash: txh('61b') }), 1700000000] }));
        for (let i = 0; i < 5; i++) {
            ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: TOKEN, trader: addr('d9'), amount: E.parseEther('1000'), eth: E.parseEther('0.5'), postPrice: E.parseEther('0.000001'), block: 51780901 + i, logIndex: 1, txHash: txh('6' + i) }), 1700000010 + i] }));
        }
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('e2e_fl_t9_0xdf7a_sequence', 'T9 0xdf7a 现场时序（Created→QuoteSet→5 trade 全程盲期）：五 tick 全程零暂存、即时换算', 'spec §5.6 / §11.3 事故反证', ops));
    }

    // 5) DB load + replay window/chunks/backoff/stop pending
    {
        const ops = [];
        ops.push(op({ op: 'db_seed_quote_rows', count: 1005, idBase: 1, mixOrder: true, zeroEvery: 5, invalidEvery: 7, tokens: 7, perBlock: 3, blockBase: 100 }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'call', target: 'collector._loadQuoteMapFromDb', args: [], expectId: 'watermark' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('fl_replay_db_load_paginated', 'FL _loadQuoteMapFromDb：1005 行 id keyset 分页（2 页）、混序按 (block,logIndex) 排序应用、零地址压制、非法行过滤、水位=最后块号', 'spec §5.6 / §14 Q9', ops));
    }
    {
        const tok = addr('a201'), QUOTE = addr('b201'), tokOld = addr('a200');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, response: 5200 }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs', fromBlock: 4900, toBlock: 5200 }, response: [flQuoteSetLog({ token: tok, quote: QUOTE, block: 5100, logIndex: 1, txHash: txh('rp1') })] }));
        ops.push(op({ op: 'db_seed', table: 'wss_events', rows: [{ id: 1, kind: 'token_quote_set', platform: 'flap', payload: { token: tokOld, quoteToken: QUOTE, blockNumber: 5000, logIndex: 2 }, block_time: '2026-01-01T00:00:00.000Z' }] }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { backfillRpcUrl: 'ankrFromEnv', fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'call', target: 'collector._backfillQuoteSets', args: [], expectId: 'bf' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('fl_replay_incremental_watermark', 'FL 启动回放增量窗：[水位-100, head]，DB 加载终态+链上增量应用（统计 quoteSetBackfilled/映射）', 'spec §5.6', ops));
    }
    {
        const ops = [];
        flBaseRules(ops, 4500);
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs', fromBlock: 0, toBlock: 1999 }, response: [] }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs', fromBlock: 2000, toBlock: 3999 }, response: [] }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs', fromBlock: 4000, toBlock: 4500 }, response: [] }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 60 } }) }));
        ops.push(op({ op: 'call', target: 'collector._backfillQuoteSets', args: [], expectId: 'bf' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'chain_calls' }));
        out.push(sc('fl_replay_full_window_chunks_500ms', 'FL 首启 DB 空全量窗（fullBackfillMinutes*80 块）+ 分块 2000 + 块间 500ms 延时', 'spec §5.6 / §3.8', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, sequence: [{ error: 'rpc down' }, { response: 1000 }] }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs' }, response: [] }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'call', target: 'collector._scheduleQuoteBackfill', args: [] }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_retry_30s' }));
        ops.push(op({ op: 'snapshot', expectId: 'after_fail', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'clock_advance_ms', ms: 30000 }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_retry_ok', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('fl_replay_failure_backoff_30s', 'FL 回放失败退避 30s 重试；重试成功 settle', 'spec §5.6 / §3.8', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, error: 'still down' }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'call', target: 'collector._scheduleQuoteBackfill', args: [] }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'stop' }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_after_stop' }));
        out.push(sc('fl_replay_stop_clears_retry_timer', 'FL stop 清 _quoteBackfillRetryTimer', 'spec §1.4 / §3.8', ops));
    }
    {
        const tok = addr('a202');
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, error: 'still down' }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_quoteBackfillSettled', value: false }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_pendingDuringBackfill', value: [{ logEntry: flTradeLog({ token: tok, trader: addr('d9'), amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 1, txHash: txh('pp1') }), blockTimeSec: 1700000000 }] }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_pendingBackfillMax', value: 2 }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: tok, trader: addr('d9'), amount: E.parseEther('1'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 2, txHash: txh('pp2') }), 1700000001] }));
        ops.push(op({ op: 'call', target: 'collector._processLog', args: [flTradeLog({ token: tok, trader: addr('d9'), amount: E.parseEther('1'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 3, txHash: txh('pp3') }), 1700000002] }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_overflow', slim_collectors: true, omit: ['rowsPushed'] }));
        ops.push(op({ op: 'stop' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_stop_discard', slim_collectors: true, omit: ['rowsPushed'] }));
        out.push(sc('fl_pending_overflow_and_stop_discard', 'FL 暂存队列溢出丢最老+fail-loud error 日志；stop 未 settled 丢弃暂存（stats=0）', 'spec §5.6 / §11.3', ops));
    }

    // 6) trade conversion + feed wallet 13 keys + skip + graduation failure
    {
        const tok = addr('a301'), QUOTE = addr('b301');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), use_resolver: 'new', resolver_config: { concurrency: 1, rpcUrls: ['https://a.example/'] }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.5 }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: [addr('d1'), 'eoa'] }));
        ops.push(op({ op: 'set_field', target: 'collector', path: '_nonBnbQuoteTokens', value: new Map([[tok, QUOTE]]) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: tok, trader: addr('d1'), amount: E.parseEther('100'), eth: E.parseEther('2'), postPrice: E.parseEther('0.001'), block: 100, logIndex: 1, txHash: txh('w1') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_quote_feed', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        // unavailable quote rate -> skip
        const tok2 = addr('a302'), Q2 = addr('b302');
        ops.push(op({ op: 'set_field', target: 'collector', path: '_nonBnbQuoteTokens', value: new Map([[tok, QUOTE], [tok2, Q2]]) }));
        ops.push(op({ op: 'quote_rate_stub', value: null }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenSold', token: tok2, trader: addr('d1'), amount: E.parseEther('10'), eth: E.parseEther('1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 2, txHash: txh('w2') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_unavail_skip', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        // graduation conversion success and failure
        ops.push(op({ op: 'quote_rate_stub', value: 0.5 }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flLaunchedLog({ token: tok, pool: addr('e3'), tokenAmount: E.parseEther('1000000000'), eth: E.parseEther('20'), block: 100, logIndex: 3, txHash: txh('w3') })) }));
        ops.push(op({ op: 'quote_rate_stub', value: null }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flLaunchedLog({ token: tok2, pool: addr('e3'), tokenAmount: E.parseEther('1000000000'), eth: E.parseEther('15'), block: 100, logIndex: 4, txHash: txh('w4') })) }));
        ops.push(op({ op: 'snapshot', expectId: 'final_snap', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('e2e_fl_conversion_feed_wallet13_grad', 'FL 非 BNB 换算/跳过/_feedFa 带 quote_token/_feedWallet 13 键无 quote_token/graduation fundsQuote+fundsBnb null', 'spec §5.4-§5.5 / §6.1 / QA B2', ops));
    }
    return out;
}

// ───────────── 12. collector-sender-resolver.json ─────────────

function srRow(txHash, blockNumber = null, token = '0xstok') {
    return { tx_hash: txHash, token_address: token, block_number: blockNumber, sender_address: null };
}
function fullBlock(entries) {
    return { transactions: entries.map(([hash, from]) => ({ hash, from })) };
}
function srBlockRule(blockNumber, response, extra = {}) {
    return op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber, ...(extra.match || {}) }, response, ...extra.rule });
}
function srTxRule(txHash, response, extra = {}) {
    return op({ op: 'rpc_canned', match: { method: 'getTransaction', params: [txHash], ...(extra.match || {}) }, response, ...extra.rule });
}
function resolverSnap(expectId, extra = {}) {
    return op({ op: 'snapshot', expectId, slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries', 'rpcCalls', 'providers', 'wsInstances'], ...extra });
}

function buildSenderResolverScenarios() {
    const out = [];
    const eoaTrader = addr('e001');
    const routerTrader = addr('a001');

    // A. core layers / cache / feedback / block failover / lag / invalid tx entries
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0 } }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: [eoaTrader, 'eoa'] }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0x1', 100), trader: eoaTrader, txHash: '0x1' }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xstok'], expectId: 'pending_after_eoa' }));
        ops.push(resolverSnap('snap_eoa'));
        // router map hit
        ops.push(op({ op: 'resolver_set_router', txHash: '0x2', user: '0xGmgnUser' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0x2', 100), trader: routerTrader, txHash: '0x2' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_router_hit'));
        // block join single row + txFromCache feedback
        ops.push(srBlockRule(200, fullBlock([['0xt200', '0xUser200']])));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt200', 200), trader: routerTrader, txHash: '0xt200' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_block_join'));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt200', 201), trader: routerTrader, txHash: '0xt200' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_txfrom_cache'));
        // block join shared 3 rows + kind cache feed
        ops.push(srBlockRule(201, fullBlock([['0xt201a', '0xusera'], ['0xt201b', '0xuserb'], ['0xt201c', '0xuserc']])));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt201a', 201), trader: routerTrader, txHash: '0xt201a' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt201b', 201), trader: routerTrader, txHash: '0xt201b' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt201c', 201), trader: routerTrader, txHash: '0xt201c' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xfastafter', null), trader: '0xusera', txHash: '0xfastafter' }));
        ops.push(resolverSnap('snap_block_shared'));
        // single fallback (no block number) + block null lag + invalid entries ignored
        ops.push(srTxRule('0xSingle', { from: '0xFallbackUser' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xSingle', null), trader: routerTrader, txHash: '0xSingle' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(srBlockRule(300, null));
        ops.push(srTxRule('0xLag', { from: '0xLagUser' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xLag', 300), trader: routerTrader, txHash: '0xLag' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xLag2', 300), trader: routerTrader, txHash: '0xLag' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_single_lag'));
        ops.push(srBlockRule(401, { transactions: [null, { hash: 123, from: '0x' }, { hash: '0xt401', from: null }, { hash: '0xt401', from: '0xuser401' }] }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt401', 401), trader: routerTrader, txHash: '0xt401' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_invalid_tx_filtered'));
        out.push(sc('sr_core_layers_cache_feedback', 'SR 解析链：EOA 快路/路由 map/txFrom 缓存/块预取共享+kind 反哺/单行 fallback/块 null lag/块 map 过滤非法 tx 项', 'spec §7.2-§7.4 / A1-A14', ops));
    }

    // B. Q4 mixed-case router map miss + lower hit; block failover across providers
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0 } }));
        ops.push(op({ op: 'resolver_set_router', txHash: '0xABCDEF', user: '0xUserMap' }));
        ops.push(srTxRule('0xABCDEF', { from: '0xFallbackMixed' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xABCDEF', null), trader: routerTrader, txHash: '0xABCDEF' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_mixed_miss'));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xabcdef', null), trader: routerTrader, txHash: '0xabcdef' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_lower_hit'));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xABCDEF', null), trader: routerTrader, txHash: '0xABCDEF' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_mixed_cache_hit'));
        out.push(sc('sr_q4_router_map_case_miss', 'SR Q4：路由映射存 lower / 查 raw txHash → mixed-case 恒 miss 落回查；lower 命中；txFromCache 仍按 raw key 命中', 'spec §7.5 / §14 Q4', ops));
    }
    {
        const ops = [];
        ops.push(srBlockRule(400, fullBlock([['0xt400', '0xUser400']])));
        ops.push(op({ op: 'rpc_fail', match: { method: 'eth_getBlockByNumber', blockNumber: 400, urlContains: 'u1' }, error: 'u1 down' }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 400, urlContains: 'u2' }, response: fullBlock([['0xt400', '0xUser400']]) }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0, rpcUrls: ['https://u1.example/', 'https://u2.example/'] } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt400', 400), trader: routerTrader, txHash: '0xt400' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(resolverSnap('snap_failover'));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'chain_calls' }));
        out.push(sc('sr_block_failover_provider', 'SR 块预取 _rpcCall 端点 failover：u1 失败→u2 成功；round-robin 起点与逐端点重试', 'spec §7.4 / CD377', ops));
    }

    // C. retry exhaustion / stop timer / backlog overflow / callTimeoutMs
    {
        const ops = [];
        ops.push(op({ op: 'rpc_fail', match: { method: 'eth_getBlockByNumber', blockNumber: 700 }, error: 'block down' }));
        ops.push(op({ op: 'rpc_fail', match: { method: 'getTransaction', params: ['tx7'] }, error: 'tx down' }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 1, retryDelayMs: 10 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('tx7', 700), trader: routerTrader, txHash: 'tx7' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_after_retry_scheduled' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 10 }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_exhausted'));
        out.push(sc('sr_retry_exhausted_null', 'SR 第6层重试 1 次 (10ms 退避队首) 再耗尽 → sender=NULL 回推 + 路径计数', 'spec §7.3 / A7', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_fail', match: { method: 'eth_getBlockByNumber', blockNumber: 701 }, error: 'block down' }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction', params: ['tx8'] }, response: null }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 2, retryDelayMs: 1000 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('tx8', 701), trader: routerTrader, txHash: 'tx8' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_before_stop' }));
        ops.push(op({ op: 'call', target: 'resolver.stop', args: [], expectId: 'stop_ret' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 1000 }));
        ops.push(resolverSnap('snap_after_stop'));
        ops.push(op({ op: 'timers_snapshot', expectId: 'timers_after_stop' }));
        out.push(sc('sr_stop_clears_retry_timer', 'SR stop 清重试 timer 并发 NULL 回推（timer 到点不再触发）', 'spec §7.8 / A9', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 1 }, defer: 'blk1' }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, backlogLimit: 2, retryLimit: 0 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t1', 1), trader: '0xc1', txHash: 't1' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t2', 2), trader: '0xc2', txHash: 't2' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t3', 3), trader: '0xc3', txHash: 't3' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t4', 4), trader: '0xc4', txHash: 't4' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_overflow_before_stop'));
        ops.push(op({ op: 'call', target: 'resolver.stop', args: [], expectId: 'stop_ret' }));
        ops.push(resolverSnap('snap_after_stop_backlog_drained'));
        out.push(sc('sr_backlog_overflow_oldest_null', 'SR 暂存队列溢出：最老行 NULL 强制落库（backlogLimit=2）；stop drain backlog', 'spec §7.2 / A8', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 500 }, defer: 'never' }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction', params: ['t5'] }, response: null }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0, callTimeoutMs: 50 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t5', 500), trader: '0xc5', txHash: 't5' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'clock_advance_ms', ms: 50 }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_timeout'));
        out.push(sc('sr_call_timeout_ms', 'SR callTimeoutMs=50：块拉取超时 callTimeouts++ → 单行 fallback → NULL', 'spec §7.4 / A18', ops));
    }

    // D. block shape degrade / breaker / negative cache / shape failover
    {
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 600, urlContains: 'u1' }, response: { transactions: ['0xhash1'] } }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 600, urlContains: 'u2' }, response: fullBlock([['0xt600', '0xU600']]) }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0, rpcUrls: ['https://u1.example/', 'https://u2.example/'] } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt600', 600), trader: '0xc6', txHash: '0xt600' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(resolverSnap('snap_shape_failover'));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'chain_calls' }));
        out.push(sc('sr_block_shape_failover', 'CD377 块形状退化（transactions 为 hash 数组）→ fn 内 throw 触发端点 failover 成功', 'spec §7.4 / CD377 A15', ops));
    }
    {
        const ops = [];
        for (const bn of [601, 602, 603]) {
            ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: bn }, response: { transactions: ['0xhash'] } }));
        }
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction' }, response: null }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0, shapeBreakerThreshold: 3, shapeBreakerPauseMs: 600000 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t601a', 601), trader: '0xc7', txHash: 't601a' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t601b', 601), trader: '0xc7', txHash: 't601b' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t602', 602), trader: '0xc7', txHash: 't602' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t603', 603), trader: '0xc7', txHash: 't603' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_after_3_degrade'));
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_prefetchPausedUntil', expectId: 'paused_until' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('t604', 604), trader: '0xc7', txHash: 't604' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_paused_skip_block_pull'));
        // resume after pauseMs with success
        ops.push(op({ op: 'clock_advance_ms', ms: 600000 }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 605 }, response: fullBlock([['0xt605', '0xU605']]) }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xt605', 605), trader: '0xc7', txHash: '0xt605' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(resolverSnap('snap_resumed'));
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_shapeDegradeStreak', expectId: 'streak_after_success' }));
        out.push(sc('sr_block_shape_breaker_negative_cache', 'CD377 全端点形状退化：负缓存空 Map + blockShapeDegrades + 连续 3 块熔断 10min（期间直落单行不拉块）；pause 到期恢复并成功归零', 'spec §7.4 / A15-A17', ops));
    }
    {
        const ops = [];
        ops.push(srBlockRule(800, null));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction' }, response: { from: '0xLagFrom' } }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xL800', 800), trader: '0xc8', txHash: '0xL800' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xL800b', 800), trader: '0xc8', txHash: '0xL800b' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_block_null_lag'));
        out.push(sc('sr_block_null_lag_evict', 'CD377 块 null（端点 lag）→ blockNotFound 不 failover，失败 promise 逐出缓存下次重拉', 'spec §7.4 / A15', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_fail', match: { method: 'eth_getBlockByNumber', blockNumber: 900 }, error: 'net down' }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction' }, response: { from: '0xNetFrom' } }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0 } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xN900', 900), trader: '0xc9', txHash: '0xN900' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('0xN900b', 900), trader: '0xc9', txHash: '0xN900b' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_net_error'));
        out.push(sc('sr_block_net_error_evict', 'SR 块网络错误（非 shape/lag）→ rpcErrors++ 且失败不留缓存（第二行重拉块）', 'spec §7.4', ops));
    }
    {
        const ops = [];
        for (const bn of [1001, 1002, 1003]) {
            ops.push(srBlockRule(bn, fullBlock([[`0xb${bn}`, `0xf${bn}`]])));
        }
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0, blockCacheLimit: 2 } }));
        for (const bn of [1001, 1002, 1003]) {
            ops.push(op({ op: 'resolver_submit', tickRow: srRow(`0xb${bn}`, bn), trader: '0xca', txHash: `0xb${bn}` }));
            ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        }
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_blockTxCache.size', expectId: 'cache_size' }));
        ops.push(op({ op: 'call', target: 'resolver._blockTxCache.has', args: [1001], expectId: 'evicted_1001' }));
        ops.push(op({ op: 'call', target: 'resolver._blockTxCache.has', args: [1002], expectId: 'kept_1002' }));
        ops.push(op({ op: 'call', target: 'resolver._blockTxCache.has', args: [1003], expectId: 'kept_1003' }));
        ops.push(resolverSnap('snap_cache_limit'));
        out.push(sc('sr_block_cache_limit_fifo', 'SR 块缓存 blockCacheLimit=2：插入序 FIFO 淘汰最旧块', 'spec §7.4', ops));
    }

    // E. WSS channel via real collector (FM? use FL)
    {
        const tx = txh('s1');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'wss_canned', match: { method: 'eth_getTransactionByHash', params: [tx] }, defer: 'w1' }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), use_resolver: 'new', resolver_config: { concurrency: 2, rpcUrls: ['https://u1.example/'] }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }), op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a501'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 1, txHash: tx })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a501'), trader: routerTrader, amount: E.parseEther('5'), eth: E.parseEther('0.05'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 2, txHash: tx })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(resolverSnap('snap_wss_join_pending'));
        ops.push(op({ op: 'wss_release', key: 'w1', response: { from: '0x' + 'E1'.repeat(20), hash: tx } }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_wss_join_released', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries', 'rpcCalls', 'providers'] }));
        out.push(sc('sr_wss_single_tx_join', 'CD378 WSS 单笔 eth_getTransactionByHash in-flight join：同 tx 两行共享一次查询；释放后两行同 sender + kind 反哺', 'spec §7.3 / §7.6 / A25', ops));
    }
    {
        const tx = txh('s2');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'wss_canned', match: { method: 'eth_getTransactionByHash', params: [tx] }, defer: 'wr' }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), use_resolver: 'new', resolver_config: { concurrency: 1 }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }), op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a502'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 1, txHash: tx })) }));
        ops.push(op({ op: 'resolver_set_router', txHash: tx, user: '0xLateUser' }));
        ops.push(op({ op: 'wss_release', key: 'wr', response: null }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_wss_late_map', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries', 'rpcCalls', 'providers'] }));
        out.push(sc('sr_wss_null_then_router_late_hit', 'CD378 WSS 未定值（null）后复查路由映射命中（routerMapLateHits），零块拉取', 'spec §7.3 / A22', ops));
    }
    {
        const tx = txh('s3');
        const ops = [];
        flBaseRules(ops);
        ops.push(srBlockRule(300, fullBlock([[tx, '0x' + 'B3'.repeat(20)]])));
        ops.push(op({ op: 'wss_canned', match: { method: 'eth_getTransactionByHash', params: [tx] }, response: null }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), use_resolver: 'new', resolver_config: { concurrency: 1 }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }), op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(300, 1700000300) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a503'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 300, logIndex: 1, txHash: tx })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_wss_block_fallback', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries'] }));
        out.push(sc('sr_wss_null_then_block_join', 'CD378 WSS 返回 null → 块预取 join 定值（wssTxFallbacks/blockJoinRows）', 'spec §7.3', ops));
    }
    {
        const ops = [];
        flBaseRules(ops);
        ops.push(srBlockRule(310, { transactions: [] }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction' }, response: { from: '0x' + 'F4'.repeat(20) } }));
        ops.push(op({ op: 'wss_canned', match: { method: 'eth_getTransactionByHash' }, error: { code: -32000, message: 'wss err' } }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), use_resolver: 'new', resolver_config: { concurrency: 1, wssErrorBreakerThreshold: 3, wssCooldownMs: 600000 }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }), op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(310, 1700000310) }));
        for (let i = 0; i < 3; i++) {
            ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a504'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 310, logIndex: i + 1, txHash: txh('s4' + i) })) }));
            ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        }
        ops.push(op({ op: 'snapshot', expectId: 'snap_after_3_errors', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries'] }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a504'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 310, logIndex: 4, txHash: txh('s4d') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_cooldown_skip_wss', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries'] }));
        // reconnect open -> attachWss resets cooldown/streak
        ops.push(op({ op: 'ws_close', code: 1006, reason: 'lost' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 2000 }));
        ops.push(op({ op: 'ws_open' }), op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a504'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 310, logIndex: 5, txHash: txh('s4e') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_after_reconnect_reset', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries'] }));
        out.push(sc('sr_wss_error_breaker_and_reconnect_reset', 'CD378 WSS 连续 3 错熔断 10min（期间不调 WSS/不计 lookups）；重连 open attachWss 清零冷却后恢复尝试', 'spec §7.3 / §7.6 / A23-A26', ops));
    }
    {
        const txA = txh('o1'), txB = txh('o2');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'wss_canned', match: { method: 'eth_getTransactionByHash', params: [txA] }, defer: 'wa' }));
        ops.push(srBlockRule(400, fullBlock([[txB, '0x' + 'B5'.repeat(20)]])));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), use_resolver: 'new', resolver_config: { concurrency: 2, wssInflightLimit: 1 }, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }), op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(400, 1700000400) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a505'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 400, logIndex: 1, txHash: txA })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: addr('a505'), trader: routerTrader, amount: E.parseEther('10'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 400, logIndex: 2, txHash: txB })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_overflow_pending', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries'] }));
        ops.push(op({ op: 'wss_release', key: 'wa', response: { from: '0x' + 'A5'.repeat(20), hash: txA } }));
        ops.push(op({ op: 'flush_microtasks', rounds: 10 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap_overflow_released', slim_collectors: true, omit: ['rowsPushed', 'logs', 'dbWrites', 'dbQueries'] }));
        out.push(sc('sr_wss_inflight_overflow', 'CD378 WSS in-flight≥32 溢出（测试设 1）：溢出直落 dataseed 块 join；在途释放后定值', 'spec §7.3 / A24', ops));
    }

    // F. waitTokenIdle / pendingFor / seq trim Q12 / stop waiters
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1 } }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: [eoaTrader, 'eoa'] }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('e1', null, '0xidle1'), trader: eoaTrader, txHash: 'e1' }));
        ops.push(op({ op: 'call', target: 'resolver.waitTokenIdle', args: ['0xidle1', 1000], expectId: 'wait_eoa_true' }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xidle1'], expectId: 'pending_eoa_zero' }));
        out.push(sc('sr_wait_idle_eoa_fast', 'LAT-2 waitTokenIdle：EOA 快路同帧定值 → 立即 true / pendingFor 0', 'spec §7.7 / A28', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 2, retryLimit: 0 } }));
        ops.push(srBlockRule(1, { transactions: [] }, { rule: { defer: 'ib1' } }));
        ops.push(srBlockRule(2, { transactions: [] }, { rule: { defer: 'ib2' } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('i1', 1, '0xidle2'), trader: '0xci1', txHash: 'i1' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'call_async_start', id: 'wait1', target: 'resolver.waitTokenIdle', args: ['0xidle2', 5000] }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('i2', 2, '0xidle2'), trader: '0xci2', txHash: 'i2' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xidle2'], expectId: 'pending_two' }));
        ops.push(op({ op: 'rpc_resolve', key: 'ib1', value: fullBlock([['0xi1', '0xIdleUser1']]) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'call_async_wait', id: 'wait1', expectId: 'wait_target1_true_despite_row2' }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xidle2'], expectId: 'pending_one_left' }));
        ops.push(op({ op: 'rpc_resolve', key: 'ib2', value: fullBlock([['0xi2', '0xIdleUser2']]) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xidle2'], expectId: 'pending_zero' }));
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_idleWaiters.size', expectId: 'waiters_clean' }));
        ops.push(resolverSnap('snap_wait_event'));
        out.push(sc('sr_wait_idle_event_target_snapshot', 'LAT-2 waitTokenIdle：只等调用时刻已入队行（目标快照），等待期间新入队不阻塞；水位追平事件驱动唤醒+cleanup', 'spec §7.7 / _test_wait_token_idle_event', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0 } }));
        ops.push(srBlockRule(3, { transactions: [] }, { rule: { defer: 'ib3' } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('i3', 3, '0xidle3'), trader: '0xci3', txHash: 'i3' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'call_async_start', id: 'wait3', target: 'resolver.waitTokenIdle', args: ['0xidle3', 4000] }));
        ops.push(op({ op: 'clock_advance_ms', ms: 3999 }));
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_idleWaiters.size', expectId: 'waiter_pending_at_3999' }));
        ops.push(op({ op: 'clock_advance_ms', ms: 1 }));
        ops.push(op({ op: 'call_async_wait', id: 'wait3', expectId: 'wait_deadline_false' }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xidle3'], expectId: 'pending_still_one' }));
        ops.push(op({ op: 'rpc_resolve', key: 'ib3', value: fullBlock([['0xi3', '0xIdleUser3']]) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['0xidle3'], expectId: 'pending_after_resolve' }));
        out.push(sc('sr_wait_idle_deadline_false', 'LAT-2 waitTokenIdle deadline 帽：3999ms 仍未释放，4000ms 返回 false；后续解析不影响', 'spec §7.7', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 2 } }));
        ops.push(srBlockRule(4, { transactions: [] }, { rule: { defer: 'ib4' } }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('i4', 4, '0xidle4'), trader: '0xci4', txHash: 'i4' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'call_async_start', id: 'wait4', target: 'resolver.waitTokenIdle', args: ['0xidle4', 10000] }));
        ops.push(op({ op: 'call', target: 'resolver.stop', args: [], expectId: 'stop_ret' }));
        ops.push(op({ op: 'call_async_wait', id: 'wait4', expectId: 'stop_resolves_waiter_false' }));
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_idleWaiters.size', expectId: 'waiters_cleared' }));
        ops.push(resolverSnap('snap_stop_waiter'));
        out.push(sc('sr_stop_resolves_waiters_false', 'SR stop：idle waiter 全解析 false 并清空；in-flight 等最多 3s 后 drain backlog/timers', 'spec §7.8', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 2, seqCacheLimit: 2, retryLimit: 2, retryDelayMs: 10000 } }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: ['0xeoaB', 'eoa'] }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: ['0xeoaC', 'eoa'] }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('b1', null, 'tokB'), trader: '0xeoaB', txHash: 'b1' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('c1', null, 'tokC'), trader: '0xeoaC', txHash: 'c1' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('a1', null, 'tokA'), trader: '0xcontractA', txHash: 'a1' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['tokB'], expectId: 'pendingB_negative_q12' }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['tokA'], expectId: 'pendingA_one' }));
        ops.push(op({ op: 'call', target: 'resolver.pendingFor', args: ['tokC'], expectId: 'pendingC_zero' }));
        ops.push(op({ op: 'call', target: 'resolver.waitTokenIdle', args: ['tokB', 1000], expectId: 'waitB_early_true_q12' }));
        out.push(sc('sr_seq_trim_q12_asymmetry', 'SR Q12：_enqSeq/_doneSeq 独立裁剪 → pendingFor 可为负 / waitTokenIdle 可能提前 true（逐字复刻）', 'spec §7.7 / §14 Q12', ops));
    }

    // G. router map limit / cache limits / logger this binding / _rpcCall rr failover
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, routerEventMapLimit: 4, kindCacheLimit: 4, txFromCacheLimit: 4, logEvery: 2, loggerRequiresThis: false } }));
        for (let i = 1; i <= 5; i++) ops.push(op({ op: 'resolver_set_router', txHash: `tx${i}`, user: `u${i}` }));
        ops.push(op({ op: 'resolver_set_router', txHash: '', user: 'x' }));
        ops.push(op({ op: 'resolver_set_router', txHash: 'txX', user: '' }));
        ops.push(op({ op: 'get_field', target: 'resolver', path: '_routerEventMap.size', expectId: 'router_map_size' }));
        ops.push(op({ op: 'call', target: 'resolver._routerEventMap.has', args: ['tx1'], expectId: 'router_tx1_evicted' }));
        ops.push(op({ op: 'call', target: 'resolver._routerEventMap.has', args: ['tx3'], expectId: 'router_tx3_kept' }));
        for (let i = 1; i <= 5; i++) ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: [`k${i}`, 'eoa'] }));
        for (let i = 1; i <= 5; i++) ops.push(op({ op: 'call', target: 'resolver._cacheTxFrom', args: [`ft${i}`, `f${i}`] }));
        ops.push(op({ op: 'call', target: 'resolver.getStats', args: [], expectId: 'stats_limits' }));
        out.push(sc('sr_map_and_cache_trim_limits', 'SR 路由映射/kindCache/txFromCache 超限按插入序删前半；空 txHash/user 的 setRouterEventUser no-op', 'spec §7.5 / §7.8 / A4b', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, rpcUrls: ['https://u1.example/', 'https://u2.example/'] } }));
        ops.push(op({ op: 'rpc_fail', match: { method: 'getTransaction', urlContains: 'u1' }, error: 'u1 fail' }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getTransaction', urlContains: 'u2' }, response: { from: '0xU2User' } }));
        ops.push(op({ op: 'call', target: 'resolver._lookupTxFrom', args: ['0xtxA'], expectId: 'lookup_a' }));
        ops.push(op({ op: 'call', target: 'resolver._lookupTxFrom', args: ['0xtxB'], expectId: 'lookup_b' }));
        ops.push(op({ op: 'call', target: 'resolver._lookupTxFrom', args: ['0xtxC'], expectId: 'lookup_c' }));
        ops.push(op({ op: 'get_field', target: 'ctx', path: 'chain.calls', expectId: 'calls' }));
        out.push(sc('sr_rpc_call_round_robin_failover', 'SR _rpcCall：round-robin 起点轮转 + per-call failover（调用序列 u1→u2, u2, u1→u2）', 'spec §7.4', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1 }, logger_this: true }));
        ops.push(op({ op: 'call', target: 'resolver._logInfo', args: ['hello-info'], expectId: 'info_ret' }));
        ops.push(op({ op: 'call', target: 'resolver._logWarn', args: ['hello-warn'], expectId: 'warn_ret' }));
        ops.push(op({ op: 'call', target: 'resolver._logError', args: ['hello-error'], expectId: 'error_ret' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'dbWrites', 'dbQueries', 'rpcCalls', 'providers', 'wsInstances'] }));
        out.push(sc('sr_logger_this_binding', 'SR logger 方法以 call(logger) 调用保 this（a21fa102 崩溃案防线）', 'spec §7.8', ops));
    }

    // H. A20 path sum invariant
    {
        const ops = [];
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0 } }));
        ops.push(op({ op: 'resolver_set_router', txHash: 'm1', user: '0xMapUser1' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('m1', 1), trader: routerTrader, txHash: 'm1' }));
        ops.push(srBlockRule(1, fullBlock([['b1', '0xB1User']])));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('b1', 1), trader: routerTrader, txHash: 'b1' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(srTxRule('s1', { from: '0xS1User' }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('s1', null), trader: routerTrader, txHash: 's1' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(srTxRule('n1', null));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('n1', null), trader: routerTrader, txHash: 'n1' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'resolver_submit', tickRow: srRow('b1', 2), trader: routerTrader, txHash: 'b1' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(resolverSnap('snap_a20'));
        out.push(sc('sr_path_invariant_a20', 'SR A20 路径计数和=终态行数（5 行：routerMapHits/blockJoinRows/txFromResolved/senderNull/txFromCacheHits）', 'spec §7.3 / A20', ops));
    }
    return out;
}

// ───────────── 13. collector-quote-slow-then-next-log.json ─────────────

function buildQuoteSlowScenarios() {
    const out = [];
    {
        const tokA = addr('a701'), tokB = addr('a702');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokA }, defer: 'qa' }));
        ops.push(op({ op: 'rpc_canned', match: { to: HELPER3_LOWER, method: 'getTokenInfo', arg0: tokB }, response: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        // tokenA first log hangs at helper getTokenInfo
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokA, account: addr('d71'), price: E.parseEther('0.000000001'), amount: E.parseEther('100'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: txh('ql1') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        // tokenB independent arrives & emits while tokenA pending
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokB, account: addr('d72'), price: E.parseEther('0.000000002'), amount: E.parseEther('200'), cost: E.parseEther('0.003'), offers: 0n, funds: 0n, block: 100, logIndex: 2, txHash: txh('ql2') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        // second tokenA log joins inflight
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token: tokA, account: addr('d73'), price: E.parseEther('0.000000003'), amount: E.parseEther('300'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 3, txHash: txh('ql3') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'snapshot', expectId: 'before_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        ops.push(op({ op: 'rpc_resolve', key: 'qa', value: { tokenManager: TM2_DEFAULT, quote: ZERO, version: 1n } }));
        ops.push(op({ op: 'flush_microtasks', rounds: 12 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('quote_slow_fm', 'Q18 FM：首笔 quote helper RPC 挂起期间后续同 token log join 同一 inflight、独立 tokenB 先 emit；释放后输出序/stats 以 JS 实录为准', 'spec §13.1 Q18 / §4.3', ops));
    }
    {
        const tokA = addr('a711'), tokB = addr('a712');
        const QUOTE = USDT;
        const pairAddr = addr('e711');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [USDT_LOWER, WBNB] }, defer: 'flq' }));
        ops.push(qContractRule(pairAddr, 'getReserves', [], [1000n * 10n ** 18n, 500n * 10n ** 18n, 0n]));
        ops.push(qContractRule(pairAddr, 'token0', [], USDT_LOWER));
        ops.push(qContractRule(USDT_LOWER, 'decimals', [], 18n));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        // QuoteSet tokens -> prewarm quote rate getPair hangs
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tokA, quote: QUOTE, block: 100, logIndex: 1, txHash: txh('fls1') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: tokA, trader: addr('d74'), amount: E.parseEther('100'), eth: E.parseEther('2'), postPrice: E.parseEther('0.001'), block: 100, logIndex: 2, txHash: txh('fls2') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: tokB, trader: addr('d75'), amount: E.parseEther('100'), eth: E.parseEther('0.1'), postPrice: E.parseEther('0.01'), block: 100, logIndex: 3, txHash: txh('fls3') })) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flTradeLog({ eventName: 'TokenBought', token: tokA, trader: addr('d76'), amount: E.parseEther('50'), eth: E.parseEther('1'), postPrice: E.parseEther('0.002'), block: 100, logIndex: 4, txHash: txh('fls4') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'snapshot', expectId: 'before_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        ops.push(op({ op: 'rpc_resolve', key: 'flq', value: pairAddr }));
        ops.push(op({ op: 'flush_microtasks', rounds: 12 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('quote_slow_fl', 'Q18 FL：QuoteSet LAT-3 预热挂起 quote 汇率 getPair；同 token 两笔 trade 共享 inflight、独立 tokenB 先 emit；释放后换算与输出序 JS 实录', 'spec §13.1 Q18 / §5.7 LAT-3', ops));
    }
    {
        const tok = addr('a721');
        const quote = addr('7721');
        const pair = addr('e721');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [quote, WBNB] }, defer: 'gpq1' }));
        ops.push(qContractRule(pair, 'getReserves', [], [1000000n, 500000000000000000n, 0n]));
        ops.push(qContractRule(pair, 'token0', [], quote));
        ops.push(qContractRule(quote, 'decimals', [], 6n));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmGradLog({ token: tok, offers: E.parseEther('500'), quote, funds: E.parseEther('1'), block: 100, logIndex: 1, txHash: txh('gpq1') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'snapshot', expectId: 'before_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        ops.push(op({ op: 'rpc_resolve', key: 'gpq1', value: pair }));
        ops.push(op({ op: 'flush_microtasks', rounds: 12 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('quote_slow_fm_pending_graduation', 'B2 FM：LiquidityAdded 在 quote 汇率 getPair 挂起期间到达→等待 inflight；释放后换算 fundsBnb 并计 quoteConverted，不提前回调/不误计 unavailable', 'spec §4.3 / §4.5 / §5.5', ops));
    }
    {
        const tok = addr('a731');
        const quote = addr('7731');
        const pair = addr('e731');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'rpc_canned', match: { to: PCS_V2_FACTORY_LOWER, method: 'getPair', args: [quote, WBNB] }, defer: 'gpq2' }));
        ops.push(qContractRule(pair, 'getReserves', [], [1000000n, 500000000000000000n, 0n]));
        ops.push(qContractRule(pair, 'token0', [], quote));
        ops.push(qContractRule(quote, 'decimals', [], 6n));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }) }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok, quote, block: 100, logIndex: 1, txHash: txh('gpq2a') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flLaunchedLog({ token: tok, pool: addr('e732'), tokenAmount: E.parseEther('500'), eth: E.parseEther('4'), block: 100, logIndex: 2, txHash: txh('gpq2b') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 6 }));
        ops.push(op({ op: 'snapshot', expectId: 'before_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        ops.push(op({ op: 'rpc_resolve', key: 'gpq2', value: pair }));
        ops.push(op({ op: 'flush_microtasks', rounds: 12 }));
        ops.push(op({ op: 'snapshot', expectId: 'after_release', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('quote_slow_fl_pending_graduation', 'B2 FL：QuoteSet 预热挂起 quote 汇率期间 LaunchedToDEX 到达→等待 inflight；释放后 fundsBnb 换算/fundsQuote 保留并计 quoteConverted', 'spec §5.5 / §5.7 LAT-3', ops));
    }
    return out;
}

// ───────────── 14. collector-engine-hooks-fake.json ─────────────

function buildEngineHooksScenarios() {
    const out = [];
    {
        const token = addr('a801'), trader = addr('d81');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(...fmDefaultPreheatRules(token, ZERO));
        ops.push(op({ op: 'new_writer', config: {} }));
        ops.push(op({ op: 'writer_start' }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1 } }));
        ops.push(op({ op: 'call', target: 'resolver._cacheKind', args: [trader, 'eoa'] }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false, tickBuffer: { alertThresholdRows: 2, alertReAlertMs: 600000 } }), use_resolver: 'existing', callbacks_spec: 'host', hooks: true, order_log: true, spy_set_experiment_id: true, fa: { priceAccepted: true } }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmCreateLog({ token, creator: addr('c8'), name: 'Host', symbol: 'H', block: 100, logIndex: 0, txHash: txh('h1') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 1, txHash: txh('h2') })) }));
        ops.push(op({ op: 'ws_frame', raw: fmLogsFrame(fmTradeLog({ token, account: trader, price: E.parseEther('0.000000001'), amount: E.parseEther('1000'), cost: E.parseEther('0.002'), offers: 0n, funds: 0n, block: 100, logIndex: 2, txHash: txh('h3') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '__setExperimentIdCalls', expectId: 'set_experiment_id_calls' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: false, omit: ['rowsPushed'] }));
        out.push(sc('host_hooks_order_and_double_enqueue_fm', 'FakeHost 组装 FM：writer 先 start；onTokenCreate 双投 writer+engine；hooks 顺序 _onTickEmitted→FA processTick→applyWalletTick→_onTickBuffered→onTick；水位钩子；tickRow.experiment_id 恒 null；绝不调 setExperimentId', 'spec §1.4 / §2.4 / 红线 1 / 架构单测 B/F', ops));
    }
    {
        const tok = addr('a802');
        const ops = [];
        ops.push(bnbUsdRule());
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlockNumber' }, response: 1010 }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getLogs' }, response: [fmCreateLog({ token: tok, creator: addr('c8'), name: 'BFHost', symbol: 'BH', block: 1005, logIndex: 1, txHash: txh('bh1') })] }));
        ops.push(op({ op: 'rpc_canned', match: { method: 'getBlock', blockNumber: 1005 }, response: { number: 1005, timestamp: 1700001005 } }));
        ops.push(op({ op: 'db_seed', table: 'wss_events', rows: [{ kind: 'token_create', platform: 'fourmeme', token_address: addr('old'), payload: { blockNumber: 1000 }, block_time: '2026-12-20T00:00:00.000Z' }] }));
        ops.push(op({ op: 'new_writer', config: {} }));
        ops.push(op({ op: 'writer_start' }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({}), callbacks_spec: 'host', order_log: true }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }));
        ops.push(op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 16 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('host_backfill_callback_enqueue_only', 'FakeHost 回填回调：onBackfillTokenCreate 仅 eventWriter.enqueue(token_create)（hostEngine 无 token_create、FA/TokenPool/行环零变化）', 'spec §1.4 / §10.5 / 单测 I3', ops));
    }
    {
        const tok = addr('a803'), QUOTE = addr('b803');
        const ops = [];
        flBaseRules(ops);
        ops.push(op({ op: 'new_writer', config: {} }));
        ops.push(op({ op: 'writer_start' }));
        ops.push(op({ op: 'new_collector', platform: 'flap', config: flapConfig({ tokenCreateBackfill: false, quoteRate: { fullBackfillMinutes: 0 } }), callbacks_spec: 'host', order_log: true }));
        ops.push(op({ op: 'quote_rate_stub', value: 0.5 }));
        ops.push(op({ op: 'start' }), op({ op: 'ws_open' }));
        ops.push(op({ op: 'ws_frame', raw: subAck(1, '0xhead') }), op({ op: 'ws_frame', raw: subAck(2, '0xlogs') }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'ws_frame', raw: fmHeadTs(100, 1700000100) }));
        ops.push(op({ op: 'ws_frame', raw: wsFrame('0xlogs', flQuoteSetLog({ token: tok, quote: QUOTE, block: 100, logIndex: 1, txHash: txh('qsh') })) }));
        ops.push(op({ op: 'flush_microtasks', rounds: 8 }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: true, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('host_flap_quoteset_writer_only', 'FakeHost FL：onQuoteSet 仅 eventWriter.enqueue(token_quote_set, flap)（无 engine token_create handler）；callback/engine orderLog', 'spec §1.4 / §5.3', ops));
    }
    {
        const ops = [];
        ops.push(op({ op: 'rpc_canned', match: { method: 'eth_getBlockByNumber', blockNumber: 900 }, defer: 'hblk' }));
        ops.push(op({ op: 'new_writer', config: {} }));
        ops.push(op({ op: 'writer_start' }));
        ops.push(op({ op: 'new_sender_resolver', config: { concurrency: 1, retryLimit: 0, rpcUrls: ['https://u1.example/'] } }));
        ops.push(op({ op: 'new_collector', platform: 'fourmeme', config: fmConfig({ tokenCreateBackfill: false }), use_resolver: 'existing', spy_set_experiment_id: true, callbacks_spec: 'host' }));
        ops.push(op({ op: 'resolver_submit_collector', tickRow: { experiment_id: null, token_address: '0xstok', tx_hash: 'res1', log_index: 1, trade_type: 'buy', trader_address: addr('d82'), sender_address: null, price_bnb: 1e-9, price_usd: null, bnb_amount: 0.1, token_amount: 100, price_outlier: false, block_number: 900, block_time: new Date(DEFAULT_START_MS).toISOString(), received_at: new Date(DEFAULT_START_MS).toISOString(), platform: 'fourmeme', quote_token: null }, trader: addr('d82'), txHash: 'res1' }));
        ops.push(op({ op: 'resolver_submit_collector', tickRow: { experiment_id: null, token_address: '0xstok', tx_hash: 'res2', log_index: 2, trade_type: 'buy', trader_address: addr('d82'), sender_address: null, price_bnb: 1e-9, price_usd: null, bnb_amount: 0.1, token_amount: 100, price_outlier: false, block_number: 901, block_time: new Date(DEFAULT_START_MS).toISOString(), received_at: new Date(DEFAULT_START_MS).toISOString(), platform: 'fourmeme', quote_token: null }, trader: addr('d82'), txHash: 'res2' }));
        ops.push(op({ op: 'flush_microtasks', rounds: 4 }));
        ops.push(op({ op: 'engine_host_drive_note', order: ['writer', 'resolver', 'collector'], expectId: 'stop_order' }));
        ops.push(op({ op: 'get_field', target: 'collector', path: '__setExperimentIdCalls', expectId: 'set_experiment_id_calls' }));
        ops.push(op({ op: 'snapshot', expectId: 'snap', slim_collectors: false, omit: ['rowsPushed', 'logs'] }));
        out.push(sc('host_stop_order_residual_row_flushed', 'FakeHost stop 顺序 writer→resolver→collector：resolver.stop 将残余 backlog 行 NULL 回推进 collector tickBuffer，随后 collector.stop flush 落库；ring 清空；experiment_id null', 'spec §1.4 红线停止顺序 / §7.8', ops));
    }
    return out;
}

// ───────────── 15. fa-two-phase-reorder.json ─────────────

function buildFaTwoPhaseScenarios() {
    const token = '0xdefd';
    const baseTs = 1700000000000;
    const tick = (over) => ({
        token_address: token, trade_type: 'buy', trader_address: 'w0', sender_address: 'w0',
        price_bnb: 1e-8, price_usd: 0.00000745, bnb_amount: 0.1, token_amount: 10000000,
        offers: 0, funds_bnb: 0, block_number: 100, timestamp: baseTs + 1000,
        tx_hash: '0xt1', log_index: 1, ...over,
    });
    const ticks = [
        tick({ trade_type: 'buy', trader_address: 'w0', sender_address: 'w0', bnb_amount: 1.0, token_amount: 100000000, block_number: 100, timestamp: baseTs + 1000, tx_hash: '0xt1', log_index: 1 }),
        tick({ trade_type: 'buy', trader_address: 'w1', sender_address: 'w1', bnb_amount: 0.5, token_amount: 50000000, block_number: 101, timestamp: baseTs + 2000, tx_hash: '0xt2', log_index: 2 }),
        tick({ trade_type: 'sell', trader_address: 'w0', sender_address: 'w0', bnb_amount: 2.0, token_amount: 200000000, block_number: 102, timestamp: baseTs + 3000, tx_hash: '0xt3', log_index: 3 }),
        // 无坐标同秒两根：anchorTickIsBuy 按到达序后入环者胜 (c3)
        tick({ trade_type: 'buy', trader_address: 'w2', sender_address: 'w2', bnb_amount: 0.2, token_amount: 20000000, block_number: undefined, log_index: undefined, timestamp: baseTs + 4000, tx_hash: '0xt4', log_index: undefined }),
        tick({ trade_type: 'sell', trader_address: 'w3', sender_address: 'w3', bnb_amount: 0.3, token_amount: 30000000, block_number: undefined, log_index: undefined, timestamp: baseTs + 4000, tx_hash: '0xt5', log_index: undefined }),
        // quiet 触发苏醒 tick：距上一笔 65s ≥ quietThresholdMs(60000)
        tick({ trade_type: 'buy', trader_address: 'w4', sender_address: 'w4', bnb_amount: 0.45, token_amount: 45000000, price_bnb: 5e-9, block_number: 103, timestamp: baseTs + 69000, tx_hash: '0xt6', log_index: 6 }),
    ];
    // remove undefined keys explicitly (codec encodes undefined as $jsUndefined; FA may treat differently)
    for (const t of ticks) { if (t.block_number === undefined) delete t.block_number; if (t.log_index === undefined) delete t.log_index; }
    return [
        sc('fa_two_phase_arms_abc', 'FA 两阶段跨路径三臂（与 M1-T4b §2.5 单类表共享）：direct / deferSame / deferReverse / alternate 全 82 键逐臂 JS 实录；(a) 路径无关、(b) 浮点容差、(c) 结构路径相关标 pathDependent', 'spec §6.2 / M1-T4b §2.5 / fa-t4b-defer-order-001', [
            op({
                op: 'fa_two_phase',
                token, baseTs,
                registerInfo: { createdAtMs: baseTs, totalSupply: 1000000000, platform: 'fourmeme', symbol: 'M4' },
                config: { fourmemeWs: { maxTrackedTokens: 300, factorParams: { netBuyWinTrades: 2, netBuyWinLongTrades: 20, activityWinMs: 120000 } }, maintainClassifierTracks: true, ignoreLaunchPriceBnb: false, flapP0CachePath: null },
                ticks,
                finalAfterMs: 1000,
                expectId: 'fa_arms',
                pathDependent: true,
            }),
        ], { pathDependent: true, notes: '所有权 M1-T4b；本文件为 M4 跨 crate 引用的共享副本，三臂独立真实 FA 执行，逐键按 (c)>(b)>(a) 分类。' }),
    ];
}

// ───────────── main ─────────────

const DOMAIN_DEFS = [
    {
        domain: 'router-events', file: 'collector-router-events.json', module: 'richer_collector::router_events',
        jsModule: ['src/collectors/router-events.js', 'src/collectors/fourmeme-ankr-ws-collector.js'],
        scenarios: buildRouterEventsScenarios,
        notes: 'RE 纯函数 + 订阅参数 + collector _handleRouterEvent 畸形 topics catch 行为（spec §8 / B11）。',
    },
    {
        domain: 'backfill-core', file: 'collector-backfill-core.json', module: 'richer_collector::token_create_backfill',
        jsModule: ['src/collectors/token-create-backfill.js'],
        scenarios: buildBackfillScenarios,
        notes: 'BF 纯逻辑/主流程/真实 FM·FL 解码器集成（CLI 单独见 collector-cli-backfill.json）。',
    },
    {
        domain: 'cli-backfill', file: 'collector-cli-backfill.json', module: 'richer_collector::cli',
        jsModule: ['scripts/backfill-token-creates.cjs'],
        scenarios: buildCliScenarios,
        notes: 'CLI 契约：参数校验/dry/写库 100 批 insert/50 批回读（假 DB + 假 ethers，干净子进程真实执行 CLI；Q23 直接 insert 不走 WR）。',
    },
    {
        domain: 'config', file: 'collector-config.json', module: 'richer_collector::config',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js', 'src/collectors/sender-resolver.js', 'config/default.json'],
        scenarios: buildConfigScenarios,
        notes: '配置两层：default.json 500 生效 / 对象缺失 2000 回退；实验级 per-platform 浅合并；env 端点；BF 脏配置 fail-fast；SR 默认值；gangWs jsOnly。',
    },
    {
        domain: 'watermark', file: 'collector-watermark.json', module: 'richer_collector::tick_pipeline::watermark',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js'],
        scenarios: buildWatermarkScenarios,
        notes: 'tickBuffer 水位告警/节流/恢复 + flush/upsert（23505/duplicate/数据错误二分/网络错 unshift/dryRun/batchSize/定时器）。',
    },
    {
        domain: 'writer', file: 'collector-wss-event-writer.json', module: 'richer_collector::wss_event_writer',
        jsModule: ['src/collectors/wss-event-writer.js'],
        scenarios: buildWriterScenarios,
        notes: 'WR per-row 重试/水位/stop 残余/start 前后 enqueue（Q7）/自定义重试定时器。',
    },
    {
        domain: 'ring', file: 'collector-ring.json', module: 'richer_collector::tick_ring',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js'],
        scenarios: buildRingScenarios,
        notes: '行环：3500/3400/3200/4000 满帽 head300+tail3000/乱序排序/缺键/NULL 未播种 partial/清扫 59 vs 61min/复活迟到 create（Q14）/小写播种/尘 tick/stop 清环。',
    },
    {
        domain: 'quote-math', file: 'collector-quote-math.json', module: 'richer_collector::quote_rate',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js', 'src/market-analysis/launch-price.js'],
        scenarios: buildQuoteMathScenarios,
        notes: '汇率 V2/V3/multihop 纯数学 + 源顺序 + WBNB 大小写 Q3 + bnbUsd=0 差异 + Q21 零结构缓存 + TTL/SWR/负缓存/inflight + _getTokenQuote 重试。',
    },
    {
        domain: 'ws-transport', file: 'collector-ws-transport.json', module: 'richer_collector::ws_transport',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js'],
        scenarios: buildWsTransportScenarios,
        notes: 'WS 协议/订阅/仲裁/_rpcRequest/LAT-4/Q8/块时间缓存 600/unknownTopic0/定时器/重连退避/forceReconnect/stop 清定时器/terminate CONNECTING/bnbUsd。',
    },
    {
        domain: 'e2e-fourmeme', file: 'collector-e2e-fourmeme.json', module: 'richer_collector::fourmeme',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js'],
        scenarios: buildE2eFmScenarios,
        notes: 'FM 集成：5 事件/畸形 stats 顺序 B3/quote 换算与跳过/毕业/TradeStop/FA 两阶段喂食 14 键/outlier 回写/dust/dedupe/Q5/去重裁剪/backfill 只 enqueue。',
    },
    {
        domain: 'e2e-flap', file: 'collector-e2e-flap.json', module: 'richer_collector::flap',
        jsModule: ['src/collectors/flap-ankr-ws-collector.js'],
        scenarios: buildE2eFlScenarios,
        notes: 'FL 集成：5 事件/畸形 stats/QuoteSet 实时+单调+零址+预热/盲期白名单 T1-T9/回放 DB 分页+窗口+分块+退避/暂存溢出+stop 丢弃/非 BNB 换算/_feedWallet 13 键。',
    },
    {
        domain: 'sender-resolver', file: 'collector-sender-resolver.json', module: 'richer_collector::sender_resolver',
        jsModule: ['src/collectors/sender-resolver.js', 'src/collectors/flap-ankr-ws-collector.js'],
        scenarios: buildSenderResolverScenarios,
        notes: 'SR 六层链/缓存/块预取 failover/形状退化熔断/负缓存/WSS 单笔 join/熔断/复查/溢出/重试/stop/waitTokenIdle/pendingFor/Q4/Q12/Q10 裁剪/A20 路径不变量。',
    },
    {
        domain: 'quote-slow', file: 'collector-quote-slow-then-next-log.json', module: 'richer_collector::quote_slow',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js'],
        scenarios: buildQuoteSlowScenarios,
        notes: 'Q18：首笔 quote RPC 挂起期间后续同 token log 到达（FM helper getTokenInfo defer / FL QuoteSet 预热 getPair defer）；输出序与 stats 以 JS 实录为 oracle。',
    },
    {
        domain: 'engine-hooks', file: 'collector-engine-hooks-fake.json', module: 'richer_collector::engine_host_contract',
        jsModule: ['src/collectors/fourmeme-ankr-ws-collector.js', 'src/collectors/flap-ankr-ws-collector.js', 'src/collectors/wss-event-writer.js', 'src/collectors/sender-resolver.js'],
        scenarios: buildEngineHooksScenarios,
        notes: 'M4 接口契约（非 M5 引擎）：fake host 双投/钩子顺序/experiment_id null/绝不 setExperimentId/stop 顺序与残余回推落库。',
    },
    {
        domain: 'fa-two-phase', file: 'fa-two-phase-reorder.json', module: 'richer_collector::cross_fa_two_phase',
        jsModule: ['src/services/FourMemeFactorAggregator.js'],
        scenarios: buildFaTwoPhaseScenarios,
        notes: '跨 crate（所有权 M1-T4b）：真实 FA 四时序 arms + 82 键 (a)47/(b)22/(c)13 分类 + pathDependent + events old-timestamp 逐臂。',
    },
];

function leakCheck(text) {
    return H.leakCheck(text);
}

async function materializeDomain(def) {
    const scenarios = typeof def.scenarios === 'function' ? def.scenarios() : def.scenarios;
    const results = [];
    for (const s of scenarios) {
        const r = await H.runScenarioRaw(s);
        results.push(r);
    }
    const doc = buildDoc({ ...def, scenarios }, results);
    return doc;
}

function buildIndex(metas) {
    const totalFixtures = metas.reduce((s, m) => s + m.doc.fixtures.length, 0);
    const totalOps = metas.reduce((s, m) => s + m.doc.fixtures.reduce((a, f) => a + f.ops.length, 0), 0);
    const totalExpectIds = metas.reduce((s, m) => s + m.doc.expectIds.length, 0);
    const totalJsOnly = metas.reduce((s, m) => s + m.doc.jsOnlyExpectIds.length, 0);
    const totalBytes = metas.reduce((s, m) => s + m.bytes, 0);
    return {
        schemaVersion: 1,
        generatedBy: GENERATED_BY,
        baselineCommit: BASELINE_COMMIT,
        nodeVersion: NODE_VERSION,
        spec: SPEC_REL,
        specSha256: SPEC_SHA256,
        sourceSha256: SOURCE_SHA256,
        clock: { tz: 'UTC', defaultStartMs: DEFAULT_START_MS },
        encoding: {
            codec: 'scripts/rust-parity/core-fixture-codec.cjs',
            conventions: 'NaN/±Infinity/-0→$jsNumber; undefined→$jsUndefined; Set→$jsSet; Map→$jsMap; Error→$jsThrow; BigInt→$jsBigInt；缺失键不出现（缺失≠null≠undefined）',
            noCustomExtensions: '按 spec §13.3 非阻塞：不自造 $nonFinite/$bigint；BigInt 直接调用返回用既有 $jsBigInt，NaN/Infinity 用既有 $jsNumber；collector 行值均为 Number',
        },
        largeFixtures: [],
        largeFixturesNote: '本轮零网络零 DB 小 fixture 全进 git；spec §13.3 的 182 真实帧大文件（large/collector-fm-real-ws-*.jsonl / collector-fl-real-quote-replay.jsonl）未在本地生成，留待 182 采集后登记 path182/sha256/bytes（schema 保留）',
        jsOnly: [],
        jsOnlyNote: 'gang collector 按 Q15 不迁移（M4 Rust 显式 fail-fast）；本批 fixtures 不含 gang 行，jsOnlyExpectIds 为空数组',
        files: metas.map((m) => ({ file: m.def.file, module: m.def.module, fixtures: m.doc.fixtures.length, ops: m.doc.fixtures.reduce((a, f) => a + f.ops.length, 0), expectIds: m.doc.expectIds.length, jsOnly: m.doc.jsOnlyExpectIds.length, bytes: m.bytes, sha256: m.sha })),
        stats: { totalFiles: metas.length, totalFixtures, totalOps, totalExpectIds, totalJsOnly, totalBytes },
        rustHarness: {
            jsOracle: 'scripts/rust-parity/m4-collector-harness.cjs',
            recorder: GENERATED_BY,
            fixtureSchema: '每文件: {schemaVersion,file,module,jsModule[],baselineCommit,nodeVersion,generatedBy,spec,specSha256,sourceSha256,clock,tolerance,encoding,encodingNote,largeFixtures[],expectIds[],jsOnlyExpectIds[],notes,fixtures[{id,description,sourceTest,clock,ops[{op,expectId?,jsOnly?,...encodedFields}],expect{expectId:encodedValue}}]}',
            replay: 'decode(op) → executeOp(op)（JS oracle 语义见 ops）→ encode(结果) 与 expect[expectId] 逐位比对（canonical JSON 键序无关；缺失≠undefined≠null）；Rust 侧按 §13.3 回放同 ops 后与 expect 比较（abs/rel ≤1e-9 浮点容差）',
            opCatalog: H.OP_CATALOG,
            types: H.TYPES,
            injection: {
                ws: 'Module._load 拦截 ws → FakeWebSocket（on/removeAllListeners/send/ping/terminate/close/readyState；出站帧记录+sentFrames 投影；ws_open/frame/close/error 驱动）',
                ethers: 'Module._load 拦截 ethers → Proxy 保留真实 AbiCoder/id/formatEther/parseEther；替换 JsonRpcProvider→FakeProvider（send/getTransaction/getBlockNumber/getLogs/getBlock/call）、Contract→FakeContract（按 address+method 分派假 RPC rules）',
                db: 'Module._load 拦截 services/dbManager → fake getClient()（FakeDb：from().select/insert/upsert/eq/in/gt/order/limit 链，记录 writes/queries，可注入 error/23505/数据错误/网络错误）',
                clock: '全局 Date.now/setTimeout/clearTimeout/setInterval/clearInterval/setImmediate/clearImmediate 替换为 FakeScheduler（虚拟时钟；clock_advance_ms 逐步触发到期定时器；flush_microtasks 冲刷假 immediate + 真微任务）',
                latency: '拦截 trading-engine/core/latency-trace → FakeLatency（noteTick 记录）',
                blockchain: '拦截 utils/BlockchainConfig → 固定 bsc rpcUrl=https://bsc-dataseed1.binance.org/',
                dotenv: '拦截 dotenv → 不读取真实 config/.env',
                sinks: 'FakeTokenPool/FakeFA 记录 registerToken/processTick/applyWalletTick/setLaunchPriceBnb/noteGraduation 入参（applyWalletTick 含 exact key 列表）+ TokenPool calls + callbacks + hooks',
                isolation: '每场景 install()/cleanup()：安装/恢复 Module._load 与 globals/env；清理 6 个 collector 模块 require.cache；捕获（不崩）unhandledRejection 记入 snapshot.unhandled',
                cliChild: 'cli_run 通过干净子进程 node m4-collector-harness.cjs --cli-child 执行真实 scripts/backfill-token-creates.cjs（子进程同样安装上述 fakes，记录 exitCode/stdout/stderr/dbWrites/dbQueries）',
                warnings: [
                    '本机 Desktop 可能 iCloud dataless：harness 在仓库 node_modules/ethers 读取阻塞时回退同版本 6.16.0 已物化副本（M4_ETHERS_DIR 环境变量指定，或本地已知物化缓存；FA 同款 M4_FA_SRC_ROOT / 同哈希物化副本）；常规机器直接 require 仓库文件',
                ],
            },
            gaps: [
                'gang collector 不迁移（Q15）；JS 侧 gang 行环/采集测试标 jsOnly，本批未录（index.jsOnly=[]，cfg_default_json 的 gangWs 段标 jsOnly 仅作数据留档）',
                '182 真实脱敏 ANKR 帧/日志大文件（>2MB，spec §13.3 large/collector-fm-real-ws-*.jsonl 与 collector-fl-real-quote-replay.jsonl）未在本地生成；largeFixtures 留空待 182 采集后登记 path182/sha256/bytes',
                'spec §13.3 场景 JSON schema 顶层 projections 键落在各 fixture.op=snapshot 的 expect 值内（沿用 M3 文档形状：顶层 expectIds/sourceSha256/baselineCommit/jsOnlyExpectIds + fixtures[]）；Rust harness 按 op 回放，snapshot op 返回同构 projections；每个文件 expectIds 为该文件全部 op expectId 拼集合',
                '编码：spec §13.3 提到 $nonFinite/$bigint，本批按 §13.3 非阻塞裁定统一既有 core-fixture-codec（$jsNumber/$jsBigInt），不自造新编码；BigInt 仅出现在规则输入/调用直接返回（collector 行值均为 Number）',
                '未显式录制的边界（可后续补录）：BF DB 去重 >50 地址多批 keyset 与查询报错分支（已录 3 票单批与 CLI 50 批回读）；FL 回放失败退避 60s 上限（已录 30s 重试成功与 stop 清 timer）；SR _pushResolved pushFailures / 幂等重复回推直接桩；BF getBlock 并发 8 的顺序断言；FM/FL mapWithConcurrency 之外的 Q18 随机交错 fuzz',
                'FA two-phase 在本机因 iCloud dataless 依赖（entry-small-sell-bundle-exit.js）走同哈希物化副本加载（M4_FA_SRC_ROOT 可覆盖；常规机器直接用仓库文件）；fixture 期望为真实 FA 输出，四臂因子投影 82 键 + events 82 键（不录全 490 键以避免重复 M1-T4b）',
                '大文件体积：collector-watermark.json 经 slim 快照压缩后仍含多帧 tickRows（未超 2MB 阈值）；collector-cli-backfill.json 含 101 行 stdout 与写入行以锁 100/50 批边界',
            ],
        },
    };
}

async function main() {
    const args = process.argv.slice(2);
    const opts = { out: DEFAULT_OUT, selfCheck: false, only: null, timeoutMs: 180000 };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--out') opts.out = path.resolve(args[++i]);
        else if (a === '--self-check') opts.selfCheck = true;
        else if (a === '--only') opts.only = args[++i];
        else if (a === '--timeout-ms') opts.timeoutMs = Number(args[++i]);
        else if (a === '--help' || a === '-h') {
            console.log('用法: node scripts/rust-parity/record-m4-collector-fixtures.cjs [--out <dir>] [--only <file|domain>] [--self-check] [--timeout-ms N]');
            return;
        } else throw new Error(`未知参数 ${a}`);
    }
    let wd = null;
    if (opts.timeoutMs > 0) {
        wd = setTimeout(() => { console.error(`录制超时（${opts.timeoutMs}ms）——已退出`); process.exit(2); }, opts.timeoutMs);
    }
    try {
        const defs = DOMAIN_DEFS.filter((d) => !opts.only || d.domain === opts.only || d.file === opts.only || d.module === opts.only);
        if (!defs.length) throw new Error(`未知 domain/file: ${opts.only}（可用：${DOMAIN_DEFS.map((d) => d.domain).join(', ')}）`);
        fs.mkdirSync(opts.out, { recursive: true });
        const metas = [];
        const written = [];
        for (const def of defs) {
            const t0 = Date.now();
            const doc = await materializeDomain(def);
            const text = JSON.stringify(doc, null, 2) + '\n';
            const leaks = leakCheck(text);
            if (leaks.length) throw new Error(`${def.file}: 检测到路径泄漏 ${leaks.join(', ')}`);
            const abs = path.join(opts.out, def.file);
            fs.writeFileSync(abs, text, 'utf8');
            const bytes = Buffer.byteLength(text, 'utf8');
            const sha = sha256Hex(text);
            metas.push({ def, doc, abs, bytes, sha });
            written.push({ def, doc, abs, bytes, sha });
            const opCount = doc.fixtures.reduce((s, f) => s + f.ops.length, 0);
            console.log(`  [${def.domain}] ${def.file}: ${doc.fixtures.length} fixtures / ${opCount} ops / ${doc.expectIds.length} expectIds / ${bytes} bytes / sha256=${sha.slice(0, 16)}… (${Date.now() - t0}ms)`);
            for (const f of doc.fixtures) console.log(`      - ${f.id} (${f.ops.length} ops / ${Object.keys(f.expect).length} expects)`);
        }
        if (!opts.only) {
            const index = buildIndex(metas);
            const indexText = JSON.stringify(index, null, 2) + '\n';
            const leaks = leakCheck(indexText);
            if (leaks.length) throw new Error(`index.json: 检测到路径泄漏 ${leaks.join(', ')}`);
            fs.writeFileSync(path.join(opts.out, 'index.json'), indexText, 'utf8');
            console.log(`  [index] index.json 已写（files=${index.stats.totalFiles} fixtures=${index.stats.totalFixtures} ops=${index.stats.totalOps} expectIds=${index.stats.totalExpectIds} bytes=${index.stats.totalBytes}）`);
        }
        if (opts.selfCheck) {
            console.log('自检：重放 + expectIds/元数据 + 字节确定性 + 路径泄漏 …');
            let bad = 0;
            for (const w of written) {
                const diskText = fs.readFileSync(w.abs, 'utf8');
                const disk = JSON.parse(diskText);
                const flat = [];
                for (const f of disk.fixtures) for (const opDef of f.ops) if (opDef.expectId !== undefined) flat.push(opDef.expectId);
                const declared = new Set(disk.expectIds);
                if (declared.size !== disk.expectIds.length) { bad++; console.error(`  ✗ ${w.def.file}: expectIds 重复`); }
                for (const id of flat) if (!declared.has(id)) { bad++; console.error(`  ✗ ${w.def.file}: expectIds 缺 ${id}`); }
                for (const id of disk.expectIds) if (!flat.includes(id)) { bad++; console.error(`  ✗ ${w.def.file}: expectIds 多出 ${id}`); }
                const flagged = [];
                for (const f of disk.fixtures) for (const opDef of f.ops) if (opDef.jsOnly === true) flagged.push(opDef.expectId);
                const jsOnlySet = new Set(disk.jsOnlyExpectIds);
                for (const id of flagged) if (!jsOnlySet.has(id)) { bad++; console.error(`  ✗ ${w.def.file}: jsOnly op 未列入 jsOnlyExpectIds ${id}`); }
                if (disk.baselineCommit !== BASELINE_COMMIT) { bad++; console.error(`  ✗ ${w.def.file}: baselineCommit 不符`); }
                if (disk.specSha256 !== SPEC_SHA256) { bad++; console.error(`  ✗ ${w.def.file}: specSha256 不符`); }
                for (const [rel, sha] of Object.entries(disk.sourceSha256)) {
                    const real = sha256Hex(fs.readFileSync(path.join(ROOT, rel)));
                    if (real !== sha) { bad++; console.error(`  ✗ ${w.def.file}: sourceSha256 漂移 ${rel}`); }
                }
                const leaks = leakCheck(diskText);
                if (leaks.length) { bad++; console.error(`  ✗ ${w.def.file}: 路径泄漏 ${leaks.join(',')}`); }
                for (const f of disk.fixtures) {
                    const r = await H.replayFixture(f);
                    if (!r.same) {
                        bad += Math.max(1, r.bad);
                        console.error(`  ✗ 重放不一致 ${w.def.file} :: ${f.id}: ${JSON.stringify(r.diffs).slice(0, 1200)}`);
                    } else {
                        console.log(`  ✓ 重放一致 ${w.def.file} :: ${f.id} (${r.total} ops)`);
                    }
                }
                // 字节确定性：重新生成比较
                const regen = await materializeDomain(w.def);
                const regenText = JSON.stringify(regen, null, 2) + '\n';
                if (regenText !== diskText) {
                    bad++;
                    console.error(`  ✗ 字节不一致 ${w.def.file}`);
                } else {
                    console.log(`  ✓ 字节不变 ${w.def.file} sha256=${sha256Hex(regenText).slice(0, 16)}…`);
                }
            }
            if (bad > 0) { console.error(`自检失败：${bad} 项`); process.exit(1); }
            console.log('自检通过：全部 replay 一致 + 字节不变 + 元数据/无路径泄漏');
        }
    } finally {
        if (wd) clearTimeout(wd);
    }
}

if (require.main === module) {
    main().catch((e) => { console.error('录制失败:', e && e.stack ? e.stack : e); process.exit(1); });
}

module.exports = {
    DOMAIN_DEFS,
    buildRouterEventsScenarios,
    buildBackfillScenarios,
    buildCliScenarios,
    buildConfigScenarios,
    buildWatermarkScenarios,
    buildWriterScenarios,
    buildRingScenarios,
    buildQuoteMathScenarios,
    buildWsTransportScenarios,
    buildE2eFmScenarios,
    buildE2eFlScenarios,
    buildSenderResolverScenarios,
    buildQuoteSlowScenarios,
    buildEngineHooksScenarios,
    buildFaTwoPhaseScenarios,
    buildDoc,
    materializeDomain,
    leakCheck,
};
